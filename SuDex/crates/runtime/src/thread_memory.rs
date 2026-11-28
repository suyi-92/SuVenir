use crate::providers::ProviderUsage;
use crate::tools::ToolProvider;
use indexmap::IndexMap;
use serde_json::Value;
use std::hash::{DefaultHasher, Hash, Hasher};
use sudex_protocol::{ActionState, ConversationItem};

#[derive(Clone, Default)]
pub(crate) struct WorkspaceObservations {
    root: String,
    observed_files: IndexMap<String, Option<String>>,
    last_git_branch: Option<String>,
}

impl WorkspaceObservations {
    pub fn observe(&mut self, path: &str, sha: Option<String>) {
        self.observed_files.shift_remove(path);
        if self.observed_files.len() == 32 {
            self.observed_files.shift_remove_index(0);
        }
        self.observed_files.insert(path.into(), sha);
    }

    pub fn observe_read(&mut self, item: &ConversationItem) {
        if let ConversationItem::Action {
            tool_name: Some(tool),
            state: ActionState::Succeeded,
            artifact_ref: Some(path),
            output_text: Some(output),
            ..
        } = item
        {
            if tool == "file_read" {
                // file_read returns the normalized path and digest of the exact bytes it read.
                if let Some(sha) = output
                    .lines()
                    .nth(1)
                    .and_then(|line| line.strip_prefix("sha256: "))
                {
                    self.observe(path, Some(sha.into()));
                }
            }
        }
    }

    pub fn refresh(&mut self, tools: &dyn ToolProvider, root: &str, sections: &mut Vec<String>) {
        let branch = tools.workspace_git_branch(root);
        if self.root != root {
            *self = Self {
                root: root.into(),
                ..Default::default()
            };
        } else if branch != self.last_git_branch {
            if let Some(branch) = &branch {
                sections.push(format!("[工作区状态变更：当前 Git 分支已切换为 {branch}]"));
            }
        }
        self.last_git_branch = branch;
        let mut changed = Vec::new();
        for (path, sha) in &mut self.observed_files {
            if let Ok(current) = tools.inspect_workspace_file_sha256(Some(root), path) {
                if *sha != current {
                    *sha = current;
                    changed.push(path.as_str());
                }
            }
        }
        if !changed.is_empty() {
            sections.push(format!("[外部文件变更提示：以下已读文件在上一轮后已被外部修改，编辑前请先重新调用 file_read 获取最新内容与哈希：{}]", changed.join("、")));
        }
    }
}

#[derive(PartialEq)]
struct RequestPrefix {
    instructions: u64,
    tools: u64,
    segment: String,
}

#[derive(Default)]
pub(crate) struct ThreadMemory {
    pub workspace: WorkspaceObservations,
    prefix: Option<RequestPrefix>,
    pub compacted_segment: Option<String>,
    pub cache_percent: Option<u8>,
    pub cache_note: Option<&'static str>,
}

impl ThreadMemory {
    pub fn record_request(&mut self, body: &Value, segment: &str, usage: Option<&ProviderUsage>) {
        fn hash(value: Option<&Value>) -> u64 {
            let mut hasher = DefaultHasher::new();
            value.hash(&mut hasher);
            hasher.finish()
        }
        let instructions = body
            .get("instructions")
            .or_else(|| body.get("system"))
            .or_else(|| {
                body.pointer("/messages/0")
                    .filter(|m| matches!(m["role"].as_str(), Some("system" | "developer")))
            });
        let next = RequestPrefix {
            instructions: hash(instructions),
            tools: hash(body.get("tools")),
            segment: segment.into(),
        };
        self.cache_percent = usage.and_then(ProviderUsage::cache_hit_percent);
        self.cache_note = match self.prefix.as_ref() {
            _ if self.compacted_segment.take().as_deref() == Some(segment) => {
                Some("历史压缩已换段")
            }
            None => Some("首轮建立缓存"),
            Some(old) if old.segment != segment => Some("模型或会话段已切换"),
            Some(old) if old.tools != next.tools => Some("工具或扩展列表已变更"),
            Some(old) if old.instructions != next.instructions => Some("系统规则或工作区已变更"),
            _ if usage.is_some_and(|u| u.stats.cache_read_tokens > 0) => Some("命中前缀缓存"),
            _ => None,
        };
        self.prefix = Some(next);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::parse_usage_json;
    use serde_json::json;
    use sudex_protocol::WireProtocol;

    #[test]
    fn cache_percent_requires_feedback_and_notes_identify_the_changed_layer() {
        let mut m = ThreadMemory::default();
        let mut body = json!({"instructions":"A","tools":["x"]});
        let usage = |v| parse_usage_json(WireProtocol::OpenAiResponses, &v).unwrap();
        let absent = usage(json!({"input_tokens":20}));
        let zero = usage(json!({"input_tokens":20,"input_tokens_details":{"cached_tokens":0}}));
        let hit = usage(json!({"input_tokens":20,"input_tokens_details":{"cached_tokens":12}}));
        m.record_request(&body, "s", Some(&absent));
        assert_eq!(
            (m.cache_percent, m.cache_note),
            (None, Some("首轮建立缓存"))
        );
        m.record_request(&body, "s", Some(&zero));
        assert_eq!((m.cache_percent, m.cache_note), (Some(0), None));
        m.record_request(&body, "s", Some(&hit));
        assert_eq!(
            (m.cache_percent, m.cache_note),
            (Some(60), Some("命中前缀缓存"))
        );
        body["instructions"] = json!("B");
        m.record_request(&body, "s", None);
        assert_eq!(m.cache_note, Some("系统规则或工作区已变更"));
        body["tools"] = json!(["y"]);
        m.record_request(&body, "s", None);
        assert_eq!(m.cache_note, Some("工具或扩展列表已变更"));
        m.record_request(&body, "new", None);
        assert_eq!(m.cache_note, Some("模型或会话段已切换"));
        m.compacted_segment = Some("compact".into());
        m.record_request(&body, "compact", None);
        assert_eq!(m.cache_note, Some("历史压缩已换段"));
    }

    #[test]
    fn most_recent_observations_are_bounded() {
        let mut obs = WorkspaceObservations::default();
        for i in 0..32 {
            obs.observe(&i.to_string(), None);
        }
        obs.observe("0", Some("new".into()));
        obs.observe("32", None);
        assert_eq!(obs.observed_files.len(), 32);
        assert!(!obs.observed_files.contains_key("1"));
        assert_eq!(obs.observed_files["0"].as_deref(), Some("new"));
    }
}
