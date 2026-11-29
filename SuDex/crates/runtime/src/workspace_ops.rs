use super::{hydrate_snapshot_attachments, now_millis, SuDexRuntime};
use crate::edit_blobs::EditBlobStore;
use crate::history::{self, FileChangeRow};
use crate::tools::ToolProvider;
use std::collections::HashMap;
use sudex_protocol::{
    ActionState, AllowedPrefixesOverview, ApplyFileContentInput, ApplyFileContentResult,
    BackgroundProcessInfo, ConversationItem, FileChangeSource, FileNetDiffEntry, FilePreviewResult,
    GitCommitInput, GitCommitResult, GitWorkingTreeOverview, InspectGitWorkingTreeInput,
    IsolateThreadWorktreeInput, MergeThreadWorktreeInput, MergeThreadWorktreeResult, NoticeTone,
    PreviewFileApplyInput, PreviewFileApplyResult, ReadFilePreviewInput, RevertFileInput,
    RevertFileResult, RuntimeEventPayload, SetWorkspaceInput, StopBackgroundProcessInput,
    ThreadSnapshot, UndoActionInput, UndoTurnInput, UndoTurnResult, UpdateAllowedPrefixInput,
    WorkspaceInfo, WorkspaceScopeInput,
};

impl SuDexRuntime {
    pub fn get_workspace(&self) -> WorkspaceInfo {
        let mut info = self.tools.workspace_info();
        if let Some(ref root) = info.root_path {
            let norm = history::normalize_workspace_path_display(root);
            if !norm.is_empty() {
                info.root_path = Some(norm);
            }
        }
        if let Ok(guard) = self.state.lock() {
            info.recent_workspaces = guard.store.list_recent_workspaces();
        }
        info
    }

    pub fn list_workspace_files(&self, query: &str, limit: usize) -> Result<Vec<String>, String> {
        self.list_workspace_files_in_scope(query, limit, None)
    }

    pub fn list_workspace_files_in_scope(
        &self,
        query: &str,
        limit: usize,
        scope: Option<WorkspaceScopeInput>,
    ) -> Result<Vec<String>, String> {
        let root = self.workspace_root_for_scope(scope)?;
        self.tools.list_workspace_files_in(root.as_deref(), query, limit)
    }

    pub fn set_workspace(&self, input: SetWorkspaceInput) -> Result<WorkspaceInfo, String> {
        let cleaned = input
            .root_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let info = {
            let guard = self
                .state
                .lock()
                .map_err(|_| "运行态存储锁异常".to_string())?;
            if !guard.running_turns.is_empty() {
                return Err(
                    "当前有正在运行或等待审批的对话轮次，请先等待完成或点击停止后再切换工作区"
                        .into(),
                );
            }
            if !guard.busy_threads.is_empty() {
                return Err(
                    "当前有会话正在执行上下文压缩或撤销修改，请等待完成后再切换工作区".into(),
                );
            }
            let mut updated = self.tools.set_workspace(cleaned)?;
            if let Some(ref root) = updated.root_path {
                let norm = history::normalize_workspace_path_display(root);
                if !norm.is_empty() {
                    updated.root_path = Some(norm);
                }
            }
            let now_ms = now_millis();
            let _ = guard
                .store
                .set_metadata("workspace_root", updated.root_path.as_deref(), now_ms);
            if let Some(ref root) = updated.root_path {
                if let Ok(recents) = guard.store.record_recent_workspace(root, now_ms) {
                    updated.recent_workspaces = recents;
                }
            } else {
                updated.recent_workspaces = guard.store.list_recent_workspaces();
            }
            updated
        };

        self.emit_event(
            "",
            RuntimeEventPayload::WorkspaceUpdated {
                workspace: info.clone(),
            },
        );
        Ok(info)
    }

    pub fn read_file_preview(&self, input: ReadFilePreviewInput) -> Result<FilePreviewResult, String> {
        let ctx = input.context_lines.unwrap_or(28).clamp(5, 80);
        self.tools.read_file_preview_in(
            input.workspace_root.as_deref(),
            &input.path,
            input.line,
            ctx,
        )
    }

    pub fn isolate_thread_worktree(
        &self,
        input: IsolateThreadWorktreeInput,
    ) -> Result<ThreadSnapshot, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，无法切换独立 Git Worktree",
        )?;

        let (base_ws, slug) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            if row.worktree_branch.is_some() {
                return Err("当前会话已绑定独立 Git Worktree，无需重复开启".into());
            }
            let snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| format!("未找到对话：{}", input.thread_id))?;
            if !snap.turns.is_empty() {
                return Err(
                    "仅支持在新建对话尚未发送首轮消息前开启独立 Git Worktree".into(),
                );
            }
            let ws = row
                .workspace_root
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| self.get_workspace().root_path)
                .ok_or_else(|| {
                    "当前会话尚未绑定本地 Git 项目目录，请先在左侧选择项目后再开启独立 Worktree"
                        .to_string()
                })?;
            let raw_hint = input
                .branch_hint
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "新对话")
                .or_else(|| {
                    let t = row.title.trim();
                    (!t.is_empty() && t != "新对话").then_some(t)
                })
                .unwrap_or(&row.id);
            (ws, raw_hint.to_string())
        };

        let (wt_path, branch_name) =
            self.tools
                .create_managed_worktree(&base_ws, &self.worktrees_dir, &slug)?;
        let wt_norm = history::normalize_workspace_path_display(&wt_path);
        let base_norm = history::normalize_workspace_path_display(&base_ws);
        let sys_instructions = self.compose_system_instructions_for(Some(&wt_norm));

        let (notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            guard.store.set_thread_worktree(
                &input.thread_id,
                &wt_norm,
                &branch_name,
                &base_norm,
                now_ms,
            )?;
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已为当前会话开启独立 Git Worktree 隔离（分支 `{branch_name}`），文件读写与命令均在隔离目录内运行，左侧列表仍归属原项目。"
                ),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "开启 Worktree 后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "开启 Worktree 后加载会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    pub(crate) fn workspace_root_for_scope(&self, scope: Option<WorkspaceScopeInput>) -> Result<Option<String>, String> {
        let scope = scope.unwrap_or_default();
        if let Some(root) = scope.workspace_root.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            return Ok(Some(root.to_owned()));
        }
        self.resolve_scope_workspace_and_worktree(scope.thread_id.as_deref(), None)
            .map(|(root, _, _)| root)
    }

    fn resolve_scope_workspace_and_worktree(
        &self,
        thread_id: Option<&str>,
        explicit_workspace_root: Option<&str>,
    ) -> Result<(Option<String>, Option<String>, Option<String>), String> {
        if let Some(tid) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(tid)?
                .ok_or_else(|| format!("未找到会话：{tid}"))?;
            let ws = row
                .workspace_root
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    explicit_workspace_root
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                })
                .or_else(|| self.tools.workspace_info().root_path);
            return Ok((ws, row.worktree_branch, row.worktree_base_root));
        }
        let ws = explicit_workspace_root
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| self.tools.workspace_info().root_path);
        Ok((ws, None, None))
    }

    pub fn inspect_git_working_tree(
        &self,
        input: InspectGitWorkingTreeInput,
    ) -> Result<GitWorkingTreeOverview, String> {
        let (ws_root, wt_branch, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools.inspect_git_working_tree(
            ws_root.as_deref(),
            wt_branch.as_deref(),
            wt_base.as_deref(),
        )
    }

    pub fn commit_git_changes(&self, input: GitCommitInput) -> Result<GitCommitResult, String> {
        if let Some(tid) = input.thread_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(tid) {
                return Err("当前对话正在运行中，请等待本轮结束后再提交本地改动".into());
            }
        }
        let (ws_root, wt_branch, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let mut res = self.tools.commit_git_changes(
            ws_root.as_deref(),
            &input.paths,
            &input.message,
        )?;
        if wt_branch.is_some() || wt_base.is_some() {
            if let Ok(updated_overview) = self.tools.inspect_git_working_tree(
                ws_root.as_deref(),
                wt_branch.as_deref(),
                wt_base.as_deref(),
            ) {
                res.overview = updated_overview;
            }
        }

        if let Some(tid) = input.thread_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let emitted_opt = {
                if let Ok(mut guard) = self.state.lock() {
                    if guard.store.get_thread_row(tid).ok().flatten().is_some() {
                        let notice = ConversationItem::SystemNotice {
                            id: self.next_id("item"),
                            turn_id: None,
                            tone: NoticeTone::Info,
                            text: res.summary.clone(),
                            created_at: now_millis(),
                        };
                        let _ = guard.store.upsert_item(tid, &notice);
                        let summary_opt = guard.store.get_thread_summary(tid, None).ok().flatten();
                        Some((notice, summary_opt))
                    } else {
                        None
                    }
                } else {
                    None
                }
            };
            if let Some((notice, summary_opt)) = emitted_opt {
                self.emit_event(tid, RuntimeEventPayload::ItemUpserted { item: notice });
                if let Some(summary) = summary_opt {
                    self.emit_event(
                        tid,
                        RuntimeEventPayload::ThreadSummaryUpdated { summary },
                    );
                }
            }
        }
        Ok(res)
    }

    pub fn merge_thread_worktree(
        &self,
        input: MergeThreadWorktreeInput,
    ) -> Result<MergeThreadWorktreeResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请等待完成后再合入独立 Worktree",
        )?;

        let (wt_root, wt_branch, base_root) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let wt_branch = row.worktree_branch.ok_or_else(|| {
                "当前会话未开启独立 Git Worktree 隔离，无需执行分支合入".to_string()
            })?;
            let base_root = row.worktree_base_root.ok_or_else(|| {
                "缺少独立 Worktree 原主项目路径记录，无法自动合入".to_string()
            })?;
            let wt_root = row.workspace_root.ok_or_else(|| {
                "当前会话缺少独立 Worktree 目录绑定".to_string()
            })?;
            let shared_count = guard
                .store
                .count_threads_using_workspace_root(&wt_root)
                .unwrap_or(1);
            if shared_count > 1 {
                return Err(format!(
                    "当前独立 Worktree 目录仍被 {} 个分叉会话共享使用，请先处理或删除关联分叉会话后再执行合入回收",
                    shared_count
                ));
            }
            (wt_root, wt_branch, base_root)
        };

        let outcome = self.tools.merge_managed_worktree(
            &base_root,
            &wt_root,
            &wt_branch,
            input.commit_message.as_deref(),
        )?;
        let base_norm = history::normalize_workspace_path_display(&base_root);
        let sys_instructions = self.compose_system_instructions_for(Some(&base_norm));

        let (notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            guard.store.clear_thread_worktree_to_base(
                &input.thread_id,
                &base_norm,
                now_ms,
            )?;
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: outcome.detail.clone(),
                created_at: now_ms,
            };
            guard.store.upsert_item(&input.thread_id, &notice_item)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "合入 Worktree 后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "合入 Worktree 后加载会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (notice_item, summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(MergeThreadWorktreeResult {
            merged_branch: outcome.merged_branch,
            target_branch: outcome.target_branch,
            merged_commits: outcome.merged_commits,
            removed_worktree: outcome.removed_worktree,
            detail: outcome.detail,
            snapshot,
        })
    }

    pub fn list_allowed_command_prefixes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        let display_ws = wt_base.or(ws_root);
        Ok(AllowedPrefixesOverview {
            workspace_root: display_ws,
            prefixes,
        })
    }

    pub fn add_allowed_command_prefix(
        &self,
        input: UpdateAllowedPrefixInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let canonical = self.tools.normalize_command_prefix_rule(&input.prefix)?;
        self.record_allowed_command_prefix(ws_root.as_deref(), wt_base.as_deref(), &canonical)?;
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes,
        })
    }

    pub fn remove_allowed_command_prefix(
        &self,
        input: UpdateAllowedPrefixInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let target = input.prefix.trim();
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let keys = Self::workspace_prefix_keys(ws_root.as_deref(), wt_base.as_deref());
        if !keys.is_empty() && !target.is_empty() {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                for k in &keys {
                    if let Some(list) = data.allowed_command_prefixes.get_mut(k) {
                        list.retain(|item| !item.eq_ignore_ascii_case(target));
                        if list.is_empty() {
                            data.allowed_command_prefixes.remove(k);
                        }
                    }
                }
                Ok(())
            })?;
        }
        let prefixes = self.allowed_prefixes_for_workspace(ws_root.as_deref(), wt_base.as_deref());
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes,
        })
    }

    pub fn clear_allowed_command_prefixes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<AllowedPrefixesOverview, String> {
        let (ws_root, _, wt_base) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        let keys = Self::workspace_prefix_keys(ws_root.as_deref(), wt_base.as_deref());
        if !keys.is_empty() {
            let mut ext = self
                .extensions
                .lock()
                .map_err(|_| "扩展配置存储锁异常".to_string())?;
            ext.update_and_persist(|data| {
                for k in &keys {
                    data.allowed_command_prefixes.remove(k);
                }
                Ok(())
            })?;
        }
        Ok(AllowedPrefixesOverview {
            workspace_root: wt_base.or(ws_root),
            prefixes: Vec::new(),
        })
    }

    pub fn list_background_processes(
        &self,
        input: WorkspaceScopeInput,
    ) -> Result<Vec<BackgroundProcessInfo>, String> {
        let (ws_root, _, _) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools.list_background_processes(ws_root.as_deref())
    }

    pub async fn stop_background_process(
        &self,
        input: StopBackgroundProcessInput,
    ) -> Result<BackgroundProcessInfo, String> {
        let (ws_root, _, _) = self.resolve_scope_workspace_and_worktree(
            input.thread_id.as_deref(),
            input.workspace_root.as_deref(),
        )?;
        self.tools
            .stop_background_process(ws_root.as_deref(), &input.handle_id)
            .await
    }

    pub fn undo_action_edit(&self, input: UndoActionInput) -> Result<ThreadSnapshot, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请等待完成或停止后再撤销文件修改",
        )?;

        let (token, thread_ws_root, ledger_rows, all_active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .and_then(|r| r.workspace_root)
                .filter(|s| !s.trim().is_empty());
            let item = guard
                .store
                .get_item_for_thread(&input.thread_id, &input.item_id)?
                .ok_or_else(|| "未找到指定的操作记录".to_string())?;
            let tok = match item {
                ConversationItem::Action {
                    state,
                    undone,
                    undo_token,
                    ..
                } => {
                    if undone {
                        return Err("该次文件修改已经被撤销，无需重复操作".into());
                    }
                    if state != ActionState::Succeeded {
                        return Err("仅支持撤销已成功完成的文件修改操作".into());
                    }
                    undo_token.ok_or_else(|| "该操作不包含可撤销的快照令牌".to_string())?
                }
                _ => return Err("指定条目不是可撤销的文件修改操作".into()),
            };
            let rows_for_tok = guard
                .store
                .list_file_changes_by_undo_token(&input.thread_id, &tok)?;
            let all_active: Vec<FileChangeRow> = guard
                .store
                .list_file_changes(&input.thread_id)?
                .into_iter()
                .filter(|r| !r.undone)
                .collect();
            (tok, row_ws, rows_for_tok, all_active)
        };

        let active_tok_rows: Vec<&FileChangeRow> =
            ledger_rows.iter().filter(|r| !r.undone).collect();

        let (undo_res, reverted_change_ids) = if !ledger_rows.is_empty() {
            if active_tok_rows.is_empty() {
                return Err("该次文件修改已经被撤销，无需重复操作".into());
            }

            // Pre-flight check ALL active rows in this action batch BEFORE mutating disk
            let mut restore_plans = Vec::with_capacity(active_tok_rows.len());
            for lrow in &active_tok_rows {
                if let Some(latest_for_file) = all_active_rows
                    .iter()
                    .rev()
                    .find(|r| r.file_path == lrow.file_path)
                {
                    if latest_for_file.id != lrow.id {
                        return Err(format!(
                            "安全拒绝撤销：文件 `{}` 在该次操作后又有后续修改，请先回退后续修改或按单文件回退",
                            lrow.file_path
                        ));
                    }
                }
                let live_sha = self
                    .tools
                    .inspect_workspace_file_sha256(thread_ws_root.as_deref(), &lrow.file_path)?;
                if lrow.existed_after {
                    if live_sha.as_deref() != Some(lrow.new_sha256.as_str()) {
                        return Err(format!(
                            "安全拒绝撤销：文件 `{}` 磁盘 SHA-256 不一致（已在外部被手动修改或移除），已中止撤销以保护最新内容",
                            lrow.file_path
                        ));
                    }
                } else if live_sha.is_some() {
                    return Err(format!(
                        "安全拒绝撤销：已删除路径 `{}` 下已被外部重新创建文件，已中止恢复以保护新内容",
                        lrow.file_path
                    ));
                }

                let old_bytes = if lrow.existed_before {
                    self.edit_blobs
                        .get_bytes(&lrow.old_sha256)
                        .ok_or_else(|| {
                            format!("未找到 `{}` 的持久化编辑前快照，无法恢复", lrow.file_path)
                        })?
                } else {
                    Vec::new()
                };
                restore_plans.push((*lrow, old_bytes));
            }

            let mut file_labels = Vec::with_capacity(restore_plans.len());
            let mut last_detail = String::new();
            for (lrow, old_bytes) in restore_plans.into_iter().rev() {
                let res = self.tools.restore_file_state_in(
                    thread_ws_root.as_deref(),
                    &lrow.file_path,
                    lrow.existed_after,
                    &lrow.new_sha256,
                    lrow.existed_before,
                    &old_bytes,
                    &lrow.old_sha256,
                )?;
                last_detail = res.detail;
                file_labels.push(res.file_path);
            }
            file_labels.reverse();

            let change_ids: Vec<String> = active_tok_rows.iter().map(|r| r.id.clone()).collect();
            let summary_res = if file_labels.len() == 1 {
                crate::tools::UndoEditResult {
                    file_path: file_labels[0].clone(),
                    detail: last_detail,
                }
            } else {
                crate::tools::UndoEditResult {
                    file_path: file_labels.join("、"),
                    detail: format!("已原子撤销 {} 项文件变更", file_labels.len()),
                }
            };
            (summary_res, change_ids)
        } else {
            let res = self
                .tools
                .undo_file_edit_in(thread_ws_root.as_deref(), &token)?;
            (res, Vec::new())
        };
        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            if guard.running_turns.contains_key(&input.thread_id) {
                return Err("撤销期间对话已启动新轮次，状态已变化".into());
            }
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已撤销对 `{}` 的修改（{}）",
                    undo_res.file_path, undo_res.detail
                ),
                created_at: now_ms,
            };
            let action_ids = vec![input.item_id.clone()];
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &reverted_change_ids,
                &action_ids,
                &notice_item,
                now_ms,
            )?;

            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "撤销后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "撤销后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for updated_action in updated_actions {
            self.emit_event(
                &input.thread_id,
                RuntimeEventPayload::ItemUpserted {
                    item: updated_action,
                },
            );
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;
        Ok(snapshot)
    }

    pub fn revert_file_changes(&self, input: RevertFileInput) -> Result<RevertFileResult, String> {
        let target_file = input.file_path.trim();
        if target_file.is_empty() {
            return Err("待回退的文件路径不能为空".into());
        }
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再回退文件修改",
        )?;

        let (thread_ws_root, active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?
                .workspace_root
                .filter(|s| !s.trim().is_empty());
            let all_rows = guard.store.list_file_changes(&input.thread_id)?;
            let matching: Vec<FileChangeRow> = all_rows
                .into_iter()
                .filter(|r| !r.undone && r.file_path == target_file)
                .collect();
            (row_ws, matching)
        };

        let edit_rows: Vec<&FileChangeRow> = active_rows
            .iter()
            .filter(|r| r.source == FileChangeSource::FileEdit)
            .collect();
        if edit_rows.is_empty() {
            return Err(format!("文件 `{target_file}` 当前没有可回退的受管编辑记录"));
        }
        if active_rows
            .last()
            .is_some_and(|r| r.source == FileChangeSource::ShellDetected)
        {
            return Err(format!(
                "安全拒绝回退：文件 `{target_file}` 在编辑后又被命令行工具修改，请先人工核查当前内容"
            ));
        }

        let first = edit_rows[0];
        let last = *edit_rows.last().unwrap();
        let baseline_bytes = if first.existed_before {
            self.edit_blobs
                .get_bytes(&first.old_sha256)
                .ok_or_else(|| format!("缺少 `{target_file}` 的初始基线快照，无法自动回退"))?
        } else {
            Vec::new()
        };

        let undo_res = self.tools.restore_file_state_in(
            thread_ws_root.as_deref(),
            &first.file_path,
            last.existed_after,
            &last.new_sha256,
            first.existed_before,
            &baseline_bytes,
            &first.old_sha256,
        )?;
        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());

        let change_ids: Vec<String> = edit_rows.iter().map(|r| r.id.clone()).collect();
        let action_ids: Vec<String> = edit_rows.iter().map(|r| r.action_item_id.clone()).collect();
        let edit_count = edit_rows.len();

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: None,
                tone: NoticeTone::Info,
                text: format!(
                    "已将 `{}` 回退至对话初始基线（共合并回退 {edit_count} 次修改，{}）",
                    undo_res.file_path, undo_res.detail
                ),
                created_at: now_ms,
            };
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &change_ids,
                &action_ids,
                &notice_item,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "回退后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "回退后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for item in updated_actions {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(RevertFileResult {
            file_path: undo_res.file_path,
            detail: undo_res.detail,
            snapshot,
        })
    }

    pub fn undo_turn_edits(&self, input: UndoTurnInput) -> Result<UndoTurnResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再回退整轮修改",
        )?;

        let (thread_ws_root, all_active_rows) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row_ws = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?
                .workspace_root
                .filter(|s| !s.trim().is_empty());
            let all_rows = guard.store.list_file_changes(&input.thread_id)?;
            let active: Vec<FileChangeRow> = all_rows.into_iter().filter(|r| !r.undone).collect();
            (row_ws, active)
        };

        let mut file_order: Vec<String> = Vec::new();
        let mut turn_file_rows: HashMap<String, Vec<FileChangeRow>> = HashMap::new();
        for r in &all_active_rows {
            if r.turn_id == input.turn_id && r.source == FileChangeSource::FileEdit {
                if !turn_file_rows.contains_key(&r.file_path) {
                    file_order.push(r.file_path.clone());
                }
                turn_file_rows
                    .entry(r.file_path.clone())
                    .or_default()
                    .push(r.clone());
            }
        }
        if file_order.is_empty() {
            return Err("该轮次没有可回退的受管文件修改记录".into());
        }

        // Phase 1: Pre-flight conflict verification across ALL files in this turn BEFORE mutating disk!
        struct FileRestorePlan {
            file_path: String,
            existed_after: bool,
            expected_current_sha: String,
            existed_before: bool,
            target_bytes: Vec<u8>,
            target_sha: String,
            change_ids: Vec<String>,
            action_ids: Vec<String>,
        }
        let mut plans: Vec<FileRestorePlan> = Vec::with_capacity(file_order.len());
        for fp in &file_order {
            let turn_rows = turn_file_rows.get(fp).unwrap();
            let first = &turn_rows[0];
            let last = turn_rows.last().unwrap();

            // Ensure no later un-reverted change (from a subsequent turn or shell command) sits on top of `last`
            let global_last_for_file = all_active_rows
                .iter()
                .rev()
                .find(|r| &r.file_path == fp)
                .unwrap();
            if global_last_for_file.id != last.id {
                return Err(format!(
                    "安全拒绝整轮回退：文件 `{fp}` 在后续轮次或命令行中又有新改动，请先回退后续修改或按单文件回退"
                ));
            }

            let live_sha = self
                .tools
                .inspect_workspace_file_sha256(thread_ws_root.as_deref(), fp)?;
            if last.existed_after {
                if live_sha.as_deref() != Some(last.new_sha256.as_str()) {
                    return Err(format!(
                        "安全拒绝整轮回退：文件 `{fp}` 已在外部被修改或移除，已中止整轮回退以防产生部分写入状态"
                    ));
                }
            } else if live_sha.is_some() {
                return Err(format!(
                    "安全拒绝整轮回退：已删除路径 `{fp}` 下已被外部新建文件，已中止整轮回退以保护新内容"
                ));
            }
            let target_bytes = if first.existed_before {
                self.edit_blobs
                    .get_bytes(&first.old_sha256)
                    .ok_or_else(|| format!("缺少 `{fp}` 在该轮前的快照数据，已中止整轮回退"))?
            } else {
                Vec::new()
            };
            plans.push(FileRestorePlan {
                file_path: fp.clone(),
                existed_after: last.existed_after,
                expected_current_sha: last.new_sha256.clone(),
                existed_before: first.existed_before,
                target_bytes,
                target_sha: first.old_sha256.clone(),
                change_ids: turn_rows.iter().map(|r| r.id.clone()).collect(),
                action_ids: turn_rows.iter().map(|r| r.action_item_id.clone()).collect(),
            });
        }

        // Phase 2: Execute verified restores in reverse order
        let mut reverted_files = Vec::with_capacity(plans.len());
        let mut all_change_ids = Vec::new();
        let mut all_action_ids = Vec::new();
        for plan in plans.into_iter().rev() {
            let res = self.tools.restore_file_state_in(
                thread_ws_root.as_deref(),
                &plan.file_path,
                plan.existed_after,
                &plan.expected_current_sha,
                plan.existed_before,
                &plan.target_bytes,
                &plan.target_sha,
            )?;
            reverted_files.push(res.file_path);
            all_change_ids.extend(plan.change_ids);
            all_action_ids.extend(plan.action_ids);
        }
        reverted_files.reverse();

        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());
        let detail_msg = format!(
            "已原子回退该轮修改的 {} 个文件：{}",
            reverted_files.len(),
            reverted_files.join("、")
        );

        let (updated_actions, notice_item, summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let now_ms = now_millis();
            let notice_item = ConversationItem::SystemNotice {
                id: self.next_id("item"),
                turn_id: Some(input.turn_id.clone()),
                tone: NoticeTone::Info,
                text: detail_msg.clone(),
                created_at: now_ms,
            };
            let updated_actions = guard.store.mark_file_changes_undone(
                &input.thread_id,
                &all_change_ids,
                &all_action_ids,
                &notice_item,
                now_ms,
            )?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "整轮回退后读取会话摘要失败".to_string())?;
            let mut snapshot = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "整轮回退后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snapshot,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (updated_actions, notice_item, summary, snapshot)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        for item in updated_actions {
            self.emit_event(&input.thread_id, RuntimeEventPayload::ItemUpserted { item });
        }
        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: notice_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(UndoTurnResult {
            reverted_files,
            detail: detail_msg,
            snapshot,
        })
    }

    pub fn preview_workspace_file_apply(
        &self,
        input: PreviewFileApplyInput,
    ) -> Result<PreviewFileApplyResult, String> {
        let ws_override = match input
            .workspace_root
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => Some(explicit.to_string()),
            None => match input
                .thread_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(tid) => {
                    let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
                    guard
                        .store
                        .get_thread_row(tid)?
                        .and_then(|r| r.workspace_root)
                        .filter(|s| !s.trim().is_empty())
                }
                None => None,
            },
        };
        self.tools.preview_file_apply_in(
            ws_override.as_deref(),
            &input.file_path,
            &input.new_content,
        )
    }

    pub fn apply_workspace_file_content(
        &self,
        input: ApplyFileContentInput,
    ) -> Result<ApplyFileContentResult, String> {
        let _busy_guard = self.acquire_thread_busy_guard(
            &input.thread_id,
            "当前对话正在运行或等待审批，请先等待完成或停止后再受控应用代码块",
        )?;

        let (thread_ws_root, latest_turn_id) = {
            let guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            let row = guard
                .store
                .get_thread_row(&input.thread_id)?
                .ok_or_else(|| format!("未找到会话：{}", input.thread_id))?;
            let snap = guard.store.load_snapshot(&input.thread_id, 0)?;
            let last_tid = snap
                .and_then(|s| s.turns.last().map(|t| t.id.clone()))
                .unwrap_or_else(|| "manual-apply".to_string());
            (
                row.workspace_root.filter(|s| !s.trim().is_empty()),
                last_tid,
            )
        };

        let (rec, unified_diff, added_lines, removed_lines) = self.tools.apply_file_content_in(
            thread_ws_root.as_deref(),
            &input.file_path,
            &input.new_content,
            input.expected_base_sha256.as_deref(),
        )?;

        if rec.existed_before {
            let _ = self.edit_blobs.put_bytes(&rec.old_bytes);
        }
        if rec.existed_after {
            let _ = self.edit_blobs.put_bytes(&rec.new_bytes);
        }

        let sys_instructions = self.compose_system_instructions_for(thread_ws_root.as_deref());
        let now_ms = now_millis();
        let action_item_id = self.next_id("item");
        let detail = format!(
            "+{added_lines} / -{removed_lines} 行 · 已写入 `{}`（支持一键回退）",
            rec.file_path
        );
        let action_item = ConversationItem::Action {
            id: action_item_id.clone(),
            turn_id: latest_turn_id.clone(),
            assistant_item_id: None,
            tool_call_id: self.next_id("apply"),
            tool_name: Some("code_block_apply".into()),
            arguments_json: Some(
                serde_json::json!({ "path": rec.file_path }).to_string(),
            ),
            verb: if rec.existed_before {
                "应用代码块".into()
            } else {
                "应用新建文件".into()
            },
            target_label: rec.file_path.clone(),
            detail: Some(detail.clone()),
            output_text: Some(format!(
                "已受控写入工作区文件 `{}`（+{added_lines} / -{removed_lines} 行）",
                rec.file_path
            )),
            diff_preview: Some(unified_diff),
            exit_code: Some(0),
            state: ActionState::Succeeded,
            operation_id: None,
            artifact_ref: Some(rec.file_path.clone()),
            undo_token: Some(rec.undo_token.clone()),
            undone: false,
            created_at: now_ms,
        };

        let fchg = FileChangeRow {
            id: self.next_id("fchg"),
            thread_id: input.thread_id.clone(),
            turn_id: latest_turn_id,
            action_item_id: action_item_id.clone(),
            undo_token: Some(rec.undo_token),
            file_path: rec.file_path.clone(),
            existed_before: rec.existed_before,
            existed_after: rec.existed_after,
            old_sha256: rec.old_sha256,
            new_sha256: rec.new_sha256,
            source: FileChangeSource::FileEdit,
            undone: false,
            created_at: now_ms,
        };

        let (summary, mut snapshot) = {
            let mut guard = self.state.lock().map_err(|_| "运行态存储锁异常".to_string())?;
            guard.store.upsert_item(&input.thread_id, &action_item)?;
            guard.store.insert_file_change(&fchg)?;
            let summary = guard
                .store
                .get_thread_summary(&input.thread_id, None)?
                .ok_or_else(|| "应用代码块后读取会话摘要失败".to_string())?;
            let mut snap = guard
                .store
                .load_snapshot(&input.thread_id, self.current_seq())?
                .ok_or_else(|| "应用代码块后读取会话快照失败".to_string())?;
            guard.populate_snapshot_metadata(
                &mut snap,
                self.tools.as_ref(),
                self.secrets.as_ref(),
                sys_instructions.as_deref(),
            );
            (summary, snap)
        };
        drop(_busy_guard);
        hydrate_snapshot_attachments(&mut snapshot, self.attachments.as_ref());

        self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ItemUpserted { item: action_item },
        );
        let ev = self.emit_event(
            &input.thread_id,
            RuntimeEventPayload::ThreadSummaryUpdated { summary },
        );
        snapshot.latest_seq = ev.seq;

        Ok(ApplyFileContentResult {
            file_path: rec.file_path,
            added_lines,
            removed_lines,
            detail,
            snapshot,
        })
    }

    pub fn shutdown_background_processes(&self) {
        self.tools.shutdown_background_processes();
    }
}

fn simple_fallback_unified_diff(rel_path: &str, old_text: &str, new_text: &str) -> (String, u32, u32) {
    let old_norm = old_text.replace("\r\n", "\n");
    let new_norm = new_text.replace("\r\n", "\n");
    if old_norm == new_norm {
        return (
            format!("--- a/{rel_path}\n+++ b/{rel_path}\n@@ 无行内容变更 @@\n"),
            0,
            0,
        );
    }
    let old_lines: Vec<&str> = old_norm.lines().collect();
    let new_lines: Vec<&str> = new_norm.lines().collect();
    let mut out = format!(
        "--- a/{rel_path}\n+++ b/{rel_path}\n@@ -1,{} +1,{} @@\n",
        old_lines.len(),
        new_lines.len()
    );
    for l in &old_lines {
        out.push('-');
        out.push_str(l);
        out.push('\n');
    }
    for l in &new_lines {
        out.push('+');
        out.push_str(l);
        out.push('\n');
    }
    (out, new_lines.len() as u32, old_lines.len() as u32)
}

pub(crate) fn build_net_file_diffs(
    ledger_rows: &[FileChangeRow],
    workspace_root: Option<&str>,
    tools: &dyn ToolProvider,
    edit_blobs: &EditBlobStore,
) -> Vec<FileNetDiffEntry> {
    let mut order: Vec<String> = Vec::new();
    let mut grouped: HashMap<String, Vec<&FileChangeRow>> = HashMap::new();
    for r in ledger_rows {
        if r.undone {
            continue;
        }
        if !grouped.contains_key(&r.file_path) {
            order.push(r.file_path.clone());
        }
        grouped.entry(r.file_path.clone()).or_default().push(r);
    }

    let mut entries = Vec::with_capacity(order.len());
    for file_path in order {
        let Some(rows) = grouped.get(&file_path) else {
            continue;
        };
        let mut turn_ids: Vec<String> = Vec::new();
        for r in rows {
            if !turn_ids.contains(&r.turn_id) {
                turn_ids.push(r.turn_id.clone());
            }
        }
        let edit_rows: Vec<&&FileChangeRow> = rows
            .iter()
            .filter(|r| r.source == FileChangeSource::FileEdit)
            .collect();

        if edit_rows.is_empty() {
            entries.push(FileNetDiffEntry {
                file_path,
                source: FileChangeSource::ShellDetected,
                edit_count: rows.len() as u32,
                added_lines: 0,
                removed_lines: 0,
                unified_diff: None,
                can_revert_file: false,
                conflict_reason: Some(
                    "由命令行工具产生的变更，未托管编辑前基线快照，请人工核查工作区".into(),
                ),
                turn_ids,
            });
            continue;
        }

        let first = edit_rows[0];
        let last = *edit_rows.last().unwrap();
        let live_sha = tools
            .inspect_workspace_file_sha256(workspace_root, &file_path)
            .ok()
            .flatten();

        // If net edits returned file to exact baseline AND disk matches baseline, omit zero-net-change noise
        if first.existed_before
            && last.existed_after
            && first.old_sha256.eq_ignore_ascii_case(&last.new_sha256)
            && live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&first.old_sha256))
        {
            continue;
        }
        if !first.existed_before && live_sha.is_none() {
            continue;
        }
        // Also omit if user already manually reverted disk file back to exact baseline
        if first.existed_before
            && live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&first.old_sha256))
        {
            continue;
        }

        let has_baseline_blob = !first.existed_before || edit_blobs.has_blob(&first.old_sha256);
        let shell_after_last_edit = rows
            .last()
            .is_some_and(|r| r.source == FileChangeSource::ShellDetected);

        let (can_revert_file, conflict_reason) = if !has_baseline_blob {
            (false, Some("缺少初始基线快照，无法自动回退".into()))
        } else if shell_after_last_edit {
            (
                false,
                Some("该文件在编辑后又被命令行工具修改，回退已锁定以防覆盖".into()),
            )
        } else if last.existed_after {
            if live_sha
                .as_deref()
                .is_some_and(|s| s.eq_ignore_ascii_case(&last.new_sha256))
            {
                (true, None)
            } else if live_sha.is_none() {
                (false, Some("文件已在工作区外部被移除".into()))
            } else {
                (
                    false,
                    Some("文件已在外部被修改，回退已锁定以保护最新内容".into()),
                )
            }
        } else if live_sha.is_none() {
            (true, None)
        } else {
            (
                false,
                Some("已删除文件路径下已被外部新建文件，回退已锁定以保护新内容".into()),
            )
        };

        let old_bytes_opt = if first.existed_before {
            edit_blobs.get_bytes(&first.old_sha256)
        } else {
            Some(Vec::new())
        };
        let new_bytes_opt = if last.existed_after {
            edit_blobs.get_bytes(&last.new_sha256)
        } else {
            Some(Vec::new())
        };

        let (unified_diff, added_lines, removed_lines) = match (old_bytes_opt, new_bytes_opt) {
            (Some(ob), Some(nb)) => match (std::str::from_utf8(&ob), std::str::from_utf8(&nb)) {
                (Ok(os), Ok(ns)) => {
                    let oc = os.strip_prefix('\u{FEFF}').unwrap_or(os);
                    let nc = ns.strip_prefix('\u{FEFF}').unwrap_or(ns);
                    let (diff_str, add_n, rem_n) = tools
                        .compute_unified_diff(&file_path, oc, nc)
                        .unwrap_or_else(|| simple_fallback_unified_diff(&file_path, oc, nc));
                    (Some(diff_str), add_n, rem_n)
                }
                _ => (None, 0, 0),
            },
            _ => (None, 0, 0),
        };

        entries.push(FileNetDiffEntry {
            file_path,
            source: FileChangeSource::FileEdit,
            edit_count: edit_rows.len() as u32,
            added_lines,
            removed_lines,
            unified_diff,
            can_revert_file,
            conflict_reason,
            turn_ids,
        });
    }

    entries
}
