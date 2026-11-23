use crate::path_guard::{resolve_workspace_path, strip_verbatim_prefix, AccessMode};
use crate::process::run_managed_process;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::watch;

pub fn locate_sukit_skill(workspace_root: &Path) -> Option<PathBuf> {
    let direct = workspace_root.join("SuKit/skills/sukit-ui/SKILL.md");
    if direct.is_file() {
        return Some(direct);
    }
    let self_skill = workspace_root.join("skills/sukit-ui/SKILL.md");
    if self_skill.is_file() {
        return Some(self_skill);
    }
    // Fixed adjacent SuVenir sibling read-only lookup when workspace is bound to e.g. `SuTerm` or `SuDex`
    if let Some(parent) = workspace_root.parent() {
        let sibling = parent.join("SuKit/skills/sukit-ui/SKILL.md");
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    None
}

pub fn locate_sukit_checker(workspace_root: &Path) -> Option<PathBuf> {
    let direct = workspace_root.join("SuKit/scripts/check-ui.mjs");
    if direct.is_file() {
        return Some(direct);
    }
    let self_checker = workspace_root.join("scripts/check-ui.mjs");
    if self_checker.is_file() {
        return Some(self_checker);
    }
    if let Some(parent) = workspace_root.parent() {
        let sibling = parent.join("SuKit/scripts/check-ui.mjs");
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    None
}

fn find_consumer_project_dir(workspace_root: &Path, explicit_rel: Option<&str>) -> Result<PathBuf, String> {
    if let Some(rel) = explicit_rel.map(str::trim).filter(|s| !s.is_empty()) {
        let resolved = resolve_workspace_path(workspace_root, Some(rel), true, AccessMode::Read)?;
        if !resolved.full_path.is_dir() {
            return Err(format!("目标前端工程目录不存在：{}", resolved.rel_posix));
        }
        if !resolved.full_path.join("package.json").is_file() {
            return Err(format!(
                "目录 {} 下未找到 package.json，无法执行 SuKit 检查",
                resolved.rel_posix
            ));
        }
        return Ok(resolved.full_path);
    }

    if workspace_root.join("ui-system.json").is_file()
        || (workspace_root.join("package.json").is_file()
            && workspace_root.join("node_modules/@sukit/core/package.json").is_file())
    {
        return Ok(workspace_root.to_path_buf());
    }

    // Check 1-level child consumer project inside workspace (e.g. TempDir/SuTerm or SuVenir/SuTerm)
    if let Ok(entries) = std::fs::read_dir(workspace_root) {
        let mut candidates: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|ft| ft.is_dir() && !ft.is_symlink()).unwrap_or(false))
            .map(|e| e.path())
            .filter(|p| {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                name != "SuKit" && p.join("ui-system.json").is_file() && p.join("package.json").is_file()
            })
            .collect();
        candidates.sort();
        if let Some(first) = candidates.into_iter().next() {
            return Ok(first);
        }
    }

    if workspace_root.join("package.json").is_file() {
        return Ok(workspace_root.to_path_buf());
    }

    Err("在当前工作区内未找到包含 ui-system.json 或 package.json 的前端工程目录，可通过 project_path 指定子目录".into())
}

fn find_installed_sukit_core_dir(workspace_root: &Path) -> Option<(PathBuf, Option<PathBuf>)> {
    let direct_pkg = workspace_root.join("node_modules/@sukit/core");
    if direct_pkg.join("package.json").is_file() {
        let ui_sys = workspace_root.join("ui-system.json");
        return Some((direct_pkg, ui_sys.is_file().then_some(ui_sys)));
    }

    if let Ok(entries) = std::fs::read_dir(workspace_root) {
        let mut dirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|ft| ft.is_dir() && !ft.is_symlink()).unwrap_or(false))
            .map(|e| e.path())
            .collect();
        dirs.sort();
        for dir in dirs {
            let pkg = dir.join("node_modules/@sukit/core");
            if pkg.join("package.json").is_file() {
                let ui_sys = dir.join("ui-system.json");
                return Some((pkg, ui_sys.is_file().then_some(ui_sys)));
            }
        }
    }

    None
}

pub fn build_sukit_context_output(
    workspace_root: &Path,
    topic: Option<&str>,
    component_filter: Option<&str>,
) -> Result<String, String> {
    let chosen_topic = topic
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("overview");

    if !matches!(
        chosen_topic,
        "overview" | "ownership-rules" | "components" | "layout-sidebar"
    ) {
        return Err(format!(
            "不支持的 topic `{chosen_topic}`，可选值：overview | ownership-rules | components | layout-sidebar"
        ));
    }

    let skill_path = locate_sukit_skill(workspace_root);
    let installed_pkg = find_installed_sukit_core_dir(workspace_root);

    if skill_path.is_none() && installed_pkg.is_none() {
        return Err("当前工作区未检测到 SuKit Skill 或已安装的 @sukit/core 包合同".into());
    }

    let mut sections: Vec<String> = Vec::new();

    if let Some((ref pkg_dir, ref ui_sys_opt)) = installed_pkg {
        if let Ok(pkg_raw) = std::fs::read_to_string(pkg_dir.join("package.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&pkg_raw) {
                let name = v.get("name").and_then(Value::as_str).unwrap_or("@sukit/core");
                let ver = v.get("version").and_then(Value::as_str).unwrap_or("unknown");
                sections.push(format!(
                    "## 已安装 UI 组件库合同\n- 包身份：`{name}@{ver}`\n- 本地路径：`{}`",
                    strip_verbatim_prefix(pkg_dir)
                ));
            }
        }
        if let Some(ui_sys) = ui_sys_opt {
            if let Ok(sys_raw) = std::fs::read_to_string(ui_sys) {
                if let Ok(sv) = serde_json::from_str::<Value>(&sys_raw) {
                    let archive = sv.get("archive").and_then(Value::as_str).unwrap_or("");
                    let sha = sv.get("sha256").and_then(Value::as_str).unwrap_or("");
                    let sha_preview: String = sha.chars().take(16).collect();
                    sections.push(format!(
                        "- 固定归档：`{archive}` (sha256: `{sha_preview}`)"
                    ));
                }
            }
        }
    }

    sections.push(
        [
            "## SuKit 组件所有权硬性红线（零违规门禁）",
            "1. 严禁在 `.tsx` 中手写受管原生原语：`<button>`、`<input>`、`<textarea>`、`<select>`、`<dialog>`、`<details>`、`<summary>`，也严禁在非共享元素上使用 `role=\"button\"`。",
            "2. 严禁向 `@sukit/core` 导出的任何共享组件传递 `className` 或 `style` 覆盖外观；外围间距与自适应排布由应用自有容器类名承担。",
            "3. 严禁深层导入 `@sukit/core/src/*` 或 `@sukit/core/dist/*`，仅从 `'@sukit/core'` 顶层公开入口导入。",
            "4. 严禁在 `.css` 中编写匹配私有 `.ui-*` 的选择器，或通过 `querySelector('.ui-...')` 篡改私有 DOM / 强抢焦点。",
            "5. 任何在 `.css` 中声明了 `overflow: auto | scroll`（含 `overflow-x` / `overflow-y`）的简单类容器，JSX 必须同时挂载公开标记 `ui-scroll-area`（应用根部置于 `ThemeProvider` 下）。",
            "6. 修改代码后必须调用 `sukit_check` 工具执行 `check-ui.mjs --strict --format json` 验证 `activeFindingsCount === 0`。",
        ]
        .join("\n"),
    );

    if matches!(chosen_topic, "overview" | "ownership-rules") {
        if let Some(ref sp) = skill_path {
            if let Ok(skill_md) = std::fs::read_to_string(sp) {
                let clipped: String = skill_md.lines().take(90).collect::<Vec<_>>().join("\n");
                sections.push(format!("## sukit-ui 工作流摘录\n{clipped}"));
            }
        }
    }

    if matches!(chosen_topic, "overview" | "layout-sidebar") {
        sections.push(
            [
                "## 360px 窄侧栏与宽屏双形态布局规范",
                "- Flex/Grid 子项必须设置 `min-width: 0; max-width: 100%`，长路径与长文本设置 `overflow-wrap: anywhere` 或单行省略。",
                "- 代码块与 Unified Diff 容器使用横向可滚动容器（如 `overflow-x: auto` + `ui-scroll-area`），确保外层面板 `scrollWidth <= clientWidth` 零横向溢出。",
                "- 窄栏高频交互（搜索、审批确认、工作区绑定）优先采用内联卡片、`Collapsible` 或 `Popover`，避免模态弹窗遮挡或抢夺焦点。",
            ]
            .join("\n"),
        );
    }

    if let Some((ref pkg_dir, _)) = installed_pkg {
        if matches!(chosen_topic, "overview" | "components") || component_filter.is_some() {
            let filter_tokens: Vec<String> = component_filter
                .unwrap_or("")
                .split([',', ' ', '|'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase())
                .collect();

            let mut type_files = vec![
                pkg_dir.join("dist/index.d.ts"),
                pkg_dir.join("dist/components.d.ts"),
            ];
            if let Ok(ext_entries) = std::fs::read_dir(pkg_dir.join("dist/extensions")) {
                let mut ext_paths: Vec<PathBuf> = ext_entries
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| {
                        p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.ends_with(".d.ts"))
                    })
                    .collect();
                ext_paths.sort();
                type_files.extend(ext_paths);
            }

            let mut matched_lines = Vec::new();
            for tf in type_files {
                let Ok(content) = std::fs::read_to_string(&tf) else {
                    continue;
                };
                let fname = tf
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("types.d.ts");

                if filter_tokens.is_empty() {
                    for line in content.lines() {
                        let trimmed = line.trim();
                        if trimmed.starts_with("export ") {
                            matched_lines.push(trimmed.to_string());
                        }
                    }
                } else {
                    let fname_lower = fname.to_ascii_lowercase();
                    let file_matches = filter_tokens.iter().any(|tok| fname_lower.contains(tok));
                    if file_matches && fname != "components.d.ts" && fname != "index.d.ts" {
                        matched_lines.push(format!("// {fname}\n{}", content.trim()));
                    } else {
                        let lines: Vec<&str> = content.lines().collect();
                        let mut idx = 0;
                        while idx < lines.len() {
                            let line_lower = lines[idx].to_ascii_lowercase();
                            if filter_tokens.iter().any(|tok| line_lower.contains(tok)) {
                                let end = (idx + 12).min(lines.len());
                                matched_lines.push(lines[idx..end].join("\n"));
                                idx = end;
                            } else {
                                idx += 1;
                            }
                        }
                    }
                }
            }

            if !matched_lines.is_empty() {
                let joined = matched_lines.join("\n");
                let bounded: String = joined.chars().take(12_000).collect();
                sections.push(format!(
                    "## @sukit/core 公开导出与精确 Props 签名\n```ts\n{bounded}\n```"
                ));
            }
        }
    }

    Ok(sections.join("\n\n"))
}

fn classify_sukit_violation(message: &str) -> (&'static str, &'static str) {
    if message.starts_with("Raw <button>") {
        (
            "raw-button",
            "请移除原生 <button>，改用 @sukit/core 导出的 Button / IconButton / ActionButton（且不要传 className 或 style）。",
        )
    } else if message.starts_with("Raw <input>") {
        (
            "raw-input",
            "请移除原生 <input>，改用 @sukit/core 的 TextField / SearchField / Checkbox / Toggle。",
        )
    } else if message.starts_with("Raw <textarea>") {
        (
            "raw-textarea",
            "请移除原生 <textarea>，改用 @sukit/core 的 TextArea。",
        )
    } else if message.starts_with("Raw <select>") {
        (
            "raw-select",
            "请移除原生 <select>，改用 @sukit/core 的 SelectField。",
        )
    } else if message.starts_with("Raw <dialog>") {
        (
            "raw-dialog",
            "请移除原生 <dialog>，改用 @sukit/core 的 Dialog 或 ConfirmDialog。",
        )
    } else if message.starts_with("Raw <details>") || message.starts_with("Raw <summary>") {
        (
            "raw-disclosure",
            "请移除原生 <details>/<summary>，改用 @sukit/core 的 Collapsible 或 Accordion。",
        )
    } else if message.contains("visually overridden") {
        (
            "shared-component-override",
            "严禁向 @sukit/core 共享组件传递 className 或 style；请使用语义属性（variant/size/tone）或在外层自有 div 容器控制布局。",
        )
    } else if message.contains("custom button role") {
        (
            "custom-button-role",
            "严禁在非共享元素上设置 role=\"button\"；请改用 @sukit/core 的 Button 或 IconButton。",
        )
    } else if message.contains("missing the public ui-scroll-area marker") {
        (
            "missing-scroll-area",
            "CSS 声明了 overflow: auto/scroll 的容器类，在 JSX 中必须同时添加 ui-scroll-area 类名。",
        )
    } else if message.contains("private core structure") {
        (
            "private-css-selector",
            "严禁在页面 CSS 中编写针对私有 .ui-* 类的样式选择器。",
        )
    } else if message.contains("private core DOM") {
        (
            "private-dom-mutation",
            "严禁查询或修改组件私有 .ui-* DOM 节点或强抢内部焦点。",
        )
    } else if message.contains("not component source internals") {
        (
            "internal-import",
            "请仅从 '@sukit/core' 顶层包名导入公开组件与类型。",
        )
    } else {
        (
            "ownership-violation",
            "请对照 sukit_context 所有权规范改用 @sukit/core 公开组件与属性。",
        )
    }
}

pub struct SukitCheckRun {
    pub target_label: String,
    pub detail: String,
    pub output_json: String,
    pub exit_code: i32,
}

pub async fn execute_sukit_check(
    workspace_root: &Path,
    project_path: Option<&str>,
    scoped_files: &[String],
    cancel_rx: &mut watch::Receiver<bool>,
) -> Result<SukitCheckRun, String> {
    let checker_script = locate_sukit_checker(workspace_root)
        .ok_or_else(|| "未找到 SuKit/scripts/check-ui.mjs 检查脚本，无法运行 UI 所有权门禁".to_string())?;
    let target_project = find_consumer_project_dir(workspace_root, project_path)?;
    let target_canonical = std::fs::canonicalize(&target_project)
        .map_err(|e| format!("无法规范化目标工程目录：{e}"))?;

    let mut validated_rel_files = Vec::new();
    for raw_file in scoped_files {
        let trimmed = raw_file.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.starts_with('-') {
            return Err(format!("非法文件路径参数：{trimmed}"));
        }
        let resolved = resolve_workspace_path(&target_canonical, Some(trimmed), false, AccessMode::Read)?;
        validated_rel_files.push(resolved.rel_posix);
    }

    let mut args = vec![
        strip_verbatim_prefix(&checker_script),
        "--project".to_string(),
        strip_verbatim_prefix(&target_canonical),
    ];

    if target_canonical.join("ui-ownership-baseline.json").is_file() {
        args.push("--baseline".to_string());
        args.push("ui-ownership-baseline.json".to_string());
    }

    if !validated_rel_files.is_empty() {
        args.push("--files".to_string());
        for rf in &validated_rel_files {
            args.push(rf.clone());
        }
    }

    args.push("--strict".to_string());
    args.push("--format".to_string());
    args.push("json".to_string());

    let proc_res = run_managed_process(
        "node",
        &args,
        &target_canonical,
        Duration::from_secs(45),
        cancel_rx,
    )
    .await?;

    if proc_res.cancelled {
        return Err("检查已取消".into());
    }
    if proc_res.timed_out {
        return Err("SuKit 门禁检查执行超时（> 45s）".into());
    }

    let exit_code = proc_res.exit_code.unwrap_or(1);
    let parsed_raw: Value = serde_json::from_str(proc_res.stdout.trim()).map_err(|e| {
        format!(
            "解析 check-ui.mjs JSON 输出失败：{e} (stderr: {})",
            proc_res.stderr.trim()
        )
    })?;

    let status = parsed_raw
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("failed");
    let first_target = parsed_raw
        .get("targets")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());

    let installed_verified = first_target
        .and_then(|t| t.pointer("/dependency/installedVerified"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let installed_version = first_target
        .and_then(|t| t.pointer("/dependency/installedVersion"))
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let identity_error = first_target
        .and_then(|t| t.get("identityError"))
        .and_then(Value::as_str);
    let active_findings_count = first_target
        .and_then(|t| t.get("activeFindingsCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0) as usize;

    let mut structured_findings = Vec::new();
    let mut rule_ids = Vec::new();
    if let Some(findings_arr) = first_target
        .and_then(|t| t.get("findings"))
        .and_then(Value::as_array)
    {
        for f in findings_arr {
            let file = f.get("file").and_then(Value::as_str).unwrap_or("");
            let line = f.get("line").and_then(Value::as_u64).unwrap_or(1);
            let msg = f.get("message").and_then(Value::as_str).unwrap_or("");
            let (rule_id, suggestion) = classify_sukit_violation(msg);
            if !rule_ids.contains(&rule_id) {
                rule_ids.push(rule_id);
            }
            structured_findings.push(json!({
                "ruleId": rule_id,
                "file": file,
                "line": line,
                "message": msg,
                "suggestion": suggestion,
            }));
        }
    }

    let proj_name = target_canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("project");

    let (target_label, detail) = if exit_code == 0 && active_findings_count == 0 && installed_verified {
        (
            format!("{proj_name} (0 违例)"),
            format!(
                "通过 · @sukit/core@{installed_version} 已校验 · activeFindingsCount = 0"
            ),
        )
    } else if let Some(id_err) = identity_error {
        (
            format!("{proj_name} (依赖校验未通过)"),
            format!("依赖身份门禁失败：{id_err}"),
        )
    } else {
        (
            format!("{proj_name} ({active_findings_count} 项违例)"),
            format!(
                "检出 {active_findings_count} 项违例 [{}] · 请修复后重新检查",
                rule_ids.join(", ")
            ),
        )
    };

    let summary_json = serde_json::to_string_pretty(&json!({
        "ok": exit_code == 0 && active_findings_count == 0 && installed_verified,
        "status": status,
        "exitCode": exit_code,
        "project": proj_name,
        "installedVersion": installed_version,
        "installedVerified": installed_verified,
        "identityError": identity_error,
        "activeFindingsCount": active_findings_count,
        "findings": structured_findings,
    }))
    .unwrap_or_else(|_| proc_res.stdout);

    Ok(SukitCheckRun {
        target_label,
        detail,
        output_json: summary_json,
        exit_code,
    })
}
