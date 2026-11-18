import terminalThirdPartyNotices from "./terminal-third-party-notices.txt?raw";
import { NativeClipboardCopy } from "./native-view-protocol";
import { ApplicationLifecycle } from "./ApplicationLifecycle";
import { SharedRecoveryCoordinator } from "./shared-recovery";
import { useSharedRecoveryView, type ReconnectScope } from "./SharedRecovery";
import { SharedAuthentication, useSharedAuthentication } from "./SharedAuthentication";
import { SshConfigPreview } from "./SshConfigPreview";
import { SessionRecovery } from "./SessionRecovery";
import { managedSessionFor, readRecoveryStorage, saveRecoveryRecords, targetMatchesRecord,
  type ManagedSession, type RecoveryLayout, type RecoveryRecord } from "./session-recovery";
import { flushSync } from "react-dom";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent } from "react";
import {
  ActionButton,
  Badge,
  Checkbox,
  Button,
  DropdownMenu,
  IconButton,
  Notice,
  SelectField,
  SettingRow,
  TextField,
  ThemeProvider,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  useToast,
  useTheme,
  type DialogHandle,
} from "@mono-ui/core";
import {
  Server,
  Terminal,
} from "lucide-react";
import { TerminalPane } from "./TerminalPane";
import { TerminalSearch } from "./TerminalTools";
import { useShellCommandsView } from "./ShellCommands";
import { TerminalWorkflow } from "./terminal-workflow";
import { useTerminalWorkflowView, type WorkflowPage } from "./TerminalWorkflow";
import { TerminalActionMenu } from "./TerminalActionMenu";
import { TerminalRecordingManager } from "./terminal-recording";
import { SettingsCenter } from "./SettingsCenter";
import { useHostDefaultEncoding } from "./HostDefaultEncoding";
import { useRecordingPolicyView, useTerminalRecordingView } from "./TerminalRecordings";
import { commandApplies, prepareCommand, CommandRepositoryStore } from "./command-storage";
import { parseShellCapabilities, powerShellCapabilityProbe, shellCapabilityProbe, type ShellCapability } from "./shell-integration";
import { applyShellInstallation } from "./shell-installation";
import { loadShellIntegrationScript } from "./shell-scripts";
import { createShellExecutor } from "./shell-execution";
import { pasteNeedsConfirmation, resolveTerminalShortcut, type TerminalAction } from "./terminal-actions";
import { ConnectionPanel } from "./ConnectionPanel";
import { HostHome } from "./HostHome";
import { WorkspaceTabs } from "./WorkspaceTabs";
import { paneDropPositions, PaneDockingGuide, PaneDockingPreview, PaneDragHandle, TabReorderIndicator } from "./PaneDocking";
import { usePaneDocking } from "./use-pane-docking";
import { SplitSeparators } from "./SplitSeparators";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { WindowTheme } from "./WindowTheme";
import { SessionManager, type SessionSnapshot } from "./session-runtime";
import { ToolJobManager } from "./tool-runtime";
import { ToolConnectionCheck, ToolAuthenticationQueue } from "./ToolConnectionCheck";
import { LinuxMonitorManager } from "./linux-monitor-runtime";
import { LinuxHostMonitor } from "./LinuxHostMonitor";
import { PortForwardManager } from "./port-forwarding";
import { PortForwarding } from "./PortForwarding";
import { forwardStorageKey, readForwardStorage } from "./port-forward-storage";
import { SftpFilesManager } from "./sftp-files";
import { SftpFiles } from "./SftpFiles";
import { NativeDialog as Dialog, NativeWindowsProvider, useNativeWindows } from "./native-windows";
import { invoke } from "@tauri-apps/api/core";
import { BackgroundPanel } from "./BackgroundPanel";
import type { HostRowSession } from "./HostRow";
import {toolNames,toolRecords,type ToolKind,type ToolRecord,type ToolRequest,type ToolTarget} from './tool-workflow';
import { resolveTerminalColorScheme, terminalThemes } from "./terminal-theme";
import { createWorkspaceDocument, isTerminalSettings, MAX_RECENT_HOSTS, readSidebarPreference, readWorkspaceStorage,
  sidebarPreferenceKey, type WorkbenchSidebar, type WorkspaceStorageSnapshot } from "./workspace-storage";
import { useWorkspaceStorage } from "./use-workspace-storage";
import {
  activeWorkspaceTab,
  closeWorkspaceSession,
  createWorkspace,
  detachWorkspaceSession,
  dockWorkspaceTab,
  layoutWorkspaceNode,
  MAX_WORKSPACE_PANE_NUMBER,
  MAX_WORKSPACE_TABS,
  MIN_PANE_HEIGHT,
  MIN_PANE_WIDTH,
  openWorkspaceTab,
  moveWorkspaceSession,
  panesInNode,
  resizeWorkspaceSplit,
  reorderWorkspaceTab,
  selectWorkspaceSession,
  separateWorkspaceTab,
  SPLIT_GAP,
  splitWorkspacePane,
  workspacePanes,
  type SplitDirection,
  type PaneDropSide,
  type Workspace,
} from "./workspace";
import { newSharedConnectionGeneration, getSshEnvironment, isDesktop, isSessionActive, type SshEnvironment, type SshStatus } from "./ssh";
import { hostDisambiguators, hostStorageKey, mergeConfigHosts, sshCommand, type Host } from "./hosts";
import {
  commitHost,
  parseHostStorage,
  readHostStorage,
  repairHostStorage,
  type HostMutation,
} from "./host-storage";

interface Session extends SessionSnapshot {
  id: string;
  number: number;
}

interface HostDraft {
  id: string;
  name: string;
  address: string;
  port: string;
  user: string;
  group: string;
  note: string;
  auth: "default" | "common" | "dedicated";
  keyPath: string;
  sshAlias?: string;
}

const blankHost: HostDraft = {
  id: "",
  name: "",
  address: "",
  port: "22",
  user: "root",
  group: "开发环境",
  note: "",
  auth: "default",
  keyPath: "",
};
const commonKeyStorageKey = "suterm.ssh.common-key.v1";
const workspaceCapacityMessage = "布局已达到工作区存档的容量上限，请关闭部分标签或减少分屏后重试。";
const statusLabels: Record<SshStatus, string> = {
  connecting: "连接中",
  running: "运行中",
  connected: "已连接",
  disconnected: "已断开",
  error: "连接失败",
};
function sessionStatusLabel(session: SessionSnapshot): string {
  return session.status === "running" && session.phase === "authenticated" ? "已认证，等待会话" : statusLabels[session.status];
}

export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider>
        <ToastProvider duration={3200}>
          <WindowTheme />
          <NativeWindowsProvider><Workbench /></NativeWindowsProvider>
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}

type SidebarView = WorkbenchSidebar | Exclude<ToolKind, "check">;

function Workbench() {
  const { resolved: theme, setMode: setTheme } = useTheme();
  const nativeWindows = useNativeWindows();
  const sharedAuthentication = useSharedAuthentication();
  const [hostStorage, setHostStorage] = useState(() => readHostStorage());
  const [initialWorkspaceStorage] = useState(() => readWorkspaceStorage());
  const [sessionManager] = useState(() => new SessionManager(theme));
  const [toolManager] = useState(() => new ToolJobManager());
  const [commandRepository] = useState(() => new CommandRepositoryStore());
  const [terminalWorkflow] = useState(() => new TerminalWorkflow(sessionManager));
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [workflowPage, setWorkflowPage] = useState<WorkflowPage>("broadcast");
  const [workflowSession, setWorkflowSession] = useState<string | null>(null);
  const [recordingSession, setRecordingSession] = useState<string | null>(null);
  useEffect(() => {
    sessionManager.setDefaultTransferPicker(operation => nativeWindows.withPicker(undefined, operation));
  }, [sessionManager, nativeWindows.desktop]);
  const [recordingManager] = useState(() => new TerminalRecordingManager());
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [shellCapabilities, setShellCapabilities] = useState<readonly ShellCapability[]>([]);
  const [monitorManager] = useState(() => new LinuxMonitorManager(toolManager));
  const [forwardManager] = useState(() => new PortForwardManager(toolManager));
  const forwardConfigured = useRef(false);
  const forwardAttempts = useSyncExternalStore(forwardManager.subscribe, forwardManager.getSnapshot);
  const [sftpManager] = useState(() => new SftpFilesManager(toolManager));
  const [sharedRecovery] = useState(() => new SharedRecoveryCoordinator({ sessions: sessionManager, tools: toolManager,
    monitors: monitorManager, sftp: sftpManager, forwards: forwardManager }));
  const [reconnectScope, setReconnectScope] = useState<ReconnectScope>("all");
  const [reconnectTarget, setReconnectTarget] = useState("");
  const { view: sharedRecoveryView, toolControl: toolReconnectControl } = useSharedRecoveryView(sharedRecovery, reconnectScope, reconnectTarget, setReconnectTarget);
  const [sharedRecoveryOpen, setSharedRecoveryOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [hasRecoverableSession, setHasRecoverableSession] = useState(false);
  const [configPreviewOpen, setConfigPreviewOpen] = useState(false);
  const [configPreviewHost, setConfigPreviewHost] = useState<Host | null>(null);
  const [configPreviewFromDraft, setConfigPreviewFromDraft] = useState(false);
  const sftpConnections = useSyncExternalStore(sftpManager.subscribe, sftpManager.getSnapshot);
  const [toolCheckOpen, setToolCheckOpen] = useState(false);
  const allToolJobs=useSyncExternalStore(toolManager.subscribe,toolManager.getSnapshot);
  const authenticationHead=allToolJobs.flatMap(job=>job.prompts.map(prompt=>({job,prompt}))).sort((a,b)=>a.prompt.order-b.prompt.order)[0];
  const delegatedSftpAuthentication=nativeWindows.desktop&&authenticationHead?.job.owner==='sftp';
  const monitorStates=useSyncExternalStore(monitorManager.subscribe,monitorManager.getAllSnapshot);
  const records=toolRecords(allToolJobs,sftpConnections,forwardAttempts,monitorStates);
  const activeToolCount = records.filter(record => record.active).length;
  const attentionToolCount = records.filter(record => record.attention).length;
  const [backgroundError, setBackgroundError] = useState("");
  const backgroundTrigger = useRef<HTMLButtonElement>(null);
  const requestSerial = useRef(0);
  const [toolRequests,setToolRequests]=useState<Partial<Record<ToolKind,ToolRequest>>>({});
  const [fileConfirmationOpen,setFileConfirmationOpen]=useState(false);
  const modalToolBlocked=nativeWindows.toolsBlocked||fileConfirmationOpen||sharedAuthentication.length > 0||allToolJobs.some(job=>job.prompts.length>0);
  const terminalToolsTrigger=useRef<HTMLButtonElement>(null);
  function openTool(kind: ToolKind, target: ToolTarget, entry: HTMLElement | null, fromBackground = false) {
    const reject = (message: string) => {
      setBackgroundError(message);
      if (!fromBackground) toast(message);
    };
    if (modalToolBlocked) { reject("请先完成工具认证或文件确认，再重新打开工具。"); return; }
    const liveRecords = toolRecords(toolManager.getSnapshot(), sftpManager.getSnapshot(), forwardManager.getSnapshot(), monitorManager.getAllSnapshot());
    if (target.jobId) {
      if (!liveRecords.some(record => record.kind === kind && record.jobId === target.jobId && record.hostId === target.hostId && record.ruleId === target.ruleId)) {
        reject("此工具记录已释放或被替换，请查看最新记录。"); return;
      }
    } else if (target.hostId && !hosts.some(host => host.id === target.hostId)) {
      if (!(fromBackground && kind === "monitor" && monitorStates.some(state => state.host?.id === target.hostId))) {
        reject("此主机已失效，请重新选择主机。"); return;
      }
    }
    setBackgroundError("");
    const fallbackFocus = fromBackground ? backgroundTrigger.current : target.hostId ? connectionsTrigger.current : entry;
    const request: ToolRequest = { ...target, serial: ++requestSerial.current, fromHub: fromBackground, returnFocus: entry, fallbackFocus };
    setToolRequests(current => ({ ...current, [kind]: request }));
    if (kind === "check") setToolCheckOpen(true);
    else chooseSidebar(kind);
  }
  function closeToolSidebar(kind: Exclude<ToolKind, "check">) {
    if (modalToolBlocked || sidebar !== kind) return;
    const request = toolRequests[kind];
    const source = request?.fromHub ? "background" : request?.returnFocus?.closest("#connection-panel") ? "hosts" : null;
    chooseSidebar(source);
    scheduleFocus(() => {
      const targets = [request?.returnFocus, request?.fallbackFocus, document.querySelector<HTMLElement>(`button[aria-controls="${kind}-panel"]`)];
      targets.find(target => target?.isConnected && target.getClientRects().length && !target.closest("[inert]"))?.focus({ preventScroll: true });
    });
  }
  function toolPresented(request: ToolRequest, error?: string) {
    if (!error) return;
    setBackgroundError(error);
    if (request.fromHub) chooseSidebar("background");
    else toast(error);
  }
  function openHostTool(kind: ToolKind, hostId: string, entry: HTMLElement | null) {
    openTool(kind, { hostId }, entry);
  }
  function openReconnectSettings(scope: ReconnectScope | "forward", targetId = "") {
    if (scope === "forward") {
      openTool("forward", { reconnectRules: true }, null);
      return;
    }
    setReconnectScope(scope);
    setReconnectTarget(targetId);
    setSharedRecoveryOpen(true);
  }
  function openBackgroundTool(kind: ToolKind, entry: HTMLElement, record?: ToolRecord) {
    openTool(kind, record ? { hostId: record.hostId, jobId: record.jobId, ruleId: record.ruleId } : {}, entry, true);
  }
  const sessionSnapshots = useSyncExternalStore(sessionManager.subscribe, sessionManager.getSnapshot);
  const [workspace, setWorkspace] = useState(createWorkspace);
  const [recentHostIds, setRecentHostIds] = useState(initialWorkspaceStorage.document.recentHostIds);
  const [terminalSettings, setTerminalSettings] = useState(initialWorkspaceStorage.document.terminalSettings);
  const [terminalSettingsOpen, setTerminalSettingsOpen] = useState(false);
  const [settingsTipSuppressed, setSettingsTipSuppressed] = useState(false);
  const [terminalInitializing, setTerminalInitializing] = useState(false);
  const [settingsSuspended, setSettingsSuspended] = useState(false);
  const [settingsReconnect, setSettingsReconnect] = useState<"sftp" | "monitor" | "forward" | null>(null);
  const [settingsJump, setSettingsJump] = useState(0);
  const [terminalFeedback, setTerminalFeedback] = useState("");
  const [sshFeedback, setSshFeedback] = useState("");
  const [terminalSaving, setTerminalSaving] = useState(false);
  const terminalSavingRef = useRef(false);
  const terminalSettingsBase = useRef("");
  const terminalSettingsOpening = useRef(0);
  const [terminalSettingsDraft, setTerminalSettingsDraft] = useState({ fontSize: "14", lineHeight: "1.55", scrollback: "3000", colorScheme: "follow" });
  const [terminalSettingsError, setTerminalSettingsError] = useState("");
  const [reloadWorkspaceOpen, setReloadWorkspaceOpen] = useState(false);
  const [replacementId, setReplacementId] = useState<string | null>(null);
  const [replacementHostId, setReplacementHostId] = useState("");
  const stageViewport = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const lifecycleGeneration = useRef(0);
  const [search, setSearch] = useState("");
  const [sidebar, setSidebar] = useState<SidebarView>(() => {
    const preferred = readSidebarPreference();
    return preferred === undefined ? "hosts" : preferred;
  });
  const [hostSearchOpen, setHostSearchOpen] = useState(false);
  const connectionsOpen = sidebar === "hosts";
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const commandsTrigger = useRef<HTMLButtonElement>(null);
  const terminalMenuAction = useRef<(() => void) | null>(null);
  const [terminalMenuOpen, setTerminalMenuOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsSessionId, setDetailsSessionId] = useState<string | null>(null);
  const [recentOnly, setRecentOnly] = useState(false);
  const [openedOnly, setOpenedOnly] = useState(false);
  const [hostDialog, setHostDialog] = useState(false);
  const [showHostDetails, setShowHostDetails] = useState(false);
  const hostDialogRef = useRef<DialogHandle>(null);
  const hostDialogEntry = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState<HostDraft>(blankHost);
  const [draftConfigAlias, setDraftConfigAlias] = useState<string | null>(null);
  const [formError, setFormError] = useState("");
  const [saveConflict, setSaveConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const draftSource = useRef<Pick<HostMutation, "base" | "sourceRaw">>({
    base: null,
    sourceRaw: null,
  });
  const [connectionError, setConnectionError] = useState("");
  const [sshEnvironment, setSshEnvironment] = useState<SshEnvironment | null>(null);
  const [sshScanning, setSshScanning] = useState(false);
  const [sshError, setSshError] = useState("");
  const [configReady, setConfigReady] = useState(false);
  const [settingsHostId, setSettingsHostId] = useState("");
  const [initialSettingsPage, setInitialSettingsPage] = useState("终端外观");
  const [hostHistoryMessage, setHostHistoryMessage] = useState<{ id: string; text: string } | null>(null);
  const [sshSaving, setSshSaving] = useState(false);
  const sshSavingRef = useRef(false);
  const sshSettingsBase = useRef<string | null | undefined>(undefined);
  const [commonKeyDraft, setCommonKeyDraft] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const scanGeneration = useRef(0);
  const repairInput = useRef<HTMLInputElement>(null);
  const repairReadId = useRef(0);
  const [repairReading, setRepairReading] = useState("");
  const [repairDraft, setRepairDraft] = useState<{
    raw: string;
    sourceRaw: string;
    fileName: string;
    count: number;
    preview: Host[];
  } | null>(null);
  const [repairError, setRepairError] = useState("");
  const [repairing, setRepairing] = useState(false);
  const repairingRef = useRef(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const { toast } = useToast();
  const tabButtons = useRef(new Map<string, HTMLButtonElement>());
  const connectionsTrigger = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<number>(0);
  useLayoutEffect(() => {
    if (hostDialog && hostDialogEntry.current)
      hostDialogRef.current?.activate({ returnFocus: hostDialogEntry.current, fallbackFocus: connectionsTrigger.current });
  }, [hostDialog]);
  const hostSearch = useRef<HTMLDivElement>(null);
  const browseHostsButton = useRef<HTMLButtonElement>(null);
  const [terminalSearchId, setTerminalSearchId] = useState<string | null>(null);
  const [terminalSearchFocus, setTerminalSearchFocus] = useState(0);
  const pasteGeneration = useRef(0);
  const [pasteDraft, setPasteDraft] = useState<{ sessionId: string; attempt: number; text: string; intent: string } | null>(null);
  useEffect(() => () => { terminalSettingsOpening.current++; }, []);
  const shortcutHandler = useRef<(action: TerminalAction) => void>(() => undefined);
  const configHosts = sshEnvironment?.hosts ?? [];
  const discoveredHosts = mergeConfigHosts([], configHosts);
  const hosts = useMemo(() => mergeConfigHosts(hostStorage.hosts, sshEnvironment?.hosts ?? []), [hostStorage.hosts, sshEnvironment?.hosts]);
  const hostLabels = useMemo(() => hostDisambiguators(hosts), [hosts]);

  const settingsHost = hosts.find(host => host.id === settingsHostId) ?? null;
  const editingHost = hosts.find(host => host.id === draft.id) ?? null;
  const historyPreferences = useSyncExternalStore(sessionManager.history.subscribe, sessionManager.history.getSnapshot);
  function hostStillExists(id: string) {
    const snapshot = readHostStorage();
    return (snapshot.status === "missing" || snapshot.status === "ready") && mergeConfigHosts(snapshot.hosts, configHosts).some(host => host.id === id);
  }
  const centerHostEncoding = useHostDefaultEncoding(settingsHost, hostStillExists, terminalSettingsOpen || settingsSuspended);
  const editHostEncoding = useHostDefaultEncoding(editingHost, hostStillExists, hostDialog && !showHostDetails);
  const recordingPolicy = useRecordingPolicyView(recordingManager, terminalSettingsOpen || settingsSuspended);
  function historySetting(host: Host | null) {
    return (<div data-setting-item="history" tabIndex={-1}>
              <Checkbox label="为此主机持久保存命令历史" disabled={!host || historyPreferences.status !== "ready"} checked={!!host && historyPreferences.persistentConnections.includes(host.id)} onCheckedChange={async value => {
                if (!host || !hostStillExists(host.id)) return;
                const saved = await sessionManager.history.setPersistent(host.id, value === true);
                setHostHistoryMessage({ id: host.id, text: saved ? `${host.name} 的命令历史偏好已保存。` : sessionManager.history.getSnapshot().message });
              }} />
              {hostHistoryMessage && hostHistoryMessage.id === host?.id && <p role="status">{hostHistoryMessage.text}</p>}
            </div>);
  }
  function closeSettings() {
    if (terminalSavingRef.current || sshSavingRef.current || recordingPolicy.busy) return;
    terminalSettingsOpening.current++;
    setTerminalSettingsOpen(false);
    setSettingsSuspended(false);
  }
  function leaveSettings(action: () => void) {
    if (terminalSavingRef.current || sshSavingRef.current || recordingPolicy.busy) return;
    setSettingsSuspended(true);
    setTerminalSettingsOpen(false);
    requestAnimationFrame(action);
  }
  useEffect(() => {
    if (!settingsReconnect || nativeWindows.mainModal === "terminal-settings" && !terminalSettingsOpen) return;
    setSettingsReconnect(null);
    if (terminalSettingsOpen || modalToolBlocked) {
      toast("请先完成当前确认或认证，再打开重连设置。");
      return;
    }
    openReconnectSettings(settingsReconnect);
  }, [settingsReconnect, terminalSettingsOpen, nativeWindows.mainModal, modalToolBlocked]);
  const hostConfiguration = JSON.stringify(hosts);
  useEffect(() => {
    const configure = () => {
      let commonKeyPath: string | null = null;
      try { commonKeyPath = localStorage.getItem(commonKeyStorageKey)?.trim() || null; } catch { /* Managers report unavailable keys at their action entry. */ }
      sharedRecovery.configureContext(hosts, commonKeyPath, sshEnvironment?.configRevision ?? "");
      monitorManager.configureHosts(hosts, commonKeyPath, sshEnvironment?.configRevision ?? sshEnvironment?.configPath ?? "");
      sftpManager.configureConfigRevision(sshEnvironment?.configRevision);
      if (!configReady || sshScanning) return;
      const stored = readForwardStorage();
      if (stored.status !== "ready") {
        if (forwardConfigured.current) forwardManager.configure({ rules: [], hosts, commonKeyPath, hostMessage: id => missingHostMessage(id), enabled: false });
        return;
      }
      forwardManager.configure({ rules: stored.rules, hosts, commonKeyPath, hostMessage: id => missingHostMessage(id), configRevision: sshEnvironment?.configRevision, enabled: isDesktop() });
      forwardConfigured.current = true;
    };
    configure();
    const storage = (event: StorageEvent) => { if (event.key === null || event.key === forwardStorageKey || event.key === commonKeyStorageKey) configure(); };
    window.addEventListener("storage", storage);
    return () => window.removeEventListener("storage", storage);
  }, [hostConfiguration, configReady, sshScanning, sshError, sshSaving, sshEnvironment, monitorManager, forwardManager]);
  const savedIds = new Set(hostStorage.hosts.map(host => host.id));
  const panes = workspacePanes(workspace);
  const sessions: Session[] = panes.flatMap(pane => {
    const snapshot = sessionSnapshots.find(item => item.sessionId === pane.sessionId);
    return snapshot ? [{ ...snapshot, id: pane.sessionId, number: pane.number }] : [];
  });
  const activeTab = activeWorkspaceTab(workspace);
  const visiblePanes = activeTab ? panesInNode(activeTab.root) : [];
  const activeId = visiblePanes.find(pane => pane.id === activeTab?.activePaneId)?.sessionId ?? null;
  const isSplit = visiblePanes.length > 1;
  const layout = activeTab && stageSize.width > 0 && stageSize.height > 0
    ? layoutWorkspaceNode(activeTab.root, stageSize.width, stageSize.height) : null;
  const activePaneLayout = layout?.panes.find(item => item.pane.sessionId === activeId);
  const active = sessions.find((session) => session.id === activeId) ?? null;
  // The state indicator and row activation refer to the same pane.
  const hostSessions = new Map<string, HostRowSession>();
  const visibleIds = new Set(visiblePanes.map(pane => pane.sessionId));
  const rankedSessions = [...(active ? [active] : []), ...sessions.filter(session => visibleIds.has(session.id)), ...sessions];
  for (const session of rankedSessions) {
    if (!hostSessions.has(session.host.id)) hostSessions.set(session.host.id, {
      id: session.id,
      status: session.attempt < 0 ? "waiting" : session.status,
      label: session.attempt < 0 ? "等待连接" : sessionStatusLabel(session),
    });
  }
  function openWorkflowSettings(page: WorkflowPage, sessionId = active?.id) {
    setWorkflowSession(sessionId ?? null);
    setWorkflowPage(page);
    setWorkflowOpen(true);
  }
  const workflowRuntime = workflowSession ? sessionManager.get(workflowSession) : undefined;
  const workflowTarget = workflowRuntime?.getSnapshot();
  const terminalRecordingView = useTerminalRecordingView({ manager: recordingManager,
    source: recordingSession ? sessionManager.get(recordingSession) ?? null : null, open: recordingsOpen,
    onOpenPolicy: () => { setRecordingsOpen(false); requestAnimationFrame(() => void openTerminalSettings("终端录制")); } });
  const terminalWorkflowView = useTerminalWorkflowView({ workflow: terminalWorkflow, sessions: sessionSnapshots,
    runtime: workflowRuntime, repository: commandRepository, page: workflowPage, onPage: setWorkflowPage,
    onHostEncoding: hostId => { setWorkflowOpen(false); openHostEncoding(hostId); },
    onTransferCommand: (runtime, command) => {
      runtime.setTransferPicker(operation => nativeWindows.withPicker("terminal-workflow", operation));
      if (!runtime.sendInput(command, "command")) throw new Error("文件协议所属终端已变化或输入队列已满，请重试。");
    } });
  useEffect(() => {
    terminalWorkflow.setCommandResolver((rule, runtime, secrets, definition, paneId) => {
      const command = commandRepository.getSnapshot().commands.find(item => item.id === rule.value);
      const snapshot = runtime.getSnapshot();
      if (!command || !commandApplies(command, { hostId: snapshot.host.id, group: snapshot.host.group })) throw new Error("快捷命令已移除或不适用于当前主机。");
      if (definition !== JSON.stringify(command)) secrets = {};
      const parameters = Object.fromEntries(command.parameters.map(parameter => [parameter.name, parameter.kind === "secret" ? secrets[parameter.name] ?? "" : rule.parameterValues?.[parameter.name] ?? parameter.defaultValue ?? ""]));
      return prepareCommand(command, parameters, runtime.getPaneShellKind(paneId) ?? "bash");
    });
  }, [terminalWorkflow, commandRepository]);
  const shellCommandsView = useShellCommandsView({
    target: active ? { hostId: active.host.id, group: active.host.group, connectionId: active.host.id,
      channelId: active.channelId ?? active.sessionId, attempt: String(active.attempt), connected: active.status === "connected",
      shell: active.shellKind ?? "bash" } : null,
    repository: commandRepository, history: sessionManager.history, integration: active?.shellIntegration,
    capabilities: shellCapabilities,
    broadcastLabel: terminalWorkflow.getSnapshot().groupName,
    broadcastTargets: terminalWorkflow.getSnapshot().targets.flatMap(target => {
      const snapshot = sessionManager.get(target.sessionId)?.getSnapshot();
      return snapshot?.attempt === target.attempt && snapshot.status === "connected"
        ? [{ ...target, label: `${snapshot.host.name} · ${target.paneId ?? target.sessionId.slice(0, 8)}`, generation: sessionManager.get(target.sessionId)?.getShellBinding(target.paneId)?.generation, shell: sessionManager.get(target.sessionId)?.getPaneShellKind(target.paneId) ?? "bash", hostId: snapshot.host.id, group: snapshot.host.group }] : [];
    }),
    onSend: async command => {
      if (!active) throw new Error("请选择一个已连接终端。");
      const runtime = sessionManager.get(active.id);
      if (!runtime || runtime.getSnapshot().attempt !== active.attempt) throw new Error("当前连接尝试已变化，请重新选择命令。");
      if (command.broadcastTargets) {
        if (!command.sourceCommand || !command.parameterValues || !command.broadcastTargets.length) throw new Error("广播命令缺少参数或明确目标。");
        const prepared = command.broadcastTargets.map(target => {
          const targetRuntime = sessionManager.get(target.sessionId);
          const snapshot = targetRuntime?.getSnapshot();
          if (!targetRuntime || snapshot?.attempt !== target.attempt || snapshot.status !== "connected" || (target.paneId ? targetRuntime.tmux?.getPaneTransfer(target.paneId) : targetRuntime.transfer)?.isTransferring() || target.paneId && !targetRuntime.hasPane(target.paneId)) throw new Error(`${target.label} 已失效，请重新选择广播目标。`);
          if (!commandApplies(command.sourceCommand!, { hostId: snapshot.host.id, group: snapshot.host.group })) throw new Error(`${target.label} 不在命令适用范围。`);
          return { runtime: targetRuntime, command: prepareCommand(command.sourceCommand!, command.parameterValues!, targetRuntime.getPaneShellKind(target.paneId) ?? "bash"), paneId: target.paneId };
        });
        const accepted: string[] = [];
        for (const target of prepared) {
          try { target.runtime.sendPrepared(target.command, command.execute, target.paneId); accepted.push(target.runtime.getSnapshot().host.name + (target.paneId ?? "")); }
          catch (error) { throw new Error(`已受理 ${accepted.join("、") || "0 个目标"}。其余目标请核实后重新发送。${String(error)}`); }
        }
      } else await runtime.sendPrepared(command, command.execute);
      setCommandsOpen(false);
      focusSession(active.id);
    },
    onIntegration: async (action, shell, options) => {
      if (!active) throw new Error("请选择一个已连接终端。");
      const runtime = sessionManager.get(active.id);
      const isCurrent = () => runtime === sessionManager.get(active.id) && runtime?.getSnapshot().attempt === active.attempt
        && runtime.getSnapshot().status === "connected";
      if (!runtime || !isCurrent()) throw new Error("当前连接尝试已变化，请重新打开 Shell 管理。");
      if (action === "enable") { await runtime.enableShell(shell, options); return "注入请求已发送，等待 Shell 上报就绪。"; }
      if (action === "disable") { await runtime.disableShell(); return "当前会话 Shell 集成已停用。"; }
      const execute = createShellExecutor({ tools: toolManager, host: active.host, commonKeyPath: active.commonKeyPath,
        expectedConfigRevision: active.recoveryConfigRevision ?? sshEnvironment?.configRevision, expectedSecurityContext: active.securityContext, isCurrent, subscribe: runtime.subscribe,
        powerShellExecutable: shellCapabilities.find(capability => capability.shell === "powershell")?.version.startsWith("5.") ? "powershell" : "pwsh" });
      if (action === "detect") {
        const result = await execute(shell === "powershell" ? powerShellCapabilityProbe : shellCapabilityProbe, shell === "powershell" ? "powershell" : "posix");
        if (result.exitCode !== 0) throw new Error(`Shell 能力检测失败。${result.stderr.slice(0, 2_048)}`);
        setShellCapabilities(parseShellCapabilities(result.stdout)); return "Shell 能力检测已完成。";
      }
      const result = await applyShellInstallation(shell, action, await loadShellIntegrationScript(shell), execute);
      return `Shell ${action === "install" ? "安装 / 升级" : "卸载"}已完成。远端备份位于 ${result.backup}`;
    },
  });
  const terminalColorScheme = resolveTerminalColorScheme(terminalSettings.colorScheme, theme);
  const workspaceDocument = createWorkspaceDocument(workspace, sessionSnapshots, recentHostIds, terminalSettings, {
    connectionsOpen, commandsOpen,
  });
  const recoveryLayout: RecoveryLayout = { workspace, sessions: workspaceDocument.sessions,
    managed: sessionSnapshots.filter(session => session.recoveryRecordId).map(session => ({ sessionId: session.sessionId, recordId: session.recoveryRecordId! })) };
  const recoveryLayoutKey = JSON.stringify(recoveryLayout);
  useEffect(() => {
    if (!recoveryLayout.managed?.length) return;
    const timer = setTimeout(() => {
      const stored = readRecoveryStorage();
      if (stored.status !== "ready") return;
      const recordIds = new Set(recoveryLayout.managed!.map(item => item.recordId));
      const records = stored.records.map(record => recordIds.has(record.id) ? { ...record, layout: recoveryLayout } : record);
      if (JSON.stringify(records) !== JSON.stringify(stored.records)) void saveRecoveryRecords(records, stored.raw).then(result => { if (!result.ok) setConnectionError(result.message); });
    }, 350);
    return () => clearTimeout(timer);
  }, [recoveryLayoutKey]);
  const workspaceStorage = useWorkspaceStorage(initialWorkspaceStorage, workspaceDocument, true);
  const pasteSession = sessions.find(session => session.id === pasteDraft?.sessionId);
  const pasteAvailable = Boolean(pasteDraft && pasteSession?.attempt === pasteDraft.attempt && pasteSession.enabled
    && pasteSession.status !== "error" && pasteSession.status !== "disconnected");
  const paneDocking = usePaneDocking({
    activeTabId: workspace.activeTabId,
    activeSessionId: activeId,
    layoutVersion: workspace,
    width: stageSize.width,
    height: stageSize.height,
    sessionIds: sessions.map(session => session.id),
    tabIds: workspace.tabs.map(tab => tab.id),
    detachError,
    moveError: (sourceId, targetId, side, splitRatio) => {
      const result = planPaneMove(sourceId, targetId, side, splitRatio);
      return typeof result === "string" ? result : null;
    },
    tabMoveError: (tabId, targetId, side, splitRatio) => {
      const result = planTabMove(tabId, targetId, side, splitRatio);
      return typeof result === "string" ? result : null;
    },
    canReorder: (sourceId, targetId, placement) => reorderWorkspaceTab(workspace, sourceId, targetId, placement) !== workspace,
    onReorder: reorderTab,
    onDockTab: moveTab,
    onDetach: detachPane,
    onMove: movePane,
    placementRect,
    onPreviewTab: tabId => setWorkspace(current => current.tabs.some(tab => tab.id === tabId)
      ? { ...current, activeTabId: tabId } : current),
    onFocus: focusSession,
    onFocusTab: focusTabControl,
    onError: message => toast(message),
  });
  const activeSessionCount = sessions.filter((session) => isSessionActive(session.status)).length;
  const canDisconnectActive = Boolean(active?.enabled
    && (isSessionActive(active.status) || active.status === "connecting"));
  const matchingHosts = hosts.filter((host) => {
    const matches = `${host.name} ${host.address} ${host.user} ${host.note} ${host.group} ${host.sshAlias ?? ""}`
      .toLowerCase()
      .includes(search.toLowerCase().trim());
    return matches && (groupFilter === null || host.group === groupFilter);
  });
  const filteredHosts = matchingHosts.filter(host =>
    (!openedOnly || sessions.some(session => session.host.id === host.id))
    && (!recentOnly || recentHostIds.includes(host.id)));
  const visibleHosts = recentOnly ? [...filteredHosts].sort((a, b) => recentHostIds.indexOf(a.id) - recentHostIds.indexOf(b.id)) : filteredHosts;

  useLayoutEffect(() => {
    sessionManager.setInterfaceTheme(theme);
  }, [sessionManager, theme]);

  useEffect(() => {
    for (const runtime of sessionSnapshots) {
      const host = hosts.find(item => item.id === runtime.host.id);
      if (host) sessionManager.get(runtime.sessionId)?.updateRestoredHost(host);
    }
  }, [hostStorage, sshEnvironment]);

  function restoreWorkspaceSessions(snapshot: WorkspaceStorageSnapshot) {
    const currentHosts = mergeConfigHosts(readHostStorage().hosts, configHosts);
    const recoveryRecords = readRecoveryStorage().records;
    for (const saved of snapshot.document.sessions) {
      const host = currentHosts.find(item => item.id === saved.hostId) ?? {
        id: saved.hostId, name: saved.hostName, address: "", user: "", port: 22, group: "待恢复", note: "",
      };
      const mapping = recoveryRecords.flatMap(record => record.layout?.managed ?? []).find(item => item.sessionId === saved.sessionId);
      const record = mapping && recoveryRecords.find(item => item.id === mapping.recordId);
      const recovery = mapping ? { managedSession: { action: "attach" as const, sessionId: record?.sessionId ?? "missing-record",
        ...(record?.tmuxIdentity ? { identity: record.tmuxIdentity } : {}) }, recordId: mapping.recordId, expectedConfigRevision: record?.target.configRevision } : undefined;
      sessionManager.restore(saved.sessionId, host, { ...snapshot.document.terminalSettings, fontSize: saved.fontSize }, snapshot.document.terminalSettings.fontSize, recovery);
    }
  }

  function recordRecent(hostId: string) {
    setRecentHostIds(current => [hostId, ...current.filter(id => id !== hostId)].slice(0, MAX_RECENT_HOSTS));
  }

  function missingHostMessage(hostId: string, currentHosts: readonly Host[] = hosts): string {
    const host = currentHosts.find(item => item.id === hostId);
    if (!host) return configReady || !isDesktop() ? "主机配置不存在，请更换主机或恢复原配置。" : "正在检测主机配置…";
    if (host.sshAlias && (host.auth ?? "default") === "default" && isDesktop()) {
      if (!configReady || sshScanning) return "正在检测 SSH config…";
      if (sshError) return "无法检测 SSH config，请重新检测或更换主机。";
    }
    return "";
  }

  function exportWorkspaceOriginal() {
    if (workspaceStorage.raw === null) return;
    const url = URL.createObjectURL(new Blob([workspaceStorage.raw], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "suterm-workspace-original.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function reloadWorkspace() {
    const snapshot = readWorkspaceStorage();
    if (snapshot.status === "invalid" || snapshot.status === "unavailable") {
      workspaceStorage.reset(snapshot);
      setReloadWorkspaceOpen(false);
      return;
    }
    for (const session of sessionSnapshots) sessionManager.close(session.sessionId);
    restoreWorkspaceSessions(snapshot);
    setWorkspace(snapshot.document.workspace);
    setRecentHostIds(snapshot.document.recentHostIds);
    setTerminalSettings(snapshot.document.terminalSettings);
    const { preferences, workspace: savedWorkspace } = snapshot.document;
    const preferredSidebar = readSidebarPreference();
    if (!savedWorkspace.tabs.length && preferredSidebar === undefined) setSidebar(null);
    else setSidebar(preferences.connectionsOpen ? "hosts" : preferredSidebar === "background" ? "background" : null);
    setCommandsOpen(snapshot.document.preferences.commandsOpen);
    setTerminalSearchId(null);
    setPasteDraft(null);
    setReplacementId(null);
    pasteGeneration.current++;
    workspaceStorage.reset(snapshot);
    setReloadWorkspaceOpen(false);
  }

  function openHostEncoding(hostId: string) {
    void openTerminalSettings("SSH 与主机", hostId);
  }

  async function openTerminalSettings(page = "终端外观", hostId = "") {
    if (terminalSettingsOpen) {
      if (hostId) { setSettingsHostId(hostId); setInitialSettingsPage(page); setSettingsJump(n => n + 1); }
      void nativeWindows.show("terminal-settings"); return;
    }
    if (nativeWindows.isBlocked("terminal-settings")) return;
    setInitialSettingsPage(page);
    if (!settingsSuspended || hostId) setSettingsHostId(hostId);
    setTerminalSettingsOpen(true);
    if (settingsSuspended) { setSettingsSuspended(false); return; }
    setHostHistoryMessage(null); setTerminalFeedback(""); setSshFeedback("");
    loadSshSettings();
    setTerminalInitializing(true);
    const request = ++terminalSettingsOpening.current;
    const flushed = await workspaceStorage.flush();
    if (request !== terminalSettingsOpening.current) return;
    setTerminalInitializing(false);
    const snapshot = readWorkspaceStorage();
    const settings = snapshot.status === "ready" || snapshot.status === "missing" ? snapshot.document.terminalSettings : terminalSettings;
    terminalSettingsBase.current = JSON.stringify(settings);
    setTerminalSettingsDraft({ fontSize: String(settings.fontSize), lineHeight: String(settings.lineHeight), scrollback: String(settings.scrollback), colorScheme: settings.colorScheme ?? "follow" });
    setTerminalSettingsError(flushed.ok ? snapshot.message : flushed.message);
  }

  async function saveTerminalSettings(event: FormEvent) {
    event.preventDefault();
    if (terminalSavingRef.current || terminalInitializing) return;
    setTerminalFeedback("");
    const settings = { fontSize: Number(terminalSettingsDraft.fontSize), lineHeight: Number(terminalSettingsDraft.lineHeight), scrollback: Number(terminalSettingsDraft.scrollback), colorScheme: terminalSettingsDraft.colorScheme };
    if (!isTerminalSettings(settings)) {
      setTerminalSettingsError("字号请输入 10–24 的整数，行距 1–2，回滚行数 100–100000 的整数。"); return;
    }
    const latest = readWorkspaceStorage();
    if (JSON.stringify(latest.document.terminalSettings) !== terminalSettingsBase.current || latest.status === "invalid" || latest.status === "unavailable") {
      setTerminalSettingsError("工作区设置已在其他窗口更新或不可读。草稿已保留，请取消后重新读取最新设置。");
      return;
    }
    terminalSavingRef.current = true;
    setTerminalSaving(true);
    setTerminalSettingsError("");
    try {
      const preserveFonts = settings.fontSize === terminalSettings.fontSize;
      const candidate = { ...workspaceDocument, terminalSettings: settings,
        sessions: workspaceDocument.sessions.map(session => preserveFonts ? session : { ...session, fontSize: settings.fontSize }) };
      const result = await workspaceStorage.commit(candidate, () => flushSync(() => {
        setTerminalSettings(settings);
        sessionManager.applySettings(settings, preserveFonts);
        terminalSettingsBase.current = JSON.stringify(settings);
      }));
      if (result.ok && result.applied) setTerminalFeedback("终端设置已保存");
      if (!result.ok || !result.applied) setTerminalSettingsError(result.message || "终端设置未保存，草稿已保留。");
    } catch (error) {
      setTerminalSettingsError(String(error));
    } finally {
      terminalSavingRef.current = false;
      setTerminalSaving(false);
    }
  }

  function replaceHost() {
    if (!replacementId) return;
    const host = latestHost(replacementHostId);
    if (!host || missingHostMessage(host.id)) return;
    sessionManager.get(replacementId)?.updateRestoredHost(host);
    setReplacementId(null);
  }

  const workspaceTabs = workspace.tabs.flatMap(tab => {
    const tabPanes = panesInNode(tab.root);
    const first = sessions.find(session => session.id === tabPanes[0].sessionId);
    const currentPane = tabPanes.find(pane => pane.id === tab.activePaneId);
    const current = sessions.find(session => session.id === currentPane?.sessionId);
    if (!first || !current) return [];
    return [{
      id: tab.id,
      sessionId: current.id,
      name: first.host.name,
      number: first.number,
      count: tabPanes.length,
      status: current.status,
      restored: current.attempt < 0,
      statusLabel: current.attempt < 0 ? "等待连接" : sessionStatusLabel(current),
    }];
  });

  shortcutHandler.current = action => { if (!nativeWindows.mainBlocked) runTerminalAction(action, activeId); };
  useEffect(() => {
    const shell = document.querySelector<HTMLElement>(".workbench");
    if (shell) shell.inert = nativeWindows.desktop && nativeWindows.mainBlocked;
    return () => { if (shell) shell.inert = false; };
  }, [nativeWindows.desktop, nativeWindows.mainBlocked]);
  useEffect(() => {
    if (!nativeWindows.desktop || !nativeWindows.mainBlocked) return;
    const block = (event: Event) => {
      if (event.target instanceof Element && event.target.closest('.native-window-recall, .native-window-owner-error')) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    for (const name of ["pointerdown", "click", "keydown", "submit"]) document.addEventListener(name, block, true);
    return () => { for (const name of ["pointerdown", "click", "keydown", "submit"]) document.removeEventListener(name, block, true); };
  }, [nativeWindows.desktop, nativeWindows.mainBlocked]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const target = event.target;
      // A modeless tool leaves main-area shortcuts available. Its controls and
      // portaled popups still own their keys; a real modal blocks the whole page.
      if (event.defaultPrevented || nativeWindows.mainBlocked || !(target instanceof Element)
        || target.closest('.tool-sidebar, .terminal-emulator, [role="dialog"], [role="alertdialog"], [data-ui-popover-content], input, textarea, select, [contenteditable="true"], [role="combobox"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"]')) return;
      const action = resolveTerminalShortcut(event);
      if (!action) return;
      event.preventDefault();
      shortcutHandler.current(action);
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [nativeWindows.mainBlocked]);

  useEffect(() => {
    if (terminalSearchId && !visiblePanes.some(pane => pane.sessionId === terminalSearchId)) {
      setTerminalSearchId(null);
    }
  }, [terminalSearchId, workspace]);

  useLayoutEffect(() => {
    const viewport = stageViewport.current;
    if (!viewport) return;
    const measure = () => setStageSize(previous => {
      const next = { width: viewport.clientWidth, height: viewport.clientHeight };
      return previous.width === next.width && previous.height === next.height ? previous : next;
    });
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    measure();
    return () => observer.disconnect();
  }, [active === null]);

  useLayoutEffect(() => {
    // Fit every visible pane after workspace size and split layout changes.
    for (const pane of visiblePanes) sessionManager.get(pane.sessionId)?.fitToContainer();
  }, [stageSize, activeTab?.root, sessionManager]);

  useEffect(() => {
    const generation = ++lifecycleGeneration.current;
    const dispose = () => {
      cancelAnimationFrame(pendingFocus.current);
      sharedRecovery.dispose();
      terminalWorkflow.dispose();
      recordingManager.dispose();
      sessionManager.dispose();
      monitorManager.dispose();
      forwardManager.dispose();
      sftpManager.dispose();
      toolManager.dispose();
      commandRepository.dispose();
    };
    const onPageHide = (event: PageTransitionEvent) => {
      if (!event.persisted) dispose();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      // StrictMode replays effects synchronously. Only an actual app unmount
      // disposes the application-owned sessions after that replay completes.
      queueMicrotask(() => {
        if (lifecycleGeneration.current === generation) dispose();
      });
    };
  }, [sessionManager, toolManager, monitorManager, forwardManager, sftpManager, commandRepository]);

  useEffect(() => {
    const refresh = () => setHostStorage(readHostStorage());
    const onStorage = (event: StorageEvent) => {
      if (event.key === hostStorageKey || event.key === null) refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    // Close the read/subscribe gap without ever writing on mount.
    refresh();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
    };
  }, []);

  useEffect(() => () => { repairReadId.current += 1; }, []);

  useEffect(() => {
    void scanSshEnvironment();
    return () => { scanGeneration.current += 1; };
  }, []);

  async function scanSshEnvironment() {
    const generation = ++scanGeneration.current;
    setSshScanning(true);
    setSshError("");
    try {
      const environment = await getSshEnvironment();
      if (generation === scanGeneration.current) setSshEnvironment(environment);
    } catch (error) {
      if (generation === scanGeneration.current) {
        setSshError(String(error));
        setSshEnvironment(null);
      }
    } finally {
      if (generation === scanGeneration.current) { setSshScanning(false); setConfigReady(true); }
    }
  }

  function loadSshSettings() {
    try {
      sshSettingsBase.current = localStorage.getItem(commonKeyStorageKey);
      setCommonKeyDraft(sshSettingsBase.current ?? "");
      setSettingsError("");
    } catch {
      sshSettingsBase.current = undefined;
      setCommonKeyDraft("");
      setSettingsError("无法读取通用密钥设置，请检查本地存储权限后重试。");
    }

  }

  async function saveSshSettings(event: FormEvent) {
    event.preventDefault();
    if (sshSavingRef.current) return;
    setSshFeedback("");
    const path = commonKeyDraft.trim();
    if (/[\u0000-\u001f\u007f]/u.test(path)) {
      setSettingsError("私钥路径不能包含控制字符。");
      return;
    }
    if (sshSettingsBase.current === undefined) {
      setSettingsError("尚未读取到通用密钥原始设置，草稿已保留。请取消后重新打开 SSH 设置。");
      return;
    }
    if (!navigator.locks?.request) {
      setSettingsError("当前环境不支持 SSH 设置安全保存，草稿已保留。请使用支持 Web Locks 的桌面或浏览器环境。");
      return;
    }
    const source = sshSettingsBase.current;
    sshSavingRef.current = true;
    setSshSaving(true);
    try {
      await navigator.locks.request(`${commonKeyStorageKey}:write`, () => {
        if (localStorage.getItem(commonKeyStorageKey) !== source) {
          throw new Error("SSH 设置已在其他窗口更新。请取消后重新载入最新设置。");
        }
        localStorage.setItem(commonKeyStorageKey, path);
        sshSettingsBase.current = path;
      });
    } catch (error) {
      setSettingsError(`通用密钥设置保存失败，草稿已保留。${String(error)}`);
      return;
    } finally {
      sshSavingRef.current = false;
      setSshSaving(false);
    }
    setSettingsError("");
    setSshFeedback("SSH 设置已保存");
  }

  function connectionKey(host: Host): string | null | undefined {
    if (!isDesktop()) {
      setConnectionError("请在 SuTerm 桌面应用中建立 SSH 连接。浏览器可管理连接配置。");
      return undefined;
    }
    if (host.auth !== "common") return null;
    try {
      const key = localStorage.getItem(commonKeyStorageKey)?.trim();
      if (key) return key;
      setConnectionError("此主机使用通用密钥，请先在 SSH 设置中保存通用私钥路径。");
    } catch {
      setConnectionError("无法读取通用密钥设置，请检查本地存储权限后重试。");
    }
    return undefined;
  }

  function latestHost(id: string): Host | null {
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const currentHosts = mergeConfigHosts(snapshot.hosts, configHosts);
    const host = currentHosts.find((item) => item.id === id);
    if (!host) {
      setConnectionError(snapshot.message || "此主机配置已被删除，请从主机页选择其他连接。");
      return null;
    }
    const issue = missingHostMessage(id, currentHosts);
    if (issue) { setConnectionError(issue); return null; }
    setConnectionError("");
    return host;
  }

  function connect(host: Host) {
    const latest = latestHost(host.id);
    if (!latest) return;
    const key = connectionKey(latest);
    if (key === undefined) return;
    const sessionId = openSession(latest, key);
    if (sessionId) focusSession(sessionId);
  }

  function nextSessionNumber(hostId: string): number {
    const used = new Set(sessions.filter(session => session.host.id === hostId).map(session => session.number));
    const maximum = Math.max(0, ...used);
    if (maximum < MAX_WORKSPACE_PANE_NUMBER) return maximum + 1;
    let number = 1;
    while (used.has(number)) number++;
    return number;
  }

  function openSession(host: Host, key: string | null, recovery?: { managedSession: ManagedSession; recordId: string; expectedConfigRevision?: string }): string | null {
    const sessionId = crypto.randomUUID();
    const pane = {
      id: crypto.randomUUID(),
      sessionId,
      number: nextSessionNumber(host.id),
    };
    const tabId = crypto.randomUUID();
    const next = openWorkspaceTab(workspace, tabId, pane);
    if (next === workspace) {
      setConnectionError(workspaceCapacityMessage);
      return null;
    }
    sessionManager.open(sessionId, host, key, terminalSettings, terminalSettings.fontSize, recovery);
    recordRecent(host.id);
    setWorkspace(next);
    return sessionId;
  }

  function attachRecovery(record: RecoveryRecord, action: ManagedSession["action"]) {
    const host = latestHost(record.target.hostId);
    if (!host || !targetMatchesRecord(record, host, sshEnvironment?.configRevision)) throw new Error("恢复记录的原主机、地址、账户、端口或别名已变化，请先核实原目标。");
    const key = connectionKey(host);
    if (key === undefined) throw new Error("请先配置此主机的认证方式。");
    const recovery = { managedSession: managedSessionFor(record, action), recordId: record.id, expectedConfigRevision: record.target.configRevision };
    const existing = sessionManager.getSnapshot().find(session => session.recoveryRecordId === record.id);
    if (existing) {
      const runtime = sessionManager.get(existing.sessionId)!;
      if (!isSessionActive(existing.status) && existing.status !== "connecting") {
        runtime.configureRecovery({ ...recovery.managedSession, action: "attach" }, record.id, record.target.configRevision);
        runtime.reconnect(host, key);
      }
      selectSession(existing.sessionId);
      return;
    }
    if (!workspace.tabs.length && record.layout?.managed?.some(item => item.recordId === record.id)) {
      const layout = record.layout;
      const stored = readRecoveryStorage();
      const ids = new Map(layout.sessions.map(saved => [saved.sessionId, crypto.randomUUID()]));
      const paneIds = new Map(workspacePanes(layout.workspace).map(pane => [pane.id, crypto.randomUUID()]));
      const tabIds = new Map(layout.workspace.tabs.map(tab => [tab.id, crypto.randomUUID()]));
      const remap = (node: Workspace["tabs"][number]["root"]): Workspace["tabs"][number]["root"] => node.type === "pane"
        ? { type: "pane", pane: { ...node.pane, id: paneIds.get(node.pane.id)!, sessionId: ids.get(node.pane.sessionId)! } }
        : { ...node, id: crypto.randomUUID(), children: [remap(node.children[0]), remap(node.children[1])] };
      const tabs = layout.workspace.tabs.map(tab => ({ ...tab, id: tabIds.get(tab.id)!, root: remap(tab.root), activePaneId: paneIds.get(tab.activePaneId)! }));
      let selectedId: string | null = null;
      for (const saved of layout.sessions) {
        const sessionId = ids.get(saved.sessionId)!;
        const mapping = layout.managed?.find(item => item.sessionId === saved.sessionId);
        const savedRecord = mapping && stored.records.find(item => item.id === mapping.recordId);
        const savedRecovery = mapping ? { managedSession: {
          action: "attach" as const, sessionId: savedRecord?.sessionId ?? "missing-record",
          ...(savedRecord?.tmuxIdentity ? { identity: savedRecord.tmuxIdentity } : {}),
        }, recordId: mapping.recordId, expectedConfigRevision: savedRecord?.target.configRevision } : undefined;
        const savedHost = hosts.find(item => item.id === saved.hostId);
        if (!savedHost) {
          const fallback = { ...host, id: saved.hostId, name: saved.hostName };
          sessionManager.restore(sessionId, fallback, { ...terminalSettings, fontSize: saved.fontSize }, terminalSettings.fontSize, savedRecovery);
          continue;
        }
        if (savedRecord?.id === record.id && savedRecovery && !selectedId) {
          sessionManager.open(sessionId, host, key, { ...terminalSettings, fontSize: saved.fontSize }, terminalSettings.fontSize, recovery);
          selectedId = sessionId;
        } else sessionManager.restore(sessionId, savedHost, { ...terminalSettings, fontSize: saved.fontSize }, terminalSettings.fontSize, savedRecovery);
      }
      const first = tabs[0];
      let next: Workspace = { tabs, activeTabId: tabIds.get(layout.workspace.activeTabId ?? "") ?? first?.id ?? null };
      if (selectedId) next = selectWorkspaceSession(next, selectedId);
      setWorkspace(next);
      if (selectedId) { recordRecent(host.id); focusSession(selectedId); return; }
    }
    const id = openSession(host, key, recovery);
    if (!id) throw new Error(workspaceCapacityMessage);
    focusSession(id);
  }

  function focusSession(id: string) {
    scheduleFocus(() => {
      stageViewport.current?.querySelector<HTMLElement>(`[data-pane-session-id="${id}"]`)
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
      sessionManager.focus(id);
    });
  }

  function scheduleFocus(action: () => void) {
    cancelAnimationFrame(pendingFocus.current);
    pendingFocus.current = requestAnimationFrame(action);
  }

  function selectSession(id: string) {
    setWorkspace(current => selectWorkspaceSession(current, id));
    focusSession(id);
  }

  function focusTabControl(id: string) {
    scheduleFocus(() => tabButtons.current.get(id)?.focus());
  }

  function reorderTab(sourceId: string, targetId: string, placement: "before" | "after") {
    setWorkspace(current => reorderWorkspaceTab(current, sourceId, targetId, placement));
  }

  function closeTab(tabId: string) {
    const tab = workspace.tabs.find(item => item.id === tabId);
    if (!tab) return;
    const closedPanes = panesInNode(tab.root);
    const next = closedPanes.reduce((current, pane) => closeWorkspaceSession(current, pane.sessionId), workspace);
    const nextTab = activeWorkspaceTab(next);
    setWorkspace(next);
    for (const pane of closedPanes) sessionManager.close(pane.sessionId);
    if (!nextTab) setCommandsOpen(false);
    scheduleFocus(() => {
      if (nextTab) tabButtons.current.get(nextTab.id)?.focus();
      else browseHostsButton.current?.focus();
    });
  }

  function chooseHost() {
    if (!chooseSidebar("hosts")) return;
    setHostSearchOpen(true);
    setGroupFilter(null);
    setSearch("");
    setRecentOnly(false);
    setOpenedOnly(false);
    scheduleFocus(() => {
      hostSearch.current?.querySelector<HTMLInputElement>("input")?.focus();
    });
  }

  function toggleSidebar(view: "hosts" | "background") {
    chooseSidebar(sidebar === view ? null : view);
  }

  function chooseSidebar(view: SidebarView): boolean {
    if (modalToolBlocked) return false;
    setSidebar(view);
    // Tool views belong to the current run. Keep the existing startup preference.
    if (view === "sftp" || view === "monitor" || view === "forward") return true;
    try { localStorage.setItem(sidebarPreferenceKey, view ?? "closed"); }
    catch { toast("侧栏已切换，无法保存下次启动时的侧栏偏好。"); }
    return true;
  }

  function canSplit(direction: SplitDirection, id = activeId): boolean {
    const paneLayout = id === activeId ? activePaneLayout : layout?.panes.find(item => item.pane.sessionId === id);
    if (!paneLayout) return false;
    return direction === "horizontal"
      ? paneLayout.width >= MIN_PANE_WIDTH * 2 + SPLIT_GAP
      : paneLayout.height >= MIN_PANE_HEIGHT * 2 + SPLIT_GAP;
  }

  function splitSession(direction: SplitDirection, id = activeId) {
    const source = sessions.find(session => session.id === id);
    if (!source || !canSplit(direction, id)) return;
    const latest = latestHost(source.host.id);
    if (!latest) return;
    const key = connectionKey(latest);
    if (key === undefined) return;
    const sessionId = crypto.randomUUID();
    const pane = {
      id: crypto.randomUUID(),
      sessionId,
      number: nextSessionNumber(latest.id),
    };
    const next = splitWorkspacePane(workspace, source.id, pane, crypto.randomUUID(), direction);
    if (next === workspace) {
      setConnectionError(workspaceCapacityMessage);
      return;
    }
    sessionManager.open(sessionId, latest, key, terminalSettings);
    recordRecent(latest.id);
    setWorkspace(next);
    setCommandsOpen(false);
    focusSession(sessionId);
  }

  function separateSplit() {
    const tabIds = visiblePanes.slice(1).map(() => crypto.randomUUID());
    const next = separateWorkspaceTab(workspace, tabIds);
    if (next === workspace) {
      setConnectionError(workspaceCapacityMessage);
      return;
    }
    setConnectionError("");
    setWorkspace(next);
    if (activeId) focusSession(activeId);
  }

  function detachError(id: string): string | null {
    const tab = workspace.tabs.find(item => panesInNode(item.root).some(pane => pane.sessionId === id));
    if (!tab) return "此面板已关闭。";
    if (tab.root.type === "pane") return "此面板已经位于独立标签。";
    return workspace.tabs.length >= MAX_WORKSPACE_TABS ? workspaceCapacityMessage : null;
  }

  function detachPane(id: string, targetTabId?: string, placement: "before" | "after" = "after"): string | null {
    const error = detachError(id);
    if (error) return error;
    const tabId = crypto.randomUUID();
    const detached = detachWorkspaceSession(workspace, id, tabId);
    if (detached === workspace) return workspaceCapacityMessage;
    const next = targetTabId ? reorderWorkspaceTab(detached, tabId, targetTabId, placement) : detached;
    setConnectionError("");
    setWorkspace(next);
    focusSession(id);
    return null;
  }

  function closePane(id: string) {
    const next = closeWorkspaceSession(workspace, id);
    setWorkspace(next);
    sessionManager.close(id);
    const nextTab = activeWorkspaceTab(next);
    const nextPane = nextTab && panesInNode(nextTab.root).find(pane => pane.id === nextTab.activePaneId);
    if (nextPane) selectSession(nextPane.sessionId);
    else {
      setCommandsOpen(false);
      scheduleFocus(() => browseHostsButton.current?.focus());
    }
  }

  function planPaneMove(id: string, targetId: string, side: PaneDropSide, splitRatio = 0.5): { workspace: Workspace } | string {
    const next = moveWorkspaceSession(workspace, id, targetId, crypto.randomUUID(), side, splitRatio);
    if (next === workspace) return "无法移动面板，目标已关闭或分屏层数已达到工作区存档的容量上限。";
    const tab = activeWorkspaceTab(next)!;
    const targetLayout = layoutWorkspaceNode(tab.root, stageSize.width, stageSize.height);
    if (targetLayout.minWidth > stageSize.width || targetLayout.minHeight > stageSize.height) {
      return "目标标签空间不足，请调整方向、收起连接面板或放大窗口。";
    }
    return { workspace: next };
  }

  function movePane(id: string, targetId: string, side: PaneDropSide, splitRatio = 0.5): string | null {
    const next = planPaneMove(id, targetId, side, splitRatio);
    if (typeof next === "string") return next;
    setConnectionError("");
    setWorkspace(next.workspace);
    focusSession(id);
    return null;
  }

  function planTabMove(tabId: string, targetId: string, side: PaneDropSide, splitRatio = 0.5) {
    const source = workspace.tabs.find(tab => tab.id === tabId);
    const next = dockWorkspaceTab(workspace, tabId, targetId, crypto.randomUUID(), side, splitRatio);
    if (!source || next === workspace) return "此位置无法放置当前标签，请选择其他标签中的面板边缘。";
    const tab = activeWorkspaceTab(next)!;
    const nextLayout = layoutWorkspaceNode(tab.root, stageSize.width, stageSize.height);
    if (nextLayout.minWidth > stageSize.width || nextLayout.minHeight > stageSize.height) {
      return "目标标签空间不足，请调整方向、收起连接面板或放大窗口。";
    }
    const sourcePanes = panesInNode(source.root);
    return {
      workspace: next,
      sessionId: sourcePanes.find(pane => pane.id === source.activePaneId)!.sessionId,
    };
  }

  function moveTab(tabId: string, targetId: string, side: PaneDropSide, splitRatio = 0.5): string | null {
    const next = planTabMove(tabId, targetId, side, splitRatio);
    if (typeof next === "string") return next;
    setConnectionError("");
    setWorkspace(next.workspace);
    focusSession(next.sessionId);
    return null;
  }

  function placementRect(kind: "pane" | "tab", sourceId: string, targetId: string, side: PaneDropSide, splitRatio: number) {
    const viewport = stageViewport.current;
    if (!viewport) return null;
    const sourceTab = workspace.tabs.find(tab => tab.id === sourceId);
    const sourceIds = kind === "pane" ? [sourceId] : sourceTab ? panesInNode(sourceTab.root).map(pane => pane.sessionId) : [];
    const plan = kind === "pane"
      ? planPaneMove(sourceId, targetId, side, splitRatio)
      : planTabMove(sourceId, targetId, side, splitRatio);
    if (typeof plan === "string") return null;
    const tab = activeWorkspaceTab(plan.workspace)!;
    // Accepted placements fit the viewport. Old overflow and scroll offsets
    // disappear on drop, including the space occupied by a horizontal scrollbar.
    const style = getComputedStyle(viewport);
    const horizontalScrollbarHeight = Math.max(0, viewport.offsetHeight - viewport.clientHeight
      - Number.parseFloat(style.borderTopWidth) - Number.parseFloat(style.borderBottomWidth));
    const nextLayout = layoutWorkspaceNode(tab.root, viewport.clientWidth, viewport.clientHeight + horizontalScrollbarHeight);
    const placed = nextLayout.panes.filter(item => sourceIds.includes(item.pane.sessionId));
    if (!placed.length) return null;
    const left = Math.min(...placed.map(item => item.x));
    const top = Math.min(...placed.map(item => item.y));
    const right = Math.max(...placed.map(item => item.x + item.width));
    const bottom = Math.max(...placed.map(item => item.y + item.height));
    const bounds = viewport.getBoundingClientRect();
    return { left: bounds.left + viewport.clientLeft + left, top: bounds.top + viewport.clientTop + top,
      width: right - left, height: bottom - top };
  }

  function openHost(host?: Host, entry: HTMLElement | null = null, details = false) {
    hostDialogEntry.current = entry;
    setShowHostDetails(details);
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const local = host ? snapshot.hosts.find((item) => item.id === host.id) : null;
    const latest = host ? mergeConfigHosts(snapshot.hosts, configHosts).find((item) => item.id === host.id) : null;
    if (host && !latest) {
      setConnectionError(snapshot.message || "此主机配置已被删除，请从主机页选择其他连接。");
      return;
    }
    draftSource.current = { base: local ? { ...local } : null, sourceRaw: snapshot.raw };
    setDraftConfigAlias(latest?.sshAlias ?? discoveredHosts.find(item => item.id === latest?.id)?.sshAlias ?? null);
    setDraft(latest ? { ...latest, port: String(latest.port), auth: latest.auth ?? "default", keyPath: latest.keyPath ?? "" } : { ...blankHost });
    setFormError("");
    setSaveConflict(false);
    setConnectionError("");
    setHostDialog(true);
  }

  async function saveHost(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const port = Number(draft.port);
    const usesConfig = draft.auth === "default" && Boolean(draft.sshAlias?.trim());
    const address = draft.address.trim() || (usesConfig ? draft.sshAlias!.trim() : "");
    if (!draft.name.trim() || !address || !draft.user.trim()) {
      setFormError("请填写名称、主机地址和用户名。");
      return;
    }
    if (
      !/^\d+$/.test(draft.port) ||
      !Number.isInteger(port) ||
      port < 1 ||
      port > 65535
    ) {
      setFormError("端口请输入 1 到 65535 之间的整数。");
      return;
    }
    if (!usesConfig && (
      /\s|[\u0000-\u001f\u007f]/u.test(draft.address + draft.user) ||
      draft.address.startsWith("-") ||
      draft.user.startsWith("-")
    )) {
      setFormError("主机地址和用户名不能包含空白、控制字符或以短横线开头。");
      return;
    }
    if (draft.auth === "dedicated" && !draft.keyPath.trim()) {
      setFormError("请选择或填写此主机的专用私钥路径。");
      return;
    }
    if (/[\u0000-\u001f\u007f]/u.test(draft.keyPath)) {
      setFormError("私钥路径不能包含控制字符。");
      return;
    }
    const host: Host = {
      ...draft,
      id: draft.id || crypto.randomUUID(),
      name: draft.name.trim(),
      address,
      user: draft.user.trim(),
      note: draft.note.trim(),
      keyPath: draft.auth === "dedicated" ? draft.keyPath.trim() : undefined,
      sshAlias: draft.auth === "default" ? draft.sshAlias : undefined,
      port,
    };
    savingRef.current = true;
    setSaving(true);
    const result = await commitHost({ host, ...draftSource.current });
    savingRef.current = false;
    setSaving(false);
    // Re-read because another queued writer may have committed after our lock.
    setHostStorage(readHostStorage());
    if (!result.ok) {
      setFormError(result.message);
      setSaveConflict(result.reason === "conflict");
      return;
    }
    setFormError("");
    setSaveConflict(false);
    setHostDialog(false);
    toast("连接配置已保存", { tone: "positive" });
  }

  function reloadDraft() {
    if (savingRef.current) return;
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const latest = snapshot.hosts.find((host) => host.id === draft.id);
    if (!latest) {
      setFormError(snapshot.message || "此主机配置已被删除。草稿仍在，请取消后新建连接。");
      return;
    }
    draftSource.current = { base: { ...latest }, sourceRaw: snapshot.raw };
    const display = mergeConfigHosts([latest], configHosts)[0];
    setDraftConfigAlias(display.sshAlias ?? discoveredHosts.find(item => item.id === display.id)?.sshAlias ?? null);
    setDraft({ ...display, port: String(display.port), auth: display.auth ?? "default", keyPath: display.keyPath ?? "" });
    setFormError("");
    setSaveConflict(false);
  }

  function exportOriginal() {
    if (hostStorage.raw === null) return;
    const url = URL.createObjectURL(new Blob([hostStorage.raw], { type: "application/json;charset=utf-8" }));
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "suterm-hosts-original.json";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function readRepairFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file) await prepareRepairFile(file.name, () => file.text());
  }

  async function pickRepairFile() {
    if (!nativeWindows.desktop) { repairInput.current?.click(); return; }
    if (repairingRef.current || hostStorage.status !== "invalid" || hostStorage.raw === null) return;
    const sourceRaw = hostStorage.raw;
    const request = ++repairReadId.current;
    try {
      const picked = await invoke<{fileName: string; raw: string} | null>("native_windows_pick_repair");
      if (!picked || request !== repairReadId.current) return;
      if (nativeWindows.isBlocked("repair")) { setRepairError("当前有认证或确认，请处理后重新导入修复存档。"); return; }
      await prepareRepairFile(picked.fileName, async () => picked.raw, sourceRaw);
    } catch (error) { setRepairError(`无法选择修复文件：${String(error)}`); }
  }

  async function prepareRepairFile(fileName: string, read: () => Promise<string>, sourceRaw = hostStorage.raw) {
    if (repairingRef.current || sourceRaw === null) return;
    const requestId = ++repairReadId.current;
    setRepairDraft(null); setRepairReading(""); setRepairError("");
    setRepairError("");
    setRepairReading(fileName);
    try {
      const raw = await read();
      if (requestId !== repairReadId.current) return;
      const candidate = parseHostStorage(raw);
      if (candidate.status !== "ready") {
        setRepairError("修复文件不是有效的主机列表，原始存档未改动。");
        return;
      }
      setRepairDraft({
        raw,
        sourceRaw,
        fileName,
        count: candidate.hosts.length,
        preview: candidate.hosts.slice(0, 3),
      });
    } catch {
      if (requestId !== repairReadId.current) return;
      setRepairError("无法读取修复文件，原始存档未改动。请重新选择文件。");
    } finally {
      if (requestId === repairReadId.current) setRepairReading("");
    }
  }

  function cancelRepair() {
    if (repairingRef.current) return;
    repairReadId.current += 1;
    setRepairReading("");
    setRepairDraft(null);
    setRepairError("");
  }

  async function restoreHosts() {
    if (!repairDraft || repairingRef.current) return;
    repairReadId.current += 1;
    repairingRef.current = true;
    setRepairing(true);
    const result = await repairHostStorage(repairDraft);
    repairingRef.current = false;
    setRepairing(false);
    setHostStorage(readHostStorage());
    if (!result.ok) {
      setRepairError(result.message);
      return;
    }
    setRepairDraft(null);
    setRepairError("");
    setConnectionError("");
    toast("主机配置已恢复，原始存档已备份", { tone: "positive" });
  }

  const detailsSession = sessions.find(session => session.id === detailsSessionId);
  function detailsConnect() {
    const source = detailsSession;
    if (!source || sessionManager.get(source.id)?.getSnapshot().attempt !== source.attempt) return;
    if (isSessionActive(source.status)) sessionManager.disconnect(source.id);
    else reconnect(source, false);
  }

  async function copyConnection() {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(sshCommand(active.host, active.commonKeyPath));
      toast("SSH 命令已复制", { tone: "positive" });
    } catch {
      toast("复制未完成，可从连接信息中选中并复制 SSH 命令。");
    }
  }

  function setConnected(connected: boolean) {
    if (!active) return;
    if (connected) {
      reconnect(active, false);
      return;
    }
    sessionManager.disconnect(active.id);
  }

  function reconnect(session: Session, focusTerminal = true) {
    const host = latestHost(session.host.id);
    if (!host) return;
    const key = connectionKey(host);
    if (key === undefined) return;
    if (session.recoveryRecordId) {
      const stored = readRecoveryStorage();
      const record = stored.records.find(item => item.id === session.recoveryRecordId);
      if (!record || !targetMatchesRecord(record, host, sshEnvironment?.configRevision)) { setConnectionError("此恢复记录的原目标已变化，请从终端恢复入口核实后重新附着。"); return; }
      try { sessionManager.get(session.id)?.configureRecovery(managedSessionFor(record), record.id, record.target.configRevision); }
      catch (error) { setConnectionError(String(error)); return; }
    }
    sessionManager.reconnect(session.id, host, key);
    recordRecent(host.id);
    if (focusTerminal) selectSession(session.id);
  }

  function closeTerminalSearch() {
    const id = terminalSearchId;
    setTerminalSearchId(null);
    if (id && sessionManager.get(id)) selectSession(id);
  }

  function cancelPaste() {
    pasteGeneration.current++;
    const id = pasteDraft?.sessionId;
    setPasteDraft(null);
    if (id && sessionManager.get(id)) selectSession(id);
  }

  async function requestPaste(sessionId: string, suppliedText?: string) {
    if (pasteDraft) { toast("请先处理原粘贴确认。"); void nativeWindows.show("paste"); return; }
    const runtime = sessionManager.get(sessionId);
    const snapshot = runtime?.getSnapshot();
    if (!runtime || !snapshot?.enabled || snapshot.status === "error" || snapshot.status === "disconnected") return;
    const generation = ++pasteGeneration.current;
    const attempt = snapshot.attempt;
    let text: string;
    try { text = suppliedText ?? await navigator.clipboard.readText(); }
    catch { toast("读取剪贴板失败，可在终端中使用 Ctrl+V 粘贴。"); return; }
    const current = runtime.getSnapshot();
    if (pasteGeneration.current !== generation || sessionManager.get(sessionId) !== runtime
      || current.attempt !== attempt || current.status === "disconnected" || current.status === "error") return;
    if (!text) return;
    if (nativeWindows.isBlocked("paste")) { toast("当前有认证或确认，本次粘贴已取消，请处理后重新粘贴。"); return; }
    if (pasteNeedsConfirmation(text)) {
      setPasteDraft({ sessionId, attempt, text, intent: crypto.randomUUID() });
    } else if (runtime.pasteText(text, attempt)) {
      selectSession(sessionId);
    }
  }

  function confirmPaste() {
    if (!pasteDraft) return;
    const { sessionId, text, attempt } = pasteDraft;
    pasteGeneration.current++;
    setPasteDraft(null);
    if (!sessionManager.get(sessionId)?.pasteText(text, attempt)) {
      toast("连接已变化，粘贴已取消。请核对当前终端后重试。");
    }
    if (sessionManager.get(sessionId)) selectSession(sessionId);
  }

  function runTerminalAction(action: TerminalAction, sessionId: string | null) {
    if (nativeWindows.mainBlocked) return;
    if (action === "new-session") { chooseHost(); return; }
    if (action === "next-tab" || action === "previous-tab") {
      if (!workspaceTabs.length) return;
      const index = workspaceTabs.findIndex(tab => tab.id === workspace.activeTabId);
      const next = (index + (action === "next-tab" ? 1 : -1) + workspaceTabs.length) % workspaceTabs.length;
      selectSession(workspaceTabs[next].sessionId);
      return;
    }
    if (!sessionId) return;
    const runtime = sessionManager.get(sessionId);
    if (!runtime) return;
    switch (action) {
      case "focus-actions": terminalToolsTrigger.current?.focus(); break;
      case "search":
        setTerminalSearchId(sessionId);
        setTerminalSearchFocus(value => value + 1);
        break;
      case "copy":
        void runtime.copySelected().then(copied => {
          if (!copied) toast("请先选择要复制的终端输出。");
        }).catch(() => toast("复制失败，可使用系统复制菜单重试。"));
        break;
      case "paste": void requestPaste(sessionId); break;
      case "font-increase": runtime.adjustFontSize(1); break;
      case "font-decrease": runtime.adjustFontSize(-1); break;
      case "font-reset": runtime.resetFontSize(); break;
      case "close-pane": closePane(sessionId); break;
      case "reconnect": {
        const session = sessions.find(item => item.id === sessionId);
        if (session) reconnect(session);
        break;
      }
      case "split-horizontal": splitSession("horizontal", sessionId); break;
      case "split-vertical": splitSession("vertical", sessionId); break;
    }
  }

  return (
    <div className="workbench" data-sidebar={sidebar ?? undefined}>
      <a className="skip-link" href="#workspace-main">
        跳到工作区
      </a>
      <div className="workbench-body">
        <nav className="activity-bar" aria-label="活动栏">
          <div className="activity-group">
            <Tooltip content="主机" side="right">
              <IconButton ref={connectionsTrigger} icon="layout" label="主机" aria-controls="connection-panel"
                aria-expanded={connectionsOpen} aria-pressed={connectionsOpen} disabled={modalToolBlocked} onClick={() => toggleSidebar("hosts")} />
            </Tooltip>
            <div className="activity-background">
              <Tooltip content={delegatedSftpAuthentication ? "找回 SFTP 认证窗口" : "后台"} side="right">
                <IconButton ref={backgroundTrigger} icon="layers" label={delegatedSftpAuthentication ? "找回 SFTP 认证窗口" : "后台"}
                  aria-expanded={sidebar === "background"} aria-pressed={sidebar === "background"} aria-controls="background-panel"
                  aria-description={`${activeToolCount} 项活动工具，${attentionToolCount} 项需关注工具`}
                  disabled={modalToolBlocked && !delegatedSftpAuthentication}
                  onClick={() => delegatedSftpAuthentication ? void nativeWindows.show("auth") : toggleSidebar("background")} />
              </Tooltip>
              {(delegatedSftpAuthentication || activeToolCount > 0 || attentionToolCount > 0) &&
                <span className="activity-count" aria-hidden="true">{delegatedSftpAuthentication ? "!" : attentionToolCount || activeToolCount}</span>}
            </div>
          </div>
          <div className="activity-group activity-tools">
            {(["sftp", "monitor", "forward"] as const).map(kind => (
              <Tooltip key={kind} content={toolNames[kind]} side="right">
                <IconButton icon={({ sftp: "folder", monitor: "monitor", forward: "link" } as const)[kind]} label={toolNames[kind]}
                  aria-controls={`${kind}-panel`} aria-expanded={sidebar === kind} aria-pressed={sidebar === kind}
                  disabled={modalToolBlocked} onClick={event => sidebar === kind ? chooseSidebar(null) : openTool(kind, {}, event.currentTarget)} />
              </Tooltip>
            ))}
          </div>
          <div className="workspace-preference-actions" role="group" aria-label="外观与设置">
            <Tooltip content={theme === "dark" ? "切换浅色模式" : "切换深色模式"} side="right">
              <IconButton icon={theme === "dark" ? "sun" : "moon"} label={theme === "dark" ? "切换浅色模式" : "切换深色模式"}
                size="sm" onClick={() => setTheme(theme === "dark" ? "light" : "dark")} />
            </Tooltip>
            <Tooltip content="应用设置" side="right" disabled={terminalSettingsOpen || settingsTipSuppressed}>
              <IconButton icon="settings" label="应用设置" size="sm" aria-haspopup="dialog" aria-expanded={terminalSettingsOpen}
                onPointerEnter={() => { if (!terminalSettingsOpen) setSettingsTipSuppressed(false); }}
                onBlur={() => { if (!terminalSettingsOpen) setSettingsTipSuppressed(false); }}
                onClick={() => { setSettingsTipSuppressed(true); void openTerminalSettings(); }} />
            </Tooltip>
          </div>
        </nav>
        <ConnectionPanel
          open={connectionsOpen}
          hosts={hosts}
          visibleHosts={visibleHosts}
          disambiguators={hostLabels}
          savedIds={savedIds}
          hostSessions={hostSessions}
          onSelectSession={selectSession}
          currentHostId={active?.host.id ?? ""}
          search={search}
          onSearchChange={setSearch}
          searchRef={hostSearch}
          searchOpen={hostSearchOpen}
          onSearchToggle={() => {
            setHostSearchOpen(!hostSearchOpen);
            if (hostSearchOpen) setSearch("");
            else scheduleFocus(() => hostSearch.current?.querySelector<HTMLInputElement>("input")?.focus());
          }}
          groupFilter={groupFilter}
          onGroupChange={setGroupFilter}
          recentOnly={recentOnly}
          onRecentChange={setRecentOnly}
          openedOnly={openedOnly}
          onOpenedChange={setOpenedOnly}
          sshEnvironment={sshEnvironment}
          sshScanning={sshScanning}
          sshError={sshError}
          onScan={() => void scanSshEnvironment()}
          sessionCount={sessions.length}
          activeSessionCount={activeSessionCount}
          onConnect={connect}
          onEdit={openHost}
          onCreate={() => openHost()}
          onOpenTool={openHostTool}
        />
        <BackgroundPanel open={sidebar === "background"} error={backgroundError} records={records} blocked={modalToolBlocked}
          onOpen={openBackgroundTool} onHistory={entry => openTool("sftp", { history: true }, entry, true)}
          onRecoverTerminal={() => setRecoveryOpen(true)} />
        <LinuxHostMonitor reconnectControl={toolReconnectControl} open={sidebar === "monitor"} onOpenChange={() => closeToolSidebar("monitor")} hosts={hosts} manager={monitorManager} request={toolRequests.monitor} blocked={modalToolBlocked} onPresented={toolPresented}/>
        <SftpFiles reconnectControl={toolReconnectControl} terminalDirectory={active?.status === "connected" && active.shellIntegration?.ready && active.channelId && active.transportId && active.epoch ? {
          sessionId: active.sessionId, hostId: active.host.id, attempt: active.attempt, channelId: active.shellIntegration.binding.channelId, generation: active.shellIntegration.binding.generation,
          transportId: active.transportId, epoch: active.epoch, cwd: active.shellIntegration.cwd,
        } : undefined} open={sidebar === "sftp"} onOpenChange={() => closeToolSidebar("sftp")} hosts={hosts} manager={sftpManager} request={toolRequests.sftp} blocked={modalToolBlocked} onPresented={toolPresented} onModalChange={setFileConfirmationOpen} interactionBlocked={nativeWindows.fileInterrupted} />
        <PortForwarding open={sidebar === "forward"} onOpenChange={() => closeToolSidebar("forward")} hosts={hosts} manager={forwardManager}
          request={toolRequests.forward} blocked={modalToolBlocked} onPresented={toolPresented}
          hostMessage={id => {
            if (!hosts.some(host => host.id === id) && id.startsWith("ssh-config:")
              && (!configReady || sshScanning || sshError || sshEnvironment?.configComplete !== true))
              return "SSH config 尚未完整核实，请重新检测或编辑规则选择主机。";
            return missingHostMessage(id);
          }} onScan={() => void scanSshEnvironment()} />
        {sidebar && <SidebarResizeHandle key={sidebar} panelId={sidebar === "hosts" ? "connection-panel" : sidebar + "-panel"}
          onResizingChange={resizing => sessionManager.setResizing(resizing, "sidebar")} />}
        <div className="workspace-content">
          {active && <header className="workspace-topbar">
            <div className="workspace-navigation" role="group" aria-label="主机与会话">
              <WorkspaceTabs
                tabs={workspaceTabs}
                activeTabId={workspace.activeTabId}
                buttons={tabButtons}
                onSelect={selectSession}
                onClose={closeTab}
                draggedTabId={paneDocking.draggedTabId}
                onDragStart={paneDocking.startTab}
                onReorder={reorderTab}
                onFocusTab={focusTabControl}
                newSessionAction={
                  <IconButton
                    icon="plus"
                    label="选择主机打开 SSH 会话"
                    size="sm"
                    disabled={modalToolBlocked}
                    aria-keyshortcuts="Control+Shift+T"
                    onClick={() => runTerminalAction("new-session", null)}
                  />
                }
              />
            </div>
            <div className="workspace-terminal-actions" role="group" aria-label="当前终端操作">
              <Tooltip content="命令片段" side="bottom" disabled={commandsOpen}>
                <IconButton
                  ref={commandsTrigger}
                  icon="code"
                  label="命令片段"
                  size="sm"
                  disabled={!active}
                  aria-expanded={commandsOpen}
                  aria-controls="shell-command-window"
                  onClick={() => setCommandsOpen(value => !value)}
                />
              </Tooltip>
              <Tooltip content="左右分屏 · Ctrl+Shift+E" side="bottom">
                <IconButton icon="columns" label="左右分屏" size="sm" disabled={!canSplit("horizontal")}
                  aria-keyshortcuts="Control+Shift+E" onClick={() => runTerminalAction("split-horizontal", activeId)} />
              </Tooltip>
              <Tooltip content="上下分屏 · Ctrl+Shift+O" side="bottom">
                <IconButton icon="rows" label="上下分屏" size="sm" disabled={!canSplit("vertical")}
                  aria-keyshortcuts="Control+Shift+O" onClick={() => runTerminalAction("split-vertical", activeId)} />
              </Tooltip>
              <TerminalActionMenu
                triggerRef={terminalToolsTrigger}
                emergencyStop={terminalWorkflow.getSnapshot().broadcast || terminalWorkflow.getSnapshot().triggersEnabled || terminalWorkflow.getSnapshot().running > 0
                  ? () => terminalWorkflow.emergencyStop() : undefined}
                onOpenChange={open => {
                  setTerminalMenuOpen(open);
                  if (open) terminalMenuAction.current = null;
                }}
                trigger={<IconButton ref={terminalToolsTrigger} icon="more" label="更多终端操作" size="sm" disabled={!active} aria-keyshortcuts="Alt+F10"
                  onFocus={() => {
                    const action = terminalMenuAction.current;
                    terminalMenuAction.current = null;
                    action?.();
                  }} />}
                groups={[{ label: "会话与连接", items: [
                  // Run workspace navigation after the menu returns focus to its trigger.
                  {
                    id: "new", label: "打开新的 SSH 会话", icon: "plus",
                    onSelect: () => {
                      terminalMenuAction.current = () => {
                        if (active) connect(active.host);
                      };
                    },
                  },
                  { id: "new-transport", label: "新建物理 SSH 连接", disabled: !active, onSelect: () => {
                    const host = active?.host;
                    if (!host) return;
                    terminalMenuAction.current = () => {
                      void newSharedConnectionGeneration(host.id).then(() => connect(host)).catch(error => toast(String(error)));
                    };
                  } },
                  { id: "details", label: "连接信息", icon: "info", onSelect: () => { setDetailsSessionId(active?.id ?? null); setDetailsOpen(true); } },
                  { id: "copy-command", label: "复制 SSH 命令", action: "copy", onSelect: copyConnection },
                  { id: "shared-recovery", label: "连接状态与恢复", onSelect: () => openReconnectSettings("all", active ? `terminal:${active.id}` : "") },
                  { id: "replace", label: "更换主机", disabled: !active || active.attempt >= 0, onSelect: () => {
                    if (active) { setReplacementId(active.id); setReplacementHostId(""); }
                  } },
                ] }, { label: "字号与布局", items: [
                  { id: "unsplit", label: "退出分屏", disabled: !isSplit, onSelect: () => { terminalMenuAction.current = separateSplit; } },
                  { id: "font-increase", label: "增大终端字号", disabled: !active || active.fontSize >= 24, onSelect: () => runTerminalAction("font-increase", activeId) },
                  { id: "font-decrease", label: "减小终端字号", disabled: !active || active.fontSize <= 10, onSelect: () => runTerminalAction("font-decrease", activeId) },
                  { id: "font-reset", label: "重置终端字号", onSelect: () => runTerminalAction("font-reset", activeId) },
                  ...(terminalMenuOpen && activeTab ? sessions.filter(session => !visiblePanes.some(pane => pane.sessionId === session.id))
                    .flatMap(target => paneDropPositions.map(({ side, label }) => ({
                      id: `dock-tab-${target.id}-${side}`,
                      label: `将当前标签放到 ${target.host.name} 会话 ${target.number} ${label}`,
                      disabled: typeof planTabMove(activeTab.id, target.id, side) === "string",
                      onSelect: () => { terminalMenuAction.current = () => {
                        const error = moveTab(activeTab.id, target.id, side); if (error) toast(error);
                      }; },
                    }))) : []),
                ] }, { label: "输入与自动化", items: [
                  { id: "broadcast", label: "广播输入", onSelect: () => openWorkflowSettings("broadcast") },
                  { id: "encoding", label: "当前终端编码", onSelect: () => openWorkflowSettings("encoding") },
                  { id: "triggers", label: "输出触发规则", onSelect: () => openWorkflowSettings("triggers") },
                  { id: "ssh-signal", label: "发送 SSH INT 信号", disabled: active?.status !== "connected", onSelect: () => {
                    if (active) void sessionManager.get(active.id)?.sendSignal("INT").catch(error => toast(String(error)));
                  } },
                  { id: "ssh-break", label: "发送 SSH break", disabled: active?.status !== "connected", onSelect: () => {
                    if (active) void sessionManager.get(active.id)?.sendBreak().catch(error => toast(String(error)));
                  } },
                ] }, { label: "输出、传输与录制", items: [
                  { id: "commands", label: "命令输出", onSelect: () => openWorkflowSettings("commands") },
                  { id: "transfer", label: "终端文件传输", onSelect: () => openWorkflowSettings("transfer") },
                  { id: "terminal-recordings", label: "终端录制与回放", onSelect: () => { setRecordingSession(active?.id ?? null); setRecordingsOpen(true); } },
                ] }, { label: "当前主机工具", items: (["sftp", "monitor", "forward"] as const).map(kind => ({
                  id: `host-tool-${kind}`, label: toolNames[kind], onSelect: () => { if (active) openHostTool(kind, active.host.id, terminalToolsTrigger.current); }
                })) }]}
              />
            </div>
          </header>}
          {workspaceStorage.message && (
            <div className="storage-notice">
              <Notice tone="warning" title="工作区保存已暂停">
                <p>{workspaceStorage.message}</p>
                <div className="storage-notice-actions">
                  {workspaceStorage.retryable && <Button size="sm" onClick={workspaceStorage.retry}>重试保存工作区</Button>}
                  <Button size="sm" onClick={() => setReloadWorkspaceOpen(true)}>重新读取工作区</Button>
                  {workspaceStorage.raw !== null && <Button size="sm" onClick={exportWorkspaceOriginal}>导出工作区原文</Button>}
                </div>
              </Notice>
            </div>
          )}
          {hostStorage.message && (
            <div className="storage-notice">
              <Notice tone="danger" title="主机配置需要处理">
                <p>{hostStorage.message}</p>
                {repairError && !repairDraft && <p role="alert">{repairError}</p>}
                {repairReading && <p role="status" className="repair-preview">正在读取修复文件：{repairReading}</p>}
                <div className="storage-notice-actions">
                  <Button size="sm" onClick={() => setHostStorage(readHostStorage())}>重新读取</Button>
                  {hostStorage.raw !== null && (
                    <Button size="sm" onClick={exportOriginal}>导出原始存档</Button>
                  )}
                  {hostStorage.status === "invalid" && (
                    <Button size="sm" disabled={repairing} onClick={() => void pickRepairFile()}>导入修复存档</Button>
                  )}
                  {repairReading && <Button size="sm" onClick={cancelRepair}>取消读取</Button>}
                </div>
              </Notice>
            </div>
          )}
          {connectionError && !hostStorage.message && (
            <div className="storage-notice">
              <Notice tone="warning" onDismiss={() => setConnectionError("")}>{connectionError}</Notice>
            </div>
          )}
          <main className="workspace-main" id="workspace-main" tabIndex={-1}>
            {!active && (
              <HostHome
                hosts={hosts}
                recentIds={recentHostIds}
                disambiguators={hostLabels}
                browseRef={browseHostsButton}
                browseBlocked={modalToolBlocked}
                onBrowse={chooseHost}
                onConnect={connect}
                onCreate={() => openHost()}
                onRecover={hasRecoverableSession ? () => setRecoveryOpen(true) : undefined}
              />
            )}
            <section
              className="terminal-page"
              aria-label="终端工作区"
              hidden={!active}
            >
              <section
                className="terminal-workspace"
                aria-label="终端会话"
                data-theme={terminalColorScheme}
                data-terminal-theme={terminalColorScheme}
              >
                <div className="terminal-content">
                  <div className="terminal-stage-viewport ui-scroll-area" ref={stageViewport}>
                    <div
                      className="terminal-stage"
                      data-split={isSplit}
                      style={{
                        width: Math.max(stageSize.width, layout?.minWidth ?? 0),
                        height: Math.max(stageSize.height, layout?.minHeight ?? 0),
                      }}
                    >
                      {sessions.map((session) => {
                        const runtime = sessionManager.get(session.id);
                        if (!runtime) return null;
                        const position = layout?.panes.find(item => item.pane.sessionId === session.id);
                        const visible = Boolean(position);
                        const disconnected = session.status === "disconnected" || session.status === "error";
                        const restored = session.attempt < 0;
                        const connectionStatus = restored ? "等待连接" : sessionStatusLabel(session);
                        const connectionDescription = disconnected
                          ? missingHostMessage(session.host.id) || (restored ? "工作区已恢复" : session.message || "输出已保留")
                          : `${session.host.user}@${session.host.address}:${session.host.port}`;
                        const connectionStatusView = (
                          <div
                            className={`terminal-connection-status${disconnected ? " disconnected-overlay" : ""}`}
                            data-restored={restored || undefined}
                          >
                            <span className="connection-dot" data-connected={isSessionActive(session.status)} />
                            <strong>{connectionStatus}</strong>
                            <p role="status">{connectionDescription}</p>
                            {disconnected && (
                              <div className="disconnected-actions">
                                <Button
                                  size="sm"
                                  icon="refresh"
                                  disabled={Boolean(missingHostMessage(session.host.id))}
                                  onClick={() => runTerminalAction("reconnect", session.id)}
                                >
                                  重新连接
                                </Button>
                              </div>
                            )}
                          </div>
                        );
                        return (
                          <section
                            className="session-pane"
                            data-primary={session.id === activeId}
                            data-pane-session-id={session.id}
                            data-pane-number={session.number}
                            hidden={!visible}
                            style={position ? {
                              left: position.x,
                              top: position.y,
                              width: position.width,
                              height: position.height,
                              paddingTop: isSplit && position.y === 0 ? SPLIT_GAP / 2 : undefined,
                            } : undefined}
                            key={session.id}
                            aria-label={`${session.host.name} 终端面板`}
                          >
                            {visible && (
                              <div className="pane-heading">
                                <PaneDragHandle
                                  session={session}
                                  sessions={sessions}
                                  dragging={paneDocking.preview?.kind === "pane" && paneDocking.preview.sourceId === session.id}
                                  detachError={detachError(session.id)}
                                  moveError={(targetId, side) => {
                                    const result = planPaneMove(session.id, targetId, side);
                                    return typeof result === "string" ? result : null;
                                  }}
                                  onStart={(event, onTap) => paneDocking.start(event, session.id, onTap)}
                                  onDetach={() => { const error = detachPane(session.id); if (error) toast(error); }}
                                  onMove={(targetId, side) => { const error = movePane(session.id, targetId, side); if (error) toast(error); }}
                                />
                                {isSplit && !disconnected && connectionStatusView}
                                <IconButton
                                  icon="close"
                                  label={`关闭 ${session.host.name} 面板 ${session.number}`}
                                  size="sm"
                                  onClick={() => closePane(session.id)}
                                />
                              </div>
                            )}
                            {visible && terminalSearchId === session.id && (
                              <TerminalSearch runtime={runtime} focusRequest={terminalSearchFocus} onClose={closeTerminalSearch} />
                            )}
                            <TerminalPane
                              runtime={runtime}
                              visible={visible}
                              onAction={action => runTerminalAction(action, session.id)}
                              onPaste={text => void requestPaste(session.id, text)}
                              onFocus={() => {
                                setWorkspace(current => selectWorkspaceSession(current, session.id));
                              }}
                            />
                            {disconnected && connectionStatusView}
                          </section>
                        );
                      })}
                      <SplitSeparators
                        dividers={layout?.dividers ?? []}
                        onResize={(id, ratio) => setWorkspace(current => resizeWorkspaceSplit(current, id, ratio))}
                        onResizingChange={resizing => sessionManager.setResizing(resizing)}
                      />
                    </div>
                  </div>
                </div>
              </section>
            </section>
          </main>
        </div>
      </div>
      <Dialog nativeKind="shell-commands" nativeSource={active ? `${active.id}:${active.attempt}:${active.shellIntegration?.binding.channelId ?? active.channelId ?? ""}:${active.shellIntegration?.binding.generation ?? ""}` : ""}
        open={commandsOpen && !modalToolBlocked} onOpenChange={setCommandsOpen}
        title="Shell 与命令" description={active ? `${active.host.name} · 当前连接的命令、执行历史与 Shell 集成` : "命令仓库"}
        modal={false} dismissOnOutsidePointer={false} draggable size="wide" footer={<Button variant="secondary" onClick={() => setCommandsOpen(false)}>关闭命令窗口</Button>}>
        <div id="shell-command-window">{shellCommandsView}</div>
      </Dialog>
      <Dialog nativeKind="paste" nativeSource={pasteDraft ? `${pasteDraft.sessionId}:${pasteDraft.attempt}:${pasteDraft.intent}` : ""} open={pasteDraft !== null} onOpenChange={open => { if (!open) cancelPaste(); }}
        title="确认多行粘贴" description={`目标：${pasteSession?.host.name ?? "已关闭的终端"}。多行文本可能立即执行命令，请核对内容。`}
        footer={<><Button variant="secondary" onClick={cancelPaste}>取消</Button><Button disabled={!pasteAvailable} onClick={confirmPaste}>粘贴</Button></>}>
        {!pasteAvailable && <Notice tone="warning">连接已变化，本次粘贴已失效。请取消后重新粘贴。</Notice>}
        <pre className="paste-preview">{pasteDraft?.text.slice(0, 12000)}</pre>
        {pasteDraft && pasteDraft.text.length > 12000 && <p className="ssh-hint">预览前 12000 个字符；确认后将粘贴全部 {pasteDraft.text.length} 个字符。</p>}
      </Dialog>
      <Dialog nativeKind="shared-recovery" nativeSource={`${reconnectScope}:${reconnectTarget}`} open={sharedRecoveryOpen} onOpenChange={setSharedRecoveryOpen} title="连接状态与恢复" modal={false} dismissOnOutsidePointer={false} size="wide">
        {sharedRecoveryView}
      </Dialog>
      <Dialog nativeKind="terminal-workflow" nativeSource={`${workflowSession}:${workflowTarget?.attempt}:${workflowTarget?.tmux?.activePaneId ?? ""}:${workflowPage}`} open={workflowOpen} onOpenChange={setWorkflowOpen}
        title="终端工具" modal={false} dismissOnOutsidePointer={false} description={workflowTarget ? `${workflowTarget.host.name} · 终端 ${workflowTarget.sessionId.slice(0, 8)}` : "当前未选择可用终端"} size="wide">
        {terminalWorkflowView}
      </Dialog>
      <Dialog nativeKind="terminal-recordings" nativeSource={`recording-library:${recordingSession ?? ""}:${recordingSession ? sessionManager.get(recordingSession)?.getSnapshot().attempt ?? "" : ""}`} open={recordingsOpen} onOpenChange={setRecordingsOpen}
        title="终端录制与回放" modal={false} dismissOnOutsidePointer={false} description="输出录制、asciicast 导入导出与独立播放器" draggable size="wide">
        {terminalRecordingView}
      </Dialog>
      <ToolConnectionCheck open={toolCheckOpen} onOpenChange={setToolCheckOpen} hosts={hosts} manager={toolManager} request={toolRequests.check} blocked={modalToolBlocked} onPresented={toolPresented}/>
      <SharedAuthentication prompt={sharedAuthentication[0]} />
      {!sharedAuthentication.length && <ToolAuthenticationQueue manager={toolManager} />}
      <ApplicationLifecycle documents={sftpManager.editorDocuments} flushHistory={async () => { await recordingManager.stop(); monitorManager.stopAll(); await monitorManager.flushHistory(); await sessionManager.history.flush(); }} />
      <SessionRecovery open={recoveryOpen} onOpenChange={setRecoveryOpen} hosts={hosts} tools={toolManager}
        onRecoverableChange={setHasRecoverableSession}
        hostMessage={id => missingHostMessage(id)} onAttach={attachRecovery}
        activeSessionIds={sessionSnapshots.filter(session => (isSessionActive(session.status) || session.status === "connecting") && session.managedSession).map(session => session.managedSession!.sessionId)}
        activeRecordIds={sessionSnapshots.filter(session => (isSessionActive(session.status) || session.status === "connecting") && session.recoveryRecordId).map(session => session.recoveryRecordId!)}
        onDetach={record => { for (const session of sessionManager.getSnapshot()) if (session.recoveryRecordId === record.id) sessionManager.disconnect(session.sessionId); }}
        captureLayout={() => recoveryLayout} blocked={modalToolBlocked} configRevision={sshEnvironment?.configRevision} />
      <SshConfigPreview open={configPreviewOpen} onOpenChange={open => { setConfigPreviewOpen(open); if (!open && configPreviewFromDraft) setHostDialog(true); }} host={configPreviewFromDraft ? {
        ...draft, id: draft.id || "draft-preview", port: Number(draft.port), name: draft.name || draft.sshAlias || draft.address,
      } : configPreviewHost} commonKeyPath={(() => { try { return localStorage.getItem(commonKeyStorageKey)?.trim() || null; } catch { return null; } })()}
        hosts={configPreviewFromDraft ? undefined : hosts} onSelectHost={id => setConfigPreviewHost(hosts.find(host => host.id === id) ?? null)} />
      <PaneDockingPreview
        preview={paneDocking.preview}
        accent={terminalThemes[terminalColorScheme].cursor}
      />
      <PaneDockingGuide guide={paneDocking.guide} />
      <TabReorderIndicator target={paneDocking.tabInsertion} />
      <input
        ref={repairInput}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="导入修复存档"
        onChange={readRepairFile}
      />
      <Dialog
        nativeKind="repair" nativeSource={repairDraft?.sourceRaw} nativeBusy={repairing} open={repairDraft !== null}
        onOpenChange={(open) => {
          if (!open) cancelRepair();
        }}
        title="恢复主机配置"
        description="确认后，先在本机备份原始异常存档，再导入修复后的主机列表。"
        footer={
          <>
            <ActionButton
              action="cancel"
              disabled={repairing}
              onClick={cancelRepair}
            />
            <ActionButton
              action="confirm"
              label="确认恢复"
              loading={repairing}
              onClick={restoreHosts}
            />
          </>
        }
      >
        <div className="repair-preview">
          <p>修复文件：{repairDraft?.fileName}</p>
          <p>将恢复 {repairDraft?.count ?? 0} 台主机。已打开的终端保持原连接配置。</p>
          {!!repairDraft?.preview.length && (
            <ul aria-label="待恢复主机">
              {repairDraft.preview.map((host) => (
                <li key={host.id}>{host.name} · {host.user}@{host.address}:{host.port}</li>
              ))}
            </ul>
          )}
          {repairDraft && repairDraft.count > repairDraft.preview.length && (
            <p>另有 {repairDraft.count - repairDraft.preview.length} 台主机。</p>
          )}
        </div>
        {repairError && <Notice tone="danger" title="恢复未完成">{repairError}</Notice>}
      </Dialog>
      <Dialog
        nativeKind="details" nativeSource={`${detailsSessionId ?? ""}:${detailsSession?.attempt ?? ""}`} open={detailsOpen}
        onOpenChange={setDetailsOpen}
        title="连接信息"
        description={
          detailsSession ? `${detailsSession.host.user}@${detailsSession.host.address}` : "当前会话资料"
        }
        placement="side"
        footer={
          <>
            <ActionButton
              action="cancel"
              label="关闭"
              onClick={() => setDetailsOpen(false)}
            />
            {detailsSession && (
              <Button
                icon={isSessionActive(detailsSession?.status ?? "disconnected") ? "pause" : "refresh"}
                onClick={detailsConnect}
              >
                {isSessionActive(detailsSession?.status ?? "disconnected") ? "断开连接" : "重新连接"}
              </Button>
            )}
          </>
        }
      >
        {detailsSession && (
          <div className="connection-panel">
            <div className="connection-summary">
              <span className="server-symbol">
                <Server size={23} aria-hidden="true" />
              </span>
              <div>
                <h2>{detailsSession.host.name}</h2>
                <p>{detailsSession.host.note || "自定义主机"}</p>
              </div>
              <Badge tone={isSessionActive(detailsSession.status) ? "positive" : "neutral"}>
                {sessionStatusLabel(detailsSession)}
              </Badge>
            </div>
            <dl className="connection-details">
              <div><dt>终端模式</dt><dd>{detailsSession.managedSession ? `tmux 托管 · ${detailsSession.managedSession.sessionId}` : "普通 SSH 终端"}</dd></div>
              {detailsSession.host.sshAlias && (detailsSession.host.auth ?? "default") === "default" && (
                <div>
                  <dt>config 别名</dt>
                  <dd>{detailsSession.host.sshAlias}</dd>
                </div>
              )}
              <div>
                <dt>主机地址</dt>
                <dd>{detailsSession.host.address}</dd>
              </div>
              <div>
                <dt>端口</dt>
                <dd>{detailsSession.host.port}</dd>
              </div>
              <div>
                <dt>用户名</dt>
                <dd>{detailsSession.host.user}</dd>
              </div>
              <div>
                <dt>分组</dt>
                <dd>{detailsSession.host.group}</dd>
              </div>
              <div>
                <dt>认证方式</dt>
                <dd>{detailsSession.host.auth === "dedicated" ? "专用密钥" : detailsSession.host.auth === "common" ? "通用密钥" : "自动检测 .ssh"}</dd>
              </div>
            </dl>
            {detailsSession.transportId && <section aria-label="共享连接快照">
              <h3>当前共享连接</h3>
              <p>Transport {detailsSession.transportId} · channel {detailsSession.channelId} · epoch {detailsSession.epoch?.slice(0, 12)}</p>
              <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "240px", overflow: "auto" }}>{Object.entries(detailsSession.effectiveConfig ?? {}).flatMap(([key, values]) => values.map(value => `${key} ${value}`)).join("\n")}</pre>
              <Button variant="secondary" onClick={() => { setDetailsOpen(false); setConfigPreviewHost(detailsSession.host); setConfigPreviewFromDraft(false); setConfigPreviewOpen(true); }}>重新解析 SSH 配置</Button>
              <p>普通新终端按共享连接的实际快照打开。“新建物理 SSH 连接”重新解析配置并认证。</p>
            </section>}
            <div className="connection-command">
              <span>SSH 命令 · PowerShell</span>
              <code>{sshCommand(detailsSession.host, detailsSession.commonKeyPath)}</code>
            </div>
            <div className="connection-buttons">
              <NativeClipboardCopy label="复制 SSH 命令" text={sshCommand(detailsSession.host, detailsSession.commonKeyPath)} />
              <Button
                icon="sliders"
                onClick={() => {
                  setDetailsOpen(false);
                  openHost(
                    hosts.find((host) => host.id === detailsSession.host.id) ??
                      detailsSession.host,
                  );
                }}
              >
                编辑配置
              </Button>
            </div>
          </div>
        )}
      </Dialog>

      <Dialog
        ref={hostDialogRef} nativeKind="host" nativeSource={`${draft.id}:${draftSource.current.sourceRaw ?? ""}`} nativeBusy={saving} open={hostDialog}
        onOpenChange={(open) => { if (!savingRef.current) setHostDialog(open); }}
        title={showHostDetails ? "主机详情" : draft.id && draftSource.current.base === null ? "保存 config 主机" : draft.id ? "编辑连接" : "新建连接"}
        description={showHostDetails ? draft.name : draftConfigAlias ? "将主机资料保存到本机，可选择遵循 config 或使用表单中的连接参数。" : "保存主机与认证配置，在桌面应用中建立 SSH 连接。"}
        footer={showHostDetails ? <Button onClick={() => setHostDialog(false)}>关闭</Button> :
          <>
            <ActionButton
              action="cancel"
              disabled={saving}
              onClick={() => setHostDialog(false)}
            />
            <ActionButton
              action="save"
              label="保存连接"
              loading={saving}
              type="submit"
              form="host-form"
            />
          </>
        }
      >
        {showHostDetails ? <dl className="host-details">
          <dt>名称</dt><dd>{draft.name}</dd>
          <dt>地址</dt><dd>{draft.user}@{draft.address}:{draft.port}</dd>
          <dt>来源</dt><dd>{draftSource.current.base ? "本机保存" : "SSH config"}</dd>
          <dt>分组</dt><dd>{draft.group}</dd>
          {draftConfigAlias && <><dt>config 别名</dt><dd>{draftConfigAlias}</dd></>}
          {draftConfigAlias && sshEnvironment?.configPath && <><dt>配置路径</dt><dd>{sshEnvironment.configPath}</dd></>}
          {draft.auth === "dedicated" && <><dt>私钥路径</dt><dd>{draft.keyPath}</dd></>}
          {draft.note && <><dt>备注</dt><dd>{draft.note}</dd></>}
        </dl> :
        <form id="host-form" className="host-form" onSubmit={saveHost}>
          {formError && (
            <Notice tone="danger" title="连接尚未保存">
              <p>{formError}</p>
              {saveConflict && draft.id && (
                <>
                  <p>载入最新配置会替换当前草稿，请先复制需要保留的内容。</p>
                  <Button size="sm" disabled={saving} onClick={reloadDraft}>载入最新配置</Button>
                </>
              )}
            </Notice>
          )}
          <fieldset className="host-form-fields" disabled={saving}>
            {draftConfigAlias && draft.auth === "default" && (
              <SelectField
                label="连接参数"
                value={draft.sshAlias ? "config" : "manual"}
                onValueChange={(value) => {
                  const config = discoveredHosts.find(host => host.sshAlias === draftConfigAlias);
                  setDraft({
                    ...draft,
                    sshAlias: value === "config" ? draftConfigAlias : undefined,
                    ...(value === "config" && config ? {
                      address: config.address, user: config.user, port: String(config.port),
                    } : {}),
                  });
                }}
                options={[
                  { value: "config", label: `遵循 config · ${draftConfigAlias}` },
                  { value: "manual", label: "使用表单参数" },
                ]}
              />
            )}
            {draft.sshAlias && draft.auth === "default" && (
              <p className="ssh-hint">连接时由 OpenSSH 读取此别名的完整配置，包含用户名、端口、密钥与跳板规则。下方显示检测预览。</p>
            )}
            <TextField
              label="连接名称"
              placeholder="例如 mesh-dev"
              value={draft.name}
              maxLength={80}
              required
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
            {draft.auth === "default" && <TextField label="SSH config 别名（可选）" value={draft.sshAlias ?? ""}
              placeholder="输入实际连接名称，例如 worker-17" maxLength={253}
              onChange={event => setDraft({ ...draft, sshAlias: event.target.value || undefined,
                address: !draft.address || draft.address === draft.sshAlias ? event.target.value : draft.address })} />}
            <Button variant="secondary" onClick={() => { setConfigPreviewFromDraft(true); setHostDialog(false); setConfigPreviewOpen(true); }}>解析当前连接的有效配置</Button>
            <div className="host-form-address">
              <TextField
                label="主机地址"
                placeholder="IP 地址或主机名"
                value={draft.address}
                disabled={Boolean(draft.sshAlias && draft.auth === "default")}
                maxLength={253}
                required
                onChange={(event) =>
                  setDraft({ ...draft, address: event.target.value })
                }
              />
              <TextField
                label="端口"
                inputMode="numeric"
                value={draft.port}
                disabled={Boolean(draft.sshAlias && draft.auth === "default")}
                maxLength={5}
                required
                onChange={(event) =>
                  setDraft({ ...draft, port: event.target.value })
                }
              />
            </div>
            <div className="form-columns">
              <TextField
                label="用户名"
                value={draft.user}
                disabled={Boolean(draft.sshAlias && draft.auth === "default")}
                maxLength={64}
                required
                onChange={(event) =>
                  setDraft({ ...draft, user: event.target.value })
                }
              />
              <SelectField
                label="分组"
                value={draft.group}
                onValueChange={(group) => setDraft({ ...draft, group })}
                options={Array.from(new Set(["开发环境", "计算节点", "其他", draft.group])).map((group) => ({
                  value: group,
                  label: group,
                }))}
              />
            </div>
            <SelectField
              label="认证方式"
              value={draft.auth}
              onValueChange={(auth) => setDraft({
                ...draft, auth: auth as HostDraft["auth"],
                sshAlias: auth === "default" ? draft.sshAlias : undefined,
              })}
              options={[
                { value: "default", label: "自动检测 .ssh" },
                { value: "common", label: "通用密钥" },
                { value: "dedicated", label: "专用密钥" },
              ]}
            />
            {draft.auth === "default" && (
              <p className="ssh-hint">使用系统 OpenSSH 的 .ssh/config、默认私钥与 SSH Agent，按远端要求完成认证。</p>
            )}
            {draft.auth === "common" && (
              <p className="ssh-hint">使用 SSH 设置中保存的通用私钥。所有选择此方式的主机共用该密钥。</p>
            )}
            {draft.auth === "dedicated" && (
              <>
                {!!sshEnvironment?.keys.length && (
                  <SelectField
                    label="检测到的私钥"
                    value={sshEnvironment.keys.some((key) => key.path === draft.keyPath) ? draft.keyPath : ""}
                    onValueChange={(keyPath) => { if (keyPath) setDraft({ ...draft, keyPath }); }}
                    options={[
                      { value: "", label: "选择 .ssh 中的私钥" },
                      ...sshEnvironment.keys.map((key) => ({ value: key.path, label: key.name })),
                    ]}
                  />
                )}
                <TextField
                  label="专用私钥路径"
                  placeholder="~/.ssh/id_ed25519 或私钥的绝对路径"
                  value={draft.keyPath}
                  required
                  onChange={(event) => setDraft({ ...draft, keyPath: event.target.value })}
                />
                <p className="ssh-hint">此连接仅尝试指定的私钥。加密私钥的口令在终端提示时输入。</p>
              </>
            )}
            <TextField
              label="备注"
              placeholder="这台主机用来做什么"
              value={draft.note}
              maxLength={200}
              onChange={(event) =>
                setDraft({ ...draft, note: event.target.value })
              }
            />
            {editingHost ? <details>
              <summary>此主机的编码、命令历史与认证说明</summary>
              {editHostEncoding}{historySetting(editingHost)}
              <p className="ssh-hint">首次连接时核对主机指纹，按提示输入密码或私钥口令。</p>
            </details> : <div className="form-note">
              <Terminal size={15} aria-hidden="true" />
              <span>首次连接时在统一认证窗口核对主机指纹，按提示输入密码或私钥口令。</span>
            </div>}
          </fieldset>
        </form>}
      </Dialog>

      <Dialog nativeKind="terminal-settings" nativeBusy={terminalSaving || sshSaving || recordingPolicy.busy} open={terminalSettingsOpen}
        onOpenChange={open => { if (!open) closeSettings(); }}
        title="应用设置" size="wide" footer={<Button variant="secondary" disabled={terminalSaving || sshSaving || recordingPolicy.busy} onClick={closeSettings}>关闭</Button>}>
        <SettingsCenter key={settingsJump} value={initialSettingsPage}>
          <div><p className="settings-scope">应用到全部终端</p><form id="terminal-settings-form" className="host-form" onSubmit={saveTerminalSettings}>
          <fieldset className="host-form-fields" disabled={terminalSaving || terminalInitializing}>
          {terminalSettingsError && <Notice tone="danger">{terminalSettingsError}</Notice>}
          <div data-setting-item="scheme" tabIndex={-1}><SettingRow label="终端配色"><div className="settings-control"><SelectField
            hideLabel label="终端配色"
            value={terminalSettingsDraft.colorScheme}
            onValueChange={colorScheme => setTerminalSettingsDraft(current => ({ ...current, colorScheme }))}
            options={[
              { value: "follow", label: "跟随界面（默认）" },
              { value: "light", label: "浅色" },
              { value: "dark", label: "深色" },
            ]}
          /></div></SettingRow></div>
          <div data-setting-item="font" tabIndex={-1}><SettingRow label="默认字号" description="修改后也更新已打开的面板。"><div className="settings-control"><TextField hideLabel label="默认字号" type="number" min={10} max={24} step={1} required value={terminalSettingsDraft.fontSize} onChange={event => setTerminalSettingsDraft(current => ({ ...current, fontSize: event.target.value }))} /></div></SettingRow></div>
          <div data-setting-item="height" tabIndex={-1}><SettingRow label="行距"><div className="settings-control"><TextField hideLabel label="行距" type="number" min={1} max={2} step={0.05} required value={terminalSettingsDraft.lineHeight} onChange={event => setTerminalSettingsDraft(current => ({ ...current, lineHeight: event.target.value }))} /></div></SettingRow></div>
          <div data-setting-item="scrollback" tabIndex={-1}><SettingRow label="回滚行数" description="每个面板保留的输出行数。"><div className="settings-control"><TextField hideLabel label="回滚行数" type="number" min={100} max={100000} step={1} required value={terminalSettingsDraft.scrollback} onChange={event => setTerminalSettingsDraft(current => ({ ...current, scrollback: event.target.value }))} /></div></SettingRow></div>
          <p className="ssh-hint">减少回滚行数会移除超出上限的历史输出。工作区不保存终端输出或远端任务，重新启动后需主动连接。</p>
          {workspaceStorage.message && <Notice tone="warning">工作区保存已暂停，本次设置草稿尚未应用。请处理工作区存储或冲突提示后重试保存。</Notice>}
          {terminalFeedback && <p role="status">{terminalFeedback}</p>}
          <div className="setting-actions"><ActionButton action="save" loading={terminalSaving} label="保存终端设置" type="submit" /></div>
          </fieldset>
        </form></div>
          <div><form id="ssh-settings-form" className="host-form" onSubmit={saveSshSettings}>
          <fieldset className="host-form-fields" disabled={sshSaving}>
          {(settingsError || sshError) && <Notice tone="danger">{settingsError || sshError}</Notice>}
          <div className="ssh-environment">
            <strong>{sshScanning ? "正在检测 SSH 环境…" : sshEnvironment?.available ? "OpenSSH 已就绪" : "SSH 环境待就绪"}</strong>
            <p>{sshEnvironment?.sshDirectory ?? "尚未检测到 .ssh 路径"}</p>
            <p>{sshEnvironment?.message}</p>
            {sshEnvironment?.configPath && <p>{sshEnvironment.configPath}</p>}
            {sshEnvironment?.configMessage && <p>{sshEnvironment.configMessage}</p>}
            <Button size="sm" icon="refresh" loading={sshScanning} onClick={() => void scanSshEnvironment()}>重新检测</Button>
          </div>
          {!!sshEnvironment?.keys.length && (
            <SelectField
              label="检测到的私钥"
              value={sshEnvironment.keys.some((key) => key.path === commonKeyDraft) ? commonKeyDraft : ""}
              onValueChange={(path) => { if (path) setCommonKeyDraft(path); }}
              options={[
                { value: "", label: "选择 .ssh 中的私钥" },
                ...sshEnvironment.keys.map((key) => ({ value: key.path, label: key.name })),
              ]}
            />
          )}
          <div data-setting-item="keypath" tabIndex={-1}><TextField
            label="通用私钥路径"
            placeholder="~/.ssh/id_ed25519 或私钥的绝对路径"
            value={commonKeyDraft}
            onChange={(event) => setCommonKeyDraft(event.target.value)}
          /></div>
          <p className="ssh-hint">选择“通用密钥”的主机使用此路径，留空可清除设置。专用密钥在各主机的连接配置中设置。修改设置后，新会话与重连会使用最新配置。</p>
          <p className="ssh-hint">主机配置仅保存私钥路径。密码与私钥口令在统一 SSH 认证窗口输入。</p>
          {sshFeedback && <p role="status">{sshFeedback}</p>}
          <div className="setting-actions"><ActionButton action="save" loading={sshSaving} label="保存设置" type="submit" /></div>
          </fieldset>
        </form>
            <h3>单台主机</h3>
            <SelectField label="选择主机" value={settingsHost?.id ?? ""} onValueChange={id => { setSettingsHostId(id); setHostHistoryMessage(null); }} options={[
              { value: "", label: "请选择主机" }, ...hosts.map(host => ({ value: host.id, label: `${host.name} · ${host.user}@${host.address}:${host.port}（${host.group}）` }))]} />
            <div key={settingsHost?.id ?? "unselected"}>
            {centerHostEncoding}
            {historySetting(settingsHost)}
            <div data-setting-item="dedicated-key" tabIndex={-1}><Button variant="secondary" disabled={!settingsHost} onClick={() => {
              if (settingsHost && hostStillExists(settingsHost.id)) leaveSettings(() => openHost(settingsHost));
            }}>编辑此主机的专用密钥</Button></div>
            <div data-setting-item="preview" tabIndex={-1}><Button variant="secondary" disabled={!settingsHost} onClick={() => {
              const host = settingsHost && latestHost(settingsHost.id);
              if (host) leaveSettings(() => { setConfigPreviewFromDraft(false); setConfigPreviewHost(host); setConfigPreviewOpen(true); });
            }}>SSH 有效配置</Button></div>
            </div>
          </div>
          <div><p className="settings-scope">应用到全部录制</p>{recordingPolicy.view}</div>
          <div>
            <div data-setting-item="sftp" tabIndex={-1}><Button variant="secondary" onClick={() => leaveSettings(() => setSettingsReconnect("sftp"))}>SFTP 本次运行自动重连</Button><p className="ssh-hint">在文件连接中选择本次运行需要恢复的对象。</p></div>
            <div data-setting-item="monitor" tabIndex={-1}><Button variant="secondary" onClick={() => leaveSettings(() => setSettingsReconnect("monitor"))}>监控本次运行自动重连</Button><p className="ssh-hint">选择本次运行的监控连接。</p></div>
            <div data-setting-item="forward" tabIndex={-1}><Button variant="secondary" onClick={() => leaveSettings(() => setSettingsReconnect("forward"))}>转发规则自动重连</Button><p className="ssh-hint">选择具体转发规则，编辑随规则保存的重连偏好。</p></div>
          </div>
          <div data-setting-item="help" tabIndex={-1}><Button variant="secondary" onClick={() => setHelpOpen(true)}>使用帮助</Button></div>
        </SettingsCenter>
      </Dialog>

      <Dialog
        nativeKind="replacement" nativeSource={replacementId ?? ""} open={replacementId !== null}
        onOpenChange={open => { if (!open) setReplacementId(null); }}
        title="更换主机"
        description="保留面板位置，更换连接引用。应用后仍需点击重新连接。"
        footer={<><ActionButton action="cancel" onClick={() => setReplacementId(null)} /><ActionButton action="confirm" label="应用到面板" disabled={!replacementHostId || Boolean(missingHostMessage(replacementHostId))} onClick={replaceHost} /></>}
      >
        <SelectField label="选择替代主机" value={replacementHostId} onValueChange={setReplacementHostId} options={[{ value: "", label: "请选择主机" }, ...hosts.filter(host => !missingHostMessage(host.id)).map(host => ({ value: host.id, label: `${host.name} · ${host.user}@${host.address}` }))]} />
        {!hosts.length && <p>请先从连接面板添加主机，或重新检测 SSH config。</p>}
      </Dialog>

      <Dialog
        nativeKind="reload-workspace" open={reloadWorkspaceOpen}
        onOpenChange={setReloadWorkspaceOpen}
        title="重新读取工作区"
        description="这会关闭本窗口的会话并读取已保存的布局。新布局保持断开，未保存的布局调整将放弃。存档仍异常时保留当前会话。"
        footer={<><ActionButton action="cancel" onClick={() => setReloadWorkspaceOpen(false)} /><ActionButton action="confirm" label="重新读取" onClick={reloadWorkspace} /></>}
      ><p>请确认已保存需要保留的终端内容。</p></Dialog>



      <Dialog
        nativeKind="help" nativeSource="terminal-settings" open={helpOpen}
        onOpenChange={setHelpOpen}
        title="SuTerm 使用帮助"
        description="通过内置 OpenSSH 共享连接与独立通道连接远端主机。"
        footer={
          <ActionButton
            action="confirm"
            label="知道了"
            onClick={() => setHelpOpen(false)}
          />
        }
      >
        <div className="help-content">
          <Notice tone="info">
            在桌面应用中打开真实 SSH 终端，支持多会话与分屏。
          </Notice>
          <h3>连接主机</h3>
          <ol>
            <li>首页的“继续工作”显示最近连接。“浏览全部主机”打开侧栏，可搜索本机保存或 .ssh/config 中的主机。</li>
            <li>按需保存 config 主机到本机，或新建主机并选择通用密钥、专用密钥。</li>
            <li>首次连接在统一认证窗口核对主机指纹，按提示确认信任并完成认证。</li>
            <li>顶部标签切换会话，连接面板可收起。面板顶部把手可拖到其他面板边缘或标签栏，右上角关闭对应面板。更多菜单提供字号与连接信息。</li>
            <li>打开命令片段填入命令，或从连接信息编辑主机配置。</li>
          </ol>
          <h3>查找设置</h3>
          <p>打开左下角“应用设置”，搜索字号、编码、录制或重连。主机默认编码在选定的主机上保存。临时切换当前终端的编码，可从“更多终端操作 → 输入与自动化”进入。</p>
          <details><summary>终端增强第三方许可</summary><pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "420px", overflow: "auto" }}>{terminalThirdPartyNotices}</pre></details>
          <h3>终端快捷键</h3>
          <p>在终端输入时，Alt+F10 将焦点移到“更多终端操作”。按 Enter 展开菜单。广播或触发器运行时，按 End、Enter 可紧急停止。</p>
          <p>Ctrl+Shift+F 打开浮动搜索框，Enter / Shift+Enter 查找下一项 / 上一项，Esc 关闭并返回原终端。Ctrl+C 有选择时复制，没有选择时发送中断，Ctrl+Shift+C 复制。Ctrl+Shift+V 或 Shift+Insert 粘贴，也可使用终端原生右键菜单复制和粘贴。多行粘贴需确认，命令片段只填入，回车执行。</p>
          <p>Ctrl++ / Ctrl+- 调整当前面板字号，Ctrl+0 重置。Ctrl+Shift+E 左右分屏，Ctrl+Shift+O 上下分屏，Ctrl+Shift+W 关闭面板，Ctrl+Shift+R 重连，Ctrl+Tab / Ctrl+Shift+Tab 切换标签，Ctrl+Shift+T 选择主机。编辑表单时保留表单快捷键。</p>
          <p>
            主机资料与密钥路径保存在本机。终端显示远端 Shell 的实际输出，关闭会话或退出应用会断开连接。
          </p>
        </div>
      </Dialog>
    </div>
  );
}
