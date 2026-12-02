import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, Checkbox, Notice, SelectField, TextField } from "@sukit/primitives";
import { NativeDialog as Dialog, useNativeWindows } from "./native-windows";
import { NativeAsyncAction, NativeSftpMaintenanceAction, NativeSftpMaintenanceCancel } from "./native-view-protocol";
import { SftpTextEditor } from "./SftpTextEditor";
import { isDesktop } from "./ssh";
import { directoryAt, displayRemote, remoteJoin, remoteParent, sftpConnected, sftpEditorTarget, type SftpConnection } from "./sftp-files";
import { sftpEndpointMatches } from "./sftp-target";
import type { SftpFilesPort } from "./SftpFiles";
import type { SftpEditorMetadata } from "./sftp-editor-model";
import { sftpMaintenanceActions, sftpMaintenanceStates, sftpMode, sftpModeBits, sftpModeText, type SftpMaintenancePage, type SftpMaintenanceSummary, type SftpModeResult } from "./sftp-maintenance";

const emptyDocuments: readonly SftpEditorMetadata[] = [];
const emptySnapshot = () => emptyDocuments;
const emptySubscribe = () => () => {};
interface Options { manager: SftpFilesPort; connection?: SftpConnection; ready: boolean; blocked: boolean; refresh(jobId: string, parents: readonly string[]): void }
interface EditorProject { jobId: string; root: string; path: string; page: number }
const projectPageSize = 128;

/** The owning SFTP component renders these nodes inside its existing surfaces. */
export function useSftpMaintenance({ manager, connection, ready, blocked, refresh }: Options) {
  const documents = manager.editorDocuments;
  const windows = useNativeWindows();
  const drafts = useSyncExternalStore(documents?.subscribe ?? emptySubscribe, documents?.getSnapshot ?? emptySnapshot);
  const [docId, setDocId] = useState<string | null>(null);
  const [project, setProject] = useState<EditorProject | null>(null);
  const latestProject = useRef(project);
  latestProject.current = project;
  const [closeDocId, setCloseDocId] = useState<string | null>(null);
  const [panel, setPanel] = useState<"permissions" | "plan" | "forget" | null>(null);
  const [mode, setMode] = useState("0644");
  const [selection, setSelection] = useState<Array<{ path: string; kind: string }>>([]);
  const [plan, setPlan] = useState<SftpMaintenanceSummary | null>(null);
  const [page, setPage] = useState<SftpMaintenancePage | null>(null);
  const [cursors, setCursors] = useState([0]);
  const [plans, setPlans] = useState<SftpMaintenanceSummary[]>([]);
  const [plansRead, setPlansRead] = useState(false);
  const [planCursors, setPlanCursors] = useState([0]);
  const [plansNext, setPlansNext] = useState<number | null>(null);
  const [direction, setDirection] = useState("upload");
  const [acceptCleanup, setAcceptCleanup] = useState(false);
  const [accepted, setAccepted] = useState(false);
  const [extrasOnly, setExtrasOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [operationJobId, setOperationJobId] = useState("");
  const operation = useRef<string | null>(null);
  const [error, setError] = useState("");
  const [modeResults, setModeResults] = useState<SftpModeResult[]>([]);
  const [boundJobId, setBoundJobId] = useState("");
  const [maintenanceIntent, setMaintenanceIntent] = useState(0);
  const [editorIntent, setEditorIntent] = useState(0);
  const [rebindApproval, setRebindApproval] = useState("");
  const activeDoc = drafts.find(document => document.docId === docId);
  const closingDoc = drafts.find(document => document.docId === closeDocId);
  const available = ready && !blocked && !busy && !!manager.maintenance;
  const modeValue = sftpMode(mode);
  const currentJobId = connection?.jobId ?? "";
  const editorNeedsRebind = !!activeDoc && (activeDoc.restored || activeDoc.jobId !== currentJobId);
  const currentEditorTarget = connection ? sftpEditorTarget(connection) : undefined;
  const rebindContextKey = activeDoc ? JSON.stringify([
    activeDoc.docId, activeDoc.jobId, currentJobId,
    activeDoc.target.securityContext, currentEditorTarget?.securityContext,
  ]) : "";
  const rebindContextChanged = !!activeDoc && activeDoc.target.securityContext !== currentEditorTarget?.securityContext;
  const rebindContextApproved = rebindApproval === rebindContextKey;
  const targetMatches = !plan || panel === "permissions" || !!connection && plan.target.hostId === connection.host.id && sftpEndpointMatches(plan.target, connection.host, connection.job?.effectiveConfig) && ((plan.target.configRevision ?? null) === (connection.configRevision ?? null) || !!plan.target.configRevision && plan.target.configRevision === connection.legacyConfigRevision);
  const freshness = !!connection && sftpConnected(connection) && boundJobId === currentJobId && targetMatches;
  useEffect(() => {
    setMirrorPath("");
    if (!busy) { setPanel(null); setPlan(null); setPage(null); setPlans([]); setError(""); setBoundJobId(""); }
  }, [currentJobId]);
  useEffect(() => { if (!docId) setProject(null); }, [docId]);

  async function run(action: () => Promise<void>, jobId = currentJobId): Promise<void> {
    if (operation.current !== null) return;
    operation.current = jobId;
    setOperationJobId(jobId); setBusy(true); setError("");
    try { await action(); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { operation.current = null; setBusy(false); setOperationJobId(""); }
  }
  async function request<T>(requestValue: Record<string, unknown>, jobId = currentJobId): Promise<T> {
    if (!jobId || !manager.maintenance) throw new Error("当前文件连接不可执行维护操作。");
    return await manager.maintenance<T>(jobId, requestValue);
  }
  async function showPlan(summary: SftpMaintenanceSummary, jobId = currentJobId): Promise<void> {
    setBoundJobId(jobId); setPlan(summary); setPage(null); setPanel("plan"); setMaintenanceIntent(n => n + 1); setCursors([0]); setAcceptCleanup(false); setAccepted(false); setExtrasOnly(false);
    const next = await readPage(summary.id, 0, jobId, false);
    setPage(next); setPlan(next.plan);
  }
  async function readPage(planId: string, cursor: number, jobId = boundJobId, filter = extrasOnly): Promise<SftpMaintenancePage> {
    return manager.maintenancePlanPage ? await manager.maintenancePlanPage(planId, cursor, filter) : await request<SftpMaintenancePage>({ type: "page", planId, cursor }, jobId);
  }
  async function readPlans(cursor = 0, back = false): Promise<void> {
    if (!isDesktop()) throw new Error("请使用 Windows 桌面应用查看本地维护计划。");
    if (!manager.maintenancePlans) throw new Error("本地计划入口不可用。");
    const result = await manager.maintenancePlans(cursor);
    setPlans(result.plans); setPlansNext(result.next); setPlansRead(true);
    setPlanCursors(previous => back ? previous.slice(0, -1) : cursor === 0 ? [0] : [...previous, cursor]);
    if (result.issues.length) setError(result.issues.join("\n"));
  }
  async function movePage(cursor: number, back: boolean): Promise<void> {
    if (!plan) return;
    await run(async () => {
      const next = await readPage(plan.id, cursor);
      setPage(next); setPlan(next.plan); setCursors(old => back ? old.slice(0, -1) : [...old, cursor]);
    }, "");
  }
  function permissions(items: Array<{path: string; kind: string; permissions: number | null}>): void {
    if (!connection || !available) return;
    setSelection(items.map(({path,kind}) => ({path,kind})));
    setMode(items.length === 1 && items[0].permissions !== null ? sftpModeText(items[0].permissions) : "0644");
    setBoundJobId(connection.jobId); setModeResults([]); setPanel("permissions"); setMaintenanceIntent(n => n + 1); setError("");
  }
  async function askClose(id: string): Promise<void> {
    const document = documents?.getSnapshot().find(value => value.docId === id);
    if (!document) return;
    if (document.saving) throw new Error("保存正在进行，请等待回执后关闭。");
    if (document.dirty || document.uncertainPath) setCloseDocId(id);
    else { await documents!.discard(id); setDocId(null); }
  }
  async function selectDoc(id: string): Promise<void> {
    const input = docId && docId !== id ? windows.flushInputs() : null;
    try { await input?.completion; setDocId(id); setEditorIntent(n => n + 1); }
    finally { await input?.release(); }
  }
  async function finishClose(decision: "save" | "discard"): Promise<void> {
    if (!closeDocId || !documents) return;
    await run(async () => { if (await documents.close(closeDocId, decision)) { setCloseDocId(null); setDocId(null); } }, closingDoc?.jobId);
  }
  const [mirrorPath, setMirrorPath] = useState("");
  function editText(path: string) {
    if (available && manager.openEditor) void run(async () => selectDoc(await manager.openEditor!(currentJobId, path)));
  }
  function deletePlan(paths: string[]) {
    if (available) void run(async () => {
      const summary = await request<SftpMaintenanceSummary>({ type: "planDelete", paths });
      await showPlan(summary);
    });
  }
  const actions = <section className="sftp-maintenance-actions" aria-label="SFTP文件维护">
    {mirrorPath && available && <div className="sftp-connection-options">
      <p className="sftp-path">{displayRemote(mirrorPath)}</p>
      <SelectField label="单向镜像方向" value={direction} onValueChange={setDirection} options={[{ value: "upload", label: "本地到远端" }, { value: "download", label: "远端到本地" }]} />
      <NativeSftpMaintenanceAction action="planMirror" jobId={currentJobId} disabled={busy} onExecute={() => run(async () => {
        const summary = await windows.withPicker(undefined, () => request<SftpMaintenanceSummary>({ type: "planMirror", direction, remote: mirrorPath }));
        setMirrorPath(""); await showPlan(summary);
      })} /><Button size="sm" variant="ghost" onClick={() => setMirrorPath("")}>取消</Button>
    </div>}
    <div className="sftp-actions">
      {busy && operationJobId && <NativeSftpMaintenanceCancel key={operationJobId} onCancel={() => manager.cancelMaintenance?.(operationJobId).catch(reason => setError(String(reason)))} />}
    </div>
    {busy && <p role="status" className="ssh-hint">正在扫描、校验或执行维护。取消后等待已派发请求回执。</p>}
    {error && !panel && !closeDocId && <Notice tone="danger">{error}</Notice>}
    {plansRead && !plans.length && <p className="ssh-hint" role="status">当前页没有可读取的本地维护计划。</p>}
    {plansRead && (!!plans.length || plansNext !== null || planCursors.length > 1) && <><ul className="sftp-maintenance-plans">{plans.map(summary => <li key={summary.id}><Button size="sm" variant="ghost" disabled={busy || blocked} onClick={() => void run(() => showPlan(summary), "")}>{summary.target.label} · {summary.kind === "delete" ? "递归删除" : summary.kind === "mirrorupload" ? "本地到远端镜像" : "远端到本地镜像"} · {summary.total}项 · {sftpMaintenanceStates[summary.state] ?? summary.state} · {summary.id}</Button></li>)}</ul><div className="sftp-actions"><Button size="sm" variant="secondary" disabled={busy || planCursors.length < 2} onClick={() => void run(() => readPlans(planCursors[planCursors.length - 2], true), "")}>本地计划上一页</Button><span>本地计划第{planCursors.length}页</span><Button size="sm" variant="secondary" disabled={busy || plansNext === null} onClick={() => void run(() => readPlans(plansNext!), "")}>本地计划下一页</Button></div></>}
  </section>;
  const displayMetadata = activeDoc ? (({ target: _target, ...metadata }) => metadata)(activeDoc) : null;
  const editor = activeDoc && documents ? documents.bindDocument(activeDoc.docId) : null;
  const editorChoices = available && connection?.directoryValid && !connection.listing
    ? connection.entries.filter(item => item.kind === "file" && remoteJoin(connection.path, item.name) !== activeDoc?.path).slice(0, 128)
    : [];
  function openEditorChoice(name: string) {
    const latest = manager.getSnapshot().find(item => item.jobId === connection?.jobId);
    if (!latest || !sftpConnected(latest) || latest.path !== connection?.path || latest.requestId !== connection?.requestId
      || !latest.directoryValid || latest.listing || !latest.entries.some(item => item.name === name && item.kind === "file")) {
      setError("远端目录已变化，请刷新后重新选择文件。");
      return;
    }
    editText(remoteJoin(latest.path, name));
  }
  const projectConnected = !!project && project.jobId === currentJobId && sftpConnected(connection);
  const projectDirectory = projectConnected && connection ? directoryAt(connection, project.path) : undefined;
  const projectEntries = projectDirectory?.directoryValid && !projectDirectory.listing
    ? projectDirectory.entries.filter(item => item.kind === "directory" || item.kind === "file") : [];
  const projectPage = Math.min(project?.page ?? 0, Math.max(0, Math.ceil(projectEntries.length / projectPageSize) - 1));
  function chooseProjectRoot() {
    const latest = manager.getSnapshot().find(item => item.jobId === currentJobId);
    if (!available || !latest || !sftpConnected(latest) || latest.path !== connection?.path || !latest.directoryValid
      || latest.listing || latest.requestId !== connection.requestId) {
      setError("当前目录已变化，请重新选择项目根目录。");
      return;
    }
    setError("");
    setProject({ jobId: latest.jobId, root: latest.path, path: latest.path, page: 0 });
  }
  function navigateProject(action: "up" | "reload" | "more" | "entry", name?: string) {
    if (!project || !available || latestProject.current !== project || project.jobId !== currentJobId) return;
    setError("");
    try {
      const latest = manager.getSnapshot().find(item => item.jobId === project.jobId);
      if (!latest || !sftpConnected(latest)) throw new Error("项目连接已变化，请重新选择项目根目录。");
      const directory = directoryAt(latest, project.path);
      if (directory?.requestId !== projectDirectory?.requestId || directory?.listing) throw new Error("项目目录正在更新，请重新选择。");
      let path = project.path;
      if (action === "entry") {
        const entry = directory?.directoryValid && directory.entries.find(item => item.name === name);
        if (!entry || (entry.kind !== "file" && entry.kind !== "directory")) throw new Error("当前项目项已变化，请刷新目录。");
        path = remoteJoin(path, entry.name);
        if (entry.kind === "file") { editText(path); return; }
      } else if (action === "up") {
        if (path === project.root) return;
        path = remoteParent(path);
      }
      if (path !== project.root && !path.startsWith(project.root === "/" ? "/" : project.root + "/")) throw new Error("项目路径超出所选根目录。");
      const targetDirectory = directoryAt(latest, path);
      if (action === "more") {
        if (!directory?.directoryValid || !directory.more) return;
        manager.list(latest.jobId, path, true, directory.requestId, true);
      } else {
        if (action === "reload" || !targetDirectory) manager.list(latest.jobId, path, false, undefined, true);
        setProject({ ...project, path, page: 0 });
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
  }
  const dialogs = <>
    <Dialog nativeKind="sftp-maintenance" activationKey={maintenanceIntent} nativeSource={panel ? JSON.stringify([panel, boundJobId, plan?.id, selection]) : ""} nativeBusy={busy} open={panel !== null && !blocked} dismissOnOutsidePointer={false} onOpenChange={open => { if (!open && !busy) setPanel(null); }} title={panel === "forget" ? "移除本地维护计划" : panel === "permissions" ? "修改所选项目POSIX权限" : plan?.kind === "delete" ? "递归删除完整计划" : "单向镜像完整计划"}>
      {panel === "permissions" && <div className="sftp-confirm">
        <p>仅修改所选普通文件或真实目录本身的POSIX mode。</p>
        <div className="sftp-confirm-items sk-scroll" role="region" aria-label="权限修改范围" tabIndex={0}><ul>{selection.map(item => <li key={item.path} className="sftp-path">{displayRemote(item.path)} · {item.kind}</li>)}</ul></div>
        <TextField label="八进制权限（0000–7777）" value={mode} disabled={busy} onChange={event => setMode(event.target.value)} inputMode="numeric" maxLength={4} />
        <div className="sftp-mode-grid">{sftpModeBits.map(({ label, bit }) => <Checkbox key={bit} label={label} disabled={busy} checked={modeValue !== null && (modeValue & bit) !== 0} onCheckedChange={checked => setMode(sftpModeText(checked ? (modeValue ?? 0) | bit : (modeValue ?? 0) & ~bit))} />)}</div>
        <Notice tone="warning">符号链接及选择后类型变化会停止该项。只发送权限字段，逐项回读服务端实际值。SFTP v3路径检查与修改之间仍存在外部并发窗口。</Notice>
        <Button disabled={!freshness || busy || modeValue === null} onClick={() => void run(async () => { const result = await request<{ results: SftpModeResult[] }>({ type: "chmod", entries: selection, mode: modeValue }, boundJobId); setModeResults(result.results); refresh(boundJobId, selection.map(item => remoteParent(item.path))); })}>确认修改所列项目权限</Button>
        {!!modeResults.length && <ul>{modeResults.map(item => <li key={item.path} className="sftp-path">{displayRemote(item.path)} · {sftpMaintenanceStates[item.result.state] ?? item.result.state}{item.result.permissions !== undefined ? ` · 实际 ${item.result.permissions === null ? "未知" : sftpModeText(item.result.permissions)}` : ""}{item.result.message ? ` · ${item.result.message}` : ""}</li>)}</ul>}
      </div>}
      {panel === "plan" && plan && <div className="sftp-confirm">
        <p>{plan.kind === "delete" ? "递归删除" : plan.kind === "mirrorupload" ? "本地到远端镜像" : "远端到本地镜像"} · {plan.total}项 · 已完成{plan.completed}项 · {sftpMaintenanceStates[plan.state] ?? plan.state}</p>
        <p className="sftp-path">计划 {plan.id}{"\n"}{plan.localLabel ? `本地根 ${plan.localLabel}\n` : ""}{plan.remote ? `远端根 ${displayRemote(plan.remote)}` : plan.roots.map(displayRemote).join("\n")}</p>
        <p className="sftp-path">原目标 {displayRemote(plan.target.label)} · {displayRemote(plan.target.user)}@{displayRemote(plan.target.address)}:{plan.target.port}{plan.target.sshAlias ? ` · ${displayRemote(plan.target.sshAlias)}` : ""}</p>
        {(plan.rootCount ?? plan.roots.length) > plan.roots.length && <p className="ssh-hint">原选择{plan.rootCount}个根，摘要列出前{plan.roots.length}个，完整路径见分页清单。</p>}
        <p>{Object.entries(plan.counts).map(([key, count]) => `${sftpMaintenanceActions[key] ?? key} ${count}项`).join(" · ")}</p>
        {plan.issues.map((issue, index) => <Notice tone="danger" key={index}>{issue}</Notice>)}
        {!!plan.counts.extra && <div className="sftp-actions"><Button size="sm" variant={extrasOnly ? "primary" : "secondary"} disabled={busy || !manager.maintenancePlanPage} onClick={() => void run(async () => { const next = await readPage(plan.id, 0, boundJobId, true); setExtrasOnly(true); setCursors([0]); setPage(next); }, "")}>单独查看目标多余项清单</Button><Button size="sm" variant="secondary" disabled={busy || !extrasOnly} onClick={() => void run(async () => { const next = await readPage(plan.id, 0, boundJobId, false); setExtrasOnly(false); setCursors([0]); setPage(next); }, "")}>完整计划清单</Button></div>}
        <div className="sftp-maintenance-preview sk-scroll" role="region" aria-label={extrasOnly ? "目标多余项独立分页清单" : "维护计划精确分页清单"} tabIndex={0}><ol start={(page?.cursor ?? 0) + 1}>{page?.entries.map(item => <li key={item.index}><span className="sftp-path">{displayRemote(item.path || "根目录本身")}</span><span>{sftpMaintenanceActions[item.action] ?? item.action} · {item.source?.kind ?? item.destination?.kind} · {sftpMaintenanceStates[item.result.state] ?? item.result.state}</span>{item.result.message && <p>{item.result.message}</p>}{item.result.temporary && <p className="sftp-path">临时对象 {displayRemote(item.result.temporary)}</p>}</li>)}</ol></div>
        <div className="sftp-actions"><Button size="sm" variant="secondary" disabled={busy || cursors.length < 2} onClick={() => void movePage(cursors[cursors.length - 2], true)}>上一页</Button><span>第{cursors.length}页 · 每页最多128项</span><Button size="sm" variant="secondary" disabled={busy || page?.next == null} onClick={() => void movePage(page!.next!, false)}>下一页</Button></div>
        <Notice tone="warning">执行前完成整批只读预检。新出现条目需要新的计划。取消停止后续派发，已派发项目以逐项回执为准。回执不明时保留证据并停止，该项目须人工核实。SFTP v3路径检查与修改之间存在外部并发窗口。</Notice>
        {plan.kind !== "delete" && <p className="ssh-hint">镜像只处理目录结构与文件内容。全部相关复制及发布确认完成后才清理目标多余项，任何扫描、复制或核实错误均停止清理。恢复执行重新选择原本地根，完整核对源、已完成目标与待操作目标。</p>}
        {!!plan.counts.extra && <Checkbox label={`明确接受本计划所列 ${plan.counts.extra} 项目标多余项删除`} checked={acceptCleanup} disabled={busy} onCheckedChange={value => setAcceptCleanup(value === true)} />}
        <Checkbox label="确认本次完整计划及精确范围" checked={accepted} disabled={busy || !page || plan.cleanupPending} onCheckedChange={value => setAccepted(value === true)} />
        {!freshness && <p className="ssh-hint">执行需要手动连接并选择原目标与原配置代际。本地材料可在此查看和移除。</p>}
        <NativeSftpMaintenanceAction key={`execute:${boundJobId}:${plan.id}`} action="execute" jobId={boundJobId} planId={plan.id} disabled={busy || !freshness || !accepted || !page || !!plan.counts.extra && !acceptCleanup || !!plan.counts.conflict || !!plan.counts.unknown || !!plan.issues.length || plan.uncertain || plan.cleanupPending || plan.state === "preparing" || plan.state === "completed"} onExecute={() => run(async () => {
          const result = await request<SftpMaintenanceSummary | { plan: SftpMaintenanceSummary; message: string }>({ type: "execute", planId: plan.id, acceptCleanup }, boundJobId);
          const summary = "plan" in result ? result.plan : result;
          setPlan(summary); const next = await readPage(plan.id, page?.cursor ?? 0); setPage(next); if ("message" in result) setError(result.message); refresh(boundJobId, plan.kind === "delete" ? plan.roots.map(remoteParent) : plan.kind === "mirrorupload" ? [plan.remote] : []);
        })} />
        <Button variant="secondary" disabled={busy || !plan.removable || !manager.forgetMaintenance} onClick={() => { setError(""); setPanel("forget"); }}>移除本地计划材料并释放容量</Button>
        {!plan.removable && <p className="ssh-hint">含执行中、部分结果、待核实结果或残余的材料需要保留核实，可从持久历史查看精确路径。</p>}
      </div>}
      {panel === "forget" && plan && <div className="sftp-confirm"><p className="sftp-path">计划 {plan.id}{"\n"}原目标 {displayRemote(plan.target.label)} · {displayRemote(plan.target.user)}@{displayRemote(plan.target.address)}:{plan.target.port}</p><p>移除该计划的本地计划文件、逐项结果和日志，并释放容量。独立操作历史可从持久历史入口查看。</p><div className="sftp-actions"><Button disabled={busy || !manager.forgetMaintenance || !plan.removable} onClick={() => void run(async () => { await manager.forgetMaintenance!(plan.id); setPanel(null); setPlan(null); setPage(null); await readPlans(); }, "")}>确认移除本地计划材料</Button><Button variant="secondary" disabled={busy} onClick={() => setPanel("plan")}>取消</Button></div></div>}
      {error && <Notice tone="danger">{error}</Notice>}
      {busy && operationJobId && <NativeSftpMaintenanceCancel key={operationJobId} onCancel={() => manager.cancelMaintenance?.(operationJobId).catch(reason => setError(String(reason)))} />}
    </Dialog>
    <Dialog nativeKind="sftp-editor" activationKey={editorIntent} nativeSource={activeDoc ? JSON.stringify([activeDoc.docId,activeDoc.jobId,activeDoc.target]) : ""} nativeBusy={activeDoc?.saving} open={!!activeDoc} onOpenChange={open => { if (!open && activeDoc) void askClose(activeDoc.docId).catch(reason => setError(String(reason))); }} title="内置文本编辑" size="wide" modal={false} dismissOnOutsidePointer={false}>
      {activeDoc && displayMetadata && documents && <>
        {!project && editorChoices.length > 0 && <SelectField label="打开当前目录中的文件" value="" onValueChange={openEditorChoice}
          options={[{ value: "", label: "选择其他文件", disabled: true },
            ...editorChoices.map(item => ({ value: item.name, label: displayRemote(item.name) }))]} />}
        <section className="sftp-editor-project" aria-label="远端项目导航">
          <div className="sftp-actions">
            <Button size="sm" variant="secondary" disabled={!available || !connection?.directoryValid || connection.listing}
              onClick={chooseProjectRoot}>{project ? "重新选择当前 SFTP 目录为项目根" : "以当前 SFTP 目录为项目根"}</Button>
            {project && <Button size="sm" variant="ghost" onClick={() => setProject(null)}>关闭项目导航</Button>}
          </div>
          {project && <>
            <p className="sftp-path">项目根 {displayRemote(project.root)}{"\n"}当前目录 {displayRemote(project.path)}</p>
            {!projectConnected ? <Notice tone="warning">项目连接已变化，请重新选择项目根目录。</Notice> : <>
              <div className="sftp-actions">
                <Button size="sm" variant="secondary" disabled={!available || project.path === project.root || projectDirectory?.listing}
                  onClick={() => navigateProject("up")}>项目上级目录</Button>
                <Button size="sm" variant="secondary" disabled={!available || projectDirectory?.listing} onClick={() => navigateProject("reload")}>刷新项目目录</Button>
              </div>
              {projectDirectory?.listing && <p role="status" className="ssh-hint">正在读取项目目录…</p>}
              {projectDirectory?.error && <Notice tone="warning">{projectDirectory.error}</Notice>}
              {projectDirectory?.directoryValid && !projectDirectory.listing && <SelectField label="打开项目文件或目录" value=""
                disabled={!available || !projectEntries.length} onValueChange={name => navigateProject("entry", name)}
                options={[{ value: "", label: projectEntries.length ? "选择项目项" : "此目录没有可打开的项目项", disabled: true },
                  ...projectEntries.slice(projectPage * projectPageSize, (projectPage + 1) * projectPageSize)
                    .map(item => ({ value: item.name, label: item.kind === "directory" ? `${displayRemote(item.name)}/` : displayRemote(item.name) }))]} />}
              {(projectEntries.length > projectPageSize || projectDirectory?.more) && <div className="sftp-actions">
                <Button size="sm" variant="secondary" disabled={!available || projectPage === 0}
                  onClick={() => setProject({ ...project, page: projectPage - 1 })}>上一组项目项</Button>
                <Button size="sm" variant="secondary" disabled={!available || projectEntries.length <= (projectPage + 1) * projectPageSize}
                  onClick={() => setProject({ ...project, page: projectPage + 1 })}>下一组项目项</Button>
                {projectDirectory?.more && <Button size="sm" variant="secondary" disabled={!available || projectDirectory.listing}
                  onClick={() => navigateProject("more")}>读取更多项目项</Button>}
              </div>}
            </>}
          </>}
        </section>
        {drafts.length > 1 && <div className="sftp-editor-tabs sk-scroll" role="group" aria-label="已打开的远端文件">
          {drafts.map(document => <Button size="sm" key={document.docId}
            variant={document.docId === activeDoc.docId ? "secondary" : "ghost"}
            aria-pressed={document.docId === activeDoc.docId}
            aria-label={`切换到文件 ${displayRemote(document.path)}`}
            aria-description={`${document.hostLabel}${document.dirty ? "，有未保存内容" : ""}`}
            disabled={blocked || busy || !!activeDoc.saving}
            onClick={() => { if (document.docId !== activeDoc.docId) void run(() => selectDoc(document.docId), ""); }}>
            <span className="sftp-editor-tab-name">{displayRemote(document.path.split("/").at(-1) || document.path)}</span>
            {document.dirty && <span className="sftp-editor-tab-dirty" aria-hidden="true" />}
          </Button>)}
        </div>}
        {editorNeedsRebind && <div>
          <Notice tone="warning">文件连接已变化或此稿来自本地恢复，请明确绑定当前原目标连接。保存前仍核对原完整 SHA。</Notice>
          <p className="sftp-path">原实际目标 {displayRemote(activeDoc.target.effectiveTarget ?? `${activeDoc.target.user}@${activeDoc.target.address}:${activeDoc.target.port}`)} · 安全代际 {activeDoc.target.securityContext?.slice(0, 16) ?? "旧稿未记录"}</p>
          <p className="sftp-path">当前实际目标 {currentEditorTarget ? displayRemote(currentEditorTarget.effectiveTarget!) : "等待连接"} · 安全代际 {currentEditorTarget?.securityContext?.slice(0, 16) ?? "尚未取得"}</p>
          {rebindContextChanged && currentEditorTarget?.securityContext && <Checkbox
            label="我已核对上述实际目标与安全代际，允许将此编辑稿绑定当前连接"
            checked={rebindContextApproved}
            onCheckedChange={checked => setRebindApproval(checked === true ? rebindContextKey : "")}
          />}
          <NativeAsyncAction
            actionId={JSON.stringify(["editor-rebind", rebindContextKey, rebindContextApproved])}
            label="绑定当前原目标连接"
            disabled={busy || activeDoc.saving || !connection || !sftpConnected(connection) || !manager.rebindEditor
              || rebindContextChanged && (!currentEditorTarget?.securityContext || !rebindContextApproved)}
            onExecute={() => run(async () => {
              const input = windows.flushInputs();
              try {
                await input.completion;
                await manager.rebindEditor!(activeDoc.docId, currentJobId, rebindContextApproved ? currentEditorTarget?.securityContext : undefined);
              } finally { await input.release(); }
            })}
          />
        </div>}
        {error && <Notice tone="danger">{error}</Notice>}
        {editor && <SftpTextEditor key={activeDoc.docId} docId={activeDoc.docId} version={activeDoc.version} metadata={displayMetadata} disabled={blocked} onRequestDocument={async () => editor.read()} onRequestHistory={async backward => editor.readHistory(backward)} onPatch={async patch => editor.patch(patch)} onSave={async (id, sequence) => { if (editorNeedsRebind) throw new Error("请先绑定当前原目标连接再保存。"); await editor.save(id, sequence); refresh(activeDoc.jobId, [remoteParent(activeDoc.path)]); }} onClose={async (id, sequence) => { editor.assert(id); if (editor.read().sequence !== sequence) throw new Error("最后输入尚未同步，请等待确认。"); await askClose(id); }} />}
      </>}
    </Dialog>
    <Dialog nativeKind="sftp-editor-close" nativeSource={closeDocId ?? ""} nativeBusy={busy || closingDoc?.saving} open={!!closingDoc && !blocked} dismissOnOutsidePointer={false} onOpenChange={open => { if (!open && !busy && !closingDoc?.saving) setCloseDocId(null); }} title="关闭未保存编辑稿">
      <p className="sftp-path">{closingDoc?.hostLabel}{"\n"}{closingDoc?.path}</p><p>此编辑稿含未保存内容。保存成功后关闭，保存失败时保留编辑稿。</p>
      {error && <Notice tone="danger">{error}</Notice>}
      <div className="sftp-actions"><Button disabled={busy || closingDoc?.saving || !!closingDoc?.uncertainPath} onClick={() => void finishClose("save")}>保存并关闭</Button><Button variant="secondary" disabled={busy || closingDoc?.saving} onClick={() => void finishClose("discard")}>丢弃编辑稿并关闭</Button><Button variant="secondary" disabled={busy || closingDoc?.saving} onClick={() => setCloseDocId(null)}>取消关闭</Button></div>
    </Dialog>
  </>;
  return { actions, dialogs, available, editText, permissions, deletePlan,
    mirror: (path: string) => { if (available) setMirrorPath(path); },
    readPlans: manager.maintenancePlans ? () => { void run(() => readPlans(), ""); } : undefined,
    drafts: drafts.map(document => ({ id: document.docId, label: displayRemote(document.path), open: () => { void run(() => selectDoc(document.docId)); } })),
    modal: panel !== null };
}
