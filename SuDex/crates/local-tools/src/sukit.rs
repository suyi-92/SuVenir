use crate::path_guard::{resolve_workspace_path, strip_verbatim_prefix, AccessMode};
use crate::process::run_managed_process;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::sync::watch;

pub fn locate_sukit_skill(workspace_root: &Path) -> Option<PathBuf> {
    let candidates = [
        Some(workspace_root.join("SuKit/DESIGN.md")),
        (workspace_root
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("SuKit")))
        .then(|| workspace_root.join("DESIGN.md")),
        workspace_root.parent().map(|p| p.join("SuKit/DESIGN.md")),
        Some(workspace_root.join("SuKit/skills/sukit-ui/SKILL.md")),
        Some(workspace_root.join("skills/sukit-ui/SKILL.md")),
        workspace_root
            .parent()
            .map(|p| p.join("SuKit/skills/sukit-ui/SKILL.md")),
    ];
    candidates.into_iter().flatten().find(|p| p.is_file())
}

pub fn locate_sukit_checker(workspace_root: &Path) -> Option<PathBuf> {
    let candidates = [
        Some(workspace_root.join("SuKit/scripts/check-ui-boundaries.mjs")),
        Some(workspace_root.join("scripts/check-ui-boundaries.mjs")),
        workspace_root
            .parent()
            .map(|p| p.join("SuKit/scripts/check-ui-boundaries.mjs")),
        Some(workspace_root.join("SuKit/scripts/check-ui.mjs")),
        Some(workspace_root.join("scripts/check-ui.mjs")),
        workspace_root
            .parent()
            .map(|p| p.join("SuKit/scripts/check-ui.mjs")),
    ];
    candidates.into_iter().flatten().find(|p| p.is_file())
}

fn package_json_uses_sukit(pkg_json_path: &Path) -> Option<String> {
    let raw = std::fs::read_to_string(pkg_json_path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    for section in ["dependencies", "devDependencies", "peerDependencies"] {
        if let Some(obj) = parsed.get(section).and_then(Value::as_object) {
            for (k, v) in obj {
                if k.starts_with("@sukit/") {
                    return Some(v.as_str().unwrap_or("workspace").to_string());
                }
            }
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
        || package_json_uses_sukit(&workspace_root.join("package.json")).is_some()
    {
        return Ok(workspace_root.to_path_buf());
    }

    if let Ok(entries) = std::fs::read_dir(workspace_root) {
        let mut candidates: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .filter(|e| e.file_type().map(|ft| ft.is_dir() && !ft.is_symlink()).unwrap_or(false))
            .map(|e| e.path())
            .filter(|p| {
                let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                name != "SuKit"
                    && p.join("package.json").is_file()
                    && (p.join("ui-system.json").is_file()
                        || package_json_uses_sukit(&p.join("package.json")).is_some())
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

    Err("在当前工作区内未找到包含 @sukit/* 依赖或 package.json 的前端工程目录，可通过 project_path 指定子目录".into())
}

struct SukitContractInfo {
    summary_lines: Vec<String>,
    version: String,
    source_files: Vec<PathBuf>,
}

fn collect_sukit_contract_info(workspace_root: &Path) -> Option<SukitContractInfo> {
    let sukit_roots: Vec<PathBuf> = [
        Some(workspace_root.join("SuKit")),
        (workspace_root
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("SuKit")))
        .then(|| workspace_root.to_path_buf()),
        workspace_root.parent().map(|p| p.join("SuKit")),
    ]
    .into_iter()
    .flatten()
    .filter(|p| p.join("packages").is_dir())
    .collect();

    if let Some(sukit_root) = sukit_roots.first() {
        let mut summary_lines = Vec::new();
        let mut detected_version = "2.0.0".to_string();
        let mut source_files = Vec::new();

        for pkg_short in ["tokens", "primitives", "workbench"] {
            let pkg_dir = sukit_root.join("packages").join(pkg_short);
            let pkg_json = pkg_dir.join("package.json");
            if let Ok(raw) = std::fs::read_to_string(&pkg_json) {
                if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                    let name = v.get("name").and_then(Value::as_str).unwrap_or(pkg_short);
                    let ver = v.get("version").and_then(Value::as_str).unwrap_or("2.0.0");
                    detected_version = ver.to_string();
                    summary_lines.push(format!(
                        "- 包身份：`{name}@{ver}` (`{}`)",
                        strip_verbatim_prefix(&pkg_dir)
                    ));
                }
            }
            for rel in ["dist/index.d.ts", "src/index.ts"] {
                let f = pkg_dir.join(rel);
                if f.is_file() {
                    source_files.push(f);
                    break;
                }
            }
            let comp_dir = pkg_dir.join("src/components");
            if let Ok(entries) = std::fs::read_dir(comp_dir) {
                let mut paths: Vec<PathBuf> = entries
                    .filter_map(|e| e.ok().map(|x| x.path()))
                    .filter(|p| {
                        p.extension()
                            .and_then(|ext| ext.to_str())
                            .is_some_and(|ext| ext == "ts" || ext == "tsx")
                    })
                    .collect();
                paths.sort();
                source_files.extend(paths);
            }
        }

        if !summary_lines.is_empty() {
            return Some(SukitContractInfo {
                summary_lines,
                version: detected_version,
                source_files,
            });
        }
    }

    // Fallback to node_modules/@sukit/primitives or @sukit/core
    for pkg_rel in ["node_modules/@sukit/primitives", "node_modules/@sukit/core"] {
        let pkg_dir = workspace_root.join(pkg_rel);
        if let Ok(raw) = std::fs::read_to_string(pkg_dir.join("package.json")) {
            if let Ok(v) = serde_json::from_str::<Value>(&raw) {
                let name = v
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("@sukit/primitives");
                let ver = v.get("version").and_then(Value::as_str).unwrap_or("2.0.0");
                let mut source_files = Vec::new();
                for rel in ["dist/index.d.ts", "src/index.ts"] {
                    let f = pkg_dir.join(rel);
                    if f.is_file() {
                        source_files.push(f);
                    }
                }
                return Some(SukitContractInfo {
                    summary_lines: vec![format!(
                        "- 包身份：`{name}@{ver}` (`{}`)",
                        strip_verbatim_prefix(&pkg_dir)
                    )],
                    version: ver.to_string(),
                    source_files,
                });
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
    let contract_info = collect_sukit_contract_info(workspace_root);

    if skill_path.is_none() && contract_info.is_none() {
        return Err("当前工作区未检测到 SuKit DESIGN.md 或 @sukit/* 包合同".into());
    }

    let mut sections: Vec<String> = Vec::new();

    if let Some(ref info) = contract_info {
        sections.push(format!(
            "## 已安装 SuKit v2 组件库合同\n{}",
            info.summary_lines.join("\n")
        ));
    }

    sections.push(
        [
            "## SuKit v2 架构边界与视觉规范（零违规门禁）",
            "1. 统一从 `@sukit/tokens`、`@sukit/primitives`、`@sukit/workbench` 顶层公开入口导入组件与令牌，严禁深层导入 `@sukit/*/src/...`。",
            "2. 严禁在消费端引入第二套完整 UI 组件库（如 `antd`、`@mui/material`、`@chakra-ui/react`、`element-plus`）。",
            "3. 严禁在业务 `.css` 中直接覆写 `.sk-*` 私有类选择器，全链路零 `!important`；通过语义 `--sk-*` CSS 变量、组件 `className` 或 `variant` / `size` / `tone` 属性扩展。",
            "4. 图标统一使用 `lucide-react`（默认 `strokeWidth={1.65}`），控件遵循微方圆角与固定高度阶梯（`xs: 24px`、`sm: 28px`、`md: 34px`、`lg: 40px`）。",
            "5. 修改前端代码后必须调用 `sukit_check` 工具执行 `check-ui-boundaries.mjs` 验证 `activeFindingsCount === 0`。",
        ]
        .join("\n"),
    );

    if matches!(chosen_topic, "overview" | "ownership-rules") {
        if let Some(ref sp) = skill_path {
            if let Ok(skill_md) = std::fs::read_to_string(sp) {
                let clipped: String = skill_md.lines().take(90).collect::<Vec<_>>().join("\n");
                sections.push(format!("## SuKit 设计系统规范摘录\n{clipped}"));
            }
        }
    }

    if matches!(chosen_topic, "overview" | "layout-sidebar") {
        sections.push(
            [
                "## 360px 窄侧栏与宽屏双形态布局规范",
                "- Flex/Grid 子项必须设置 `min-width: 0; max-width: 100%`，长路径与长文本设置 `overflow-wrap: anywhere` 或单行省略。",
                "- 代码块与 Diff 容器使用 `ScrollArea` 或独立横向滚动容器，确保外层面板 `scrollWidth <= clientWidth` 零横向溢出。",
                "- 窄栏高频交互优先采用内联卡片、`Collapsible`、`DropdownMenu` 或 `Popover`，避免多余模态遮挡。",
            ]
            .join("\n"),
        );
    }

    if let Some(ref info) = contract_info {
        if matches!(chosen_topic, "overview" | "components") || component_filter.is_some() {
            let filter_tokens: Vec<String> = component_filter
                .unwrap_or("")
                .split([',', ' ', '|'])
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.to_ascii_lowercase())
                .collect();

            let mut matched_lines = Vec::new();
            for tf in &info.source_files {
                let Ok(content) = std::fs::read_to_string(tf) else {
                    continue;
                };
                let fname = tf
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("index.ts");

                if filter_tokens.is_empty() {
                    if fname == "index.ts" || fname == "index.d.ts" {
                        for line in content.lines() {
                            let trimmed = line.trim();
                            if trimmed.starts_with("export ") || trimmed.starts_with("  ") {
                                matched_lines.push(line.to_string());
                            }
                        }
                    }
                } else {
                    let lines: Vec<&str> = content.lines().collect();
                    let mut idx = 0;
                    while idx < lines.len() {
                        let line_lower = lines[idx].to_ascii_lowercase();
                        if filter_tokens.iter().any(|tok| line_lower.contains(tok)) {
                            let end = (idx + 14).min(lines.len());
                            matched_lines.push(format!("// {fname}\n{}", lines[idx..end].join("\n")));
                            idx = end;
                        } else {
                            idx += 1;
                        }
                    }
                }
            }

            if !matched_lines.is_empty() {
                let joined = matched_lines.join("\n");
                let bounded: String = joined.chars().take(12_000).collect();
                sections.push(format!(
                    "## @sukit/* 公开导出与精确 Props 签名\n```ts\n{bounded}\n```"
                ));
            }
        }
    }

    Ok(sections.join("\n\n"))
}

fn classify_sukit_violation(message: &str) -> (&'static str, &'static str) {
    if message.contains("forbidden second UI kit") {
        (
            "forbidden-ui-kit",
            "请从 package.json 移除第三方完整 UI 组件库依赖，统一使用 @sukit/primitives 与 @sukit/workbench。",
        )
    } else if message.contains("deep @sukit/") || message.contains("not component source internals") {
        (
            "deep-sukit-import",
            "严禁深层导入 @sukit/*/src/... 内部路径；请仅从 '@sukit/tokens'、'@sukit/primitives' 或 '@sukit/workbench' 顶层包名导入。",
        )
    } else if message.contains("direct private class override") || message.contains("private core structure") {
        (
            "private-sk-css-override",
            "严禁在消费端 .css 中编写 .sk-* 私有选择器；请改用业务自有类名、语义 --sk-* 变量或组件 props。",
        )
    } else if message.starts_with("Raw <button>") {
        (
            "raw-button",
            "请改用 @sukit/primitives 导出的 Button / IconButton / ActionButton。",
        )
    } else {
        (
            "boundary-violation",
            "请对照 sukit_context 边界规范修复 @sukit/* 导入、依赖或样式边界违例。",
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
    let checker_script = locate_sukit_checker(workspace_root).ok_or_else(|| {
        "未找到 SuKit/scripts/check-ui-boundaries.mjs 检查脚本，无法运行 UI 边界门禁".to_string()
    })?;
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

    let is_v2_boundaries = checker_script
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n == "check-ui-boundaries.mjs");

    if is_v2_boundaries {
        let args = vec![
            strip_verbatim_prefix(&checker_script),
            "--project".to_string(),
            strip_verbatim_prefix(&target_canonical),
        ];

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
            return Err("SuKit 边界门禁检查执行超时（> 45s）".into());
        }

        let exit_code = proc_res.exit_code.unwrap_or(1);
        let contract_info = collect_sukit_contract_info(workspace_root);
        let consumer_dep_spec = package_json_uses_sukit(&target_canonical.join("package.json"));
        let installed_verified = consumer_dep_spec.is_some() || contract_info.is_some();
        let installed_version = contract_info
            .as_ref()
            .map(|c| c.version.clone())
            .or(consumer_dep_spec)
            .unwrap_or_else(|| "2.0.0".to_string());

        let mut structured_findings = Vec::new();
        let mut rule_ids = Vec::new();
        let combined_output = format!("{}\n{}", proc_res.stdout, proc_res.stderr);
        for line in combined_output.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("- ") {
                let (file, msg) = match rest.split_once(": ") {
                    Some((f, m)) => (f.trim().replace('\\', "/"), m.trim()),
                    None => (String::new(), rest),
                };
                if !validated_rel_files.is_empty()
                    && !file.is_empty()
                    && !validated_rel_files.iter().any(|rf| file.ends_with(rf))
                {
                    continue;
                }
                let (rule_id, suggestion) = classify_sukit_violation(msg);
                if !rule_ids.contains(&rule_id) {
                    rule_ids.push(rule_id);
                }
                structured_findings.push(json!({
                    "ruleId": rule_id,
                    "file": file,
                    "line": 1,
                    "message": msg,
                    "suggestion": suggestion,
                }));
            }
        }

        let active_findings_count = structured_findings.len();
        let effective_exit = if !validated_rel_files.is_empty() && active_findings_count == 0 {
            0
        } else {
            exit_code
        };
        let ok = effective_exit == 0 && active_findings_count == 0 && installed_verified;
        let status = if ok { "passed" } else { "failed" };
        let proj_name = target_canonical
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("project");

        let (target_label, detail) = if ok {
            (
                format!("{proj_name} (0 违例)"),
                format!(
                    "通过 · @sukit/primitives@{installed_version} 边界已校验 · activeFindingsCount = 0"
                ),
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
            "ok": ok,
            "status": status,
            "exitCode": effective_exit,
            "project": proj_name,
            "installedVersion": installed_version,
            "installedVerified": installed_verified,
            "identityError": Value::Null,
            "activeFindingsCount": active_findings_count,
            "findings": structured_findings,
        }))
        .unwrap_or_else(|_| combined_output);

        return Ok(SukitCheckRun {
            target_label,
            detail,
            output_json: summary_json,
            exit_code: effective_exit,
        });
    }

    // Legacy check-ui.mjs fallback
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
