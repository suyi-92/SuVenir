use super::{now_millis, SuDexRuntime};
use crate::codex_import::{default_codex_dir, parse_local_mcp_sources};
use crate::credentials::validate_endpoint;
use crate::extensions::{
    is_builtin_preset_id, merged_prompt_presets, resolve_active_prompt_preset, McpServerRecord,
    MAX_PROMPT_PRESET_CHARS,
};
use crate::mcp::{
    qualify_mcp_tool_name, sanitize_mcp_server_id, server_config_fingerprint,
    validate_mcp_server_record,
};
use crate::skills;
use crate::skills::{scan_skills_and_rules, ScannedSkillsBundle};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use sudex_protocol::{
    ImportCodexMcpResult, McpApprovalPolicy, McpServerProfile, McpServerTestResult,
    McpTransportKind, PromptPreset, PromptsOverview, SaveMcpServerInput, SavePromptPresetInput,
    SkillsOverview, WorkspaceScopeInput,
};

impl SuDexRuntime {
    // -----------------------------------------------------------------------
    // Battle 3: Skills, System Prompt Presets, and External MCP Client APIs
    // -----------------------------------------------------------------------

    fn scan_skills_bundle(&self, disabled_skill_ids: &[String]) -> ScannedSkillsBundle {
        let ws_path = self.current_workspace_path();
        scan_skills_and_rules(ws_path.as_deref(), &self.global_skill_roots, disabled_skill_ids)
    }

    pub(crate) fn scan_skills_bundle_for(
        &self,
        workspace_root_override: Option<&str>,
        disabled_skill_ids: &[String],
    ) -> ScannedSkillsBundle {
        let ws_path = match workspace_root_override.map(str::trim).filter(|s| !s.is_empty()) {
            Some(explicit) => Some(PathBuf::from(explicit)),
            None => self.current_workspace_path(),
        };
        scan_skills_and_rules(
            ws_path.as_deref(),
            &self.global_skill_roots,
            disabled_skill_ids,
        )
    }

    fn skills_overview(&self, ws: Option<&Path>, disabled_ids: &[String]) -> SkillsOverview {
        let mut overview = scan_skills_and_rules(ws, &self.global_skill_roots, disabled_ids).overview;
        overview.commands = skills::list_commands(ws, &self.global_skill_roots);
        overview
    }

    pub fn list_skills(&self) -> Result<SkillsOverview, String> {
        self.list_skills_in_scope(None)
    }

    pub fn list_skills_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<SkillsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let disabled_ids = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            ext.data.disabled_skill_ids.clone()
        };
        Ok(self.skills_overview(root.as_deref().map(Path::new), &disabled_ids))
    }

    /// Clears all session-scoped MCP approvals (`mcp:<server_id>:*`) across active threads.
    /// LOCK ORDER INVARIANT: MUST ONLY be called AFTER `self.extensions` lock has been released.
    fn clear_mcp_thread_approvals(&self, server_id: &str) {
        let prefix = format!("mcp:{server_id}:");
        if let Ok(mut guard) = self.state.lock() {
            guard
                .thread_approvals
                .retain(|(_, _, cat)| !cat.starts_with(&prefix));
        }
    }

    pub fn set_skill_enabled(&self, skill_id: &str, enabled: bool) -> Result<SkillsOverview, String> {
        self.set_skill_enabled_in_scope(skill_id, enabled, None)
    }

    pub fn set_skill_enabled_in_scope(
        &self,
        skill_id: &str,
        enabled: bool,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<SkillsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let clean_id = skill_id.trim();
        if clean_id.is_empty() {
            return Err("Skill 标识不能为空".into());
        }
        let disabled_ids = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                if enabled {
                    data.disabled_skill_ids.retain(|id| id != clean_id);
                } else if !data.disabled_skill_ids.iter().any(|id| id == clean_id) {
                    data.disabled_skill_ids.push(clean_id.to_string());
                }
                Ok(data.disabled_skill_ids.clone())
            })?
        };
        Ok(self.skills_overview(root.as_deref().map(Path::new), &disabled_ids))
    }

    pub fn list_prompts(&self) -> Result<PromptsOverview, String> {
        self.list_prompts_in_scope(None)
    }

    pub fn list_prompts_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<PromptsOverview, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            let presets = merged_prompt_presets(&ext.data.prompt_presets);
            let active = resolve_active_prompt_preset(&ext.data).map(|p| p.id);
            (presets, active, ext.data.disabled_skill_ids.clone())
        };
        let bundle = scan_skills_and_rules(root.as_deref().map(Path::new), &self.global_skill_roots, &disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn save_prompt_preset(&self, input: SavePromptPresetInput) -> Result<PromptsOverview, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("系统提示词预设名称不能为空".into());
        }
        if name.chars().count() > 80 {
            return Err("系统提示词预设名称不能超过 80 个字符".into());
        }
        let content = input.content.trim();
        if content.is_empty() {
            return Err("系统提示词正文内容不能为空".into());
        }
        if content.chars().count() > MAX_PROMPT_PRESET_CHARS {
            return Err(format!(
                "系统提示词正文超出上限（最多 {MAX_PROMPT_PRESET_CHARS} 个字符）"
            ));
        }
        let description: String = input.description.trim().chars().take(200).collect();

        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(existing_id) => {
                        if is_builtin_preset_id(existing_id) {
                            return Err("内置系统提示词预设为只读，请另建自定义预设".into());
                        }
                        existing_id.to_string()
                    }
                    None => self.next_id("prompt"),
                };

                let record = PromptPreset {
                    id: id.clone(),
                    name: name.to_string(),
                    description: description.clone(),
                    content: content.to_string(),
                    is_builtin: false,
                };
                if let Some(slot) = data.prompt_presets.iter_mut().find(|p| p.id == id) {
                    *slot = record;
                } else {
                    data.prompt_presets.push(record);
                }

                let presets = merged_prompt_presets(&data.prompt_presets);
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((presets, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn delete_prompt_preset(&self, preset_id: &str) -> Result<PromptsOverview, String> {
        let clean_id = preset_id.trim();
        if clean_id.is_empty() {
            return Err("预设标识不能为空".into());
        }
        if is_builtin_preset_id(clean_id) {
            return Err("内置系统提示词预设不允许删除".into());
        }
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let before_len = data.prompt_presets.len();
                data.prompt_presets.retain(|p| p.id != clean_id);
                if data.prompt_presets.len() == before_len {
                    return Err(format!("未找到指定的自定义提示词预设：{clean_id}"));
                }
                if data.active_prompt_preset_id.as_deref() == Some(clean_id) {
                    data.active_prompt_preset_id = None;
                }
                let presets = merged_prompt_presets(&data.prompt_presets);
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((presets, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn set_active_prompt_preset(
        &self,
        preset_id: Option<String>,
    ) -> Result<PromptsOverview, String> {
        let cleaned = preset_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let (presets, active_preset_id, disabled_ids) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let all = merged_prompt_presets(&data.prompt_presets);
                if let Some(ref target_id) = cleaned {
                    if !all.iter().any(|p| p.id == *target_id) {
                        return Err(format!("未找到指定的系统提示词预设：{target_id}"));
                    }
                }
                data.active_prompt_preset_id = cleaned.clone();
                let active = resolve_active_prompt_preset(data).map(|p| p.id);
                Ok((all, active, data.disabled_skill_ids.clone()))
            })?
        };
        let bundle = self.scan_skills_bundle(&disabled_ids);
        Ok(PromptsOverview {
            presets,
            active_preset_id,
            project_rules: bundle.overview.project_rules,
        })
    }

    pub fn list_mcp_servers(&self) -> Result<Vec<McpServerProfile>, String> {
        let mut ext = self
            .extensions
            .lock()
            .map_err(|_| "扩展配置存储锁异常".to_string())?;
        ext.sync_from_disk_graceful();
        Ok(ext
            .data
            .mcp_servers
            .iter()
            .map(|rec| rec.to_profile(self.secrets.as_ref()))
            .collect())
    }

    pub fn save_mcp_server(&self, input: SaveMcpServerInput) -> Result<McpServerProfile, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("MCP Server 名称不能为空".into());
        }
        let mut clean_env = BTreeMap::new();
        for (k, v) in input.env {
            let kt = k.trim();
            if kt.is_empty() {
                continue;
            }
            clean_env.insert(kt.to_string(), v);
        }
        let clean_args: Vec<String> = input
            .args
            .into_iter()
            .map(|a| a.trim().to_string())
            .filter(|a| !a.is_empty())
            .collect();
        let clean_disabled: Vec<String> = {
            let mut seen = HashSet::new();
            let mut out = Vec::new();
            for item in input.disabled_tools {
                let t = item.trim();
                if !t.is_empty() && seen.insert(t.to_string()) {
                    out.push(t.to_string());
                }
            }
            out
        };

        let (command, endpoint) = match input.transport {
            McpTransportKind::Stdio => (
                input
                    .command
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                None,
            ),
            McpTransportKind::StreamableHttp => {
                let raw_ep = input
                    .endpoint
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Streamable HTTP MCP Server 必须填写服务地址".to_string())?;
                let validated = validate_endpoint(raw_ep)?;
                (None, Some(validated.normalized))
            }
        };

        let submitted_token = input
            .auth_token
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        enum SecretMutation {
            None,
            Set(String),
            Delete,
        }

        let (candidate, secret_mutation, disconnect_id, clear_approvals_id) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(existing_id) => {
                        if data.mcp_servers.iter().any(|s| s.id == existing_id) {
                            existing_id.to_string()
                        } else {
                            sanitize_mcp_server_id(existing_id)
                        }
                    }
                    None => {
                        let base = sanitize_mcp_server_id(name);
                        if !data.mcp_servers.iter().any(|s| s.id == base) {
                            base
                        } else {
                            sanitize_mcp_server_id(&self.next_id("mcp"))
                        }
                    }
                };

                let existing = data.mcp_servers.iter().find(|s| s.id == id).cloned();
                let mut candidate = McpServerRecord {
                    id: id.clone(),
                    name: name.to_string(),
                    transport: input.transport,
                    enabled: input.enabled,
                    command: command.clone(),
                    args: clean_args.clone(),
                    env: clean_env.clone(),
                    endpoint: endpoint.clone(),
                    approval_policy: input.approval_policy,
                    disabled_tools: clean_disabled.clone(),
                    cached_tools: Vec::new(),
                    last_checked_at: None,
                    last_error: None,
                };
                validate_mcp_server_record(&candidate)?;

                let fp_changed = existing.as_ref().is_some_and(|prev| {
                    server_config_fingerprint(prev) != server_config_fingerprint(&candidate)
                });
                if let Some(ref prev) = existing {
                    if !fp_changed {
                        candidate.cached_tools = prev
                            .cached_tools
                            .iter()
                            .map(|t| {
                                let mut copy = t.clone();
                                copy.qualified_name = qualify_mcp_tool_name(&id, &copy.name);
                                copy
                            })
                            .collect();
                        candidate.last_checked_at = prev.last_checked_at;
                        candidate.last_error = prev.last_error.clone();
                    }
                }

                let switched_to_stdio = candidate.transport == McpTransportKind::Stdio;
                let endpoint_changed = existing
                    .as_ref()
                    .is_some_and(|prev| prev.endpoint != candidate.endpoint);

                let secret_mutation = if switched_to_stdio || input.clear_auth_token {
                    SecretMutation::Delete
                } else if let Some(ref tok) = submitted_token {
                    SecretMutation::Set(tok.clone())
                } else if endpoint_changed {
                    // Endpoint changed without submitting a new token -> clear old site's secret
                    SecretMutation::Delete
                } else {
                    SecretMutation::None
                };

                if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == id) {
                    *slot = candidate.clone();
                } else {
                    data.mcp_servers.push(candidate.clone());
                }

                let should_disconnect = existing.as_ref().is_some_and(|_prev| {
                    !candidate.enabled
                        || fp_changed
                        || input.clear_auth_token
                        || submitted_token.is_some()
                        || switched_to_stdio
                        || endpoint_changed
                });
                let should_clear_approvals = existing.as_ref().is_some_and(|prev| {
                    fp_changed
                        || prev.approval_policy != candidate.approval_policy
                        || prev.enabled != candidate.enabled
                        || !candidate.enabled
                });
                Ok((
                    candidate,
                    secret_mutation,
                    should_disconnect.then_some(id.clone()),
                    should_clear_approvals.then_some(id),
                ))
            })?
        };

        // Update OS credential vault AFTER transactional config persistence & lock release
        match secret_mutation {
            SecretMutation::None => {}
            SecretMutation::Set(tok) => self.secrets.set_mcp_secret(&candidate.id, &tok)?,
            SecretMutation::Delete => self.secrets.delete_mcp_secret(&candidate.id)?,
        }
        // Clear session approvals AFTER `self.extensions` lock is released (strict lock order!)
        if let Some(sid) = clear_approvals_id {
            self.clear_mcp_thread_approvals(&sid);
        }
        if let Some(sid) = disconnect_id {
            self.mcp.disconnect_server(&sid);
        }
        Ok(candidate.to_profile(self.secrets.as_ref()))
    }

    pub fn delete_mcp_server(&self, server_id: &str) -> Result<(), String> {
        let clean_id = server_id.trim();
        if clean_id.is_empty() {
            return Err("MCP Server 标识不能为空".into());
        }
        // 1. Transactionally remove from config and persist first
        {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let before = data.mcp_servers.len();
                data.mcp_servers.retain(|s| s.id != clean_id);
                if data.mcp_servers.len() == before {
                    return Err(format!("未找到指定的 MCP Server：{clean_id}"));
                }
                Ok(())
            })?;
        }
        // 2. Release `extensions` lock -> clear session approvals -> disconnect/kill processes -> clear secret
        self.clear_mcp_thread_approvals(clean_id);
        self.mcp.disconnect_server(clean_id);
        self.secrets.delete_mcp_secret(clean_id)?;
        Ok(())
    }

    pub async fn test_mcp_server(&self, server_id: &str) -> Result<McpServerTestResult, String> {
        let clean_id = server_id.trim();
        let record = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.sync_from_disk_graceful();
            ext.data
                .mcp_servers
                .iter()
                .find(|s| s.id == clean_id)
                .cloned()
                .ok_or_else(|| format!("未找到指定的 MCP Server：{clean_id}"))?
        };
        let probed_fp = server_config_fingerprint(&record);

        let mut res = self
            .mcp
            .test_and_list_tools(&record, self.secrets.as_ref(), &self.http, &self.http_loopback)
            .await;
        let checked_at = now_millis();
        res.checked_at = Some(checked_at);

        if let Ok(mut ext) = self.extensions.lock() {
            let _ = ext.update_and_persist(|data| {
                if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == clean_id) {
                    // Only write back probe results if the server config fingerprint has not changed
                    if server_config_fingerprint(slot) == probed_fp {
                        slot.last_checked_at = Some(checked_at);
                        if res.ok {
                            slot.cached_tools = res.tools.clone();
                            slot.last_error = None;
                        } else {
                            slot.last_error = Some(res.message.clone());
                        }
                    }
                }
                Ok(())
            });
        }
        Ok(res)
    }

    pub fn import_codex_mcp(&self) -> Result<ImportCodexMcpResult, String> {
        self.import_codex_mcp_in_scope(None)
    }

    pub fn import_codex_mcp_in_scope(
        &self,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<ImportCodexMcpResult, String> {
        let root = self.workspace_root_for_scope(scope)?;
        let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from);
        self.import_local_mcp(root.as_deref().map(Path::new), default_codex_dir().as_deref(), home.as_deref())
    }

    pub fn import_codex_mcp_from_dir(&self, codex_dir: &Path) -> Result<ImportCodexMcpResult, String> {
        self.import_local_mcp(None, Some(codex_dir), None)
    }

    pub(crate) fn import_local_mcp(&self, workspace: Option<&Path>, codex_dir: Option<&Path>, home: Option<&Path>) -> Result<ImportCodexMcpResult, String> {
        let parsed = parse_local_mcp_sources(workspace, codex_dir, home)?;

        let (imported_ids, imported_names, secrets_to_clear) = {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                let mut ids = Vec::new();
                let mut names = Vec::new();
                let mut clear_secrets = Vec::new();

                for item in &parsed.servers {
                    // Imported servers stay disabled until reviewed, regardless of their source.
                    let record = McpServerRecord {
                        id: item.sudex_id.clone(),
                        name: item.name.clone(),
                        transport: item.transport,
                        enabled: false,
                        command: item.command.clone(),
                        args: item.args.clone(),
                        env: BTreeMap::new(),
                        endpoint: item.endpoint.clone(),
                        approval_policy: McpApprovalPolicy::AlwaysAsk,
                        disabled_tools: Vec::new(),
                        cached_tools: Vec::new(),
                        last_checked_at: None,
                        last_error: None,
                    };
                    if let Some(slot) = data.mcp_servers.iter_mut().find(|s| s.id == record.id) {
                        if record.transport == McpTransportKind::Stdio
                            || slot.endpoint != record.endpoint
                        {
                            clear_secrets.push(record.id.clone());
                        }
                        *slot = record;
                    } else {
                        data.mcp_servers.push(record);
                    }
                    ids.push(item.sudex_id.clone());
                    names.push(item.name.clone());
                }
                Ok((ids, names, clear_secrets))
            })?
        };

        for sid in &imported_ids {
            self.clear_mcp_thread_approvals(sid);
            self.mcp.disconnect_server(sid);
        }
        for sid in &secrets_to_clear {
            let _ = self.secrets.delete_mcp_secret(sid);
        }

        let count = imported_ids.len();
        let skip_note = if parsed.skipped_notices.is_empty() {
            String::new()
        } else {
            format!("；{}", parsed.skipped_notices.join("；"))
        };
        let message = format!(
            "已只读导入 {count} 个本地 MCP Server（全部默认禁用，请核对配置后手动开启）：{}{skip_note}",
            imported_names.join("、")
        );

        Ok(ImportCodexMcpResult {
            imported_count: count,
            imported_server_ids: imported_ids,
            imported_server_names: imported_names,
            skipped_notices: parsed.skipped_notices,
            message,
        })
    }

    pub fn shutdown_mcp_servers(&self) {
        self.mcp.shutdown_all();
    }
}
