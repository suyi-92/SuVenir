use super::*;
use serde::Deserialize;
use std::collections::HashMap;
use std::io::Write;
use std::ops::Range;

const CHANGED: &str = "SSH 配置已在外部更改。当前草稿已保留，请比较最新配置后重试。";

pub(super) fn system_source(path: &Path, system: Option<&Path>) -> bool {
    system
        .and_then(Path::parent)
        .and_then(|parent| fs::canonicalize(parent).ok())
        .is_some_and(|directory| path.starts_with(directory))
}

pub(super) fn local_fields(
    files: &[ConfigFile],
    block: &Declaration,
) -> Option<(Vec<String>, bool)> {
    for file in files {
        if file.path == block.path {
            let end = file
                .headers
                .iter()
                .copied()
                .find(|line| *line > block.line)
                .unwrap_or(usize::MAX);
            let in_block = |line| line > block.line && line < end;
            let identities = file
                .identities
                .iter()
                .filter(|(line, _)| in_block(*line))
                .map(|(_, value)| value.clone())
                .collect();
            let proxy = file.local_proxies.iter().copied().any(in_block);
            return Some((identities, proxy));
        }
        for directive in &file.directives {
            if let Directive::Include(children) = directive {
                if let Some(fields) = local_fields(children, block) {
                    return Some(fields);
                }
            }
        }
    }
    None
}

pub(super) fn has_match(file: &ConfigFile) -> bool {
    file.directives.iter().any(|directive| match directive {
        Directive::MatchAll | Directive::MatchStatic(_) | Directive::MatchUnknown => true,
        Directive::Include(children) => children.iter().any(has_match),
        _ => false,
    })
}

pub(super) fn target_revision(
    alias: &str,
    aliases: &HashMap<String, (String, Vec<String>)>,
    fallback: &str,
) -> String {
    let mut pending = vec![alias];
    let mut visited = HashSet::new();
    let mut hash = Sha256::new();
    while let Some(next) = pending.pop() {
        if !visited.insert(next) {
            continue;
        }
        let Some((revision, jumps)) = aliases.get(next) else {
            return fallback.into();
        };
        hash.update(revision.as_bytes());
        for jump in jumps {
            if jump.eq_ignore_ascii_case("none") {
                continue;
            }
            let target = jump
                .rsplit('@')
                .next()
                .unwrap_or(jump)
                .split(':')
                .next()
                .unwrap_or("");
            pending.push(target);
        }
    }
    format!("host-{:x}", hash.finalize())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mutation {
    expected_revision: String,
    #[serde(default)]
    targets: Vec<String>,
    #[serde(default)]
    create_override: bool,
    approved_diff: Option<String>,
    original_alias: Option<String>,
    remove: bool,
    alias: String,
    address: String,
    port: u16,
    user: String,
    #[serde(default)]
    inherit_port: bool,
    #[serde(default)]
    inherit_user: bool,
    // An index selects an IdentityFile in this block. None appends a new identity.
    identity_index: Option<usize>,
    identity: Option<String>,
    write_config_proxy: Option<bool>,
    #[serde(default)]
    route: Option<route::ConnectionRoute>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OverridePreview {
    path: String,
    diff: String,
    digest: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<PreviewTarget>,
}

#[derive(Serialize)]
struct PreviewTarget {
    user: String,
    port: u16,
}

pub(crate) fn display_path(path: &Path) -> String {
    let source = path.to_string_lossy();
    #[cfg(windows)]
    let source = source.replace('/', r"\");
    if let Some(unc) = source.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    source.strip_prefix(r"\\?\").unwrap_or(&source).into()
}

// Hirschberg LCS keeps memory linear while producing a minimal line edit script.
fn common_lines<'a>(a: &[&'a str], b: &[&'a str], output: &mut Vec<&'a str>) {
    fn lengths(a: &[&str], b: &[&str]) -> Vec<usize> {
        let mut row = vec![0; b.len() + 1];
        for line in a {
            let mut diagonal = 0;
            for (i, other) in b.iter().enumerate() {
                let previous = row[i + 1];
                row[i + 1] = if line == other {
                    diagonal + 1
                } else {
                    row[i].max(previous)
                };
                diagonal = previous;
            }
        }
        row
    }
    if a.is_empty() || b.is_empty() {
        return;
    }
    if a.len() == 1 {
        if b.contains(&a[0]) {
            output.push(a[0]);
        }
        return;
    }
    let middle = a.len() / 2;
    let left = lengths(&a[..middle], b);
    let right = lengths(
        &a[middle..].iter().rev().copied().collect::<Vec<_>>(),
        &b.iter().rev().copied().collect::<Vec<_>>(),
    );
    let split = (0..=b.len())
        .max_by_key(|&i| left[i] + right[b.len() - i])
        .unwrap();
    drop(left);
    drop(right);
    common_lines(&a[..middle], &b[..split], output);
    common_lines(&a[middle..], &b[split..], output);
}

fn line_diff(original: &str, candidate: &str) -> String {
    let before: Vec<_> = original.lines().collect();
    let after: Vec<_> = candidate.lines().collect();
    let prefix = before
        .iter()
        .zip(&after)
        .take_while(|(a, b)| a == b)
        .count();
    let suffix = before[prefix..]
        .iter()
        .rev()
        .zip(after[prefix..].iter().rev())
        .take_while(|(a, b)| a == b)
        .count();
    let a = &before[prefix..before.len() - suffix];
    let b = &after[prefix..after.len() - suffix];
    let mut common = Vec::new();
    common_lines(a, b, &mut common);
    let mut ops: Vec<(char, &str)> = before[..prefix].iter().map(|&s| (' ', s)).collect();
    let (mut i, mut j) = (0, 0);
    for line in common {
        while a[i] != line {
            ops.push(('-', a[i]));
            i += 1;
        }
        while b[j] != line {
            ops.push(('+', b[j]));
            j += 1;
        }
        ops.push((' ', line));
        i += 1;
        j += 1;
    }
    ops.extend(a[i..].iter().map(|&s| ('-', s)));
    ops.extend(b[j..].iter().map(|&s| ('+', s)));
    ops.extend(before[before.len() - suffix..].iter().map(|&s| (' ', s)));
    let mut hunks: Vec<Range<usize>> = Vec::new();
    for (index, _) in ops.iter().enumerate().filter(|(_, op)| op.0 != ' ') {
        let range = index.saturating_sub(3)..(index + 4).min(ops.len());
        if let Some(previous) = hunks.last_mut().filter(|h| h.end >= range.start) {
            previous.end = range.end;
        } else {
            hunks.push(range);
        }
    }
    let mut lines = Vec::new();
    for range in hunks {
        let old_start = ops[..range.start].iter().filter(|op| op.0 != '+').count();
        let new_start = ops[..range.start].iter().filter(|op| op.0 != '-').count();
        let old_count = ops[range.clone()].iter().filter(|op| op.0 != '+').count();
        let new_count = ops[range.clone()].iter().filter(|op| op.0 != '-').count();
        lines.push(format!(
            "@@ -{},{} +{},{} @@",
            old_start + usize::from(old_count > 0),
            old_count,
            new_start + usize::from(new_count > 0),
            new_count
        ));
        lines.extend(
            ops[range]
                .iter()
                .map(|(kind, line)| format!("{kind}{line}")),
        );
    }
    lines.join("\n")
}

fn difference(
    path: &Path,
    original: &str,
    candidate: &str,
    effective: Option<&ConfigHost>,
) -> OverridePreview {
    OverridePreview {
        path: display_path(path),
        diff: line_diff(original, candidate),
        digest: format!("{:x}", Sha256::digest(candidate.as_bytes())),
        target: effective.map(|host| PreviewTarget {
            user: host.user.clone(),
            port: host.port,
        }),
    }
}

fn safe_name(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && value.len() <= 253
        && value
            .chars()
            .all(|c| c.is_alphanumeric() || ".-_".contains(c))
}

fn quote(value: &str) -> String {
    if value
        .chars()
        .all(|c| c.is_alphanumeric() || "/:~.-_%@".contains(c))
    {
        return value.into();
    }
    format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
}

// Locate the argument bytes without reserializing a directive or its trailing comment.
fn field(line: &str) -> Option<(String, Range<usize>)> {
    let trimmed = line.trim_start_matches([' ', '\t']);
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let (keyword, args) = split_keyword(trimmed).ok()?;
    let (keyword, args) = if keyword.is_empty() {
        split_keyword(args).ok()?
    } else {
        (keyword, args)
    };
    if args.is_empty() {
        return None;
    }
    let start = line.len() - args.len();
    let mut quote = None;
    let mut chars = args.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        if quote.is_none() && matches!(c, ' ' | '\t' | '\r' | '\n') {
            return Some((keyword, start..start + i));
        }
        if c == '\\'
            && chars.peek().is_some_and(|(_, next)| {
                matches!(next, '\\' | '\'' | '"') || (quote.is_none() && *next == ' ')
            })
        {
            chars.next();
        } else if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '"' | '\'') {
            quote = Some(c);
        }
    }
    Some((keyword, start..line.len()))
}

fn standalone_comment(line: &str) -> bool {
    line.trim_start().starts_with('#')
}

const LOCAL_PROXY_COMMAND: &str =
    r#""C:/Program Files/Git/mingw64/bin/connect.exe" -S 127.0.0.1:7890 %h %p"#;

pub(super) fn is_local_proxy_command(arguments: &str) -> bool {
    arguments.trim_end_matches([' ', '\t', '\r', '\n', '\u{000c}']) == LOCAL_PROXY_COMMAND
}

fn update_config_proxy(lines: &mut [String], enabled: bool) -> Result<bool, String> {
    let mut has_other_proxy = false;
    for line in lines {
        let Some((keyword, range)) = field(line) else {
            continue;
        };
        if keyword == "proxycommand" && is_local_proxy_command(&line[range.start..]) {
            if enabled {
                return Ok(false);
            }
            line.clear();
            continue;
        }
        has_other_proxy |= keyword == "proxycommand" || keyword == "proxyjump";
    }
    if enabled && has_other_proxy {
        return Err(
            "此 Host 块已设置其他 ProxyCommand 或 ProxyJump，请在来源文件中调整后重试。".into(),
        );
    }
    Ok(enabled)
}

fn clear_route_directive(line: &mut String) {
    let mut quote = None;
    let mut escaped = false;
    let mut comment = None;
    for (i, c) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if c == '\\' {
            escaped = true;
            continue;
        }
        if quote == Some(c) {
            quote = None;
        } else if quote.is_none() && matches!(c, '\'' | '"') {
            quote = Some(c);
        } else if quote.is_none()
            && c == '#'
            && (i == 0 || line.as_bytes()[i - 1].is_ascii_whitespace())
        {
            comment = Some(i);
            break;
        }
    }
    if let Some(at) = comment {
        let indent = &line[..line.len() - line.trim_start_matches([' ', '\t']).len()];
        *line = format!("{indent}{}", &line[at..]);
    } else {
        line.clear();
    }
}
fn route_line(route: &route::ConnectionRoute, direct_guard: bool) -> Option<String> {
    Some(match route {
        route::ConnectionRoute::Direct => return direct_guard.then(|| "ProxyCommand none".into()),
        route::ConnectionRoute::Proxy { command } => format!("ProxyCommand {}", command.trim()),
        route::ConnectionRoute::Jump { chain } => format!("ProxyJump {}", chain.join(",")),
    })
}

fn remove_host_block(lines: &mut [String], first: usize, end: usize) {
    let mut at = first;
    while at < end {
        if field(&lines[at]).is_none() {
            at += 1;
            continue;
        }
        // Preserve standalone comments. Where a run of removed directives joins two
        // separators, leave the larger original gap instead of combining both gaps.
        let stop = (at + 1..end)
            .find(|&i| !lines[i].trim().is_empty() && field(&lines[i]).is_none())
            .unwrap_or(end);
        let leading = lines[..at]
            .iter()
            .rev()
            .take_while(|line| line.trim().is_empty())
            .count();
        let trailing = lines[at..stop]
            .iter()
            .rev()
            .take_while(|line| line.trim().is_empty())
            .count();
        let start = at - leading;
        let tail = stop - trailing;
        let keep = match (start == 0, stop == lines.len()) {
            (true, true) => 0..0,
            (true, false) => start..at,
            (false, true) => tail..stop,
            (false, false) if leading >= trailing => start..at,
            (false, false) => tail..stop,
        };
        for (offset, line) in lines[start..stop].iter_mut().enumerate() {
            if !keep.contains(&(start + offset)) {
                line.clear();
            }
        }
        at = stop;
    }
}

fn render(original: &str, old: Option<&ConfigHost>, edit: &Mutation) -> Result<String, String> {
    render_routed(original, old, edit, false)
}

fn render_routed(
    original: &str,
    old: Option<&ConfigHost>,
    edit: &Mutation,
    direct_guard: bool,
) -> Result<String, String> {
    let body = original.trim_start_matches('\u{feff}');
    let bom = &original[..original.len() - body.len()];
    let newline = if body.contains("\r\n") || body.is_empty() && cfg!(windows) {
        "\r\n"
    } else {
        "\n"
    };
    let mut lines: Vec<String> = body.split_inclusive('\n').map(str::to_owned).collect();
    let header = |line: &str| field(line).is_some_and(|(key, _)| key == "host" || key == "match");
    if let Some(old) = old {
        let first = old
            .block
            .as_ref()
            .ok_or("该来源需要在配置文件中编辑。")?
            .line;
        if first >= lines.len() || field(&lines[first]).is_none_or(|(key, _)| key != "host") {
            return Err(CHANGED.into());
        }
        let mut end = lines[first + 1..]
            .iter()
            .position(|line| header(line))
            .map_or(lines.len(), |offset| first + 1 + offset);
        if edit.remove {
            remove_host_block(&mut lines, first, end);
        } else {
            if old.alias != edit.alias {
                let (_, range) = field(&lines[first]).ok_or(CHANGED)?;
                lines[first].replace_range(range, &quote(&edit.alias));
            }
            let indent = lines[first + 1..end]
                .iter()
                .find_map(|line| {
                    field(line)
                        .map(|_| &line[..line.len() - line.trim_start_matches([' ', '\t']).len()])
                })
                .unwrap_or("    ")
                .to_owned();
            let mut insert = String::new();
            let port = edit.port.to_string();
            for (key, value, changed) in [
                (
                    "HostName",
                    edit.address.as_str(),
                    old.address != edit.address,
                ),
                ("User", edit.user.as_str(), old.user != edit.user),
                ("Port", port.as_str(), old.port != edit.port),
            ] {
                if !changed {
                    continue;
                }
                if let Some((index, range)) = (first + 1..end).find_map(|index| {
                    field(&lines[index])
                        .filter(|(name, _)| name.eq_ignore_ascii_case(key))
                        .map(|(_, range)| (index, range))
                }) {
                    lines[index].replace_range(range, &quote(value));
                } else {
                    insert.push_str(&format!("{indent}{key} {}{newline}", quote(value)));
                }
            }
            if edit.route.is_some() {
                for line in &mut lines[first + 1..end] {
                    if field(line)
                        .is_some_and(|(key, _)| key == "proxyjump" || key == "proxycommand")
                    {
                        clear_route_directive(line);
                    }
                }
            }
            let add_proxy = match edit.write_config_proxy.filter(|_| edit.route.is_none()) {
                Some(enabled) => update_config_proxy(&mut lines[first + 1..end], enabled)?,
                None => false,
            };
            if let Some(value) = &edit.identity {
                if let Some(index) = edit.identity_index {
                    let (line, range) = (first + 1..end)
                        .filter_map(|line| {
                            field(&lines[line])
                                .filter(|(key, _)| key == "identityfile")
                                .map(|(_, range)| (line, range))
                        })
                        .nth(index)
                        .ok_or(CHANGED)?;
                    if value.is_empty() {
                        lines[line].clear();
                    } else {
                        lines[line].replace_range(range, &quote(value));
                    }
                } else if !value.is_empty() {
                    // Append after existing identities to retain OpenSSH authentication order.
                    let last = (first + 1..end)
                        .rev()
                        .find(|i| field(&lines[*i]).is_some_and(|(key, _)| key == "identityfile"));
                    let next = last.unwrap_or(first) + 1;
                    let mut addition = format!("{indent}IdentityFile {}{newline}", quote(value));
                    if !lines[next - 1].ends_with('\n') {
                        addition.insert_str(0, newline);
                    }
                    lines.insert(next, addition);
                    end += 1;
                }
            }
            if !insert.is_empty() {
                if !lines[first].ends_with('\n') {
                    insert.insert_str(0, newline);
                }
                lines.insert(first + 1, insert);
                end += 1;
            }
            if let Some(route) = edit
                .route
                .as_ref()
                .and_then(|route| route_line(route, direct_guard))
            {
                let last = (first..end)
                    .rev()
                    .find(|&i| field(&lines[i]).is_some())
                    .unwrap_or(first);
                let at = (first + 1..end)
                    .find(|&i| field(&lines[i]).is_some_and(|(key, _)| key == "include"))
                    .unwrap_or(last + 1);
                let lead = if lines[..at]
                    .iter()
                    .rfind(|line| !line.is_empty())
                    .is_some_and(|line| line.ends_with('\n'))
                {
                    ""
                } else {
                    newline
                };
                lines.insert(at, format!("{lead}{indent}{route}{newline}"));
            }
            if add_proxy {
                let last = (first + 1..end)
                    .rev()
                    .find(|&index| field(&lines[index]).is_some())
                    .unwrap_or(first);
                let lead = if lines[last].ends_with('\n') {
                    ""
                } else {
                    newline
                };
                lines.insert(
                    last + 1,
                    format!("{lead}{indent}ProxyCommand {LOCAL_PROXY_COMMAND}{newline}"),
                );
            }
        }
    } else {
        let mut at = lines
            .iter()
            .position(|line| {
                field(line).is_some_and(|(key, range)| {
                    edit.create_override && (key == "host" || key == "match")
                        || key == "match"
                        || key == "host" && line[range].contains(['*', '?'])
                })
            })
            .unwrap_or(lines.len());
        if at < lines.len() {
            while at > 0 && standalone_comment(&lines[at - 1]) {
                at -= 1;
            }
        }
        let mut block = String::new();
        if at > 0 && !lines[at - 1].ends_with('\n') {
            block.push_str(newline);
        }
        block.push_str(&format!(
            "Host {}{newline}    HostName {}{newline}",
            quote(&edit.alias),
            quote(&edit.address)
        ));
        if !edit.inherit_port {
            block.push_str(&format!("    Port {}{newline}", edit.port));
        }
        if !edit.inherit_user {
            block.push_str(&format!("    User {}{newline}", quote(&edit.user)));
        }
        if let Some(route) = edit
            .route
            .as_ref()
            .and_then(|route| route_line(route, direct_guard))
        {
            block.push_str(&format!("    {route}{newline}"));
        } else if edit.route.is_none() && edit.write_config_proxy == Some(true) {
            block.push_str(&format!("    ProxyCommand {LOCAL_PROXY_COMMAND}{newline}"));
        }
        if let Some(key) = edit.identity.as_ref().filter(|v| !v.is_empty()) {
            block.push_str(&format!("    IdentityFile {}{newline}", quote(key)));
        }
        if !edit.create_override && at < lines.len() {
            block.push_str(newline);
        }
        lines.insert(at, block);
    }
    if old.is_some()
        && (edit.remove || edit.write_config_proxy.is_some() || edit.route.is_some())
        && !body.ends_with('\n')
    {
        if let Some(last) = lines.iter_mut().rfind(|line| !line.is_empty()) {
            let content = last
                .strip_suffix("\r\n")
                .or_else(|| last.strip_suffix('\n'));
            if let Some(content) = content {
                last.truncate(content.len());
            }
        }
    }
    Ok(format!("{bom}{}", lines.concat()))
}

#[cfg(windows)]
pub(in crate::ssh) fn replace_existing(
    file: tempfile::NamedTempFile,
    path: &Path,
    backup: Option<&Path>,
) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "Kernel32")]
    extern "system" {
        fn ReplaceFileW(
            target: *const u16,
            source: *const u16,
            backup: *const u16,
            flags: u32,
            exclude: *mut std::ffi::c_void,
            reserved: *mut std::ffi::c_void,
        ) -> i32;
    }
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain(Some(0))
            .collect::<Vec<_>>()
    };
    let name = file.into_temp_path();
    let backup = backup.map(wide);
    // ReplaceFileW preserves the original file's DACL and attributes.
    let result = unsafe {
        ReplaceFileW(
            wide(path).as_ptr(),
            wide(&name).as_ptr(),
            backup
                .as_ref()
                .map_or(std::ptr::null(), |path| path.as_ptr()),
            0,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(windows)]
pub(crate) fn replace(file: tempfile::NamedTempFile, path: &Path, exists: bool) -> std::io::Result<()> {
    if exists {
        replace_existing(file, path, None)
    } else {
        file.persist_noclobber(path)
            .map(|_| ())
            .map_err(|e| e.error)
    }
}

#[cfg(not(windows))]
pub(crate) fn replace(
    file: tempfile::NamedTempFile,
    path: &Path,
    exists: bool,
) -> std::io::Result<()> {
    if exists {
        file.persist(path)
    } else {
        file.persist_noclobber(path)
    }
    .map(|_| ())
    .map_err(|e| e.error)
}

#[cfg(test)]
fn mutate(
    home: &Path,
    user: &str,
    system: Option<&Path>,
    edit: &Mutation,
) -> Result<ConfigDiscovery, String> {
    change(home, user, system, edit, None)
}

#[cfg(test)]
fn change(
    home: &Path,
    user: &str,
    system: Option<&Path>,
    edit: &Mutation,
    preview_only: Option<&mut Option<OverridePreview>>,
) -> Result<ConfigDiscovery, String> {
    change_file(
        home,
        user,
        system,
        edit,
        preview_only,
        None,
        Some(&home.join("app-data/ssh-config-backups")),
    )
}

fn change_file(
    home: &Path,
    user: &str,
    system: Option<&Path>,
    edit: &Mutation,
    preview_only: Option<&mut Option<OverridePreview>>,
    root: Option<&Path>,
    backup_dir: Option<&Path>,
) -> Result<ConfigDiscovery, String> {
    let scan = || read_candidate(home, user, system, None, root, &edit.targets);
    let before = scan();
    if before.revision != edit.expected_revision {
        return Err(CHANGED.into());
    }
    if !before.writable {
        return Err(format!("请打开配置文件核对此配置。{}", before.message));
    }
    let old = edit
        .original_alias
        .as_ref()
        .map(|alias| {
            before
                .hosts
                .iter()
                .find(|host| &host.alias == alias)
                .ok_or(CHANGED)
        })
        .transpose()?;
    if edit.create_override
        && (edit.remove || !old.is_some_and(|host| host.can_override && host.alias == edit.alias))
    {
        return Err("只能为原别名建立单主机覆盖。".into());
    }
    if old.is_some_and(|host| host.is_override && host.alias != edit.alias) {
        return Err("单主机覆盖沿用原规则中的别名。".into());
    }
    if old.is_some_and(|host| !host.editable && !edit.create_override)
        || edit.remove && old.is_none()
    {
        return Err("仅可修改唯一的个人 Host 块。".into());
    }
    if (edit.inherit_user || edit.inherit_port) && (old.is_some() || edit.remove) {
        return Err("仅新建普通主机可省略账户或端口。".into());
    }
    if !edit.remove {
        if (!old.is_some_and(|host| host.alias == edit.alias) && !safe_name(&edit.alias))
            || edit.address.is_empty()
            || edit.address.starts_with('-')
            || edit
                .address
                .chars()
                .any(|c| c.is_whitespace() || c.is_control())
            || !edit.inherit_user
                && (edit.user.trim().is_empty()
                    || edit.user.starts_with('-')
                    || edit.user.chars().any(char::is_control))
            || !edit.inherit_port && edit.port == 0
            || edit
                .identity
                .as_ref()
                .is_some_and(|s| s.chars().any(char::is_control))
        {
            return Err("请检查 SSH 别名、地址、端口、账户和密钥路径。".into());
        }
        if before.declarations.iter().any(|(alias, _)| {
            alias.eq_ignore_ascii_case(&edit.alias) && Some(alias) != edit.original_alias.as_ref()
        }) {
            return Err("SSH 别名已经存在，请指定另一个别名。".into());
        }
    }
    if let Some(route) = &edit.route {
        route.validate()?;
    }
    if let Some(old) = old {
        if (edit.remove || old.alias != edit.alias)
            && !old.referenced_by.is_empty()
        {
            return Err(format!(
                "跳板 {} 仍被 {} 引用，请先调整这些主机或规则。",
                old.alias,
                old.referenced_by.join("、")
            ));
        }
    }
    let path = old
        .and_then(|host| host.block.as_ref())
        .map(|block| block.path.clone())
        .unwrap_or_else(|| {
            root.map(Path::to_path_buf)
                .unwrap_or_else(|| home.join(".ssh/config"))
        });
    let exists = path.try_exists().map_err(|e| e.to_string())?;
    let path = if exists {
        path.canonicalize().map_err(|e| e.to_string())?
    } else {
        path
    };
    if system_source(&path, system) {
        return Err("系统配置只读，请打开来源文件核对。".into());
    }
    let read = || -> Result<String, String> {
        if !exists {
            return if path.try_exists().map_err(|e| e.to_string())? {
                Err(CHANGED.into())
            } else {
                Ok(String::new())
            };
        }
        let mut text = String::new();
        File::open(&path)
            .and_then(|f| {
                f.take(MAX_CONFIG_BYTES as u64 + 1)
                    .read_to_string(&mut text)
            })
            .map_err(|e| e.to_string())?;
        if text.len() > MAX_CONFIG_BYTES {
            return Err(CHANGED.into());
        }
        Ok(text)
    };
    let original = read()?;
    let mut candidate = render(
        &original,
        if edit.create_override { None } else { old },
        edit,
    )?;
    let read_preview = |text: &str| {
        read_candidate(
            home,
            user,
            system,
            Some((&path, text.as_bytes())),
            root,
            &edit.targets,
        )
    };
    let mut preview = (candidate != original).then(|| read_preview(&candidate));
    if !edit.remove
        && matches!(edit.route, Some(route::ConnectionRoute::Direct))
        && preview
            .as_ref()
            .unwrap_or(&before)
            .hosts
            .iter()
            .find(|h| h.alias == edit.alias)
            .is_some_and(|h| h.route != route::ConnectionRoute::Direct)
    {
        candidate = render_routed(
            &original,
            if edit.create_override { None } else { old },
            edit,
            true,
        )?;
        preview = Some(read_preview(&candidate));
    }
    let proposed = preview.as_ref().unwrap_or(&before);
    if !proposed.writable {
        return Err(format!("候选配置无法静态验证。{}", proposed.message));
    }
    let target = |config: &ConfigDiscovery| config.hosts.iter().position(|h| h.alias == edit.alias);
    let preview = preview.as_ref().unwrap_or(&before);
    if before
        .hosts
        .iter()
        .filter(|host| Some(&host.alias) != edit.original_alias.as_ref())
        .any(|host| {
            !preview
                .hosts
                .iter()
                .any(|candidate| candidate.alias == host.alias)
        })
    {
        return Err("候选配置改变了其他主机的声明，请打开来源文件核对。".into());
    }
    let routes: std::collections::BTreeMap<_, _> = preview
        .hosts
        .iter()
        .map(|h| (h.alias.to_ascii_lowercase(), h.route.clone()))
        .collect();
    route::validate_graph(&routes)?;
    if let Some(route::ConnectionRoute::Jump { chain }) = &edit.route {
        for hop in chain {
            if !routes.contains_key(&route::jump_alias(hop)) {
                return Err(format!(
                    "跳板 {hop} 没有对应的 Host 声明，请先创建或重新载入。"
                ));
            }
        }
    }
    let effective = if edit.remove {
        None
    } else {
        let effective =
            &preview.hosts[target(preview).ok_or("该块在当前 Include 条件下不生效。")?];
        if !effective.editable
            || effective.address != edit.address
            || !edit.inherit_port && effective.port != edit.port
            || !edit.inherit_user && effective.user != edit.user
        {
            return Err(
                "较早的 Host、Include 或 Match 规则决定了有效值。请打开来源配置文件核对。".into(),
            );
        }
        if edit
            .route
            .as_ref()
            .is_some_and(|route| route != &effective.route)
        {
            return Err("较早的 Host、Include 或 Match 决定了不同路由，请核对来源文件。".into());
        }
        if edit.write_config_proxy == Some(true)
            && edit.route.is_none()
            && !effective.local_proxy_effective
        {
            return Err("较早的 Host、Include 或 Match 规则已设置 ProxyCommand 或 ProxyJump，请先核对来源文件。".into());
        }
        Some(effective)
    };
    if let Some(output) = preview_only {
        *output = Some(difference(&path, &original, &candidate, effective));
        return Ok(before);
    }
    if candidate == original {
        return Ok(before);
    }
    if edit.create_override {
        let diff = difference(&path, &original, &candidate, effective);
        if edit.approved_diff.as_deref() != Some(&diff.digest) {
            return Err("请先预览并确认实际配置差异。".into());
        }
    }
    let backups = backup_dir.ok_or("未指定 SSH 配置备份目录")?;
    super::validate::candidate(
        home,
        if root.is_none() { system } else { None },
        &before,
        &path,
        &candidate,
        preview,
        &edit.alias,
        &backups.with_file_name("ssh-config-validation"),
    )?;
    let parent = path.parent().ok_or("缺少配置目录")?;
    if !parent.is_dir() {
        #[allow(unused_mut)]
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(parent)
            .map_err(|e| format!("无法创建 SSH 目录：{e}"))?;
    }
    let mut file = tempfile::Builder::new()
        .prefix(".suterm-config-")
        .tempfile_in(parent)
        .map_err(|e| format!("无法创建临时配置：{e}"))?;
    if exists {
        file.as_file()
            .set_permissions(
                fs::metadata(&path)
                    .map_err(|e| e.to_string())?
                    .permissions(),
            )
            .map_err(|e| e.to_string())?;
    }
    super::validate::protect(file.path())?;
    file.write_all(candidate.as_bytes())
        .and_then(|_| file.as_file().sync_all())
        .map_err(|e| format!("临时配置写入失败：{e}"))?;
    if read()? != original || scan().revision != before.revision {
        return Err(CHANGED.into());
    }
    if exists {
        backup_original(&path, original.as_bytes(), backups)?;
    }
    replace(file, &path, exists).map_err(|e| format!("SSH 配置原子替换失败：{e}"))?;
    rotate_backups(backups);
    Ok(scan())
}

fn backup_original(path: &Path, bytes: &[u8], directory: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(directory).map_err(|e| format!("无法创建配置备份目录：{e}"))?;
    super::validate::protect(directory)?;
    let stamp = chrono::Utc::now().format("%Y-%m-%d_%H-%M-%S%.9fZ");
    let source = format!("{:x}", Sha256::digest(display_path(path).as_bytes()));
    let backup = directory.join(format!("config-{stamp}-{}.bak", &source[..12]));
    let mut file = fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&backup)
        .map_err(|e| format!("无法备份 SSH 配置，未写入：{e}"))?;
    super::validate::protect(&backup)?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| format!("SSH 配置备份失败，未写入：{e}"))?;
    Ok(backup)
}
fn rotate_backups(directory: &Path) {
    let Ok(entries) = fs::read_dir(directory) else {
        return;
    };
    let mut owned: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            (name.starts_with("config-") && name.ends_with(".bak") && e.file_type().ok()?.is_file())
                .then_some((name, e.path()))
        })
        .collect();
    owned.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, backup) in owned.into_iter().skip(10) {
        let _ = fs::remove_file(backup);
    }
}

pub(crate) fn preview(edit: Mutation) -> Result<OverridePreview, String> {
    let home = super::super::home_directory().ok_or("无法确定 SSH 用户目录")?;
    let (user, system) = user_and_system();
    let mut output = None;
    change_file(
        &home,
        &user,
        system.as_deref(),
        &edit,
        Some(&mut output),
        selected_file()?.as_deref(),
        None,
    )?;
    output.ok_or_else(|| "没有配置差异。".into())
}

pub(crate) fn apply(edit: Mutation, backup_dir: PathBuf) -> Result<ConfigDiscovery, String> {
    static WRITER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = WRITER.lock().map_err(|_| "SSH 配置保存锁不可用")?;
    let home = super::super::home_directory().ok_or("无法确定 SSH 用户目录")?;
    // Coordinate desktop instances too. The final disk comparison also checks
    // ordinary editors which do not participate in this application lock.
    let selected = selected_file()?;
    let root = selected.clone().unwrap_or_else(|| home.join(".ssh/config"));
    let root = root.canonicalize().unwrap_or(root);
    let mut lock_path = display_path(&root);
    if cfg!(windows) {
        lock_path.make_ascii_lowercase();
    }
    let lock_name = format!(
        "suterm-config-{:x}.lock",
        Sha256::digest(lock_path.as_bytes())
    );
    let lock = fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .open(std::env::temp_dir().join(lock_name))
        .map_err(|e| format!("无法打开配置保存锁：{e}"))?;
    lock.try_lock()
        .map_err(|e| format!("配置正在其他窗口保存，请稍后重试：{e}"))?;
    let (user, system) = user_and_system();
    change_file(
        &home,
        &user,
        system.as_deref(),
        &edit,
        None,
        selected.as_deref(),
        Some(&backup_dir),
    )
}

#[cfg(test)]
#[path = "ssh_config_edit_tests.rs"]
mod tests;
