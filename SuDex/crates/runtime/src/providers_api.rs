use super::{now_millis, RuntimeCoordState, SuDexRuntime};
use crate::codex_import::{default_codex_dir, parse_codex_config_dir};
use crate::credentials::{resolve_request_url, validate_endpoint, SecretStore};
use crate::providers::{fetch_models_from_endpoint_with_fallback, probe_endpoint_with_fallback};
use crate::shared_providers::{providers_differ_from_defaults, SharedReadError};
use std::path::Path;
use sudex_protocol::{
    FetchModelsResult, FetchProviderModelsInput, ImportCodexConfigResult, ProviderProfile,
    ProviderTestResult, RuntimeEventPayload, SaveProviderInput, TestProviderDraftInput,
};

impl RuntimeCoordState {
    pub(crate) fn sync_providers_from_shared(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        let records = match tracker.read_if_changed() {
            Ok(Some(recs)) => recs,
            Ok(None) => return Ok(()),
            Err(SharedReadError::Corrupt(_)) => {
                // Corrupt JSON, unsupported version, or empty providers: quarantine aside
                // and degrade gracefully to local SQLite providers without blocking reads/saves.
                let _ = tracker.quarantine_corrupt_file();
                return Ok(());
            }
            Err(SharedReadError::TransientIoOrLock(_)) => {
                // Transient lock timeout or OS file contention: skip this sync pass and keep
                // existing local SQLite/in-memory providers WITHOUT quarantining the valid file.
                return Ok(());
            }
        };
        let mut profiles = Vec::with_capacity(records.len());
        for rec in &records {
            let has_key = secrets.has_api_key(&rec.id).unwrap_or(false);
            if let Ok(profile) = rec.to_provider_profile(has_key) {
                profiles.push(profile);
            }
        }
        if profiles.is_empty() {
            let _ = tracker.quarantine_corrupt_file();
            return Ok(());
        }
        self.store.replace_all_providers(&profiles, now_millis())?;
        Ok(())
    }

    fn flush_providers_to_shared(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        let profiles = self.store.list_providers(secrets)?;
        tracker.write_profiles(&profiles)
    }

    pub(crate) fn init_shared_providers(&mut self, secrets: &dyn SecretStore) -> Result<(), String> {
        let Some(tracker) = self.shared_providers.as_mut() else {
            return Ok(());
        };
        if tracker.path.exists() {
            match tracker.read_if_changed() {
                Ok(Some(records)) => {
                    let mut profiles = Vec::with_capacity(records.len());
                    for rec in &records {
                        let has_key = secrets.has_api_key(&rec.id).unwrap_or(false);
                        if let Ok(profile) = rec.to_provider_profile(has_key) {
                            profiles.push(profile);
                        }
                    }
                    if profiles.is_empty() {
                        let _ = tracker.quarantine_corrupt_file();
                    } else {
                        self.store.replace_all_providers(&profiles, now_millis())?;
                    }
                }
                Ok(None) => {}
                Err(SharedReadError::Corrupt(_)) => {
                    let _ = tracker.quarantine_corrupt_file();
                }
                Err(SharedReadError::TransientIoOrLock(_)) => {
                    // Never quarantine intact shared config on transient lock/I/O contention.
                }
            }
        } else {
            let current = self.store.list_providers(secrets)?;
            let to_write = if providers_differ_from_defaults(&current) {
                current
            } else {
                crate::credentials::default_provider_templates()
            };
            if to_write != self.store.list_providers(secrets)? {
                self.store.replace_all_providers(&to_write, now_millis())?;
            }
            let final_profiles = self.store.list_providers(secrets)?;
            tracker.write_profiles(&final_profiles)?;
        }
        Ok(())
    }
}

impl SuDexRuntime {
    pub fn list_providers(&self) -> Result<Vec<ProviderProfile>, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        guard.store.list_providers(self.secrets.as_ref())
    }

    pub fn save_provider(&self, input: SaveProviderInput) -> Result<ProviderProfile, String> {
        let name = input.name.trim();
        if name.is_empty() {
            return Err("服务商名称不能为空".into());
        }
        let validated = validate_endpoint(&input.endpoint)?;
        if input.models.is_empty() {
            return Err("请至少保留一个可用模型".into());
        }
        let cleaned_models: Vec<_> = input
            .models
            .into_iter()
            .filter_map(|m| {
                let id = m.id.trim().to_string();
                let label = m.label.trim().to_string();
                if id.is_empty() {
                    None
                } else {
                    Some(sudex_protocol::ModelOption {
                        label: if label.is_empty() { id.clone() } else { label },
                        id,
                    })
                }
            })
            .collect();
        if cleaned_models.is_empty() {
            return Err("模型标识不能为空".into());
        }

        let default_model = if cleaned_models.iter().any(|m| m.id == input.default_model) {
            input.default_model.trim().to_string()
        } else {
            cleaned_models[0].id.clone()
        };

        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        let id = match input.id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(existing_id) => existing_id.to_string(),
            None => self.next_id("provider"),
        };

        let existing = guard.store.get_provider(&id, self.secrets.as_ref())?;
        let sort_order = if existing.is_some() {
            guard
                .store
                .list_providers(self.secrets.as_ref())?
                .iter()
                .position(|p| p.id == id)
                .unwrap_or(0) as i64
        } else {
            guard.store.next_provider_sort_order()?
        };

        if input.clear_api_key {
            self.secrets.delete_api_key(&id)?;
        } else if let Some(new_key) = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.secrets.set_api_key(&id, new_key)?;
        }

        let has_api_key = self.secrets.has_api_key(&id)?;
        let external_consent_granted = if validated.is_local_loopback {
            true
        } else if let Some(prev) = &existing {
            if prev.endpoint == validated.normalized {
                prev.external_consent_granted
            } else {
                false
            }
        } else {
            false
        };

        let profile = ProviderProfile {
            id: id.clone(),
            name: name.to_string(),
            protocol: input.protocol,
            endpoint: validated.normalized,
            has_api_key,
            is_local_loopback: validated.is_local_loopback,
            models: cleaned_models,
            default_model,
            external_consent_granted,
            verified_at: existing.as_ref().and_then(|p| p.verified_at),
            capabilities: input
                .capabilities
                .or_else(|| existing.map(|p| p.capabilities))
                .unwrap_or_default(),
        };

        guard
            .store
            .upsert_provider_row(&profile, sort_order, now_millis())?;
        guard.flush_providers_to_shared(self.secrets.as_ref())?;
        Ok(profile)
    }

    pub fn delete_provider(&self, provider_id: &str) -> Result<(), String> {
        let updated_summaries = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            if guard
                .running_turns
                .values()
                .any(|active| active.provider_id == provider_id)
            {
                return Err("该服务商正被运行中的对话使用，请先点击停止生成后再删除".into());
            }
            let all = guard.store.list_providers(self.secrets.as_ref())?;
            if all.len() <= 1 {
                return Err("至少需要保留一个服务商配置".into());
            }
            if !all.iter().any(|p| p.id == provider_id) {
                return Err("未找到指定服务商".into());
            }
            let fallback = all
                .iter()
                .find(|p| p.id != provider_id)
                .ok_or_else(|| "至少需要保留一个可用服务商配置".to_string())?;
            let fallback_model = if !fallback.default_model.trim().is_empty() {
                fallback.default_model.clone()
            } else {
                fallback
                    .models
                    .first()
                    .map(|m| m.id.clone())
                    .unwrap_or_default()
            };

            self.secrets.delete_api_key(provider_id)?;
            guard.store.delete_provider(provider_id)?;
            let new_seg_prefix = self.next_id("seg");
            let affected_ids = guard.store.migrate_threads_from_deleted_provider(
                provider_id,
                &fallback.id,
                &fallback_model,
                &new_seg_prefix,
                now_millis(),
            )?;
            guard.flush_providers_to_shared(self.secrets.as_ref())?;

            let mut summaries = Vec::with_capacity(affected_ids.len());
            for tid in affected_ids {
                let running_turn_id = guard.running_turns.get(&tid).map(|a| a.turn_id.clone());
                if let Ok(Some(summary)) = guard.store.get_thread_summary(&tid, running_turn_id) {
                    summaries.push(summary);
                }
            }
            summaries
        };

        for summary in updated_summaries {
            let tid = summary.id.clone();
            self.emit_event(tid, RuntimeEventPayload::ThreadSummaryUpdated { summary });
        }
        Ok(())
    }

    pub async fn test_provider(&self, provider_id: &str) -> Result<ProviderTestResult, String> {
        let (provider, api_key) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            let provider = guard
                .store
                .get_provider(provider_id, self.secrets.as_ref())?
                .ok_or_else(|| format!("未找到服务商：{provider_id}"))?;
            let key = self.secrets.get_api_key(provider_id)?;
            (provider, key)
        };

        let model = if !provider.default_model.trim().is_empty() {
            provider.default_model.clone()
        } else {
            provider
                .models
                .first()
                .map(|m| m.id.clone())
                .unwrap_or_default()
        };

        let resolved_preview = resolve_request_url(&provider.endpoint, provider.protocol)
            .ok()
            .map(|r| r.display_url);

        match probe_endpoint_with_fallback(
            self.http_for(&provider),
            self.http_fallback_for(&provider),
            provider.protocol,
            &provider.endpoint,
            api_key.as_deref().map(String::as_str),
            &model,
        )
        .await
        {
            Ok((latency_ms, message, resolved_url)) => {
                let mut verified_at_out = None;
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                    if let Ok(Some(latest)) =
                        guard.store.get_provider(provider_id, self.secrets.as_ref())
                    {
                        if latest.endpoint == provider.endpoint
                            && latest.protocol == provider.protocol
                        {
                            let verified_at = now_millis();
                            if guard
                                .store
                                .set_provider_verified(provider_id, verified_at)
                                .is_ok()
                            {
                                let _ = guard.flush_providers_to_shared(self.secrets.as_ref());
                                verified_at_out = Some(verified_at);
                            }
                        }
                    }
                }
                Ok(ProviderTestResult {
                    ok: true,
                    provider_id: provider_id.to_string(),
                    latency_ms,
                    message,
                    verified_at: verified_at_out,
                    resolved_url: Some(resolved_url),
                })
            }
            Err(err_msg) => Ok(ProviderTestResult {
                ok: false,
                provider_id: provider_id.to_string(),
                latency_ms: 0,
                message: err_msg,
                verified_at: None,
                resolved_url: resolved_preview,
            }),
        }
    }

    pub async fn test_provider_draft(
        &self,
        input: TestProviderDraftInput,
    ) -> Result<ProviderTestResult, String> {
        let provider_id_clean = input
            .provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (stored_provider, fallback_key) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.sync_providers_from_shared(self.secrets.as_ref())?;
            let stored = match provider_id_clean.as_deref() {
                Some(pid) => guard.store.get_provider(pid, self.secrets.as_ref())?,
                None => None,
            };
            let key = if input
                .api_key
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
            {
                None
            } else if !input.clear_api_key {
                match provider_id_clean.as_deref() {
                    Some(pid) => self.secrets.get_api_key(pid)?,
                    None => None,
                }
            } else {
                None
            };
            (stored, key)
        };

        let effective_key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| fallback_key.as_deref().map(String::as_str));

        let model_id = input
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                stored_provider.as_ref().and_then(|p| {
                    if !p.default_model.trim().is_empty() {
                        Some(p.default_model.clone())
                    } else {
                        p.models.first().map(|m| m.id.clone())
                    }
                })
            })
            .unwrap_or_default();

        let resolved_preview = resolve_request_url(&input.endpoint, input.protocol)
            .ok()
            .map(|r| r.display_url);

        match probe_endpoint_with_fallback(
            self.http_for_endpoint(&input.endpoint),
            self.http_fallback_for_endpoint(&input.endpoint),
            input.protocol,
            &input.endpoint,
            effective_key,
            &model_id,
        )
        .await
        {
            Ok((latency_ms, message, resolved_url)) => {
                let has_inline_key = input
                    .api_key
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
                let mut verified_at_out = None;
                if !has_inline_key && !input.clear_api_key && stored_provider.is_some() {
                    if let (Some(pid), Ok(validated)) = (
                        provider_id_clean.as_deref(),
                        validate_endpoint(&input.endpoint),
                    ) {
                        if let Ok(mut guard) = self.state.lock() {
                            let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                            if let Ok(Some(latest)) =
                                guard.store.get_provider(pid, self.secrets.as_ref())
                            {
                                if latest.endpoint == validated.normalized
                                    && latest.protocol == input.protocol
                                {
                                    let now = now_millis();
                                    if guard.store.set_provider_verified(pid, now).is_ok() {
                                        let _ =
                                            guard.flush_providers_to_shared(self.secrets.as_ref());
                                        verified_at_out = Some(now);
                                    }
                                }
                            }
                        }
                    }
                }
                Ok(ProviderTestResult {
                    ok: true,
                    provider_id: provider_id_clean.unwrap_or_default(),
                    latency_ms,
                    message,
                    verified_at: verified_at_out,
                    resolved_url: Some(resolved_url),
                })
            }
            Err(err_msg) => Ok(ProviderTestResult {
                ok: false,
                provider_id: provider_id_clean.unwrap_or_default(),
                latency_ms: 0,
                message: err_msg,
                verified_at: None,
                resolved_url: resolved_preview,
            }),
        }
    }

    pub async fn fetch_provider_models(
        &self,
        input: FetchProviderModelsInput,
    ) -> Result<FetchModelsResult, String> {
        let provider_id_clean = input
            .provider_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let fallback_key = if input
            .api_key
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
        {
            None
        } else if !input.clear_api_key {
            match provider_id_clean {
                Some(pid) => self.secrets.get_api_key(pid)?,
                None => None,
            }
        } else {
            None
        };

        let effective_key = input
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| fallback_key.as_deref().map(String::as_str));

        let res = fetch_models_from_endpoint_with_fallback(
            self.http_for_endpoint(&input.endpoint),
            self.http_fallback_for_endpoint(&input.endpoint),
            input.protocol,
            &input.endpoint,
            effective_key,
        )
        .await?;

        if !res.model_capabilities.is_empty() {
            if let (Some(pid), Ok(validated)) = (
                provider_id_clean,
                validate_endpoint(&input.endpoint),
            ) {
                if let Ok(mut guard) = self.state.lock() {
                    let _ = guard.sync_providers_from_shared(self.secrets.as_ref());
                    if let Ok(Some(mut existing)) =
                        guard.store.get_provider(pid, self.secrets.as_ref())
                    {
                        if existing.endpoint == validated.normalized {
                            for (mid, mcap) in &res.model_capabilities {
                                existing
                                    .capabilities
                                    .per_model
                                    .insert(mid.clone(), mcap.clone());
                            }
                            let sort_order = guard
                                .store
                                .list_providers(self.secrets.as_ref())
                                .ok()
                                .and_then(|all| all.iter().position(|p| p.id == pid))
                                .unwrap_or(0) as i64;
                            if guard
                                .store
                                .upsert_provider_row(&existing, sort_order, now_millis())
                                .is_ok()
                            {
                                let _ = guard.flush_providers_to_shared(self.secrets.as_ref());
                            }
                        }
                    }
                }
            }
        }

        Ok(res)
    }

    pub fn import_codex_config(&self) -> Result<ImportCodexConfigResult, String> {
        let dir = default_codex_dir()
            .ok_or_else(|| "无法定位当前用户主目录以读取 ~/.codex/config.toml".to_string())?;
        self.import_codex_config_from_dir(&dir)
    }

    pub fn import_codex_config_from_dir(
        &self,
        codex_dir: &Path,
    ) -> Result<ImportCodexConfigResult, String> {
        let parsed = parse_codex_config_dir(codex_dir)?;
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;

        let mut imported_ids = Vec::new();
        let mut imported_names = Vec::new();
        let mut imported_keys_count = 0usize;

        for item in parsed.providers {
            let existing = guard
                .store
                .get_provider(&item.sudex_id, self.secrets.as_ref())?;
            let sort_order = if existing.is_some() {
                guard
                    .store
                    .list_providers(self.secrets.as_ref())?
                    .iter()
                    .position(|p| p.id == item.sudex_id)
                    .unwrap_or(0) as i64
            } else {
                guard.store.next_provider_sort_order()?
            };

            if let Some(ref key) = item.api_key {
                self.secrets.set_api_key(&item.sudex_id, key.as_str())?;
                imported_keys_count += 1;
            }

            let mut merged_models = existing
                .as_ref()
                .map(|p| p.models.clone())
                .unwrap_or_default();
            for m in item.models {
                if !merged_models.iter().any(|ex| ex.id == m.id) {
                    merged_models.push(m);
                }
            }
            if merged_models.is_empty() {
                merged_models.push(sudex_protocol::ModelOption {
                    id: item.default_model.clone(),
                    label: item.default_model.clone(),
                });
            }

            let validated = validate_endpoint(&item.endpoint)?;
            let has_api_key = self.secrets.has_api_key(&item.sudex_id)?;
            let external_consent_granted = if validated.is_local_loopback {
                true
            } else {
                existing
                    .as_ref()
                    .is_some_and(|prev| prev.endpoint == validated.normalized && prev.external_consent_granted)
            };

            let mut merged_caps = existing.as_ref().map(|p| p.capabilities.clone()).unwrap_or_default();
            let resolved_default = sudex_protocol::resolve_model_capabilities(
                item.protocol,
                &item.default_model,
                Some(&merged_caps),
            );
            merged_caps.supports_reasoning = resolved_default.supports_reasoning;
            merged_caps.supports_vision = resolved_default.supports_vision;
            if let Some(cw) = item.context_window {
                merged_caps.context_window = Some(cw);
                merged_caps
                    .per_model
                    .entry(item.default_model.clone())
                    .or_default()
                    .context_window = Some(cw);
            } else if existing.is_none() {
                merged_caps.context_window = Some(resolved_default.context_window);
            }

            let profile = ProviderProfile {
                id: item.sudex_id.clone(),
                name: item.name.clone(),
                protocol: item.protocol,
                endpoint: validated.normalized,
                has_api_key,
                is_local_loopback: validated.is_local_loopback,
                models: merged_models,
                default_model: item.default_model.clone(),
                external_consent_granted,
                verified_at: existing.as_ref().and_then(|p| p.verified_at),
                capabilities: merged_caps,
            };
            guard
                .store
                .upsert_provider_row(&profile, sort_order, now_millis())?;
            imported_ids.push(profile.id);
            imported_names.push(profile.name);
        }

        guard.flush_providers_to_shared(self.secrets.as_ref())?;

        let count = imported_ids.len();
        let key_note = if imported_keys_count > 0 {
            format!("（其中 {imported_keys_count} 项密钥已安全写入系统凭据箱）")
        } else {
            "（未读取到明文密钥，请在表单内补充 API Key）".to_string()
        };
        let skip_note = if parsed.skipped_notices.is_empty() {
            String::new()
        } else {
            format!("；{}", parsed.skipped_notices.join("；"))
        };
        let message = format!(
            "已只读导入 {count} 个 Codex 服务商配置：{}{key_note}{skip_note}",
            imported_names.join("、")
        );

        Ok(ImportCodexConfigResult {
            imported_count: count,
            imported_provider_ids: imported_ids,
            imported_provider_names: imported_names,
            active_provider_id: parsed.active_provider_id,
            active_model_id: parsed.active_model_id,
            reasoning_effort: parsed.reasoning_effort,
            message,
        })
    }

    pub fn grant_external_destination(&self, provider_id: &str) -> Result<ProviderProfile, String> {
        let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
        guard.sync_providers_from_shared(self.secrets.as_ref())?;
        let exists = guard.store.get_provider(provider_id, self.secrets.as_ref())?;
        if exists.is_none() {
            return Err(format!("未找到服务商：{provider_id}"));
        }
        guard
            .store
            .set_external_consent(provider_id, true, now_millis())?;
        guard.flush_providers_to_shared(self.secrets.as_ref())?;
        guard
            .store
            .get_provider(provider_id, self.secrets.as_ref())?
            .ok_or_else(|| "读取授权后的服务商失败".into())
    }
}
