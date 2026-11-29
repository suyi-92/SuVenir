/// Command prefix safety policy (`execpolicy`):
/// Extracts canonical 1–3 token prefixes ONLY for single-statement developer verification/inspection
/// commands free of chaining, redirection, subshell expansion, arbitrary script execution, or destructive flags.

pub fn has_disallowed_shell_metacharacters(command: &str) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.chars().any(|c| {
        matches!(
            c,
            ';' | '|' | '&' | '>' | '<' | '`' | '\n' | '\r' | '\0'
        )
    }) {
        return true;
    }
    trimmed.contains("$(") || trimmed.contains("${") || trimmed.contains("@(")
}

fn normalize_bare_program(raw_first: &str) -> Option<String> {
    let unquoted = raw_first.trim_matches(|c| c == '"' || c == '\'');
    if unquoted.is_empty()
        || unquoted.contains('/')
        || unquoted.contains('\\')
        || unquoted.contains(':')
    {
        return None;
    }
    let lower = unquoted.to_ascii_lowercase();
    let stripped = lower
        .strip_suffix(".exe")
        .or_else(|| lower.strip_suffix(".cmd"))
        .unwrap_or(lower.as_str());
    if stripped.is_empty()
        || !stripped
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return None;
    }
    Some(stripped.to_string())
}

fn is_safe_ident(tok: &str) -> bool {
    !tok.is_empty()
        && !tok.starts_with('-')
        && tok
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ':'))
}

/// Extracts a safe canonical prefix (e.g. `"cargo test"`, `"npm run verify"`, `"git status"`, `"pytest"`)
/// if and only if `command` is a single, non-destructive developer command eligible for workspace prefix allowlisting.
pub fn extract_safe_command_prefix(command: &str) -> Option<String> {
    if has_disallowed_shell_metacharacters(command) {
        return None;
    }
    let tokens: Vec<&str> = command.trim().split_whitespace().collect();
    let first = *tokens.first()?;
    let prog = normalize_bare_program(first)?;

    match prog.as_str() {
        "get-childitem" | "get-content" | "select-string" | "get-item" | "test-path"
        | "get-location" => (first.eq_ignore_ascii_case(&prog) && !command.contains(['(', ')', '{', '}']))
            .then_some(prog),
        "cargo" => {
            let sub_raw = tokens.get(1)?.trim_matches(|c| c == '"' || c == '\'');
            let sub = sub_raw.to_ascii_lowercase();
            if matches!(
                sub.as_str(),
                "check"
                    | "test"
                    | "clippy"
                    | "fmt"
                    | "build"
                    | "bench"
                    | "doc"
                    | "tree"
                    | "metadata"
                    | "nextest"
            ) {
                Some(format!("cargo {sub}"))
            } else {
                None
            }
        }
        "git" => {
            // Require subcommand directly at token[1] so `git -c core.pager=...` cannot smuggle arbitrary exec
            let sub_raw = tokens.get(1)?.trim_matches(|c| c == '"' || c == '\'');
            let sub = sub_raw.to_ascii_lowercase();
            match sub.as_str() {
                "status" | "diff" | "log" | "show" | "rev-parse" | "ls-files" | "grep"
                | "blame" | "check-ignore" => Some(format!("git {sub}")),
                "branch" => {
                    let mutating = tokens.iter().skip(2).any(|t| {
                        let clean = t.trim_matches(|c| c == '"' || c == '\'');
                        matches!(
                            clean,
                            "-d" | "-D" | "--delete" | "-m" | "-M" | "--move" | "-c" | "-C" | "-f" | "--force"
                        )
                    });
                    (!mutating).then(|| "git branch".to_string())
                }
                "worktree" => {
                    let sub2 = tokens
                        .get(2)
                        .map(|t| t.trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase());
                    (sub2.as_deref() == Some("list")).then(|| "git worktree list".to_string())
                }
                _ => None,
            }
        }
        "npm" | "pnpm" | "yarn" | "bun" => {
            let sub_raw = tokens.get(1)?.trim_matches(|c| c == '"' || c == '\'');
            let sub = sub_raw.to_ascii_lowercase();
            if matches!(sub.as_str(), "test" | "typecheck" | "lint" | "check") {
                return Some(format!("{prog} {sub}"));
            }
            if sub == "run" {
                let script_raw = tokens.get(2)?.trim_matches(|c| c == '"' || c == '\'');
                let script = script_raw.to_ascii_lowercase();
                if is_safe_ident(&script) {
                    return Some(format!("{prog} run {script}"));
                }
            }
            None
        }
        "npx" => {
            // Require known local tool name directly at token[1] (rejects `npx -y <remote-pkg>`)
            let sub_raw = tokens.get(1)?.trim_matches(|c| c == '"' || c == '\'');
            let sub = sub_raw.to_ascii_lowercase();
            if matches!(
                sub.as_str(),
                "tsc" | "vitest" | "playwright" | "eslint" | "prettier" | "biome" | "jest"
            ) {
                Some(format!("npx {sub}"))
            } else {
                None
            }
        }
        "python" | "python3" | "py" => {
            let flag = tokens.get(1)?.trim_matches(|c| c == '"' || c == '\'');
            let module = tokens
                .get(2)?
                .trim_matches(|c| c == '"' || c == '\'')
                .to_ascii_lowercase();
            if flag == "-m" && matches!(module.as_str(), "pytest" | "unittest" | "mypy" | "ruff") {
                Some(format!("{prog} -m {module}"))
            } else {
                None
            }
        }
        "dotnet" => {
            let sub = tokens
                .get(1)?
                .trim_matches(|c| c == '"' || c == '\'')
                .to_ascii_lowercase();
            if matches!(sub.as_str(), "build" | "test" | "check" | "format" | "restore") {
                Some(format!("dotnet {sub}"))
            } else {
                None
            }
        }
        "go" => {
            let sub = tokens
                .get(1)?
                .trim_matches(|c| c == '"' || c == '\'')
                .to_ascii_lowercase();
            if matches!(
                sub.as_str(),
                "build" | "test" | "vet" | "list" | "env" | "version"
            ) {
                Some(format!("go {sub}"))
            } else {
                None
            }
        }
        "uv" => {
            let sub = tokens
                .get(1)?
                .trim_matches(|c| c == '"' || c == '\'')
                .to_ascii_lowercase();
            let tool = tokens
                .get(2)?
                .trim_matches(|c| c == '"' || c == '\'')
                .to_ascii_lowercase();
            if sub == "run" && matches!(tool.as_str(), "pytest" | "ruff" | "mypy") {
                Some(format!("uv run {tool}"))
            } else {
                None
            }
        }
        "pytest" | "tsc" | "vitest" | "eslint" | "prettier" | "ruff" | "mypy" | "ctest" => {
            Some(prog)
        }
        _ => None,
    }
}

pub fn normalize_prefix_rule(raw: &str) -> Option<String> {
    extract_safe_command_prefix(raw)
}

pub fn command_matches_allowed_prefix(
    command: &str,
    allowed_prefixes: &[String],
) -> Option<String> {
    if allowed_prefixes.is_empty() {
        return None;
    }
    let extracted = extract_safe_command_prefix(command)?;
    for rule in allowed_prefixes {
        if let Some(norm_rule) = normalize_prefix_rule(rule) {
            if norm_rule == extracted {
                return Some(extracted);
            }
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_prefixes_require_a_single_command() {
        for (command, prefix) in [
            ("Get-ChildItem src", "get-childitem"), ("Get-Content a", "get-content"),
            ("Select-String -Path a -Pattern b", "select-string"), ("Get-Item a", "get-item"),
            ("TEST-PATH a", "test-path"), ("Get-Location", "get-location"),
            ("dotnet test", "dotnet test"), ("dotnet restore", "dotnet restore"),
        ] {
            assert_eq!(extract_safe_command_prefix(command).as_deref(), Some(prefix));
        }
        for tail in ["; echo b", "| echo b", "&& echo b", "> b", "< b", "$(echo b)", "(echo b)"] {
            assert_eq!(extract_safe_command_prefix(&format!("Get-ChildItem src {tail}")), None);
        }
    }

    #[test]
    fn safe_prefix_extracts_clean_dev_commands_and_blocks_chaining_or_destructive() {
        assert_eq!(
            extract_safe_command_prefix("cargo test --workspace -- --nocapture"),
            Some("cargo test".into())
        );
        assert_eq!(
            extract_safe_command_prefix("npm run verify"),
            Some("npm run verify".into())
        );
        assert_eq!(
            extract_safe_command_prefix("git status --short"),
            Some("git status".into())
        );
        assert_eq!(
            extract_safe_command_prefix("python -m pytest tests/"),
            Some("python -m pytest".into())
        );

        // Chaining / redirection / subshells MUST NEVER match or extract a prefix
        assert_eq!(extract_safe_command_prefix("cargo test && whoami"), None);
        assert_eq!(extract_safe_command_prefix("cargo test; Remove-Item foo"), None);
        assert_eq!(extract_safe_command_prefix("git status | Out-File a.txt"), None);
        assert_eq!(extract_safe_command_prefix("cargo test > out.log"), None);
        assert_eq!(extract_safe_command_prefix("cargo test $(whoami)"), None);

        // Destructive or arbitrary execution commands MUST NEVER extract a prefix
        assert_eq!(extract_safe_command_prefix("git reset --hard HEAD"), None);
        assert_eq!(extract_safe_command_prefix("git branch -D main"), None);
        assert_eq!(extract_safe_command_prefix("git -c core.pager=evil status"), None);
        assert_eq!(extract_safe_command_prefix("npx -y cowsay hi"), None);
        assert_eq!(extract_safe_command_prefix("powershell -Command dir"), None);
        assert_eq!(extract_safe_command_prefix("Remove-Item -Recurse foo"), None);

        let rules = vec!["cargo test".to_string(), "powershell".to_string()];
        assert_eq!(
            command_matches_allowed_prefix("cargo test -p sudex-runtime", &rules),
            Some("cargo test".into())
        );
        assert_eq!(
            command_matches_allowed_prefix("cargo test && calc.exe", &rules),
            None
        );
        assert_eq!(
            command_matches_allowed_prefix("powershell -Command Get-Date", &rules),
            None
        );
    }
}
