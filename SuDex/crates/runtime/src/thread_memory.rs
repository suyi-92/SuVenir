use crate::providers::ProviderUsage;
use crate::tools::RecordedFileEdit;
use crate::tools::ToolProvider;
use indexmap::IndexMap;
use serde_json::Value;
use std::collections::HashSet;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::sync::{Arc, Mutex};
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
    message_hashes: Vec<u64>,
}

#[derive(Default)]
pub(crate) struct ScopedRules {
    root: String,
    loaded: Mutex<HashSet<String>>,
}

impl ScopedRules {
    pub fn new(root: &str) -> Self {
        Self {
            root: root.into(),
            ..Default::default()
        }
    }

    pub fn append(
        &self,
        name: &str,
        args: &Value,
        edits: &[RecordedFileEdit],
        output: &mut String,
    ) {
        if self.root.is_empty() {
            return;
        }
        let (paths, dirs): (Vec<&str>, bool) = match name {
            "file_edit" | "apply_patch" if !edits.is_empty() => (
                edits.iter().map(|edit| edit.file_path.as_str()).collect(),
                false,
            ),
            "file_read" | "file_edit" | "workspace_list" | "workspace_search" => {
                let Some(path) = args["path"].as_str() else {
                    return;
                };
                (
                    vec![path],
                    matches!(name, "workspace_list" | "workspace_search"),
                )
            }
            "command_run" | "command_bg_start" | "sukit_check" => {
                let key = if name == "sukit_check" { "project_path" } else { "cwd" };
                let Some(path) = args[key].as_str().filter(|p| !p.trim().is_empty()) else {
                    return;
                };
                (vec![path], true)
            }
            _ => return,
        };
        if let Ok(mut loaded) = self.loaded.lock() {
            crate::skills::discover_scoped_subdirectory_rules(
                Path::new(&self.root), &paths, dirs, &HashSet::new(), &mut loaded, output,
            );
        }
    }

    pub fn append_references(&self, paths: &[String], blocks: &mut [String]) -> HashSet<String> {
        let mut added = HashSet::new();
        if !paths.is_empty() && !self.root.is_empty() {
            if let Ok(loaded) = self.loaded.lock() {
                for (path, block) in paths.iter().zip(blocks) {
                    crate::skills::discover_scoped_subdirectory_rules(
                        Path::new(&self.root), &[path], path.ends_with('/'), &loaded, &mut added, block,
                    );
                }
            }
        }
        added
    }

    pub fn remember(&self, added: HashSet<String>) {
        if !added.is_empty() {
            if let Ok(mut loaded) = self.loaded.lock() {
                loaded.extend(added);
            }
        }
    }
}

#[derive(Default)]
pub(crate) struct ThreadMemory {
    pub workspace: WorkspaceObservations,
    scoped_rules: Arc<ScopedRules>,
    scoped_segment: String,
    prefix: Option<RequestPrefix>,
    pub compacted_segment: Option<String>,
    pub cache_percent: Option<u8>,
    pub cache_note: Option<&'static str>,
}

impl ThreadMemory {
    pub fn scoped_rules(&mut self, root: Option<&str>, segment: &str) -> Arc<ScopedRules> {
        let root = root.unwrap_or("");
        if self.scoped_rules.root != root || self.scoped_segment != segment {
            self.scoped_rules = Arc::new(ScopedRules::new(root));
            self.scoped_segment = segment.into();
        }
        Arc::clone(&self.scoped_rules)
    }

    pub fn record_request(&mut self, body: &Value, segment: &str, usage: Option<&ProviderUsage>) {
        fn hash(value: Option<&Value>) -> u64 {
            let mut hasher = DefaultHasher::new();
            value.hash(&mut hasher);
            hasher.finish()
        }
        fn message_hash(message: &Value) -> u64 {
            if message["role"] == "assistant"
                && (message.get("reasoning_content").is_some()
                    || message.get("reasoning_details").is_some())
            {
                let stable = message
                    .as_object()
                    .unwrap()
                    .iter()
                    .filter(|(key, _)| {
                        !matches!(key.as_str(), "reasoning_content" | "reasoning_details")
                    })
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect();
                return hash(Some(&Value::Object(stable)));
            }
            hash(Some(message))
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
            message_hashes: body.get("input").or_else(|| body.get("messages"))
                .and_then(Value::as_array).into_iter().flatten().map(message_hash).collect(),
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
            Some(old) if next.message_hashes.len() >= old.message_hashes.len()
                && !next.message_hashes.starts_with(&old.message_hashes) => Some("历史消息前缀已重整"),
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
    fn scoped_rules_follow_only_accessed_paths_and_reset_on_workspace_change() {
        let mut memory = ThreadMemory::default();
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        for (root, text) in [(a.path(), "first"), (b.path(), "second")] {
            std::fs::create_dir(root.join("sub")).unwrap();
            std::fs::write(root.join("sub/AGENTS.md"), text.repeat(2000)).unwrap();
            std::fs::write(root.join("sub/CLAUDE.md"), b"ignore\0binary").unwrap();
        }
        let mut out = String::new();
        let rules = memory.scoped_rules(a.path().to_str(), "s");
        for path in [".", "../sub", "sub/../sub"] {
            rules.append("workspace_search", &json!({"path":path}), &[], &mut out);
        }
        assert!(out.is_empty());
        rules.append("file_edit", &json!({"path":"sub/new"}), &[], &mut out);
        let body = out.split_once("]\n").unwrap().1;
        assert_eq!(body.strip_suffix("\n...[规则文件超过 8 KiB 上限，已截断]").unwrap().len(), 8192);
        assert!(!out.contains("CLAUDE.md"));
        out.clear();
        rules.append("workspace_search", &json!({"path":"sub"}), &[], &mut out);
        assert!(out.is_empty());
        let rules = memory.scoped_rules(b.path().to_str(), "s");
        rules.append("workspace_search", &json!({"path":"sub"}), &[], &mut out);
        assert!(out.contains("second"));
        for (tool, key) in [("command_run", "cwd"), ("command_bg_start", "cwd"), ("sukit_check", "project_path")] {
            let rules = memory.scoped_rules(a.path().to_str(), tool);
            out.clear();
            for path in ["", " ", "."] {
                rules.append(tool, &json!({key:path}), &[], &mut out);
            }
            assert!(out.is_empty());
            rules.append(tool, &json!({key:"sub"}), &[], &mut out);
            assert!(out.contains("[子目录项目规则：sub/AGENTS.md]"));
            out.clear();
            rules.append("file_read", &json!({"path":"sub/new"}), &[], &mut out);
            assert!(out.is_empty());
        }
    }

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
        body["messages"] = json!([{"role":"user","content":"start"}]);
        m.record_request(&body, "s", None);
        body["messages"][0]["content"] = json!("changed");
        m.record_request(&body, "s", Some(&hit));
        assert_eq!(m.cache_note, Some("历史消息前缀已重整"));
        body["messages"] = json!([]);
        m.record_request(&body, "s", None);
        assert_eq!(m.cache_note, None);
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
    fn message_hash_ignores_only_transient_chat_reasoning() {
        let chat = json!({"messages":[{"role":"user","content":"read"},
            {"role":"assistant","content":"checking","tool_calls":[{"id":"c1"}]},
            {"role":"tool","content":"result","tool_call_id":"c1"}]});
        let mut memory = ThreadMemory::default();
        for (key, value) in [
            ("reasoning_content", json!("thinking")),
            ("reasoning_details", json!([{"step":1}])),
        ] {
            let mut thinking = chat.clone();
            thinking["messages"][1][key] = value;
            memory.record_request(&thinking, "s", None);
            let mut continued = chat.clone();
            continued["messages"]
                .as_array_mut()
                .unwrap()
                .push(json!({"role":"user","content":"continue"}));
            memory.record_request(&continued, "s", None);
            assert_eq!(memory.cache_note, None);
        }
        for path in [
            "/messages/1/content",
            "/messages/1/tool_calls/0/id",
            "/messages/2/content",
        ] {
            let mut changed = chat.clone();
            memory.record_request(&chat, "s", None);
            *changed.pointer_mut(path).unwrap() = json!("changed");
            memory.record_request(&changed, "s", None);
            assert_eq!(memory.cache_note, Some("历史消息前缀已重整"));
        }
        for (mut body, path) in [
            (
                json!({"input":[{"type":"reasoning","encrypted_content":"x"}]}),
                "/input/0/encrypted_content",
            ),
            (
                json!({"messages":[{"role":"assistant","content":[{"type":"thinking","thinking":"x","signature":"s"}]}]}),
                "/messages/0/content/0/signature",
            ),
        ] {
            memory.record_request(&body, "s", None);
            *body.pointer_mut(path).unwrap() = json!("changed");
            memory.record_request(&body, "s", None);
            assert_eq!(memory.cache_note, Some("历史消息前缀已重整"));
        }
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
