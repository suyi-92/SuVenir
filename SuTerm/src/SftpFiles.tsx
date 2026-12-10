import { NativeDialog as Dialog, useNativeWindows } from "./native-windows";
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type DragEvent, type FormEvent } from "react";
import { Badge, Button, Checkbox, ContextMenu, Dialog as EmbeddedDialog, DropdownMenu, IconButton, type ContextMenuItem, type DialogHandle, Notice, Progress, SelectField, TextField } from "@sukit/primitives";
import { invoke as invokeNative } from "@tauri-apps/api/core";
import { Maximize2, Minimize2 } from "lucide-react";
import { hostPickerOptions, type Host } from "./hosts";
import { sameSftpHostConfig, sftpEndpointText } from "./sftp-target";
import { isDesktop } from "./ssh";
import { directoryAt, displayRemote, remoteJoin, remoteParent, sftpActive, sftpBatchActive, sftpBatchUnverified, sftpBatchUsesSlot, sftpConnected, sftpTaskActive, SftpFilesManager, type SftpBatch, type SftpConnection,  type SftpTask } from "./sftp-files";
import "./sftp-files.css";
import {useToolPresentation} from './use-tool-presentation';
import { fileTransferSummary, type ToolRequest } from "./tool-workflow";
import { parseSftpHistoryPage, parseSftpRecoveryPage, parseSftpTreeRecoveryPage, parseSftpTreeRecoveryEntries, sftpTreeRecoveryAvailable, sftpTreeRecoveryCanContinue, type SftpTreeRecoveryRecord, type SftpTreeRecoveryPage, type SftpTreeRecoveryEntriesPage, sftpHistoryConnection, sftpHistoryKinds, sftpHistoryNeedsAttention, sftpHistoryRemotePath, sftpHistoryTargetText, sftpRecoveryAvailable, sftpRecoveryCanContinue, sftpRecoveryConnectionEligible, sftpRecoveryConflictTarget, type SftpHistoryPage, type SftpHistoryPathField, type SftpHistoryRecord, type SftpRecoveryPage, type SftpRecoveryRecord } from "./sftp-history";
import { emptyRecoveryRead, recoveryReadForQuery, recoveryReadMessage, RecoveryReadChannel, type RecoveryReadState } from "./sftp-recovery-read";
import { sftpPhaseLabel, type SftpPhaseProgress } from "./sftp-phase-progress";
import { sftpRecoveryOwnedHere, sftpTreeRecoveryOwnedHere } from "./sftp-history";
import { ToolSidebar } from "./ToolSidebar";
import { NativeSftpSurface } from "./NativeSftpSurface";
import { SftpExplorer, type ExplorerEntry, type ExplorerPosition } from "./SftpExplorer";
import { SftpPathBar } from "./SftpPathBar";
import { SftpBookmarks } from "./SftpBookmarks";
import { LocalSftpWorkspace, useSftpLocalWorkspace } from "./LocalSftpWorkspace";
import { completeRemotePath, remoteBookmarkKey } from "./sftp-path-navigation";
import { sftpBytes as bytes, sftpEntryKinds as kinds } from "./sftp-display";
import { shellDirectoryBinding, validShellDirectory, type ShellDirectorySource } from "./shell-cwd";
import { useSftpMaintenance } from "./SftpMaintenance";
import { useSftpDrop, type DropTarget } from "./use-sftp-drop";

export type SftpFilesPort = Omit<Pick<SftpFilesManager, "getSnapshot" | "subscribe" | "start" | "disconnect" | "list" | "mutate" | "upload" | "download" | "pause" | "recover" | "uploadDirectories" | "downloadTree" | "recoverBatch" | "pauseBatch" | "cancelBatch" | "acknowledgeBatch" | "showBatchEntries" | "cancelTask" | "retry" | "saveAs">, "start"> & { start: (host: Host, commonKeyPath: string | null) => string | void } & Partial<Pick<SftpFilesManager, "copyRemote" | "setTransferLimit" | "dropUpload" | "downloadWorkspace" | "maintenance" | "cancelMaintenance" | "maintenancePlans" | "maintenancePlanPage" | "forgetMaintenance" | "openEditor" | "rebindEditor" | "editorDocuments">>;
export type SftpInvoke = <T = unknown>(command: string, args?: Record<string, unknown>) => Promise<T>;

// Application-owned slots survive closing, reopening and remounting the dialog.
const recoveryReads = new RecoveryReadChannel<SftpRecoveryPage>();
const treeRecoveryReads = new RecoveryReadChannel<SftpTreeRecoveryPage>();
const treeEntryReads = new RecoveryReadChannel<SftpTreeRecoveryEntriesPage>();
const reading = (value: RecoveryReadState<unknown>) => value.status === "loading" || value.status === "waiting";
function RecoveryReadStatus({ label, state }: { label: string; state: RecoveryReadState<unknown> }) {
  const waiting = state.status === "waiting", exhausted = state.status === "exhausted";
  return <div className="sftp-read-status" role="status" aria-label={`${label}读取状态`}>
    <Badge tone={state.fresh ? "positive" : "neutral"}>{state.fresh ? "已更新" : "尚未更新"}</Badge>
    <span>{state.readAt === null ? "尚无成功读取结果" : <>上次读取：<time dateTime={new Date(state.readAt).toISOString()}>{new Date(state.readAt).toLocaleString("zh-CN", { hour12: false })}</time></>}</span>
    {state.status === "loading" && <span>正在读取{label}…</span>}
    {waiting && <span>恢复资料正在更新或被占用，正在等待更新。</span>}
    {exhausted && <span>暂未读到最新资料，自动等待已结束，请稍后刷新。</span>}
    {!state.fresh && state.data !== null && <span>显示上次成功内容；更新前不能恢复、从头传输或放弃资格。</span>}
    {(state.status === "error" || exhausted) && <span>此页尚未更新。</span>}
  </div>;
}
function PhaseProgress({ progress, paused = false }: { progress: SftpPhaseProgress; paused?: boolean }) {
  const waiting = progress.stage === "saving" || progress.stage === "publishing";
  return <div className="sftp-phase-progress" role="group" aria-label="当前阶段进度">
    <p role="status">{paused ? "已暂停 · 阶段：" : "正在"}{sftpPhaseLabel(progress)}{waiting ? "，等待结果" : ""}</p>
    {progress.path !== null && <div className="sftp-current-path sk-scroll" role="region" aria-label="阶段当前路径" tabIndex={0}><p className="sftp-path">{displayRemote(progress.path)}</p></div>}
    {!waiting && <p>本阶段已处理 {bytes(progress.done)} / {bytes(progress.total)}{progress.checksDone !== null ? ` · 已检查 ${progress.checksDone} / ${progress.checksTotal ?? "未知"} 项（含差异或无法核实项）` : ""}</p>}
    <Progress label={`${paused ? "已暂停：" : ""}${sftpPhaseLabel(progress)}`} value={waiting || progress.total === null || progress.total === 0 ? null : progress.done / progress.total * 100} description="仅表示本阶段处理量，阶段结束不代表任务已完成；传输量单独统计。" />
  </div>;
}

const taskStates: Record<string, string> = { active: "活动中", preparing: "准备中", blocked: "预检存在差异", baselining: "正在建立基线", preflighting: "正在整批预检", scanning: "正在扫描", queued: "排队", verifying: "正在完整校验", transferring: "传输中", completing: "正在完成", completed: "已完成", partial: "部分失败", skipped: "已跳过", cancelled: "已取消", failed: "失败", uncertain: "结果未确定", interrupted: "已中断", paused: "已暂停", abandoned: "已放弃恢复", superseded: "已创建后续尝试" };
const historyPhases: Record<string, string> = { accepted: "已接受", temporaryIntent: "准备创建临时文件", transferring: "传输中", publishIntent: "准备发布目标", mutationIntent: "准备执行文件操作", cleanupIntent: "准备清理临时文件", terminal: "已记录最终结果" };
const treePhases: Record<string, string> = { scanning: "扫描目录", baseline: "完整读取并建立源基线", baselining: "完整读取并建立源基线", preflight: "整批只读预检", preflighting: "整批只读预检", transferring: "传输中", publishing: "确认发布结果", blocked: "整批预检存在差异", publishIntent: "等待发布结果", mkdirIntent: "等待目录创建结果", terminal: "已保存最终状态" };
type Confirmation = { kind: "mkdir" | "rename" | "delete" | "link" | "disconnect" | "retry-name" | "overwrite"; jobId: string; host: Host; endpoint: string; path: string; names: string[]; entries?: ExplorerEntry[]; task?: SftpTask };
const fileOptionTitles = { path: "前往路径", sort: "目录排序", connection: "连接选项", rate: "复制阶段限速" };
const workspaceDragType = "application/x-suterm-file-workspace";
type LocalScope = { grantId: string; revision: number };
type WorkspaceDrag = { jobId: string; path: string; requestId: string; local: LocalScope } & (
  { direction: "upload"; names: string[]; offered?: DropTarget } |
  { direction: "download"; entries: ExplorerEntry[] }
);
type CopyDestination = { jobId: string; root: string; revision: string; directory: string; label: string; branch?: { entry: ExplorerEntry; revision: string } };
function downloadable(items: ExplorerEntry[]) {
  return items.length > 0 && items.length <= 64 && items.every(item => item.kind === "directory" || item.kind === "file");
}
function connectionStatus(connection: SftpConnection | undefined, authenticating: boolean): {
  text: string; tone: "neutral" | "accent" | "positive" | "danger"; detail?: string;
} {
  if (!connection) return { text: "未连接", tone: "neutral" };
  const { job } = connection;
  if (connection.finalizing) return { text: "收集结果", tone: "accent", detail: "正在收集最终结果" };
  if (job?.status === "cancelling") return { text: connection.ready ? "正在断开" : "正在取消", tone: "accent" };
  if (job?.result?.reason === "timedOut") return { text: "连接超时", tone: "danger" };
  if (job?.error || job?.result?.reason === "failed" || !job && connection.error) {
    return { text: connection.ready ? "连接中断" : "连接失败", tone: "danger" };
  }
  if (job?.status === "finished") {
    return { text: job.result?.reason === "cancelled" && !connection.ready ? "已取消" : "已断开", tone: "neutral" };
  }
  if (sftpConnected(connection)) return { text: "已连接", tone: "positive" };
  return { text: authenticating ? "等待认证" : "正在连接", tone: "accent" };
}

function sftpConnectionErrors(connection?: SftpConnection): string[] {
  const result = connection?.job?.result;
  return [...new Set([
    connection?.job?.error,
    !connection?.job ? connection?.error : undefined,
    result?.reason === "failed" || result?.reason === "timedOut" ? result.message : undefined,
  ].filter((message): message is string => !!message))];
}

const defaultExternalBusyJobs: readonly string[] = [];

export const SftpFiles = memo(function SftpFiles({ open, onOpenChange, hosts, manager,request,blocked=false,onPresented=()=>{},onModalChange,presentation="sidebar",invokePort=invokeNative,externalBusyJobs=defaultExternalBusyJobs,interactionBlocked=false,terminalDirectory,reconnectControl,activeSessionId,authenticatingJobIds, expanded=false, onExpandChange }: {
  open: boolean; onOpenChange: (open: boolean) => void; hosts: readonly Host[]; manager: SftpFilesPort;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;onModalChange?:(open:boolean)=>void;
  terminalDirectory?: ShellDirectorySource;
  activeSessionId?: string;
  authenticatingJobIds?: ReadonlySet<string>;
  expanded?: boolean;
  onExpandChange?(expanded: boolean): void;
  reconnectControl?: import("./SharedRecovery").ToolReconnectControl;
  presentation?: "sidebar" | "window"; invokePort?: SftpInvoke; externalBusyJobs?: readonly string[]; interactionBlocked?: boolean;
}) {
  const invoke = invokePort;
  const nativeSurface = presentation === "window";
  const Surface = nativeSurface ? NativeSftpSurface : ToolSidebar;
  const hostPicker = useRef<HTMLDivElement>(null);
  const pendingConnectionDetails = useRef<string | undefined>(undefined);
  const windows = useNativeWindows();
  const connections = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const [hostId, setHostId] = useState("");
  const [view, setView] = useState<"files" | "queue" | "history" | "recoveries">("files");
  const workspaceFiles = !nativeSurface && expanded && view === "files";
  const [workspaceQueueOpen, setWorkspaceQueueOpen] = useState(true);
  const [localWorkspaceOpen, setLocalWorkspaceOpen] = useState(false);
  const [uploadDirectory, setUploadDirectory] = useState<{ scope: string; entry: ExplorerEntry } | null>(null);
  const [remoteSelection, setRemoteSelection] = useState<{ scope: string; entries: ExplorerEntry[] } | null>(null);
  const workspaceDrag = useRef<WorkspaceDrag | null>(null);
  const [workspaceDrop, setWorkspaceDrop] = useState<{ direction: "upload" | "download"; path: string } | null>(null);
  const [copyChoice, setCopyChoice] = useState<{ jobId: string; entries: ExplorerEntry[]; destinations: CopyDestination[]; destination: string } | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ jobId: string; message: string } | null>(null);
  const [copyRunning, setCopyRunning] = useState(false);
  const [localBookmarkHint, setLocalBookmarkHint] = useState<{ jobId: string; label: string } | null>(null);
  const [dropResult, setDropResult] = useState<{ job: string; message: string } | null>(null);
  const queueOnly = view === "queue";
  const [pathDraft, setPathDraft] = useState("");
  const [inlinePathDraft, setInlinePathDraft] = useState<{ scope: string; value: string } | null>(null);
  const [followShell, setFollowShell] = useState<string | null>(null);
  const lastFollowPath = useRef("");
  const [hidden, setHidden] = useState(false);
  const [treeRecoverable, setTreeRecoverable] = useState(true);
  const [sort, setSort] = useState("name-asc");
  const [options, setOptions] = useState<keyof typeof fileOptionTitles | null>(null);
  const [rateDraft, setRateDraft] = useState("0");
  const [rateError, setRateError] = useState<{ jobId: string; message: string } | null>(null);
  const [properties, setProperties] = useState<ExplorerEntry | null>(null);
  const [propertiesIntent, setPropertiesIntent] = useState(0);
  const treeRef = useRef<HTMLDivElement>(null);
  const propertiesDialog = useRef<DialogHandle>(null);
  const [batchChoice, setBatchChoice] = useState<{jobId: string; path: string; entries?: ExplorerEntry[]} | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [name, setName] = useState("");
  const [busyJobs, setBusyJobs] = useState<ReadonlySet<string>>(() => new Set());
  const [error, setError] = useState<{ hostId: string; message: string } | null>(null);
  const historyVisible = view === "history";
  const [historyQuery, setHistoryQuery] = useState({ cursors: [0], attentionOnly: false, revision: 0 });
  const [historyPage, setHistoryPage] = useState<SftpHistoryPage | null>(null);
  const [historyIssues, setHistoryIssues] = useState<string[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState("");
  const [historyFeedback, setHistoryFeedback] = useState("");
  const [historyConfirmation, setHistoryConfirmation] = useState<SftpHistoryRecord | null>(null);
  const [historyConfirmationIntent, setHistoryConfirmationIntent] = useState(0);
  const [historyAcknowledging, setHistoryAcknowledging] = useState(false);
  const [historyLocation, setHistoryLocation] = useState<{ jobId: string; path: string } | null>(null);
  const recoveriesVisible = view === "recoveries";
  const [recoveryQuery, setRecoveryQuery] = useState({ cursors: [0], revision: 0 });
  const [recoveryRead, setRecoveryRead] = useState(emptyRecoveryRead<SftpRecoveryPage>);
  const [recoveryAction, setRecoveryAction] = useState<{ record: SftpRecoveryRecord; kind: "resume" | "restart" | "abandon" } | null>(null);
  const [recoveryJobId, setRecoveryJobId] = useState("");
  const [recoveryOverwrite, setRecoveryOverwrite] = useState(false);
  const [recoveryOverwriteTarget, setRecoveryOverwriteTarget] = useState<string | null>(null);
  const [recoveryAcknowledged, setRecoveryAcknowledged] = useState(false);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryFeedback, setRecoveryFeedback] = useState("");
  const [treeRecoveryQuery, setTreeRecoveryQuery] = useState({ cursors: [0], revision: 0 });
  const [treeRecoveryRead, setTreeRecoveryRead] = useState(emptyRecoveryRead<SftpTreeRecoveryPage>);
  const [treeEntriesQuery, setTreeEntriesQuery] = useState<{ id: string; cursors: number[]; differences: boolean; revision: number } | null>(null);
  const [treeEntriesRead, setTreeEntriesRead] = useState(emptyRecoveryRead<SftpTreeRecoveryEntriesPage>);
  const [treeRecoveryAction, setTreeRecoveryAction] = useState<{ record: SftpTreeRecoveryRecord; abandon: boolean } | null>(null);
  const [treeRecoveryJobId, setTreeRecoveryJobId] = useState("");
  const [treeRecoveryAcknowledged, setTreeRecoveryAcknowledged] = useState(false);
  const [treeRecoveryBusy, setTreeRecoveryBusy] = useState(false);
  const [treeRecoveryFeedback, setTreeRecoveryFeedback] = useState("");
  const recoveryKey = `file:${recoveryQuery.cursors.at(-1)!}`;
  const treeRecoveryKey = `tree:${treeRecoveryQuery.cursors.at(-1)!}`;
  const treeEntriesKey = treeEntriesQuery ? JSON.stringify(["entries", treeEntriesQuery.id, treeEntriesQuery.cursors.at(-1)!, treeEntriesQuery.differences]) : "";
  const recoveryState = recoveryReadForQuery(recoveryRead, recoveryKey, recoveryQuery.revision);
  const treeRecoveryState = recoveryReadForQuery(treeRecoveryRead, treeRecoveryKey, treeRecoveryQuery.revision);
  const treeEntriesState = recoveryReadForQuery(treeEntriesRead, treeEntriesKey, treeEntriesQuery?.revision ?? -1);
  const recoveryPage = recoveryState.data, treeRecoveryPage = treeRecoveryState.data, treeEntriesPage = treeEntriesState.data;
  const treeEntriesVisible = !!treeEntriesQuery && !!treeRecoveryPage?.records.some(record => record.id === treeEntriesQuery.id);
  const recoveryLoading = reading(recoveryState), treeRecoveryLoading = reading(treeRecoveryState), treeEntriesLoading = reading(treeEntriesState);
  const recoveryFresh = open && recoveriesVisible && recoveryState.fresh, treeRecoveryFresh = open && recoveriesVisible && treeRecoveryState.fresh;
  const recoveryActionFresh = recoveryFresh && !!recoveryAction && recoveryPage?.records.includes(recoveryAction.record);
  const treeRecoveryActionFresh = treeRecoveryFresh && !!treeRecoveryAction && treeRecoveryPage?.records.includes(treeRecoveryAction.record);
  const recoveryError = recoveryState.status === "error" ? `恢复资料读取失败：${recoveryState.message}` : "";
  const treeRecoveryError = treeRecoveryState.status === "error" ? `目录恢复资料读取失败：${treeRecoveryState.message}` : "";
  const treeEntriesError = treeEntriesState.status === "error" ? `目录恢复明细读取失败：${treeEntriesState.message}` : "";
  const connection = connections.find(value => value.host.id === hostId);
  const transferSummaries = open && !nativeSurface ? connections.flatMap(file => {
    const summary = fileTransferSummary(file);
    const failedConnection = sftpConnectionErrors(file).length > 0;
    return summary || failedConnection ? [{ file, summary, failedConnection }] : [];
  }) : [];
  const positions = useRef(new Map<string, ExplorerPosition>());
  const explorationKey = JSON.stringify([connection?.jobId, connection?.path]);
  const remoteSelected = remoteSelection?.scope === explorationKey ? remoteSelection.entries : [];
  const selectedDirectory = remoteSelected.length === 1 && remoteSelected[0].kind === "directory" ? remoteSelected[0] : undefined;
  const scopedUploadDirectory = uploadDirectory?.scope === explorationKey ? uploadDirectory.entry : undefined;
  const rememberSelection = useCallback((entries: ExplorerEntry[]) => setRemoteSelection({ scope: explorationKey, entries }), [explorationKey]);
  const inlinePath = inlinePathDraft?.scope === explorationKey ? inlinePathDraft.value : null;
  useEffect(() => { setInlinePathDraft(null); }, [explorationKey]);
  const rememberPosition = useCallback((position: ExplorerPosition) => {
    positions.current.delete(explorationKey);
    positions.current.set(explorationKey, position);
    if (positions.current.size > 48) positions.current.delete(positions.current.keys().next().value!);
  }, [explorationKey]);
  const host = hosts.find(value => value.id === hostId);
  const hostChanged = !!connection && (!host || host.name !== connection.host.name || !sameSftpHostConfig(host, connection.host));
  const connected = sftpConnected(connection);
  const localWorkspaceAvailable = !nativeSurface && isDesktop() && connected;
  const localWorkspace = useSftpLocalWorkspace(open && localWorkspaceOpen && localWorkspaceAvailable ? connection!.jobId : "", invoke);
  const dualPanes = localWorkspaceAvailable && localWorkspaceOpen;
  const localDirectory = localWorkspace.directory;
  useEffect(() => {
    workspaceDrag.current = null;
    setWorkspaceDrop(null);
  }, [workspaceFiles, explorationKey, localDirectory?.grantId, localDirectory?.revision, open]);
  const bookmarkKey = !nativeSurface && connection ? remoteBookmarkKey(connection) : null;
  const optionsOpen = open && !blocked && !interactionBlocked && (options === "connection" ? !!connection : options !== null && connected);
  const canShowProperties = open && view === "files" && connected && !blocked && !interactionBlocked;
  const fileProperties = canShowProperties && properties?.jobId === connection?.jobId ? properties : null;
  useEffect(() => { if (!canShowProperties) setProperties(null); }, [canShowProperties]);
  useLayoutEffect(() => {
    if (fileProperties) propertiesDialog.current?.activate({ returnFocus: treeRef.current });
  }, [fileProperties, propertiesIntent]);
  const active = sftpActive(connection);
  const authenticating = !!connection && (!!connection.job?.prompts.length || !!authenticatingJobIds?.has(connection.jobId));
  const status = connectionStatus(connection, authenticating);
  const connectionErrors = sftpConnectionErrors(connection);
  const statusBadge = <Badge tone={connectionErrors.length ? "danger" : status.tone}>{status.text}</Badge>;
  const busyHere = !!connection && (busyJobs.has(connection.jobId) || externalBusyJobs.includes(connection.jobId));
  const validRate = /^\d+$/u.test(rateDraft) && Number(rateDraft) <= 256;
  const directorySourceKey = terminalDirectory ? shellDirectoryBinding(terminalDirectory) : "";
  const canUseShellDirectory = !!terminalDirectory && validShellDirectory(terminalDirectory.cwd) && connected
    && !hostChanged && connection?.host.id === terminalDirectory.hostId
    && connection.job?.transportId === terminalDirectory.transportId && connection.job?.epoch === terminalDirectory.epoch;
  useEffect(() => {
    if (followShell && (followShell !== `${directorySourceKey}:${connection?.jobId}` || !canUseShellDirectory)) {
      setFollowShell(null); lastFollowPath.current = "";
    }
  }, [followShell, directorySourceKey, connection?.jobId, canUseShellDirectory]);
  useEffect(() => {
    if (!followShell || !canUseShellDirectory || !terminalDirectory || !connection || connection.listing || busyHere || interactionBlocked || copyChoice || confirmation) return;
    const requestKey = `${followShell}:${terminalDirectory.cwd}`;
    if (lastFollowPath.current === requestKey) return;
    lastFollowPath.current = requestKey;
    if (connection.path === terminalDirectory.cwd) return;
    try { manager.list(connection.jobId, terminalDirectory.cwd); }
    catch (reason) { setFollowShell(null); fail(reason); }
  }, [followShell, canUseShellDirectory, terminalDirectory?.cwd, connection?.listing, connection?.jobId, busyHere, interactionBlocked, copyChoice, confirmation]);
  const busyConfirmation = !!confirmation && (busyJobs.has(confirmation.jobId) || externalBusyJobs.includes(confirmation.jobId));
  const currentTasks = connection?.tasks ?? [];
  const working = currentTasks.filter(sftpTaskActive);
  const queueStatus = connection?.pauseState === "paused" ? "普通文件队列已暂停"
    : connection?.pauseState === "pausing" ? "普通文件队列正在暂停"
    : working.length ? "普通文件队列运行中" : "普通文件队列空闲";
  const batchWorking = !!connection?.batchStarting || sftpBatchActive(connection?.batch);
  const showQueue = queueOnly || workspaceFiles && workspaceQueueOpen;
  const batchSlotsFull = connections.filter(sftpBatchUsesSlot).length >= 16;
  const batchBlocked = batchSlotsFull || connection?.batchStarting || batchWorking || sftpBatchUnverified(connection?.batch) || sftpBatchUnverified(connection?.previousBatch) || !!connection && connection.pauseState !== "running";
  const recoveryConnections = recoveryAction ? connections.filter(value => sftpRecoveryConnectionEligible(recoveryAction.record.target, value, hosts)) : [];
  const treeRecoveryConnections = treeRecoveryAction ? connections.filter(value => sftpRecoveryConnectionEligible(treeRecoveryAction.record.target, value, hosts) && !sftpBatchUsesSlot(value) && value.pauseState === "running") : [];
  const maintenance = useSftpMaintenance({ manager, connection, ready: connected && !busyHere && !batchWorking, blocked: interactionBlocked, refresh: (job, parents) => { for (const path of new Set(parents)) refreshParent(job, path); } });
  const paneTransferAllowed = !!connection && open && dualPanes && connected && !hostChanged &&
    connection.pauseState === "running" && connection.directoryValid && !connection.listing && !localWorkspace.busy &&
    !blocked && !interactionBlocked && !busyHere && !confirmation && !maintenance.modal && !batchChoice && !copyChoice;
  const dropScope = open && presentation === "sidebar" && view === "files" && connected && connection
    && !hostChanged && !blocked && !interactionBlocked && !busyHere && !confirmation && !maintenance.modal && !batchChoice && !copyChoice
    ? JSON.stringify([connection.jobId, connection.path, activeSessionId]) : null;
  const dropDirectory = useSftpDrop(presentation === "sidebar", dropScope, resolveDrop, (id, directory) => {
    const upload = manager.dropUpload?.bind(manager);
    if (!connection || !upload) return;
    const job = connection.jobId;
    setDropResult(null);
    void perform(job, async () => {
      const message = await upload(job, directory, id, treeRecoverable);
      setDropResult({ job, message });
    });
  }, fail);
  useEffect(()=>{onModalChange?.(!interactionBlocked&&(confirmation!==null||historyConfirmation!==null||recoveryAction!==null||treeRecoveryAction!==null||copyChoice!==null||maintenance.modal));},[confirmation,historyConfirmation,recoveryAction,treeRecoveryAction,copyChoice,maintenance.modal,onModalChange,interactionBlocked]);
  useEffect(() => {
    if (!interactionBlocked) return;
    // A main-window modal revokes idle child confirmations. An operation already
    // sent remains owned by its original job and can finish while its view waits.
    if (!busyConfirmation) setConfirmation(null);
    if (!historyAcknowledging) setHistoryConfirmation(null);
    if (!recoveryBusy) setRecoveryAction(null);
    if (!treeRecoveryBusy) setTreeRecoveryAction(null);
    setCopyChoice(null);
  }, [interactionBlocked, busyConfirmation, historyAcknowledging, recoveryBusy, treeRecoveryBusy]);
  const dialogRef=useToolPresentation(open,request,blocked||confirmation!==null||historyConfirmation!==null||recoveryAction!==null||treeRecoveryAction!==null||copyChoice!==null,value=>{
    if(value.history){setView("history");setHistoryPage(null);setHistoryQuery(query=>({cursors:[0],attentionOnly:false,revision:query.revision+1}));return;}
    if(value.jobId&&!connections.some(connection=>connection.jobId===value.jobId&&connection.host.id===value.hostId))return '此文件连接记录已释放或被重连替换，请重新查看后台记录。';
    if(value.hostId){
      if(!hosts.some(host=>host.id===value.hostId)&&!connections.some(connection=>connection.host.id===value.hostId))return '此主机已失效，请重新选择主机。';
      setHostId(value.hostId);setError(null);
      if (value.jobId) showTransfers(); else setView("files");
    } else if (!nativeSurface && !host && !connection) {
      const file = transferSummaries[0]?.file ?? connections.find(sftpActive);
      if (file) { setHostId(file.host.id); setError(null); }
    }
  },onPresented,value=>value.jobId&&!manager.getSnapshot().some(connection=>connection.jobId===value.jobId&&connection.host.id===value.hostId)?'此文件连接记录已释放或被重连替换，请重新查看后台记录。':value.hostId&&!hosts.some(host=>host.id===value.hostId)&&!manager.getSnapshot().some(connection=>connection.host.id===value.hostId)?'此主机已失效，请重新选择主机。':undefined);
  useEffect(() => { setPathDraft(connection?.path ?? ""); }, [hostId, connection?.path]);
  useEffect(() => {
    setOptions(pendingConnectionDetails.current && pendingConnectionDetails.current === connection?.jobId ? "connection" : null);
    pendingConnectionDetails.current = undefined;
    setBatchChoice(null); setProperties(null);
  }, [hostId, connection?.jobId]);
  useEffect(() => {
    if (!open) {
      // A later page belongs to the snapshot opened at cursor 0. Reopening
      // starts a new read instead of resuming that frozen snapshot.
      if (historyQuery.cursors.length > 1) {
        setHistoryPage(null);
        setHistoryQuery(query => ({ ...query, cursors: [0], revision: query.revision + 1 }));
      }
      return;
    }
    if (!isDesktop()) return;
    let current = true;
    setHistoryLoading(true); setHistoryError("");
    const cursor = historyQuery.cursors.at(-1)!;
    void invoke("sftp_history", { cursor, attentionOnly: historyQuery.attentionOnly }).then(value => {
      const page = parseSftpHistoryPage(value);
      if (page.next !== null && historyQuery.cursors.includes(page.next)) throw new Error("持久历史分页游标重复，请刷新历史。");
      if (current) { setHistoryPage(page); setHistoryIssues(page.issues); }
    }).catch(message => { if (current) setHistoryError(`持久历史读取失败：${String(message)}`); })
      .finally(() => { if (current) setHistoryLoading(false); });
    return () => { current = false; };
  }, [open, historyQuery]);

  useEffect(() => {
    if (!open) {
      if (recoveryQuery.cursors.length > 1) setRecoveryQuery(query => ({ cursors: [0], revision: query.revision + 1 }));
      return;
    }
    if (!recoveriesVisible || !isDesktop()) return;
    return recoveryReads.start(recoveryKey, async () => {
      const value = await invoke("sftp_recoveries", { cursor: recoveryQuery.cursors.at(-1)! });
      const page = parseSftpRecoveryPage(value);
      if (page.next !== null && recoveryQuery.cursors.includes(page.next)) throw new Error("可恢复传输分页游标重复，请刷新。");
      return page;
    }, setRecoveryRead, recoveryQuery.revision);
  }, [open, recoveriesVisible, recoveryQuery, recoveryKey]);

  useEffect(() => {
    if (!open) {
      if (treeRecoveryQuery.cursors.length > 1) setTreeRecoveryQuery(query => ({ cursors: [0], revision: query.revision + 1 }));
      return;
    }
    if (!recoveriesVisible || !isDesktop()) return;
    return treeRecoveryReads.start(treeRecoveryKey, async () => {
      const value = await invoke("sftp_tree_recoveries", { cursor: treeRecoveryQuery.cursors.at(-1)! });
      const page = parseSftpTreeRecoveryPage(value);
      if (page.next !== null && treeRecoveryQuery.cursors.includes(page.next)) throw new Error("目录恢复分页游标重复，请刷新。");
      return page;
    }, setTreeRecoveryRead, treeRecoveryQuery.revision);
  }, [open, recoveriesVisible, treeRecoveryQuery, treeRecoveryKey]);
  useEffect(() => {
    if (!open || !recoveriesVisible || !treeEntriesVisible || !treeEntriesQuery || !isDesktop()) return;
    const query = treeEntriesQuery, cursor = query.cursors.at(-1)!;
    return treeEntryReads.start(treeEntriesKey, async () => {
      const value = await invoke("sftp_tree_recovery_entries", { recoveryId: query.id, cursor, differences: query.differences });
      const page = parseSftpTreeRecoveryEntries(value, query.id, cursor, query.differences);
      if (page.next !== null && query.cursors.includes(page.next)) throw new Error("目录恢复明细游标重复，请刷新。");
      return page;
    }, setTreeEntriesRead, query.revision);
  }, [open, recoveriesVisible, treeEntriesVisible, treeEntriesQuery, treeEntriesKey]);
  function showTreeEntries(id: string, differences: boolean) {
    setTreeEntriesQuery(value => ({ id, differences, cursors: [0], revision: (value?.revision ?? 0) + 1 }));
  }
  function askTreeRecovery(record: SftpTreeRecoveryRecord, abandon: boolean) {
    if (!treeRecoveryFresh || !treeRecoveryPage?.records.includes(record)) return;
    setTreeRecoveryAction({ record, abandon }); setTreeRecoveryJobId(""); setTreeRecoveryAcknowledged(false); setTreeRecoveryFeedback("");
  }
  async function confirmTreeRecovery() {
    if (!treeRecoveryAction || !treeRecoveryActionFresh || treeRecoveryBusy || !treeRecoveryAcknowledged) return;
    const action = treeRecoveryAction;
    setTreeRecoveryBusy(true); setTreeRecoveryFeedback("");
    try {
      if (action.abandon) await invoke("sftp_tree_recovery_abandon", { recoveryId: action.record.id });
      else {
        if (!sftpTreeRecoveryCanContinue(action.record)) throw new Error("此目录恢复资格不可用，请刷新恢复资料。");
        const selected = manager.getSnapshot().find(value => value.jobId === treeRecoveryJobId && sftpRecoveryConnectionEligible(action.record.target, value, hosts) && !sftpBatchUsesSlot(value) && value.pauseState === "running");
        if (!selected) throw new Error("请重新选择原目标的已就绪且无活动目录批次的连接。");
        await manager.recoverBatch(selected.jobId, action.record.id);
        showTreeEntries(action.record.id, true);
      }
      setTreeRecoveryAction(null);
    } catch (message) { setTreeRecoveryAction(null); setTreeRecoveryFeedback(recoveryReadMessage(message)); }
    finally { setTreeRecoveryBusy(false); refreshRecoveries(); refreshHistory(); }
  }
  function refreshHistory() { setHistoryPage(null); setHistoryQuery(value => ({ ...value, cursors: [0], revision: value.revision + 1 })); }
  function refreshRecoveries() {
    setRecoveryQuery(value => ({ ...value, revision: value.revision + 1 }));
    setTreeRecoveryQuery(value => ({ ...value, revision: value.revision + 1 }));
    setTreeEntriesQuery(value => value ? { ...value, revision: value.revision + 1 } : null);
  }
  function askRecovery(record: SftpRecoveryRecord, kind: "resume" | "restart" | "abandon") {
    if (!recoveryFresh || !recoveryPage?.records.includes(record)) return;
    setRecoveryAction({ record, kind }); setRecoveryJobId(""); setRecoveryOverwrite(false); setRecoveryOverwriteTarget(null); setRecoveryAcknowledged(false); setRecoveryFeedback("");
  }
  async function confirmRecovery() {
    if (!recoveryAction || !recoveryActionFresh || recoveryBusy || !recoveryAcknowledged) return;
    const action = recoveryAction;
    setRecoveryBusy(true); setRecoveryFeedback("");
    try {
      if (action.kind === "abandon") await invoke("sftp_recovery_abandon", { recoveryId: action.record.id });
      else {
        const selected = manager.getSnapshot().find(value => value.jobId === recoveryJobId && sftpRecoveryConnectionEligible(action.record.target, value, hosts));
        if (!selected) throw new Error("请重新选择与原目标一致且已就绪的当前连接。");
        await manager.recover(selected.jobId, action.record.id, action.kind === "restart", recoveryOverwrite,
          action.record.direction === "download" && recoveryOverwrite ? recoveryOverwriteTarget : null);
      }
      setRecoveryAction(null); refreshRecoveries(); refreshHistory();
    } catch (message) {
      const conflict = action.record.direction === "download" ? sftpRecoveryConflictTarget(message) : null;
      if (conflict) { setRecoveryOverwriteTarget(conflict); setRecoveryOverwrite(false); setRecoveryAcknowledged(false); setRecoveryFeedback(""); }
      else {
        setRecoveryFeedback(recoveryReadMessage(message));
        if (message && typeof message === "object" && "code" in message && (message.code === "recordChanged" || message.code === "unavailable")) setRecoveryRead(value => ({ ...value, fresh: false, status: "idle" }));
      }
    }
    finally { setRecoveryBusy(false); }
  }
  async function copyHistory(label: string, value: string) {
    setHistoryFeedback("");
    try { await navigator.clipboard.writeText(value); setHistoryFeedback(`已复制${label}，保留原始字符。`); }
    catch (message) { setHistoryFeedback(`复制失败，请从记录中核对原始值：${String(message)}`); }
  }
  async function acknowledgeHistory() {
    if (!historyConfirmation || historyAcknowledging) return;
    const id = historyConfirmation.id;
    setHistoryAcknowledging(true); setHistoryFeedback("");
    try {
      await invoke("sftp_history_acknowledge", { id });
      setHistoryPage(value => value ? { ...value, records: value.records.map(record => record.id === id ? { ...record, acknowledged: true } : record) } : value);
      setHistoryConfirmation(null); setHistoryFeedback("已标记人工核实/处理，原结果记录继续保留。"); refreshHistory();
    } catch (message) { setHistoryFeedback(`人工核实标记失败：${String(message)}`); }
    finally { setHistoryAcknowledging(false); }
  }
  function locateHistory(record: SftpHistoryRecord, field: SftpHistoryPathField) {
    const path = sftpHistoryRemotePath(record, field);
    const match = sftpHistoryConnection(record.target, manager.getSnapshot(), hosts);
    if (!path || !match.connection) { setHistoryFeedback(match.reason || "此路径不能作为精确远端路径定位，请复制后人工核实。"); return; }
    try {
      const parent = remoteParent(path);
      manager.list(match.connection.jobId, parent);
      setHostId(match.connection.host.id); setView("files"); setHidden(true); setError(null);
      setHistoryLocation({ jobId: match.connection.jobId, path: parent });
    } catch (message) { setHistoryFeedback(`定位失败：${String(message)}`); }
  }

  function fail(message: unknown) { setError({ hostId, message: String(message) }); }
  function start() {
    if (!host) return;
    setError(null);
    try {
      const key = host.auth === "common" ? localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null : null;
      if (host.auth === "common" && !key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
      manager.start(host, key);
    } catch (message) { fail(message); }
  }
  function stopFollowing() { lastFollowPath.current = ""; setFollowShell(null); }
  function toggleFollowing() {
    if (!canUseShellDirectory || !connection) return;
    if (followShell) stopFollowing();
    else {
      setUploadDirectory(null);
      lastFollowPath.current = "";
      setFollowShell(directorySourceKey + ":" + connection.jobId);
    }
  }
  function showTransfers() {
    if (expanded && !nativeSurface) {
      setView("files"); setWorkspaceQueueOpen(true);
    } else setView("queue");
  }
  function navigate(path: string) {
    if (!connection) return;
    stopFollowing(); setUploadDirectory(null); setError(null);
    try { manager.list(connection.jobId, path); } catch (message) { fail(message); }
  }
  function ask(kind: Confirmation["kind"], names: string[] = [], task?: SftpTask, path = connection?.path ?? "", entries?: ExplorerEntry[]) {
    if (!connection) return;
    setName(kind === "rename" ? names[0] : kind === "retry-name" ? task?.name ?? "" : "");
    setError(null); setConfirmation({ kind, jobId: connection.jobId, host: connection.host, endpoint: sftpEndpointText(connection.host, connection.job?.effectiveConfig), path, names, task, entries });
  }
  function markBusy(jobId: string, value: boolean) {
    setBusyJobs(current => { const next = new Set(current); if (value) next.add(jobId); else next.delete(jobId); return next; });
  }
  async function perform(jobId: string, action: () => Promise<void>, picker = false) {
    const target = connections.find(value => value.jobId === jobId);
    markBusy(jobId, true); setError(null);
    try { if (picker) await windows.withPicker(undefined, action); else await action(); }
    catch (message) { setError({ hostId: target?.host.id ?? hostId, message: String(message) }); }
    finally { markBusy(jobId, false); }
  }
  async function confirm(event: FormEvent) {
    event.preventDefault(); const value = confirmation; if (!value || busyConfirmation) return;
    markBusy(value.jobId, true); setError(null);
    try {
      if (value.entries && !currentEntries(value.entries)) throw new Error("目录或连接已变化，请重新选择项目。");
      if (value.kind === "disconnect") manager.disconnect(value.jobId);
      else if (value.kind === "link") manager.list(value.jobId, value.entries![0].path);
      else if (value.kind === "mkdir") await manager.mutate(value.jobId, { type: "mkdir", path: remoteJoin(value.path, name) });
      else if (value.kind === "rename") await manager.mutate(value.jobId, { type: "rename", path: value.entries![0].path, target: remoteJoin(value.entries![0].parent, name) });
      else if (value.kind === "delete") {
        try { for (const entry of value.entries!) await manager.mutate(value.jobId, { type: "remove", path: entry.path }); }
        finally { for (const parent of new Set(value.entries!.map(entry => entry.parent))) refreshParent(value.jobId, parent); }
      } else if (value.task) await manager.retry(value.jobId, value.task.id, value.kind === "retry-name" ? name : null, value.kind === "overwrite");
      if (value.kind === "mkdir" || value.kind === "rename") refreshParent(value.jobId, value.path);
      setConfirmation(null);
    } catch (message) { setError({ hostId: value.host.id, message: String(message) }); }
    finally { markBusy(value.jobId, false); }
  }
  function refreshParent(jobId: string, path: string) {
    const latest = manager.getSnapshot().find(value => value.jobId === jobId);
    if (latest && sftpConnected(latest) && directoryAt(latest, path)) manager.list(jobId, path, false, undefined, path !== latest.path);
  }
  function listDirectory(path: string, more = false) {
    if (!connection) return;
    try { manager.list(connection.jobId, path, more, more ? directoryAt(connection, path)?.requestId : undefined, path !== connection.path); }
    catch (reason) { fail(reason); }
  }
  function currentEntries(items: ExplorerEntry[]) {
    const latest = manager.getSnapshot().find(value => value.jobId === connection?.jobId);
    if (!latest || !sftpConnected(latest)) return false;
    return items.every(entry => {
      for (let path = entry.parent; path !== latest.path; path = remoteParent(path)) {
        if (path === "/") return false;
        const parent = directoryAt(latest, remoteParent(path));
        if (!parent?.directoryValid || parent.listing || !parent.entries.some(item => item.kind === "directory" && remoteJoin(parent.path, item.name) === path)) return false;
      }
      const parent = directoryAt(latest, entry.parent);
      return entry.jobId === latest.jobId && parent?.directoryValid && !parent.listing && parent.requestId === entry.requestId
        && parent.entries.some(item => item.name === entry.name && item.kind === entry.kind);
    });
  }
  function verifiedRoot(jobId: string, path: string, requestId: string) {
    const latest = manager.getSnapshot().find(value => value.jobId === jobId);
    return latest && sftpConnected(latest) && latest.path === path && latest.requestId === requestId
      && latest.directoryValid && !latest.listing && latest.path.startsWith("/") ? latest : null;
  }
  function selectUploadDirectory(entry: ExplorerEntry) {
    if (!paneTransferAllowed || entry.kind !== "directory" || !currentEntries([entry])) return fail("远端目录已更新，请重新选择。");
    stopFollowing(); setUploadDirectory({ scope: explorationKey, entry }); setError(null);
  }
  function uploadWorkspace(names: string[]) {
    const latest = connection && verifiedRoot(connection.jobId, connection.path, connection.requestId);
    if (!paneTransferAllowed || !latest || latest.pauseState !== "running" || !localDirectory ||
      scopedUploadDirectory && !currentEntries([scopedUploadDirectory])) return fail("远端目录已更新，请重新选择上传目标。");
    void perform(latest.jobId, () => localWorkspace.upload(names, scopedUploadDirectory?.path ?? latest.path));
  }
  function downloadWorkspace(items: ExplorerEntry[], local: LocalScope) {
    const latest = connection && verifiedRoot(connection.jobId, connection.path, connection.requestId);
    if (!paneTransferAllowed || !latest || latest.pauseState !== "running" || batchBlocked || !manager.downloadWorkspace ||
      !downloadable(items) || !currentEntries(items) || localDirectory?.grantId !== local.grantId || localDirectory.revision !== local.revision) {
      return fail("文件列表或本地目录已更新，请重新选择。");
    }
    void perform(latest.jobId, () => manager.downloadWorkspace!(latest.jobId, items.map(item => item.path), local.grantId, local.revision, treeRecoverable));
  }
  function startWorkspaceDrag(event: DragEvent, data: { direction: "upload"; names: string[] } | { direction: "download"; entries: ExplorerEntry[] }) {
    if (!workspaceFiles || !paneTransferAllowed || !connection || !localDirectory ||
      data.direction === "download" && (batchBlocked || !manager.downloadWorkspace || !downloadable(data.entries) || !currentEntries(data.entries))) {
      event.preventDefault(); return;
    }
    workspaceDrag.current = { jobId: connection.jobId, path: connection.path, requestId: connection.requestId,
      local: { grantId: localDirectory.grantId, revision: localDirectory.revision }, ...data };
    event.dataTransfer.effectAllowed = "copy";
    event.dataTransfer.setData(workspaceDragType, "1");
  }
  function clearWorkspaceDrag() {
    workspaceDrag.current = null; setWorkspaceDrop(null);
  }
  function handleWorkspaceDrop(event: DragEvent, direction: "upload" | "download", dropped: boolean) {
    const drag = workspaceDrag.current;
    if (!event.dataTransfer.types.includes(workspaceDragType) || drag?.direction !== direction) return;
    if (!workspaceFiles || !paneTransferAllowed || connection?.jobId !== drag.jobId ||
      !verifiedRoot(drag.jobId, drag.path, drag.requestId) ||
      localDirectory?.grantId !== drag.local.grantId || localDirectory.revision !== drag.local.revision) {
      if (dropped) clearWorkspaceDrag();
      return;
    }
    if (drag.direction === "download") {
      if (batchBlocked || !currentEntries(drag.entries)) { if (dropped) clearWorkspaceDrag(); return; }
      event.preventDefault(); event.dataTransfer.dropEffect = "copy";
      if (dropped) { clearWorkspaceDrag(); downloadWorkspace(drag.entries, drag.local); }
      else if (workspaceDrop?.direction !== direction) setWorkspaceDrop({ direction, path: localDirectory.pathLabel });
      return;
    }
    const element = event.target;
    const target = element instanceof Element ? resolveDrop(element)
      ?? (element.closest("[data-sftp-tree]") && !element.closest("[data-row-index]") ? { directory: drag.path, revision: drag.requestId } : null) : null;
    if (!target) {
      drag.offered = undefined; setWorkspaceDrop(null);
      if (dropped) clearWorkspaceDrag();
      return;
    }
    event.preventDefault(); event.dataTransfer.dropEffect = "copy";
    if (dropped) {
      clearWorkspaceDrag();
      if (drag.offered?.directory === target.directory && drag.offered.revision === target.revision) {
        void perform(drag.jobId, () => localWorkspace.upload(drag.names, target.directory));
      }
    } else {
      drag.offered = target;
      if (workspaceDrop?.path !== target.directory || workspaceDrop.direction !== direction) setWorkspaceDrop({ direction, path: target.directory });
    }
  }
  function leaveWorkspacePane(event: DragEvent) {
    if (!workspaceDrag.current || event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
    if (workspaceDrag.current.direction === "upload") workspaceDrag.current.offered = undefined;
    setWorkspaceDrop(null);
  }
  function copyDirectories(items: ExplorerEntry[]): CopyDestination[] {
    if (!manager.copyRemote || !items.length || items.length > 64 || items.some(item => item.kind !== "file")) return [];
    const available = (file: SftpConnection) => {
      const saved = hosts.find(value => value.id === file.host.id);
      return file.hardlink && !file.listing && file.directoryValid && file.path.startsWith("/") && sftpConnected(file) && !!saved &&
        sameSftpHostConfig(saved, file.host) && file.pauseState === "running" && !busyJobs.has(file.jobId) && !externalBusyJobs.includes(file.jobId);
    };
    return connections.flatMap(file => {
      if (!available(file)) return [];
      const base = { jobId: file.jobId, root: file.path, revision: file.requestId };
      const endpoint = displayRemote(sftpEndpointText(file.host, file.job?.effectiveConfig));
      const label = (directory: string) => `${displayRemote(file.host.name)} · ${endpoint} · ${displayRemote(directory)}`;
      const destinations: CopyDestination[] = [{ ...base, directory: file.path, label: label(file.path) }];
      if (file.jobId === connection?.jobId) {
        for (const child of file.directories ?? []) {
          if (!child.directoryValid || child.listing || child.path === file.path) continue;
          const parent = directoryAt(file, remoteParent(child.path));
          const entry = parent?.entries.find(value => value.kind === "directory" && remoteJoin(parent.path, value.name) === child.path);
          if (!entry || !parent) continue;
          const candidate = { ...entry, path: child.path, parent: parent.path, jobId: file.jobId, requestId: parent.requestId };
          if (currentEntries([candidate])) destinations.push({ ...base, directory: child.path, label: label(child.path),
            branch: { entry: candidate, revision: child.requestId } });
        }
      }
      return destinations.filter(target => !items.some(item => item.jobId === file.jobId && item.parent === target.directory));
    });
  }
  function chooseRemoteCopy(items: ExplorerEntry[]) {
    if (!connection || !currentEntries(items) || hostChanged || copyRunning) return fail("远端文件已更新，请重新选择。");
    const destinations = copyDirectories(items);
    if (!destinations.length) return fail("请先展开另一远端目录，或在另一台已连接主机上打开目标目录。");
    setCopyFeedback(null); setCopyChoice({ jobId: connection.jobId, entries: items, destinations, destination: "" });
  }
  async function submitRemoteCopy() {
    const choice = copyChoice;
    const dest = choice?.destinations[Number(choice.destination) - 1];
    const target = dest && verifiedRoot(dest.jobId, dest.root, dest.revision);
    const branch = target && dest?.branch ? directoryAt(target, dest.directory) : undefined;
    if (!choice || !dest || copyRunning || interactionBlocked || !open) return;
    setCopyChoice(null);
    if (!target || !target.hardlink || target.pauseState !== "running" || busyJobs.has(dest.jobId) || externalBusyJobs.includes(dest.jobId)
      || connection?.jobId !== choice.jobId || hostChanged || !currentEntries(choice.entries)
      || dest.branch && (!branch?.directoryValid || branch.listing || branch.requestId !== dest.branch.revision || !currentEntries([dest.branch.entry]))
      || !hosts.some(value => value.id === target.host.id && sameSftpHostConfig(value, target.host))) {
      return fail("源文件或目标目录已更新，请重新选择。");
    }
    const sourceHost = connection.host.id;
    setCopyRunning(true); setError(null);
    setCopyFeedback({ jobId: choice.jobId, message: `正在复制远端文件 · ${dest.label}` });
    try {
      await manager.copyRemote!(choice.jobId, choice.entries.map(item => item.path), dest.directory, dest.jobId === choice.jobId ? undefined : dest.jobId);
      setCopyFeedback({ jobId: choice.jobId, message: `远端复制已加入传输队列 · ${dest.label}` });
    } catch (reason) {
      setCopyFeedback(null); setError({ hostId: sourceHost, message: String(reason) });
    } finally { setCopyRunning(false); }
  }
  function openEntry(entry: ExplorerEntry) {
    if (!currentEntries([entry])) return fail("目录已变化，请重新选择项目。");
    if (entry.kind === "file") maintenance.editText(entry.path);
    if (entry.kind === "symlink") ask("link", [entry.name], undefined, entry.parent, [entry]);
  }
  function resolveDrop(element: Element): DropTarget | null {
    if (!element.closest("#sftp-panel") || !connection) return null;
    const latest = manager.getSnapshot().find(value => value.jobId === connection.jobId);
    if (!latest || !sftpConnected(latest) || latest.path !== connection.path || !latest.directoryValid || latest.listing) return null;
    if (element.closest("[data-sftp-root]")) return { directory: latest.path, revision: latest.requestId };
    const row = element.closest<HTMLElement>("[data-sftp-tree] [data-row-index]");
    if (!row) return null;
    const { dropParent, dropName, dropKind, dropRevision, emptyDir } = row.dataset;
    if (emptyDir) {
      const dir = directoryAt(latest, emptyDir);
      if (emptyDir !== latest.path) {
        const parent = remoteParent(emptyDir);
        const listed = directoryAt(latest, parent);
        const child = listed?.entries.find(item => item.kind === "directory" && remoteJoin(parent, item.name) === emptyDir);
        if (!listed || !child || !currentEntries([{ ...child, parent, path: emptyDir, jobId: latest.jobId, requestId: listed.requestId }])) return null;
      }
      return dir?.directoryValid && !dir.listing ? { directory: emptyDir, revision: dir.requestId } : null;
    }
    if (!dropParent || !dropName || !dropKind || !dropRevision) return null;
    const entry = directoryAt(latest, dropParent)?.entries.find(item => item.name === dropName && item.kind === dropKind);
    const path = remoteJoin(dropParent, dropName);
    if (!entry || !currentEntries([{ ...entry, path, parent: dropParent, jobId: latest.jobId, requestId: dropRevision }])) return null;
    return { directory: dropKind === "directory" ? path : dropParent, revision: dropRevision };
  }
  function entryMenu(items: ExplorerEntry[], directory: string): ContextMenuItem[] {
    const actions: ContextMenuItem[] = [];
    if (!connection || busyHere || !connected) return actions;
    const job = connection.jobId, single = items.length === 1 ? items[0] : undefined;
    const action = (id: string, label: string, performAction: () => void) => actions.push({ id, label, onSelect: () => {
      if (!currentEntries(items) || !items.length && !directoryAt(manager.getSnapshot().find(value => value.jobId === job)!, directory)?.directoryValid || manager.getSnapshot().find(value => value.host.id === hostId)?.jobId !== job) return fail("文件列表已更新，请重新选择。");
      performAction();
    } });
    if (single?.kind === "file" && maintenance.available && manager.openEditor) action("edit","内置文本编辑",() => openEntry(single));
    if (single?.kind === "symlink") action("link","进入符号链接",() => openEntry(single));
    if ((!items.length && directoryAt(connection, directory)?.directoryValid || single?.kind === "directory")) {
      action("upload","上传文件",() => void perform(job, () => manager.upload(job, directory), true));
      if (single && paneTransferAllowed) action("set-upload-target", "设为上传目标", () => selectUploadDirectory(single));
      if (!batchBlocked) action("upload-directory","上传目录",() => setBatchChoice({ jobId: job, path: directory }));
      action("mkdir","新建目录",() => ask("mkdir", [], undefined, directory, items));
      if (single && maintenance.available) action("mirror","单向镜像…",() => maintenance.mirror(directory));
    }
    if (items.length) {
      if (downloadable(items)) {
        const tree = items.some(item => item.kind === "directory");
        if (!tree || !batchBlocked) action("download",tree ? "下载所选文件及目录" : "下载所选文件", () => tree
          ? setBatchChoice({ jobId: job, path: directory, entries: items })
          : void perform(job, () => manager.download(job, items.map(item => item.path)), true));
        if (localDirectory && manager.downloadWorkspace && paneTransferAllowed && !batchBlocked) {
          action("download-workspace", "下载到当前本地目录", () => downloadWorkspace(items, localDirectory));
        }
        if (!nativeSurface && manager.copyRemote && !copyRunning && !hostChanged && connection.pauseState === "running"
          && items.every(item => item.kind === "file")) action("copy-remote", "复制到远端目录…", () => chooseRemoteCopy(items));
      }
      action("copy","复制路径",() => { void perform(job, async () => { await navigator.clipboard.writeText(items.map(item => item.path).join("\n")); }); });
      if (single) action("rename","重命名",() => ask("rename", [single.name], undefined, single.parent, items));
      action("remove","删除所选条目",() => ask("delete", items.map(item => item.path), undefined, directory, items));
      if (maintenance.available && items.every(item => ["directory","file"].includes(item.kind)))
        action("permissions","修改POSIX权限",() => maintenance.permissions(items));
      if (maintenance.available && items.some(item => item.kind === "directory"))
        action("recursive","预览递归删除",() => maintenance.deletePlan(items.map(item => item.path)));
      if (single) action("properties","属性",() => { setProperties(single); setPropertiesIntent(n => n + 1); });
    }
    return actions;
  }
  function taskRow(task: SftpTask, archived = false) {
    const remoteCopy = task.remoteCopy;
    const retryable = !remoteCopy && !archived && connected && ["failed", "cancelled"].includes(task.state);
    const activeTask = !archived && sftpTaskActive(task);
    return <li key={`${archived ? "old" : "current"}-${task.id}`} className="sftp-task" aria-label={`${displayRemote(task.name)} ${taskStates[task.state] ?? task.state}`}>
      <div className="sftp-task-heading"><strong>{remoteCopy === "source" ? "远端复制 · 读取" : remoteCopy === "destination" ? "远端复制 · 写入" : task.direction === "upload" ? "↑ 上传" : "↓ 下载"} {displayRemote(task.name)}</strong>
        <Badge tone={task.state === "completed" ? "positive" : ["failed", "uncertain"].includes(task.state) ? "danger" : "neutral"}>{taskStates[task.state] ?? task.state}{archived ? " · 上次连接" : ""}</Badge></div>
      <p className="sftp-path">远端：{displayRemote(task.path)}</p>
      {!remoteCopy && task.destinationLabel && <p className="sftp-path">本地目标：{task.destinationLabel}</p>}
      <p>传输量：{bytes(task.bytes)} / {bytes(task.total)}{activeTask && task.state === "transferring" && connection?.pauseState === "running" ? ` · ${bytes(task.speed)}/s` : ""}</p>
      {activeTask && task.phaseProgress && PhaseProgress({progress: task.phaseProgress,paused: task.state === "paused"})}
      {activeTask && !task.phaseProgress && <Progress label={`${displayRemote(task.name)} 传输进度`} value={task.state === "verifying" ? null : task.total ? Math.min(99, task.bytes / task.total * 100) : null} description={task.state === "paused" ? "已暂停，等待手动继续。" : task.state === "completing" ? "正在关闭文件并确认发布，尚未完成" : task.state === "verifying" ? "正在校验文件内容，可能需要完整读取源文件；请等待校验结果" : undefined} />}
      {task.message && <p role="status">{task.message}</p>}
      {task.residual && <Notice tone="warning">临时文件可能残留，请核实后清理：<span className="sftp-path">{displayRemote(task.residual)}</span></Notice>}
      {task.state === "uncertain" && <Notice tone="warning">请刷新并人工核实实际结果；同名或同大小不能证明本次传输已完成。</Notice>}
      {activeTask && <p className="ssh-hint">{remoteCopy ? "取消此任务会停止本次远端复制。" : "取消此任务会放弃该任务的恢复资格；断开连接会保留可用恢复资料。"}</p>}
      {retryable && task.direction === "upload" && <p className="ssh-hint">重试会重新打开系统选择器，请重新选择本地源文件。</p>}
      {archived && <p className="ssh-hint">这是上次连接的任务记录。请在“继续中断的传输”读取独立恢复资料；没有恢复资料的任务需要重新选择文件。</p>}
      {!archived && task.state === "paused" && <p className="ssh-hint">{connected ? "普通文件队列已暂停；连接及文件句柄仍保留，请手动继续普通文件队列。" : "连接已结束；请在“继续中断的传输”重新选择当前连接及文件，不会自动连接或重传。"}</p>}
      <div className="sftp-actions">
        {activeTask && <Button size="sm" variant="secondary" disabled={!connected || busyHere} onClick={() => perform(connection!.jobId, () => manager.cancelTask(connection!.jobId, task.id))}>取消此任务</Button>}
        {retryable && <><Button size="sm" variant="secondary" disabled={busyHere} onClick={() => perform(connection!.jobId, () => manager.retry(connection!.jobId, task.id), task.direction === "upload")}>重试</Button>
          <Button size="sm" variant="ghost" disabled={busyHere} onClick={() => ask("retry-name", [], task)}>改名后重试</Button>
          <Button size="sm" variant="ghost" disabled={busyHere || task.direction === "upload" && !connection!.posixRename || task.direction === "download" && !task.destinationLabel} onClick={() => ask("overwrite", [], task)}>覆盖后重试</Button>
          {task.direction === "download" && <Button size="sm" variant="ghost" disabled={busyHere} onClick={() => perform(connection!.jobId, () => manager.saveAs(connection!.jobId, task.id), true)}>另存为</Button>}</>}
        {task.state === "uncertain" && <Button size="sm" variant="secondary" disabled={!connected || connection?.listing} onClick={() => navigate(connection!.path)}>刷新核实</Button>}
      </div>
    </li>;
  }
  function batchSummary(batch: SftpBatch, archived = false) {
    const activeBatch = !archived && sftpBatchActive(batch);
    const details = !archived && connection?.batchCursor !== null;
    const page = connection?.batchPage;
    return <section className="sftp-batch" aria-label={archived ? "上次连接目录批次" : "当前目录批次"}>
      <div className="sftp-task-heading"><h3>{archived ? "上次连接目录批次" : "目录传输批次"} · {batch.direction === "upload" ? "↑ 上传" : "↓ 下载"} {displayRemote(batch.name)}</h3>
        <Badge tone={batch.state === "completed" ? "positive" : ["failed", "partial", "uncertain"].includes(batch.state) ? "danger" : "neutral"}>{taskStates[batch.state]}{batch.verified ? " · 已人工核实" : ""}</Badge></div>
      <p>模式：{batch.recoverable ? "安全可恢复" : "仅本次传输，不支持恢复"} · 阶段：{treePhases[batch.phase] ?? batch.phase}{batch.recoverable ? batch.sealed ? " · 计划已封存" : " · 计划尚未封存" : ""}</p>
      <div className="sftp-actions">
        {activeBatch && <Button size="sm" variant="secondary" disabled={!batch.recoverable || !connected || busyHere || batch.pauseState === "pausing"} onClick={() => perform(connection!.jobId, () => manager.pauseBatch(connection!.jobId, batch.id, batch.pauseState !== "paused"))}>{batch.pauseState === "paused" ? "校验并继续目录批次" : batch.pauseState === "pausing" ? "目录批次正在暂停" : "暂停目录批次"}</Button>}
        {activeBatch && <Button size="sm" variant="secondary" disabled={!connected || busyHere} onClick={() => perform(connection!.jobId, () => manager.cancelBatch(connection!.jobId, batch.id))}>取消整批</Button>}
        {sftpBatchUnverified(batch) && <Button size="sm" variant="secondary" disabled={busyHere || connection?.finalizing} onClick={() => perform(connection!.jobId, () => manager.acknowledgeBatch(connection!.jobId, archived))}>已人工核实此批次结果</Button>}
        {!archived && <Button size="sm" variant="ghost" disabled={connection?.finalizing} onClick={() => { try { manager.showBatchEntries(connection!.jobId, details ? null : 0); } catch (message) { fail(message); } }}>{details ? "隐藏批次明细" : "查看批次明细"}</Button>}
      </div>
      <p>总计 {batch.totalItems} 项 · 完成 {batch.completed} · 跳过 {batch.skipped} · 失败 {batch.failed} · 未完成 {Math.max(0, batch.totalItems - batch.completed - batch.skipped - batch.failed)} 项</p>
      <p>传输量：{bytes(batch.bytes)} / {bytes(batch.totalBytes)}</p>
      {activeBatch && batch.phaseProgress && PhaseProgress({progress: batch.phaseProgress,paused: batch.state === "paused" || batch.pauseState === "paused"})}
      {activeBatch && !batch.phaseProgress && <Progress label="目录批次传输进度" value={batch.state === "scanning" || batch.phase === "preflight" || batch.phase === "baseline" || !batch.totalBytes ? null : Math.min(99, batch.bytes / batch.totalBytes * 100)} description={batch.state === "paused" ? "已暂停，等待手动校验并继续。" : batch.recoverable && !batch.sealed ? "扫描后完整读取可执行源文件并封存基线，完成前目标保持零写入。" : batch.phase === "preflight" ? "正在完整复核原清单源、已完成目标和旧临时前缀，全部通过后才允许继续写入。" : undefined} />}
      {batch.currentPath && <div className="sftp-current-path sk-scroll" role="region" aria-label="目录批次当前项" tabIndex={0}><p className="sftp-path">当前项：{displayRemote(batch.currentPath)}</p></div>}
      {batch.message && <p role="status">{batch.message}</p>}
      {batch.state === "uncertain" && <Notice tone="warning">目录批次结果未确定，请人工核实：<span className="sftp-path">{batch.uncertainPath ? displayRemote(batch.uncertainPath) : "精确路径未返回，请核实整个批次。"}</span>{batch.verified ? " 已标记人工核实，原结果记录继续保留。" : " 核实并标记前不能开始新的目录批次。"}</Notice>}
      {batch.residual && <Notice tone="warning">临时文件可能残留，请核实后清理：<span className="sftp-path">{displayRemote(batch.residual)}</span></Notice>}
      {activeBatch && !batch.recoverable && <p className="ssh-hint">此批次仅本次传输，没有完整内容基线及目录恢复资料，不支持安全暂停或恢复；可以取消整批，已完成对象保留。</p>}
      {activeBatch && batch.pauseState === "pausing" && <Notice tone="warning">正在等待在途回执并可靠保存计划和确认前缀；保存完成后才显示已暂停。</Notice>}
      {activeBatch && batch.pauseState === "paused" && <p className="ssh-hint" role="status">目录批次已安全暂停；连接、文件句柄、目录授权、批次槽及路径保护仍保留。继续前会重新完整读取原源及已完成目标进行整批预检。</p>}
      {(archived || batch.state === "interrupted" || batch.state === "cancelled" || batch.state === "paused" && !batch.recoverable) && <p className="ssh-hint">已完成文件及已创建目录保留；不会自动连接或恢复。{batch.recoverable ? "请在可恢复传输读取独立目录计划；未封存时需重新扫描并建立基线。取消会放弃原链恢复资格。" : "此批次不支持恢复；如需继续，请明确开始新批次。"}</p>}
      {batch.state === "uncertain" && batch.recoverable && <p className="ssh-hint">人工核实只保留处理标记，不恢复原链资格。原链只能查看或放弃；如需传输，请明确新建批次。</p>}
      {details && <div className="sftp-batch-details">
        <p className="ssh-hint">传输期间明细会持续更新，完成后可查看最终结果。每页最多显示 64 项。</p>
        {connection?.batchPageError && <Notice tone="warning">{connection.batchPageError}</Notice>}
        <div className="sftp-batch-scroll sk-scroll" role="region" aria-label="目录批次当前页明细" tabIndex={0} aria-busy={connection?.batchPageLoading}><ul>{page?.entries.map(entry => <li key={entry.index} className="sftp-batch-entry" aria-label={`${displayRemote(entry.path)} ${taskStates[entry.state] ?? entry.state}`}>
          <div className="sftp-task-heading"><strong className="sftp-path">{entry.index + 1}. {displayRemote(entry.path)}</strong><Badge tone={entry.state === "completed" ? "positive" : ["failed", "uncertain"].includes(entry.state) ? "danger" : "neutral"}>{taskStates[entry.state] ?? entry.state}</Badge></div>
          <p>{kinds[entry.kind] ?? entry.kind} · {bytes(entry.bytes)} / {bytes(entry.total)}</p>{entry.message && <p>{entry.message}</p>}{entry.residual && <p className="sftp-path">可能残留：{displayRemote(entry.residual)}</p>}
        </li>)}</ul>{!page?.entries.length && <p className="ssh-hint">{connection?.batchPageLoading ? "正在读取批次明细…" : "当前页没有条目。"}</p>}</div>
        <div className="sftp-actions">
          <Button size="sm" variant="secondary" disabled={connection?.batchPageLoading || (connection?.batchPageHistory.length ?? 0) < 2 || connection?.finalizing} onClick={() => manager.showBatchEntries(connection!.jobId, connection!.batchPageHistory.at(-2)!)}>上一页明细</Button>
          <span>{page?.entries.length ? `第 ${(connection?.batchCursor ?? 0) + 1}–${(connection?.batchCursor ?? 0) + page.entries.length} 项 · 当前 ${page.entries.length} 项` : "当前页没有条目"}</span>
          <Button size="sm" variant="secondary" disabled={connection?.batchPageLoading || page?.next == null || connection?.finalizing} onClick={() => manager.showBatchEntries(connection!.jobId, page!.next)}>下一页明细</Button>
          <Button size="sm" variant="ghost" disabled={connection?.batchPageLoading || connection?.finalizing} onClick={() => manager.showBatchEntries(connection!.jobId, connection!.batchCursor)}>刷新本页明细</Button>
        </div>
      </div>}
    </section>;
  }
  function historyPaths(record: SftpHistoryRecord, copy = true) {
    const match = sftpHistoryConnection(record.target, connections, hosts);
    return ([['来源路径', 'source'], ['目标路径', 'destination'], ['临时路径', 'temporary'], ['可能残留路径', 'residual']] as const)
      .filter(([, field]) => record[field] !== null).map(([label, field]) => {
        const remote = sftpHistoryRemotePath(record, field);
        return <div key={label} className="sftp-history-path">
          <div className="sftp-actions" role="group" aria-label={`${label}操作`}><span>{label}</span>{copy && <>
            <Button size="sm" variant="ghost" onClick={() => void copyHistory(label, record[field]!)}>复制{label}</Button>
            {remote && <Button size="sm" variant="secondary" disabled={!match.connection} onClick={() => locateHistory(record, field)}>定位远端目录</Button>}
          </>}</div>
          <div className="sftp-history-path-value sk-scroll" role="region" aria-label={label} tabIndex={0}><p className="sftp-path">{displayRemote(record[field]!)}</p></div>
          {copy && (!remote || match.reason) && <p className="ssh-hint">{remote ? match.reason : record.kind.startsWith("batch") && ["source", "destination"].includes(field) ? "此路径是目录批次摘要，不能推断单项路径；请复制后人工核实。" : "此路径仅供复制核实，不用于远端定位。"}</p>}
        </div>;
      });
  }
  function historyRow(record: SftpHistoryRecord) {
    const attention = sftpHistoryNeedsAttention(record);
    return <li className="sftp-task sftp-history-record" key={record.id} aria-label={`${sftpHistoryKinds[record.kind]} · ${displayRemote(record.target.label)} · ${taskStates[record.state] ?? record.state}`}>
      <div className="sftp-task-heading"><strong>{sftpHistoryKinds[record.kind]} · {displayRemote(record.target.label)}</strong>
        <Badge tone={record.state === "completed" ? "positive" : attention ? "danger" : "neutral"}>{taskStates[record.state] ?? record.state}{record.acknowledged ? " · 已人工核实/处理" : ""}</Badge></div>
      <p className="sftp-path">原目标：{displayRemote(record.target.user)}@{displayRemote(record.target.address)}:{record.target.port}{record.target.sshAlias ? ` · SSH config 别名：${displayRemote(record.target.sshAlias)}` : ""}</p>
      <div className="sftp-actions"><Button size="sm" variant="ghost" onClick={() => void copyHistory("原目标", sftpHistoryTargetText(record.target))}>复制原目标</Button>
        {attention && !record.active && <Button size="sm" variant="secondary" onClick={() => { setHistoryFeedback(""); setHistoryConfirmation(record); setHistoryConfirmationIntent(n => n + 1); }}>标记已人工核实/处理</Button>}</div>
      <p>{new Date(record.updatedAt).toLocaleString("zh-CN", { hour12: false })} · {historyPhases[record.phase] ?? record.phase}{record.active ? " · 当前仍在执行，刷新查看进展" : ""}</p>
      {record.message && <p className="sftp-path">{record.message}</p>}
      {record.state === "uncertain" && <Notice tone="warning">此记录不能证明操作已完成。请在原目标人工核实精确路径及实际结果。</Notice>}
      {record.state === "interrupted" && <Notice tone="warning">应用或连接结束时尚未记录最终结果；请人工核实，重新连接不会恢复本次操作。</Notice>}
      {record.residual && <Notice tone="warning">存在可能残留的临时路径；请核实后通过现有文件操作处理。</Notice>}
      {record.total !== null && <p>总计 {record.total} 项 · 完成 {record.completed} · 失败 {record.failed} · 跳过 {record.skipped}</p>}
      {historyPaths(record)}
      <details><summary>查看本次尝试标识</summary><p className="sftp-path">记录：{displayRemote(record.id)}{`\n`}作业：{displayRemote(record.jobId)}{`\n`}尝试：{displayRemote(record.attemptId)}{record.taskId ? `\n任务：${displayRemote(record.taskId)}` : ""}{record.batchId ? `\n批次：${displayRemote(record.batchId)}` : ""}</p></details>
    </li>;
  }

  function recoveryRow(record: SftpRecoveryRecord) {
    const available = sftpRecoveryAvailable(record);
    return <li className="sftp-task" key={record.id} aria-label={`${record.direction === "upload" ? "上传恢复" : "下载恢复"} ${displayRemote(record.target.label)} ${taskStates[record.state] ?? record.state}`}>
      <div className="sftp-task-heading"><strong>{record.direction === "upload" ? "↑ 上传" : "↓ 下载"} · {displayRemote(record.target.label)}</strong><Badge tone={record.state === "completed" ? "positive" : ["uncertain", "failed"].includes(record.state) ? "danger" : "neutral"}>{taskStates[record.state] ?? record.state}{record.active ? " · 当前活动" : ""}</Badge></div>
      <p className="sftp-path">原目标：{displayRemote(record.target.user)}@{displayRemote(record.target.address)}:{record.target.port}{record.target.sshAlias ? ` · ${displayRemote(record.target.sshAlias)}` : ""}</p>
      {([ ["源路径", record.source], ["最终目标", record.destination], ["旧临时文件", record.temporary] ] as const).map(([label, value]) => value && <div className="sftp-history-path" key={label}><strong>{label}</strong><div className="sftp-history-path-value sk-scroll" role="region" aria-label={label} tabIndex={0}><p className="sftp-path">{displayRemote(value)}</p></div></div>)}
      <p>已确认检查点 {bytes(record.offset)} / {bytes(record.total)} · {new Date(record.updatedAt).toLocaleString("zh-CN", { hour12: false })}</p>
      {record.message && <p className="sftp-path" role="status">{record.message}</p>}
      {record.active && <p className="ssh-hint">{sftpRecoveryOwnedHere(record, connections) ? "当前连接仍拥有此传输。请在文件操作中管理队列，断开后刷新恢复资料。" : "此记录有活动任务或已被认领；请核实活动任务，稍后刷新恢复资料。"}</p>}
      {available && <div className="sftp-actions">
        {record.state !== "uncertain" && <><Button size="sm" variant="secondary" disabled={!recoveryFresh || !sftpRecoveryCanContinue(record)} onClick={() => askRecovery(record, "resume")}>校验并续传</Button>
        <Button size="sm" variant="ghost" disabled={!recoveryFresh} onClick={() => askRecovery(record, "restart")}>从头重新传输</Button></>}
        <Button size="sm" variant="ghost" disabled={!recoveryFresh} onClick={() => askRecovery(record, "abandon")}>放弃恢复资格</Button>
      </div>}
      {available && !sftpRecoveryCanContinue(record) && <p className="ssh-hint">{record.state === "uncertain" ? "原发布结果未确定，请先人工核实精确目标。此记录禁止续传或从头恢复；如仍需传输，请浏览文件手动发起全新任务。" : "完整校验或临时文件检查点不足，可明确选择从头开始新传输。"}</p>}
      <details><summary>查看恢复标识</summary><p className="sftp-path">{displayRemote(record.id)}{`\n`}根尝试：{displayRemote(record.rootId)}{record.parentId ? `\n来源：${displayRemote(record.parentId)}` : ""}</p></details>
    </li>;
  }
  function treeRecoveryRow(record: SftpTreeRecoveryRecord) {
    const available = sftpTreeRecoveryAvailable(record);
    const details = treeEntriesQuery?.id === record.id;
    const query = details ? treeEntriesQuery : null;
    return <li className="sftp-task" key={record.id} aria-label={`目录${record.direction === "upload" ? "上传" : "下载"}恢复 ${displayRemote(record.name)} ${taskStates[record.state] ?? record.state}`}>
      <div className="sftp-task-heading"><strong>{record.direction === "upload" ? "↑ 上传目录" : "↓ 下载目录"} · {displayRemote(record.name)}</strong><Badge tone={["uncertain", "failed", "blocked"].includes(record.state) ? "danger" : record.state === "completed" ? "positive" : "neutral"}>{taskStates[record.state] ?? record.state}{record.active ? " · 当前活动" : ""}</Badge></div>
      <p className="sftp-path">原目标：{displayRemote(record.target.label)} · {displayRemote(record.target.user)}@{displayRemote(record.target.address)}:{record.target.port}</p>
      <p>阶段：{treePhases[record.phase] ?? record.phase} · {record.sealed ? "计划已封存" : "计划未封存，跨连接需重新扫描并建立基线"}</p>
      <p>总计 {record.totalItems} 项 · 完成 {record.completed} · 跳过 {record.skipped} · 失败 {record.failed} · {bytes(record.bytes)} / {bytes(record.totalBytes)} · 差异 {record.differences} 项</p>
      <p>{new Date(record.updatedAt).toLocaleString("zh-CN", { hour12: false })}</p>
      <details><summary>查看原目录根映射（{record.roots.length} 项）</summary>{record.roots.map(root => <p className="sftp-path" key={root.id}>根：{displayRemote(root.id)}{`\n`}本地：{displayRemote(root.local)}{`\n`}远端：{displayRemote(root.remote)}{`\n`}相对名称：{displayRemote(root.relative)}</p>)}</details>
      {record.currentPath && <p className="sftp-path">当前项：{displayRemote(record.currentPath)}</p>}
      {record.message && <p className="sftp-path" role="status">{record.message}</p>}
      {record.uncertainPath && <Notice tone="warning">结果未确定路径：<span className="sftp-path">{displayRemote(record.uncertainPath)}</span></Notice>}
      {record.residual && <p className="sftp-path">保留的临时对象：{displayRemote(record.residual)}</p>}
      {record.active && <p className="ssh-hint">{sftpTreeRecoveryOwnedHere(record, connections) ? "当前连接仍拥有此批次，请在文件操作中暂停、继续或取消；暂停仍保留配额和路径保护。" : "此目录记录有活动任务或已被认领；请核实活动批次，稍后刷新恢复资料。"}</p>}
      {record.state === "uncertain" && <Notice tone="warning">原链结果未确定，禁止校验恢复或重放。人工核实不能恢复原链资格；可以查看或放弃，需传输时请明确新建批次。</Notice>}
      {record.state === "blocked" && <Notice tone="warning">只读预检发现差异或无法核实的范围，整批未开始新的目标修改。请查看差异；处理后可重试完整预检，不会自动接受新的内容基线。</Notice>}
      <div className="sftp-actions">
        {sftpTreeRecoveryCanContinue(record) && <Button size="sm" variant="secondary" disabled={!treeRecoveryFresh} onClick={() => askTreeRecovery(record, false)}>{record.sealed ? "校验并恢复目录批次" : "重新扫描并建立基线"}</Button>}
        {available && <Button size="sm" variant="ghost" disabled={!treeRecoveryFresh} onClick={() => askTreeRecovery(record, true)}>放弃目录恢复资格</Button>}
        <Button size="sm" variant="ghost" onClick={() => showTreeEntries(record.id, false)}>查看目录恢复明细</Button>
        <Button size="sm" variant="ghost" onClick={() => showTreeEntries(record.id, true)}>查看恢复差异（{record.differences}）</Button>
        {details && <Button size="sm" variant="ghost" onClick={() => setTreeEntriesQuery(null)}>隐藏目录恢复明细</Button>}
      </div>
      {query && <div className="sftp-batch-details">
        <p className="ssh-hint">{query.differences ? "只读预检差异及无法核实范围" : "原目录计划明细"} · 每页最多 64 项，仅保留当前页。</p>
        {RecoveryReadStatus({label: "目录明细",state: treeEntriesState})}
        {treeEntriesError && <Notice tone="danger">{treeEntriesError}</Notice>}
        <div className="sftp-batch-scroll sk-scroll" role="region" aria-label={query.differences ? "目录恢复差异当前页" : "目录恢复明细当前页"} tabIndex={0} aria-busy={treeEntriesLoading}><ul>{treeEntriesPage?.entries.map(entry => <li key={entry.index} className="sftp-batch-entry"><strong className="sftp-path">{displayRemote(entry.path)}</strong><p>{query.differences ? "差异" : kinds[entry.kind] ?? entry.kind} · {taskStates[entry.state] ?? entry.state} · {bytes(entry.bytes)} / {bytes(entry.total)}</p>{entry.message && <p className="sftp-path">{entry.message}</p>}{entry.residual && <p className="sftp-path">保留的临时对象：{displayRemote(entry.residual)}</p>}</li>)}</ul>{treeEntriesState.fresh && !treeEntriesPage?.entries.length && <p className="ssh-hint">当前页没有条目；空差异页不代表已通过完整预检，请核对记录状态。</p>}</div>
        <div className="sftp-actions" role="group" aria-label="目录恢复明细分页">
          <Button size="sm" variant="secondary" disabled={query.cursors.length < 2} onClick={() => setTreeEntriesQuery({ ...query, cursors: query.cursors.slice(0, -1), revision: query.revision + 1 })}>上一页目录明细</Button><span>第 {query.cursors.length} 页 · 当前 {treeEntriesPage?.entries.length ?? 0} 项</span>
          <Button size="sm" variant="secondary" disabled={!treeEntriesState.fresh || treeEntriesPage?.next == null} onClick={() => { const next = treeEntriesPage?.next; if (next == null) return; setTreeEntriesQuery({ ...query, cursors: [...query.cursors, next], revision: query.revision + 1 }); }}>下一页目录明细</Button>
          <Button size="sm" variant="ghost" onClick={() => setTreeEntriesQuery({ ...query, revision: query.revision + 1 })}>刷新目录明细</Button>
          <Button size="sm" variant="ghost" disabled={query.cursors.length < 2} onClick={() => setTreeEntriesQuery({ ...query, cursors: [0], revision: query.revision + 1 })}>回到目录明细首页并刷新</Button>
        </div>
      </div>}
      <details><summary>查看目录恢复标识</summary><p className="sftp-path">{displayRemote(record.id)}{`\n`}根尝试：{displayRemote(record.rootId)}{record.parentId ? `\n来源：${displayRemote(record.parentId)}` : ""}</p></details>
    </li>;
  }
  const title = confirmation ? ({ mkdir: "新建远端目录", rename: "重命名远端条目", delete: "确认删除远端条目", link: "进入符号链接", disconnect: "断开文件连接", "retry-name": "改名后重试", overwrite: "确认覆盖目标文件" })[confirmation.kind] : "文件操作";
  const target = confirmation?.task?.direction === "download" ? confirmation.task.destinationLabel : confirmation?.task?.path;
  const transferCount = working.length + (batchWorking ? 1 : 0) + currentTasks.filter(task => ["failed","uncertain","interrupted"].includes(task.state)).length
    + (connection?.notices.filter(note => note.uncertain).length ?? 0) + (connection?.previousTasks.filter(task => !!task.residual || task.state === "uncertain").length ?? 0)
    + (connection?.batch && ["failed", "partial", "interrupted"].includes(connection.batch.state) ? 1 : 0)
    + (connection?.pollingError || connection?.batchPollingError ? 1 : 0)
    + (sftpBatchUnverified(connection?.batch) || sftpBatchUnverified(connection?.previousBatch) ? 1 : 0);
  const rootActions = view === "files" && connected && connection?.path ? entryMenu([], connection.path) : [];
  const uploadAction = rootActions.find(item => item.id === "upload");
  const uploadFile = uploadAction && "onSelect" in uploadAction ? uploadAction.onSelect : undefined;
  function showHistory() { refreshHistory(); setView("history"); }
  function showRecovery() { refreshRecoveries(); setView("recoveries"); }
  const moreActions: ContextMenuItem[] = [];
  function more(id: string, label: string, onSelect: () => void) { moreActions.push({ id, label, onSelect }); }
  if (connected && view === "files") {
    more("hidden",hidden ? "隐藏以点开头的文件" : "显示隐藏文件",() => setHidden(!hidden));
    more("sort",fileOptionTitles.sort,() => setOptions("sort"));
    more("path",fileOptionTitles.path + "…",() => setOptions("path"));
    if (connection!.path !== "/") more("parent","父目录",() => navigate(remoteParent(connection!.path)));
    if (canUseShellDirectory) {
      more("cwd","前往当前终端目录",() => navigate(terminalDirectory!.cwd));
      more("follow",followShell ? "停止跟随终端目录" : "跟随当前终端目录",toggleFollowing);
    }
  }
  if (localWorkspaceAvailable) more("dual-workspace", localWorkspaceOpen ? "关闭本地文件面板" : "本地与远端", () => {
    setView("files"); setLocalWorkspaceOpen(!localWorkspaceOpen); setLocalBookmarkHint(null);
    if (localWorkspaceOpen) setUploadDirectory(null);
  });
  if (connected && manager.setTransferLimit) more("rate", fileOptionTitles.rate, () => {
    setRateDraft(String(connection?.transferLimit ?? 0)); setRateError(null); setOptions("rate");
  });
  more("transfers","传输",showTransfers);
  more("history","操作历史",showHistory);
  more("recoveries","继续中断的传输",showRecovery);
  if (maintenance.readPlans) more("plans","本地维护计划",() => { setView("files"); maintenance.readPlans!(); });
  for (const draft of maintenance.drafts) more("draft-" + draft.id,"编辑稿 · " + draft.label,draft.open);
  if (connection) more("connection",fileOptionTitles.connection,() => setOptions("connection"));
  if (active && !connection?.finalizing && connection?.job?.status !== "cancelling") more("disconnect","断开当前主机",() => {
    if (working.length || batchWorking) ask("disconnect", [...working.map(task => task.name), ...(batchWorking ? ["目录批次：" + (connection!.batch?.name || "正在选择或启动")] : [])]);
    else manager.disconnect(connection!.jobId);
  });
  const connectionBadge = <div className="sftp-status-slot" role="status" aria-label="文件连接状态">
    {connectionErrors.length ? <Button size="sm" variant="ghost" treatment="text"
      aria-label={`${status.detail ?? status.text}，查看连接详情`} onClick={() => setOptions("connection")}>
      {statusBadge}
    </Button> : statusBadge}
  </div>;
  const fileSettings = <DropdownMenu trigger={<IconButton size="sm" variant="ghost" icon={nativeSurface ? "more" : "settings"}
    label={nativeSurface ? "更多文件操作" : "文件设置"} />} items={moreActions} />;
  const otherTransfers = transferSummaries.filter(item => item.file.host.id !== hostId);
  function locateFileJob(file: SftpConnection, details: boolean) {
    if (!manager.getSnapshot().some(value => value.jobId === file.jobId && value.host.id === file.host.id)) {
      fail("此文件连接已被替换，请查看最新传输。"); return;
    }
    if (details) pendingConnectionDetails.current = file.jobId;
    else showTransfers();
    setHostId(file.host.id); setError(null);
    hostPicker.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  }
  const uploadNeedsReview = !!scopedUploadDirectory && !currentEntries([scopedUploadDirectory]);
  return <>
    <Surface panelId="sftp-panel" ref={dialogRef} open={open} blocked={blocked} onOpenChange={onOpenChange} title="文件"
      headerActions={!nativeSurface && <>{connectionBadge}
        {onExpandChange && <Button size="sm" variant="ghost" data-icon-only aria-label={expanded ? "返回终端工作台" : "打开文件工作台"}
          title={expanded ? "返回终端工作台" : "打开文件工作台"}
          onClick={() => {
            if (!expanded) { setView("files"); setLocalWorkspaceOpen(true); }
            onExpandChange(!expanded);
          }}>{expanded ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}</Button>}
        {fileSettings}</>}
      footer={nativeSurface && <Button variant="secondary" onClick={() => onOpenChange(false)}>隐藏文件窗口</Button>}>
      <div className="sftp-files" data-sftp-files data-workspace={workspaceFiles || undefined} onDragEnd={clearWorkspaceDrag}>
        <div className={nativeSurface ? "sftp-explorer-toolbar sftp-native-toolbar" : "sftp-explorer-toolbar"}>
          <div className="sftp-host-slot" ref={hostPicker}>
            <SelectField label="文件主机" hideLabel scrollButtons={false} value={hostId} onValueChange={value => { setHostId(value); setError(null); }} options={[{ value: "", label: "选择主机", disabled: true }, ...hostPickerOptions(hosts, connections.map(item => item.host))]} />
          </div>
          {nativeSurface && connectionBadge}
          <div className="sftp-action-slot">
            {(!nativeSurface || !active || connected && view === "files") && <Button size={nativeSurface ? "sm" : undefined} fullWidth
              variant={connected ? "ghost" : "secondary"} icon={connected ? "refresh" : undefined}
              aria-label={connected ? "刷新目录" : undefined}
              disabled={connected ? view !== "files" : active || !host || !isDesktop()}
              onClick={connected ? () => listDirectory(connection!.path) : start}>
              {connected ? null : "连接"}
            </Button>}
          </div>
          {nativeSurface && <div className="sftp-more-slot">{fileSettings}</div>}
        </div>
        {!!otherTransfers.length && <section className="sftp-other-transfers" aria-label="其他文件主机">
          {otherTransfers.map(({ file, summary, failedConnection }) => <div key={file.jobId}>
            {failedConnection && <Button size="sm" variant="ghost"
              onClick={() => locateFileJob(file, true)}>查看 {file.host.name} 的连接详情</Button>}
            {summary && <Button size="sm" variant="ghost"
              onClick={() => locateFileJob(file, false)}>查看 {file.host.name} 的传输</Button>}
            {summary && <Badge tone={summary.attention ? "danger" : "neutral"}>{summary.attention ? "需查看" : file.pauseState === "paused" || file.batch?.state === "paused" ? "已暂停" : "进行中"}</Badge>}
            <p className="ssh-hint">{sftpEndpointText(file.host, file.job?.effectiveConfig)}</p>
            {summary && <ul>{summary.details.map((detail, index) => <li key={index}>{detail}</li>)}</ul>}
          </div>)}
        </section>}
        {view !== "files" && <div className="sftp-actions sftp-view-tabs" role="group" aria-label="传输视图">
          <Button size="sm" variant="ghost" onClick={() => setView("files")}>返回文件</Button>
          <Button size="sm" variant={queueOnly ? "secondary" : "ghost"} aria-pressed={queueOnly} onClick={showTransfers}>传输队列</Button>
          <Button size="sm" variant={historyVisible ? "secondary" : "ghost"} aria-pressed={historyVisible} onClick={showHistory}>操作历史</Button>
          <Button size="sm" variant={recoveriesVisible ? "secondary" : "ghost"} aria-pressed={recoveriesVisible} onClick={showRecovery}>继续中断的传输</Button>
        </div>}
        {historyError && <Notice tone="danger"><div className="sftp-history-error"><span>{historyError}</span><Button size="sm" variant="secondary" disabled={historyLoading} onClick={refreshHistory}>重读持久历史</Button></div></Notice>}
        {!!historyIssues.length && <Notice tone="danger"><div className="sftp-history-issues"><strong>持久历史存在读取或保存问题，记录可能不完整，请人工核实。</strong><ul>{historyIssues.map((issue, index) => <li className="sftp-path" key={index}>{issue}</li>)}</ul></div></Notice>}
        {historyVisible && <section id="sftp-durable-history" className="sftp-history" aria-label="SFTP 操作历史">
          <h3>操作历史</h3>
          <p className="ssh-hint">历史不占活动连接。重启后只查看记录；需要访问文件时，请自行选择当前主机并重新连接、认证及选择文件。人工标记保留原结果。</p>
          <div className="sftp-actions"><Checkbox label="仅看需关注历史" checked={historyQuery.attentionOnly} disabled={historyLoading} onCheckedChange={value => { setHistoryPage(null); setHistoryQuery(query => ({ cursors: [0], attentionOnly: value === true, revision: query.revision + 1 })); }} />
            <Button size="sm" variant="secondary" disabled={!isDesktop() || historyLoading} onClick={refreshHistory}>刷新持久历史</Button><span role="status">{historyLoading ? "正在读取历史…" : `本页 ${historyPage?.records.length ?? 0} 条 · 每页最多 32 条`}</span></div>
          {!isDesktop() && <Notice tone="warning">请使用 Windows 桌面应用读取本地持久历史。</Notice>}
          {historyFeedback && <p role="status" className="sftp-path">{historyFeedback}</p>}
          <div className="sftp-actions sftp-pagination" role="group" aria-label="持久历史分页">
            <Button size="sm" variant="secondary" disabled={historyLoading || historyQuery.cursors.length < 2} onClick={() => { setHistoryPage(null); setHistoryQuery(query => ({ ...query, cursors: query.cursors.slice(0, -1) })); }}>上一页历史</Button>
            <span className="sftp-page-indicator">第 {historyQuery.cursors.length} 页</span>
            <Button size="sm" variant="secondary" disabled={historyLoading || historyPage?.next == null} onClick={() => { const next = historyPage?.next; if (next == null) return; setHistoryPage(null); setHistoryQuery(query => ({ ...query, cursors: [...query.cursors, next] })); }}>下一页历史</Button>
            <Button size="sm" variant="secondary" disabled={historyLoading || historyQuery.cursors.length < 2} onClick={() => { setHistoryPage(null); setHistoryQuery(query => ({ ...query, cursors: [0] })); }}>回到历史首页</Button>
          </div>
          <div className="sftp-history-scroll sk-scroll" role="region" aria-label="持久历史当前页" tabIndex={0} aria-busy={historyLoading}>
            <ul>{historyPage?.records.map(historyRow)}</ul>{!historyPage?.records.length && !historyLoading && !historyError && <p className="ssh-hint">{historyQuery.attentionOnly ? "当前没有需关注的历史记录。" : "当前没有持久历史记录。"}</p>}
          </div>

        </section>}
        {recoveriesVisible && <section id="sftp-recoveries" className="sftp-history" aria-label="SFTP 中断传输">
          <h3>继续中断的传输</h3>
          <p className="ssh-hint">重启或断线后不会自动连接或传输。请先手动连接原目标并重新认证，再选择当前连接和文件或原目录。历史人工核实及历史裁剪不影响这些恢复资料；旧版历史没有续传资格。</p>
          <div className="sftp-actions"><Button size="sm" variant="secondary" disabled={!isDesktop()} onClick={refreshRecoveries}>刷新恢复资料</Button><span>普通文件本页 {recoveryPage?.records.length ?? 0} 条 · 每页最多 32 条</span></div>
          {!isDesktop() && <Notice tone="warning">请使用 Windows 桌面应用读取本地恢复资料。</Notice>}
          {RecoveryReadStatus({label: "普通文件恢复资料",state: recoveryState})}
          {recoveryError && <Notice tone="danger">{recoveryError}</Notice>}
          {!!recoveryPage?.issues.length && <Notice tone="danger"><div className="sftp-history-issues"><strong>恢复资料存在读取或保存问题，请核实后再操作。</strong><ul>{recoveryPage.issues.map((issue, index) => <li className="sftp-path" key={index}>{issue}</li>)}</ul></div></Notice>}
          <div className="sftp-history-scroll sk-scroll" role="region" aria-label="可恢复传输当前页" tabIndex={0} aria-busy={recoveryLoading}><ul>{recoveryPage?.records.map(recoveryRow)}</ul>{recoveryState.fresh && !recoveryPage?.records.length && <p className="ssh-hint">当前没有普通文件恢复资料。</p>}</div>
          <div className="sftp-actions" role="group" aria-label="恢复资料分页">
            <Button size="sm" variant="secondary" disabled={recoveryQuery.cursors.length < 2} onClick={() => setRecoveryQuery(query => ({ ...query, cursors: query.cursors.slice(0, -1), revision: query.revision + 1 }))}>上一页恢复资料</Button><span>第 {recoveryQuery.cursors.length} 页</span>
            <Button size="sm" variant="secondary" disabled={!recoveryFresh || recoveryPage?.next == null} onClick={() => { const next = recoveryPage?.next; if (next == null) return; setRecoveryQuery(query => ({ ...query, cursors: [...query.cursors, next], revision: query.revision + 1 })); }}>下一页恢复资料</Button>
            <Button size="sm" variant="ghost" disabled={recoveryQuery.cursors.length < 2} onClick={() => setRecoveryQuery(query => ({ cursors: [0], revision: query.revision + 1 }))}>回到恢复资料首页并刷新</Button>
          </div>
          <h3>目录批次恢复资料</h3>
          <p className="ssh-hint">初次安全传输会完整读取所有可执行源文件再封存计划。每次恢复及同连接继续均完整读取原清单源和已完成目标，并核实旧临时前缀；会额外消耗本地及远端读取，不能保证减少总网络流量。新增项不自动纳入，原失败或跳过项不自动重试。</p>
          {RecoveryReadStatus({label: "目录恢复资料",state: treeRecoveryState})}
          {treeRecoveryError && <Notice tone="danger">{treeRecoveryError}</Notice>}
          {treeRecoveryFeedback && <Notice tone="warning">{treeRecoveryFeedback}</Notice>}
          {!!treeRecoveryPage?.issues.length && <Notice tone="danger"><ul>{treeRecoveryPage.issues.map((issue, index) => <li className="sftp-path" key={index}>{issue}</li>)}</ul></Notice>}
          <div className="sftp-history-scroll sk-scroll" role="region" aria-label="目录恢复资料当前页" tabIndex={0} aria-busy={treeRecoveryLoading}><ul>{treeRecoveryPage?.records.map(treeRecoveryRow)}</ul>{treeRecoveryState.fresh && !treeRecoveryPage?.records.length && <p className="ssh-hint">当前没有目录批次恢复资料；旧历史不能补造恢复资格。</p>}</div>
          <div className="sftp-actions" role="group" aria-label="目录恢复资料分页">
            <Button size="sm" variant="secondary" disabled={treeRecoveryQuery.cursors.length < 2} onClick={() => setTreeRecoveryQuery(query => ({ ...query, cursors: query.cursors.slice(0, -1), revision: query.revision + 1 }))}>上一页目录恢复资料</Button><span>第 {treeRecoveryQuery.cursors.length} 页 · 当前 {treeRecoveryPage?.records.length ?? 0} 条</span>
            <Button size="sm" variant="secondary" disabled={!treeRecoveryFresh || treeRecoveryPage?.next == null} onClick={() => { const next = treeRecoveryPage?.next; if (next == null) return; setTreeRecoveryQuery(query => ({ ...query, cursors: [...query.cursors, next], revision: query.revision + 1 })); }}>下一页目录恢复资料</Button>
            <Button size="sm" variant="ghost" disabled={treeRecoveryQuery.cursors.length < 2} onClick={() => setTreeRecoveryQuery(query => ({ cursors: [0], revision: query.revision + 1 }))}>回到目录恢复首页并刷新</Button>
          </div>
        </section>}
        {!historyVisible && !recoveriesVisible && <>
        {historyLocation && historyLocation.jobId === connection?.jobId && <p className="ssh-hint" role="status">已通过手动连接定位历史原目标目录：<span className="sftp-path">{displayRemote(historyLocation.path)}</span>。已显示隐藏项，请核实条目后使用现有文件操作。</p>}
        {hostChanged && <Notice tone="warning">此连接仍使用原主机快照：<span className="sftp-path">{connection!.host.name} · {sftpEndpointText(connection!.host, connection!.job?.effectiveConfig)}</span>。{host ? "主机设置已更改，重新连接后生效。" : "主机已从列表移除。"}</Notice>}
        {!isDesktop() && <Notice tone="warning">请使用 Windows 桌面应用连接文件服务。</Notice>}
        {batchSlotsFull && <Notice tone="warning">已有 16 项活动、待启动或结果未核实的目录批次，请先结束或人工核实已有批次；普通文件传输和目录浏览仍可使用。</Notice>}
        {connection?.batchStarting && <p role="status">正在等待系统目录选择器或读取新批次摘要…</p>}
        {connection?.ready && (!connection.hardlink || !connection.posixRename) && <Notice tone="warning">{!connection.hardlink ? "服务器未提供 hardlink v1，新文件上传无法安全发布。" : ""}{!connection.posixRename ? "服务器未提供原子替换，远端覆盖不可用。" : ""}</Notice>}
        {error?.hostId === hostId && <Notice tone="danger">{error.message}</Notice>}
        {dropResult && dropResult.job === connection?.jobId && !error && <span role="status" className="ssh-hint">{dropResult.message}</span>}
        {copyFeedback?.jobId === connection?.jobId && copyFeedback && <span role="status" className="ssh-hint">{copyFeedback.message}</span>}
        {!!connection?.job && connection.error && <Notice tone="danger">{connection.error}</Notice>}
        {!queueOnly && <>
          {nativeSurface ? (transferCount > 0 && <Button size="sm" variant="secondary" onClick={() => setView("queue")}>传输 · {transferCount}</Button>)
            : <div className="sftp-actions sftp-sidebar-actions" role="group" aria-label="文件操作">
              <Button size="sm" variant="secondary" disabled={!uploadFile} onClick={uploadFile}>上传文件</Button>
              {!workspaceFiles && <Button size="sm" variant="secondary" aria-label="传输队列" onClick={showTransfers}>传输队列{transferCount > 0 && ` · ${transferCount}`}</Button>}
              {bookmarkKey && connection && <SftpBookmarks key={bookmarkKey} storageKey={bookmarkKey} currentPath={connection.path}
                localHint={localWorkspace.directory?.pathLabel}
                canSave={connection.directoryValid && !connection.listing} visible={open && !blocked && !interactionBlocked}
                navigate={bookmark => {
                  const latest = manager.getSnapshot().find(value => value.jobId === connection.jobId);
                  if (!latest || remoteBookmarkKey(latest) !== bookmarkKey) return fail("文件连接已变化，请重新打开目录书签。");
                  if (bookmark.localHint && localWorkspace.directory?.pathLabel !== bookmark.localHint) {
                    localWorkspace.clear();
                    setLocalWorkspaceOpen(true);
                    setLocalBookmarkHint({ jobId: connection.jobId, label: bookmark.localHint });
                  }
                  setInlinePathDraft(null); navigate(bookmark.path);
                }} />}
            </div>}
          {batchChoice && connection?.jobId === batchChoice.jobId && <section aria-label="目录传输选项" className="sftp-connection-options">
            <SelectField label="新目录批次传输模式" value={treeRecoverable ? "recoverable" : "once"} onValueChange={value => setTreeRecoverable(value === "recoverable")} options={[{ value: "recoverable", label: "安全可恢复（默认）" }, { value: "once", label: "仅本次传输，不支持恢复" }]} />
            <p className="ssh-hint">{treeRecoverable ? "传输前读取源文件建立完整基线，支持校验续传。" : "断线后需要重新开始。"}</p>
            <div className="sftp-actions"><Button size="sm" onClick={() => {
              const choice = batchChoice; setBatchChoice(null);
              if (choice.entries && !currentEntries(choice.entries)) return fail("文件列表已更新，请重新选择。");
              void perform(choice.jobId, () => choice.entries ? manager.downloadTree(choice.jobId, choice.entries.map(item => item.path), treeRecoverable)
                : manager.uploadDirectories(choice.jobId, choice.path, treeRecoverable), true);
            }}>选择本地目录</Button><Button size="sm" variant="ghost" onClick={() => setBatchChoice(null)}>取消</Button></div>
          </section>}
          {maintenance.actions}
          {connected && connection?.path && <div className="sftp-directory-panes" data-dual={dualPanes || undefined}>
            {dualPanes && <LocalSftpWorkspace local={localWorkspace}
              disabled={busyHere || blocked || interactionBlocked}
              chooseAllowed={connection.pauseState === "running"}
              uploadAllowed={paneTransferAllowed && !uploadNeedsReview}
              uploadPath={displayRemote(scopedUploadDirectory?.path ?? connection.path)}
              uploadNeedsReview={uploadNeedsReview}
              resetUploadPath={scopedUploadDirectory ? () => setUploadDirectory(null) : undefined}
              localHint={localBookmarkHint?.jobId === connection.jobId ? localBookmarkHint.label : undefined}
              choose={() => void localWorkspace.select(operation => windows.withPicker(undefined, operation))}
              upload={uploadWorkspace} keyboardTransfer={workspaceFiles}
              onDragFiles={workspaceFiles ? (event, names) => startWorkspaceDrag(event, { direction: "upload", names }) : undefined}
              dragOver={workspaceFiles ? event => handleWorkspaceDrop(event, "download", false) : undefined}
              dragLeave={workspaceFiles ? leaveWorkspacePane : undefined}
              drop={workspaceFiles ? event => handleWorkspaceDrop(event, "download", true) : undefined}
              dropActive={workspaceDrop?.direction === "download"} />}
            <section className="sftp-remote-pane" aria-label="远端文件"
              onDragOver={workspaceFiles ? event => handleWorkspaceDrop(event, "upload", false) : undefined}
              onDragLeave={workspaceFiles ? leaveWorkspacePane : undefined}
              onDrop={workspaceFiles ? event => handleWorkspaceDrop(event, "upload", true) : undefined}>
              {dualPanes && <div className="sftp-pane-heading">
                <h2>远端文件</h2>
                {workspaceFiles && canUseShellDirectory && <div className="sftp-actions">
                  {!followShell && terminalDirectory?.cwd !== connection.path && <Button size="sm" variant="ghost"
                    onClick={() => navigate(terminalDirectory!.cwd)}>前往当前终端目录</Button>}
                  <Button size="sm" variant="ghost" aria-pressed={!!followShell}
                    onClick={toggleFollowing}>{followShell ? "固定当前目录" : "跟随当前终端目录"}</Button>
                </div>}
              </div>}
              {nativeSurface
                ? <ContextMenu label="目录操作" items={rootActions} trigger={<div className="sftp-root-path" data-sftp-root>{displayRemote(connection.path)}</div>} />
                : <SftpPathBar key={connection.jobId} path={connection.path} draft={inlinePath}
                  setDraft={value => setInlinePathDraft(value === null ? null : { scope: explorationKey, value })}
                  suggestions={inlinePath !== null ? completeRemotePath(connection, inlinePath, hidden) : []}
                  dropDirectory={workspaceDrop?.direction === "upload" ? workspaceDrop.path : dropDirectory} items={rootActions} navigate={navigate} />}
              <SftpExplorer key={explorationKey} treeRef={treeRef} position={positions.current.get(explorationKey)} remember={rememberPosition} connection={connection} hidden={hidden} sort={sort}
                showHidden={() => setHidden(true)} list={listDirectory} open={openEntry} menu={entryMenu}
                dropDirectory={workspaceDrop?.direction === "upload" ? workspaceDrop.path : dropDirectory}
                onSelectionChange={dualPanes ? rememberSelection : undefined}
                onTransfer={workspaceFiles && dualPanes ? items => {
                  if (localDirectory && manager.downloadWorkspace && paneTransferAllowed && !batchBlocked && downloadable(items))
                    downloadWorkspace(items, localDirectory);
                } : undefined}
                onDragEntries={workspaceFiles && localDirectory && manager.downloadWorkspace && paneTransferAllowed && !batchBlocked
                  ? (event, entries) => startWorkspaceDrag(event, { direction: "download", entries }) : undefined} />
              {workspaceFiles && dualPanes && <div className="sftp-pane-transfer">
                {localDirectory && <p className="sftp-transfer-target">下载到 <b className="sftp-path" aria-label="下载目标目录" title={localDirectory.pathLabel}>{localDirectory.pathLabel}</b></p>}
                <div className="sftp-actions">
                  {localDirectory && manager.downloadWorkspace && <Button size="sm" variant="secondary" aria-keyshortcuts="Control+Shift+Enter"
                    disabled={!paneTransferAllowed || batchBlocked || !downloadable(remoteSelected)}
                    onClick={() => downloadWorkspace(remoteSelected, localDirectory)}>下载到当前本地目录</Button>}
                  {selectedDirectory && <Button size="sm" variant="ghost"
                    disabled={!paneTransferAllowed || scopedUploadDirectory?.path === selectedDirectory.path && currentEntries([scopedUploadDirectory])}
                    onClick={() => selectUploadDirectory(selectedDirectory)}>设为上传目标</Button>}
                  {manager.copyRemote && remoteSelected.length > 0 && remoteSelected.length <= 64 && remoteSelected.every(item => item.kind === "file") &&
                    <Button size="sm" variant="ghost" disabled={copyRunning || busyHere || hostChanged || connection.pauseState !== "running"}
                      onClick={() => chooseRemoteCopy(remoteSelected)}>复制到远端目录…</Button>}
                </div>
              </div>}
            </section>
          </div>}
        </>}
        {(queueOnly || workspaceFiles) && <div className={workspaceFiles ? "sftp-workspace-queue" : undefined}>
        {workspaceFiles && <div className="sftp-workspace-queue-bar">
          <Button size="sm" variant="ghost" aria-label="传输队列" aria-expanded={workspaceQueueOpen} aria-controls="sftp-workspace-queue-content"
            onClick={() => setWorkspaceQueueOpen(value => !value)}>传输队列{transferCount > 0 && ` · ${transferCount}`}</Button>
          <span className="ssh-hint">{queueStatus}{batchWorking ? " · 目录批次进行中" : ""}</span>
        </div>}
        <div id={workspaceFiles ? "sftp-workspace-queue-content" : undefined} className={workspaceFiles ? "sftp-workspace-queue-content sk-scroll" : undefined} hidden={!showQueue}>
        {showQueue && !!connection?.notices.length && <section className="sftp-operation-history"><h3>远端操作结果 · {connection.notices.filter(value => value.uncertain).length} 项结果未确定（保留最近 128 项）</h3><div className="sftp-operation-notices sk-scroll" role="region" aria-label="远端操作结果" tabIndex={0}>{connection.notices.map((notice, index) => <Notice key={index} tone={notice.uncertain ? "warning" : notice.positive ? "positive" : "danger"}>{notice.uncertain ? "结果未确定：" : ""}{notice.message}</Notice>)}</div></section>}
        {connection?.batchPollingError && <Notice tone="warning">{connection.batchPollingError}</Notice>}
        {connection?.batch && batchSummary(connection.batch)}
        {connection?.previousBatch && batchSummary(connection.previousBatch, true)}
        {showQueue && <section aria-label="文件传输队列" className="sftp-queue"><div className="sftp-task-heading"><h3>传输队列 · {working.length} 项待完成</h3><div className="sftp-actions">
          {connected && <>{!workspaceFiles && <Badge tone="neutral">{queueStatus}</Badge>}
            <Button size="sm" variant="secondary" disabled={busyHere || connection?.pauseState === "pausing" || batchWorking} onClick={() => perform(connection!.jobId, () => manager.pause(connection!.jobId, connection!.pauseState !== "paused"))}>{connection?.pauseState === "paused" ? "继续普通文件队列" : "暂停普通文件队列"}</Button></>}
        </div></div>
          {connection?.pauseState === "pausing" && <Notice tone="warning">正在等待已发出的传输请求回执并保存恢复检查点。已开始发布的文件会完成发布；保存成功后才显示已暂停。</Notice>}
          {connection?.pauseState === "paused" && <p className="ssh-hint" role="status">连接、文件句柄和后台工具配额仍保留。请手动继续队列；暂停期间不能开始目录批次。</p>}
          {batchWorking && <p className="ssh-hint">目录批次正在选择、启动或执行，普通文件队列暂不可暂停。</p>}
          {connection?.pollingError && <Notice tone="warning">{connection.pollingError}</Notice>}
          <div className="sftp-task-scroll sk-scroll" role="region" aria-label="当前连接传输任务" tabIndex={0}>
            {currentTasks.length ? <ul>{currentTasks.map(task => taskRow(task))}</ul>
              : <p className="ssh-hint">{connected ? "使用系统选择器上传文件，或选择远端普通文件下载。每个连接串行传输，目录操作仍可使用。" : "当前没有文件传输。"}</p>}
          </div>
          {!!connection?.previousTasks.length && <details><summary>上次连接的任务记录</summary><div className="sftp-task-scroll sk-scroll" role="region" aria-label="上次连接传输任务" tabIndex={0}><ul>{connection.previousTasks.map(task => taskRow(task, true))}</ul></div></details>}
        </section>}
        </div>
        </div>}
        </>}
      </div>
    </Surface>
    <EmbeddedDialog title="复制到远端目录" open={open && copyChoice !== null && !interactionBlocked}
      modal={false} dismissOnOutsidePointer={false}
      onOpenChange={value => { if (!value) setCopyChoice(null); }}
      footer={<><Button variant="secondary" onClick={() => setCopyChoice(null)}>取消</Button>
        <Button disabled={!copyChoice?.destination} onClick={() => void submitRemoteCopy()}>复制文件</Button></>}>
      {copyChoice && <div className="sftp-confirm">
        <p>来源主机 · {connection?.host.name}</p>
        <div className="sftp-confirm-items sk-scroll" role="region" aria-label="复制来源文件" tabIndex={0}>
          <ul>{copyChoice.entries.map(entry => <li key={entry.path} className="sftp-path">{displayRemote(entry.path)}</li>)}</ul>
        </div>
        <SelectField label="目标主机与目录" value={copyChoice.destination} onValueChange={destination => setCopyChoice(current => current && { ...current, destination })}
          options={[{ value: "", label: "选择已核实的远端目录", disabled: true }, ...copyChoice.destinations.map((target, index) => ({
            value: String(index + 1), label: target.label,
          }))]} />
        {!!copyChoice.destination && <p className="sftp-path">{copyChoice.destinations[Number(copyChoice.destination) - 1]?.label}</p>}
        <p className="ssh-hint">仅复制普通文件。已存在的目标文件会保留。</p>
      </div>}
    </EmbeddedDialog>
    <EmbeddedDialog title={options ? fileOptionTitles[options] : ""} open={optionsOpen} modal={false} onOpenChange={value => { if (!value) setOptions(null); }}>
      {options === "path" && connected && <form className="sftp-path-entry" onSubmit={event => { event.preventDefault(); navigate(pathDraft); setOptions(null); }}>
        <TextField label="远端路径" value={pathDraft} onChange={event => setPathDraft(event.target.value)} /><Button type="submit" disabled={!pathDraft}>前往</Button>
      </form>}
      {options === "sort" && <SelectField label="排序方式" value={sort} onValueChange={value => { setSort(value); setOptions(null); }}
        options={[{ value: "name-asc", label: "名称升序" }, { value: "name-desc", label: "名称降序" }, { value: "size-asc", label: "大小升序" }, { value: "size-desc", label: "大小降序" }, { value: "modified-asc", label: "修改时间升序" }, { value: "modified-desc", label: "修改时间降序" }]} />}
      {options === "rate" && connection && manager.setTransferLimit && <form className="sftp-file-connection-details" onSubmit={event => {
        event.preventDefault();
        if (!validRate || busyHere || Number(rateDraft) === (connection.transferLimit ?? 0)) return;
        const limit = Number(rateDraft);
        const jobId = connection.jobId;
        setRateError(null);
        void perform(jobId, async () => {
          try {
            await manager.setTransferLimit!(jobId, limit);
          } catch (reason) {
            setRateError({ jobId, message: String(reason) });
          }
        });
      }}>
        <TextField label="每秒复制上限（MiB）" description="请输入 0 至 256 的整数，0 表示不限速。仅对当前连接的复制阶段生效，目录扫描和完整性校验按各自的速度运行。"
          inputMode="numeric" maxLength={3} disabled={busyHere} value={rateDraft} onChange={event => { setRateDraft(event.target.value); setRateError(null); }} />
        <p className="ssh-hint" role="status">{connection.transferLimit ? `当前复制上限 ${connection.transferLimit} MiB/s` : "当前复制阶段不限速"}</p>
        {rateError?.jobId === connection.jobId && <Notice tone="danger">{rateError.message}</Notice>}
        <Button type="submit" size="sm" disabled={!validRate || busyHere || Number(rateDraft) === (connection.transferLimit ?? 0)}>应用限速</Button>
      </form>}
      {options === "connection" && connection && <div className="sftp-file-connection-details">
        <strong>{status.detail ?? status.text}</strong>
        <span>{sftpEndpointText(connection.host, connection.job?.effectiveConfig)}</span>{reconnectControl?.("sftp", hostId, connection.jobId)}
        {connectionErrors.map(message => <Notice key={message} tone="danger" announce={false}>{message}</Notice>)}
        {!!connection.job?.output.length && <details><summary>连接诊断</summary><pre className="sftp-diagnostic sk-scroll">{connection.job.output.map(item => item.text).join("")}</pre></details>}
      </div>}
    </EmbeddedDialog>
    <Dialog ref={propertiesDialog} nativeKind="sftp-properties" activationKey={propertiesIntent} nativeSource={fileProperties ? JSON.stringify([fileProperties.jobId, fileProperties.path, fileProperties.requestId]) : undefined}
      title="文件属性" open={fileProperties !== null} modal={false} onOpenChange={value => { if (!value) setProperties(null); }}
      footer={<Button variant="secondary" onClick={() => setProperties(null)}>关闭属性</Button>}>
      {fileProperties && <dl className="sftp-properties">
        <dt>远端路径</dt><dd className="sftp-path">{displayRemote(fileProperties.path)}</dd>
        <dt>类型</dt><dd>{kinds[fileProperties.kind] ?? "未知"}</dd>
        <dt>大小</dt><dd>{bytes(fileProperties.size)}</dd>
        <dt>修改时间</dt><dd>{fileProperties.modified === null ? "未知" : new Date(fileProperties.modified * 1000).toLocaleString("zh-CN")}</dd>
        <dt>权限</dt><dd>{fileProperties.permissions === null ? "未知" : (fileProperties.permissions & 0o7777).toString(8).padStart(4,"0")}</dd>
      </dl>}
    </Dialog>
    <Dialog nativeKind="sftp-confirm" nativeSource={confirmation ? JSON.stringify([confirmation.kind,confirmation.jobId,confirmation.path,confirmation.names,confirmation.task?.id]) : ""} nativeBusy={busyConfirmation} open={confirmation !== null && !interactionBlocked} dismissOnOutsidePointer={false} onOpenChange={value => { if (!value && !busyConfirmation) setConfirmation(null); }} title={title}
      footer={<><Button variant="secondary" disabled={busyConfirmation} onClick={() => setConfirmation(null)}>取消</Button><Button type="submit" form="sftp-confirm-form" disabled={busyConfirmation || !!confirmation && !["disconnect"].includes(confirmation.kind) && !connections.some(value => value.jobId === confirmation.jobId && sftpConnected(value))}>确认{confirmation?.kind === "delete" ? "删除" : confirmation?.kind === "overwrite" ? "覆盖" : ""}</Button></>}>
      {confirmation && <form id="sftp-confirm-form" onSubmit={event => confirm(event)} className="sftp-confirm">
        <p>主机：{confirmation.host.name} · {confirmation.endpoint}</p><p className="sftp-path">路径：{displayRemote(confirmation.path)}</p>
        {!!confirmation.names.length && <div className="sftp-confirm-items sk-scroll" role="region" aria-label="待确认项目" tabIndex={0}><ul>{confirmation.names.map(value => <li key={value}>{displayRemote(value)}</li>)}</ul></div>}
        {confirmation.kind === "delete" && <Notice tone="warning">将删除所选文件、链接本身或空目录。非空目录会报错，不会递归删除。</Notice>}
        {confirmation.kind === "disconnect" && <Notice tone="warning">这些活动及排队任务将停止。普通文件保留可用恢复资料，重新连接后需手动选择连接及文件；临时文件可能残留，请按任务结果核实。安全模式目录批次保留可用计划及确认前缀；未封存计划只能重新扫描建立基线。</Notice>}
        {confirmation.kind === "link" && <Notice tone="warning">确认解析并进入此符号链接？解析后将显示服务器返回的实际目录路径。</Notice>}
        {confirmation.kind === "overwrite" && <Notice tone="warning">明确覆盖以下{confirmation.task?.direction === "download" ? "本地" : "远端"}目标：<span className="sftp-path">{target ? confirmation.task?.direction === "download" ? target : displayRemote(target) : "目标不可用"}</span>。完成后以本次文件替换目标；不会先删除原文件。</Notice>}
        {["mkdir", "rename", "retry-name"].includes(confirmation.kind) && <TextField label={confirmation.kind === "retry-name" && confirmation.task?.direction === "download" ? "新的本地文件名" : "新的远端名称"} value={name} onChange={event => setName(event.target.value)} maxLength={4096} autoFocus required />}
        {confirmation.kind === "rename" && <p className="ssh-hint">拒绝覆盖已有条目；重命名链接作用于链接本身。</p>}
        {error?.hostId === confirmation.host.id && <Notice tone="danger">{error.message}</Notice>}
      </form>}
    </Dialog>
    <Dialog nativeKind="sftp-history" activationKey={historyConfirmationIntent} nativeSource={historyConfirmation ? JSON.stringify([historyConfirmation.id,historyConfirmation.updatedAt]) : ""} nativeBusy={historyAcknowledging} open={historyConfirmation !== null && !interactionBlocked} modal={false} dismissOnOutsidePointer={false} onOpenChange={value => { if (!value && !historyAcknowledging) setHistoryConfirmation(null); }} title="确认人工核实/处理历史"
      footer={<><Button variant="secondary" disabled={historyAcknowledging} onClick={() => setHistoryConfirmation(null)}>取消</Button><Button disabled={historyAcknowledging} onClick={() => void acknowledgeHistory()}>确认已人工核实/处理</Button></>}>
      {historyConfirmation && <div className="sftp-confirm">
        <p className="sftp-path">原目标：{displayRemote(historyConfirmation.target.label)}{`\n`}{displayRemote(historyConfirmation.target.user)}@{displayRemote(historyConfirmation.target.address)}:{historyConfirmation.target.port}{historyConfirmation.target.sshAlias ? `\nSSH config 别名：${displayRemote(historyConfirmation.target.sshAlias)}` : ""}{historyConfirmation.target.hostId ? `\n原主机 ID：${displayRemote(historyConfirmation.target.hostId)}` : ""}</p>
        <p>原结果：{taskStates[historyConfirmation.state] ?? historyConfirmation.state} · {historyPhases[historyConfirmation.phase] ?? historyConfirmation.phase}</p>
        {historyConfirmation.message && <p className="sftp-path">{historyConfirmation.message}</p>}
        <Notice tone="warning">请先人工核实原目标及这些精确路径。此确认只记录您已核实或处理，保留原结果；不会连接、重试、覆盖或清理文件。</Notice>
        {historyPaths(historyConfirmation, false)}
        {historyFeedback && <Notice tone="danger">{historyFeedback}</Notice>}
      </div>}
    </Dialog>
    <Dialog nativeKind="sftp-tree-recovery" nativeSource={treeRecoveryAction ? JSON.stringify([treeRecoveryAction.abandon,treeRecoveryAction.record]) : ""} nativeBusy={treeRecoveryBusy} open={treeRecoveryAction !== null && !interactionBlocked} dismissOnOutsidePointer={false} onOpenChange={value => { if (!value && !treeRecoveryBusy) setTreeRecoveryAction(null); }} title={treeRecoveryAction?.abandon ? "确认放弃目录恢复资格" : treeRecoveryAction?.record.sealed ? "确认校验并恢复目录批次" : "确认重新扫描并建立基线"}
      footer={<><Button variant="secondary" disabled={treeRecoveryBusy} onClick={() => setTreeRecoveryAction(null)}>取消</Button><Button disabled={!treeRecoveryActionFresh || treeRecoveryBusy || !treeRecoveryAcknowledged || !treeRecoveryAction?.abandon && !treeRecoveryConnections.some(value => value.jobId === treeRecoveryJobId)} onClick={() => confirmTreeRecovery()}>{treeRecoveryBusy ? "正在选择目录或校验…" : treeRecoveryAction?.abandon ? "确认放弃目录恢复资格" : treeRecoveryAction?.record.sealed ? "选择原目录并校验恢复" : "选择原目录并重新扫描"}</Button></>}>
      {treeRecoveryAction && <div className="sftp-confirm">
        {!treeRecoveryActionFresh && !treeRecoveryBusy && <Notice tone="warning">本次确认引用的目录恢复资料尚未更新或已被刷新。请取消并从最新页面重新选择操作。</Notice>}
        <p className="sftp-path">原目标：{displayRemote(treeRecoveryAction.record.target.label)} · {displayRemote(treeRecoveryAction.record.target.user)}@{displayRemote(treeRecoveryAction.record.target.address)}:{treeRecoveryAction.record.target.port}</p>
        <p className="sftp-path">目录批次：{displayRemote(treeRecoveryAction.record.name)}</p>
        {treeRecoveryAction.abandon ? <>
          <Notice tone="warning">仅放弃原链恢复资格，保留旧临时文件、已发布文件及已创建目录，不连接或删除对象。人工核实不能恢复该资格。</Notice>
          <Checkbox label="我确认放弃目录恢复资格并保留旧对象" checked={treeRecoveryAcknowledged} disabled={treeRecoveryBusy} onCheckedChange={value => setTreeRecoveryAcknowledged(value === true)} />
        </> : <>
          <SelectField label="选择目录恢复的当前原目标连接" value={treeRecoveryJobId} onValueChange={setTreeRecoveryJobId} disabled={treeRecoveryBusy} options={[{ value: "", label: "请手动选择当前连接", disabled: true }, ...treeRecoveryConnections.map(value => ({ value: value.jobId, label: `${value.host.name} · ${sftpEndpointText(value.host, value.job?.effectiveConfig)}` }))]} />
          {!treeRecoveryConnections.length && <Notice tone="warning">没有可用的原目标连接。请先手动连接并重新认证原主机；连接不能有活动目录批次，普通文件队列须处于运行状态。</Notice>}
          <p className="ssh-hint">系统目录选择器将重新授权原本地根；根身份和映射必须一致，不能迁移目标或通过任意路径恢复。取消选择不创建新尝试。</p>
          <Notice tone="warning">{treeRecoveryAction.record.sealed ? "将对原清单所有可执行源、已完成目标及旧临时前缀做完整只读预检。任何内容差异或无法核实均阻止整批新写入，并刷新分页差异；处理后可重试。检查通过才创建新的执行尝试，旧临时对象保留，当前文件仅使用持久确认前缀。上传前缀复制需要 copy-data，不支持时停止。" : "原计划尚未封存，不能延续旧目录扫描游标。将重新扫描并完整读取所有可执行源文件建立新的内容基线；封存完成前目标保持零写入。"} 完整读取可能耗时并增加本地及远端流量。</Notice>
          <Checkbox label={treeRecoveryAction.record.sealed ? "我确认重新授权原目录并完成整批只读预检后恢复" : "我确认重新扫描原目录并建立新的完整基线"} checked={treeRecoveryAcknowledged} disabled={treeRecoveryBusy} onCheckedChange={value => setTreeRecoveryAcknowledged(value === true)} />
        </>}
      </div>}
    </Dialog>
    <Dialog nativeKind="sftp-recovery" nativeSource={recoveryAction ? JSON.stringify([recoveryAction.kind,recoveryAction.record]) : ""} nativeBusy={recoveryBusy} open={recoveryAction !== null && !interactionBlocked} dismissOnOutsidePointer={false} onOpenChange={value => { if (!value && !recoveryBusy) setRecoveryAction(null); }} title={recoveryAction?.kind === "abandon" ? "确认放弃恢复资格" : recoveryAction?.kind === "restart" ? "确认从头重新传输" : "确认校验并续传"}
      footer={<><Button variant="secondary" disabled={recoveryBusy} onClick={() => setRecoveryAction(null)}>取消</Button><Button disabled={!recoveryActionFresh || recoveryBusy || !recoveryAcknowledged || recoveryAction?.kind !== "abandon" && !recoveryConnections.some(value => value.jobId === recoveryJobId)} onClick={() => confirmRecovery()}>{recoveryBusy ? "正在选择文件或校验…" : recoveryAction?.kind === "abandon" ? "确认放弃恢复资格" : recoveryAction?.kind === "restart" ? recoveryOverwrite ? "确认覆盖并从头传输" : "选择文件并从头传输" : recoveryOverwrite ? "确认覆盖并校验续传" : "选择文件并校验续传"}</Button></>}>
      {recoveryAction && <div className="sftp-confirm">
        {!recoveryActionFresh && !recoveryBusy && <Notice tone="warning">本次确认引用的恢复资料尚未更新或已被刷新。请取消并从最新页面重新选择操作。</Notice>}
        <p className="sftp-path">原目标：{displayRemote(recoveryAction.record.target.label)}{`\n`}{displayRemote(recoveryAction.record.target.user)}@{displayRemote(recoveryAction.record.target.address)}:{recoveryAction.record.target.port}{recoveryAction.record.target.sshAlias ? `\nSSH config 别名：${displayRemote(recoveryAction.record.target.sshAlias)}` : ""}</p>
        <p className="sftp-path">原最终目标：{recoveryAction.record.destination ? displayRemote(recoveryAction.record.destination) : "未记录"}{`\n`}旧临时文件：{recoveryAction.record.temporary ? displayRemote(recoveryAction.record.temporary) : "未记录"}</p>
        {recoveryAction.kind === "abandon" ? <>
          <Notice tone="warning">仅放弃此记录的恢复资格，不连接服务器，不删除旧临时文件、源文件或最终目标。此操作不能恢复资格。</Notice>
          <Checkbox label="我确认放弃此记录的恢复资格，保留文件供人工处理" checked={recoveryAcknowledged} onCheckedChange={value => setRecoveryAcknowledged(value === true)} />
        </> : <>
          <SelectField label="选择当前已连接的原目标" value={recoveryJobId} onValueChange={setRecoveryJobId} disabled={recoveryBusy} options={[{ value: "", label: "请手动选择当前连接", disabled: true }, ...recoveryConnections.map(value => ({ value: value.jobId, label: `${value.host.name} · ${sftpEndpointText(value.host, value.job?.effectiveConfig)}` }))]} />
          {!recoveryConnections.length && <Notice tone="warning">没有与原目标一致的已就绪连接。请取消后自行连接原主机并重新认证，再打开此操作。</Notice>}
          <p className="ssh-hint">{recoveryAction.record.direction === "upload" ? "系统选择器将要求重新选择本地源文件。" : recoveryAction.kind === "resume" ? "系统选择器将先要求选择旧本地临时文件，再选择最终保存位置；旧文件只读。默认拒绝覆盖已存在目标；冲突后需重新核实并确认实际保存路径。" : "系统选择器将要求选择新的最终保存位置。默认拒绝覆盖已存在目标；冲突后需重新核实并确认实际保存路径。"}</p>
          {recoveryAction.kind === "resume" ? <Notice tone="warning">将重新读取完整源文件并校验 SHA-256，同时核实检查点前缀；下载校验会额外读取完整远端源文件。旧临时文件只读复制到本次新临时文件，始终保留。上传续传需要服务器支持 copy-data；不支持或校验失败时停留在此，不会自动从头传输。</Notice> : <Notice tone="warning">将从 0 开始新的传输尝试，旧临时文件保留。{recoveryAction.record.state === "uncertain" ? "原发布结果未确定，请先人工核实精确最终目标；新尝试不会重放原发布。" : "请明确确认后再选择文件。"}</Notice>}
          {recoveryAction.record.direction === "upload" && recoveryAction.record.destination && <Checkbox label={`明确允许完成后原子覆盖远端目标：${displayRemote(recoveryAction.record.destination)}`} checked={recoveryOverwrite} disabled={recoveryBusy} onCheckedChange={value => setRecoveryOverwrite(value === true)} />}
          {recoveryAction.record.direction === "download" && recoveryOverwriteTarget && <>
            <Notice tone="warning">实际选择的本地目标已存在：<span className="sftp-path">{displayRemote(recoveryOverwriteTarget)}</span>。本次尚未创建新传输或修改目标。可取消、另选新名称，或明确确认覆盖此路径；再次选择保存位置仍需与已确认路径完全一致。</Notice>
            <Checkbox label={`明确允许完成后原子覆盖本地目标：${displayRemote(recoveryOverwriteTarget)}`} checked={recoveryOverwrite} disabled={recoveryBusy} onCheckedChange={value => setRecoveryOverwrite(value === true)} />
          </>}
          <Checkbox label={recoveryAction.record.state === "uncertain" ? "我已人工核实原目标，并确认从头创建新传输" : recoveryAction.kind === "resume" ? "我确认重新选择文件并进行完整校验后续传" : "我确认从 0 开始新的传输，保留旧临时文件"} checked={recoveryAcknowledged} disabled={recoveryBusy} onCheckedChange={value => setRecoveryAcknowledged(value === true)} />
        </>}
        {recoveryFeedback && <Notice tone="danger">{recoveryFeedback}</Notice>}
      </div>}
    </Dialog>
    {maintenance.dialogs}
  </>;
});
