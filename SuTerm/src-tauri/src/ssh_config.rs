use serde::Serialize;

#[path = "ssh_config_edit.rs"]
pub(crate) mod edit;
#[path = "ssh_config_route.rs"]
pub(crate) mod route;
#[path = "ssh_config_validate.rs"]
pub(crate) mod validate;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub(crate) const MAX_CONFIG_BYTES: usize = 2 * 1024 * 1024;
pub(crate) const MAX_CONFIG_FILES: usize = 128;
pub(crate) const MAX_INCLUDE_DEPTH: usize = 16;
const MAX_HOSTS: usize = 2048;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ConfigHost {
    pub alias: String,
    pub route: route::ConnectionRoute,
    pub referenced_by: Vec<String>,
    pub address: String,
    pub port: u16,
    pub user: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity_file: Option<String>,
    pub source_paths: Vec<String>,
    pub editable: bool,
    pub can_override: bool,
    pub is_override: bool,
    pub edit_reason: String,
    pub identity_files: Vec<IdentitySource>,
    pub local_identities: Vec<String>,
    pub local_proxy_configured: bool,
    pub target_revision: String,
    #[serde(skip)]
    block: Option<Declaration>,
    #[serde(skip)]
    local_proxy_effective: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct IdentitySource {
    path: String,
    source: String,
}

#[derive(Clone)]
struct Declaration {
    path: PathBuf,
    line: usize,
    single: bool,
    personal: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConfigDiscovery {
    pub path: Option<String>,
    pub(super) hosts: Vec<ConfigHost>,
    pub message: String,
    pub complete: bool,
    pub revision: String,
    pub writable: bool,
    pub target_revisions: std::collections::HashMap<String, String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub original_name_targets: Vec<String>,
    pub source_digests: std::collections::BTreeMap<String, String>,
    #[serde(skip)]
    declarations: Vec<(String, Declaration)>,
    #[serde(skip)]
    #[cfg(test)]
    matching_directives: std::collections::HashMap<String, (String, Vec<String>)>,
}

enum Directive {
    Host(Vec<String>),
    MatchAll,
    MatchStatic(Vec<MatchCondition>),
    MatchUnknown,
    Include(Vec<ConfigFile>),
    Value {
        keyword: String,
        value: String,
        local_proxy: bool,
    },
}

struct MatchCondition {
    field: String,
    patterns: Vec<String>,
    negated: bool,
}

struct ConfigFile {
    path: PathBuf,
    identities: Vec<(usize, String)>,
    local_proxies: Vec<usize>,
    headers: Vec<usize>,
    directives: Vec<Directive>,
}

struct ConfigReader<'a> {
    home: &'a Path,
    personal: bool,
    source_digests: std::collections::BTreeMap<String, String>,
    replacement: Option<(&'a Path, &'a [u8])>,
    declarations: Vec<(String, Declaration)>,
    ssh_directory: PathBuf,
    revision: Sha256,
    remaining_bytes: usize,
    files: usize,
    warnings: Vec<String>,
    complete: bool,
    aliases: Vec<String>,
    seen_aliases: HashSet<String>,
}

impl ConfigReader<'_> {
    fn warn(&mut self, message: &str) {
        self.complete = false;
        if self.warnings.len() < 8 && !self.warnings.iter().any(|item| item == message) {
            self.warnings.push(message.to_owned());
        }
    }

    fn read(&mut self, path: &Path, stack: &mut Vec<PathBuf>) -> Result<ConfigFile, String> {
        if stack.len() >= MAX_INCLUDE_DEPTH || self.files >= MAX_CONFIG_FILES {
            return Err("配置 Include 层级或文件数量达到检测上限。".to_owned());
        }
        let canonical = if self
            .replacement
            .is_some_and(|(candidate, _)| candidate == path)
        {
            path.to_owned()
        } else {
            fs::canonicalize(path).map_err(|error| format!("无法读取配置文件（{error}）。"))?
        };
        if stack.contains(&canonical) {
            return Err("检测到循环 Include，已跳过循环引用。".to_owned());
        }
        let mut bytes = Vec::new();
        if let Some((_, candidate)) = self.replacement.filter(|(target, _)| *target == canonical) {
            bytes.extend_from_slice(candidate);
        } else {
            File::open(&canonical)
                .map_err(|error| format!("无法打开配置文件（{error}）。"))?
                .take(self.remaining_bytes as u64 + 1)
                .read_to_end(&mut bytes)
                .map_err(|error| format!("配置文件读取失败（{error}）。"))?;
        }
        if bytes.len() > self.remaining_bytes {
            return Err("SSH 配置总大小超过 2 MiB 检测上限。".to_owned());
        }
        let source_path = canonical.to_string_lossy();
        self.revision
            .update((source_path.len() as u64).to_le_bytes());
        self.revision.update(source_path.as_bytes());
        self.revision.update((bytes.len() as u64).to_le_bytes());
        self.revision.update(&bytes);
        self.source_digests.insert(
            edit::display_path(&canonical),
            format!("{:x}", Sha256::digest(&bytes)),
        );
        self.remaining_bytes -= bytes.len();
        self.files += 1;
        let text =
            String::from_utf8(bytes).map_err(|_| "SSH 配置应使用 UTF-8 编码。".to_owned())?;
        stack.push(canonical.clone());
        let mut directives = Vec::new();
        let mut identities = Vec::new();
        let mut local_proxies = Vec::new();
        let mut headers = Vec::new();
        for (line_number, line) in text.trim_start_matches('\u{feff}').lines().enumerate() {
            // readconf removes these ASCII characters before parsing, including FF only at EOL.
            let line = line.trim_end_matches([' ', '\t', '\r', '\n', '\u{000c}']);
            let trimmed = line.trim_start();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            // readconf retries an empty keyword exactly once, including leading whitespace.
            let parts = split_keyword(line).and_then(|(keyword, arguments)| {
                if keyword.is_empty() {
                    split_keyword(arguments)
                } else {
                    Ok((keyword, arguments))
                }
            });
            let (keyword, arguments) = match parts {
                Ok(parts) => parts,
                Err(()) => {
                    self.warn("部分配置行参数或引号格式异常，请检查 SSH config。");
                    continue;
                }
            };
            if keyword.is_empty() || keyword.starts_with('#') {
                continue;
            }
            if arguments.is_empty() {
                self.warn("部分配置行缺少参数，请检查 SSH config。连接时由 OpenSSH 校验配置。");
                continue;
            }
            let raw_arguments = arguments;
            let local_proxy = keyword == "proxycommand" && edit::is_local_proxy_command(arguments);
            let arguments = match split_arguments(arguments) {
                Ok(arguments) if !arguments.is_empty() => arguments,
                _ => {
                    self.warn("部分配置行参数或引号格式异常，请检查 SSH config。");
                    continue;
                }
            };
            match keyword.as_str() {
                "host" | "match" => headers.push(line_number),
                "identityfile" => identities.push((line_number, arguments[0].clone())),
                "proxycommand" if local_proxy => local_proxies.push(line_number),
                _ => {}
            }
            match keyword.as_str() {
                "host" | "include" | "hostname" | "user" | "identityfile" | "port"
                    if arguments.iter().any(String::is_empty) =>
                {
                    self.warn("部分配置行参数或引号格式异常，请检查 SSH config。");
                }
                "host" => {
                    // Wildcard Host entries can accept saved names absent from the explicit list.
                    if arguments.iter().any(|pattern| pattern.contains(['*', '?'])) {
                        self.complete = false;
                    }
                    for alias in &arguments {
                        if explicit_alias(alias) && self.declarations.len() < MAX_HOSTS * 4 {
                            self.declarations.push((
                                alias.clone(),
                                Declaration {
                                    path: canonical.clone(),
                                    line: line_number,
                                    personal: self.personal,
                                    single: arguments.len() == 1,
                                },
                            ));
                        } else if explicit_alias(alias) {
                            self.warn("Host 声明数量达到检测上限。");
                        }
                        if explicit_alias(alias) && self.aliases.len() >= MAX_HOSTS {
                            self.warn("主机别名数量达到检测上限，部分别名未列出。");
                        }
                        if explicit_alias(alias)
                            && self.aliases.len() < MAX_HOSTS
                            && self.seen_aliases.insert(alias.clone())
                        {
                            self.aliases.push(alias.clone());
                        }
                    }
                    directives.push(Directive::Host(arguments));
                }
                "match" => {
                    if arguments.len() == 1 && arguments[0].eq_ignore_ascii_case("all") {
                        directives.push(Directive::MatchAll);
                    } else if arguments.len() % 2 == 0
                        && arguments.chunks_exact(2).all(|pair| {
                            matches!(
                                pair[0]
                                    .trim_start_matches('!')
                                    .to_ascii_lowercase()
                                    .as_str(),
                                "host" | "originalhost" | "user" | "localuser"
                            )
                        })
                    {
                        directives.push(Directive::MatchStatic(
                            arguments
                                .chunks_exact(2)
                                .map(|pair| MatchCondition {
                                    field: pair[0].trim_start_matches('!').to_ascii_lowercase(),
                                    patterns: pair[1].split(',').map(str::to_owned).collect(),
                                    negated: pair[0].starts_with('!'),
                                })
                                .collect(),
                        ));
                    } else {
                        self.warn(
                            "配置含动态 Match 条件，静态检测可能遗漏别名，连接时由 OpenSSH 应用完整规则。",
                        );
                        directives.push(Directive::MatchUnknown);
                    }
                }
                "include" => {
                    let mut included = Vec::new();
                    for pattern in arguments {
                        if pattern.contains('%') || pattern.contains("${") {
                            self.warn(
                                "Include 含动态路径，静态检测可能遗漏别名，连接时由 OpenSSH 解析。",
                            );
                        }
                        let program_data = std::env::var_os("ProgramData").map(PathBuf::from);
                        match include_paths(
                            &pattern,
                            self.home,
                            &self.ssh_directory,
                            program_data.as_deref(),
                        ) {
                            Ok(paths) => {
                                for path in paths {
                                    match self.read(&path, stack) {
                                        Ok(file) => included.push(file),
                                        Err(message) => self.warn(&message),
                                    }
                                }
                            }
                            Err(message) => self.warn(&message),
                        }
                    }
                    directives.push(Directive::Include(included));
                }
                "proxycommand" => {
                    directives.push(Directive::Value { keyword, value: route::command_value(raw_arguments).to_owned(), local_proxy });
                }
                "hostname" | "user" | "identityfile" => {
                    directives.push(Directive::Value {
                        keyword,
                        value: arguments[0].clone(),
                        local_proxy,
                    });
                }
                "port" => {
                    if arguments[0].parse::<u16>().is_ok_and(|port| port > 0) {
                        directives.push(Directive::Value {
                            keyword,
                            value: arguments[0].clone(),
                            local_proxy,
                        });
                    } else {
                        self.warn("配置含无效端口，请检查 SSH config，连接时由 OpenSSH 校验配置。");
                    }
                }
                "canonicalizehostname" if arguments[0] != "no" => {
                    self.warn(
                        "配置含动态主机解析，主机卡片显示静态预览，连接时由 OpenSSH 解析主机。",
                    );
                }
                _ => directives.push(Directive::Value {
                    keyword,
                    value: arguments.join("\0"),
                    local_proxy,
                }),
            }
        }
        stack.pop();
        Ok(ConfigFile {
            path: canonical,
            directives,
            identities,
            local_proxies,
            headers,
        })
    }
}

pub(crate) fn explicit_alias(alias: &str) -> bool {
    !alias.is_empty()
        && !alias.starts_with(['-', '!'])
        && !alias.contains(['*', '?', '/', '\\', '@'])
        && !alias
            .chars()
            .any(|character| character.is_control() || character.is_whitespace())
}

pub(crate) fn split_keyword(line: &str) -> Result<(String, &str), ()> {
    let Some(separator) = line.find([' ', '\t', '\r', '\n', '=', '"']) else {
        return Ok((line.to_ascii_lowercase(), ""));
    };
    if line.as_bytes()[separator] == b'"' {
        // OpenSSH's strdelim ends the keyword at the next double quote.
        // This branch skips following whitespace, but leaves any '=' as an argument.
        let quoted = &line[separator + 1..];
        let closing_quote = quoted.find('"').ok_or(())?;
        let keyword = format!("{}{}", &line[..separator], &quoted[..closing_quote]);
        return Ok((
            keyword.to_ascii_lowercase(),
            quoted[closing_quote + 1..].trim_start_matches([' ', '\t', '\r', '\n']),
        ));
    }
    let arguments = line[separator..].trim_start_matches([' ', '\t', '\r', '\n']);
    let arguments = arguments
        .strip_prefix('=')
        .unwrap_or(arguments)
        .trim_start_matches([' ', '\t', '\r', '\n']);
    Ok((line[..separator].to_ascii_lowercase(), arguments))
}

pub(crate) fn split_arguments(text: &str) -> Result<Vec<String>, ()> {
    let mut arguments = Vec::new();
    let mut current = String::new();
    let mut argument_started = false;
    let mut quote = None;
    let mut characters = text.chars().peekable();
    while let Some(character) = characters.next() {
        // OpenSSH treats # as a comment only at the start of a new token.
        // Empty quotes still start a token, so ""#host keeps its hash.
        if quote.is_none() && character == '#' && !argument_started {
            break;
        }
        if quote.is_none() && matches!(character, ' ' | '\t') {
            if argument_started {
                arguments.push(std::mem::take(&mut current));
                argument_started = false;
            }
            continue;
        }
        argument_started = true;
        if character == '\\'
            && characters.peek().is_some_and(|next| {
                matches!(*next, '\\' | '"' | '\'') || (quote.is_none() && *next == ' ')
            })
        {
            current.push(characters.next().unwrap());
        } else if quote == Some(character) {
            quote = None;
        } else if quote.is_none() && matches!(character, '"' | '\'') {
            quote = Some(character);
        } else {
            current.push(character);
        }
    }
    if quote.is_some() {
        return Err(());
    }
    if argument_started {
        arguments.push(current);
    }
    Ok(arguments)
}

fn wildcard_matches(pattern: &str, value: &str) -> bool {
    let pattern = pattern.as_bytes();
    let value = value.as_bytes();
    let (mut pattern_index, mut value_index) = (0, 0);
    let mut star = None;
    let mut retry = 0;
    while value_index < value.len() {
        if pattern_index < pattern.len()
            && (pattern[pattern_index] == b'?' || pattern[pattern_index] == value[value_index])
        {
            pattern_index += 1;
            value_index += 1;
        } else if pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
            star = Some(pattern_index);
            pattern_index += 1;
            retry = value_index;
        } else if let Some(star) = star {
            retry += 1;
            value_index = retry;
            pattern_index = star + 1;
        } else {
            return false;
        }
    }
    while pattern_index < pattern.len() && pattern[pattern_index] == b'*' {
        pattern_index += 1;
    }
    pattern_index == pattern.len()
}

// Filesystem Include globs accept bracket lists, ranges and negation.
fn include_component_matches(pattern: &str, value: &str) -> bool {
    let pattern: Vec<char> = pattern.chars().collect();
    let value: Vec<char> = value.chars().collect();
    let (mut p, mut v) = (0, 0);
    let (mut star, mut retry) = (None, 0);
    while v < value.len() {
        if pattern.get(p) == Some(&'*') {
            star = Some(p);
            p += 1;
            retry = v;
            continue;
        }
        let matched = if pattern.get(p) == Some(&'?') {
            Some(p + 1)
        } else if pattern.get(p) == Some(&'[') {
            bracket_atom(&pattern, p, value[v])
        } else if pattern.get(p) == Some(&value[v]) {
            Some(p + 1)
        } else {
            None
        };
        if let Some(next) = matched {
            p = next;
            v += 1;
        } else if let Some(previous) = star {
            retry += 1;
            v = retry;
            p = previous + 1;
        } else {
            return false;
        }
    }
    while pattern.get(p) == Some(&'*') {
        p += 1;
    }
    p == pattern.len()
}

fn bracket_atom(pattern: &[char], start: usize, value: char) -> Option<usize> {
    let mut index = start + 1;
    let negative = matches!(pattern.get(index), Some('!' | '^'));
    if negative {
        index += 1;
    }
    let first = index;
    let mut matched = false;
    while index < pattern.len() {
        if pattern[index] == ']' && index != first {
            return (matched != negative).then_some(index + 1);
        }
        if pattern[index] == '[' && pattern.get(index + 1) == Some(&':') {
            if let Some(offset) = pattern[index + 2..]
                .windows(2)
                .position(|pair| pair == [':', ']'])
            {
                let name: String = pattern[index + 2..index + 2 + offset].iter().collect();
                matched |= match name.as_str() {
                    "alnum" => value.is_ascii_alphanumeric(),
                    "alpha" => value.is_ascii_alphabetic(),
                    "blank" => matches!(value, ' ' | '\t'),
                    "cntrl" => value.is_ascii_control(),
                    "digit" => value.is_ascii_digit(),
                    "graph" => value.is_ascii_graphic(),
                    "lower" => value.is_ascii_lowercase(),
                    "print" => value.is_ascii_graphic() || value == ' ',
                    "punct" => value.is_ascii_punctuation(),
                    "space" => value.is_ascii_whitespace(),
                    "upper" => value.is_ascii_uppercase(),
                    "xdigit" => value.is_ascii_hexdigit(),
                    _ => false,
                };
                index += offset + 4;
                continue;
            }
        }
        if pattern.get(index + 1) == Some(&'-')
            && pattern.get(index + 2).is_some_and(|end| *end != ']')
        {
            matched |= pattern[index] <= value && value <= pattern[index + 2];
            index += 3;
        } else {
            matched |= pattern[index] == value;
            index += 1;
        }
    }
    // An unmatched bracket is a literal, as in the client glob implementation.
    (value == '[').then_some(start + 1)
}

pub(crate) fn include_paths(
    pattern: &str,
    home: &Path,
    ssh_directory: &Path,
    program_data: Option<&Path>,
) -> Result<Vec<PathBuf>, String> {
    let path = if cfg!(windows) && pattern.starts_with("__PROGRAMDATA__") {
        // OpenSSH globs the marker's own component before resolving ProgramData.
        if pattern
            .split(['/', '\\'])
            .next()
            .unwrap()
            .contains(['*', '?'])
        {
            return Err(
                "Include 的 ProgramData 前缀含通配符，静态检测可能遗漏别名，连接时由 OpenSSH 解析。"
                    .to_owned(),
            );
        }
        let program_data = program_data
            .ok_or_else(|| "无法读取 ProgramData，Include 静态检测可能遗漏别名。".to_owned())?;
        // The bundled Windows client reads ProgramData through the narrow CRT
        // environment, so non-ASCII values depend on its active code page.
        if !program_data.to_str().is_some_and(str::is_ascii) {
            return Err(
                "ProgramData 含非 ASCII 字符，Windows OpenSSH 的路径编码可能不同，静态检测未完成。"
                    .to_owned(),
            );
        }
        // Windows OpenSSH recognizes this exact prefix before adding ~/.ssh and
        // concatenates the suffix, even when it has no path separator.
        let mut expanded = program_data.as_os_str().to_os_string();
        // Verbatim Windows paths require backslashes for component traversal.
        expanded.push(pattern["__PROGRAMDATA__".len()..].replace('/', "\\"));
        let path = PathBuf::from(expanded);
        // SSH starts in the user's home, including for relative ProgramData values.
        let path = if path.is_absolute() {
            path
        } else {
            home.join(path)
        };
        if !path.is_absolute() {
            return Err(
                "无法确定 ProgramData 的绝对路径，Include 静态检测可能遗漏别名。".to_owned(),
            );
        }
        path
    } else if let Some(relative) = pattern
        .strip_prefix("~/")
        .or_else(|| pattern.strip_prefix("~\\"))
    {
        home.join(relative)
    } else if pattern.starts_with('~') {
        return Err("Include 含其他用户的主目录缩写，请使用绝对路径。".to_owned());
    } else {
        let path = PathBuf::from(pattern);
        if path.is_absolute() {
            path
        } else {
            ssh_directory.join(path)
        }
    };
    let mut paths = vec![PathBuf::new()];
    for component in path.components() {
        if let Component::Normal(name) = component {
            let pattern = name.to_string_lossy();
            if pattern.contains(['*', '?', '[']) {
                let mut matches = Vec::new();
                for directory in paths {
                    let entries = match fs::read_dir(directory) {
                        Ok(entries) => entries,
                        Err(error)
                            if matches!(
                                error.kind(),
                                std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory
                            ) =>
                        {
                            continue
                        }
                        Err(error) => return Err(format!("无法读取 Include 目录（{error}）。")),
                    };
                    for (index, entry) in entries.enumerate() {
                        if index >= 4096 {
                            return Err("Include 目录条目数量达到检测上限。".to_owned());
                        }
                        let entry =
                            entry.map_err(|error| format!("Include 目录读取失败（{error}）。"))?;
                        let name = entry.file_name();
                        let name = name.to_string_lossy();
                        if name.starts_with('.') && !pattern.starts_with('.') {
                            continue;
                        }
                        // The bundled OpenSSH glob compares wildcard components case-sensitively,
                        // including on Windows. Literal components retain filesystem lookup rules.
                        if include_component_matches(&pattern, &name) {
                            matches.push(entry.path());
                            if matches.len() >= MAX_CONFIG_FILES {
                                return Err("Include 匹配文件数量达到检测上限。".to_owned());
                            }
                        }
                    }
                }
                matches.sort();
                paths = matches;
                continue;
            }
        }
        for path in &mut paths {
            path.push(component.as_os_str());
        }
    }
    Ok(paths.into_iter().filter(|path| path.is_file()).collect())
}

#[derive(Default)]
struct HostValues {
    route: Option<route::ConnectionRoute>,
    uses_original_name: bool,
    address: Option<String>,
    user: Option<String>,
    port: Option<u16>,
    identity_file: Option<String>,
    declared: bool,
    identities: Vec<IdentitySource>,
    fingerprint: Sha256,
    jumps: Vec<String>,
    first_proxy_is_local: Option<bool>,
}

fn host_matches(patterns: &[String], alias: &str) -> bool {
    let mut positive = false;
    for pattern in patterns {
        if let Some(excluded) = pattern.strip_prefix('!') {
            if wildcard_matches(excluded, alias) {
                return false;
            }
        } else if wildcard_matches(pattern, alias) {
            positive = true;
        }
    }
    positive
}

fn evaluate(
    file: &ConfigFile,
    alias: &str,
    values: &mut HostValues,
    mut active: bool,
    local_user: &str,
) {
    for directive in &file.directives {
        match directive {
            Directive::Host(patterns) => {
                active = host_matches(patterns, alias);
                if active && patterns.iter().any(|pattern| pattern == alias) {
                    values.declared = true;
                }
            }
            Directive::MatchAll => active = true,
            Directive::MatchStatic(conditions) => {
                active = conditions.iter().all(|condition| {
                    let value = match condition.field.as_str() {
                        "originalhost" => alias,
                        "host" => values.address.as_deref().unwrap_or(alias),
                        "user" => values.user.as_deref().unwrap_or(local_user),
                        _ => local_user,
                    };
                    let matched = host_matches(&condition.patterns, value);
                    matched != condition.negated
                });
            }
            Directive::MatchUnknown => active = false,
            Directive::Include(files) if active => {
                for included in files {
                    // OpenSSH restores the parent's Host/Match context after Include.
                    evaluate(included, alias, values, active, local_user);
                }
            }
            Directive::Value {
                keyword,
                value,
                local_proxy,
            } if active => {
                // OpenSSH expands these tokens using the name on the command line.
                values.uses_original_name |= value.contains("%n") || value.contains("%k");
                values
                    .fingerprint
                    .update((keyword.len() as u64).to_le_bytes());
                values.fingerprint.update(keyword.as_bytes());
                values
                    .fingerprint
                    .update((value.len() as u64).to_le_bytes());
                values.fingerprint.update(value.as_bytes());
                // These options share first-value precedence, including an explicit "none".
                if (keyword == "proxycommand" || keyword == "proxyjump") && values.first_proxy_is_local.is_none() {
                    values.first_proxy_is_local = Some(*local_proxy);
                    values.route = Some(if value.eq_ignore_ascii_case("none") { route::ConnectionRoute::Direct }
                        else if keyword == "proxyjump" {
                            let chain: Vec<String> = value.split(',').map(str::to_owned).collect();
                            values.jumps = chain.clone();
                            route::ConnectionRoute::Jump { chain }
                        } else {
                            values.jumps.push(String::new());
                            route::ConnectionRoute::Proxy { command: value.clone() }
                        });
                }
                match keyword.as_str() {
                    "hostname" => {
                        values.address.get_or_insert_with(|| value.clone());
                    }
                    "user" => {
                        values.user.get_or_insert_with(|| value.clone());
                    }
                    "port" => {
                        values.port.get_or_insert(value.parse().unwrap());
                    }
                    "identityfile" => {
                        values.identity_file.get_or_insert_with(|| value.clone());
                        values.identities.push(IdentitySource {
                            path: value.clone(),
                            source: edit::display_path(&file.path),
                        });
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

fn preview_value(value: &str, alias: &str, address: &str, user: &str, home: &Path) -> String {
    let mut result = String::new();
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        if character != '%' {
            result.push(character);
            continue;
        }
        match characters.next() {
            Some('%') => result.push('%'),
            Some('h') => result.push_str(address),
            Some('n') => result.push_str(alias),
            Some('r') => result.push_str(user),
            Some('d') => result.push_str(&home.to_string_lossy()),
            Some(other) => {
                result.push('%');
                result.push(other);
            }
            None => result.push('%'),
        }
    }
    if let Some(relative) = result
        .strip_prefix("~/")
        .or_else(|| result.strip_prefix("~\\"))
    {
        home.join(relative).to_string_lossy().into_owned()
    } else {
        result
    }
}

#[cfg(test)]
fn read_config(home: &Path, default_user: &str) -> ConfigDiscovery {
    read_config_with_system(home, default_user, None)
}

#[cfg(test)]
fn read_config_with_system(
    home: &Path,
    default_user: &str,
    system: Option<&Path>,
) -> ConfigDiscovery {
    read_candidate(home, default_user, system, None, None, &[])
}

fn read_candidate(
    home: &Path,
    default_user: &str,
    system: Option<&Path>,
    replacement: Option<(&Path, &[u8])>,
    root: Option<&Path>,
    extra: &[String],
) -> ConfigDiscovery {
    let ssh_directory = home.join(".ssh");
    let path = root
        .map(Path::to_path_buf)
        .unwrap_or_else(|| ssh_directory.join("config"));
    let mut reader = ConfigReader {
        home,
        replacement,
        declarations: Vec::new(),
        personal: true,
        source_digests: Default::default(),
        ssh_directory,
        revision: Sha256::new(),
        remaining_bytes: MAX_CONFIG_BYTES,
        files: 0,
        warnings: Vec::new(),
        complete: true,
        aliases: Vec::new(),
        seen_aliases: HashSet::new(),
    };
    let mut files = Vec::new();
    match reader.read(&path, &mut Vec::new()) {
        Ok(file) => files.push(file),
        Err(message) => {
            if path.try_exists().is_ok_and(|exists| !exists) {
                reader
                    .warnings
                    .push("当前用户的 .ssh/config 尚不存在。".into());
            } else {
                reader.warn(&message);
            }
        }
    }
    reader.personal = false;
    if let Some(system_path) = system.filter(|_| root.is_none()) {
        if system_path.is_file() {
            if let Some(directory) = system_path.parent() {
                reader.ssh_directory = directory.to_path_buf();
            }
            match reader.read(system_path, &mut Vec::new()) {
                Ok(file) => files.push(file),
                Err(message) => reader.warn(&message),
            }
        }
    }
    let writable = reader
        .warnings
        .iter()
        .all(|message| message == "当前用户的 .ssh/config 尚不存在。");
    let chain_revision = format!("{:x}", reader.revision.finalize());
    let mut hosts = Vec::new();
    let mut dependencies = std::collections::HashMap::new();
    let mut original_name_targets = Vec::new();
    let mut extra_aliases: Vec<_> = extra
        .iter()
        .filter(|alias| {
            explicit_alias(alias) && alias.len() <= 253 && !reader.seen_aliases.contains(*alias)
        })
        .take(MAX_HOSTS)
        .collect();
    extra_aliases.sort();
    extra_aliases.dedup();
    for alias in reader.aliases.iter().chain(extra_aliases.iter().copied()) {
        let mut values = HostValues::default();
        for file in &files {
            evaluate(file, alias, &mut values, true, default_user);
        }
        if values.uses_original_name && extra.contains(alias) {
            original_name_targets.push(alias.clone());
        }
        if !values.declared {
            dependencies.insert(
                alias.clone(),
                (format!("{:x}", values.fingerprint.finalize()), values.jumps),
            );
            continue;
        }
        let user = values.user.unwrap_or_else(|| default_user.to_owned());
        let address = preview_value(
            values.address.as_deref().unwrap_or(alias),
            alias,
            alias,
            &user,
            home,
        );
        let identity_file = values
            .identity_file
            .map(|identity| preview_value(&identity, alias, &address, &user, home));
        let declarations: Vec<_> = reader
            .declarations
            .iter()
            .filter(|(name, _)| name.eq_ignore_ascii_case(alias))
            .map(|(_, block)| block)
            .collect();
        let source_paths = declarations
            .iter()
            .map(|b| edit::display_path(&b.path))
            .collect();
        let block = match declarations.as_slice() {
            [first, ..]
                if declarations.len() > 1
                    && first.single
                    && declarations[1..].iter().all(|other| !other.single || other.path != first.path)
                    && first.personal
                    && writable
                    && fs::canonicalize(&path).unwrap_or_else(|_| path.clone()) == first.path
                    && !edit::system_source(&first.path, system) =>
            {
                Some((**first).clone())
            }
            [one]
                if one.personal
                    && one.single
                    && writable
                    && !edit::system_source(&one.path, system) =>
            {
                Some((**one).clone())
            }
            _ => None,
        };
        let (local_identities, local_proxy_configured) = block
            .as_ref()
            .and_then(|b| edit::local_fields(&files, b))
            .unwrap_or_default();
        let edit_reason = if block.is_some() {
            String::new()
        } else if !writable {
            reader.warnings.join(" ")
        } else {
            "该别名来自系统配置、共享 Host 块或重复声明，请打开来源文件编辑。".into()
        };
        dependencies.insert(
            alias.clone(),
            (format!("{:x}", values.fingerprint.finalize()), values.jumps),
        );
        hosts.push(ConfigHost {
            route: values.route.unwrap_or_default(),
            referenced_by: Vec::new(),
            can_override: writable && block.is_none(),
            is_override: block.is_some() && declarations.len() > 1,
            editable: block.is_some(),
            block,
            source_paths,
            edit_reason,
            local_identities,
            local_proxy_configured,
            local_proxy_effective: values.first_proxy_is_local.unwrap_or(false),
            identity_files: values.identities,
            target_revision: String::new(),
            alias: alias.clone(),
            address,
            port: values.port.unwrap_or(22),
            user,
            identity_file,
        });
    }
    fn collect_references(file: &ConfigFile, mut labels: Vec<String>, refs: &mut std::collections::BTreeMap<String, Vec<String>>) {
        for directive in &file.directives {
            match directive {
                Directive::Host(patterns) => labels = patterns.clone(),
                Directive::Include(children) => for child in children { collect_references(child, labels.clone(), refs); },
                Directive::Value { keyword, value, .. } if keyword == "proxyjump" && !value.eq_ignore_ascii_case("none") => {
                    for hop in value.split(',') {
                        refs.entry(route::jump_alias(hop)).or_default().extend(labels.iter().cloned());
                    }
                }
                _ => {}
            }
        }
    }
    let mut references = std::collections::BTreeMap::new();
    for file in &files { collect_references(file, vec!["全局规则".into()], &mut references); }
    for host in &hosts {
        for hop in host.route.dependencies() { references.entry(hop).or_default().push(host.alias.clone()); }
    }
    for host in &mut hosts {
        host.referenced_by = references.remove(&host.alias.to_ascii_lowercase()).unwrap_or_default();
        host.referenced_by.sort(); host.referenced_by.dedup();
    }
    let target_revisions = extra
        .iter()
        .take(MAX_HOSTS)
        .map(|alias| {
            let token = if writable && !files.iter().any(edit::has_match) {
                edit::target_revision(alias, &dependencies, &chain_revision)
            } else {
                chain_revision.clone()
            };
            (alias.clone(), token)
        })
        .collect();
    for host in &mut hosts {
        host.target_revision = if writable {
            edit::target_revision(&host.alias, &dependencies, &chain_revision)
        } else {
            chain_revision.clone()
        };
    }
    let message = format!(
        "已从 SSH config 识别 {} 个主机别名。{}",
        hosts.len(),
        reader.warnings.join(" ")
    );
    ConfigDiscovery {
        path: Some(path.to_string_lossy().into_owned()),
        hosts,
        message,
        complete: reader.complete,
        revision: chain_revision,
        writable,
        source_digests: reader.source_digests,
        target_revisions,
        original_name_targets,
        declarations: reader.declarations,
        #[cfg(test)]
        matching_directives: dependencies,
    }
}

pub(crate) fn discover(home: Option<&Path>) -> ConfigDiscovery {
    discover_targets(home, &[])
}

fn absolute_file(path: &Path) -> Result<PathBuf, String> {
    let absolute = std::path::absolute(path)
        .map_err(|error| format!("自选 SSH 配置路径 {} 无法解析：{error}", path.display()))?;
    match fs::metadata(&absolute) {
        Ok(metadata) if !metadata.is_file() => {
            Err(format!("自选 SSH 配置需要指定文件：{}", absolute.display()))
        }
        Ok(_) => Ok(absolute),
        Err(error)
            if error.kind() == std::io::ErrorKind::NotFound
                && absolute.parent().is_some_and(Path::is_dir) =>
        {
            Ok(absolute)
        }
        Err(error) => Err(format!(
            "自选 SSH 配置路径 {} 无法访问：{error}",
            absolute.display()
        )),
    }
}

pub(crate) fn selected_file() -> Result<Option<PathBuf>, String> {
    std::env::var_os("SUTERM_SSH_CONFIG")
        .filter(|path| !path.is_empty())
        .map(|path| absolute_file(Path::new(&path)))
        .transpose()
}

pub(super) fn discover_targets(home: Option<&Path>, targets: &[String]) -> ConfigDiscovery {
    let unavailable = |message| ConfigDiscovery {
        path: None,
        hosts: Vec::new(),
        revision: "unavailable".into(),
        writable: false,
        source_digests: Default::default(),
        target_revisions: Default::default(),
        original_name_targets: Vec::new(),
        declarations: Vec::new(),
        #[cfg(test)]
        matching_directives: Default::default(),
        message,
        complete: false,
    };
    let Some(home) = home else {
        return unavailable("无法确定当前用户目录，请检查用户环境设置。".into());
    };
    let selected = match selected_file() {
        Ok(selected) => selected,
        Err(message) => return unavailable(message),
    };
    let (default_user, system) = user_and_system();
    read_candidate(
        home,
        &default_user,
        system.as_deref(),
        None,
        selected.as_deref(),
        targets,
    )
}

pub(crate) fn user_and_system() -> (String, Option<PathBuf>) {
    let default_user = std::env::var("USERNAME")
        .ok()
        .filter(|name| !name.trim().is_empty())
        .or_else(|| {
            std::env::var("USER")
                .ok()
                .filter(|name| !name.trim().is_empty())
        })
        .unwrap_or_else(|| "当前用户".to_owned());
    let system = if cfg!(windows) {
        std::env::var_os("ProgramData").map(|path| PathBuf::from(path).join("ssh/ssh_config"))
    } else {
        Some(PathBuf::from("/etc/ssh/ssh_config"))
    };
    (default_user, system)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(config: &str) -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        fs::create_dir(home.path().join(".ssh")).unwrap();
        fs::write(home.path().join(".ssh/config"), config).unwrap();
        home
    }

    #[test]
    fn config_snapshot_identifies_alias_sensitive_target_rules() {
        let home = fixture("Host alpha\n IdentityFile ~/.ssh/key-%n\nHost beta\n Port 2222\n");
        let targets = vec![String::from("alpha"), String::from("beta")];
        let config = read_candidate(home.path(), "local", None, None, None, &targets);
        assert_eq!(config.original_name_targets, ["alpha"]);
    }

    #[test]
    fn explicit_aliases_follow_first_value_defaults_and_negated_patterns() {
        let home = fixture("User global\nHost alpha beta\n HostName node-%h.test\n Port 2202\n User later\n IdentityFile ~/.ssh/id_%n\nHost alpha\n Port 9999\nHost * !beta\n HostName fallback\nHost bad !bad\n User excluded\n");
        let found = read_config(home.path(), "local");
        assert_eq!(found.hosts.len(), 2);
        assert_eq!(found.hosts[0].alias, "alpha");
        assert_eq!(found.hosts[0].address, "node-alpha.test");
        assert_eq!(found.hosts[0].port, 2202);
        assert_eq!(found.hosts[0].user, "global");
        assert!(found.hosts[0]
            .identity_file
            .as_ref()
            .unwrap()
            .ends_with("id_alpha"));
        assert_eq!(found.hosts[1].alias, "beta");
    }

    #[test]
    fn includes_support_sorted_globs_home_paths_and_cycles() {
        let home = fixture("Include conf.d/*.conf\nInclude ~/.ssh/config\nHost final\n");
        let snippets = home.path().join(".ssh/conf.d");
        fs::create_dir(&snippets).unwrap();
        fs::write(snippets.join("20.conf"), "Host beta\n Port 2202\n").unwrap();
        fs::write(snippets.join("10.conf"), "Host alpha\n User alice\n").unwrap();
        let found = read_config(home.path(), "local");
        assert_eq!(
            found
                .hosts
                .iter()
                .map(|host| host.alias.as_str())
                .collect::<Vec<_>>(),
            vec!["alpha", "beta", "final"]
        );
        assert_eq!(found.hosts[0].user, "alice");
        assert_eq!(found.hosts[1].port, 2202);
        assert!(found.message.contains("循环 Include"));
    }

    #[test]
    fn include_wildcards_match_filename_case_on_every_platform() {
        for (pattern, alias) in [
            ("*.CONF", "uppercase-extension"),
            ("?.CONF", "uppercase-extension"),
            ("*.conf", "lowercase-extension"),
            ("?.conf", "lowercase-extension"),
        ] {
            let home = fixture(&format!("Include conf.d/{pattern}\n"));
            let snippets = home.path().join(".ssh/conf.d");
            fs::create_dir(&snippets).unwrap();
            fs::write(snippets.join("A.conf"), "Host lowercase-extension\n").unwrap();
            fs::write(snippets.join("B.CONF"), "Host uppercase-extension\n").unwrap();
            let found = read_config(home.path(), "local");
            assert!(found.complete, "{pattern}: {}", found.message);
            assert_eq!(found.hosts.len(), 1, "{pattern}");
            assert_eq!(found.hosts[0].alias, alias, "{pattern}");
        }
    }

    #[test]
    fn include_wildcards_require_explicit_leading_dots_per_path_component() {
        for (pattern, alias) in [
            ("*.conf", "visible-file"),
            (".*.conf", "hidden-file"),
            ("*/*.conf", "visible-directory"),
            (".*/*.conf", "hidden-directory"),
        ] {
            let home = fixture(&format!("Include conf.d/{pattern}\n"));
            let snippets = home.path().join(".ssh/conf.d");
            fs::create_dir(&snippets).unwrap();
            fs::write(snippets.join("visible.conf"), "Host visible-file\n").unwrap();
            fs::write(snippets.join(".hidden.conf"), "Host hidden-file\n").unwrap();
            for (directory, alias) in [
                ("visible", "visible-directory"),
                (".hidden", "hidden-directory"),
            ] {
                fs::create_dir(snippets.join(directory)).unwrap();
                fs::write(
                    snippets.join(directory).join("nested.conf"),
                    format!("Host {alias}\n"),
                )
                .unwrap();
            }
            let found = read_config(home.path(), "local");
            assert!(found.complete, "{pattern}: {}", found.message);
            assert_eq!(found.hosts.len(), 1, "{pattern}");
            assert_eq!(found.hosts[0].alias, alias, "{pattern}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn literal_include_paths_keep_windows_filesystem_case_lookup() {
        let home = fixture("Include conf.d/a.CONF\n");
        let snippets = home.path().join(".ssh/conf.d");
        fs::create_dir(&snippets).unwrap();
        fs::write(snippets.join("A.conf"), "Host literal-include\n").unwrap();
        let found = read_config(home.path(), "local");
        assert!(found.complete, "{}", found.message);
        assert_eq!(found.hosts.len(), 1);
        assert_eq!(found.hosts[0].alias, "literal-include");
    }

    #[cfg(windows)]
    #[test]
    fn programdata_includes_expand_before_literal_and_wildcard_lookup() {
        let home = fixture("");
        let program_data = home.path().join("Program Data");
        let directory = program_data.join("ssh");
        fs::create_dir_all(&directory).unwrap();
        let first = directory.join("10.conf");
        let second = directory.join("20.conf");
        let unicode = directory.join("中文配置");
        fs::write(&first, "Host first\n").unwrap();
        fs::write(&second, "Host second\n").unwrap();
        fs::write(&unicode, "Host unicode\n").unwrap();
        for (pattern, expected) in [
            ("__PROGRAMDATA__/ssh/10.conf", vec![first.clone()]),
            ("__PROGRAMDATA__\\ssh\\10.conf", vec![first.clone()]),
            ("__PROGRAMDATA__//ssh//10.conf", vec![first.clone()]),
            ("__PROGRAMDATA__/ssh/中文配置", vec![unicode]),
            (
                "__PROGRAMDATA__/ssh/*.conf",
                vec![first.clone(), second.clone()],
            ),
            (
                "__PROGRAMDATA__\\ssh\\*.conf",
                vec![first.clone(), second.clone()],
            ),
            ("__PROGRAMDATA__/ssh/missing.conf", Vec::new()),
        ] {
            let paths = include_paths(
                pattern,
                home.path(),
                &home.path().join(".ssh"),
                Some(Path::new("Program Data")),
            )
            .unwrap();
            assert_eq!(paths, expected, "{pattern}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn verbatim_programdata_paths_support_include_separators_and_globs() {
        let home = fixture("");
        let directory = home.path().join("Program Data/ssh");
        fs::create_dir_all(&directory).unwrap();
        let first = directory.join("10.conf");
        let second = directory.join("20.conf");
        fs::write(&first, "Host first\n").unwrap();
        fs::write(&second, "Host second\n").unwrap();
        let program_data = fs::canonicalize(directory.parent().unwrap()).unwrap();
        assert!(matches!(
            program_data.components().next(),
            Some(Component::Prefix(prefix)) if prefix.kind().is_verbatim()
        ));
        let first = fs::canonicalize(first).unwrap();
        let second = fs::canonicalize(second).unwrap();
        let both = vec![first.clone(), second];
        for (pattern, expected) in [
            ("__PROGRAMDATA__/ssh/10.conf", vec![first]),
            ("__PROGRAMDATA__\\ssh\\*.conf", both.clone()),
            ("__PROGRAMDATA__/ssh/*.conf", both.clone()),
            ("__PROGRAMDATA__/ssh\\*.conf", both.clone()),
            ("__PROGRAMDATA__\\ssh/*.conf", both.clone()),
            ("__PROGRAMDATA__//ssh//*.conf", both.clone()),
            ("__PROGRAMDATA__/s?h/*.conf", both.clone()),
            ("__PROGRAMDATA__/ssh/./*.conf", both.clone()),
            ("__PROGRAMDATA__/ssh/../ssh/*.conf", both),
        ] {
            let paths = include_paths(
                pattern,
                home.path(),
                &home.path().join(".ssh"),
                Some(&program_data),
            )
            .unwrap();
            let actual = paths
                .into_iter()
                .map(fs::canonicalize)
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            assert_eq!(actual, expected, "{pattern}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn programdata_prefix_keeps_openssh_case_and_suffix_rules() {
        let home = fixture("");
        let program_data = Path::new("Program Data");
        let appended = home.path().join("Program Data-extra.conf");
        fs::write(&appended, "Host appended\n").unwrap();
        assert_eq!(
            include_paths(
                "__PROGRAMDATA__-extra.conf",
                home.path(),
                &home.path().join(".ssh"),
                Some(&program_data),
            )
            .unwrap(),
            vec![appended],
        );

        let literal_directory = home.path().join(".ssh/__programdata__/ssh");
        fs::create_dir_all(&literal_directory).unwrap();
        let literal = literal_directory.join("included.conf");
        fs::write(&literal, "Host literal\n").unwrap();
        for prefix in ["__programdata__", "__ProgramData__", "./__PROGRAMDATA__"] {
            let paths = include_paths(
                &format!("{prefix}/ssh/included.conf"),
                home.path(),
                &home.path().join(".ssh"),
                Some(&program_data),
            )
            .unwrap();
            assert_eq!(paths.len(), 1, "{prefix}");
            assert_eq!(
                fs::canonicalize(&paths[0]).unwrap(),
                fs::canonicalize(&literal).unwrap(),
                "{prefix}",
            );
        }
    }

    #[cfg(windows)]
    #[test]
    fn relative_programdata_values_use_the_ssh_working_directory() {
        let home = fixture("");
        let directory = home.path().join("Program Data/ssh");
        fs::create_dir_all(&directory).unwrap();
        let included = directory.join("included.conf");
        fs::write(&included, "Host relative\n").unwrap();
        assert_eq!(
            include_paths(
                "__PROGRAMDATA__/ssh/included.conf",
                home.path(),
                &home.path().join(".ssh"),
                Some(Path::new("Program Data")),
            )
            .unwrap(),
            vec![included],
        );
        let empty = home.path().join("-empty.conf");
        fs::write(&empty, "Host empty\n").unwrap();
        assert_eq!(
            include_paths(
                "__PROGRAMDATA__-empty.conf",
                home.path(),
                &home.path().join(".ssh"),
                Some(Path::new("")),
            )
            .unwrap(),
            vec![empty],
        );
    }

    #[cfg(windows)]
    #[test]
    fn unavailable_programdata_leaves_include_scan_incomplete() {
        let home = fixture("Include __PROGRAMDATA__/ssh/included.conf\n");
        for program_data in [None, Some(Path::new("Z:relative"))] {
            assert!(include_paths(
                "__PROGRAMDATA__/ssh/included.conf",
                home.path(),
                &home.path().join(".ssh"),
                program_data,
            )
            .unwrap_err()
            .contains("ProgramData"));
        }
    }

    #[cfg(windows)]
    #[test]
    fn programdata_encoding_uncertainty_leaves_alias_absence_undetermined() {
        let home = fixture("");
        let program_data = home.path().join("Program Data 中文");
        fs::create_dir_all(program_data.join("ssh")).unwrap();
        fs::write(program_data.join("ssh/included.conf"), "Host included\n").unwrap();
        assert!(include_paths(
            "__PROGRAMDATA__/ssh/included.conf",
            home.path(),
            &home.path().join(".ssh"),
            Some(&program_data),
        )
        .unwrap_err()
        .contains("路径编码"));
    }

    #[cfg(windows)]
    #[test]
    fn wildcards_in_the_programdata_component_leave_alias_absence_undetermined() {
        let home = fixture("");
        let program_data = home.path().join("Program Data");
        fs::create_dir_all(program_data.join("ssh")).unwrap();
        fs::write(home.path().join("Program Datasuffix.conf"), "Host suffix\n").unwrap();
        fs::write(program_data.join("ssh/included.conf"), "Host included\n").unwrap();
        for pattern in [
            "__PROGRAMDATA__*.conf",
            "__PROGRAMDATA__?uffix.conf",
            "__PROGRAMDATA__*/ssh/included.conf",
            "__PROGRAMDATA__*\\ssh\\included.conf",
        ] {
            assert!(include_paths(
                pattern,
                home.path(),
                &home.path().join(".ssh"),
                Some(&program_data),
            )
            .unwrap_err()
            .contains("通配符"));
        }
    }

    #[test]
    fn deterministic_match_filters_include_without_executing_commands() {
        let home = fixture("Host target\n HostName actual.test\nMatch originalhost target localuser local\n Include included.conf\nMatch host actual.test user local\n Port 2222\n");
        fs::write(
            home.path().join(".ssh/included.conf"),
            "Host target\n User local\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert!(found.complete);
        assert_eq!(found.hosts[0].port, 2222);
        assert_eq!(found.hosts[0].user, "local");
    }

    #[test]
    fn system_config_is_applied_after_user_config_and_changes_revision() {
        let home = fixture("Host shared\n User from-user\n");
        let system = home.path().join("system-config");
        fs::write(
            &system,
            "Host shared\n User from-system\n Port 2222\nHost system-only\n HostName system.test\n",
        )
        .unwrap();
        let first = read_config_with_system(home.path(), "local", Some(&system));
        assert_eq!(first.hosts[0].user, "from-user");
        assert_eq!(first.hosts[0].port, 2222);
        assert_eq!(first.hosts[1].alias, "system-only");
        fs::write(&system, "Host system-only\n Port 2200\n").unwrap();
        let second = read_config_with_system(home.path(), "local", Some(&system));
        assert_ne!(first.revision, second.revision);
    }

    #[test]
    fn include_match_set_and_missing_literal_changes_invalidate_revision() {
        let home = fixture("Include conf.d/*.conf optional.conf\nHost explicit\n");
        let initial = read_config(home.path(), "local").revision;
        let snippets = home.path().join(".ssh/conf.d");
        fs::create_dir(&snippets).unwrap();
        let included = snippets.join("added.conf");
        fs::write(&included, "Host added\n Port 2200\n").unwrap();
        assert_ne!(read_config(home.path(), "local").revision, initial);
        fs::remove_file(&included).unwrap();
        assert_eq!(read_config(home.path(), "local").revision, initial);
        fs::write(home.path().join(".ssh/optional.conf"), "Host optional\n").unwrap();
        assert_ne!(read_config(home.path(), "local").revision, initial);
    }

    #[test]
    fn include_bracket_patterns_are_statically_expanded() {
        for pattern in ["[ab]", "[a-c]", "[!c]", "[^c]", "[[:alpha:]]"] {
            let home = fixture(&format!("Include conf.d/{pattern}.conf\nHost explicit\n"));
            let snippets = home.path().join(".ssh/conf.d");
            fs::create_dir(&snippets).unwrap();
            fs::write(snippets.join("a.conf"), "Host included\n").unwrap();
            let found = read_config(home.path(), "local");
            assert!(found.complete, "{pattern}");
            assert_eq!(found.hosts[0].alias, "included", "{pattern}");
        }
        assert!(include_component_matches("[[]a", "[a"));
        assert!(include_component_matches("[a", "[a"));
        assert!(!include_component_matches("[!a]", "a"));
    }

    #[test]
    fn conditional_includes_restore_the_parent_context() {
        let home = fixture("Host target\n Include included.conf\n User parent\nHost untouched\n");
        fs::write(
            home.path().join(".ssh/included.conf"),
            "Host hidden\n Port 2222\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert_eq!(
            found
                .hosts
                .iter()
                .map(|host| host.alias.as_str())
                .collect::<Vec<_>>(),
            vec!["target", "untouched"]
        );
        assert_eq!(found.hosts[0].user, "parent");
        assert_eq!(found.hosts[1].user, "local");
    }

    #[test]
    fn match_all_includes_discover_aliases_and_restore_parent_context() {
        let home = fixture("Host before\n User before-user\nMatch all\n Include included.conf\n User parent-user\nHost after\n");
        fs::write(
            home.path().join(".ssh/included.conf"),
            "Host included\n HostName included.test\n User included-user\n Port 2222\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert!(found.complete);
        assert_eq!(found.hosts.len(), 3);
        assert_eq!(found.hosts[1].alias, "included");
        assert_eq!(found.hosts[1].address, "included.test");
        assert_eq!(found.hosts[1].user, "included-user");
        assert_eq!(found.hosts[1].port, 2222);
        assert_eq!(found.hosts[2].user, "parent-user");
    }

    #[test]
    fn wildcard_hosts_and_dynamic_includes_leave_alias_absence_undetermined() {
        let wildcard = fixture(
            "Host explicit\nHost node-* !node-excluded\n User dynamic\nHost *\n Port 2222\n",
        );
        let found = read_config(wildcard.path(), "local");
        assert!(!found.complete);
        assert_eq!(found.hosts.len(), 1);
        assert_eq!(found.hosts[0].alias, "explicit");

        let dynamic = fixture("Include ${SUTERM_TEST_CONFIG}\nHost explicit\n");
        let found = read_config(dynamic.path(), "local");
        assert!(!found.complete);
        assert_eq!(found.hosts.len(), 1);
    }

    #[test]
    fn include_directory_limit_is_reported_as_an_incomplete_scan() {
        let home = fixture("Include conf.d/*.conf\nHost explicit\n");
        let directory = home.path().join(".ssh/conf.d");
        fs::create_dir(&directory).unwrap();
        for index in 0..4097 {
            fs::write(directory.join(format!("{index}.txt")), "").unwrap();
        }
        let found = read_config(home.path(), "local");
        assert!(!found.complete);
        assert!(found.message.contains("目录条目数量"));
    }

    #[test]
    fn match_exec_is_kept_as_a_static_preview_boundary() {
        let home = fixture("Host safe\n HostName safe.test\nMatch exec \"never-run-this\"\n Include dynamic.conf\n User dynamic\nHost next\n Port 2200\n");
        fs::write(
            home.path().join(".ssh/dynamic.conf"),
            "Host dynamic-alias\n HostName dynamic.test\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert!(!found.complete);
        assert_eq!(found.hosts.len(), 2);
        assert_eq!(found.hosts[0].user, "local");
        assert_eq!(found.hosts[1].port, 2200);
        assert!(found.message.contains("Match"));
    }

    #[test]
    fn quoted_paths_equals_comments_and_invalid_lines_are_reported() {
        let home = fixture("\u{feff}Host=alpha ALPHA\n HostName = alpha.test # comment\n IdentityFile \"C:\\Users\\sample user\\.ssh\\private key\"\n Port bad\n BadLine\nHost wildcard* ?\nHost \"broken\n");
        let found = read_config(home.path(), "local");
        assert_eq!(found.hosts.len(), 2);
        assert_eq!(found.hosts[0].address, "alpha.test");
        assert_eq!(
            found.hosts[0].identity_file.as_deref(),
            Some("C:\\Users\\sample user\\.ssh\\private key")
        );
        assert!(found.message.contains("无效端口"));
        assert!(found.message.contains("缺少参数"));
        assert!(found.message.contains("引号格式异常"));
    }

    #[test]
    fn trailing_config_whitespace_matches_openssh_preprocessing() {
        for suffix in ["\u{000c}", "\t \r\u{000c} \t\r", "\u{000c}\u{000c}"] {
            let home = fixture(&format!(
                "Host ff-host{suffix}\n HostName ff.test{suffix}\n User ff-user{suffix}\n Port 2222{suffix}\n IdentityFile ~/.ssh/id_ff{suffix}"
            ));
            let found = read_config(home.path(), "local");
            assert!(found.complete, "{suffix:?}: {}", found.message);
            assert_eq!(found.hosts.len(), 1, "{suffix:?}");
            assert_eq!(found.hosts[0].alias, "ff-host");
            assert_eq!(found.hosts[0].address, "ff.test");
            assert_eq!(found.hosts[0].user, "ff-user");
            assert_eq!(found.hosts[0].port, 2222);
            assert_eq!(
                found.hosts[0].identity_file.as_deref(),
                Some(home.path().join(".ssh/id_ff").to_str().unwrap())
            );
        }
    }

    #[test]
    fn include_paths_strip_only_trailing_openssh_whitespace() {
        for pattern in ["hosts/included.conf", "hosts/*.conf"] {
            let home = fixture(&format!("Include {pattern}\u{000c} \t\r\n"));
            let directory = home.path().join(".ssh/hosts");
            fs::create_dir(&directory).unwrap();
            fs::write(
                directory.join("included.conf"),
                "Host included\u{000c}\r\n User \"quoted\u{000c}\" \u{000c}\n IdentityFile ~/.ssh/key\u{000b}\u{00a0} \u{000c}",
            )
            .unwrap();
            let found = read_config(home.path(), "local");
            assert!(found.complete, "{pattern}: {}", found.message);
            assert_eq!(found.hosts.len(), 1, "{pattern}");
            assert_eq!(found.hosts[0].alias, "included");
            assert_eq!(found.hosts[0].user, "quoted\u{000c}");
            assert_eq!(
                found.hosts[0].identity_file.as_deref(),
                Some(
                    home.path()
                        .join(".ssh/key\u{000b}\u{00a0}")
                        .to_str()
                        .unwrap()
                )
            );
        }
    }

    #[test]
    fn keywords_follow_openssh_double_quote_and_equals_boundaries() {
        for (line, keyword, arguments) in [
            ("Host alias", "host", "alias"),
            ("Host=alias", "host", "alias"),
            ("Host = alias", "host", "alias"),
            ("\"Host\" alias", "host", "alias"),
            ("Ho\"st\" alias", "host", "alias"),
            ("\"Host\"=alias", "host", "=alias"),
            ("\"Host\" = alias", "host", "= alias"),
            ("\"Ho\"st alias", "ho", "st alias"),
            ("'Host' alias", "'host'", "alias"),
        ] {
            assert_eq!(
                split_keyword(line).unwrap(),
                (keyword.to_owned(), arguments),
                "{line}"
            );
        }
        assert!(split_keyword("\"Host alias").is_err());
    }

    #[test]
    fn quoted_keywords_discover_aliases_and_apply_connection_values() {
        let home = fixture(
            "\"Include\" quoted.conf # ignored.conf\n\"Host\" quoted#keyword # ignored-host\n \"HostName\" 192.0.2.154\n U\"ser\" quoted#user\n \"Port\" 2202\n \"IdentityFile\" ~/.ssh/quoted#key\nHo\"st\" partial-keyword\n HostName = partial.test\n\"Host\"=equals-keyword\n HostName=equals.test\n",
        );
        fs::write(
            home.path().join(".ssh/quoted.conf"),
            "\"Host\" included-keyword\n \"User\" include-user\n\"Match\" all\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert!(found.complete, "{}", found.message);
        assert_eq!(
            found
                .hosts
                .iter()
                .map(|host| host.alias.as_str())
                .collect::<Vec<_>>(),
            vec![
                "included-keyword",
                "quoted#keyword",
                "partial-keyword",
                "=equals-keyword"
            ]
        );
        assert_eq!(found.hosts[0].user, "include-user");
        assert_eq!(found.hosts[1].address, "192.0.2.154");
        assert_eq!(found.hosts[1].user, "quoted#user");
        assert_eq!(found.hosts[1].port, 2202);
        assert_eq!(
            found.hosts[1].identity_file.as_deref(),
            Some(home.path().join(".ssh/quoted#key").to_str().unwrap())
        );
        assert_eq!(found.hosts[2].address, "partial.test");
        assert_eq!(found.hosts[3].address, "equals.test");
    }

    #[test]
    fn unclosed_keyword_quotes_leave_alias_absence_undetermined() {
        for line in [
            "\"Host missing-close",
            " \"Host missing-close",
            "\"\" \"Host missing-close",
        ] {
            let home = fixture(&format!("Host valid\n{line}\n"));
            let found = read_config(home.path(), "local");
            assert!(!found.complete, "{line}");
            assert!(found.message.contains("引号格式异常"), "{line}");
            assert_eq!(found.hosts.len(), 1, "{line}");
            assert_eq!(found.hosts[0].alias, "valid", "{line}");
        }
    }

    #[test]
    fn empty_keywords_retry_once_and_preserve_openssh_comment_boundaries() {
        let home = fixture(
            "\"\" Host empty-spaced\n HostName spaced.test\n\"\"Host empty-joined\n HostName joined.test\n\"\" \"Host\" empty-quoted\n HostName quoted.test\n \"\" Host ignored-spaced\n \t\"\"Host ignored-joined\n\"\" # ignored-comment\n \"#\" ignored-quoted-comment\n  # ordinary comment\n",
        );
        let found = read_config(home.path(), "local");
        assert!(found.complete, "{}", found.message);
        assert_eq!(
            found
                .hosts
                .iter()
                .map(|host| (host.alias.as_str(), host.address.as_str()))
                .collect::<Vec<_>>(),
            vec![
                ("empty-spaced", "spaced.test"),
                ("empty-joined", "joined.test"),
                ("empty-quoted", "quoted.test")
            ]
        );
    }

    #[test]
    fn hash_marks_only_start_comments_at_argument_boundaries() {
        for (text, expected) in [
            ("server#1 other#2 # ignored", vec!["server#1", "other#2"]),
            ("server#1\t# ignored", vec!["server#1"]),
            ("# ignored", vec![]),
            (
                r##""#quoted" '#single' ""#joined ''#joined2 # ignored"##,
                vec!["#quoted", "#single", "#joined", "#joined2"],
            ),
            (r#""" '' # ignored"#, vec!["", ""]),
            (
                r#"server\#1 "key\#1" 'key\#2' # ignored"#,
                vec![r"server\#1", r"key\#1", r"key\#2"],
            ),
            (
                r#""C:\keys\ #1" C:\keys\ #2 # ignored"#,
                vec![r"C:\keys\ #1", r"C:\keys #2"],
            ),
        ] {
            assert_eq!(split_arguments(text).unwrap(), expected, "{text}");
        }
    }

    #[test]
    fn hash_values_and_includes_preserve_discovered_connection_targets() {
        let home = fixture(
            "# whole-line comment\nInclude hosts#1.conf # ignored.conf\nHost server#1 \"\"#joined # ignored-host\n HostName 192.0.2.154 # ignored-address\n User hash#user\n IdentityFile ~/.ssh/key#1\n",
        );
        fs::write(
            home.path().join(".ssh/hosts#1.conf"),
            "Host included#1\n HostName 192.0.2.155\n User include#user\n",
        )
        .unwrap();
        let found = read_config(home.path(), "local");
        assert!(found.complete, "{}", found.message);
        assert_eq!(
            found
                .hosts
                .iter()
                .map(|host| host.alias.as_str())
                .collect::<Vec<_>>(),
            vec!["included#1", "server#1", "#joined"]
        );
        assert_eq!(found.hosts[0].address, "192.0.2.155");
        assert_eq!(found.hosts[0].user, "include#user");
        for host in &found.hosts[1..] {
            assert_eq!(host.address, "192.0.2.154");
            assert_eq!(host.user, "hash#user");
            assert_eq!(
                host.identity_file.as_deref(),
                Some(home.path().join(".ssh/key#1").to_str().unwrap())
            );
        }
    }

    #[test]
    fn empty_quoted_arguments_follow_directive_semantics() {
        for directive in [
            "Host",
            "Include",
            "HostName",
            "User",
            "IdentityFile",
            "Port",
        ] {
            let home = fixture(&format!("Host valid#1\n{directive} \"\" # ignored\n"));
            let found = read_config(home.path(), "local");
            assert!(!found.complete, "{directive}");
            assert!(found.message.contains("参数或引号格式异常"), "{directive}");
            assert_eq!(found.hosts.len(), 1, "{directive}");
            assert_eq!(found.hosts[0].alias, "valid#1", "{directive}");
            assert_eq!(found.hosts[0].address, "valid#1", "{directive}");
            assert_eq!(found.hosts[0].user, "local", "{directive}");
            assert_eq!(found.hosts[0].port, 22, "{directive}");
            assert!(found.hosts[0].identity_file.is_none(), "{directive}");
        }
        let home = fixture(
            "Host valid#1\n RemoteCommand printf \"\"\n LocalCommand printf ''\n ProxyCommand printf \"\"\n",
        );
        let found = read_config(home.path(), "local");
        assert!(found.complete, "{}", found.message);
        assert_eq!(found.hosts.len(), 1);
        assert_eq!(found.hosts[0].alias, "valid#1");
    }

    #[test]
    fn host_patterns_and_alias_identity_preserve_case() {
        let home = fixture("Host UPPER\n HostName uppercase.test\n User upper-user\nHost upper\n HostName lowercase.test\n User lower-user\n");
        let found = read_config(home.path(), "local");
        assert_eq!(found.hosts.len(), 2);
        assert_eq!(found.hosts[0].alias, "UPPER");
        assert_eq!(found.hosts[0].address, "uppercase.test");
        assert_eq!(found.hosts[1].alias, "upper");
        assert_eq!(found.hosts[1].address, "lowercase.test");
    }

    #[test]
    fn missing_or_invalid_config_preserves_a_useful_detection_message() {
        let home = tempfile::tempdir().unwrap();
        let missing = read_config(home.path(), "local");
        assert!(missing.hosts.is_empty());
        assert!(missing.complete);
        assert!(missing.message.contains("尚不存在"));
        fs::create_dir(home.path().join(".ssh")).unwrap();
        fs::write(home.path().join(".ssh/config"), [255, 254, 0]).unwrap();
        let invalid = read_config(home.path(), "local");
        assert!(invalid.hosts.is_empty());
        assert!(!invalid.complete);
        assert!(invalid.message.contains("UTF-8"));
    }
}
