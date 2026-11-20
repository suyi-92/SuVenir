//! Explicit, immutable SFTP maintenance plans on the existing connection actor.
//! No saved path grants local filesystem authority. Recovery reopens the picker.
#[cfg(test)]
#[path = "sftp_maintenance_native.rs"]
mod native;
use super::*;
use crate::sftp_journal::{Context, Store, Target, Ticket};
use crate::sftp_local::{self as local, Grant, Stamp};
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, io, path::Path};

const TEXT_LIMIT: usize = 2 * 1024 * 1024;
const ITEM_LIMIT: usize = 20_000;
const METADATA_LIMIT: usize = 32 * 1024 * 1024;
const PAGE_SIZE: usize = 128;

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    Open {
        path: String,
    },
    Save {
        path: String,
        #[serde(rename = "baselineSha")]
        baseline_sha: String,
        text: String,
        encoding: String,
        bom: bool,
    },
    Chmod {
        entries: Vec<Selection>,
        mode: u32,
    },
    PlanDelete {
        paths: Vec<String>,
    },
    PlanMirror {
        direction: String,
        remote: String,
    },
    Page {
        #[serde(rename = "planId")]
        plan_id: String,
        cursor: usize,
    },
    Execute {
        #[serde(rename = "planId")]
        plan_id: String,
        #[serde(rename = "acceptCleanup")]
        accept_cleanup: bool,
    },
    Plans,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Selection {
    pub path: String,
    pub kind: String,
}
pub(super) struct Envelope {
    request: Request,
    grant: Option<Grant>,
    reply: SyncSender<Result<Value, String>>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Node {
    kind: String,
    size: Option<u64>,
    modified: Option<u32>,
    permissions: Option<u32>,
    sha: Option<String>,
    local: Option<Stamp>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Item {
    path: String,
    action: String,
    source: Option<Node>,
    destination: Option<Node>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Plan {
    version: u32,
    id: String,
    kind: String,
    target: Target,
    remote: String,
    roots: Vec<String>,
    local_label: Option<String>,
    local_identity: Option<(u64, u64)>,
    items: Vec<Item>,
    issues: Vec<String>,
}
#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ItemResult {
    state: String,
    message: String,
    temporary: Option<String>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Residual {
    index: usize,
    path: String,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Results {
    version: u32,
    plan_id: String,
    state: String,
    items: Vec<ItemResult>,
    log_limit: u64,
    #[serde(default)]
    residuals: Vec<Residual>,
    #[serde(skip)]
    log_sequence: usize,
    #[serde(skip)]
    pending_residual: Option<Residual>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ResultEvent {
    version: u32,
    plan_id: String,
    sequence: usize,
    state: String,
    index: Option<usize>,
    item: Option<ItemResult>,
    retained: Option<Residual>,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Capacity {
    version: u32,
    entries: Vec<Allocation>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Allocation {
    id: String,
    reserved: u64,
    log_limit: u64,
    #[serde(default)]
    cleanup: Option<CleanupIntent>,
    #[serde(default)]
    creation: Option<CleanupIntent>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct CleanupIntent {
    version: u32,
    target: Target,
    kind: String,
    remote: String,
    roots: Vec<String>,
    root_count: usize,
    local_label: Option<String>,
    total: usize,
    counts: BTreeMap<String, usize>,
    prior_state: String,
    completed: usize,
}
fn capacity(context: &Context) -> Result<Capacity, String> {
    capacity_store(&context.store)
}
fn capacity_store(store: &Store) -> Result<Capacity, String> {
    let path = store.maintenance_directory()?.join(".capacity.json");
    if !path.try_exists().map_err(fail)? {
        return Ok(Capacity {
            version: 1,
            entries: Vec::new(),
        });
    }
    let capacity: Capacity = serde_json::from_slice(&read_record(&path)?).map_err(fail)?;
    if capacity.version != 1
        || capacity.entries.len() > 128
        || capacity
            .entries
            .iter()
            .any(|entry| entry.log_limit > entry.reserved)
        || capacity
            .entries
            .iter()
            .try_fold(0u64, |total, entry| total.checked_add(entry.reserved))
            .is_none_or(|total| total > 64 * 1024 * 1024)
    {
        return Err(fail("维护容量记录无效，原文已保留"));
    }
    let mut ids = HashSet::new();
    for allocation in &capacity.entries {
        store_path(store, &allocation.id, "plan.json")?;
        if !ids.insert(&allocation.id) {
            return Err(fail("维护容量记录含重复标识，原文已保留"));
        }
        if allocation.cleanup.is_some() && allocation.creation.is_some() {
            return Err(fail("维护计划同时含创建与清理意图，原文已保留"));
        }
        for intent in allocation.cleanup.iter().chain(allocation.creation.iter()) {
            if intent.version != 1
                || !["delete", "mirrorupload", "mirrordownload"].contains(&intent.kind.as_str())
                || !["preview", "completed"].contains(&intent.prior_state.as_str())
                || intent.total > ITEM_LIMIT
                || intent.completed > intent.total
                || intent.prior_state == "preview" && intent.completed != 0
                || intent.prior_state == "completed" && intent.completed != intent.total
                || intent.roots.len() > 16
                || intent.root_count < intent.roots.len()
                || intent
                    .counts
                    .values()
                    .try_fold(0usize, |sum, value| sum.checked_add(*value))
                    != Some(intent.total)
                || intent.counts.keys().any(|key| {
                    ![
                        "new", "update", "same", "conflict", "extra", "unknown", "delete",
                    ]
                    .contains(&key.as_str())
                })
            {
                return Err(fail("计划清理意图无效，原文已保留"));
            }
        }
    }
    Ok(capacity)
}
fn reserve_plan(
    context: &Context,
    plan: &Plan,
    base_bytes: u64,
    log_limit: u64,
) -> Result<(), String> {
    let directory = context.store.maintenance_directory()?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join(".capacity.lock"))
        .map_err(fail)?;
    lock.try_lock()
        .map_err(|_| fail("维护容量记录正在使用，请稍后重试"))?;
    let mut capacity = capacity(context)?;
    let total: u64 = capacity.entries.iter().map(|entry| entry.reserved).sum();
    let reserved = base_bytes
        .checked_add(log_limit)
        .ok_or("维护容量计算溢出")?;
    if capacity.entries.len() >= 128 || total + reserved > 64 * 1024 * 1024 {
        return Err(fail(
            "维护记录达到128个计划或64MiB容量预算，已拒绝新计划，既有原文和恢复材料保留",
        ));
    }
    capacity.entries.push(Allocation {
        id: plan.id.clone(),
        reserved,
        log_limit,
        cleanup: None,
        creation: Some(intent(plan, "preview", 0)),
    });
    durable(&directory.join(".capacity.json"), &capacity, false)
}
fn intent(plan: &Plan, state: &str, completed: usize) -> CleanupIntent {
    let mut counts = BTreeMap::new();
    for item in &plan.items {
        *counts.entry(item.action.clone()).or_insert(0) += 1;
    }
    CleanupIntent {
        version: 1,
        target: plan.target.clone(),
        kind: plan.kind.clone(),
        remote: plan.remote.clone(),
        roots: plan.roots.iter().take(4).cloned().collect(),
        root_count: plan.roots.len(),
        local_label: plan.local_label.clone(),
        total: plan.items.len(),
        counts,
        prior_state: state.into(),
        completed,
    }
}
fn persist_plan(context: &Context, plan: &Plan) -> Result<Results, String> {
    validate_plan(plan, &plan.id, &context.target)?;
    let claim = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(plan_path(context, &plan.id, "claim")?)
        .map_err(fail)?;
    claim
        .try_lock()
        .map_err(|_| fail("计划正在封存或清理，请稍后重试"))?;
    for suffix in ["plan.json", "results.json", "results.jsonl"] {
        if plan_path(context, &plan.id, suffix)?
            .try_exists()
            .map_err(fail)?
        {
            return Err("计划标识已有本地材料，原文已保留".into());
        }
    }
    let log_limit = plan.items.len() as u64 * 1024 + 1024 * 1024;
    let results = Results {
        version: 1,
        plan_id: plan.id.clone(),
        state: "preview".into(),
        items: plan
            .items
            .iter()
            .map(|_| ItemResult {
                state: "pending".into(),
                ..Default::default()
            })
            .collect(),
        log_limit,
        residuals: Vec::new(),
        log_sequence: 0,
        pending_residual: None,
    };
    let base_bytes = serde_json::to_vec(plan).map_err(fail)?.len() as u64
        + serde_json::to_vec(&results).map_err(fail)?.len() as u64;
    reserve_plan(context, plan, base_bytes, log_limit)?;
    durable(&plan_path(context, &plan.id, "plan.json")?, plan, true)?;
    durable(
        &plan_path(context, &plan.id, "results.json")?,
        &results,
        true,
    )?;
    let directory = context.store.maintenance_directory()?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join(".capacity.lock"))
        .map_err(fail)?;
    lock.try_lock()
        .map_err(|_| fail("封存容量资料正在使用，请重新读取本地计划"))?;
    let mut capacity = capacity(context)?;
    let allocation = capacity
        .entries
        .iter_mut()
        .find(|allocation| allocation.id == plan.id)
        .ok_or("封存计划容量记录已变化")?;
    if allocation.cleanup.is_some() {
        return Err("封存计划已进入清理事务".into());
    }
    allocation.creation = None;
    durable(&directory.join(".capacity.json"), &capacity, false)?;
    Ok(results)
}

fn fail(error: impl std::fmt::Display) -> String {
    format!("SFTP维护记录：{error}")
}
fn sha(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
fn same_target(a: &Target, b: &Target) -> bool {
    a.host_id == b.host_id
        && a.address == b.address
        && a.port == b.port
        && a.user == b.user
        && a.ssh_alias == b.ssh_alias
        && (a.config_revision == b.config_revision || a.config_revision.as_deref().is_some_and(|revision|crate::ssh::checkpoint_revision_matches(revision,b.config_revision.as_deref(),b)))
}
fn stable_remote_attrs(a: &protocol::Attrs, b: &protocol::Attrs) -> bool {
    protocol::kind(a) == protocol::kind(b)
        && a.get_size() == b.get_size()
        && a.get_id() == b.get_id()
        && a.get_permissions() == b.get_permissions()
        && a.get_time().map(|(_, mtime)| mtime) == b.get_time().map(|(_, mtime)| mtime)
}
fn concrete(path: &str) -> Result<(), String> {
    protocol::path(path)?;
    if !path.starts_with('/')
        || path == "/"
        || path.ends_with('/')
        || path
            .split('/')
            .skip(1)
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("请选择规范的具体远端绝对路径，根目录不可作为维护目标".into());
    }
    Ok(())
}
fn relative(parent: &str, name: &str) -> String {
    if parent.is_empty() {
        name.into()
    } else {
        format!("{parent}/{name}")
    }
}
fn plan_path(context: &Context, id: &str, suffix: &str) -> Result<PathBuf, String> {
    store_path(&context.store, id, suffix)
}
fn store_path(store: &Store, id: &str, suffix: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 100
        || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("维护计划标识无效".into());
    }
    Ok(store
        .maintenance_directory()?
        .join(format!("{id}.{suffix}")))
}
fn durable(path: &Path, value: &impl Serialize, fresh: bool) -> Result<(), String> {
    let bytes = serde_json::to_vec(value).map_err(fail)?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err(fail("计划超过持久化预算"));
    }
    let mut pending =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("记录父目录无效")?).map_err(fail)?;
    pending.write_all(&bytes).map_err(fail)?;
    pending.as_file().sync_all().map_err(fail)?;
    if fresh {
        pending.persist_noclobber(path).map_err(fail)?;
    } else {
        pending.persist(path).map_err(fail)?;
    }
    Ok(())
}
fn read_record(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(fail)?
        .take(64 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(fail)?;
    if bytes.len() > 64 * 1024 * 1024 {
        return Err(fail("维护记录超过64MiB读取预算，原文已保留"));
    }
    Ok(bytes)
}
fn load_plan(context: &Context, id: &str) -> Result<Plan, String> {
    let plan = read_plan(&context.store, id)?;
    if !same_target(&plan.target, &context.target) {
        return Err("维护计划原主机或配置代际不匹配，原文已保留".into());
    }
    Ok(plan)
}
fn read_plan(store: &Store, id: &str) -> Result<Plan, String> {
    let path = store_path(store, id, "plan.json")?;
    let plan: Plan = serde_json::from_slice(&read_record(&path)?).map_err(fail)?;
    validate_plan(&plan, id, &plan.target)?;
    Ok(plan)
}
fn validate_node(node: &Node, local: bool) -> Result<(), String> {
    if !["file", "directory", "symlink", "unknown"].contains(&node.kind.as_str())
        || node.local.is_some() != local
        || node.permissions.is_some_and(|mode| mode > 0o7777)
    {
        return Err("维护节点类型、身份或权限字段无效，原文已保留".into());
    }
    if node.kind == "file" {
        if node
            .sha
            .as_ref()
            .is_none_or(|hash| hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Err("维护普通文件缺少完整SHA基线，原文已保留".into());
        }
    } else if node.sha.is_some() {
        return Err("非普通文件携带无效内容基线，原文已保留".into());
    }
    Ok(())
}
fn validate_plan(plan: &Plan, id: &str, target: &Target) -> Result<(), String> {
    if plan.version != 1
        || plan.id != id
        || !same_target(&plan.target, target)
        || plan.items.len() > ITEM_LIMIT
        || plan.items.is_empty()
        || !["delete", "mirrorupload", "mirrordownload"].contains(&plan.kind.as_str())
    {
        return Err("维护计划版本、类型、原主机或预算不匹配，原文已保留".into());
    }
    let delete = plan.kind == "delete";
    if delete {
        if !plan.remote.is_empty()
            || plan.local_label.is_some()
            || plan.local_identity.is_some()
            || plan.roots.is_empty()
            || plan.roots.len() > ITEM_LIMIT
        {
            return Err("删除计划根映射无效，原文已保留".into());
        }
        for (index, root) in plan.roots.iter().enumerate() {
            concrete(root)?;
            if plan.roots[..index].iter().any(|other| {
                root == other
                    || root.starts_with(&format!("{other}/"))
                    || other.starts_with(&format!("{root}/"))
            }) {
                return Err("删除计划含重复或重叠根，原文已保留".into());
            }
        }
    } else {
        concrete(&plan.remote)?;
        if !plan.roots.is_empty()
            || plan.local_identity.is_none()
            || plan
                .local_label
                .as_ref()
                .is_none_or(|path| !Path::new(path).is_absolute())
        {
            return Err("镜像计划根映射无效，原文已保留".into());
        }
    }
    let mut paths = HashSet::new();
    let mut metadata = 0usize;
    for item in &plan.items {
        metadata += item.path.len() + 512;
        if metadata > METADATA_LIMIT || !paths.insert(item.path.as_str()) {
            return Err("维护计划含重复路径或超过元数据预算，原文已保留".into());
        }
        if delete {
            concrete(&item.path)?;
            if item.action != "delete"
                || item.source.is_some()
                || item.destination.is_none()
                || !plan
                    .roots
                    .iter()
                    .any(|root| item.path == *root || item.path.starts_with(&format!("{root}/")))
            {
                return Err("删除项目超出原根或动作不匹配，原文已保留".into());
            }
            validate_node(item.destination.as_ref().unwrap(), false)?;
        } else {
            Grant::components(&item.path).map_err(fail)?;
            if let Some(node) = &item.source {
                validate_node(node, plan.kind == "mirrorupload")?;
            }
            if let Some(node) = &item.destination {
                validate_node(node, plan.kind == "mirrordownload")?;
            }
            let valid = match item.action.as_str() {
                "new" => {
                    item.source
                        .as_ref()
                        .is_some_and(|node| ["file", "directory"].contains(&node.kind.as_str()))
                        && item.destination.is_none()
                }
                "update" => {
                    item.source.as_ref().is_some_and(|node| node.kind == "file")
                        && item
                            .destination
                            .as_ref()
                            .is_some_and(|node| node.kind == "file")
                }
                "same" => {
                    matches!((&item.source,&item.destination),(Some(a),Some(b)) if same_content(a,b))
                }
                "conflict" => {
                    matches!((&item.source,&item.destination),(Some(a),Some(b)) if a.kind!=b.kind)
                }
                "unknown" => item
                    .source
                    .as_ref()
                    .is_some_and(|node| !["file", "directory"].contains(&node.kind.as_str())),
                "extra" => {
                    item.source.is_none() && item.destination.is_some() && !item.path.is_empty()
                }
                _ => false,
            };
            if !valid {
                return Err("镜像项目动作或源目标类型无效，原文已保留".into());
            }
            if item.path.is_empty()
                && (item.action != "same"
                    || item
                        .source
                        .as_ref()
                        .is_none_or(|node| node.kind != "directory")
                    || item
                        .destination
                        .as_ref()
                        .is_none_or(|node| node.kind != "directory"))
            {
                return Err("镜像根项目无效，原文已保留".into());
            }
        }
    }
    if delete {
        if plan.roots.iter().any(|root| !paths.contains(root.as_str())) {
            return Err("删除计划缺少完整根项目，原文已保留".into());
        }
    } else if !paths.contains("") {
        return Err("镜像计划缺少根基线，原文已保留".into());
    }
    Ok(())
}
fn load_results(context: &Context, plan: &Plan) -> Result<Results, String> {
    read_results(&context.store, plan)
}
fn read_results(store: &Store, plan: &Plan) -> Result<Results, String> {
    let path = store_path(store, &plan.id, "results.json")?;
    let mut results: Results = serde_json::from_slice(&read_record(&path)?).map_err(fail)?;
    let capacity = capacity_store(store)?;
    if !capacity
        .entries
        .iter()
        .any(|entry| entry.id == plan.id && entry.log_limit == results.log_limit)
    {
        return Err(fail("维护计划容量授权不匹配，原文已保留"));
    }
    let log = store_path(store, &plan.id, "results.jsonl")?;
    if log.try_exists().map_err(fail)? {
        if fs::metadata(&log).map_err(fail)?.len() > results.log_limit {
            return Err(fail("逐项日志超过本计划保留预算，原文已保留"));
        }
        let bytes = read_record(&log)?;
        if !bytes.is_empty() && bytes.last() != Some(&b'\n') {
            return Err(fail("逐项日志末尾不完整，结果待核实，原文已保留"));
        }
        for line in bytes
            .split(|byte| *byte == b'\n')
            .filter(|line| !line.is_empty())
        {
            let event: ResultEvent = serde_json::from_slice(line).map_err(fail)?;
            if event.version != 1
                || event.plan_id != plan.id
                || event.sequence != results.log_sequence + 1
                || !valid_result_state(&event.state)
                || event.index.is_some() != event.item.is_some()
            {
                return Err(fail("逐项日志代际、顺序或状态无效，原文已保留"));
            }
            if let Some(index) = event.index {
                if index >= results.items.len() {
                    return Err(fail("逐项日志索引越界，原文已保留"));
                }
                let item = event.item.unwrap();
                if !valid_item_state(&item.state) {
                    return Err(fail("逐项日志条目状态无效，原文已保留"));
                }
                results.items[index] = item;
            }
            if let Some(residual) = event.retained {
                if !results
                    .residuals
                    .iter()
                    .any(|old| old.index == residual.index && old.path == residual.path)
                {
                    results.residuals.push(residual);
                }
            }
            results.state = event.state;
            results.log_sequence = event.sequence;
        }
    }
    if results.version != 1
        || results.plan_id != plan.id
        || results.items.len() != plan.items.len()
        || !valid_result_state(&results.state)
        || results
            .items
            .iter()
            .any(|item| !valid_item_state(&item.state))
        || results.state == "completed"
            && results.items.iter().any(|item| item.state != "completed")
    {
        return Err(fail("逐项结果类型或状态不匹配，原文已保留"));
    }
    let mut temporary_paths: Vec<(usize, &str)> = results
        .items
        .iter()
        .enumerate()
        .filter_map(|(index, result)| result.temporary.as_deref().map(|path| (index, path)))
        .collect();
    temporary_paths.extend(
        results
            .residuals
            .iter()
            .map(|residual| (residual.index, residual.path.as_str())),
    );
    for (index, temporary) in temporary_paths {
        if index >= plan.items.len() {
            return Err(fail("临时对象项目索引无效，原文已保留"));
        }
        let item = &plan.items[index];
        let (parent, name, prefix) = if plan.kind == "mirrorupload" {
            let remote = if item.path.is_empty() {
                plan.remote.clone()
            } else {
                format!("{}/{}", plan.remote, item.path)
            };
            let path = Path::new(temporary);
            (
                path.parent().map(Path::to_path_buf),
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(""),
                Some((PathBuf::from(protocol::parent(&remote)), ".suterm-mirror-")),
            )
        } else if plan.kind == "mirrordownload" {
            let destination =
                Path::new(plan.local_label.as_deref().ok_or("本地根缺失")?).join(&item.path);
            let path = Path::new(temporary);
            (
                path.parent().map(Path::to_path_buf),
                path.file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or(""),
                destination
                    .parent()
                    .map(|parent| (parent.to_path_buf(), ".suterm-download-")),
            )
        } else {
            return Err(fail("删除计划含无效临时对象，原文已保留"));
        };
        let valid = prefix.is_some_and(|(expected, prefix)| {
            parent == Some(expected)
                && name
                    .strip_prefix(prefix)
                    .and_then(|value| value.strip_suffix(".part"))
                    .is_some_and(|id| {
                        !id.is_empty()
                            && id.len() <= 100
                            && id
                                .bytes()
                                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
                    })
        });
        if !valid {
            return Err(fail("临时对象超出本项目的受管命名或父目录，原文已保留"));
        }
    }
    Ok(results)
}
fn valid_result_state(state: &str) -> bool {
    [
        "preview",
        "running",
        "completed",
        "partial",
        "cancelled",
        "uncertain",
    ]
    .contains(&state)
}
fn valid_item_state(state: &str) -> bool {
    ["pending", "intent", "completed", "failed", "uncertain"].contains(&state)
}
fn save_results(
    context: &Context,
    results: &mut Results,
    index: Option<usize>,
) -> Result<(), String> {
    let event = ResultEvent {
        version: 1,
        plan_id: results.plan_id.clone(),
        sequence: results.log_sequence + 1,
        state: results.state.clone(),
        index,
        item: index.map(|index| results.items[index].clone()),
        retained: results.pending_residual.clone(),
    };
    let mut bytes = serde_json::to_vec(&event).map_err(fail)?;
    bytes.push(b'\n');
    let mut log = fs::OpenOptions::new()
        .append(true)
        .create(true)
        .open(plan_path(context, &results.plan_id, "results.jsonl")?)
        .map_err(fail)?;
    if log.metadata().map_err(fail)?.len() + bytes.len() as u64 > results.log_limit {
        return Err(fail("逐项日志达到本计划保留预算，已停止后续操作"));
    }
    log.write_all(&bytes).map_err(fail)?;
    log.sync_all().map_err(fail)?;
    results.log_sequence += 1;
    results.pending_residual = None;
    Ok(())
}
fn execution_order(plan: &Plan) -> Vec<usize> {
    let mut order: Vec<usize> = (0..plan.items.len()).collect();
    order.sort_by(|a, b| {
        let a = &plan.items[*a];
        let b = &plan.items[*b];
        let cleanup_a = plan.kind == "delete" || a.action == "extra";
        let cleanup_b = plan.kind == "delete" || b.action == "extra";
        cleanup_a
            .cmp(&cleanup_b)
            .then_with(|| {
                if cleanup_a {
                    b.path
                        .matches('/')
                        .count()
                        .cmp(&a.path.matches('/').count())
                } else {
                    a.path
                        .matches('/')
                        .count()
                        .cmp(&b.path.matches('/').count())
                }
            })
            .then(a.path.cmp(&b.path))
    });
    order
}
fn selected_control(control: &Control) -> Result<(), String> {
    control.check()?;
    if control.maintenance_cancelled.load(Ordering::Acquire) {
        return Err("维护选择期间已取消，请重新发起明确操作".into());
    }
    Ok(())
}
fn summary(plan: &Plan, results: &Results) -> Value {
    let mut counts = BTreeMap::<String, usize>::new();
    for item in &plan.items {
        *counts.entry(item.action.clone()).or_default() += 1;
    }
    json!({"id":plan.id,"kind":plan.kind,"remote":plan.remote,"roots":plan.roots.iter().take(4).collect::<Vec<_>>(),"rootCount":plan.roots.len(),"localLabel":plan.local_label,"target":plan.target,"total":plan.items.len(),"counts":counts,"issues":plan.issues.iter().take(16).map(|issue|issue.chars().take(1024).collect::<String>()).collect::<Vec<_>>(),"issueCount":plan.issues.len(),"state":results.state,"completed":results.items.iter().filter(|r|r.state=="completed").count(),"uncertain":results.items.iter().any(|r|r.state=="intent"||r.state=="uncertain"),"removable":removable(results),"cleanupPending":false})
}
fn removable(results: &Results) -> bool {
    results.residuals.is_empty()
        && results.items.iter().all(|item| item.temporary.is_none())
        && (results.state == "preview" && results.items.iter().all(|item| item.state == "pending")
            || results.state == "completed"
                && results.items.iter().all(|item| item.state == "completed"))
}
fn plan_page(
    plan: &Plan,
    results: &Results,
    cursor: usize,
    extras_only: bool,
) -> Result<Value, String> {
    if cursor > plan.items.len() {
        return Err("计划分页游标无效".into());
    }
    let mut entries = Vec::new();
    let mut cost = 0;
    let mut end = cursor;
    for (index, item) in plan
        .items
        .iter()
        .enumerate()
        .skip(cursor)
        .filter(|(_, item)| !extras_only || item.action == "extra")
        .take(PAGE_SIZE)
    {
        let value = json!({"index":index,"path":item.path,"action":item.action,"source":item.source,"destination":item.destination,"result":results.items[index]});
        let size = serde_json::to_vec(&value).map_err(fail)?.len();
        if !entries.is_empty() && cost + size > 220 * 1024 {
            break;
        }
        cost += size;
        entries.push(value);
        end = index + 1;
    }
    let more = plan
        .items
        .iter()
        .skip(end)
        .any(|item| !extras_only || item.action == "extra");
    Ok(
        json!({"plan":summary(plan,results),"cursor":cursor,"entries":entries,"extrasOnly":extras_only,"next":if more{Some(end)}else{None}}),
    )
}
fn cleanup_summary(id: &str, intent: &CleanupIntent, state: &str) -> Value {
    json!({"id":id,"kind":intent.kind,"remote":intent.remote,"roots":intent.roots,"rootCount":intent.root_count,"localLabel":intent.local_label,"target":intent.target,"total":intent.total,"counts":intent.counts,"issues":[],"state":state,"completed":intent.completed,"uncertain":false,"removable":true,"cleanupPending":state=="cleanupPending"})
}
fn local_plans(
    store: &Store,
    plan_id: Option<&str>,
    cursor: usize,
    extras_only: bool,
) -> Result<Value, String> {
    let capacity = capacity_store(store)?;
    if let Some(id) = plan_id {
        let allocation = capacity
            .entries
            .iter()
            .find(|allocation| allocation.id == id)
            .ok_or("本地计划已移除，请刷新列表")?;
        if let Some(intent) = &allocation.cleanup {
            return Ok(
                json!({"plan":cleanup_summary(id,intent,"cleanupPending"),"cursor":0,"entries":[],"next":Value::Null}),
            );
        }
        if let Some(intent) = &allocation.creation {
            return Ok(
                json!({"plan":cleanup_summary(id,intent,"preparing"),"cursor":0,"entries":[],"next":Value::Null}),
            );
        }
        let plan = read_plan(store, id)?;
        let results = read_results(store, &plan)?;
        return plan_page(&plan, &results, cursor, extras_only);
    }
    if cursor > capacity.entries.len() {
        return Err("本地计划列表已变化，请从首页刷新".into());
    }
    let mut plans = Vec::new();
    let mut issues = Vec::new();
    let mut cost = 0;
    let mut end = cursor;
    for allocation in capacity.entries.iter().skip(cursor).take(32) {
        let result = if let Some(intent) = &allocation.cleanup {
            Ok(cleanup_summary(&allocation.id, intent, "cleanupPending"))
        } else if let Some(intent) = &allocation.creation {
            Ok(cleanup_summary(&allocation.id, intent, "preparing"))
        } else {
            read_plan(store, &allocation.id)
                .and_then(|plan| read_results(store, &plan).map(|results| summary(&plan, &results)))
        };
        let size = result.as_ref().map_or(1024, |value| {
            serde_json::to_vec(value).map_or(220 * 1024, |bytes| bytes.len())
        });
        if end > cursor && cost + size > 220 * 1024 {
            break;
        }
        cost += size;
        end += 1;
        match result {
            Ok(plan) => plans.push(plan),
            Err(error) => issues.push(format!("{}：{error}", allocation.id)),
        }
    }
    Ok(
        json!({"plans":plans,"issues":issues,"cursor":cursor,"next":if end<capacity.entries.len(){Some(end)}else{None}}),
    )
}
fn forget_plan(
    store: &Store,
    id: &str,
    mut removed_file: impl FnMut(usize) -> Result<(), String>,
) -> Result<Value, String> {
    let claim_path = store_path(store, id, "claim")?;
    let claim = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(&claim_path)
        .map_err(fail)?;
    claim
        .try_lock()
        .map_err(|_| "此计划仍有执行者或清理者，请等待后重试")?;
    let directory = store.maintenance_directory()?;
    let lock = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(directory.join(".capacity.lock"))
        .map_err(fail)?;
    lock.try_lock()
        .map_err(|_| "维护容量资料正在使用，请稍后重试")?;
    let mut capacity = capacity_store(store)?;
    let Some(index) = capacity
        .entries
        .iter()
        .position(|allocation| allocation.id == id)
    else {
        for suffix in ["plan.json", "results.json", "results.jsonl"] {
            if store_path(store, id, suffix)?.try_exists().map_err(fail)? {
                return Err("本地材料缺少容量登记，请保留原文核实".into());
            }
        }
        drop(lock);
        drop(claim);
        let _ = fs::remove_file(claim_path);
        return Ok(json!({"id":id,"removed":true}));
    };
    if capacity.entries[index].cleanup.is_none() {
        let cleanup = if let Some(intent) = capacity.entries[index].creation.take() {
            intent
        } else {
            let plan = read_plan(store, id)?;
            let results = read_results(store, &plan)?;
            if !removable(&results) {
                return Err("仅可移除全未执行预览或完整完成且无残余的计划。执行、部分结果、回执不明或残余材料需保留核实。".into());
            }
            intent(
                &plan,
                &results.state,
                results
                    .items
                    .iter()
                    .filter(|item| item.state == "completed")
                    .count(),
            )
        };
        capacity.entries[index].cleanup = Some(cleanup);
        durable(&directory.join(".capacity.json"), &capacity, false)?;
    }
    for (index, suffix) in ["plan.json", "results.json", "results.jsonl"]
        .iter()
        .enumerate()
    {
        match fs::remove_file(store_path(store, id, suffix)?) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(fail(error)),
        }
        removed_file(index)?;
    }
    capacity.entries.remove(index);
    durable(&directory.join(".capacity.json"), &capacity, false)?;
    drop(lock);
    drop(claim);
    fs::remove_file(claim_path).map_err(fail)?;
    Ok(json!({"id":id,"removed":true}))
}

/// Strict text decoding keeps the original BOM and every line ending.
fn decode(bytes: &[u8]) -> Result<(String, String, bool), String> {
    let (encoding, bom, body) = if bytes.starts_with(&[0xff, 0xfe]) {
        ("utf16le", true, &bytes[2..])
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        ("utf16be", true, &bytes[2..])
    } else if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        ("utf8", true, &bytes[3..])
    } else {
        ("utf8", false, bytes)
    };
    let text = if encoding == "utf8" {
        String::from_utf8(body.to_vec()).map_err(|_| "文件不是严格UTF-8或带BOM的UTF-16文本")?
    } else {
        if body.len() % 2 != 0 {
            return Err("UTF-16包含不完整码元".into());
        }
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|b| {
                if encoding == "utf16le" {
                    u16::from_le_bytes([b[0], b[1]])
                } else {
                    u16::from_be_bytes([b[0], b[1]])
                }
            })
            .collect();
        String::from_utf16(&units).map_err(|_| "UTF-16包含无效代理项")?
    };
    if text.contains('\0') {
        return Err("文本包含NUL，无法作为内置文本稿打开".into());
    }
    Ok((text, encoding.into(), bom))
}
fn encode(text: &str, encoding: &str, bom: bool) -> Result<Vec<u8>, String> {
    if text.contains('\0') {
        return Err("文本不能包含NUL".into());
    }
    let mut bytes = Vec::new();
    match encoding {
        "utf8" => {
            if bom {
                bytes.extend_from_slice(&[0xef, 0xbb, 0xbf]);
            }
            bytes.extend_from_slice(text.as_bytes());
        }
        "utf16le" | "utf16be" => {
            if !bom {
                return Err("UTF-16文本须保留BOM".into());
            }
            bytes.extend_from_slice(if encoding == "utf16le" {
                &[0xff, 0xfe]
            } else {
                &[0xfe, 0xff]
            });
            for unit in text.encode_utf16() {
                bytes.extend_from_slice(&if encoding == "utf16le" {
                    unit.to_le_bytes()
                } else {
                    unit.to_be_bytes()
                });
            }
        }
        _ => return Err("不支持的文本编码".into()),
    }
    if bytes.len() > TEXT_LIMIT {
        return Err("保存内容超过单文件2MiB预算".into());
    }
    Ok(bytes)
}

impl Actor<'_> {
    fn maintenance_check(&self) -> Result<(), String> {
        ensure_modification_allowed(self.job, &self.control)?;
        if self.control.maintenance_cancelled.load(Ordering::Acquire) {
            return Err("维护操作已取消，已派发项目请核实逐项结果".into());
        }
        Ok(())
    }
    fn maintenance_idle(&self) -> Result<(), String> {
        if self.active.is_some()
            || !self.queue.is_empty()
            || self.tree.is_some()
            || self.control.batch_busy.load(Ordering::Acquire)
            || self.control.pause.load(Ordering::Acquire) != 0
        {
            return Err("请等待当前传输和目录批次结束，并继续普通文件队列后执行维护".into());
        }
        self.maintenance_check()
    }
    pub(super) fn maintenance(&mut self, envelope: Envelope) {
        let result = self.maintenance_request(envelope.request, envelope.grant);
        let _ = envelope.reply.send(result);
    }
    fn remote_node(&mut self, path: &str, content: bool) -> Result<Node, String> {
        tree::remote_parents(&mut self.protocol, path)?;
        let attrs = self.protocol.lstat(path)?;
        let entry = protocol::entry(String::new(), attrs);
        let mut node = Node {
            kind: entry.kind,
            size: entry.size,
            modified: entry.modified,
            permissions: entry.permissions,
            sha: None,
            local: None,
        };
        if content && node.kind == "file" {
            let (hash, _) = self.read_remote(path, None, false)?;
            node.sha = Some(hash);
        }
        Ok(node)
    }
    fn read_remote(
        &mut self,
        path: &str,
        limit: Option<usize>,
        keep: bool,
    ) -> Result<(String, Vec<u8>), String> {
        self.maintenance_check()?;
        tree::remote_parents(&mut self.protocol, path)?;
        let before = self.protocol.lstat(path)?;
        if protocol::kind(&before) != "file" {
            return Err("所选路径须为普通文件，链接和类型变化已阻止".into());
        }
        if limit.is_some_and(|cap| before.get_size().is_some_and(|size| size > cap as u64)) {
            return Err("文件超过单文件2MiB预算".into());
        }
        let handle = self.protocol.open(path, false)?;
        let result = (|| {
            let opened = self.protocol.fstat(&handle)?;
            if !stable_remote_attrs(&opened, &before) || protocol::kind(&opened) != "file" {
                return Err("打开对象与路径基线不一致".into());
            }
            let mut hash = Sha256::new();
            let mut offset = 0u64;
            let mut bytes = Vec::new();
            loop {
                self.maintenance_check()?;
                let block = self.protocol.read(&handle, offset)?;
                if block.is_empty() {
                    break;
                }
                offset = offset
                    .checked_add(block.len() as u64)
                    .ok_or("文件长度溢出")?;
                if limit.is_some_and(|cap| offset > cap as u64) {
                    return Err("文件增长超过2MiB预算".into());
                }
                hash.update(&block);
                if keep {
                    bytes.extend_from_slice(&block);
                }
            }
            if !stable_remote_attrs(&self.protocol.fstat(&handle)?, &opened)
                || !stable_remote_attrs(&self.protocol.lstat(path)?, &before)
                || before.get_size().is_some_and(|size| size != offset)
            {
                return Err("远端文件在完整读取期间已改变".into());
            }
            Ok((format!("{:x}", hash.finalize()), bytes))
        })();
        let close = tree::close_handle(&mut self.protocol, handle);
        match (result, close) {
            (Ok(value), Ok(())) => Ok(value),
            (Err(error), _) => Err(error),
            (_, Err(error)) => Err(error),
        }
    }
    fn local_node(&mut self, grant: &Grant, path: &str, content: bool) -> Result<Node, String> {
        self.maintenance_check()?;
        let meta = grant.metadata(path).map_err(fail)?;
        let kind = if local::linked(&meta) {
            "symlink"
        } else if meta.is_file() {
            "file"
        } else if meta.is_dir() {
            "directory"
        } else {
            "unknown"
        };
        let stamp = Stamp::of(&meta);
        let mut node = Node {
            kind: kind.into(),
            size: Some(meta.len()),
            modified: None,
            permissions: None,
            sha: None,
            local: Some(stamp.clone()),
        };
        if content && kind == "file" {
            let mut file = grant.file(path, &stamp).map_err(fail)?;
            let mut hash = Sha256::new();
            let mut buffer = [0; protocol::CHUNK];
            loop {
                self.maintenance_check()?;
                let count = file.read(&mut buffer).map_err(fail)?;
                if count == 0 {
                    break;
                }
                hash.update(&buffer[..count]);
            }
            grant.file_unchanged(path, &stamp).map_err(fail)?;
            node.sha = Some(format!("{:x}", hash.finalize()));
        }
        Ok(node)
    }
    fn scan_remote(&mut self, root: &str) -> Result<BTreeMap<String, Node>, String> {
        let mut nodes = BTreeMap::new();
        let mut stack = vec![(String::new(), 0usize)];
        let mut metadata = 0usize;
        let mut pages = 0usize;
        while let Some((rel, depth)) = stack.pop() {
            self.maintenance_check()?;
            if depth > 64 || nodes.len() >= ITEM_LIMIT {
                return Err("扫描超过20,000项或64层预算，计划未生成".into());
            }
            let path = if rel.is_empty() {
                root.into()
            } else {
                format!("{root}/{rel}")
            };
            let node = self.remote_node(&path, true)?;
            metadata += path.len() + 256;
            if metadata > METADATA_LIMIT {
                return Err("扫描元数据超过32MiB预算".into());
            }
            let directory = node.kind == "directory";
            nodes.insert(rel.clone(), node);
            if directory {
                let handle = self.protocol.opendir(&path)?;
                let listed = (|| -> Result<Vec<String>, String> {
                    let mut names = HashSet::new();
                    let mut entries = Vec::new();
                    let mut empty_pages = 0;
                    loop {
                        self.maintenance_check()?;
                        pages += 1;
                        if pages > 40_000 {
                            return Err("目录分页超过预算".into());
                        }
                        let page = self.protocol.readdir_page(&handle)?;
                        if !page.eof && page.entries.is_empty() {
                            empty_pages += 1;
                            if empty_pages >= 16 {
                                return Err("扫描目录连续16页无进展，计划未生成".into());
                            }
                        } else {
                            empty_pages = 0;
                        }
                        for entry in page.entries {
                            let entry = entry?;
                            if !names.insert(entry.name.clone()) {
                                return Err("目录分页包含重复项，计划未生成".into());
                            }
                            entries.push(entry.name);
                            if nodes.len() + entries.len() + stack.len() > ITEM_LIMIT {
                                return Err("扫描超过20,000项预算".into());
                            }
                        }
                        if page.eof {
                            break;
                        }
                    }
                    Ok(entries)
                })();
                let close = tree::close_handle(&mut self.protocol, handle);
                let entries = listed?;
                close?;
                for name in entries.into_iter().rev() {
                    stack.push((relative(&rel, &name), depth + 1));
                }
            }
        }
        Ok(nodes)
    }
    fn scan_local(&mut self, grant: &Grant) -> Result<BTreeMap<String, Node>, String> {
        let mut nodes = BTreeMap::new();
        let mut stack = vec![(String::new(), 0usize)];
        let mut metadata = 0usize;
        while let Some((path, depth)) = stack.pop() {
            if depth > 64 || nodes.len() >= ITEM_LIMIT {
                return Err("扫描超过20,000项或64层预算".into());
            }
            let node = self.local_node(grant, &path, true)?;
            metadata += path.len() + 256;
            if metadata > METADATA_LIMIT {
                return Err("扫描元数据超过32MiB预算".into());
            }
            let directory = node.kind == "directory";
            nodes.insert(path.clone(), node);
            if directory {
                let directory = grant.directory(&path).map_err(fail)?;
                for entry in directory.dir.entries().map_err(fail)? {
                    self.maintenance_check()?;
                    let entry = entry.map_err(fail)?;
                    let name = entry
                        .file_name()
                        .to_str()
                        .ok_or("本地名称不是有效UTF-8")?
                        .to_owned();
                    Grant::components(&name).map_err(fail)?;
                    stack.push((relative(&path, &name), depth + 1));
                    if nodes.len() + stack.len() > ITEM_LIMIT {
                        return Err("扫描超过20,000项预算".into());
                    }
                }
            }
        }
        Ok(nodes)
    }
    fn seal_plan(&mut self, plan: Plan) -> Result<Value, String> {
        let context = self.control.journal()?;
        let results = persist_plan(&context, &plan)?;
        Ok(summary(&plan, &results))
    }
    fn maintenance_request(
        &mut self,
        request: Request,
        grant: Option<Grant>,
    ) -> Result<Value, String> {
        let context = self.control.journal()?;
        match request {
            Request::Plans => local_plans(&context.store, None, 0, false),
            Request::Page { plan_id, cursor } => {
                let plan = load_plan(&context, &plan_id)?;
                let results = load_results(&context, &plan)?;
                plan_page(&plan, &results, cursor, false)
            }
            Request::Open { path } => {
                self.maintenance_idle()?;
                concrete(&path)?;
                let (hash, bytes) = self.read_remote(&path, Some(TEXT_LIMIT), true)?;
                let node = self.remote_node(&path, false)?;
                let (text, encoding, bom) = decode(&bytes)?;
                Ok(
                    json!({"path":path,"text":text,"encoding":encoding,"bom":bom,"sha":hash,"permissions":node.permissions,"bytes":bytes.len()}),
                )
            }
            Request::Save {
                path,
                baseline_sha,
                text,
                encoding,
                bom,
            } => {
                self.maintenance_idle()?;
                concrete(&path)?;
                if baseline_sha.len() != 64 || !baseline_sha.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("原文SHA基线无效".into());
                }
                let bytes = encode(&text, &encoding, bom)?;
                let (current, _) = self.read_remote(&path, Some(TEXT_LIMIT), false)?;
                if current != baseline_sha {
                    return Err("SFTP_EDIT_CONFLICT:远端完整SHA与打开基线不同，草稿已保留。请重新读取并人工合并。".into());
                }
                if sha(&bytes) == current {
                    return Ok(json!({"state":"completed","sha":current,"unchanged":true}));
                }
                let baseline = self.remote_node(&path, false)?;
                let mut ticket = context.begin_full(
                    "edit",
                    None,
                    None,
                    Some(path.clone()),
                    Some(path.clone()),
                    true,
                    Vec::new(),
                )?;
                let result =
                    self.publish_bytes(&path, &bytes, baseline.permissions, &current, &mut ticket);
                self.finish_maintenance_result(&mut ticket, result, &path)
            }
            Request::Chmod { entries, mode } => {
                self.maintenance_idle()?;
                if mode > 0o7777 || entries.is_empty() || entries.len() > ITEM_LIMIT {
                    return Err("请选择项目并输入0000到7777的POSIX权限".into());
                }
                let mut results = Vec::new();
                for selected in entries {
                    self.maintenance_check()?;
                    concrete(&selected.path)?;
                    let result = (|| {
                        tree::remote_parents(&mut self.protocol, &selected.path)?;
                        let before = self.protocol.lstat(&selected.path)?;
                        let kind = protocol::kind(&before);
                        if kind != selected.kind || !["file", "directory"].contains(&kind) {
                            return Err("符号链接或选择后类型变化已阻止权限修改".into());
                        }
                        let mut ticket = context.begin(
                            "chmod",
                            None,
                            None,
                            Some(selected.path.clone()),
                            None,
                        )?;
                        ticket.phase("mutationIntent", None)?;
                        self.maintenance_check()?;
                        tree::remote_parents(&mut self.protocol, &selected.path)?;
                        if protocol::kind(&self.protocol.lstat(&selected.path)?) != kind {
                            ticket.finish("failed", "派发前类型变化，权限修改已阻止", None)?;
                            return Err("派发前类型变化，权限修改已阻止".into());
                        }
                        let modified = self.protocol.chmod(&selected.path, mode);
                        if let Err(error) = modified {
                            return self.finish_maintenance_result(
                                &mut ticket,
                                Err((error, None)),
                                &selected.path,
                            );
                        }
                        let readback = self.protocol.lstat(&selected.path);
                        let value = match readback {
                            Ok(attrs)
                                if protocol::kind(&attrs) == kind
                                    && attrs.get_permissions().is_some() =>
                            {
                                json!({"state":"completed","permissions":attrs.get_permissions().map(|p|p.bits()),"requested":mode})
                            }
                            Ok(attrs) => {
                                let message = if protocol::kind(&attrs) != kind {
                                    "修改后对象类型已变化，请人工核实"
                                } else {
                                    "服务端回读未提供POSIX mode，请人工核实"
                                };
                                ticket.finish("uncertain", message, None)?;
                                return Ok(json!({"state":"uncertain","message":message}));
                            }
                            Err(error) => {
                                ticket.finish(
                                    "uncertain",
                                    &format!("修改回执成功，回读失败：{error}"),
                                    None,
                                )?;
                                return Ok(json!({"state":"uncertain","message":error}));
                            }
                        };
                        ticket.finish("completed", "已回读实际POSIX权限", None)?;
                        Ok(value)
                    })();
                    match result {Ok(value)=>results.push(json!({"path":selected.path,"result":value})),Err(error)=>results.push(json!({"path":selected.path,"result":{"state":if self.protocol.broken{"uncertain"}else{"failed"},"message":error}}))}
                    if self.protocol.broken {
                        break;
                    }
                }
                Ok(json!({"results":results}))
            }
            Request::PlanDelete { mut paths } => {
                self.maintenance_idle()?;
                if paths.is_empty() || paths.len() > ITEM_LIMIT {
                    return Err("请选择具体删除根".into());
                }
                for path in &paths {
                    concrete(path)?;
                }
                paths.sort();
                paths.dedup();
                let mut roots: Vec<String> = Vec::new();
                for path in paths {
                    if !roots
                        .iter()
                        .any(|root| path.starts_with(&format!("{root}/")))
                    {
                        roots.push(path);
                    }
                }
                let mut items = Vec::new();
                let mut issues = Vec::new();
                for root in &roots {
                    for (rel, node) in self.scan_remote(root)? {
                        let path = if rel.is_empty() {
                            root.clone()
                        } else {
                            format!("{root}/{rel}")
                        };
                        if node.kind == "unknown" {
                            issues.push(format!("条目类型无法核实，无法完成子树扫描：{path}"));
                        }
                        items.push(Item {
                            path,
                            action: "delete".into(),
                            source: None,
                            destination: Some(node),
                        });
                        if items.len() > ITEM_LIMIT {
                            return Err("多根合并后超过20,000项预算".into());
                        }
                    }
                }
                items.sort_by(|a, b| {
                    b.path
                        .matches('/')
                        .count()
                        .cmp(&a.path.matches('/').count())
                        .then(a.path.cmp(&b.path))
                });
                self.seal_plan(Plan {
                    version: 1,
                    id: unique(),
                    kind: "delete".into(),
                    target: context.target,
                    remote: String::new(),
                    roots,
                    local_label: None,
                    local_identity: None,
                    items,
                    issues,
                })
            }
            Request::PlanMirror { direction, remote } => {
                self.maintenance_idle()?;
                concrete(&remote)?;
                if !["upload", "download"].contains(&direction.as_str()) {
                    return Err("镜像方向无效".into());
                }
                let grant = grant.ok_or("本地目录尚未通过系统选择器授权")?;
                let local = self.scan_local(&grant)?;
                let remote_nodes = self.scan_remote(&remote)?;
                if local.get("").is_none_or(|n| n.kind != "directory")
                    || remote_nodes.get("").is_none_or(|n| n.kind != "directory")
                {
                    return Err("镜像两端必须为真实目录".into());
                }
                let (source, destination) = if direction == "upload" {
                    (local, remote_nodes)
                } else {
                    (remote_nodes, local)
                };
                let mut items = Vec::new();
                let mut issues = Vec::new();
                for (path, node) in &source {
                    let target = destination.get(path);
                    let action = if !["file", "directory"].contains(&node.kind.as_str()) {
                        issues.push(format!("源无法复制：{path}"));
                        "unknown"
                    } else if target.is_none() {
                        "new"
                    } else if target.is_some_and(|t| t.kind != node.kind) {
                        "conflict"
                    } else if node.kind == "directory" || target.is_some_and(|t| t.sha == node.sha)
                    {
                        "same"
                    } else {
                        "update"
                    };
                    items.push(Item {
                        path: path.clone(),
                        action: action.into(),
                        source: Some(node.clone()),
                        destination: target.cloned(),
                    });
                }
                for (path, node) in destination {
                    if !source.contains_key(&path) {
                        if node.kind == "unknown" {
                            issues.push(format!("目标多余项类型无法核实：{path}"));
                        }
                        items.push(Item {
                            path,
                            action: "extra".into(),
                            source: None,
                            destination: Some(node),
                        });
                    }
                }
                items.sort_by(|a, b| {
                    let cleanup_a = a.action == "extra";
                    let cleanup_b = b.action == "extra";
                    cleanup_a
                        .cmp(&cleanup_b)
                        .then_with(|| {
                            if cleanup_a {
                                b.path
                                    .matches('/')
                                    .count()
                                    .cmp(&a.path.matches('/').count())
                            } else {
                                a.path
                                    .matches('/')
                                    .count()
                                    .cmp(&b.path.matches('/').count())
                            }
                        })
                        .then(a.path.cmp(&b.path))
                });
                self.seal_plan(Plan {
                    version: 1,
                    id: unique(),
                    kind: format!("mirror{direction}"),
                    target: context.target,
                    remote,
                    roots: Vec::new(),
                    local_label: Some(grant.label.display().to_string()),
                    local_identity: Some(grant.identity().map_err(fail)?),
                    items,
                    issues,
                })
            }
            Request::Execute {
                plan_id,
                accept_cleanup,
            } => {
                self.maintenance_idle()?;
                let plan = load_plan(&context, &plan_id)?;
                self.execute_plan(&context, &plan, grant.as_ref(), accept_cleanup)
            }
        }
    }
    fn finish_maintenance_result(
        &mut self,
        ticket: &mut Ticket,
        result: Result<Value, (String, Option<String>)>,
        path: &str,
    ) -> Result<Value, String> {
        match result {
            Ok(value) => {
                ticket.finish("completed", "已验证发布结果", None)?;
                Ok(value)
            }
            Err((error, residual)) => {
                let state = if self.protocol.broken {
                    "uncertain"
                } else {
                    "failed"
                };
                if let Err(record) = ticket.finish(state, &error, residual.clone()) {
                    self.job
                        .cancel(crate::tool_jobs::EndReason::Failed, &record);
                    return Ok(
                        json!({"state":"uncertain","path":path,"temporary":residual,"message":format!("{error}；{record}")}),
                    );
                }
                Ok(json!({"state":state,"path":path,"temporary":residual,"message":error}))
            }
        }
    }
    fn publish_bytes(
        &mut self,
        path: &str,
        bytes: &[u8],
        permissions: Option<u32>,
        baseline_sha: &str,
        ticket: &mut Ticket,
    ) -> Result<Value, (String, Option<String>)> {
        let temporary = protocol::join(
            protocol::parent(path),
            &format!(".suterm-edit-{}.part", unique()),
        )
        .map_err(|e| (e, None))?;
        ticket
            .phase("temporaryIntent", Some(temporary.clone()))
            .map_err(|e| (e, None))?;
        self.maintenance_check().map_err(|e| (e, None))?;
        let handle = self
            .protocol
            .open_verified_part(&temporary)
            .map_err(|e| (e, Some(temporary.clone())))?;
        let staged = (|| {
            for (index, block) in bytes.chunks(protocol::CHUNK).enumerate() {
                self.maintenance_check()?;
                self.protocol
                    .write(&handle, (index * protocol::CHUNK) as u64, block)?;
            }
            if let Some(mode) = permissions {
                self.protocol.fchmod(&handle, mode)?;
                let attrs = self.protocol.fstat(&handle)?;
                if attrs.get_permissions().map(|p| p.bits() & 0o7777) != Some(mode & 0o7777) {
                    return Err("临时对象权限回读与原权限不同，原文件保留".into());
                }
            }
            let mut hash = Sha256::new();
            let mut offset = 0;
            loop {
                self.maintenance_check()?;
                let block = self.protocol.read(&handle, offset)?;
                if block.is_empty() {
                    break;
                }
                offset += block.len() as u64;
                hash.update(&block);
            }
            if offset != bytes.len() as u64 || format!("{:x}", hash.finalize()) != sha(bytes) {
                return Err("临时对象完整回读校验失败".into());
            }
            Ok(())
        })();
        let closed = tree::close_handle(&mut self.protocol, handle);
        staged
            .and(closed)
            .map_err(|e| (e, Some(temporary.clone())))?;
        ticket
            .phase("publishIntent", Some(temporary.clone()))
            .map_err(|e| (e, Some(temporary.clone())))?;
        self.maintenance_check()
            .map_err(|e| (e, Some(temporary.clone())))?;
        tree::remote_parents(&mut self.protocol, path).map_err(|e| (e, Some(temporary.clone())))?;
        let (latest, _) = self
            .read_remote(path, Some(TEXT_LIMIT), false)
            .map_err(|e| (e, Some(temporary.clone())))?;
        if latest != baseline_sha {
            return Err((
                "SFTP_EDIT_CONFLICT:远端内容在临时对象写入期间已改变，原文件和草稿保留".into(),
                Some(temporary),
            ));
        }
        self.protocol
            .rename(&temporary, path, true, true)
            .map_err(|e| (e, Some(temporary.clone())))?;
        Ok(
            json!({"state":"completed","sha":sha(bytes),"permissions":permissions,"temporary":Value::Null}),
        )
    }
    fn preflight_plan(
        &mut self,
        plan: &Plan,
        results: &Results,
        grant: Option<&Grant>,
    ) -> Result<(), String> {
        if !plan.issues.is_empty()
            || plan
                .items
                .iter()
                .any(|i| ["unknown", "conflict"].contains(&i.action.as_str()))
        {
            return Err("计划存在无法核实或类型冲突项目，请处理后重新生成计划".into());
        }
        if results
            .items
            .iter()
            .any(|r| ["intent", "uncertain"].contains(&r.state.as_str()))
        {
            return Err("此计划含回执不明项目，保留精确证据；人工核实后请生成新计划".into());
        }
        if plan.kind != "delete" {
            let grant = grant.ok_or("恢复执行须重新授权原本地目录")?;
            if Some(grant.identity().map_err(fail)?) != plan.local_identity
                || Some(grant.label.display().to_string()) != plan.local_label
            {
                return Err("所选本地根与原计划身份或路径不一致".into());
            }
            let local = self.scan_local(grant)?;
            let remote = self.scan_remote(&plan.remote)?;
            let (source, mut destination) = if plan.kind == "mirrorupload" {
                (local, remote)
            } else {
                (remote, local)
            };
            // Known attempt residuals remain untouched and never join cleanup.
            let temporary_paths = results
                .items
                .iter()
                .filter_map(|result| result.temporary.as_deref())
                .chain(
                    results
                        .residuals
                        .iter()
                        .map(|residual| residual.path.as_str()),
                );
            for temporary in temporary_paths {
                let prefix = if plan.kind == "mirrorupload" {
                    format!("{}/", plan.remote)
                } else {
                    format!("{}{}", grant.label.display(), std::path::MAIN_SEPARATOR)
                };
                if let Some(path) = temporary.strip_prefix(&prefix) {
                    let path = if plan.kind == "mirrorupload" {
                        path.to_owned()
                    } else {
                        path.replace('\\', "/")
                    };
                    if !plan.items.iter().any(|item| item.path == path) {
                        destination.remove(&path);
                    }
                }
            }
            let source_plan: BTreeMap<_, _> = plan
                .items
                .iter()
                .filter_map(|i| i.source.as_ref().map(|n| (i.path.clone(), n)))
                .collect();
            if source.len() != source_plan.len() {
                return Err("源目录成员已变化，请生成新计划".into());
            }
            for (path, node) in &source {
                let expected = source_plan.get(path).ok_or("源出现新项，请生成新计划")?;
                if !same_node(node, expected) {
                    return Err(format!("源基线变化：{path}"));
                }
            }
            let expected_dest: BTreeMap<_, _> = plan
                .items
                .iter()
                .filter_map(|i| i.destination.as_ref().map(|n| (i.path.clone(), n)))
                .collect();
            for (path, node) in &destination {
                let index = plan
                    .items
                    .iter()
                    .position(|i| i.path == *path)
                    .ok_or_else(|| format!("目标出现计划外条目：{path}"))?;
                let item = &plan.items[index];
                let expected =
                    if results.items[index].state == "completed" && item.action != "extra" {
                        item.source.as_ref()
                    } else {
                        expected_dest.get(path).copied()
                    };
                let Some(expected) = expected else {
                    return Err(format!("目标出现计划外条目：{path}"));
                };
                if !same_content(node, expected) {
                    return Err(format!("目标内容或类型变化：{path}"));
                }
            }
            for (index, item) in plan.items.iter().enumerate() {
                let exists = destination.contains_key(&item.path);
                let completed = results.items[index].state == "completed";
                let expected = if item.action == "extra" && completed {
                    false
                } else {
                    item.destination.is_some() || completed
                };
                if exists != expected {
                    return Err(format!("目标存在状态变化：{}", item.path));
                }
            }
        } else {
            // Rescan complete remaining roots. New children never join this plan.
            let mut actual = BTreeMap::new();
            for root in &plan.roots {
                if self.protocol.lstat_optional(root)?.is_some() {
                    for (rel, node) in self.scan_remote(root)? {
                        actual.insert(
                            if rel.is_empty() {
                                root.clone()
                            } else {
                                format!("{root}/{rel}")
                            },
                            node,
                        );
                    }
                }
            }
            for (path, node) in &actual {
                let index = plan
                    .items
                    .iter()
                    .position(|i| i.path == *path)
                    .ok_or_else(|| format!("出现计划外条目：{path}"))?;
                if results.items[index].state == "completed"
                    || !same_node(
                        node,
                        plan.items[index]
                            .destination
                            .as_ref()
                            .ok_or("删除基线缺失")?,
                    )
                {
                    return Err(format!("删除目标在预览后已改变：{path}"));
                }
            }
            for (index, item) in plan.items.iter().enumerate() {
                if (results.items[index].state != "completed") != actual.contains_key(&item.path) {
                    return Err(format!("删除目标存在状态改变：{}", item.path));
                }
            }
        }
        Ok(())
    }
    fn execute_plan(
        &mut self,
        context: &Context,
        plan: &Plan,
        grant: Option<&Grant>,
        accept_cleanup: bool,
    ) -> Result<Value, String> {
        let claim = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(plan_path(context, &plan.id, "claim")?)
            .map_err(fail)?;
        claim
            .try_lock()
            .map_err(|_| "此维护计划正在其他执行者中运行")?;
        if !capacity(context)?.entries.iter().any(|allocation| {
            allocation.id == plan.id
                && allocation.cleanup.is_none()
                && allocation.creation.is_none()
        }) {
            return Err("此计划已进入本地清理事务，请刷新列表并完成清理".into());
        }
        let mut results = load_results(context, plan)?;
        if results.state == "completed" {
            return Ok(summary(plan, &results));
        }
        if plan.items.iter().any(|i| i.action == "extra") && !accept_cleanup {
            return Err("须在完整预览中明确接受本计划的目标多余项清理".into());
        }
        self.preflight_plan(plan, &results, grant)?;
        results.state = "running".into();
        save_results(context, &mut results, None)?;
        let mut failed = false;
        let mut cleanup_started = false;
        for index in execution_order(plan) {
            let item = &plan.items[index];
            if results.items[index].state == "completed" {
                continue;
            }
            if let Err(error) = self.maintenance_check() {
                results.state = "cancelled".into();
                save_results(context, &mut results, None)?;
                return Ok(json!({"plan":summary(plan,&results),"message":error}));
            }
            if item.action == "extra" && failed {
                break;
            }
            if item.action == "extra" && !cleanup_started {
                if plan.items.iter().enumerate().any(|(index, item)| {
                    item.action != "extra" && results.items[index].state != "completed"
                }) {
                    return Err("复制阶段尚未全部确认完成，目标清理已阻止".into());
                }
                // Recheck the complete source and every published target before
                // the first destructive cleanup request can be dispatched.
                if let Err(error) = self.preflight_plan(plan, &results, grant) {
                    results.state = "partial".into();
                    save_results(context, &mut results, None)?;
                    return Ok(
                        json!({"plan":summary(plan,&results),"message":format!("清理保护已触发：{error}")}),
                    );
                }
                cleanup_started = true;
            }
            if item.action == "same" {
                results.items[index].state = "completed".into();
                save_results(context, &mut results, Some(index))?;
                continue;
            }
            let kind = if plan.kind == "delete" {
                "recursiveDelete"
            } else if plan.kind == "mirrorupload" {
                "mirrorUpload"
            } else {
                "mirrorDownload"
            };
            let remote = if plan.kind == "delete" {
                item.path.clone()
            } else if item.path.is_empty() {
                plan.remote.clone()
            } else {
                format!("{}/{}", plan.remote, item.path)
            };
            let local_path = grant.map(|g| g.label.join(&item.path).display().to_string());
            let (source, destination) = if plan.kind == "delete" {
                (Some(remote.clone()), None)
            } else if plan.kind == "mirrorupload" {
                (
                    if item.action == "extra" {
                        None
                    } else {
                        local_path
                    },
                    Some(remote.clone()),
                )
            } else {
                (
                    if item.action == "extra" {
                        None
                    } else {
                        Some(remote.clone())
                    },
                    local_path,
                )
            };
            let mut ticket = context.begin(kind, None, Some(&plan.id), source, destination)?;
            if let Some(path) = results.items[index].temporary.as_ref() {
                if !results
                    .residuals
                    .iter()
                    .any(|residual| residual.index == index && residual.path == *path)
                {
                    let residual = Residual {
                        index,
                        path: path.clone(),
                    };
                    results.pending_residual = Some(residual.clone());
                    results.residuals.push(residual);
                }
            }
            results.items[index] = ItemResult {
                state: "intent".into(),
                message: "已持久记录本项派发意图；若进程中断须人工核实".into(),
                temporary: None,
            };
            save_results(context, &mut results, Some(index))?;
            let action = (|| -> Result<(), String> {
                ticket.phase("mutationIntent", None)?;
                if plan.kind == "delete" || item.action == "extra" {
                    if plan.kind == "mirrordownload" {
                        let grant = grant.ok_or("本地授权缺失")?;
                        let expected = item.destination.as_ref().ok_or("目标基线缺失")?;
                        let current = self.local_node(grant, &item.path, true)?;
                        if !same_node(&current, expected) {
                            return Err("本地清理目标在执行前已改变".into());
                        }
                        grant
                            .remove_verified(
                                &item.path,
                                current.local.as_ref().ok_or("本地身份缺失")?,
                                current.kind == "directory",
                            )
                            .map_err(fail)?;
                    } else {
                        let expected = item.destination.as_ref().ok_or("目标基线缺失")?;
                        let current = self.remote_node(&remote, true)?;
                        if !same_node(&current, expected) {
                            return Err("清理目标在执行前已改变".into());
                        }
                        self.maintenance_check()?;
                        self.protocol.remove(&remote, current.kind == "directory")?;
                    }
                } else if item.source.as_ref().is_some_and(|n| n.kind == "directory") {
                    if item.action == "new" {
                        if plan.kind == "mirrorupload" {
                            tree::remote_parents(&mut self.protocol, &remote)?;
                            self.protocol.mkdir(&remote)?;
                        } else {
                            grant
                                .ok_or("本地授权缺失")?
                                .create_directory(&item.path)
                                .map_err(fail)?;
                        }
                    }
                } else {
                    self.copy_mirror_item(
                        plan,
                        item,
                        &remote,
                        grant.ok_or("本地授权缺失")?,
                        &mut ticket,
                        &mut results.items[index],
                    )?;
                }
                Ok(())
            })();
            let state = match &action {
                Ok(()) => "completed",
                Err(error) if self.protocol.broken || error.contains("可靠记录") => "uncertain",
                Err(_) => "failed",
            };
            results.items[index].state = state.into();
            results.items[index].message = action
                .as_ref()
                .err()
                .map(|error| error.chars().take(2048).collect())
                .unwrap_or_else(|| "已确认完成".into());
            if let Err(error) = ticket.finish(
                state,
                &results.items[index].message,
                results.items[index].temporary.clone(),
            ) {
                results.items[index].state = "uncertain".into();
                results.items[index].message = error;
                failed = true;
            }
            if let Err(error) = save_results(context, &mut results, Some(index)) {
                self.job.cancel(crate::tool_jobs::EndReason::Failed, &error);
                return Err(error);
            }
            if action.is_err() || state == "uncertain" {
                failed = true;
                break;
            }
        }
        results.state = if results
            .items
            .iter()
            .any(|r| r.state == "uncertain" || r.state == "intent")
        {
            "uncertain"
        } else if failed {
            "partial"
        } else if results.items.iter().all(|r| r.state == "completed") {
            "completed"
        } else {
            "cancelled"
        }
        .into();
        save_results(context, &mut results, None)?;
        drop(claim);
        Ok(summary(plan, &results))
    }
    fn copy_mirror_item(
        &mut self,
        plan: &Plan,
        item: &Item,
        remote: &str,
        grant: &Grant,
        ticket: &mut Ticket,
        result: &mut ItemResult,
    ) -> Result<(), String> {
        let expected = item.source.as_ref().ok_or("源基线缺失")?;
        if plan.kind == "mirrorupload" {
            let current = self.local_node(grant, &item.path, true)?;
            if !same_node(&current, expected) {
                return Err("本地源基线变化".into());
            }
            let mut input = grant
                .file(&item.path, current.local.as_ref().ok_or("源身份缺失")?)
                .map_err(fail)?;
            let temporary = protocol::join(
                protocol::parent(remote),
                &format!(".suterm-mirror-{}.part", unique()),
            )?;
            result.temporary = Some(temporary.clone());
            ticket.phase("temporaryIntent", Some(temporary.clone()))?;
            let handle = self.protocol.open_verified_part(&temporary)?;
            let copied = (|| {
                let mut offset = 0;
                let mut hash = Sha256::new();
                let mut block = [0; protocol::CHUNK];
                loop {
                    self.maintenance_check()?;
                    let count = input.read(&mut block).map_err(fail)?;
                    if count == 0 {
                        break;
                    }
                    hash.update(&block[..count]);
                    self.protocol.write(&handle, offset, &block[..count])?;
                    offset += count as u64;
                }
                if Some(format!("{:x}", hash.finalize())) != expected.sha {
                    return Err("本地源在复制期间已改变".into());
                }
                grant
                    .file_unchanged(&item.path, current.local.as_ref().unwrap())
                    .map_err(fail)?;
                let mut hash = Sha256::new();
                let mut read = 0;
                loop {
                    self.maintenance_check()?;
                    let bytes = self.protocol.read(&handle, read)?;
                    if bytes.is_empty() {
                        break;
                    }
                    read += bytes.len() as u64;
                    hash.update(&bytes);
                }
                if read != offset || Some(format!("{:x}", hash.finalize())) != expected.sha {
                    return Err("上传临时对象完整回读失败".into());
                }
                if let Some(mode) = item.destination.as_ref().and_then(|n| n.permissions) {
                    self.protocol.fchmod(&handle, mode)?;
                    if self
                        .protocol
                        .fstat(&handle)?
                        .get_permissions()
                        .map(|p| p.bits() & 0o7777)
                        != Some(mode & 0o7777)
                    {
                        return Err("权限保留回读失败".into());
                    }
                }
                Ok(())
            })();
            let closed = tree::close_handle(&mut self.protocol, handle);
            copied.and(closed)?;
            self.verify_mirror_destination(item, remote, grant, true)?;
            ticket.phase("publishIntent", Some(temporary.clone()))?;
            self.maintenance_check()?;
            self.protocol
                .rename(&temporary, remote, item.action == "update", true)?;
            if item.action != "update" {
                ticket.published(Some(temporary.clone()))?;
                self.protocol.remove(&temporary, false)?;
            }
            result.temporary = None;
        } else {
            let current = self.remote_node(remote, true)?;
            if !same_node(&current, expected) {
                return Err("远端源基线变化".into());
            }
            let (mut output, mut temporary) = grant
                .temporary_recorded_mode(&item.path, item.action == "update", |path| {
                    ticket
                        .phase("temporaryIntent", Some(path.into()))
                        .map_err(io::Error::other)
                })
                .map_err(fail)?;
            result.temporary = Some(temporary.residual());
            let handle = self.protocol.open(remote, false)?;
            let copied = (|| {
                let mut hash = Sha256::new();
                let mut offset = 0;
                loop {
                    self.maintenance_check()?;
                    let bytes = self.protocol.read(&handle, offset)?;
                    if bytes.is_empty() {
                        break;
                    }
                    output.write_all(&bytes).map_err(fail)?;
                    hash.update(&bytes);
                    offset += bytes.len() as u64;
                }
                if Some(format!("{:x}", hash.finalize())) != expected.sha {
                    return Err("下载源完整SHA发生变化".into());
                }
                output.sync_all().map_err(fail)?;
                output.seek(SeekFrom::Start(0)).map_err(fail)?;
                let mut hash = Sha256::new();
                let mut block = [0; protocol::CHUNK];
                loop {
                    self.maintenance_check()?;
                    let count = output.read(&mut block).map_err(fail)?;
                    if count == 0 {
                        break;
                    }
                    hash.update(&block[..count]);
                }
                if Some(format!("{:x}", hash.finalize())) != expected.sha {
                    return Err("本地临时对象完整回读失败".into());
                }
                Ok(())
            })();
            let closed = tree::close_handle(&mut self.protocol, handle);
            if let Err(error) = copied.and(closed) {
                result.temporary = Some(temporary.keep());
                return Err(error);
            }
            if let Err(error) = self.verify_mirror_destination(item, remote, grant, false) {
                result.temporary = Some(temporary.keep());
                return Err(error);
            }
            ticket.phase("publishIntent", result.temporary.clone())?;
            self.maintenance_check()?;
            if let Err(error) = temporary.publish_mode(item.action == "update") {
                result.temporary = Some(temporary.keep());
                return Err(fail(error));
            }
            result.temporary = None;
        }
        Ok(())
    }
    fn verify_mirror_destination(
        &mut self,
        item: &Item,
        remote: &str,
        grant: &Grant,
        upload: bool,
    ) -> Result<(), String> {
        if let Some(expected) = &item.destination {
            let actual = if upload {
                self.remote_node(remote, true)?
            } else {
                self.local_node(grant, &item.path, true)?
            };
            if !same_node(&actual, expected) {
                return Err("目标在复制期间已改变，已保留临时对象".into());
            }
        } else if upload {
            tree::remote_parents(&mut self.protocol, remote)?;
            if self.protocol.lstat_optional(remote)?.is_some() {
                return Err("目标在计划后出现，已保留临时对象".into());
            }
        } else {
            match grant.metadata(&item.path) {
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Ok(_) => return Err("本地目标在计划后出现".into()),
                Err(error) => return Err(fail(error)),
            }
        }
        Ok(())
    }
}
fn same_content(a: &Node, b: &Node) -> bool {
    a.kind == b.kind && (a.kind != "file" || a.sha.is_some() && a.sha == b.sha)
}
fn same_node(a: &Node, b: &Node) -> bool {
    if !same_content(a, b) {
        return false;
    }
    if a.kind == "directory" {
        return a.local.as_ref().map(Stamp::identity) == b.local.as_ref().map(Stamp::identity)
            && a.permissions == b.permissions;
    }
    a.local == b.local
        && a.size == b.size
        && a.modified == b.modified
        && a.permissions == b.permissions
}

#[tauri::command]
pub async fn sftp_maintenance_plans(
    window: tauri::WebviewWindow,
    state: State<'_, ToolJobs>,
    plan_id: Option<String>,
    cursor: usize,
    extras_only: Option<bool>,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("本地维护资料由主窗口持有".into());
    }
    let store = state.journal()?;
    tauri::async_runtime::spawn_blocking(move || {
        local_plans(
            &store,
            plan_id.as_deref(),
            cursor,
            extras_only.unwrap_or(false),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn sftp_maintenance_forget(
    window: tauri::WebviewWindow,
    state: State<'_, ToolJobs>,
    plan_id: String,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("本地维护资料由主窗口持有".into());
    }
    let store = state.journal()?;
    tauri::async_runtime::spawn_blocking(move || forget_plan(&store, &plan_id, |_| Ok(())))
        .await
        .map_err(|error| error.to_string())?
}
#[tauri::command]
pub async fn sftp_maintenance_request(
    app: tauri::AppHandle,
    state: State<'_, ToolJobs>,
    job_id: String,
    request: Request,
) -> Result<Value, String> {
    let control = state.sftp_control(&job_id)?;
    control.check()?;
    {
        let _submission = control
            .submission
            .lock()
            .map_err(|_| "维护请求状态不可用")?;
        control
            .maintenance_busy
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .map_err(|_| "此连接已有维护请求，请等待结果")?;
        control
            .maintenance_cancelled
            .store(false, Ordering::Release);
    }
    struct Busy(Arc<Control>);
    impl Drop for Busy {
        fn drop(&mut self) {
            self.0.maintenance_busy.store(false, Ordering::Release);
        }
    }
    let busy = Busy(control.clone());
    let dialog = crate::native_sftp_window::file_dialog(&app);
    tauri::async_runtime::spawn_blocking(move || {
        let _busy = busy;
        let picker = match &request {
            Request::PlanMirror { .. } => true,
            Request::Execute { plan_id, .. } => {
                load_plan(&control.journal()?, plan_id)?.kind != "delete"
            }
            _ => false,
        };
        let grant = if picker {
            let path = dialog
                .set_title("重新授权本次镜像的准确本地根目录")
                .pick_folder()
                .ok_or("已取消本地目录选择，目标未修改")?;
            Some(Grant::open(path).map_err(fail)?)
        } else {
            None
        };
        selected_control(&control)?;
        let (reply, received) = mpsc::sync_channel(1);
        control.send(Command::Maintenance(Envelope {
            request,
            grant,
            reply,
        }))?;
        received
            .recv()
            .map_err(|_| "连接已结束，请核实维护历史和已记录路径")?
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn sftp_maintenance_cancel(state: State<'_, ToolJobs>, job_id: String) -> Result<(), String> {
    let control = state.sftp_control(&job_id)?;
    let _submission = control
        .submission
        .lock()
        .map_err(|_| "维护请求状态不可用")?;
    control.maintenance_cancelled.store(true, Ordering::Release);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encodings_roundtrip_without_newline_or_bom_changes() {
        for bytes in [
            b"\xef\xbb\xbfhello\r\n\xe4\xb8\xad\n".to_vec(),
            vec![0xff, 0xfe, 0x2d, 0x4e, 13, 0, 10, 0],
            vec![0xfe, 0xff, 0x4e, 0x2d, 0, 10],
            b"plain\r\nlast\r".to_vec(),
        ] {
            let (text, encoding, bom) = decode(&bytes).unwrap();
            assert_eq!(encode(&text, &encoding, bom).unwrap(), bytes);
        }
    }
    #[test]
    fn reading_may_change_atime_but_stable_remote_fields_must_match() {
        use openssh_sftp_client_lowlevel::Permissions;
        use openssh_sftp_protocol::file_attrs::UnixTimeStamp;
        let time = |value| UnixTimeStamp::from_raw(value).unwrap();
        let mut before = protocol::Attrs::new();
        before.set_size(12);
        before.set_id(1000, 1000);
        before.set_permissions(Permissions::READ_BY_OWNER);
        before.set_time(time(1), time(2));
        let mut after = before.clone();
        after.set_time(time(1000), time(2));
        assert!(stable_remote_attrs(&before, &after));
        after.set_time(time(1000), time(3));
        assert!(!stable_remote_attrs(&before, &after));
        after = before.clone();
        after.set_size(13);
        assert!(!stable_remote_attrs(&before, &after));
        after = before.clone();
        after.set_id(1001, 1000);
        assert!(!stable_remote_attrs(&before, &after));
        after = before.clone();
        after.set_permissions(Permissions::WRITE_BY_OWNER);
        assert!(!stable_remote_attrs(&before, &after));
    }
    #[test]
    fn invalid_text_is_rejected() {
        assert!(decode(&[0xff]).is_err());
        assert!(decode(&[0xff, 0xfe, 0]).is_err());
        assert!(decode(&[0xfe, 0xff, 0xd8, 0]).is_err());
        assert!(encode("\0", "utf8", false).is_err());
        assert!(encode("x", "utf16le", false).is_err());
    }
    #[test]
    fn roots_are_specific_and_normalized() {
        for path in ["/", "relative", "/a/../b", "/a//b", "/a/"] {
            assert!(concrete(path).is_err());
        }
        assert!(concrete("/中文/a\\b").is_ok());
    }
    #[test]
    fn maximum_text_budget_applies_after_encoding() {
        assert!(encode(&"x".repeat(TEXT_LIMIT), "utf8", false).is_ok());
        assert!(encode(&"x".repeat(TEXT_LIMIT), "utf8", true).is_err());
        assert!(encode(&"中".repeat(TEXT_LIMIT / 2), "utf16be", true).is_err());
    }
    fn sample(context: &Context) -> Plan {
        Plan {
            version: 1,
            id: "maintenance-test".into(),
            kind: "delete".into(),
            target: context.target.clone(),
            remote: String::new(),
            roots: vec!["/root/file".into()],
            local_label: None,
            local_identity: None,
            issues: Vec::new(),
            items: vec![Item {
                path: "/root/file".into(),
                action: "delete".into(),
                source: None,
                destination: Some(Node {
                    kind: "file".into(),
                    size: Some(1),
                    modified: Some(1),
                    permissions: Some(0o644),
                    sha: Some("a".repeat(64)),
                    local: None,
                }),
            }],
        }
    }
    fn initial(context: &Context, plan: &Plan) -> Results {
        persist_plan(context, plan).unwrap()
    }
    #[test]
    fn unknown_plan_kind_action_and_generation_are_readonly_failures() {
        let context = Control::default().journal().unwrap();
        let plan = sample(&context);
        initial(&context, &plan);
        for change in ["kind", "action", "generation"] {
            let mut changed = plan.clone();
            match change {
                "kind" => changed.kind = "future-kind".into(),
                "action" => changed.items[0].action = "future-action".into(),
                _ => changed.target.config_revision = Some("future-config".into()),
            }
            let path = plan_path(&context, &plan.id, "plan.json").unwrap();
            durable(&path, &changed, false).unwrap();
            let bytes = fs::read(&path).unwrap();
            assert!(load_plan(&context, &plan.id).is_err());
            assert_eq!(fs::read(&path).unwrap(), bytes);
        }
    }
    #[test]
    fn unknown_results_and_partial_log_tail_preserve_original_evidence() {
        let context = Control::default().journal().unwrap();
        let plan = sample(&context);
        let mut results = initial(&context, &plan);
        results.items[0].state = "future-state".into();
        durable(
            &plan_path(&context, &plan.id, "results.json").unwrap(),
            &results,
            false,
        )
        .unwrap();
        assert!(load_results(&context, &plan).is_err());
        results.items[0].state = "pending".into();
        durable(
            &plan_path(&context, &plan.id, "results.json").unwrap(),
            &results,
            false,
        )
        .unwrap();
        results.items[0].state = "intent".into();
        save_results(&context, &mut results, Some(0)).unwrap();
        let path = plan_path(&context, &plan.id, "results.jsonl").unwrap();
        let mut log = fs::OpenOptions::new().append(true).open(&path).unwrap();
        log.write_all(b"{\"version\":").unwrap();
        log.sync_all().unwrap();
        let original = fs::read(&path).unwrap();
        assert!(load_results(&context, &plan)
            .err()
            .unwrap()
            .contains("末尾不完整"));
        assert_eq!(fs::read(&path).unwrap(), original);
    }
    #[test]
    fn picker_cancellation_remains_set_before_actor_submission() {
        let control = Control::default();
        let receiver = control.receiver.lock().unwrap().take().unwrap();
        control
            .maintenance_cancelled
            .store(false, Ordering::Release);
        control.maintenance_cancelled.store(true, Ordering::Release);
        assert!(selected_control(&control).is_err());
        assert!(receiver.try_recv().is_err());
    }
    #[test]
    fn execution_phases_ignore_persisted_item_order() {
        let context = Control::default().journal().unwrap();
        let mut plan = sample(&context);
        plan.kind = "mirrorupload".into();
        plan.items = vec![
            Item {
                path: "extra".into(),
                action: "extra".into(),
                source: None,
                destination: None,
            },
            Item {
                path: "a/file".into(),
                action: "new".into(),
                source: None,
                destination: None,
            },
            Item {
                path: "a".into(),
                action: "new".into(),
                source: None,
                destination: None,
            },
            Item {
                path: "extra/child".into(),
                action: "extra".into(),
                source: None,
                destination: None,
            },
        ];
        assert_eq!(execution_order(&plan), vec![2, 1, 3, 0]);
        plan.kind = "delete".into();
        assert_eq!(execution_order(&plan), vec![1, 3, 2, 0]);
    }
    #[test]
    fn result_log_writes_only_changed_item_even_with_twenty_thousand_items() {
        let context = Control::default().journal().unwrap();
        let mut plan = sample(&context);
        plan.items = (0..20_000)
            .map(|index| {
                let mut item = plan.items[0].clone();
                if index == 0 {
                    item.destination.as_mut().unwrap().kind = "directory".into();
                    item.destination.as_mut().unwrap().sha = None;
                } else {
                    item.path = format!("/root/file/{index}");
                }
                item
            })
            .collect();
        let mut results = initial(&context, &plan);
        let base = plan_path(&context, &plan.id, "results.json").unwrap();
        let before = fs::read(&base).unwrap();
        results.items[19_999].state = "intent".into();
        save_results(&context, &mut results, Some(19_999)).unwrap();
        results.items[19_999].state = "completed".into();
        save_results(&context, &mut results, Some(19_999)).unwrap();
        assert!(
            fs::metadata(plan_path(&context, &plan.id, "results.jsonl").unwrap())
                .unwrap()
                .len()
                < 1024
        );
        assert_eq!(fs::read(base).unwrap(), before);
    }
    #[test]
    fn offline_preview_cleanup_releases_budget_and_keeps_independent_history() {
        let context = Control::default().journal().unwrap();
        let mut ticket = context
            .begin("chmod", None, None, Some("/original/evidence".into()), None)
            .unwrap();
        ticket
            .finish("completed", "independent audit", None)
            .unwrap();
        let before = context.store.page(0, false).unwrap().records.len();
        for index in 0..2 {
            let mut plan = sample(&context);
            plan.id = format!("offline-plan-{index}");
            initial(&context, &plan);
            let list = local_plans(&context.store, None, 0, false).unwrap();
            assert_eq!(list["plans"].as_array().unwrap().len(), 1);
            assert_eq!(list["plans"][0]["removable"], true);
            forget_plan(&context.store, &plan.id, |_| Ok(())).unwrap();
            assert!(capacity(&context).unwrap().entries.is_empty());
            for suffix in ["plan.json", "results.json", "results.jsonl", "claim"] {
                assert!(!plan_path(&context, &plan.id, suffix).unwrap().exists());
            }
        }
        assert_eq!(context.store.page(0, false).unwrap().records.len(), before);
    }
    #[test]
    fn failed_plan_sealing_is_visible_offline_and_releases_reserved_capacity() {
        let context = Control::default().journal().unwrap();
        let plan = sample(&context);
        reserve_plan(&context, &plan, 4096, 1024 * 1024).unwrap();
        fs::write(
            plan_path(&context, &plan.id, "plan.json").unwrap(),
            b"partial-plan",
        )
        .unwrap();
        let list = local_plans(&context.store, None, 0, false).unwrap();
        assert_eq!(list["plans"][0]["state"], "preparing");
        assert!(capacity(&context).unwrap().entries[0].creation.is_some());
        forget_plan(&context.store, &plan.id, |_| Ok(())).unwrap();
        assert!(capacity(&context).unwrap().entries.is_empty());
    }
    #[test]
    fn cleanup_intent_retries_after_plan_file_was_removed_without_releasing_budget_early() {
        let context = Control::default().journal().unwrap();
        let plan = sample(&context);
        initial(&context, &plan);
        let reserved = capacity(&context).unwrap().entries[0].reserved;
        assert!(
            forget_plan(&context.store, &plan.id, |index| if index == 0 {
                Err("synthetic cleanup failure".into())
            } else {
                Ok(())
            })
            .is_err()
        );
        assert!(!plan_path(&context, &plan.id, "plan.json").unwrap().exists());
        let capacity = capacity(&context).unwrap();
        assert_eq!(capacity.entries[0].reserved, reserved);
        assert!(capacity.entries[0].cleanup.is_some());
        let list = local_plans(&context.store, None, 0, false).unwrap();
        assert_eq!(list["plans"][0]["state"], "cleanupPending");
        forget_plan(&context.store, &plan.id, |_| Ok(())).unwrap();
        assert!(super::capacity(&context).unwrap().entries.is_empty());
        assert_eq!(
            forget_plan(&context.store, &plan.id, |_| Ok(())).unwrap()["removed"],
            true
        );
    }
    #[test]
    fn cleanup_refuses_claimed_unknown_and_residual_materials() {
        let context = Control::default().journal().unwrap();
        let plan = sample(&context);
        let mut results = initial(&context, &plan);
        let claim = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(plan_path(&context, &plan.id, "claim").unwrap())
            .unwrap();
        claim.try_lock().unwrap();
        assert!(forget_plan(&context.store, &plan.id, |_| Ok(())).is_err());
        drop(claim);
        for state in ["running", "uncertain", "partial"] {
            results.state = state.into();
            results.items[0].state = "intent".into();
            save_results(&context, &mut results, Some(0)).unwrap();
            assert!(forget_plan(&context.store, &plan.id, |_| Ok(())).is_err());
            assert!(plan_path(&context, &plan.id, "plan.json").unwrap().exists());
            assert!(capacity(&context).unwrap().entries[0].cleanup.is_none());
        }
        results.state = "completed".into();
        results.items[0].state = "completed".into();
        save_results(&context, &mut results, Some(0)).unwrap();
        assert!(removable(&results));
        results.residuals.push(Residual {
            index: 0,
            path: "evidence".into(),
        });
        assert!(!removable(&results));
    }
    #[test]
    fn offline_plan_list_obeys_byte_budget_and_exact_cursor() {
        let context = Control::default().journal().unwrap();
        for index in 0..33 {
            let mut plan = sample(&context);
            plan.id = format!("page-plan-{index}");
            let path = format!("/{}", "x".repeat(15_000));
            plan.roots = vec![path.clone()];
            plan.items[0].path = path;
            initial(&context, &plan);
        }
        let mut cursor = 0;
        let mut count = 0;
        loop {
            let page = local_plans(&context.store, None, cursor, false).unwrap();
            let entries = page["plans"].as_array().unwrap();
            assert!(entries.len() <= 32);
            assert!(serde_json::to_vec(&page).unwrap().len() < 240 * 1024);
            count += entries.len();
            if let Some(next) = page["next"].as_u64() {
                assert!(next as usize > cursor);
                cursor = next as usize;
            } else {
                break;
            }
        }
        assert_eq!(count, 33);
    }
}
