//! Routing facts belong to OpenSSH, rather than application-only connection overrides.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum ConnectionRoute {
    #[default]
    Direct,
    Proxy {
        command: String,
    },
    Jump {
        chain: Vec<String>,
    },
}

pub(crate) fn jump_alias(value: &str) -> String {
    let value = value.strip_prefix("ssh://").unwrap_or(value);
    let host = value.rsplit('@').next().unwrap_or(value);
    let host = if host.starts_with('[') {
        host.split(']')
            .next()
            .unwrap_or(host)
            .trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or(host)
    };
    host.to_ascii_lowercase()
}

pub(crate) fn command_value(text: &str) -> &str {
    let mut quote = None;
    let mut escaped = false;
    for (i, c) in text.char_indices() {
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
            && (i == 0 || text.as_bytes()[i - 1].is_ascii_whitespace())
        {
            return text[..i].trim_end();
        }
    }
    text.trim_end()
}

impl ConnectionRoute {
    pub(crate) fn dependencies(&self) -> Vec<String> {
        match self {
            Self::Jump { chain } => chain.iter().map(|s| jump_alias(s)).collect(),
            _ => vec![],
        }
    }

    pub(crate) fn validate(&self) -> Result<(), String> {
        match self {
            Self::Direct => Ok(()),
            Self::Proxy { command }
                if !command.trim().is_empty()
                    && command.len() <= 8192
                    && !command.chars().any(char::is_control)
                    && !command.eq_ignore_ascii_case("none") =>
            {
                Ok(())
            }
            Self::Jump { chain } if !chain.is_empty() && chain.len() <= 16 => {
                let mut seen = HashSet::new();
                for hop in chain {
                    if hop.len() > 512
                        || hop.is_empty()
                        || hop.starts_with(['-', '!'])
                        || hop.chars().any(|c| {
                            c.is_whitespace()
                                || c.is_control()
                                || matches!(
                                    c,
                                    ',' | '"'
                                        | '\''
                                        | '\\'
                                        | '#'
                                        | '*'
                                        | '?'
                                        | '$'
                                        | '`'
                                        | ';'
                                        | '|'
                                        | '&'
                                        | '('
                                        | ')'
                                )
                        })
                        || jump_alias(hop).is_empty()
                        || hop.eq_ignore_ascii_case("none")
                        || !seen.insert(jump_alias(hop))
                    {
                        return Err("跳板链包含无效或重复的主机，请选择不同的 Host 别名。".into());
                    }
                }
                Ok(())
            }
            _ => Err("请填写有效代理命令，或选择 1–16 个跳板主机。".into()),
        }
    }
}

pub(crate) fn validate_graph(routes: &BTreeMap<String, ConnectionRoute>) -> Result<(), String> {
    fn visit(
        node: &str,
        graph: &BTreeMap<String, ConnectionRoute>,
        stack: &mut Vec<String>,
        done: &mut HashSet<String>,
    ) -> Result<(), String> {
        if let Some(start) = stack.iter().position(|s| s == node) {
            let mut cycle = stack[start..].to_vec();
            cycle.push(node.into());
            return Err(format!("跳板循环依赖：{}", cycle.join(" → ")));
        }
        if done.contains(node) {
            return Ok(());
        }
        stack.push(node.into());
        if let Some(route) = graph.get(node) {
            for dependency in route.dependencies() {
                visit(&dependency, graph, stack, done)?;
            }
        }
        stack.pop();
        done.insert(node.into());
        Ok(())
    }
    let mut done = HashSet::new();
    for node in routes.keys() {
        visit(node, routes, &mut vec![], &mut done)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn jump(names: &[&str]) -> ConnectionRoute {
        ConnectionRoute::Jump {
            chain: names.iter().map(|s| s.to_string()).collect(),
        }
    }
    #[test]
    fn rejects_self_indirect_and_multihop_cycles() {
        for graph in [
            vec![("a", jump(&["a"]))],
            vec![("a", jump(&["b"])), ("b", jump(&["a"]))],
            vec![("a", jump(&["b", "c"])), ("c", jump(&["user@A:2202"]))],
        ] {
            assert!(
                validate_graph(&graph.into_iter().map(|(k, v)| (k.into(), v)).collect())
                    .unwrap_err()
                    .contains("循环")
            );
        }
        assert!(validate_graph(&BTreeMap::from([("a".into(), jump(&["b", "c"]))])).is_ok());
        assert!(jump(&["a", "user@a:22"]).validate().is_err());
        assert_eq!(jump_alias("root@[2001:db8::1]:2222"), "2001:db8::1");
    }
}
