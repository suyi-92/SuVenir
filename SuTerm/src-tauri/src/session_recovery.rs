use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ManagedSession {
    pub action: ManagedAction,
    pub session_id: String,
    #[serde(default)]
    pub identity: Option<String>,
    #[serde(default)]
    pub control_mode: bool,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ManagedAction {
    Create,
    Attach,
}

pub fn managed_command(session: &ManagedSession) -> Result<String, String> {
    let id = &session.session_id;
    if id.trim().is_empty()
        || id.len() > 256
        || id
            .chars()
            .any(|character| character.is_control() || character == ':' || character == '.')
    {
        return Err("tmux 会话名称为空、过长或包含不支持的控制符、点号或冒号".into());
    }
    let quoted = format!("'{}'", id.replace('\'', "'\\''"));
    let mut target = format!("'={}'", id.replace('\'', "'\\''"));
    let verify = if let Some(identity) = &session.identity {
        let parts: Vec<_> = identity.split(':').collect();
        let digits = |value: &str| {
            !value.is_empty()
                && value.len() <= 20
                && value.bytes().all(|byte| byte.is_ascii_digit())
        };
        if parts.len() != 3
            || !digits(parts[0])
            || !digits(parts[1])
            || !parts[2].strip_prefix('$').is_some_and(digits)
        {
            return Err("tmux 会话身份无效或需要重新核实".into());
        }
        // Immutable session IDs avoid attaching a same-name replacement between commands.
        target = format!("'{}'", parts[2]);
        format!("[ \"$(tmux display-message -p -t {target} '#{{session_created}}:#{{pid}}:#{{session_id}}' 2>/dev/null)\" = '{identity}' ] || {{ printf '%s\\n' 'SuTerm: tmux session identity changed. Recovery was stopped.' >&2; exit 45; }}; ")
    } else {
        String::new()
    };
    let check = "command -v tmux >/dev/null 2>&1 || { printf '%s\\n' 'SuTerm: tmux is required. Install tmux on this host to use recoverable terminals.' >&2; exit 127; }; ";
    let mode = if session.control_mode { " -CC" } else { "" };
    Ok(match session.action {
        ManagedAction::Create => format!("{check}exec tmux -u{mode} new-session -s {quoted}"),
        ManagedAction::Attach => format!("{check}tmux has-session -t {target} 2>/dev/null || {{ printf '%s\\n' 'SuTerm: saved tmux session is missing or inaccessible. Recovery was stopped.' >&2; exit 44; }}; {verify}exec tmux -u{mode} attach-session -t {target}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn control_mode_is_explicit_and_keeps_legacy_documents_compatible() {
        let mut legacy: ManagedSession = serde_json::from_str(
            r#"{"action":"attach","sessionId":"editor","identity":"123:456:$7"}"#,
        )
        .unwrap();
        assert!(!legacy.control_mode);
        legacy.control_mode = true;
        let command = managed_command(&legacy).unwrap();
        assert!(command.contains("exec tmux -u -CC attach-session -t '$7'"));
        assert!(command.contains("session identity changed"));
    }
    #[test]
    fn attach_never_creates_and_names_are_exact_and_shell_safe() {
        let attach = managed_command(&ManagedSession {
            action: ManagedAction::Attach,
            session_id: "suterm-a_1".into(),
            identity: None,
            control_mode: false,
        })
        .unwrap();
        assert!(attach.contains("has-session -t '=suterm-a_1'"));
        assert!(attach.contains("exec tmux -u attach-session -t '=suterm-a_1'"));
        assert!(!attach.contains("new-session"));
        assert!(!attach.contains(" -A"));
        for id in ["", "foo.bar", "a:b", "a\nb"] {
            assert!(
                managed_command(&ManagedSession {
                    action: ManagedAction::Create,
                    session_id: id.into(),
                    identity: None,
                    control_mode: false
                })
                .is_err(),
                "{id}"
            );
        }
        let create = managed_command(&ManagedSession {
            action: ManagedAction::Create,
            session_id: "suterm-new".into(),
            identity: None,
            control_mode: false,
        })
        .unwrap();
        assert!(create.ends_with("exec tmux -u new-session -s 'suterm-new'"));
        let quoted = managed_command(&ManagedSession {
            action: ManagedAction::Create,
            session_id: "name'; echo bad".into(),
            identity: None,
            control_mode: false,
        })
        .unwrap();
        assert!(quoted.contains("'name'\\''; echo bad'"));
        let verified = managed_command(&ManagedSession {
            action: ManagedAction::Attach,
            session_id: "editor".into(),
            identity: Some("123:456:$7".into()),
            control_mode: false,
        })
        .unwrap();
        assert!(verified.contains("exec tmux -u attach-session -t '$7'"));
        assert!(verified.contains("#{session_created}:#{pid}:#{session_id}"));
        assert!(!verified.contains("attach-session -t '=editor'"));
        assert!(managed_command(&ManagedSession {
            action: ManagedAction::Attach,
            session_id: "editor".into(),
            identity: Some("123:456".into()),
            control_mode: false
        })
        .is_err());
        assert!(verified.contains("session identity changed"));
    }
}
