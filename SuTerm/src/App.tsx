import { sshRouteEditorView } from "./SshRouteEditor";
import { sshConfigSyncView } from "./SshConfigSync";
import { SshEgressCheck, type SshEgressReport } from "./SshEgressCheck";
import { affectedAliases, mergeConfigFields, jumpAlias, localProxyCommand, routeError, type ConnectionRoute } from "./ssh-routing";
import terminalThirdPartyNotices from "./terminal-third-party-notices.txt?raw";
import { NativeClipboardCopy, downloadText } from "./native-view-protocol";
import { ApplicationLifecycle } from "./ApplicationLifecycle";
import { SharedRecoveryCoordinator } from "./shared-recovery";
import { createToolReconnectControl, SharedRecoveryDialog, usePendingTmuxRecovery, type ReconnectScope } from "./SharedRecovery";
import { SharedAuthentication, useSharedAuthentication } from "./SharedAuthentication";
import { SshConfigPreview } from "./SshConfigPreview";
import { SessionRecovery } from "./SessionRecovery";
import { managedSessionFor, readRecoveryStorage, saveRecoveryRecords, targetMatchesRecord,
  type ManagedSession, type RecoveryLayout, type RecoveryRecord } from "./session-recovery";
import { flushSync } from "react-dom";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import {
  ActionButton,
  Badge,
  Checkbox,
  Button,
  Combobox,
  DropdownMenu,
  IconButton,
  Notice,
  SelectField,
  SettingRow,
  TextArea,
  TextField,
  THEME_PRESETS,
  ThemePicker,
  ThemeProvider,
  ToastProvider,
  TooltipProvider,
  useTheme,
  useToast,
  type DialogHandle,
  type ThemePreset,
} from "@sukit/primitives";
import {
  Server,
  Search,
  Terminal,
} from "lucide-react";
import { TerminalPane } from "./TerminalPane";
import { TerminalSearch } from "./TerminalTools";
import { CommandSidebar } from "./CommandSidebar";
import { QuickCommandsMenu, useShellCommandsView, type QuickCommandTarget } from "./ShellCommands";
import { TerminalWorkflow } from "./terminal-workflow";
import { useTerminalWorkflowView, type WorkflowPage } from "./TerminalWorkflow";
import { TerminalActionMenu } from "./TerminalActionMenu";
import { CommandInput, stripClipboardFence, editablePasteLimit } from "./CommandInput";
import { nativeRecordingBackend, TerminalRecordingManager } from "./terminal-recording";
import type { BackupTabPage } from "./ConfigBackup";
import type { AppRestoreResult } from "./full-backup";
import { SettingsCenter } from "./SettingsCenter";
import { useSavedSshPasswordsView } from "./SavedSshPasswords";
import { isTerminalEnhancementConnectionCurrent,
  resolveTerminalEnhancementTarget, useTerminalEnhancementsView, type TerminalEnhancementTarget } from "./TerminalEnhancements";
import { TerminalEnhancementButton } from "./TerminalShellActions";
import { SuTermTooltip as Tooltip } from "./SuTermTooltip";
import { useHostDefaultEncoding } from "./HostDefaultEncoding";
import { useRecordingPolicyView, useTerminalRecordingView } from "./TerminalRecordings";
import { commandApplies, prepareCommand, prepareQuickCommand, CommandRepositoryStore, type SavedCommand } from "./command-storage";
import { multilinePasteConfirmationPreferenceKey, pasteNeedsConfirmation, readMultilinePasteConfirmationPreference,
  resolveTerminalShortcut, type TerminalAction } from "./terminal-actions";
import { ConnectionPanel } from "./ConnectionPanel";
import { ForgetHostDialog, ForgetHostPopover, type ForgetHostTarget } from "./ForgetHostPopover";
import { parseSshHostKeyConflict } from "./ssh-host-key-conflict";
import { HostHome } from "./HostHome";
import { LocalSshMenu, NewSessionMenu, WorkspaceTabs } from "./WorkspaceTabs";
import { formatQuickTarget, type QuickSshTarget } from "./quick-connection";
import { availableSshAlias, localShellDisplay, localSshShellLabels, sameQuickTarget, temporarySaveTarget, terminalEndpoint,
  type DetectedLocalSshShell, type LocalSshShell, type SessionSource } from "./session-source";
import { paneDropPositions, PaneDockingGuide, PaneDockingPreview, PaneDragHandle, TabReorderIndicator } from "./PaneDocking";
import { usePaneDocking } from "./use-pane-docking";
import { SplitSeparators } from "./SplitSeparators";
import { SidebarResizeHandle } from "./SidebarResizeHandle";
import { WindowTheme } from "./WindowTheme";
import { WorkbenchTitlebar } from "./WorkbenchTitlebar";
import { useThemeTransition } from "./use-theme-transition";
import { SessionManager, type SessionSnapshot } from "./session-runtime";
import { ToolJobManager } from "./tool-runtime";
import { ToolConnectionCheck, ToolAuthenticationQueue } from "./ToolConnectionCheck";
import { LinuxMonitorManager } from "./linux-monitor-runtime";
import { LinuxHostMonitor } from "./LinuxHostMonitor";
import { PortForwardManager } from "./port-forwarding";
import { PortForwarding } from "./PortForwarding";
import { forwardStorageKey, readForwardStorage } from "./port-forward-storage";
import { sftpActive, SftpFilesManager } from "./sftp-files";
import { SftpFiles } from "./SftpFiles";
import { NativeDialog as Dialog, NativeWindowsProvider, useNativeWindows } from "./native-windows";
import { invoke } from "@tauri-apps/api/core";
import type { HostRowSession } from "./HostRow";
import { copyHostMetadata, joinWorkbenchMenuGroups } from "./WorkbenchContextMenu";
import { pendingTmuxRecoveries, recentToolJobs, toolNames, type ToolKind, type ToolRequest, type ToolTarget } from "./tool-workflow";
import { resolveTerminalColorScheme, resolveTerminalTheme } from "./terminal-theme";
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
import { newSharedConnectionGeneration, getSshEnvironment, configEnvironment, configTargets, resolveSshConfig, type ConfigSnapshot, isDesktop, isSessionActive, type SshEnvironment, type SshStatus } from "./ssh";
import { readTerminalClipboard, writeTerminalClipboard } from "./terminal-clipboard";
import { pendingHostKey, readPendingHost, stagePendingHost, finishPendingHost, type PendingConfigHost } from "./host-config-pending";
import { hostDisambiguators, hostGroupMatches, hostGroupPath, hostStorageKey, mergeConfigHosts, sshCommand, sshRoute, sshRoutePreference, ungroupedHostGroup, type Host, type SshConfigHost, type SshRoute } from "./hosts";
import {
  commitHost, removeHost,
  parseHostStorage,
  readHostStorage,
  repairHostStorage,
  type HostMutation,
} from "./host-storage";

const ConfigBackup = lazy(() => import("./ConfigBackup").then(module => ({ default: module.ConfigBackup })));
const RemoteDesktop = lazy(() => import("./RemoteDesktop").then(module => ({ default: module.RemoteDesktop })));
const ExtensionCatalog = lazy(() => import("./ExtensionCatalog"));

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
  tagsInput: string;
  note: string;
  auth: "default" | "common" | "dedicated";
  keyPath: string;
  route: SshRoute;
  configRoute: ConnectionRoute;
  isJumpHost?: boolean;
  jumpDisabled?: boolean;
  sshAlias?: string;
}

interface SshConfigWritePreview {
  path: string;
  diff: string;
  digest: string;
  target?: Pick<Host, "user" | "port">;
}

const blankHost: HostDraft = {
  id: "",
  name: "",
  address: "",
  port: "22",
  user: "root",
  group: "",
  tagsInput: "",
  note: "",
  auth: "default",
  keyPath: "",
  route: "config",
  configRoute: {mode: "direct"},
};

function draftForHost(host: Host, keyPath: string): HostDraft {
  const { sshRoute: _sshRoute, useLocalProxy: _useLocalProxy, ...fields } = host;
  return { ...fields, group: host.group === ungroupedHostGroup ? "" : host.group,
    tagsInput: host.tags?.join("，") ?? "", port: String(host.port),
    auth: host.auth ?? "default", keyPath, route: sshRoute(host),
    configRoute: !host.routeManaged && sshRoute(host)==="local" ? {mode:"proxy",command:localProxyCommand}
      : !host.routeManaged && sshRoute(host)==="direct" ? {mode:"direct"} : host.configRoute ?? {mode:"direct"} };
}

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
  if (session.source === "local-powershell") return {
    connecting: "启动中", running: "运行中", connected: "运行中", disconnected: "已退出", error: "启动失败",
  }[session.status];
  return session.status === "running" && session.phase === "authenticated" ? "已认证，等待会话" : statusLabels[session.status];
}

export function App() {
  return (
    <ThemeProvider
      defaultPreset="paper"
      defaultMode="dark"
      storageKey="suterm-theme-v2"
      legacyModeStorageKey="mono-theme"
    >
      <TooltipProvider delayDuration={0}>
        <ToastProvider duration={3200}>
          <WindowTheme />
          <NativeWindowsProvider><Workbench /></NativeWindowsProvider>
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}

type SidebarView = WorkbenchSidebar | Exclude<ToolKind, "check" | "recovery">;
type CommandFillOrigin = "sidebar" | "quick-menu";

function Workbench() {
  const { mode: themeMode, resolved: theme, changeMode: setTheme, toggle: toggleTheme } = useThemeTransition();
  const { preset: themePreset, setPreset: setThemePreset } = useTheme();
  const workbenchBody = useRef<HTMLDivElement>(null);
  const desktop = isDesktop();
  const nativeWindows = useNativeWindows();
  const sharedAuthentication = useSharedAuthentication();
  const authenticatingToolJobIds = useMemo(
    () => new Set(sharedAuthentication.flatMap(prompt => prompt.waitingToolJobIds ?? [])),
    [sharedAuthentication],
  );
  const [hostStorage, setHostStorage] = useState(() => readHostStorage());
  const [initialWorkspaceStorage] = useState(() => readWorkspaceStorage());
  const [sessionManager] = useState(() => new SessionManager(theme, themePreset));
  const [toolManager] = useState(() => new ToolJobManager());
  const [commandRepository] = useState(() => new CommandRepositoryStore());
  const [terminalWorkflow] = useState(() => new TerminalWorkflow(sessionManager));
  const workflowState = useSyncExternalStore(terminalWorkflow.subscribe, terminalWorkflow.getSnapshot);
  const automationRunning = workflowState.broadcast || workflowState.triggersEnabled || workflowState.running > 0;
  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [workflowIntent, setWorkflowIntent] = useState(0);
  const [workflowPage, setWorkflowPage] = useState<WorkflowPage>("broadcast");
  const [workflowSession, setWorkflowSession] = useState<string | null>(null);
  const [recordingSession, setRecordingSession] = useState<string | null>(null);
  useEffect(() => {
    sessionManager.setDefaultTransferPicker(operation => nativeWindows.withPicker(undefined, operation));
  }, [sessionManager, nativeWindows.desktop]);
  const [recordingManager] = useState(() => new TerminalRecordingManager());
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [recordingsIntent, setRecordingsIntent] = useState(0);
  const [monitorManager] = useState(() => new LinuxMonitorManager(toolManager));
  const [forwardManager] = useState(() => new PortForwardManager(toolManager));
  const forwardConfigured = useRef(false);
  const [sftpManager] = useState(() => new SftpFilesManager(toolManager));
  const [sharedRecovery] = useState(() => new SharedRecoveryCoordinator({ sessions: sessionManager, tools: toolManager,
    monitors: monitorManager, sftp: sftpManager, forwards: forwardManager }));
  const [reconnectScope, setReconnectScope] = useState<ReconnectScope>("all");
  const [reconnectTarget, setReconnectTarget] = useState("");
  const [reconnectIntent, setReconnectIntent] = useState<string>();
  const toolReconnectControl = useMemo(() => createToolReconnectControl(sharedRecovery), [sharedRecovery]);
  const handleSelectReconnectTarget = useCallback((id: string) => {
    setReconnectTarget(id); setReconnectIntent(undefined);
  }, []);
  const [sharedRecoveryOpen, setSharedRecoveryOpen] = useState(false);
  const [sharedRecoveryIntent, setSharedRecoveryIntent] = useState(0);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [hasRecoverableSession, setHasRecoverableSession] = useState(false);
  const [configPreviewOpen, setConfigPreviewOpen] = useState(false);
  const [configPreviewIntent, setConfigPreviewIntent] = useState(0);
  const [configPreviewHost, setConfigPreviewHost] = useState<Host | null>(null);
  const [configPreviewOrigin, setConfigPreviewOrigin] = useState<"draft" | "check" | "session">("session");
  const configPreviewFromDraft = configPreviewOrigin === "draft";
  const sftpConnections = useSyncExternalStore(sftpManager.subscribe, sftpManager.getSnapshot);
  const [toolCheckOpen, setToolCheckOpen] = useState(false);
  const allToolJobs=useSyncExternalStore(toolManager.subscribe,toolManager.getSnapshot);
  const hasToolPrompt = allToolJobs.some(job => job.prompts.length);
  const diagnosticJob = recentToolJobs(allToolJobs, "check")[0];
  const recoveryJob = recentToolJobs(allToolJobs, "recovery")[0];
  const tmuxRecovery = usePendingTmuxRecovery(sharedRecovery);
  const requestSerial = useRef(0);
  const [toolRequests,setToolRequests]=useState<Partial<Record<ToolKind,ToolRequest>>>({});
  const [fileConfirmationOpen,setFileConfirmationOpen]=useState(false);
  const authenticationBlocked = nativeWindows.toolsBlocked || (!nativeWindows.desktop && (sharedAuthentication.length > 0 || hasToolPrompt));
  const modalToolBlocked = authenticationBlocked || (!nativeWindows.desktop && fileConfirmationOpen);
  const nativeWorkbenchBlocked = nativeWindows.desktop && nativeWindows.mainBlocked;
  const workbenchControlsDisabled = modalToolBlocked && !nativeWorkbenchBlocked;
  const sftpToolBlocked = authenticationBlocked || nativeWindows.isBlocked("sftp") || sharedAuthentication.length > 0 || allToolJobs.some(job => job.owner === "sftp" && job.prompts.length > 0);
  const monitorToolBlocked = modalToolBlocked || nativeWindows.isBlocked("monitor") || sharedAuthentication.length > 0 || allToolJobs.some(job => job.owner === "monitor" && job.prompts.length > 0);
  const forwardToolBlocked = modalToolBlocked || nativeWindows.isBlocked("forward") || sharedAuthentication.length > 0 || allToolJobs.some(job => job.owner === "forward" && job.prompts.length > 0);
  const checkToolBlocked = modalToolBlocked || nativeWindows.isBlocked("check") || sharedAuthentication.length > 0 || allToolJobs.some(job => job.owner === "check" && job.prompts.length > 0);
  const recoveryToolBlocked = modalToolBlocked || nativeWindows.isBlocked("session-recovery") || sharedAuthentication.length > 0 || allToolJobs.some(job => job.owner === "recovery" && job.prompts.length > 0);
  function isToolKindBlocked(kind: ToolKind) {
    if (kind === "sftp") return sftpToolBlocked || fileConfirmationOpen;
    if (kind === "monitor") return monitorToolBlocked;
    if (kind === "forward") return forwardToolBlocked;
    if (kind === "check") return checkToolBlocked;
    return recoveryToolBlocked;
  }
  function openTool(kind: ToolKind, target: ToolTarget, entry: HTMLElement | null) {
    if (isToolKindBlocked(kind)) { toast("请先完成工具认证或文件确认，再重新打开工具。"); return; }
    if (target.jobId) {
      if (!toolManager.getSnapshot().some(job => job.owner === kind && job.id === target.jobId && job.host.id === target.hostId)) {
        toast("此作业已释放或被替换，请查看最新记录。"); return;
      }
    } else if (target.hostId && !(kind === "sftp" ? sftpHosts : hosts).some(host => host.id === target.hostId)) {
      toast("此主机已失效，请重新选择主机。"); return;
    }
    const request: ToolRequest = { ...target, serial: ++requestSerial.current, returnFocus: entry, fallbackFocus: connectionsTrigger.current };
    setToolRequests(current => ({ ...current, [kind]: request }));
    if (kind === "check") setToolCheckOpen(true);
    else if (kind === "recovery") setRecoveryOpen(true);
    else chooseSidebar(kind);
  }
  function closeToolSidebar(kind: Exclude<ToolKind, "check" | "recovery">) {
    if (modalToolBlocked || sidebar !== kind) return;
    const request = toolRequests[kind];
    const source = request?.returnFocus?.closest("#connection-panel") ? "hosts" : null;
    chooseSidebar(source);
    scheduleFocus(() => {
      const targets = [request?.returnFocus, request?.fallbackFocus, document.querySelector<HTMLElement>(`button[aria-controls="${kind}-panel"]`)];
      targets.find(target => target?.isConnected && target.getClientRects().length && !target.closest("[inert]"))?.focus({ preventScroll: true });
    });
  }
  function toolPresented(_request: ToolRequest, error?: string) {
    if (error) toast(error);
  }
  function openHostTool(kind: ToolKind, hostId: string, entry: HTMLElement | null) {
    openTool(kind, { hostId }, entry);
  }
  function openForegroundTool(kind: "sftp" | "monitor" | "forward", entry: HTMLElement | null) {
    const availableHosts = kind === "sftp" ? sftpHosts : hosts;
    const hostId = active && (active.source === "saved-ssh" || kind === "sftp" && active.source === "temporary-ssh")
      && availableHosts.some(host => host.id === active.host.id) ? active.host.id : undefined;
    openTool(kind, { hostId }, entry);
  }
  function openReconnectSettings(scope: ReconnectScope, targetId = "", intentId?: string) {
    if (modalToolBlocked) return;
    if (intentId && !pendingTmuxRecoveries(sharedRecovery.getSnapshot().entries).some(entry => entry.id === targetId && entry.intentId === intentId)) {
      toast("此终端恢复已变化，请查看最新记录。"); return;
    }
    setReconnectScope(scope);
    setReconnectTarget(targetId);
    setReconnectIntent(intentId);
    setSharedRecoveryOpen(true);
    setSharedRecoveryIntent(n => n + 1);
  }
  const sessionSnapshots = useSyncExternalStore(sessionManager.subscribe, sessionManager.getSnapshot);
  const [workspace, setWorkspace] = useState(createWorkspace);
  const [recentHostIds, setRecentHostIds] = useState(initialWorkspaceStorage.document.recentHostIds);
  const [terminalSettings, setTerminalSettings] = useState(initialWorkspaceStorage.document.terminalSettings);
  const [terminalSettingsOpen, setTerminalSettingsOpen] = useState(false);
  const [settingsActivationIntent, setSettingsActivationIntent] = useState(0);
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const [settingsTipSuppressed, setSettingsTipSuppressed] = useState(false);
  useEffect(() => {
    if (!terminalSettingsOpen && document.documentElement.dataset.uiInputModality === "pointer") {
      setSettingsTipSuppressed(false);
    }
  }, [terminalSettingsOpen]);
  const [terminalInitializing, setTerminalInitializing] = useState(false);
  const [terminalFeedback, setTerminalFeedback] = useState("");
  const [sshFeedback, setSshFeedback] = useState("");
  const [terminalSaving, setTerminalSaving] = useState(false);
  const terminalSavingRef = useRef(false);
  const terminalSettingsBase = useRef("");
  const terminalSettingsOpening = useRef(0);
  const [terminalSettingsDraft, setTerminalSettingsDraft] = useState({ fontSize: "14", lineHeight: "1.55", scrollback: "3000", colorScheme: "follow" });
  const [terminalSettingsError, setTerminalSettingsError] = useState("");
  const [multilinePasteConfirmation, setMultilinePasteConfirmation] = useState(readMultilinePasteConfirmationPreference);
  useEffect(() => {
    function updatePastePreference(event: StorageEvent) {
      if (event.key === null || event.key === multilinePasteConfirmationPreferenceKey) {
        setMultilinePasteConfirmation(readMultilinePasteConfirmationPreference());
      }
    }
    window.addEventListener("storage", updatePastePreference);
    return () => window.removeEventListener("storage", updatePastePreference);
  }, []);
  const [reloadWorkspaceOpen, setReloadWorkspaceOpen] = useState(false);
  const [replacementId, setReplacementId] = useState<string | null>(null);
  const [replacementIntent, setReplacementIntent] = useState(0);
  const [replacementHostId, setReplacementHostId] = useState("");
  const stageViewport = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const lifecycleGeneration = useRef(0);
  const [search, setSearch] = useState("");
  const [sidebar, setSidebar] = useState<SidebarView>(() => {
    const preferred = readSidebarPreference();
    return preferred === undefined ? "hosts" : preferred;
  });
  const [filesWide, setFilesWide] = useState(false);
  const filesWorkspaceActive = sidebar === "sftp" && filesWide;
  const [splitHostSource, setSplitHostSource] = useState<string | null>(null);
  const connectionsOpen = sidebar === "hosts";
  const commandSidebarOpen = sidebar === "commands";
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const commandWindowRef = useRef<DialogHandle>(null);
  const commandWindowSidebarSource = useRef<{ button: HTMLButtonElement; fromEditor: boolean } | null>(null);
  const commandSidebarTrigger = useRef<HTMLButtonElement>(null);
  const [quickCommandDraft, setQuickCommandDraft] = useState<(QuickCommandTarget & { command: SavedCommand; origin: CommandFillOrigin; intent: string }) | null>(null);
  const quickFill = commandsOpen ? quickCommandDraft : null;
  useEffect(() => { if (!commandsOpen) setQuickCommandDraft(null); }, [commandsOpen]);
  const [commandMenu, setCommandMenu] = useState<{ sessionId: string | null } | null>(null);
  const [tabsForActiveHost, setTabsForActiveHost] = useState(false);
  const [commandInput, setCommandInput] = useState<{ sessionId: string; attempt: number; paneId?: string; docked: boolean } | null>(null);
  const commandSource = useRef<HTMLElement | null>(null);
  const commandTrigger = useRef<HTMLButtonElement>(null);
  function openTerminalCommands(source = document.activeElement) {
    if (commandMenu || modalToolBlocked || nativeWorkbenchBlocked || nativeWindows.isBlocked("shell-commands")
      || document.querySelector(':is([role="dialog"], [role="alertdialog"])[aria-modal="true"]:not([inert])')) return;
    commandSource.current = source instanceof HTMLElement && source !== document.body && source !== document.documentElement ? source : null;
    cancelAnimationFrame(pendingFocus.current);
    setCommandMenu({ sessionId: activeId });
  }
  function closeTerminalCommands() {
    flushSync(() => setCommandMenu(null));
    const source = commandSource.current;
    if (source?.isConnected && source !== document.body && !source.matches(':disabled, [aria-disabled="true"]')
      && !source.closest('[hidden], [inert], [aria-hidden="true"]') && source.getClientRects().length
      && getComputedStyle(source).visibility === "visible") source.focus({ preventScroll: true });
    if (document.activeElement !== source) commandTrigger.current?.focus({ preventScroll: true });
  }
  function selectTerminalCommand(action: () => void) {
    if (!terminalMenuOpen || nativeWindows.isBlocked("shell-commands")) return;
    closeTerminalCommands();
    action();
  }
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsIntent, setDetailsIntent] = useState(0);
  const [detailsSessionId, setDetailsSessionId] = useState<string | null>(null);
  const [recentOnly, setRecentOnly] = useState(false);
  const [openedOnly, setOpenedOnly] = useState(false);
  const [hostDialog, setHostDialog] = useState(false);
  const [hostDialogIntent, setHostDialogIntent] = useState(0);
  const [configBackupEntry, setConfigBackupEntry] = useState<HTMLElement | null>(null);
  const [configBackupPage, setConfigBackupPage] = useState<BackupTabPage>("export");
  const [configBackupIntent, setConfigBackupIntent] = useState(0);
  const [remoteDesktop, setRemoteDesktop] = useState<{ host: string; intent: number } | null>(null);
  const [extensionCatalogOpen, setExtensionCatalogOpen] = useState(false);
  const [extensionCatalogIntent, setExtensionCatalogIntent] = useState(0);
  const [hostDetails, setHostDetails] = useState<"sources" | "preferences" | null>(null);
  const [hostDetailsIntent, setHostDetailsIntent] = useState(0);
  const [hostSourceError, setHostSourceError] = useState("");
  const pendingHostPreferences = useRef(false);
  const hostPreferencesButton = useRef<HTMLButtonElement>(null);
  const hostConfigPreviewButton = useRef<HTMLButtonElement>(null);
  const pendingConfigPreviewReturn = useRef(false);
  const [pendingHostDiagnostic, setPendingHostDiagnostic] = useState("");
  const [forgetHostTarget, setForgetHostTarget] = useState<ForgetHostTarget | null>(null);
  const forgetIntentRef = useRef(0);
  const [removingHost, setRemovingHost] = useState(false);
  const [writeConfig, setWriteConfig] = useState(false);
  const openingDraft=useRef<HostDraft>(blankHost);
  const [configBase, setConfigBase] = useState<{ revision?: string; host?: SshConfigHost }>({});
  const [creatingOverride,setCreatingOverride] = useState(false);
  const [overrideDiff,setOverrideDiff] = useState<SshConfigWritePreview | null>(null);
  const [syncDiffPreview,setSyncDiffPreview] = useState<SshConfigWritePreview | null>(null);
  const syncPreviewGeneration = useRef(0);
  const [egress, setEgress] = useState<{busy: boolean; error: string; report: SshEgressReport | null}>({busy:false,error:"",report:null});
  const egressGeneration = useRef(0);
  const [identityIndex, setIdentityIndex] = useState<number | null>(null);
  const [writtenHost, setWrittenHost] = useState<Host | null>(null);
  const [fileRemoved, setFileRemoved] = useState(false);
  const [pendingHost,setPendingHost] = useState<PendingConfigHost | null>(() => {try{return readPendingHost();}catch{return null;}});
  const pendingOwner = useRef("");
  useEffect(() => {
    function refresh(event:StorageEvent) { if (event.key===null || event.key===pendingHostKey) {
      try {setPendingHost(readPendingHost());} catch(error) {setConnectionError(String(error));}
    }}
    window.addEventListener("storage",refresh);
    return ()=>window.removeEventListener("storage",refresh);
  },[]);
  const hostDialogRef = useRef<DialogHandle>(null);
  const hostDialogEntry = useRef<HTMLElement | null>(null);
  const [draft, setDraft] = useState<HostDraft>(blankHost);
  useEffect(() => { syncPreviewGeneration.current++; setSyncDiffPreview(null); }, [draft, identityIndex, configBase.revision, removingHost, creatingOverride, hostDialog]);
  const [savingTemporary, setSavingTemporary] = useState<Host | null>(null);
  const [keepOriginalConfig, setKeepOriginalConfig] = useState(false);
  const saveTargetGeneration = useRef(0);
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
  useEffect(() => {
    egressGeneration.current++;
    setEgress({busy:false,error:"",report:null});
    return () => { egressGeneration.current++; };
  }, [draft, identityIndex, configBase.revision, sshEnvironment?.configRevision, removingHost, creatingOverride, hostDialog]);
  const [sshScanning, setSshScanning] = useState(false);
  const [sshError, setSshError] = useState("");
  const [configReady, setConfigReady] = useState(false);
  const [settingsNavigation, setSettingsNavigation] = useState({ page: "终端外观", request: 0 });
  const [enhancementTarget, setEnhancementTarget] = useState<TerminalEnhancementTarget | null>(null);
  const enhancementTargetRef = useRef<TerminalEnhancementTarget | null>(null);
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
  const [helpIntent, setHelpIntent] = useState(0);
  const { toast } = useToast();
  const tabButtons = useRef(new Map<string, HTMLButtonElement>());
  const connectionsTrigger = useRef<HTMLButtonElement>(null);
  const pendingFocus = useRef<number>(0);
  useLayoutEffect(() => {
    if (!hostDialog || hostDialogIntent === 0) return;
    hostDialogRef.current?.activate({ returnFocus: hostDialogEntry.current, fallbackFocus: connectionsTrigger.current });
  }, [hostDialog, hostDialogIntent]);
  useEffect(() => {
    if (!hostDialog || !pendingHostPreferences.current) return;
    const frame = requestAnimationFrame(() => {
      hostPreferencesButton.current?.focus({ preventScroll: true });
      pendingHostPreferences.current = false;
      setHostDetails("preferences");
      setHostDetailsIntent(n => n + 1);
    });
    return () => cancelAnimationFrame(frame);
  }, [hostDialog]);
  useEffect(() => {
    if (!hostDialog || !pendingConfigPreviewReturn.current) return;
    const frame = requestAnimationFrame(() => {
      pendingConfigPreviewReturn.current = false;
      hostConfigPreviewButton.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [hostDialog]);
  useEffect(() => {
    if (!pendingHostDiagnostic || hostDialog || nativeWindows.mainModal || modalToolBlocked) return;
    setPendingHostDiagnostic("");
    openHostTool("check", pendingHostDiagnostic, hostDialogEntry.current);
  }, [pendingHostDiagnostic,hostDialog,nativeWindows.mainModal,modalToolBlocked]);
  const hostSearch = useRef<HTMLDivElement>(null);
  const browseHostsButton = useRef<HTMLButtonElement>(null);
  const [terminalSearchId, setTerminalSearchId] = useState<string | null>(null);
  const [terminalSearchFocus, setTerminalSearchFocus] = useState(0);
  const pasteGeneration = useRef(0);
  const [pasteDraft, setPasteDraft] = useState<{ sessionId: string; paneId: string | null; attempt: number; text: string; intent: string; editable: boolean } | null>(null);
  useEffect(() => () => { terminalSettingsOpening.current++; }, []);
  const shortcutHandler = useRef<(action: TerminalAction) => void>(() => undefined);
  const configHosts = sshEnvironment?.hosts ?? [];
  const hosts = useMemo(() => mergeConfigHosts(hostStorage.hosts, sshEnvironment?.hosts ?? [],sshEnvironment?.configTargetRevisions), [hostStorage.hosts, sshEnvironment?.hosts,sshEnvironment?.configTargetRevisions]);
  const hostGroupOptions = useMemo(() => {
    const names = new Set(hosts.map(host => host.group.trim()));
    names.delete(ungroupedHostGroup);
    names.delete("");
    return [...names].map(name => ({ value: name, label: name }));
  }, [hosts]);
  const hostLabels = useMemo(() => hostDisambiguators(hosts), [hosts]);
  const temporarySessionHostsKey = useMemo(() => {
    const parts: string[] = [];
    for (const session of sessionSnapshots) {
      if (session.source === "temporary-ssh") parts.push(`${session.host.id}\0${JSON.stringify(session.host)}`);
    }
    return parts.join("\n");
  }, [sessionSnapshots]);
  const temporarySessionHosts = useMemo(() => {
    if (!temporarySessionHostsKey) return [];
    const seen = new Map<string, Host>();
    for (const session of sessionSnapshots) {
      if (session.source === "temporary-ssh" && !seen.has(session.host.id)) seen.set(session.host.id, session.host);
    }
    return [...seen.values()];
  }, [temporarySessionHostsKey]);
  const sftpHosts = useMemo(() => {
    const targets = new Map(hosts.map(host => [host.id, host]));
    for (const host of temporarySessionHosts) {
      if (!targets.has(host.id)) targets.set(host.id, host);
    }
    for (const connection of sftpConnections) {
      if (connection.host.id.startsWith("quick-ssh:") && sftpActive(connection) && !targets.has(connection.host.id)) {
        targets.set(connection.host.id, connection.host);
      }
    }
    return [...targets.values()];
  }, [hosts, temporarySessionHosts, sftpConnections]);

  const editingHost = hosts.find(host => host.id === draft.id) ?? null;
  const originalConfigTarget = keepOriginalConfig ? (savingTemporary?.address ?? editingHost?.configTarget) : undefined;
  const historyPreferences = useSyncExternalStore(sessionManager.history.subscribe, sessionManager.history.getSnapshot);
  function hostStillExists(id: string) {
    const snapshot = readHostStorage();
    return (snapshot.status === "missing" || snapshot.status === "ready") && mergeConfigHosts(snapshot.hosts, configHosts, sshEnvironment?.configTargetRevisions).some(host => host.id === id);
  }
  const editHostEncoding = useHostDefaultEncoding(editingHost, hostStillExists, hostDialog && !removingHost);
  const recordingPolicy = useRecordingPolicyView(recordingManager, terminalSettingsOpen);
  const savedSshPasswordsView = useSavedSshPasswordsView(terminalSettingsOpen);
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
    if (terminalSavingRef.current || sshSavingRef.current || recordingPolicy.busy || enhancements.installationPending()) return false;
    terminalSettingsOpening.current++;
    enhancementTargetRef.current?.lifetime.abort();
    enhancementTargetRef.current = null;
    setEnhancementTarget(null);
    setTerminalSettingsOpen(false);
    return true;
  }
  async function openBackupFromSettings(initialPage: BackupTabPage = "export") {
    const closed = nativeWindows.desktop ? await nativeWindows.close("terminal-settings") : closeSettings();
    if (closed && !nativeWindows.isBlocked("terminal-settings")) {
      setConfigBackupPage(initialPage);
      setConfigBackupEntry(settingsTrigger.current);
      setConfigBackupIntent(n => n + 1);
    }
  }
  async function getFullBackupRecordingSettings() {
    if (!desktop) return undefined;
    try {
      const policy = await nativeRecordingBackend.settings();
      return policy.status === "ready" ? policy.settings : undefined;
    } catch {
      return undefined;
    }
  }
  async function handleFullBackupRestored(result: AppRestoreResult) {
    setHostStorage(result.hostStorage);
    const ws = result.workspaceStorage;
    if (ws.status === "ready") {
      const preserveFonts = ws.document.terminalSettings.fontSize === terminalSettings.fontSize;
      setTerminalSettings(ws.document.terminalSettings);
      setRecentHostIds(ws.document.recentHostIds);
      sessionManager.applySettings(ws.document.terminalSettings, preserveFonts);
      workspaceStorage.reset(ws);
    }
    if (result.appliedSidebar !== undefined) {
      setSidebar(result.appliedSidebar);
    }
    if (result.appliedTheme) {
      const presetValid = THEME_PRESETS.some(item => item.id === result.appliedTheme?.preset);
      if (presetValid) setThemePreset(result.appliedTheme.preset as ThemePreset);
      setTheme(result.appliedTheme.mode);
    }
    commandRepository.reload();
    terminalWorkflow.reload();
    sessionManager.history.reload();
    if (desktop && result.recordingSettingsToApply) {
      try {
        const currentPolicy = await nativeRecordingBackend.settings();
        await nativeRecordingBackend.saveSettings(result.recordingSettingsToApply, currentPolicy.raw);
      } catch {
        // Keep the rest of the restore completed even if recording store is currently locked.
      }
      await recordingManager.refreshPolicy();
    }
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    if (desktop) {
      await scanSshEnvironment();
    }
  }
  function closeConfigBackup() {
    setConfigBackupEntry(null);
    scheduleFocus(() => {
      if (document.activeElement === document.body) configBackupEntry?.focus({ preventScroll: true });
    });
  }
  const hostConfiguration = useMemo(() => JSON.stringify(sftpHosts), [sftpHosts]);
  useEffect(() => {
    const configure = () => {
      let commonKeyPath: string | null = null;
      try { commonKeyPath = localStorage.getItem(commonKeyStorageKey)?.trim() || null; } catch { /* Managers report unavailable keys at their action entry. */ }
      sharedRecovery.configureContext(sftpHosts, commonKeyPath, sshEnvironment?.configRevision ?? "");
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
  const savedIds = useMemo(() => new Set(hostStorage.hosts.map(host => host.id)), [hostStorage.hosts]);
  const panes = useMemo(() => workspacePanes(workspace), [workspace]);
  const sessions: Session[] = useMemo(() => {
    const snapshots = new Map(sessionSnapshots.map(snapshot => [snapshot.sessionId, snapshot]));
    return panes.flatMap(pane => {
      const snapshot = snapshots.get(pane.sessionId);
      return snapshot ? [{ ...snapshot, id: pane.sessionId, number: pane.number }] : [];
    });
  }, [panes, sessionSnapshots]);
  const sessionsById = useMemo(() => new Map(sessions.map(session => [session.id, session])), [sessions]);
  const activeTab = activeWorkspaceTab(workspace);
  const visiblePanes = useMemo(() => activeTab ? panesInNode(activeTab.root) : [], [activeTab?.root]);
  const activeId = visiblePanes.find(pane => pane.id === activeTab?.activePaneId)?.sessionId ?? null;
  const terminalMenuOpen = commandMenu?.sessionId === activeId && !modalToolBlocked && !nativeWorkbenchBlocked;
  useLayoutEffect(() => {
    if (commandMenu && !terminalMenuOpen) setCommandMenu(null);
  }, [commandMenu, terminalMenuOpen]);
  const isSplit = visiblePanes.length > 1;
  const layout = activeTab && stageSize.width > 0 && stageSize.height > 0
    ? layoutWorkspaceNode(activeTab.root, stageSize.width, stageSize.height) : null;
  const activePaneLayout = layout?.panes.find(item => item.pane.sessionId === activeId);
  const active = activeId ? sessionsById.get(activeId) ?? null : null;
  const activeRuntime = active && sessionManager.get(active.id);
  const enhancements = useTerminalEnhancementsView(enhancementTarget, activeRuntime === enhancementTarget?.runtime, sessionManager, toolManager, terminalSettingsOpen);
  const settingsBusy = terminalSaving || sshSaving || recordingPolicy.busy || enhancements.installationBusy;
  useLayoutEffect(() => {
    const target = enhancementTarget;
    if (!target) return;
    const invalidateOriginalTarget = () => {
      if (enhancementTargetRef.current !== target) return;
      const next = enhancements.installationWriting()
        ? isTerminalEnhancementConnectionCurrent(target, sessionManager) ? target : null
        : activeRuntime === target.runtime ? resolveTerminalEnhancementTarget(target, sessionManager) : null;
      if (!next) target.lifetime.abort();
      else if (next !== target) {
        enhancementTargetRef.current = next;
        setEnhancementTarget(next);
      }
    };
    invalidateOriginalTarget();
    return sessionManager.subscribe(invalidateOriginalTarget);
  }, [enhancementTarget, activeRuntime, sessionManager, enhancements.installationBusy]);
  const quickCommandTarget: QuickCommandTarget | null = active?.status === "connected" && active.source !== "local-powershell" && activeRuntime
    ? { sessionId: active.id, attempt: active.attempt, paneId: activeRuntime.getActivePaneId(), hostId: active.host.id, group: active.host.group }
    : null;
  function getQuickCommandRuntime(target: QuickCommandTarget) {
    const runtime = sessionManager.get(target.sessionId);
    const snapshot = runtime?.getSnapshot();
    return target.sessionId === activeId && runtime && snapshot?.status === "connected" && snapshot.source !== "local-powershell"
      && snapshot.attempt === target.attempt && runtime.getActivePaneId() === target.paneId
      && snapshot.host.id === target.hostId && snapshot.host.group === target.group ? runtime : null;
  }
  function resolveCommandFill(command: SavedCommand, target: QuickCommandTarget, origin: CommandFillOrigin) {
    const runtime = getQuickCommandRuntime(target);
    if (!runtime || modalToolBlocked || nativeWindows.isBlocked("shell-commands")) throw new Error("当前 SSH 分屏已变化，请重新选择指令。");
    const saved = commandRepository.getSnapshot();
    const current = saved.commands.find(item => item.id === command.id);
    if (saved.status !== "ready" || current !== command || (origin === "quick-menu" && !current.pinned) || !commandApplies(current, target)) {
      throw new Error("此指令或适用范围已变化，请重新选择。");
    }
    return runtime;
  }
  function fillSavedCommand(command: SavedCommand, target: QuickCommandTarget, origin: CommandFillOrigin, values: Record<string, string> = {}) {
    const runtime = resolveCommandFill(command, target, origin);
    const prepared = prepareQuickCommand(command, values, runtime.getPaneShellKind(target.paneId) ?? "bash");
    runtime.sendPrepared(prepared, false, target.paneId);
  }
  function selectSavedCommand(command: SavedCommand, target: QuickCommandTarget, origin: CommandFillOrigin, source?: HTMLButtonElement) {
    if (commandEditor) {
      activateCommandWindow();
      return false;
    }
    try {
      if (command.parameters.length || commandRepository.getPreviewBeforeFill()) {
        resolveCommandFill(command, target, origin);
        commandWindowSidebarSource.current = source ? { button: source, fromEditor: false } : null;
        setQuickCommandDraft({ ...target, command, origin, intent: crypto.randomUUID() });
        setCommandsOpen(true);
        return false;
      }
      fillSavedCommand(command, target, origin);
      return true;
    } catch (error) {
      toast(`未填入「${command.name}」。${error instanceof Error ? error.message : String(error)}`);
      return false;
    }
  }
  function focusQuickCommandTarget(target: QuickCommandTarget) {
    if (getQuickCommandRuntime(target) && !modalToolBlocked && !nativeWindows.isBlocked("shell-commands")) focusSession(target.sessionId);
  }
  function openCommandLibrary(source?: HTMLButtonElement) {
    if (commandEditor) { activateCommandWindow(); return; }
    commandWindowSidebarSource.current = source ? { button: source, fromEditor: false } : null;
    if (commandsOpen) activateCommandWindow();
    setQuickCommandDraft(null);
    setCommandsOpen(true);
  }
  useEffect(() => {
    if (splitHostSource && (splitHostSource !== activeId || sidebar !== "hosts")) setSplitHostSource(null);
  }, [activeId, splitHostSource, sidebar]);
  // The state indicator and row activation refer to the same pane.
  const previousHostSessions = useRef<Map<string, HostRowSession>>(new Map());
  const hostSessions = useMemo(() => {
    const previous = previousHostSessions.current;
    const result = new Map<string, HostRowSession>();
    const visibleIds = new Set(visiblePanes.map(pane => pane.sessionId));
    const ranked = [...(active ? [active] : []), ...sessions.filter(session => visibleIds.has(session.id)), ...sessions];
    for (const session of ranked) {
      if (!result.has(session.host.id)) {
        const id = session.id;
        const status = session.attempt < 0 ? "waiting" : session.status;
        const label = session.attempt < 0 ? "等待连接" : sessionStatusLabel(session);
        const existing = previous.get(session.host.id);
        result.set(
          session.host.id,
          existing && existing.id === id && existing.status === status && existing.label === label
            ? existing
            : { id, status, label },
        );
      }
    }
    if (result.size === previous.size && Array.from(result).every(([key, value]) => previous.get(key) === value)) {
      return previous;
    }
    previousHostSessions.current = result;
    return result;
  }, [visiblePanes, sessions, active]);
  function openWorkflowSettings(page: WorkflowPage, sessionId = active?.id) {
    setWorkflowSession(sessionId ?? null);
    setWorkflowPage(page);
    setWorkflowOpen(true);
    setWorkflowIntent(n => n + 1);
  }
  const workflowRuntime = workflowSession ? sessionManager.get(workflowSession) : undefined;
  const workflowTarget = workflowRuntime?.getSnapshot();
  const terminalRecordingView = useTerminalRecordingView({ manager: recordingManager,
    source: recordingSession ? sessionManager.get(recordingSession) ?? null : null, open: recordingsOpen,
    onOpenPolicy: () => { setRecordingsOpen(false); requestAnimationFrame(() => void openTerminalSettings("终端录制")); } });
  const terminalWorkflowView = useTerminalWorkflowView({ open: workflowOpen, workflow: terminalWorkflow, sessions: sessionSnapshots,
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
  const quickRuntime = quickFill && getQuickCommandRuntime(quickFill);
  const shellCommands = useShellCommandsView({
    quickFill: quickFill ?? undefined,
    libraryVisible: commandsOpen && !modalToolBlocked,
    target: quickFill ? { hostId: quickFill.hostId, group: quickFill.group, connectionId: quickFill.hostId,
      channelId: `${quickFill.sessionId}:${quickFill.paneId ?? ""}`, attempt: String(quickFill.attempt), connected: !!quickRuntime,
      shell: quickRuntime?.getPaneShellKind(quickFill.paneId) ?? "bash" }
      : active ? { hostId: active.host.id, group: active.host.group, connectionId: active.host.id,
      channelId: `${active.sessionId}:${active.channelId ?? ""}`, attempt: String(active.attempt), connected: active.status === "connected",
      shell: active.shellKind ?? "bash" } : null,
    repository: commandRepository, history: sessionManager.history, integration: active?.shellIntegration,
    shellHookInstalled: active?.shellHookInstalled,
    onOpenEnhancements: active && active.source !== "local-powershell" ? () => { void openTerminalSettings("终端增强"); } : undefined,
    broadcastLabel: terminalWorkflow.getSnapshot().groupName,
    broadcastTargets: terminalWorkflow.getSnapshot().targets.flatMap(target => {
      const snapshot = sessionManager.get(target.sessionId)?.getSnapshot();
      return snapshot?.attempt === target.attempt && snapshot.status === "connected"
        ? [{ ...target, label: `${snapshot.host.name} · ${target.paneId ?? target.sessionId.slice(0, 8)}`, generation: sessionManager.get(target.sessionId)?.getShellBinding(target.paneId)?.generation, shell: sessionManager.get(target.sessionId)?.getPaneShellKind(target.paneId) ?? "bash", hostId: snapshot.host.id, group: snapshot.host.group }] : [];
    }),
    onSend: async command => {
      if (quickFill) {
        if (command.execute || command.broadcastTargets || command.sourceCommand !== quickFill.command) {
          throw new Error("请选择一条要填入的指令。");
        }
        fillSavedCommand(quickFill.command, quickFill, quickFill.origin, command.parameterValues);
        commandWindowSidebarSource.current = null;
        setCommandsOpen(false);
        focusSession(quickFill.sessionId);
        return;
      }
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
      commandWindowSidebarSource.current = null;
      setCommandsOpen(false);
      focusSession(active.id);
    },
  });
  const commandEditor = shellCommands.sidebarEditor;
  const commandPopupIntent = commandEditor ? `edit:${commandEditor.id}` : quickFill?.intent;
  const commandWindowOpen = Boolean(commandEditor || commandsOpen);
  const commandWindowVisible = commandWindowOpen && !modalToolBlocked;
  function activateCommandWindow() {
    const source = commandWindowSidebarSource.current?.button;
    if (source) {
      commandWindowRef.current?.activate({ returnFocus: source, fallbackFocus: commandSidebarTrigger.current });
    } else if (nativeWindows.desktop) void nativeWindows.show("shell-commands");
  }
  useEffect(() => {
    if (commandWindowVisible && (commandPopupIntent || commandWindowSidebarSource.current)) activateCommandWindow();
  }, [commandPopupIntent, commandWindowVisible, nativeWindows.desktop]);
  useEffect(() => {
    const source = commandWindowSidebarSource.current;
    if (commandWindowOpen || modalToolBlocked || !source) return;
    commandWindowSidebarSource.current = null;
    if (nativeWindows.desktop) return;
    const fallback = commandSidebarTrigger.current;
    const modalBlocker = '[inert], [aria-hidden="true"]';
    function canFocus(target: Element | null): target is HTMLElement {
      return target instanceof HTMLElement && target.isConnected && !target.matches(':disabled, [aria-disabled="true"]')
        && !target.closest('[hidden], ' + modalBlocker) && target.getClientRects().length > 0
        && getComputedStyle(target).visibility === "visible";
    }
    let frame = 0;
    let observer: MutationObserver | undefined;
    const restore = () => {
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        if (!source.fromEditor && canFocus(active) && workbenchBody.current?.parentElement?.contains(active)) return;
        for (const target of [source.button, fallback]) {
          if (canFocus(target)) {
            target.focus({ preventScroll: true });
            if (document.activeElement === target) return;
          }
        }
      });
    };
    if (fallback?.closest(modalBlocker)) {
      // The embedded modal keeps the workbench aria-hidden until its exit completes.
      observer = new MutationObserver(() => {
        if (fallback.closest(modalBlocker)) return;
        observer?.disconnect();
        restore();
      });
      for (let node: HTMLElement | null = fallback; node; node = node.parentElement) {
        observer.observe(node, { attributes: true, attributeFilter: ["inert", "aria-hidden"] });
      }
    } else {
      restore();
    }
    return () => { observer?.disconnect(); cancelAnimationFrame(frame); };
  }, [commandWindowOpen, modalToolBlocked, nativeWindows.desktop]);
  function openCommandSidebarEditor(command: SavedCommand | undefined, source: HTMLButtonElement, defaultGroup?: string) {
    if (modalToolBlocked || nativeWindows.isBlocked("shell-commands")) return;
    if (commandEditor) { activateCommandWindow(); return; }
    const message = shellCommands.openSidebarEditor(command, defaultGroup);
    if (message) { toast(message); return; }
    commandWindowSidebarSource.current = { button: source, fromEditor: true };
    setQuickCommandDraft(null);
    setCommandsOpen(false);
  }
  const terminalColorScheme = resolveTerminalColorScheme(terminalSettings.colorScheme, theme);
  const persistedSessionsKey = useMemo(
    () => sessionSnapshots.map(session => `${session.sessionId}\0${session.source ?? ""}\0${session.host.id}\0${session.host.name}\0${session.fontSize}\0${session.localShell ?? ""}`).join("\n"),
    [sessionSnapshots],
  );
  const persistedSessions = useMemo(
    () => sessionSnapshots.map(session => ({
      sessionId: session.sessionId,
      source: session.source,
      host: { id: session.host.id, name: session.host.name },
      fontSize: session.fontSize,
      localShell: session.localShell,
    })),
    [persistedSessionsKey],
  );
  const workspaceDocument = useMemo(
    () => createWorkspaceDocument(workspace, persistedSessions, recentHostIds, terminalSettings, {
      connectionsOpen, commandsOpen,
    }),
    [workspace, persistedSessions, recentHostIds, terminalSettings, connectionsOpen, commandsOpen],
  );
  const managedRecoveryKey = useMemo(
    () => sessionSnapshots.filter(session => session.recoveryRecordId).map(session => `${session.sessionId}\0${session.recoveryRecordId!}`).join("\n"),
    [sessionSnapshots],
  );
  const managedRecoveryPairs = useMemo(
    () => sessionSnapshots.filter(session => session.recoveryRecordId).map(session => ({ sessionId: session.sessionId, recordId: session.recoveryRecordId! })),
    [managedRecoveryKey],
  );
  const recoveryLayout: RecoveryLayout = useMemo(
    () => ({ workspace: workspaceDocument.workspace, sessions: workspaceDocument.sessions, managed: managedRecoveryPairs }),
    [workspaceDocument, managedRecoveryPairs],
  );
  const recoveryLayoutKey = useMemo(
    () => recoveryLayout.managed?.length ? JSON.stringify(recoveryLayout) : "",
    [recoveryLayout],
  );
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
  const pasteSession = sessions.find(session => session.id === pasteDraft?.sessionId);
  const pasteAvailable = Boolean(pasteDraft && pasteSession?.attempt === pasteDraft.attempt && pasteSession.enabled
    && pasteSession.status !== "error" && pasteSession.status !== "disconnected");
  const commandInputSession = sessions.find(session => session.id === commandInput?.sessionId);
  const sessionIdsKey = useMemo(() => sessions.map(session => session.id).join("\0"), [sessions]);
  const sessionIds = useMemo(() => sessions.map(session => session.id), [sessionIdsKey]);
  const tabIds = useMemo(() => workspace.tabs.map(tab => tab.id), [workspace.tabs]);
  const paneDocking = usePaneDocking({
    activeTabId: workspace.activeTabId,
    activeSessionId: activeId,
    layoutVersion: workspace,
    width: stageSize.width,
    height: stageSize.height,
    sessionIds,
    tabIds,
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
  const workspaceStorage = useWorkspaceStorage(
    initialWorkspaceStorage,
    workspaceDocument,
    !paneDocking.preview && !paneDocking.draggedTabId,
  );
  const activeSessionCount = sessions.filter((session) => isSessionActive(session.status)).length;
  const canDisconnectActive = Boolean(active?.enabled
    && (isSessionActive(active.status) || active.status === "connecting"));
  const hostSearchIndex = useMemo(() => new Map(hosts.map(host => [host.id,
    `${host.name} ${host.address} ${host.user} ${host.note} ${host.group} ${hostGroupPath(host.group)} ${host.sshAlias ?? ""} ${host.tags?.join(" ") ?? ""}`.toLowerCase(),
  ])), [hosts]);
  const availableHosts = useMemo(() => {
    if (!recentOnly) return hosts;
    const byId = new Map(hosts.map(host => [host.id, host]));
    return recentHostIds.flatMap(id => byId.get(id) ?? []);
  }, [hosts, recentOnly, recentHostIds]);
  const visibleHosts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return availableHosts.filter(host => hostSearchIndex.get(host.id)?.includes(query)
      && hostGroupMatches(host.group, groupFilter) && (!openedOnly || hostSessions.has(host.id)));
  }, [availableHosts, hostSearchIndex, search, groupFilter, openedOnly, openedOnly ? hostSessions : null]);

  useLayoutEffect(() => {
    sessionManager.setInterfaceTheme(theme, themePreset);
  }, [sessionManager, theme, themePreset]);

  useEffect(() => {
    for (const runtime of sessionSnapshots) {
      const host = hosts.find(item => item.id === runtime.host.id);
      if (host) sessionManager.get(runtime.sessionId)?.updateRestoredHost(host);
    }
  }, [hostStorage, sshEnvironment]);

  function restoreWorkspaceSessions(snapshot: WorkspaceStorageSnapshot) {
    const currentHosts = mergeConfigHosts(readHostStorage().hosts, configHosts,sshEnvironment?.configTargetRevisions);
    const recoveryRecords = readRecoveryStorage().records;
    for (const saved of snapshot.document.sessions) {
      if (saved.kind === "local-powershell") {
        sessionManager.restore(saved.sessionId, localShellDisplay(saved.localShell), { ...snapshot.document.terminalSettings, fontSize: saved.fontSize },
          snapshot.document.terminalSettings.fontSize, undefined, "local-powershell", saved.localShell);
        continue;
      }
      const host = currentHosts.find(item => item.id === saved.hostId) ?? {
        id: saved.hostId, name: saved.hostName, address: "", user: "", port: 22, group: "待恢复", note: "",
      };
      const mapping = recoveryRecords.flatMap(record => record.layout?.managed ?? []).find(item => item.sessionId === saved.sessionId);
      const record = mapping && recoveryRecords.find(item => item.id === mapping.recordId);
      const recovery = mapping ? { managedSession: { action: "attach" as const, sessionId: record?.sessionId ?? "missing-record",
        ...(record?.tmuxIdentity ? { identity: record.tmuxIdentity } : {}) }, recordId: mapping.recordId, expectedConfigRevision: record?.target.configRevision } : undefined;
      sessionManager.restore(saved.sessionId, host, { ...snapshot.document.terminalSettings, fontSize: saved.fontSize },
        snapshot.document.terminalSettings.fontSize, recovery, "saved-ssh", saved.localShell);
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
    if (preferredSidebar === "commands") setSidebar("commands");
    else if (!savedWorkspace.tabs.length && preferredSidebar === undefined) setSidebar(null);
    else setSidebar(preferences.connectionsOpen || preferredSidebar === "hosts" ? "hosts" : null);
    commandWindowSidebarSource.current = null;
    setQuickCommandDraft(null);
    setCommandsOpen(snapshot.document.preferences.commandsOpen);
    setTerminalSearchId(null);
    setPasteDraft(null);
    setReplacementId(null);
    pasteGeneration.current++;
    workspaceStorage.reset(snapshot);
    setReloadWorkspaceOpen(false);
  }

  function openHostEncoding(hostId: string) {
    const host = latestHost(hostId);
    if (host) openHost(host, commandSource.current, "preferences");
  }

  function createEnhancementTarget(): TerminalEnhancementTarget | null {
    const snapshot = activeRuntime?.getSnapshot();
    const paneId = activeRuntime?.getActivePaneId();
    const waiting = (snapshot?.status === "connecting" || snapshot?.status === "running") && !snapshot.managedSession;
    return activeRuntime && snapshot && (snapshot.status === "connected" || waiting) && snapshot.source !== "local-powershell"
      && (!snapshot.managedSession?.controlMode || paneId && activeRuntime.hasPane(paneId))
      ? { runtime: activeRuntime, attempt: snapshot.attempt, paneId, waiting, intent: crypto.randomUUID(), lifetime: new AbortController(),
        splitNumber: isSplit ? visiblePanes.findIndex(pane => pane.sessionId === snapshot.sessionId) + 1 : undefined,
        hostName: snapshot.host.name, endpoint: terminalEndpoint(snapshot.host, snapshot.effectiveConfig), securityContext: snapshot.securityContext,
        configRevision: snapshot.recoveryConfigRevision ?? snapshot.host.targetRevision ?? sshEnvironment?.configRevision }
      : null;
  }

  function captureEnhancementTarget() {
    const previous = enhancementTargetRef.current;
    if (previous && previous.runtime === activeRuntime && resolveTerminalEnhancementTarget(previous, sessionManager)) return;
    previous?.lifetime.abort();
    const target = createEnhancementTarget();
    enhancementTargetRef.current = target;
    setEnhancementTarget(target);
  }

  async function openTerminalSettings(page?: string) {
    if (terminalSettingsOpen) {
      if (page && !enhancements.installationPending()) {
        if (page === "终端增强") captureEnhancementTarget();
        setSettingsNavigation(current => ({ page, request: current.request + 1 }));
      }
      setSettingsActivationIntent(n => n + 1);
      void nativeWindows.show("terminal-settings"); return;
    }
    if (nativeWindows.isBlocked("terminal-settings")) return;
    captureEnhancementTarget();
    setSettingsNavigation(current => ({ page: page ?? "终端外观", request: current.request + 1 }));
    setTerminalSettingsOpen(true);
    setSettingsActivationIntent(n => n + 1);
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

  type ComputedTabItem = {
    id: string;
    sessionId: string;
    name: string;
    number: number;
    count: number;
    status: SshStatus;
    unreadOutput: boolean;
    restored: boolean;
    statusLabel: string;
  };
  const previousWorkspaceTabs = useRef<ComputedTabItem[]>([]);
  const workspaceTabs = useMemo(() => {
    const previousById = new Map(previousWorkspaceTabs.current.map(item => [item.id, item]));
    const next = workspace.tabs.flatMap(tab => {
      const tabPanes = panesInNode(tab.root);
      const tabSessions = tabPanes.flatMap(pane => sessionsById.get(pane.sessionId) ?? []);
      if (tabsForActiveHost && active && !tabSessions.some(session => session.host.id === active.host.id)
        && tab.id !== workspace.activeTabId) return [];
      const first = sessionsById.get(tabPanes[0].sessionId);
      const currentPane = tabPanes.find(pane => pane.id === tab.activePaneId);
      const current = currentPane ? sessionsById.get(currentPane.sessionId) : undefined;
      if (!first || !current) return [];
      const candidate: ComputedTabItem = {
        id: tab.id,
        sessionId: current.id,
        name: first.source === "local-powershell" ? (first.localShell || !first.shellVersion ? first.host.name : `PowerShell ${first.shellVersion}`)
          : first.localShell ? `${first.host.name} · ${localSshShellLabels[first.localShell]}` : first.host.name,
        number: first.number,
        count: tabPanes.length,
        status: current.status,
        unreadOutput: tab.id !== workspace.activeTabId && tabSessions.some(session => session.unreadOutput),
        restored: current.attempt < 0,
        statusLabel: current.attempt < 0 ? (current.source === "local-powershell" ? "等待启动" : "等待连接") : sessionStatusLabel(current),
      };
      const prev = previousById.get(tab.id);
      if (prev && prev.sessionId === candidate.sessionId && prev.name === candidate.name
        && prev.number === candidate.number && prev.count === candidate.count && prev.status === candidate.status
        && prev.unreadOutput === candidate.unreadOutput && prev.restored === candidate.restored
        && prev.statusLabel === candidate.statusLabel) {
        return [prev];
      }
      return [candidate];
    });
    const prevList = previousWorkspaceTabs.current;
    if (next.length === prevList.length && next.every((item, idx) => item === prevList[idx])) {
      return prevList;
    }
    previousWorkspaceTabs.current = next;
    return next;
  }, [workspace, sessionsById, tabsForActiveHost, active]);

  shortcutHandler.current = action => { if (!nativeWindows.mainBlocked) runTerminalAction(action, activeId); };
  useLayoutEffect(() => {
    if (!nativeWorkbenchBlocked) return;
    const isRecallControl = (target: EventTarget | null) => target instanceof Element
      && target.closest(".native-window-recall, .native-window-owner-error");
    const block = (event: Event) => {
      if (isRecallControl(event.target)) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    const blockFocus = (event: FocusEvent) => {
      if (isRecallControl(event.target)) return;
      if (event.target instanceof HTMLElement) event.target.blur();
      event.stopImmediatePropagation();
    };
    const blockedEvents = ["pointerdown", "click", "auxclick", "contextmenu", "keydown", "keyup", "submit"];
    for (const name of blockedEvents) document.addEventListener(name, block, true);
    document.addEventListener("focusin", blockFocus, true);
    return () => {
      for (const name of blockedEvents) document.removeEventListener(name, block, true);
      document.removeEventListener("focusin", blockFocus, true);
    };
  }, [nativeWorkbenchBlocked]);
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const target = event.target;
      // A modeless tool leaves main-area shortcuts available. Its controls and
      // portaled popups still own their keys; a real modal blocks the whole page.
      if (event.defaultPrevented || nativeWindows.mainBlocked || !(target instanceof Element)
        || target.closest('.terminal-emulator, [role="dialog"], [role="alertdialog"], [data-sk-popover-content], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"]')) return;
      const action = resolveTerminalShortcut(event);
      if (!action || action === "paste" || action === "copy") return;
      if (action !== "focus-actions" && target.closest('.tool-sidebar, .command-sidebar, input, textarea, select, [contenteditable="true"], [role="combobox"]')) return;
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
    const refresh = () => setHostStorage(current => {
      try {
        const raw = localStorage.getItem(hostStorageKey);
        if (raw === current.raw && current.status !== "unavailable") {
          return current;
        }
      } catch {
        // Fall through to readHostStorage() so unavailable storage is surfaced.
      }
      const next = readHostStorage();
      return current.status === next.status && current.raw === next.raw && current.message === next.message ? current : next;
    });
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

  // Poll only the bounded static config chain. Private key discovery remains a manual scan.
  useEffect(() => {
    if (!isDesktop() || !configReady) return;
    let live = true;
    let busy = false;
    async function refreshConfig() {
      if (busy || !live || document.visibilityState === "hidden" || savingRef.current) return;
      busy = true;
      const generation = scanGeneration.current;
      try {
        const config = await invoke<ConfigSnapshot>("ssh_config_snapshot",{targets:configTargets()});
        if (live && config && generation === scanGeneration.current && !savingRef.current) {
          setSshEnvironment(current => current && (config.revision !== current.configRevision || Object.entries(config.targetRevisions ?? {}).some(([key,token])=>current.configTargetRevisions?.[key] !== token)) ? configEnvironment(current, config) : current);
        }
      } catch { /* Saving always verifies the revision again in the native process. */ }
      finally { busy = false; }
    }
    const timer = window.setInterval(() => void refreshConfig(), 3000);
    window.addEventListener("focus", refreshConfig);
    return () => { live = false; window.clearInterval(timer); window.removeEventListener("focus", refreshConfig); };
  }, [configReady]);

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
    const currentHosts = mergeConfigHosts(snapshot.hosts, configHosts, sshEnvironment?.configTargetRevisions);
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
    const sessionId = openSession(latest, key, undefined, "saved-ssh", splitHostSource
      ? { sourceId: splitHostSource, direction: "horizontal" } : undefined);
    if (sessionId) focusSession(sessionId);
  }

  function openTemporary(target: QuickSshTarget) {
    if (!isDesktop()) { setConnectionError("请在 SuTerm 桌面应用中建立临时 SSH 连接。"); return; }
    const existing = sftpHosts.find(host => host.id.startsWith("quick-ssh:") && !savedIds.has(host.id) && sameQuickTarget(host, target));
    const host: Host = existing ?? { ...target, id: `quick-ssh:${crypto.randomUUID()}`,
      name: formatQuickTarget(target),
      auth: "default", group: "临时连接", note: "" };
    const id = openSession(host, null, undefined, "temporary-ssh", splitHostSource
      ? { sourceId: splitHostSource, direction: "horizontal" } : undefined);
    if (id) focusSession(id);
  }

  function openLocalShell(shell?: DetectedLocalSshShell, sourceId?: string) {
    if (!isDesktop()) {
      setConnectionError("本地终端需要使用 Windows 桌面应用。");
      return;
    }
    const id = openSession(localShellDisplay(shell), null, undefined, "local-powershell",
      sourceId ? { sourceId, direction: "horizontal" } : undefined, shell);
    if (id) focusSession(id);
  }

  function openSshWithTerminal(shell: LocalSshShell | undefined, source: Session) {
    const snapshot = sessionManager.get(source.id)?.getSnapshot();
    if (!snapshot || snapshot.attempt !== source.attempt || snapshot.source === "local-powershell" || snapshot.localShell === shell) return;
    const host = snapshot.attempt >= 0 || snapshot.source === "temporary-ssh" ? snapshot.host : latestHost(snapshot.host.id);
    if (!host?.address) return;
    const key = snapshot.attempt >= 0 ? snapshot.commonKeyPath : connectionKey(host);
    if (key === undefined) return;
    const id = openSession(host, key, undefined, snapshot.source, undefined, shell);
    if (id) focusSession(id);
  }

  function nextSessionNumber(hostId: string): number {
    const used = new Set(sessions.filter(session => session.host.id === hostId).map(session => session.number));
    const maximum = Math.max(0, ...used);
    if (maximum < MAX_WORKSPACE_PANE_NUMBER) return maximum + 1;
    let number = 1;
    while (used.has(number)) number++;
    return number;
  }

  function openSession(host: Host, key: string | null,
    recovery?: { managedSession: ManagedSession; recordId: string; expectedConfigRevision?: string },
    source: SessionSource = "saved-ssh", split?: { sourceId: string; direction: SplitDirection }, localShell?: LocalSshShell): string | null {
    if (split && !canSplit(split.direction, split.sourceId)) {
      setConnectionError("目标面板已关闭或空间不足，请重新选择分屏。");
      setSplitHostSource(null);
      return null;
    }
    const sessionId = crypto.randomUUID();
    const pane = {
      id: crypto.randomUUID(),
      sessionId,
      number: nextSessionNumber(host.id),
    };
    const next = split ? splitWorkspacePane(workspace, split.sourceId, pane, crypto.randomUUID(), split.direction)
      : openWorkspaceTab(workspace, crypto.randomUUID(), pane);
    if (next === workspace) {
      setConnectionError(workspaceCapacityMessage);
      return null;
    }
    sessionManager.open(sessionId, host, key, terminalSettings, terminalSettings.fontSize, recovery, source, localShell);
    if (source === "saved-ssh") recordRecent(host.id);
    setSplitHostSource(null);
    setConnectionError("");
    setFilesWide(false);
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
        if (saved.kind === "local-powershell") {
          sessionManager.restore(sessionId, localShellDisplay(saved.localShell), { ...terminalSettings, fontSize: saved.fontSize },
            terminalSettings.fontSize, undefined, "local-powershell", saved.localShell);
          continue;
        }
        const mapping = layout.managed?.find(item => item.sessionId === saved.sessionId);
        const savedRecord = mapping && stored.records.find(item => item.id === mapping.recordId);
        const savedRecovery = mapping ? { managedSession: {
          action: "attach" as const, sessionId: savedRecord?.sessionId ?? "missing-record",
          ...(savedRecord?.tmuxIdentity ? { identity: savedRecord.tmuxIdentity } : {}),
        }, recordId: mapping.recordId, expectedConfigRevision: savedRecord?.target.configRevision } : undefined;
        const savedHost = hosts.find(item => item.id === saved.hostId);
        if (!savedHost) {
          const fallback = { ...host, id: saved.hostId, name: saved.hostName };
          sessionManager.restore(sessionId, fallback, { ...terminalSettings, fontSize: saved.fontSize },
            terminalSettings.fontSize, savedRecovery, "saved-ssh", saved.localShell);
          continue;
        }
        if (savedRecord?.id === record.id && savedRecovery && !selectedId) {
          sessionManager.open(sessionId, host, key, { ...terminalSettings, fontSize: saved.fontSize }, terminalSettings.fontSize, recovery);
          selectedId = sessionId;
        } else sessionManager.restore(sessionId, savedHost, { ...terminalSettings, fontSize: saved.fontSize },
          terminalSettings.fontSize, savedRecovery, "saved-ssh", saved.localShell);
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
      if (isSplit) {
        stageViewport.current?.querySelector<HTMLElement>(`[data-pane-session-id="${id}"]`)
          ?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
      sessionManager.focus(id);
    });
  }

  function scheduleFocus(action: () => void) {
    cancelAnimationFrame(pendingFocus.current);
    pendingFocus.current = requestAnimationFrame(action);
  }

  function selectSession(id: string) {
    sessionManager.get(id)?.clearUnread();
    setFilesWide(false);
    setWorkspace(current => selectWorkspaceSession(current, id));
    focusSession(id);
  }

  function focusTabControl(id: string, pointerOrigin = false) {
    scheduleFocus(() => {
      const button = tabButtons.current.get(id);
      if (!button) return;
      if (pointerOrigin) button.setAttribute("data-pointer-focus", "");
      button.focus();
    });
  }

  function focusCurrentPane() {
    const pane = stageViewport.current?.querySelector<HTMLElement>('.session-pane[data-primary="true"]');
    if (pane?.dataset.paneSessionId) focusSession(pane.dataset.paneSessionId);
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
      else (browseHostsButton.current ?? connectionsTrigger.current)?.focus();
    });
  }

  function chooseHost(sourceId?: string) {
    if (!chooseSidebar("hosts")) return;
    setSplitHostSource(sourceId ?? null);
    if (sourceId) setWorkspace(current => selectWorkspaceSession(current, sourceId));
    setGroupFilter(null);
    setSearch("");
    setRecentOnly(false);
    setOpenedOnly(false);
    scheduleFocus(() => {
      const input = hostSearch.current?.querySelector<HTMLInputElement>("input");
      input?.focus();
      input?.select();
    });
  }

  function chooseSidebar(view: SidebarView): boolean {
    if (modalToolBlocked) return false;
    setSidebar(view);
    if (view !== "sftp") setFilesWide(false);
    // Tool views belong to the current run. Keep the existing startup preference.
    if (view === "sftp" || view === "monitor" || view === "forward") return true;
    try { localStorage.setItem(sidebarPreferenceKey, view ?? "closed"); }
    catch { toast("侧栏已切换，无法保存下次启动时的侧栏偏好。"); }
    return true;
  }

  function canSplit(direction: SplitDirection, id = activeId): boolean {
    let paneLayout = id === activeId ? activePaneLayout : layout?.panes.find(item => item.pane.sessionId === id);
    if (!paneLayout && id && stageSize.width > 0 && stageSize.height > 0) {
      const ownerTab = workspace.tabs.find(tab => panesInNode(tab.root).some(pane => pane.sessionId === id));
      if (ownerTab) paneLayout = layoutWorkspaceNode(ownerTab.root, stageSize.width, stageSize.height).panes.find(item => item.pane.sessionId === id);
    }
    if (!paneLayout) return false;
    return direction === "horizontal"
      ? paneLayout.width >= MIN_PANE_WIDTH * 2 + SPLIT_GAP
      : paneLayout.height >= MIN_PANE_HEIGHT * 2 + SPLIT_GAP;
  }

  function splitSession(direction: SplitDirection, id = activeId) {
    const source = sessions.find(session => session.id === id);
    if (!source || !canSplit(direction, id)) return;
    duplicateSession(source, direction);
  }

  function duplicateSession(source: Session, direction?: SplitDirection) {
    const latest = source.source === "saved-ssh" ? latestHost(source.host.id) : source.host;
    if (!latest) return;
    const key = source.source === "local-powershell" ? null : connectionKey(latest);
    if (key === undefined) return;
    const sessionId = openSession(latest, key, undefined, source.source,
      direction ? { sourceId: source.id, direction } : undefined, source.localShell);
    if (!sessionId) return;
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
      scheduleFocus(() => (browseHostsButton.current ?? connectionsTrigger.current)?.focus());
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

  const sourceHost = configBase.host;
  const egressDirty = !sourceHost || creatingOverride || (draft.sshAlias || draft.name).trim() !== sourceHost.alias
    || JSON.stringify(draft.configRoute) !== JSON.stringify(sourceHost.route ?? {mode:"direct"})
    || draft.address.trim() !== sourceHost.address || Number(draft.port) !== sourceHost.port || draft.user.trim() !== sourceHost.user
    || draft.keyPath.trim() !== (identityIndex === null ? "" : sourceHost.localIdentities?.[identityIndex]?.trim() ?? "");
  const sourcePaths = sourceHost?.sourcePaths?.length ? [...new Set(sourceHost.sourcePaths)] : sshEnvironment?.configPath ? [sshEnvironment.configPath] : [];
  const configLocked = writeConfig && !!sourceHost && !sourceHost.editable && !creatingOverride;
  const externalChange = writeConfig && !writtenHost && !fileRemoved && configBase.revision !== sshEnvironment?.configRevision;
  const latestSource = configHosts.find(item => item.alias === sourceHost?.alias);
  const hostFieldsDisabled = saving || !!writtenHost || !!overrideDiff;
  const localAuthentication = !originalConfigTarget && !savingTemporary && !writeConfig;
  const newConfigHost = writeConfig && !draft.id && !savingTemporary;
  const inheritUser = newConfigHost && !draft.user.trim();
  const inheritPort = newConfigHost && !draft.port.trim();
  const configInfoAvailable = writeConfig && (sourcePaths.length > 0 || !!sourceHost?.identityFiles?.length
    || (configLocked && sourceHost?.canOverride === true && !removingHost));
  const hostDetailsOpen = hostDialog && (hostDetails === "sources" ? configInfoAvailable
    : hostDetails === "preferences" && !!editingHost && !removingHost && !hostFieldsDisabled);
  const hostEditorBlocked = hostFieldsDisabled || hostDetailsOpen;

  function openHost(host?: Host, entry: HTMLElement | null = null, action?: "remove" | "preferences") {
    if (savingRef.current) {
      setHostDialogIntent(n => n + 1);
      return;
    }
    saveTargetGeneration.current++;
    setSavingTemporary(null);
    pendingHostPreferences.current = action === "preferences" && !nativeWindows.desktop;
    setHostDetails(action === "preferences" && nativeWindows.desktop ? "preferences" : null);
    if (action === "preferences" && nativeWindows.desktop) setHostDetailsIntent(n => n + 1);
    setHostSourceError("");
    hostDialogEntry.current = entry;
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const local = host ? snapshot.hosts.find(item => item.id === host.id) : null;
    const latest = host ? mergeConfigHosts(snapshot.hosts, configHosts, sshEnvironment?.configTargetRevisions).find(item => item.id === host.id) : null;
    if (host && !latest) {
      setConnectionError(snapshot.message || "此主机配置已被删除，请从主机页选择其他连接。");
      return;
    }
    const source = latest?.sshAlias ? configHosts.find(item => item.alias === latest.sshAlias) : undefined;
    setKeepOriginalConfig(!!latest?.configTarget);
    const config = isDesktop() && (!host || !!source);
    const keys = source?.localIdentities ?? [];
    draftSource.current = { base: local ? {...local} : null, sourceRaw: snapshot.raw };
    setConfigBase({revision: sshEnvironment?.configRevision, host: source});
    setWriteConfig(config);
    setIdentityIndex(keys.length ? 0 : null);
    const fallbackKey=latest?.auth==="common" ? localStorage.getItem(commonKeyStorageKey) ?? "" : latest?.keyPath ?? "";
    const initial=latest ? draftForHost(latest,config ? keys[0] ?? "" : fallbackKey)
      : config ? {...blankHost,user:"",port:""} : {...blankHost};
    setDraft(initial);openingDraft.current=initial;
    setCreatingOverride(false); setOverrideDiff(null);
    pendingOwner.current="";
    setRemovingHost(action === "remove");
    setWrittenHost(null); setFileRemoved(false); setFormError(""); setSaveConflict(false); setConnectionError("");
    setHostDialog(true);
    setHostDialogIntent(n => n + 1);
  }

  async function saveTemporaryAsHost(session: Session) {
    if (session.source !== "temporary-ssh") return;
    const generation = ++saveTargetGeneration.current;
    const original = session.host;
    const entry = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let target = temporarySaveTarget(original, session.effectiveConfig);
    if (!target) {
      try {
        const config = await resolveSshConfig(crypto.randomUUID(), original, null);
        target = temporarySaveTarget(original, config?.values);
      } catch (error) {
        if (generation === saveTargetGeneration.current) setConnectionError(`无法核实 OpenSSH 的实际账户或端口：${error}`);
        return;
      }
      const current = sessionManager.get(session.id)?.getSnapshot();
      if (generation !== saveTargetGeneration.current || current?.source !== "temporary-ssh" || current.attempt !== session.attempt) return;
      if (!target) { setConnectionError("未取得 OpenSSH 的实际账户或端口，请在会话就绪后重试。"); return; }
    }
    openHost(undefined, entry);
    setSavingTemporary(original);
    const alias = availableSshAlias(original.address, [...configHosts.map(host => host.alias), ...hosts.map(host => host.sshAlias ?? host.name)]);
    const preserve = configHosts.some(host => host.alias.toLowerCase() === original.address.toLowerCase())
      || (alias !== original.address && sshEnvironment?.configComplete !== true);
    setKeepOriginalConfig(preserve);
    setWriteConfig(!preserve);
    setDraft({ ...blankHost, ...target, id: original.id, name: original.name, sshAlias: preserve ? undefined : alias,
      port: String(target.port), route: sshRoute(original) });
  }

  async function restorePendingHost(pending:PendingConfigHost) {
    setSavingTemporary(null);
    setKeepOriginalConfig(false);
    pendingHostPreferences.current = false;
    setHostDetails(null);
    setHostSourceError("");
    try {
      const config=await invoke<ConfigSnapshot>("ssh_config_snapshot",{targets:configTargets()});
      if (config.sourceDigests?.[pending.file] !== pending.digest) {
        setConnectionError("磁盘文件与已保存的候选不同。请核对来源文件和别名后处理待办。");return;
      }
      const host=pending.host;
      setSshEnvironment(current => current && configEnvironment(current,config));
      draftSource.current={base:pending.base,sourceRaw:pending.hadStorage ? "present" : null};
      pendingOwner.current=pending.id;
      setDraft(draftForHost({...host,configRoute:config.hosts.find(h=>h.alias===host.sshAlias)?.route}, host.keyPath ?? ""));
      setWriteConfig(true); setWrittenHost(host);setRemovingHost(pending.remove);setFileRemoved(pending.remove);
      setCreatingOverride(false);setOverrideDiff(null);setConfigBase({revision:config.revision,host:config.hosts.find(h=>h.alias===host.sshAlias)});
      setFormError("已核对磁盘候选。本次重试仅补全本机备注和关联。");setSaveConflict(false);setHostDialog(true);setHostDialogIntent(n => n + 1);
    } catch(error) {setConnectionError(String(error));}
  }

  function configEdit(remove: boolean) {
    const alias = (draft.sshAlias || draft.name).trim();
    const originalKey = identityIndex === null ? "" : sourceHost?.localIdentities?.[identityIndex]?.trim() ?? "";
    return {
      targets:configTargets(),createOverride:creatingOverride,approvedDiff:overrideDiff?.digest ?? null,
      expectedRevision: configBase.revision, originalAlias: sourceHost?.alias ?? null, remove, alias,
      address: draft.address.trim() || alias, port: inheritPort ? 22 : Number(draft.port), user: draft.user.trim(),
      inheritUser, inheritPort,
      identityIndex, identity: draft.keyPath.trim() === originalKey ? null : draft.keyPath.trim(),
      route: draft.configRoute,
    };
  }

  async function writeSshConfig(remove: boolean, host:Host) {
    const edit=configEdit(remove);
    const plan = overrideDiff ?? await invoke<SshConfigWritePreview>("ssh_config_prepare",{edit});
    if (creatingOverride && !overrideDiff) {setOverrideDiff(plan);return false;}
    const savedHost = plan.target ? { ...host, ...plan.target } : host;
    if ((inheritUser || inheritPort) && !plan.target) throw new Error("无法读取新主机继承的 SSH 用户名或端口。");
    const pending:PendingConfigHost = {id:crypto.randomUUID(),host:savedHost,base:draftSource.current.base,
      hadStorage:draftSource.current.sourceRaw !== null,remove,file:plan.path,digest:plan.digest,revision:configBase.revision};
    await stagePendingHost(pending);
    pendingOwner.current=pending.id;setPendingHost(pending);
    let config:ConfigSnapshot;
    try {config=await invoke<ConfigSnapshot>("ssh_config_write",{edit});}
    catch(error) {await finishPendingHost(pending.id);pendingOwner.current="";setPendingHost(null);throw error;}
    scanGeneration.current++;
    setSshScanning(false);
    setSshEnvironment(current => current && configEnvironment(current,config));
    return savedHost;
  }

  async function checkSshEgress() {
    if (!hostDialog || !sourceHost || !configBase.revision || egressDirty || egress.busy || saving || writtenHost || externalChange || !isDesktop()) return;
    const generation = ++egressGeneration.current;
    setEgress({busy:true,error:"",report:null});
    try {
      const report = await invoke<SshEgressReport>("ssh_egress_check", {alias:sourceHost.alias,expectedRevision:configBase.revision});
      if (generation === egressGeneration.current) setEgress({busy:false,error:"",report});
    } catch(error) {
      if (generation === egressGeneration.current) setEgress({busy:false,error:String(error),report:null});
    }
  }

  async function previewConfigEdit() {
    const generation = ++syncPreviewGeneration.current;
    setFormError(""); setSaveConflict(false); setSyncDiffPreview(null);
    try {
      const plan = await invoke<SshConfigWritePreview>("ssh_config_prepare", {edit:configEdit(removingHost)});
      if (generation === syncPreviewGeneration.current) setSyncDiffPreview(plan);
    } catch(error) {
      if (generation === syncPreviewGeneration.current) setFormError(String(error));
    }
  }

  async function saveHost(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const port = inheritPort ? 22 : Number(draft.port);
    const alias = (draft.sshAlias || draft.name).trim();
    const address = draft.address.trim() || (writeConfig || draft.sshAlias ? alias : "");
    const group = draft.group.trim() || ungroupedHostGroup;
    const tags = [...new Set(draft.tagsInput.split(/[,，]/u).map(tag => tag.trim()).filter(Boolean))];
    if (!removingHost && /[\u0000-\u001f\u007f]/u.test(group)) {
      setFormError("请输入有效的主机分组名称。"); return;
    }
    if (!removingHost && (tags.length > 12 || tags.some(tag => tag.length > 32 || /[\u0000-\u001f\u007f]/u.test(tag)))) {
      setFormError("最多可添加 12 个标签，每个标签最多 32 个字符。"); return;
    }
    if (!removingHost && (!address || (!inheritUser && !draft.user.trim()) || !(draft.name.trim() || alias))) {
      setFormError(newConfigHost ? "请填写连接名称或 SSH 别名。" : "请填写名称、主机地址和用户名。"); return;
    }
    if (!removingHost && !inheritPort && (!/^\d+$/.test(draft.port) || !Number.isInteger(port) || port < 1 || port > 65535)) {
      setFormError("端口请输入 1 到 65535 之间的整数。"); return;
    }
    if (!removingHost && !writeConfig && !draft.sshAlias && (/\s|[\u0000-\u001f\u007f]/u.test(address + draft.user) || address.startsWith("-") || draft.user.startsWith("-"))) {
      setFormError("主机地址和用户名不能包含空白、控制字符或以短横线开头。"); return;
    }
    if (!removingHost && draft.auth === "dedicated" && !draft.keyPath.trim() && !writeConfig) { setFormError("请选择或填写此主机的专用私钥路径。"); return; }
    let host: Host = writtenHost ?? {
      id: draft.id || crypto.randomUUID(), name: draft.name.trim() || alias, address: originalConfigTarget ?? address, port, user: draft.user.trim(),
      group, ...(tags.length ? { tags } : {}), note:draft.note.trim(), auth:writeConfig ? "default" : draft.auth,
      ...(writeConfig ? {routeManaged:true as const,useLocalProxy:false} : draft.route === "config" ? {useLocalProxy:false} : sshRoutePreference(draft.route)),
      ...(draft.isJumpHost ? {isJumpHost:true,jumpDisabled:!!draft.jumpDisabled} : {}),
      keyPath:!writeConfig && draft.auth === "dedicated" ? draft.keyPath.trim() : undefined,
      sshAlias:writeConfig ? alias : draft.auth === "default" ? draft.sshAlias : undefined,
      ...(writeConfig ? {configLinked:true} : {}),
      ...(originalConfigTarget ? {
        configTarget: originalConfigTarget,
        ...((savingTemporary ? !savingTemporary.user : editingHost?.useConfigUser && draft.user.trim() === editingHost.user) && { useConfigUser: true as const }),
        ...((savingTemporary ? savingTemporary.useConfigPort : editingHost?.useConfigPort && port === editingHost.port) && { useConfigPort: true as const }),
      } : {}),
    };
    savingRef.current = true;
    setSaving(true);
    let fileDone = !!writtenHost || fileRemoved;
    let affectedSession = false;
    try {
      if (savingTemporary && writeConfig && !fileDone && alias !== savingTemporary.address) {
        // The existing static reader fingerprints every matching directive and jump.
        // A full-chain/dynamic token cannot establish equivalence for a new Host name.
        const targets = [...new Set([...configTargets(), savingTemporary.address, alias])];
        const config = await invoke<ConfigSnapshot>("ssh_config_snapshot", { targets });
        if (config.revision !== configBase.revision) throw new Error("SSH 配置已在外部更改，请重新打开保存窗口。");
        const original = config.targetRevisions?.[savingTemporary.address];
        if (!original?.startsWith("host-") || original !== config.targetRevisions?.[alias] || !config.complete
          || config.originalNameTargets?.includes(savingTemporary.address)) {
          setKeepOriginalConfig(true);
          setWriteConfig(false);
          setDraft(current => ({ ...current, sshAlias: undefined, keyPath: "" }));
          setFormError("新别名可能使用不同的 SSH 配置。已保留原目标和连接参数，请确认保存本机收藏。");
          return;
        }
      }
      const referenced = sourceHost?.referencedBy ?? [];
      const leavingPool = !!draftSource.current.base?.isJumpHost && !draft.isJumpHost;
      if (referenced.length && (removingHost || draft.jumpDisabled || leavingPool || sourceHost?.alias !== alias)) throw new Error(`此跳板仍被 ${referenced.join("、")} 引用，请先调整绑定。`);
      const initialIdentity = identityIndex === null ? "" : sourceHost?.localIdentities?.[identityIndex]?.trim() ?? "";
      const configFieldsChanged = removingHost || creatingOverride || !sourceHost || alias !== sourceHost.alias
        || address !== sourceHost.address.trim() || port !== sourceHost.port || host.user !== sourceHost.user.trim()
        || draft.keyPath.trim() !== initialIdentity
        || JSON.stringify(draft.configRoute)!==JSON.stringify(sourceHost?.route ?? {mode:"direct"});
      if(writeConfig && !fileDone && configFieldsChanged && configLocked && !removingHost)throw new Error("此 Host 来源不可直接修改，请先创建单主机覆盖并预览差异。");
      if (writeConfig && !fileDone && configFieldsChanged && (!configLocked || removingHost)) {
        const routes=new Map(configHosts.map(h=>[h.alias,h.route ?? {mode:"direct"} as ConnectionRoute]));
        if (!removingHost) {
          const error=routeError(draft.configRoute,alias,routes);if(error)throw new Error(error);
          if (draft.configRoute.mode==="jump" && draft.configRoute.chain.some(hop=>hosts.some(h=>h.sshAlias?.toLowerCase()===jumpAlias(hop)&&h.jumpDisabled))) throw new Error("跳板链包含已停用主机。");
        }
        const affected=affectedAliases(sourceHost?.alias ?? alias,routes);
        const hostBusy=(h:Host)=>h.id===draft.id || affected.has((h.sshAlias ?? h.configTarget ?? h.address).toLowerCase());
        affectedSession=sessionManager.getSnapshot().some(v=>v.source!=="local-powershell"&&(v.status==="connecting"||isSessionActive(v.status))&&hostBusy(v.host))
          || toolManager.getSnapshot().some(v=>v.status!=="finished"&&hostBusy(v.host));
        if (externalChange) throw new Error("SSH 配置已在外部更改，当前草稿已保留。");
        const savedHost = await writeSshConfig(removingHost, host);
        if (!savedHost) return;
        host = savedHost;
        fileDone = true;
        if (removingHost) setFileRemoved(true); else setWrittenHost(host);
      }
      if (fileDone && (writtenHost || fileRemoved)) {
        const pending = readPendingHost();
        const config = await invoke<ConfigSnapshot>("ssh_config_snapshot",{targets:configTargets()});
        if (!pending || pending.id !== pendingOwner.current || config.sourceDigests?.[pending.file] !== pending.digest) {
          throw new Error("磁盘文件或待补记录已变化，请核对来源文件。");
        }
      }
      const base = draftSource.current.base;
      // Reserve the old identity when deleting a config block. A later Host of the same name
      // must never inherit its auto-start forwarding rules or orphaned recovery jobs.
      const reservation: Host = {id:host.id,name:host.name,address:host.address,user:host.user,port:host.port,
        group:host.group,note:"",removed:true,configLinked:true};
      const result = removingHost && !writeConfig ? (base && await removeHost(base))
        : await commitHost({host:removingHost ? reservation : host, ...draftSource.current});
      setHostStorage(readHostStorage());
      if (result && !result.ok) {
        setFormError((fileDone ? "SSH 配置已写入，本机备注或关联尚未保存。" : "") + result.message);
        setSaveConflict(result.reason === "conflict");
        return;
      }
      if (pendingOwner.current) {
        await finishPendingHost(pendingOwner.current);pendingOwner.current="";setPendingHost(null);
      }
      if (!removingHost) {
        let promoted = false;
        for (const snapshot of sessionManager.getSnapshot()) {
          if (snapshot.source === "temporary-ssh" && snapshot.host.id === host.id) {
            sessionManager.get(snapshot.sessionId)?.adoptSavedHost(host);
            promoted = true;
          }
        }
        if (promoted) recordRecent(host.id);
      }
      setHostDialog(false);
      toast(fileDone && affectedSession ? "配置已同步，对新建立的连接生效" : removingHost ? "主机已移除" : "连接配置已保存", {tone:"positive"});
    } catch (error) {
      setFormError(String(error)); setSaveConflict(String(error).includes("外部"));
    } finally { savingRef.current = false; setSaving(false); }
  }

  async function reloadDraft(mode: "reload" | "merge" | "overwrite" = "reload") {
    if (savingRef.current) return;
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    if (writtenHost || fileRemoved) {
      draftSource.current = {base:snapshot.hosts.find(host => host.id === draft.id) ?? null,sourceRaw:snapshot.raw};
      setFormError("已载入本机记录。重试将仅补全本机备注或关联。"); setSaveConflict(false); return;
    }
    let environment = sshEnvironment;
    try {
      if (isDesktop()) { environment = await getSshEnvironment(); setSshEnvironment(environment); }
      const current = mergeConfigHosts(snapshot.hosts, environment?.hosts ?? [],environment?.configTargetRevisions).find(host => host.id === draft.id);
      if (draft.id && !current) { setFormError("原记录已被移除。草稿已保留。"); return; }
      const source = environment?.hosts.find(item => item.alias === (current?.sshAlias ?? sourceHost?.alias));
      const latestDraft=current ? draftForHost(current,source?.localIdentities?.[0] ?? current.keyPath ?? "") : {...openingDraft.current};
      const merged=mergeConfigFields(openingDraft.current,draft,latestDraft,["address","port","user","sshAlias","keyPath","configRoute"],mode==="overwrite");
      if(mode!=="reload" && merged.conflicts.length) {setFormError(`相同字段已被双方修改：${merged.conflicts.join("、")}。请核对后选择覆盖本次字段或重新载入。`);setSaveConflict(true);return;}
      if(mode!=="reload" && draft.keyPath!==openingDraft.current.keyPath && JSON.stringify(source?.localIdentities)!==JSON.stringify(sourceHost?.localIdentities)) throw new Error("密钥列表已在外部变化，请重新载入并选择要编辑的密钥。");
      draftSource.current = {base:snapshot.hosts.find(item => item.id === draft.id) ?? null, sourceRaw:snapshot.raw};
      setCreatingOverride(false); setOverrideDiff(null);
      setConfigBase({revision:environment?.configRevision,host:source});
      setIdentityIndex(source?.localIdentities?.length ? 0 : null);
      setDraft(mode==="reload" ? latestDraft : merged.value);openingDraft.current=latestDraft;
      setFormError(""); setSaveConflict(false);
    } catch(error) { setFormError(String(error)); }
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
  const detailsTarget = detailsSession && terminalEndpoint(detailsSession.host, detailsSession.effectiveConfig);
  function detailsConnect() {
    const source = detailsSession;
    if (!source || sessionManager.get(source.id)?.getSnapshot().attempt !== source.attempt) return;
    if (isSessionActive(source.status)) sessionManager.disconnect(source.id);
    else reconnect(source, false);
  }

  async function copyConnection() {
    if (!active) return;
    try {
      await writeTerminalClipboard(sshCommand(active.host, active.commonKeyPath,sshEnvironment?.explicitConfigPath));
      toast(sshRoute(active.host) === "local" ? "OpenSSH 命令已复制。本地代理设置仅在 SuTerm 生效。" : "SSH 命令已复制", { tone: "positive" });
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
    const host = session.source === "saved-ssh" ? latestHost(session.host.id) : session.host;
    if (!host) return;
    const key = session.source === "local-powershell" ? null : connectionKey(host);
    if (key === undefined) return;
    if (session.recoveryRecordId) {
      const stored = readRecoveryStorage();
      const record = stored.records.find(item => item.id === session.recoveryRecordId);
      if (!record || !targetMatchesRecord(record, host, sshEnvironment?.configRevision)) { setConnectionError("此恢复记录的原目标已变化，请从终端恢复入口核实后重新附着。"); return; }
      try { sessionManager.get(session.id)?.configureRecovery(managedSessionFor(record), record.id, record.target.configRevision); }
      catch (error) { setConnectionError(String(error)); return; }
    }
    sessionManager.reconnect(session.id, host, key);
    if (session.source === "saved-ssh") recordRecent(host.id);
    if (focusTerminal) selectSession(session.id);
  }

  function closeTerminalSearch() {
    const id = terminalSearchId;
    setTerminalSearchId(null);
    if (id && sessionManager.get(id)) selectSession(id);
  }

  function closeCommandWindow() {
    setCommandsOpen(false);
    if (activeId && !commandWindowSidebarSource.current) focusSession(activeId);
  }

  function cancelPaste() {
    pasteGeneration.current++;
    const id = pasteDraft?.sessionId;
    setPasteDraft(null);
    if (id && sessionManager.get(id)) selectSession(id);
  }

  async function requestPaste(sessionId: string, suppliedText?: string, sourcePaneId?: string) {
    if (pasteDraft) { toast("请先处理原粘贴确认。"); void nativeWindows.show("paste"); return; }
    const runtime = sessionManager.get(sessionId);
    const snapshot = runtime?.getSnapshot();
    if (!runtime || !snapshot?.enabled || snapshot.status === "error" || snapshot.status === "disconnected") return;
    const generation = ++pasteGeneration.current;
    const attempt = snapshot.attempt;
    const paneId = sourcePaneId ?? runtime.tmux?.getSnapshot().activePaneId ?? null;
    let text: string;
    try {
      text = suppliedText ?? await readTerminalClipboard();
    } catch (error) {
      toast(typeof error === "string" ? error : "读取系统剪贴板失败，请检查剪贴板权限后重试。");
      return;
    }
    const current = runtime.getSnapshot();
    if (pasteGeneration.current !== generation || sessionManager.get(sessionId) !== runtime
      || current.attempt !== attempt || current.status === "disconnected" || current.status === "error") return;
    if (!text) return;
    if (nativeWindows.isBlocked("paste")) { toast("当前有认证或确认，本次粘贴已取消，请处理后重新粘贴。"); return; }
    if (readMultilinePasteConfirmationPreference() && pasteNeedsConfirmation(text)) {
      setPasteDraft({ sessionId, paneId, attempt, text, intent: crypto.randomUUID(), editable: text.length <= editablePasteLimit });
    } else if (runtime.pasteText(text, attempt, paneId)) {
      selectSession(sessionId);
    }
  }

  function confirmPaste() {
    if (!pasteDraft?.text || !pasteAvailable) return;
    const { sessionId, paneId, text, attempt } = pasteDraft;
    pasteGeneration.current++;
    setPasteDraft(null);
    if (!sessionManager.get(sessionId)?.pasteText(text, attempt, paneId)) {
      toast("连接已变化，粘贴已取消。请核对当前终端后重试。");
    }
    if (sessionManager.get(sessionId)) selectSession(sessionId);
  }

  function openCommandInput(id: string, docked = false) {
    const runtime = sessionManager.get(id);
    const snapshot = runtime?.getSnapshot();
    if (snapshot?.status !== "connected" || nativeWindows.mainBlocked) return;
    if (docked) setFilesWide(false);
    setCommandInput({ sessionId: id, attempt: snapshot.attempt, paneId: runtime?.getActivePaneId(), docked });
  }

  function closeCommandInput() {
    setCommandInput(null);
    if (commandInput && activeId === commandInput.sessionId) focusSession(commandInput.sessionId);
  }

  function runTerminalAction(action: TerminalAction, sessionId: string | null) {
    if (nativeWindows.mainBlocked) return;
    if (action === "new-session") { chooseHost(); return; }
    if (action === "focus-actions") { openTerminalCommands(); return; }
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
      case "search":
        setTerminalSearchId(sessionId);
        setTerminalSearchFocus(value => value + 1);
        break;
      case "copy":
      case "copy-and-clear":
        void runtime.copySelected(action === "copy-and-clear").then(copied => {
          if (!copied) toast("请先选择要复制的终端输出。");
        }).catch(() => toast("写入系统剪贴板失败，请重试。"));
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

  function additionalSessionActions(id: string) {
    const session = sessions.find(item => item.id === id);
    if (!session) return [];
    const local = session.source === "local-powershell";
    return [
      { id: "split-other", label: local ? "在右侧打开 SSH 会话…" : "在右侧打开本地 PowerShell",
        disabled: !canSplit("horizontal", id) || modalToolBlocked, onSelect: () => local ? chooseHost(id) : openLocalShell(undefined, id) },
      ...(session.source === "temporary-ssh" ? [{ id: "save-host", label: "保存为主机", onSelect: () => saveTemporaryAsHost(session) }] : []),
    ];
  }

  const latestCallbacksRef = useRef({
    scheduleFocus,
    selectSession,
    scanSshEnvironment,
    connect,
    openTemporary,
    openHost,
    closeTab,
    focusTabControl,
    chooseHost,
    openLocalShell,
    duplicateSession,
    splitSession,
    focusCurrentPane,
    canSplit,
    saveTemporaryAsHost,
    runTerminalAction,
    openTerminalCommands,
    closeToolSidebar,
    missingHostMessage,
    toolPresented,
    hosts,
    configReady,
    sshScanning,
    sshError,
    sshEnvironment,
    configPreviewFromDraft,
    sessions,
    modalToolBlocked,
    sidebar,
    activeId,
    sessionManager,
    attachRecovery,
    recoveryLayout,
    toast,
  });
  latestCallbacksRef.current = {
    scheduleFocus,
    selectSession,
    scanSshEnvironment,
    connect,
    openTemporary,
    openHost,
    closeTab,
    focusTabControl,
    chooseHost,
    openLocalShell,
    duplicateSession,
    splitSession,
    focusCurrentPane,
    canSplit,
    saveTemporaryAsHost,
    runTerminalAction,
    openTerminalCommands,
    closeToolSidebar,
    missingHostMessage,
    toolPresented,
    hosts,
    configReady,
    sshScanning,
    sshError,
    sshEnvironment,
    configPreviewFromDraft,
    sessions,
    modalToolBlocked,
    sidebar,
    activeId,
    sessionManager,
    attachRecovery,
    recoveryLayout,
    toast,
  };

  const handleCheckPreview = useCallback((host: Host) => {
    setConfigPreviewOrigin("check");
    setConfigPreviewHost(host);
    setConfigPreviewOpen(true);
    setConfigPreviewIntent(n => n + 1);
  }, []);
  const handleAttachRecovery = useCallback(
    (record: RecoveryRecord, action: ManagedSession["action"]) => latestCallbacksRef.current.attachRecovery(record, action),
    [],
  );
  const handleDetachRecovery = useCallback((record: RecoveryRecord) => {
    const mgr = latestCallbacksRef.current.sessionManager;
    for (const session of mgr.getSnapshot()) {
      if (session.recoveryRecordId === record.id) mgr.disconnect(session.sessionId);
    }
  }, []);
  const handleCaptureRecoveryLayout = useCallback(() => latestCallbacksRef.current.recoveryLayout, []);
  const activeManagedSessionIdsKey = useMemo(
    () => sessionSnapshots
      .filter(session => (isSessionActive(session.status) || session.status === "connecting") && session.managedSession)
      .map(session => session.managedSession!.sessionId)
      .join("\0"),
    [sessionSnapshots],
  );
  const activeManagedSessionIds = useMemo(
    () => activeManagedSessionIdsKey ? activeManagedSessionIdsKey.split("\0") : [],
    [activeManagedSessionIdsKey],
  );
  const activeRecoveryRecordIdsKey = useMemo(
    () => sessionSnapshots
      .filter(session => (isSessionActive(session.status) || session.status === "connecting") && session.recoveryRecordId)
      .map(session => session.recoveryRecordId!)
      .join("\0"),
    [sessionSnapshots],
  );
  const activeRecoveryRecordIds = useMemo(
    () => activeRecoveryRecordIdsKey ? activeRecoveryRecordIdsKey.split("\0") : [],
    [activeRecoveryRecordIdsKey],
  );

  const handleCloseMonitorSidebar = useCallback(() => latestCallbacksRef.current.closeToolSidebar("monitor"), []);
  const handleCloseSftpSidebar = useCallback(() => latestCallbacksRef.current.closeToolSidebar("sftp"), []);
  const handleSftpExpandChange = useCallback((expanded: boolean) => {
    const cur = latestCallbacksRef.current;
    if (cur.modalToolBlocked || cur.sidebar !== "sftp") return;
    setFilesWide(expanded);
    const targetId = cur.activeId;
    if (!expanded && targetId) cur.scheduleFocus(() => cur.sessionManager.focus(targetId));
  }, []);
  const sftpTerminalDirectory = useMemo(() => (
    active?.status === "connected" && active.shellIntegration?.ready && active.channelId && active.transportId && active.epoch ? {
      sessionId: active.sessionId,
      hostId: active.host.id,
      attempt: active.attempt,
      channelId: active.shellIntegration.binding.channelId,
      generation: active.shellIntegration.binding.generation,
      transportId: active.transportId,
      epoch: active.epoch,
      cwd: active.shellIntegration.cwd,
    } : undefined
  ), [
    active?.status,
    active?.shellIntegration?.ready,
    active?.shellIntegration?.binding.channelId,
    active?.shellIntegration?.binding.generation,
    active?.shellIntegration?.cwd,
    active?.channelId,
    active?.transportId,
    active?.epoch,
    active?.sessionId,
    active?.host.id,
    active?.attempt,
  ]);
  const handleCloseForwardSidebar = useCallback(() => latestCallbacksRef.current.closeToolSidebar("forward"), []);
  const handleMissingHostMessage = useCallback(
    (id: string) => missingHostMessage(id),
    [hosts, configReady, sshScanning, sshError],
  );
  const handleForwardHostMessage = useCallback((id: string) => {
    if (
      !hosts.some(host => host.id === id) &&
      id.startsWith("ssh-config:") &&
      (!configReady || sshScanning || sshError || sshEnvironment?.configComplete !== true)
    ) {
      return "SSH config 尚未完整核实，请重新检测或编辑规则选择主机。";
    }
    return handleMissingHostMessage(id);
  }, [handleMissingHostMessage, hosts, configReady, sshScanning, sshError, sshEnvironment?.configComplete]);
  const handleToolPresented = useCallback(
    (request: ToolRequest, error?: string) => latestCallbacksRef.current.toolPresented(request, error),
    [],
  );
  const handleConfigPreviewOpenChange = useCallback((open: boolean) => {
    setConfigPreviewOpen(open);
    if (!open && latestCallbacksRef.current.configPreviewFromDraft) {
      pendingConfigPreviewReturn.current = true;
      setHostDialog(true);
      setHostDialogIntent(n => n + 1);
    }
  }, []);
  const handleSelectPreviewHost = useCallback((id: string) => {
    setConfigPreviewHost(latestCallbacksRef.current.hosts.find(host => host.id === id) ?? null);
  }, []);

  const handleSelectSession = useCallback((id: string) => latestCallbacksRef.current.selectSession(id), []);
  const handleHostSearchFocus = useCallback(() => {
    latestCallbacksRef.current.scheduleFocus(() => {
      hostSearch.current?.querySelector<HTMLInputElement>("input")?.focus();
    });
  }, []);
  const handleScanSsh = useCallback(() => void latestCallbacksRef.current.scanSshEnvironment(), []);
  const handleConnectHost = useCallback((host: Host) => latestCallbacksRef.current.connect(host), []);
  const handleOpenTemporary = useCallback((target: QuickSshTarget) => latestCallbacksRef.current.openTemporary(target), []);
  const handleCancelSplitHost = useCallback(() => setSplitHostSource(null), []);
  const handleEditHost = useCallback(
    (host: Host, entry: HTMLElement | null, action?: "remove") => latestCallbacksRef.current.openHost(host, entry, action),
    [],
  );
  const handleForgetHost = useCallback((
    host: Host,
    entry: HTMLElement | null,
    options?: { initialAddress?: string; onReconnect?: () => void },
  ) => {
    const current = latestCallbacksRef.current;
    const conflictSession = current.sessions.find(session =>
      session.host.id === host.id &&
      (session.status === "error" || session.status === "disconnected") &&
      parseSshHostKeyConflict(session.message) !== null,
    );
    const conflict = conflictSession ? parseSshHostKeyConflict(conflictSession.message) : null;
    setForgetHostTarget({
      host,
      entry,
      initialAddress: options?.initialAddress ?? conflict?.target ?? undefined,
      onReconnect: options?.onReconnect ?? (conflictSession ? () => current.runTerminalAction("reconnect", conflictSession.id) : undefined),
      intent: ++forgetIntentRef.current,
    });
  }, []);
  const handleCloseForgetHost = useCallback(() => {
    setForgetHostTarget(null);
  }, []);
  const handleCreateHost = useCallback(() => latestCallbacksRef.current.openHost(), []);
  const handleCloseTab = useCallback((tabId: string) => latestCallbacksRef.current.closeTab(tabId), []);
  const handleTabMenuTarget = useCallback((id: string) => setWorkspace(current => selectWorkspaceSession(current, id)), []);
  const handleReorderTab = useCallback(
    (sourceId: string, targetId: string, placement: "before" | "after") =>
      setWorkspace(current => reorderWorkspaceTab(current, sourceId, targetId, placement)),
    [],
  );
  const handleFocusTabControl = useCallback(
    (id: string, pointerOrigin?: boolean) => latestCallbacksRef.current.focusTabControl(id, pointerOrigin),
    [],
  );
  const handleChooseHost = useCallback(() => latestCallbacksRef.current.chooseHost(), []);
  const handleOpenLocalShell = useCallback(
    (shell?: DetectedLocalSshShell) => latestCallbacksRef.current.openLocalShell(shell),
    [],
  );
  const handleTabMenuItems = useCallback((tab: { id: string; sessionId: string }) => {
    const current = latestCallbacksRef.current;
    const snapshot = sessionManager.get(tab.sessionId)?.getSnapshot();
    const local = snapshot?.source === "local-powershell";
    const horizontalDisabled = !current.canSplit("horizontal", tab.sessionId);
    const verticalDisabled = !current.canSplit("vertical", tab.sessionId);
    const resolvedHost = snapshot
      ? (snapshot.source === "saved-ssh"
        ? (current.hosts.find(item => item.id === snapshot.host.id) ?? snapshot.host)
        : snapshot.host)
      : null;
    const hostName = resolvedHost && !local ? resolvedHost.name.trim() : "";
    const hostAddress = snapshot && resolvedHost && !local
      ? terminalEndpoint(resolvedHost, snapshot.effectiveConfig).address.trim()
      : "";

    return joinWorkbenchMenuGroups([
      snapshot && !local ? [
        ...(snapshot.source === "saved-ssh" ? [{
          id: "edit-host",
          label: "编辑主机",
          disabled: modalToolBlocked || !current.hosts.some(item => item.id === snapshot.host.id),
          onSelect: () => {
            const host = latestCallbacksRef.current.hosts.find(item => item.id === snapshot.host.id) ?? snapshot.host;
            latestCallbacksRef.current.openHost(host, tabButtons.current.get(tab.id) ?? null);
          },
        }] : []),
        ...(snapshot.source === "temporary-ssh" ? [{
          id: "save-host",
          label: "保存为主机",
          onSelect: () => {
            const session = latestCallbacksRef.current.sessions.find(item => item.id === tab.sessionId);
            if (session) void latestCallbacksRef.current.saveTemporaryAsHost(session);
          },
        }] : []),
        {
          id: "copy-host-name",
          label: "复制主机名称",
          disabled: !hostName,
          onSelect: () => {
            const latest = latestCallbacksRef.current;
            const liveSnapshot = latest.sessionManager.get(tab.sessionId)?.getSnapshot();
            const liveHost = liveSnapshot?.source === "saved-ssh"
              ? (latest.hosts.find(item => item.id === liveSnapshot.host.id) ?? liveSnapshot.host)
              : liveSnapshot?.host;
            if (liveHost) void copyHostMetadata(liveHost.name, "主机名称", latest.toast);
          },
        },
        {
          id: "copy-host-address",
          label: "复制主机地址",
          disabled: !hostAddress,
          onSelect: () => {
            const latest = latestCallbacksRef.current;
            const liveSnapshot = latest.sessionManager.get(tab.sessionId)?.getSnapshot();
            const liveHost = liveSnapshot?.source === "saved-ssh"
              ? (latest.hosts.find(item => item.id === liveSnapshot.host.id) ?? liveSnapshot.host)
              : liveSnapshot?.host;
            if (liveSnapshot && liveHost) {
              const liveAddress = terminalEndpoint(liveHost, liveSnapshot.effectiveConfig).address;
              void copyHostMetadata(liveAddress, "主机地址", latest.toast);
            }
          },
        },
      ] : [],
      [
        { id: "reconnect", label: local ? "重新启动" : "重连", onSelect: () => latestCallbacksRef.current.runTerminalAction("reconnect", tab.sessionId) },
        { id: "commands", label: "终端命令", onSelect: () => latestCallbacksRef.current.openTerminalCommands(tabButtons.current.get(tab.id)) },
      ],
      [
        { id: "duplicate", label: "另开会话", onSelect: () => {
          const session = latestCallbacksRef.current.sessions.find(item => item.id === tab.sessionId);
          if (session) latestCallbacksRef.current.duplicateSession(session);
        } },
        { id: "horizontal", label: "左右分屏", disabled: horizontalDisabled, onSelect: () => latestCallbacksRef.current.splitSession("horizontal", tab.sessionId), onFocusAfterSelect: () => latestCallbacksRef.current.focusCurrentPane() },
        { id: "vertical", label: "上下分屏", disabled: verticalDisabled, onSelect: () => latestCallbacksRef.current.splitSession("vertical", tab.sessionId), onFocusAfterSelect: () => latestCallbacksRef.current.focusCurrentPane() },
        ...(snapshot ? [{
          id: "split-other",
          label: local ? "在右侧打开 SSH 会话…" : "在右侧打开本地 PowerShell",
          disabled: horizontalDisabled || modalToolBlocked,
          onSelect: () => local ? latestCallbacksRef.current.chooseHost(tab.sessionId) : latestCallbacksRef.current.openLocalShell(undefined, tab.sessionId),
        }] : []),
      ],
      [
        { id: "close", label: "关闭标签", onSelect: () => latestCallbacksRef.current.closeTab(tab.id) },
      ],
    ]);
  }, [sessionManager, workspace.tabs, stageSize.width, stageSize.height, modalToolBlocked, persistedSessionsKey, hosts]);
  const newSessionAction = useMemo(
    () => (
      <NewSessionMenu
        disabled={modalToolBlocked}
        workbenchInert={nativeWorkbenchBlocked}
        onChooseHost={handleChooseHost}
        onLocalShell={handleOpenLocalShell}
      />
    ),
    [modalToolBlocked, nativeWorkbenchBlocked, handleChooseHost, handleOpenLocalShell],
  );

  const commandInputRuntime = commandInput && sessionManager.get(commandInput.sessionId);
  const commandInputDisabled = commandInput && (
    !commandInputSession || commandInputSession.attempt !== commandInput.attempt ? "原终端已变更，请在目标终端重新打开编辑器。"
      : commandInputSession.status !== "connected" ? "原终端已断开。草稿仍可编辑和复制。"
      : activeId !== commandInput.sessionId || commandInputRuntime?.getActivePaneId() !== commandInput.paneId ? "切回原终端后可继续使用此草稿。"
      : modalToolBlocked ? "完成当前操作后可填入命令。" : undefined
  );
  const commandInputView = commandInput && <CommandInput
    key={`${commandInput.sessionId}:${commandInput.attempt}:${commandInput.paneId ?? ""}:${commandInput.docked}`}
    target={commandInputSession?.host.name ?? "已关闭的终端"}
    localShell={commandInputSession?.source === "local-powershell" ? commandInputSession.localShell ?? "powerShell" : undefined}
    host={commandInputSession?.host}
    shell={commandInputRuntime?.getPaneShellKind(commandInput.paneId)}
    repository={commandRepository} history={sessionManager.history} docked={commandInput.docked}
    disabledReason={commandInputDisabled || undefined}
    onClose={closeCommandInput}
    onFill={text => {
      const runtime = sessionManager.get(commandInput.sessionId);
      if (modalToolBlocked || activeId !== commandInput.sessionId || !runtime || runtime.getSnapshot().attempt !== commandInput.attempt
        || runtime.getActivePaneId() !== commandInput.paneId) {
        throw new Error("原连接或分屏已变化，请在目标终端重新打开编辑器。");
      }
      runtime.sendPrepared({ text, redactedText: text, secretValues: [] }, false, commandInput.paneId);
      closeCommandInput();
    }} />;

  const commandPicker = terminalMenuOpen && <TerminalActionMenu
    target={active?.host.name}
    onDismiss={closeTerminalCommands} onSelect={selectTerminalCommand}
  groups={[...(active ? [{ label: "会话与连接", items: [
    { id: "compose", label: "编辑命令", disabled: active.status !== "connected", reason: "终端连接后可用", onSelect: () => openCommandInput(active.id) },
    { id: "compose-dock", label: "打开底部命令栏", disabled: active.status !== "connected", reason: "终端连接后可用", onSelect: () => openCommandInput(active.id, true) },
    { id: "extensions", label: "扩展市场", onSelect: () => { setExtensionCatalogOpen(true); setExtensionCatalogIntent(n => n + 1); } },
    { id: "tab-scope", label: tabsForActiveHost ? "显示全部会话" : "只显示当前主机的会话", onSelect: () => setTabsForActiveHost(!tabsForActiveHost) },
    { id: "snippets", label: "命令片段", onSelect: openCommandLibrary },
    { id: "session-recovery", label: "终端现场恢复", disabled: active.source !== "saved-ssh" || Boolean(active.localShell), onSelect: () => openTool("recovery", { hostId: active.host.id }, commandSource.current) },
    { id: "new", label: active.source === "local-powershell" ? `打开新的${active.host.name}` : "打开新的 SSH 会话", onSelect: () => duplicateSession(active) },
    ...additionalSessionActions(active.id),
    { id: "new-transport", label: "新建物理 SSH 连接", disabled: active.source === "local-powershell" || Boolean(active.localShell), onSelect: () => {
      void newSharedConnectionGeneration(active.host.id).then(() => duplicateSession(active)).catch(error => toast(String(error)));
    } },
    { id: "details", label: "连接信息", disabled: active.source === "local-powershell", onSelect: () => { setDetailsSessionId(active.id); setDetailsOpen(true); setDetailsIntent(n => n + 1); } },
    { id: "remote-desktop", label: "远程桌面", onSelect: () => setRemoteDesktop(current => ({ host: active.effectiveConfig?.hostname?.[0] ?? active.host.address, intent: (current?.intent ?? 0) + 1 })) },
    { id: "text-log", label: "导出终端文本日志", onSelect: () => {
      try {
        const text = sessionManager.get(active.id)?.readTextLog();
        if (!text) { toast("当前终端没有可导出的文本。"); return; }
        downloadText(text, `suterm-${new Date().toISOString().slice(0, 10)}.txt`, "text/plain");
      } catch (error) { toast(error instanceof Error ? error.message : String(error)); }
    } },
    { id: "copy-command", label: sshRoute(active.host) === "local" ? "复制 OpenSSH 命令" : "复制 SSH 命令", disabled: active.source === "local-powershell", onSelect: copyConnection },
    { id: "copy-host-name", label: "复制主机名称", disabled: active.source === "local-powershell" || !active.host.name.trim(), onSelect: () => { void copyHostMetadata(active.host.name, "主机名称", toast); } },
    { id: "copy-host-address", label: "复制主机地址", disabled: active.source === "local-powershell" || !terminalEndpoint(active.host, active.effectiveConfig).address.trim(), onSelect: () => { void copyHostMetadata(terminalEndpoint(active.host, active.effectiveConfig).address, "主机地址", toast); } },
    { id: "shared-recovery", label: "连接状态与恢复", disabled: active.source === "local-powershell", onSelect: () => openReconnectSettings("all", `terminal:${active.id}`) },
    { id: "replace", label: "更换主机", disabled: active.source !== "saved-ssh" || active.attempt >= 0, onSelect: () => {
      if (active) { setReplacementId(active.id); setReplacementHostId(""); setReplacementIntent(n => n + 1); }
    } },
  ] }, { label: "字号与布局", items: [
    { id: "unsplit", label: "退出分屏", disabled: !isSplit, onSelect: separateSplit },
    { id: "font-increase", label: "增大终端字号", shortcut: "Ctrl++", disabled: !active || active.fontSize >= 24, onSelect: () => runTerminalAction("font-increase", activeId) },
    { id: "font-decrease", label: "减小终端字号", shortcut: "Ctrl+-", disabled: !active || active.fontSize <= 10, onSelect: () => runTerminalAction("font-decrease", activeId) },
    { id: "font-reset", label: "重置终端字号", shortcut: "Ctrl+0", onSelect: () => runTerminalAction("font-reset", activeId) },
    ...(terminalMenuOpen && activeTab ? sessions.filter(session => !visiblePanes.some(pane => pane.sessionId === session.id))
      .flatMap(target => paneDropPositions.map(({ side, label }) => ({
        id: `dock-tab-${target.id}-${side}`,
        label: `将当前标签放到 ${target.host.name} 会话 ${target.number} ${label}`,
        disabled: typeof planTabMove(activeTab.id, target.id, side) === "string",
        onSelect: () => {
          const error = moveTab(activeTab.id, target.id, side); if (error) toast(error);
        },
      }))) : []),
  ] }, { label: "输入与自动化", items: [
    { id: "broadcast", label: "广播输入", onSelect: () => openWorkflowSettings("broadcast") },
    { id: "encoding", label: "当前终端编码", disabled: active.source === "local-powershell", onSelect: () => openWorkflowSettings("encoding") },
    { id: "triggers", label: "输出触发规则", onSelect: () => openWorkflowSettings("triggers") },
    { id: "ssh-signal", label: "发送 SSH INT 信号", disabled: active.source === "local-powershell" || Boolean(active.localShell) || active.status !== "connected", onSelect: () => {
      if (active) void sessionManager.get(active.id)?.sendSignal("INT").catch(error => toast(String(error)));
    } },
    { id: "ssh-break", label: "发送 SSH break", disabled: active.source === "local-powershell" || Boolean(active.localShell) || active.status !== "connected", onSelect: () => {
      if (active) void sessionManager.get(active.id)?.sendBreak().catch(error => toast(String(error)));
    } },
  ] }, { label: "输出、传输与录制", items: [
    { id: "commands", label: "命令输出", onSelect: () => openWorkflowSettings("commands") },
    { id: "transfer", label: "终端文件传输", disabled: active.source === "local-powershell", onSelect: () => openWorkflowSettings("transfer") },
    { id: "terminal-recordings", label: "终端录制与回放", onSelect: () => { setRecordingSession(active?.id ?? null); setRecordingsOpen(true); setRecordingsIntent(n => n + 1); } },
  ] }] : []), { label: "工具", items: (["sftp", "monitor", "forward"] as const).map(kind => ({
    id: `host-tool-${kind}`, label: toolNames[kind], disabled: modalToolBlocked,
    onSelect: () => openForegroundTool(kind, commandSource.current)
  })) }, { label: "工作台", items: [
    { id: "workbench-quick", label: "快速连接 SSH", shortcut: "Ctrl+Shift+T", onSelect: () => chooseHost() },
    { id: "workbench-host", label: "新建主机", onSelect: () => openHost() },
    { id: "workbench-shell", label: "本地 PowerShell", onSelect: () => openLocalShell() },
    { id: "workbench-ssh-route", label: "SSH 连接路径与有效配置", keywords: "主机拓扑 ProxyJump ProxyCommand 跳板 代理",
      onSelect: () => { setConfigPreviewHost(active?.source === "saved-ssh" ? active.host : null); setConfigPreviewOrigin("check"); setConfigPreviewOpen(true); setConfigPreviewIntent(n => n + 1); } },
    { id: "workbench-backup", label: "连接备份与迁移", onSelect: () => {
      const entry = document.activeElement;
      setConfigBackupPage("export");
      setConfigBackupEntry(entry instanceof HTMLElement && entry !== document.body ? entry : commandTrigger.current);
      setConfigBackupIntent(n => n + 1);
    } },
    { id: "workbench-full-backup", label: "全量备份与恢复", keywords: "完全备份 整机迁移 新电脑 SSH config known_hosts", onSelect: () => {
      const entry = document.activeElement;
      setConfigBackupPage("full-export");
      setConfigBackupEntry(entry instanceof HTMLElement && entry !== document.body ? entry : commandTrigger.current);
      setConfigBackupIntent(n => n + 1);
    } },
    { id: "workbench-settings", label: "应用设置", onSelect: () => void openTerminalSettings() },
  ] }, { label: "已保存的主机", initialLimit: 8, items: hosts.map(host => ({
    id: `saved-host-${host.id}`,
    label: hostLabels.has(host.id) ? `${host.name} · ${hostLabels.get(host.id)}` : host.name,
    keywords: `${host.address} ${host.user} ${host.group} ${host.sshAlias ?? ""} ${host.tags?.join(" ") ?? ""}`,
    onSelect: () => {
      const existing = hostSessions.get(host.id);
      if (existing) selectSession(existing.id);
      else connect(host);
    },
  })) }]}
  />;

  return (
    <div className="workbench" data-sidebar={sidebar ?? undefined} data-files-wide={filesWorkspaceActive || undefined} inert={nativeWorkbenchBlocked}>
      <a className="skip-link" href={filesWorkspaceActive ? "#sftp-panel" : "#workspace-main"}>
        跳到工作区
      </a>
      <WorkbenchTitlebar dragEnabled={!terminalMenuOpen && !modalToolBlocked && !nativeWorkbenchBlocked}>
        <div className="workbench-command-entry">
          <Button ref={commandTrigger} variant="ghost" size="sm" fullWidth
            aria-label="工作台命令" aria-haspopup="dialog" aria-expanded={terminalMenuOpen}
            aria-controls={terminalMenuOpen ? "workbench-command-dialog" : undefined} aria-keyshortcuts="Alt+F10"
            disabled={workbenchControlsDisabled} onClick={event => openTerminalCommands(event.currentTarget)}>
            <span className="workbench-command-content">
              <Search size={14} aria-hidden="true" />
              <span className="workbench-command-label">工作台命令</span>
              <kbd className="workbench-command-kbd" aria-hidden="true">Alt+F10</kbd>
            </span>
          </Button>
          {commandPicker}
        </div>
      </WorkbenchTitlebar>
      <div className="workbench-body" ref={workbenchBody}>
        <nav className="activity-bar" aria-label="活动栏">
          <div className="activity-group">
            <Tooltip content="主机" side="right" disabled={connectionsOpen}>
              <IconButton ref={connectionsTrigger} icon="layout" label="主机" aria-controls="connection-panel"
                aria-expanded={connectionsOpen} aria-pressed={connectionsOpen} disabled={workbenchControlsDisabled} onClick={() => chooseSidebar(connectionsOpen ? null : "hosts")} />
            </Tooltip>
            <Tooltip content="常用指令" side="right" disabled={commandSidebarOpen}>
              <IconButton ref={commandSidebarTrigger} icon="code" label="常用指令" aria-controls="commands-panel" aria-expanded={commandSidebarOpen}
                aria-pressed={commandSidebarOpen} disabled={workbenchControlsDisabled} onClick={() => chooseSidebar(commandSidebarOpen ? null : "commands")} />
            </Tooltip>
            {filesWorkspaceActive && automationRunning && <Tooltip content="停止广播与触发动作" side="right">
              <IconButton icon="close" label="停止广播与触发动作"
                onClick={() => terminalWorkflow.emergencyStop()} />
            </Tooltip>}
          </div>
          <div className="activity-group activity-tools activity-group-divider">
            {(["sftp", "monitor", "forward"] as const).map(kind => (
              <Tooltip key={kind} content={toolNames[kind]} side="right" disabled={sidebar === kind}>
                <IconButton icon={({ sftp: "folder", monitor: "monitor", forward: "link" } as const)[kind]} label={toolNames[kind]}
                  aria-controls={`${kind}-panel`} aria-expanded={sidebar === kind} aria-pressed={sidebar === kind}
                  disabled={workbenchControlsDisabled} onClick={event => {
                    if (sidebar === kind) { chooseSidebar(null); return; }
                    openForegroundTool(kind, event.currentTarget);
                  }} />
              </Tooltip>
            ))}
            {diagnosticJob && <Tooltip content="主机诊断" side="right">
              <IconButton icon="search" label="主机诊断" aria-haspopup="dialog" disabled={workbenchControlsDisabled}
                onClick={event => openTool("check", { hostId: diagnosticJob.host.id, jobId: diagnosticJob.id }, event.currentTarget)} />
            </Tooltip>}
            {recoveryJob && <Tooltip content="终端现场恢复" side="right">
              <IconButton icon="clock" label="终端现场恢复" aria-haspopup="dialog" disabled={workbenchControlsDisabled}
                onClick={event => openTool("recovery", { hostId: recoveryJob.host.id, jobId: recoveryJob.id }, event.currentTarget)} />
            </Tooltip>}
            {tmuxRecovery && <Tooltip content="连接状态与恢复" side="right">
              <IconButton icon="link" label="连接状态与恢复" aria-haspopup="dialog" disabled={workbenchControlsDisabled}
                onClick={() => openReconnectSettings("all", tmuxRecovery.id, tmuxRecovery.intentId)} />
            </Tooltip>}
          </div>
          <div className="activity-group activity-bottom">
            {desktop && <ForgetHostPopover blocked={modalToolBlocked || Boolean(forgetHostTarget)} workbenchInert={nativeWorkbenchBlocked} />}
            <div className={desktop ? "activity-group activity-group-divider" : "activity-group"} role="group" aria-label="外观与设置">
              <Tooltip content={theme === "dark" ? "切换浅色模式" : "切换深色模式"} side="right">
                <IconButton icon={theme === "dark" ? "sun" : "moon"} label={theme === "dark" ? "切换浅色模式" : "切换深色模式"}
                  size="sm" onClick={() => {
                    const floating = document.querySelector(".sk-dialog-content, .sk-dialog-overlay, .sk-select-content, .sk-menu-content, .sk-popover-content, .sk-toast, .native-window-recall");
                    toggleTheme(floating ? null : workbenchBody.current);
                  }} />
              </Tooltip>
              <Tooltip content="应用设置" side="right" disabled={terminalSettingsOpen || settingsTipSuppressed}>
                <IconButton ref={settingsTrigger} icon="settings" label="应用设置" size="sm" aria-haspopup="dialog" aria-expanded={terminalSettingsOpen}
                  onPointerEnter={() => { if (!terminalSettingsOpen) setSettingsTipSuppressed(false); }}
                  onBlur={() => { if (!terminalSettingsOpen) setSettingsTipSuppressed(false); }}
                  onClick={() => { setSettingsTipSuppressed(true); void openTerminalSettings(); }} />
              </Tooltip>
            </div>
          </div>
        </nav>
        <ConnectionPanel
          open={connectionsOpen}
          hosts={hosts}
          visibleHosts={visibleHosts}
          disambiguators={hostLabels}
          hostSessions={hostSessions}
          onSelectSession={handleSelectSession}
          currentHostId={active?.host.id ?? ""}
          search={search}
          onSearchChange={setSearch}
          searchRef={hostSearch}
          onSearchFocus={handleHostSearchFocus}
          groupFilter={groupFilter}
          onGroupChange={setGroupFilter}
          recentOnly={recentOnly}
          recentIds={recentHostIds}
          onRecentChange={setRecentOnly}
          openedOnly={openedOnly}
          onOpenedChange={setOpenedOnly}
          sshEnvironment={sshEnvironment}
          sshScanning={sshScanning || (desktop && !configReady)}
          sshError={sshError}
          onScan={handleScanSsh}
          sessionCount={sessions.length}
          activeSessionCount={activeSessionCount}
          onConnect={handleConnectHost}
          onTemporaryConnect={handleOpenTemporary}
          choosingSplitHost={!!splitHostSource}
          onCancelSplitHost={handleCancelSplitHost}
          onEdit={handleEditHost}
          onForget={desktop ? handleForgetHost : undefined}
          onCreate={handleCreateHost}
        />
        <CommandSidebar open={commandSidebarOpen} disabled={modalToolBlocked} repository={commandRepository} target={quickCommandTarget}
          onSelect={(command, target, source) => { if (selectSavedCommand(command, target, "sidebar", source)) focusQuickCommandTarget(target); }}
          onEdit={openCommandSidebarEditor} onManage={openCommandLibrary} />
        <LinuxHostMonitor reconnectControl={toolReconnectControl} open={sidebar === "monitor"} onOpenChange={handleCloseMonitorSidebar}
          hosts={hosts} manager={monitorManager} tools={toolManager} configRevision={sshEnvironment?.configRevision}
          hostMessage={handleMissingHostMessage} request={toolRequests.monitor} blocked={monitorToolBlocked} onPresented={handleToolPresented}/>
        <SftpFiles expanded={filesWorkspaceActive} onExpandChange={handleSftpExpandChange} activeSessionId={sidebar === "sftp" ? active?.id : undefined} authenticatingJobIds={authenticatingToolJobIds} reconnectControl={toolReconnectControl} terminalDirectory={sftpTerminalDirectory} open={sidebar === "sftp"} onOpenChange={handleCloseSftpSidebar} hosts={sftpHosts} manager={sftpManager} request={toolRequests.sftp} blocked={sftpToolBlocked} onPresented={handleToolPresented} onModalChange={setFileConfirmationOpen} interactionBlocked={nativeWindows.fileInterrupted} />
        <PortForwarding open={sidebar === "forward"} onOpenChange={handleCloseForwardSidebar} hosts={hosts} manager={forwardManager}
          tools={toolManager} configRevision={sshEnvironment?.configRevision}
          request={toolRequests.forward} blocked={forwardToolBlocked} onPresented={handleToolPresented}
          hostMessage={handleForwardHostMessage} onScan={handleScanSsh} />
        {sidebar && !filesWorkspaceActive && <SidebarResizeHandle panelId={sidebar === "hosts" ? "connection-panel" : sidebar + "-panel"}
          onResizingChange={resizing => sessionManager.setResizing(resizing, "sidebar")} />}
        <div className="workspace-content" hidden={filesWorkspaceActive}>
          {(active || automationRunning) && <header className="workspace-topbar" data-automation-running={automationRunning || undefined}>
            {active && <div className="workspace-navigation" role="group" aria-label="主机与会话">
              <WorkspaceTabs
                tabs={workspaceTabs}
                activeTabId={workspace.activeTabId}
                buttons={tabButtons}
                onSelect={handleSelectSession}
                onClose={handleCloseTab}
                onMenuTarget={handleTabMenuTarget}
                menuItems={handleTabMenuItems}
                draggedTabId={paneDocking.draggedTabId}
                dragging={Boolean(paneDocking.preview || paneDocking.draggedTabId)}
                onDragStart={paneDocking.startTab}
                onReorder={handleReorderTab}
                onFocusTab={handleFocusTabControl}
                newSessionAction={newSessionAction}
              />
            </div>}
            {active && <div className="workspace-terminal-actions" role="group" aria-label="终端工具">
              {tabsForActiveHost && <Tooltip content="当前主机范围 · 显示全部会话" side="bottom">
                <IconButton icon="layers" label="显示全部会话" size="sm" variant="secondary" aria-pressed="true"
                  onClick={() => setTabsForActiveHost(false)} />
              </Tooltip>}
              <QuickCommandsMenu repository={commandRepository} target={quickCommandTarget} disabled={modalToolBlocked} workbenchInert={nativeWorkbenchBlocked}
                onSelect={(command, target) => selectSavedCommand(command, target, "quick-menu")} onReturnFocus={focusQuickCommandTarget} />
              <TerminalEnhancementButton runtime={activeRuntime} sessions={sessionManager} tools={toolManager} disabled={modalToolBlocked} workbenchInert={nativeWorkbenchBlocked}
                onFocus={focusSession} notice={toast} />
              <LocalSshMenu target={`${active.id}:${active.attempt}`} current={active.localShell} blocked={modalToolBlocked}
                disabledReason={workbenchControlsDisabled ? "请先完成当前认证或确认"
                  : !isDesktop() ? "请在 Windows 桌面应用中切换 SSH 终端"
                  : active.source === "local-powershell" || !active.host.address ? "请选择一个 SSH 主机会话" : undefined}
                onSelect={shell => openSshWithTerminal(shell, active)} />
            </div>}
            {automationRunning && <div className="workspace-emergency-action">
              <Button size="sm" variant="secondary" onClick={() => terminalWorkflow.emergencyStop()}>停止广播与触发动作</Button>
            </div>}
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
          {pendingHost && !hostDialog && <Notice tone="warning" title="SSH 配置保存待核对">
            <p>{pendingHost.host.sshAlias} · {pendingHost.file}</p>

            <Button size="sm" onClick={()=>void restorePendingHost(pendingHost)}>继续补全本机关联</Button>
            <Button size="sm" variant="secondary" onClick={()=> {
              // Discard only the pending local metadata. The SSH file has its own revision.
              void finishPendingHost(pendingHost.id).then(()=>setPendingHost(null)).catch(error=>setConnectionError(String(error)));
            }}>放弃待补关联</Button>
          </Notice>}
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
                sidebarOpen={connectionsOpen}
                browseBlocked={modalToolBlocked}
                onBrowse={() => chooseHost()}
                onQuickConnect={() => chooseHost()}
                onLocalShell={openLocalShell}
                onRemoteDesktop={() => setRemoteDesktop(current => ({ host: "", intent: (current?.intent ?? 0) + 1 }))}
                onConnect={host => { const existing = hostSessions.get(host.id); if (existing) selectSession(existing.id); else connect(host); }}
                onCreate={() => openHost()}
                onRecover={hasRecoverableSession ? () => openTool("recovery", {}, null) : undefined}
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
                  <div className="terminal-stage-viewport sk-scroll" ref={stageViewport}>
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
                        const needsStatusView = (visible && isSplit && !disconnected) || disconnected;
                        let connectionStatusView: ReactNode = null;
                        if (needsStatusView) {
                          const restored = session.attempt < 0;
                          const local = session.source === "local-powershell";
                          const hostIssue = session.source === "saved-ssh" && disconnected ? missingHostMessage(session.host.id) : "";
                          const hostKeyConflict = disconnected && !local && !restored ? parseSshHostKeyConflict(session.message) : null;
                          const connectionStatus = restored ? (local ? "等待启动" : "等待连接") : sessionStatusLabel(session);
                          const connectionDescription = disconnected
                            ? hostIssue || (restored ? "工作区已恢复" : hostKeyConflict?.summary || session.message || "输出已保留")
                            : local ? (session.shellVersion ? `${session.shellVersion.startsWith("5.") ? "Windows PowerShell" : "PowerShell"} ${session.shellVersion}` : session.message)
                              : terminalEndpoint(session.host, session.effectiveConfig).label;
                          connectionStatusView = (
                            <div
                              className={`terminal-connection-status${disconnected ? " disconnected-overlay" : ""}`}
                              data-restored={restored || undefined}
                            >
                              <span className="connection-dot" data-connected={isSessionActive(session.status)} />
                              <strong>{connectionStatus}</strong>
                              <p role="status">{connectionDescription}</p>
                              {disconnected && (
                                <div className="disconnected-actions">
                                  {desktop && !local && hostKeyConflict && !hostIssue && (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={workbenchControlsDisabled}
                                      onClick={event => handleForgetHost(session.host, event.currentTarget, {
                                        initialAddress: hostKeyConflict.target ?? session.host.address,
                                        onReconnect: () => runTerminalAction("reconnect", session.id),
                                      })}
                                    >
                                      清除旧指纹
                                    </Button>
                                  )}
                                  <Button
                                    size="sm"
                                    icon="refresh"
                                    disabled={Boolean(hostIssue)}
                                    onClick={() => runTerminalAction("reconnect", session.id)}
                                  >
                                    {local ? (restored ? `启动 ${localSshShellLabels[session.localShell ?? "powerShell"]}` : "重新启动") : "重新连接"}
                                  </Button>
                                </div>
                              )}
                            </div>
                          );
                        }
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
                                  actions={additionalSessionActions(session.id)}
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
                                {isSplit && (
                                  <span className="pane-title" aria-hidden="true">
                                    {sessions.filter(item => item.host.id === session.host.id).length > 1
                                      ? `${session.host.name} · ${session.number}`
                                      : session.host.name}
                                  </span>
                                )}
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
                              visible={visible && !filesWorkspaceActive}
                              onAction={action => runTerminalAction(action, session.id)}
                              onPaste={(text, paneId) => void requestPaste(session.id, text, paneId)}
                              onFocus={() => {
                                sessionManager.get(session.id)?.clearUnread();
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
            {commandInput?.docked && commandInputView}
          </main>
        </div>
      </div>
      <Suspense fallback={null}>
        {configBackupEntry && <ConfigBackup
          open
          initialPage={configBackupPage}
          activationKey={configBackupIntent}
          onOpenChange={open => { if (!open) closeConfigBackup(); }}
          onRestored={setHostStorage}
          beforeFullRestore={async () => { await workspaceStorage.flush(); }}
          getRecordingSettings={getFullBackupRecordingSettings}
          onFullRestored={handleFullBackupRestored}
        />}
        {remoteDesktop && <RemoteDesktop initialHost={remoteDesktop.host} activationKey={remoteDesktop.intent} onClose={() => setRemoteDesktop(null)} />}
        {extensionCatalogOpen && <ExtensionCatalog repository={commandRepository} activationKey={extensionCatalogIntent} onClose={() => setExtensionCatalogOpen(false)}
          onOpenCommands={() => { setExtensionCatalogOpen(false); openCommandLibrary(); }} />}
      </Suspense>
      {desktop && <ForgetHostDialog target={forgetHostTarget} blocked={modalToolBlocked || nativeWorkbenchBlocked} onClose={handleCloseForgetHost} />}
      <Dialog ref={commandWindowRef} nativeKind="shell-commands" nativeSource={commandPopupIntent ?? (active ? `${active.id}:${active.attempt}:${activeRuntime?.getActivePaneId() ?? ""}:${active.shellIntegration?.binding.channelId ?? active.channelId ?? ""}:${active.shellIntegration?.binding.generation ?? ""}` : "")}
        open={commandWindowVisible} onOpenChange={open => { if (!open) (commandEditor?.close ?? closeCommandWindow)(); }}
        title={commandEditor?.title ?? (quickFill ? "填入常用指令" : "命令")}
        description={commandEditor ? undefined : quickFill ? "核对指令后填入原 SSH 分屏，由你按回车执行。" : active?.host.name}
        modal={false} nativeBusy={commandEditor?.busy} dismissOnOutsidePointer={false} draggable
        size={commandEditor ? undefined : "wide"} footer={commandEditor?.footer ?? <Button variant="secondary" onClick={closeCommandWindow}>关闭命令窗口</Button>}>
        {commandWindowVisible && (commandEditor ? commandEditor.content : shellCommands.content)}
      </Dialog>
      {commandInput && !commandInput.docked && commandInputView}
      <Dialog nativeKind="paste" nativeSource={pasteDraft ? `${pasteDraft.sessionId}:${pasteDraft.attempt}:${pasteDraft.intent}` : ""} open={pasteDraft !== null} onOpenChange={open => { if (!open) cancelPaste(); }}
        modal={false} dismissOnOutsidePointer={false} draggable
        title="确认多行粘贴" description={`目标：${pasteSession?.host.name ?? "已关闭的终端"}。多行文本可能立即执行命令，请核对内容。`}
        footer={<><Button variant="secondary" onClick={cancelPaste}>取消</Button><Button disabled={!pasteAvailable || !pasteDraft?.text} onClick={confirmPaste}>粘贴</Button></>}>
        {!pasteAvailable && <Notice tone="warning">连接已变化，本次粘贴已失效。请取消后重新粘贴。</Notice>}
        {pasteDraft?.editable ? <div className="terminal-command-editor">
          <TextArea label="粘贴内容" rows={6} spellCheck={false}
            value={pasteDraft.text} maxLength={editablePasteLimit} disabled={!pasteAvailable}
            onChange={event => {
              const text = event.target.value;
              if (text.length <= editablePasteLimit)
                setPasteDraft(current => current?.intent === pasteDraft.intent ? { ...current, text } : current);
            }} />
          {stripClipboardFence(pasteDraft.text) !== null && <Button size="sm" variant="secondary" disabled={!pasteAvailable}
            onClick={() => setPasteDraft(current => {
              const text = current?.intent === pasteDraft.intent ? stripClipboardFence(current.text) : null;
              return current && text !== null ? { ...current, text } : current;
            })}>去除 Markdown 代码围栏</Button>}
        </div> : <>
          <pre className="paste-preview">{pasteDraft?.text.slice(0, editablePasteLimit)}</pre>
          {pasteDraft && <p className="ssh-hint">预览前 {editablePasteLimit} 个字符。确认后将粘贴全部 {pasteDraft.text.length} 个字符。</p>}
        </>}
      </Dialog>
      <SharedRecoveryDialog
        coordinator={sharedRecovery}
        scope={reconnectScope}
        selectedId={reconnectTarget}
        onSelect={handleSelectReconnectTarget}
        intentId={reconnectIntent}
        open={sharedRecoveryOpen}
        activationKey={sharedRecoveryIntent}
        onOpenChange={setSharedRecoveryOpen}
      />
      <Dialog nativeKind="terminal-workflow" activationKey={workflowIntent} nativeSource={`${workflowSession}:${workflowTarget?.attempt}:${workflowTarget?.tmux?.activePaneId ?? ""}:${workflowPage}`} open={workflowOpen} onOpenChange={setWorkflowOpen}
        title="终端工具" modal={false} dismissOnOutsidePointer={false} description={workflowTarget ? `${workflowTarget.host.name} · 终端 ${workflowTarget.sessionId.slice(0, 8)}` : "当前未选择可用终端"} size="wide">
        {workflowOpen && terminalWorkflowView}
      </Dialog>
      <Dialog nativeKind="terminal-recordings" activationKey={recordingsIntent} nativeSource={`recording-library:${recordingSession ?? ""}:${recordingSession ? sessionManager.get(recordingSession)?.getSnapshot().attempt ?? "" : ""}`} open={recordingsOpen} onOpenChange={setRecordingsOpen}
        title="终端录制与回放" modal={false} dismissOnOutsidePointer={false} description="输出录制、asciicast 导入导出与独立播放器" draggable size="wide">
        {recordingsOpen && terminalRecordingView}
      </Dialog>
      <ToolConnectionCheck onPreview={handleCheckPreview} open={toolCheckOpen} onOpenChange={setToolCheckOpen} hosts={hosts} manager={toolManager} request={toolRequests.check} blocked={checkToolBlocked} onPresented={handleToolPresented}/>
      <SharedAuthentication prompt={sharedAuthentication[0]} />
      {!sharedAuthentication.length && <ToolAuthenticationQueue manager={toolManager} />}
      <ApplicationLifecycle documents={sftpManager.editorDocuments} flushHistory={async () => { await workspaceStorage.flush(); await recordingManager.stop(); monitorManager.stopAll(); await monitorManager.flushHistory(); await sessionManager.history.flush(); }} />
      <SessionRecovery request={toolRequests.recovery} onPresented={handleToolPresented} open={recoveryOpen} onOpenChange={setRecoveryOpen} hosts={hosts} tools={toolManager}
        onRecoverableChange={setHasRecoverableSession}
        hostMessage={handleMissingHostMessage} onAttach={handleAttachRecovery}
        activeSessionIds={activeManagedSessionIds}
        activeRecordIds={activeRecoveryRecordIds}
        onDetach={handleDetachRecovery}
        captureLayout={handleCaptureRecoveryLayout} blocked={recoveryToolBlocked} configRevision={sshEnvironment?.configRevision} />
      <SshConfigPreview origin={configPreviewOrigin} open={configPreviewOpen} activationKey={configPreviewIntent} onOpenChange={handleConfigPreviewOpenChange} host={configPreviewOpen && configPreviewFromDraft ? {
        ...draft, id: draft.id || "draft-preview", port: inheritPort ? 22 : Number(draft.port), name: draft.name || draft.sshAlias || draft.address,
        sshAlias: newConfigHost ? (draft.sshAlias || draft.name).trim() || undefined : draft.sshAlias,
        ...sshRoutePreference(newConfigHost ? "config" : draft.route),
      } : configPreviewHost} commonKeyPath={configPreviewOpen ? (() => { try { return localStorage.getItem(commonKeyStorageKey)?.trim() || null; } catch { return null; } })() : null}
        existingConfigOnly={configPreviewFromDraft && newConfigHost}
        hosts={configPreviewFromDraft ? undefined : hosts} onSelectHost={handleSelectPreviewHost} />
      <PaneDockingPreview
        preview={paneDocking.preview}
        accent={resolveTerminalTheme(terminalColorScheme, themePreset).cursor}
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
        nativeKind="details" activationKey={detailsIntent} nativeSource={`${detailsSessionId ?? ""}:${detailsSession?.attempt ?? ""}`} open={detailsOpen}
        onOpenChange={setDetailsOpen}
        modal={false}
        dismissOnOutsidePointer={false}
        title="连接信息"
        description={
          detailsTarget?.label ?? "当前会话资料"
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
        {detailsSession ? (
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
              <div><dt>终端模式</dt><dd>{detailsSession.localShell ? `本地 ${localSshShellLabels[detailsSession.localShell]} · SSH`
                : detailsSession.managedSession ? `tmux 托管 · ${detailsSession.managedSession.sessionId}` : "普通 SSH 终端"}</dd></div>
              {detailsSession.host.sshAlias && (detailsSession.host.auth ?? "default") === "default" && (
                <div>
                  <dt>config 别名</dt>
                  <dd>{detailsSession.host.sshAlias}</dd>
                </div>
              )}
              <div>
                <dt>主机地址</dt>
                <dd>{detailsTarget?.address}</dd>
              </div>
              <div>
                <dt>端口</dt>
                <dd>{detailsTarget?.port ?? "由 SSH 配置决定"}</dd>
              </div>
              <div>
                <dt>用户名</dt>
                <dd>{detailsTarget?.user ?? "由 SSH 配置决定"}</dd>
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
              <Button variant="secondary" onClick={() => { setDetailsOpen(false); setConfigPreviewHost(detailsSession.host); setConfigPreviewOrigin("session"); setConfigPreviewOpen(true); setConfigPreviewIntent(n => n + 1); }}>重新解析 SSH 配置</Button>
              <p>普通新终端按共享连接的实际快照打开。“新建物理 SSH 连接”重新解析配置并认证。</p>
            </section>}
            <div className="connection-command">
              <span>{sshRoute(detailsSession.host) === "local" ? "OpenSSH 命令 · PowerShell" : "SSH 命令 · PowerShell"}</span>
              <code>{sshCommand(detailsSession.host, detailsSession.commonKeyPath,sshEnvironment?.explicitConfigPath)}</code>
              {sshRoute(detailsSession.host) === "local" && <p className="ssh-hint">本地代理设置仅在 SuTerm 生效。</p>}
            </div>
            <div className="connection-buttons">
              <NativeClipboardCopy label={sshRoute(detailsSession.host) === "local" ? "复制 OpenSSH 命令" : "复制 SSH 命令"}
                text={sshCommand(detailsSession.host, detailsSession.commonKeyPath,sshEnvironment?.explicitConfigPath)} />
              <Button
                icon="sliders"
                onClick={() => {
                  setDetailsOpen(false);
                  if (detailsSession.source === "temporary-ssh") { saveTemporaryAsHost(detailsSession); return; }
                  openHost(
                    hosts.find((host) => host.id === detailsSession.host.id) ??
                      detailsSession.host,
                  );
                }}
              >
                {detailsSession.source === "temporary-ssh" ? "保存为主机" : "编辑配置"}
              </Button>
            </div>
          </div>
        ) : (
          <Notice tone="info">原终端会话已关闭。</Notice>
        )}
      </Dialog>

      <Dialog
        ref={hostDialogRef} nativeKind="host" activationKey={hostDialogIntent} nativeSource={`${draft.id}:${draftSource.current.sourceRaw ?? ""}`} nativeBusy={saving} open={hostDialog}
        modal={false} dismissOnOutsidePointer={false}
        onOpenChange={(open) => { if (!savingRef.current && !hostDetailsOpen) setHostDialog(open); }}
        title={removingHost ? "移除主机" : savingTemporary ? "保存为主机" : draft.id ? "编辑主机" : "新建连接"}
        description={removingHost ? (writeConfig ? "核对别名和来源文件后删除此 Host 块。" : "移除此主机的本机记录。SSH 配置中存在的别名仍会显示。") :
          originalConfigTarget ? `沿用原 SSH 配置 ${originalConfigTarget} 的密钥、跳板和主机信任。本机收藏保留本次指定的账户和端口。` : undefined}
        footer={<>
          <ActionButton action="cancel" disabled={saving} onClick={() => setHostDialog(false)} />
          {(!removingHost || !configLocked) && <ActionButton action={removingHost ? "delete" : "save"}
            label={writtenHost || fileRemoved ? "重试本机关联" : removingHost ? writeConfig ? "确认从 SSH 配置删除" : "确认移除本机记录" : creatingOverride ? overrideDiff ? "确认写入覆盖" : "预览配置差异" : "保存连接"}
            loading={saving} type="submit" form="host-form" />}
        </>}
      >
        {hostDialog && <form id="host-form" className="host-form host-editor-form" autoComplete="off" onSubmit={saveHost}>
          {(formError || externalChange) && <Notice tone="danger" title="连接尚未保存">
            <p>{formError || "SSH 配置已在外部更改，草稿已保留。"}</p>
            {(saveConflict || externalChange) && <>
              {latestSource && <p>磁盘中的当前值 · {latestSource.alias} · {latestSource.user}@{latestSource.address}:{latestSource.port} · {(latestSource.localIdentities ?? []).join("，")}</p>}
              {!writtenHost && !fileRemoved && <><Button type="button" size="sm" disabled={saving} onClick={()=>void reloadDraft("merge")}>重新载入合并</Button>
              <Button type="button" size="sm" disabled={saving} onClick={()=>void reloadDraft("overwrite")}>覆盖本次字段</Button></>}
              <Button type="button" size="sm" disabled={saving} onClick={() => void reloadDraft()}>{writtenHost || fileRemoved ? "核对最新本机记录" : "载入最新配置"}</Button>
            </>}
          </Notice>}
          {overrideDiff && <div className="host-editor-diff">
            <p className="ssh-hint">{overrideDiff.path}</p>
            <pre>{overrideDiff.diff}</pre>
            <Button type="button" size="sm" variant="secondary" onClick={() => setOverrideDiff(null)}>继续修改</Button>
          </div>}
          {removingHost ? <p>{draft.name} · {draft.user}@{draft.address}:{draft.port}
            {sourceHost && <> · Host {sourceHost.alias}</>}
          </p> : <fieldset className="host-form-fields" disabled={hostEditorBlocked}>
            <div className="host-editor-pair">
              <TextField label="连接名称" placeholder="例如 mesh-dev" value={draft.name} maxLength={80}
                onChange={event => setDraft({...draft, name:event.target.value})} />
              <Combobox label="分组" value={draft.group || null} allowCustomValue maxLength={100}
                disabled={hostEditorBlocked} placeholder="输入或选择分组" options={hostGroupOptions}
                onValueChange={group => setDraft(current => ({ ...current, group: group ?? "" }))} />
            </div>
            <div className="host-form-address">
              <TextField label="主机地址" placeholder="IP 地址或主机名" value={draft.address} disabled={configLocked || !!savingTemporary || !!originalConfigTarget}
                required={!newConfigHost} maxLength={253} onChange={event => setDraft({...draft,address:event.target.value})} />
              <TextField label="端口" inputMode="numeric" value={draft.port} disabled={configLocked || !!savingTemporary} maxLength={5}
                required={!newConfigHost} placeholder={newConfigHost ? "沿用配置" : undefined}
                onChange={event => setDraft({...draft,port:event.target.value})} />
            </div>
            <div className="host-editor-pair">
              <TextField label="用户名" value={draft.user} disabled={configLocked || !!savingTemporary} maxLength={64}
                required={!newConfigHost} placeholder={newConfigHost ? "沿用 SSH 配置" : undefined}
                onChange={event => setDraft({...draft,user:event.target.value})} />
              {writeConfig && <TextField label="SSH 别名" placeholder={draft.name || "mesh-dev"} value={draft.sshAlias ?? ""}
                disabled={configLocked || creatingOverride || sourceHost?.isOverride} maxLength={253} onChange={event => setDraft({...draft,sshAlias:event.target.value})} />}
              {localAuthentication && <SelectField label="认证方式" value={draft.auth}
                onValueChange={auth => setDraft({...draft,auth:auth as HostDraft["auth"],sshAlias:auth === "default" ? draft.sshAlias : undefined})}
                options={[{value:"default",label:"自动检测 .ssh"},{value:"common",label:"通用密钥"},{value:"dedicated",label:"专用密钥"}]} />}
            </div>
            {localAuthentication && draft.auth === "default" && <TextField label="SSH config 别名（可选）" value={draft.sshAlias ?? ""}
              maxLength={253} onChange={event => setDraft({...draft,sshAlias:event.target.value || undefined})} />}
            {(writeConfig || draft.auth === "dedicated") && <>
              {!!sourceHost?.localIdentities?.length && <SelectField label="编辑块内密钥" disabled={configLocked}
                value={identityIndex === null ? "add" : String(identityIndex)} onValueChange={value => {
                  const index = value === "add" ? null : Number(value);
                  setIdentityIndex(index); setDraft({...draft,keyPath:index === null ? "" : sourceHost.localIdentities![index]});
                }} options={[...sourceHost.localIdentities.map((key,i) => ({value:String(i),label:`${i + 1} · ${key}`})),{value:"add",label:"追加密钥"}]} />}
              <div className="host-editor-key">
                <TextField label={writeConfig ? "IdentityFile 路径" : "专用私钥路径"} value={draft.keyPath} disabled={configLocked}
                  placeholder={newConfigHost ? "沿用 SSH 配置" : "~/.ssh/id_ed25519 或私钥的绝对路径"}
                  onChange={event => setDraft({...draft,keyPath:event.target.value})} />
                {isDesktop() && <Button type="button" disabled={configLocked} variant="secondary" onClick={async () => {
                  try {
                    const path = await nativeWindows.withPicker("host", () => invoke<string | null>("ssh_pick_identity"));
                    if (path) setDraft(current => ({...current,keyPath:writeConfig ? path.replaceAll("%","%%") : path}));
                  } catch(error) {setFormError(String(error));}
                }}>选择私钥文件</Button>}
              </div>
            </>}
            <div className="host-editor-pair">
              <TextField label="备注" value={draft.note} maxLength={200} onChange={event => setDraft({...draft,note:event.target.value})} />
              <TextField label="标签" placeholder="用逗号分隔" value={draft.tagsInput} maxLength={396}
                onChange={event => setDraft({...draft,tagsInput:event.target.value})} />
            </div>
            {writeConfig ? sshRouteEditorView({route:draft.configRoute, alias:(draft.sshAlias||draft.name).trim(), configHosts, hosts,
              disabled:hostFieldsDisabled||configLocked, poolDisabled:hostFieldsDisabled, isJumpHost:!!draft.isJumpHost, jumpDisabled:!!draft.jumpDisabled, references:sourceHost?.referencedBy ?? [],
              onChange:configRoute=>{setDraft(current=>({...current,configRoute}));setOverrideDiff(null);},
              onPoolChange:(isJumpHost,jumpDisabled)=>setDraft(current=>({...current,isJumpHost,jumpDisabled}))})
              :             <div className="host-editor-proxy">
              <SelectField label="SSH 路由" value={draft.route} disabled={hostFieldsDisabled}
                options={[{ value: "config", label: "沿用 SSH 配置" }, { value: "direct", label: "直连" }, { value: "local", label: "强制使用本地 7890" }]}
                onValueChange={route => setDraft(current => ({ ...current, route: route as SshRoute }))} />
              <p className="ssh-hint">直连和本地 SOCKS5 将覆盖 SSH 配置中的代理和跳板。</p>
            </div> }

          </fieldset>}
          {configLocked && <p className="ssh-hint">{sourceHost?.editReason || "此配置由共享规则决定，请在来源文件中修改。"}</p>}
          {removingHost && sourceHost?.isOverride && <p className="ssh-hint">移除此覆盖块后，原共享规则继续生效。</p>}
          {removingHost && writeConfig && sourcePaths.length > 0 && <ul className="host-editor-sources">
            {sourcePaths.map(source => <li key={source}><code>{source}</code></li>)}
          </ul>}
          {writeConfig && <div className="host-editor-actions ssh-sync-actions">
            <Button type="button" size="sm" variant="secondary" disabled={saving||!!writtenHost||!!fileRemoved} onClick={()=>void previewConfigEdit()}>预览同步 Diff</Button>
            {!removingHost && sourceHost && SshEgressCheck({...egress,
              disabled:!isDesktop() || saving || !!writtenHost || externalChange || !configBase.revision,
              dirty:egressDirty,onCheck:()=>void checkSshEgress()})}
            {syncDiffPreview && <section className="host-editor-diff ssh-sync-preview" aria-label="同步 Diff 预览">
              <div className="ssh-sync-preview-heading"><span className="ssh-hint">{syncDiffPreview.path}</span>
                <Button type="button" size="sm" variant="ghost" onClick={()=>setSyncDiffPreview(null)}>收起预览</Button></div>
              <pre>{syncDiffPreview.diff || "配置内容未变化"}</pre>
            </section>}
          </div>}
          {!removingHost ? <div className="host-editor-actions">
            <Button type="button" size="sm" variant="secondary" ref={hostConfigPreviewButton} disabled={hostEditorBlocked || (newConfigHost && !(draft.sshAlias || draft.name).trim())}
              onClick={() => {
                setConfigPreviewOrigin("draft");
                if (!nativeWindows.desktop) setHostDialog(false);
                setConfigPreviewOpen(true);
                setConfigPreviewIntent(n => n + 1);
              }}>{newConfigHost ? "查看现有 SSH 配置" : "SSH 有效配置"}</Button>
            {editingHost && <Button type="button" size="sm" variant="secondary" disabled={hostEditorBlocked} onClick={() => {
              if (nativeWindows.desktop) {
                openHostTool("check", editingHost.id, hostDialogEntry.current);
              } else {
                setPendingHostDiagnostic(editingHost.id); setHostDialog(false);
              }
            }}>主机诊断</Button>}
            {editingHost && <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog"
              ref={nativeWindows.desktop ? undefined : hostPreferencesButton} disabled={hostEditorBlocked}
              onClick={() => { setHostDetails("preferences"); setHostDetailsIntent(n => n + 1); }}>主机编码与命令历史</Button>}
            {configInfoAvailable && <Button type="button" size="sm" variant="secondary" aria-haspopup="dialog"
              disabled={hostEditorBlocked}
              onClick={() => { setHostSourceError(""); setHostDetails("sources"); setHostDetailsIntent(n => n + 1); }}>SSH 配置来源</Button>}
            {localAuthentication && isDesktop() && draft.id && <Button type="button" size="sm" variant="secondary" disabled={hostEditorBlocked} onClick={() => {
              let key = draft.keyPath;
              if (draft.auth === "common") {
                try { key = localStorage.getItem(commonKeyStorageKey) ?? ""; } catch(error) { setFormError(String(error)); return; }
                if (!key) { setFormError("请先设置通用私钥路径，再写入 SSH 配置。"); return; }
              }
              setWriteConfig(true); setConfigBase({revision:sshEnvironment?.configRevision}); setIdentityIndex(null);
              setDraft({...draft,sshAlias:draft.sshAlias ?? draft.name,auth:"default",keyPath:key.replaceAll("%","%%")});
            }}>写入 SSH 配置</Button>}
          </div> : configInfoAvailable && <div className="host-editor-support">
            <Button type="button" size="sm" variant="ghost" icon="chevron" aria-haspopup="dialog"
              onClick={() => { setHostSourceError(""); setHostDetails("sources"); setHostDetailsIntent(n => n + 1); }}>SSH 配置来源</Button>
          </div>}
        </form>}
      </Dialog>

      <Dialog nativeKind="host-support" activationKey={hostDetailsIntent} nativeSource={draft.id} open={hostDetailsOpen}
        onOpenChange={open => { if (!open) setHostDetails(null); }}
        title={hostDetails === "sources" ? "SSH 配置来源" : "主机编码与命令历史"}
        modal={false} dismissOnOutsidePointer={false} footer={<Button variant="secondary" onClick={() => setHostDetails(null)}>关闭</Button>}>
        {hostDetailsOpen && (hostDetails === "sources" ? <div className="host-editor-support-content">
          {hostSourceError && <Notice tone="danger">{hostSourceError}</Notice>}
          {sourcePaths.length > 0 && <ul className="host-editor-sources">
            {sourcePaths.map(source => <li key={source}><code>{source}</code>
              <Button type="button" size="sm" variant="secondary" onClick={async () => {
                setHostSourceError("");
                try { await invoke("ssh_config_open_source", { alias: sourceHost?.alias ?? null, source }); }
                catch (error) { setHostSourceError(String(error)); }
              }}>打开配置文件</Button>
            </li>)}
          </ul>}
          {!!sourceHost?.identityFiles?.length && <div>
            <h3>有效密钥及来源</h3>
            <ol className="host-editor-identities">
              {sourceHost.identityFiles.map(({path,source},i) => <li key={i}><code>{path}</code><span>{source}</span></li>)}
            </ol>
          </div>}
          {configLocked && sourceHost?.canOverride && !removingHost && <div>
            <Button type="button" size="sm" variant="secondary" disabled={hostFieldsDisabled} onClick={() => {
              setCreatingOverride(true);
              setIdentityIndex(null);
              setDraft(current => ({ ...current, keyPath: "" }));
              setHostDetails(null);
            }}>建立单主机覆盖</Button>
          </div>}
        </div> : <div className="host-editor-support-content">{editHostEncoding}{historySetting(editingHost)}</div>)}
      </Dialog>

      <Dialog nativeKind="terminal-settings" activationKey={settingsActivationIntent} nativeBusy={settingsBusy} open={terminalSettingsOpen}
        modal={false} dismissOnOutsidePointer={false}
        onOpenChange={open => { if (!open) closeSettings(); }}
        title="应用设置" size="wide" footer={<div className="settings-dialog-footer">
          <Button variant="ghost" size="sm" disabled={settingsBusy} onClick={() => { setHelpOpen(true); setHelpIntent(n => n + 1); }}>使用帮助</Button>
          <Button variant="secondary" disabled={settingsBusy} onClick={closeSettings}>关闭</Button>
        </div>}>
        {terminalSettingsOpen && <SettingsCenter key={settingsNavigation.request} value={settingsNavigation.page} disabled={enhancements.installationBusy}>
          <div><p className="settings-scope">应用到全部终端</p><form id="terminal-settings-form" className="host-form" onSubmit={saveTerminalSettings}>
          <fieldset className="host-form-fields" disabled={terminalSaving || terminalInitializing}>
          {terminalSettingsError && <Notice tone="danger">{terminalSettingsError}</Notice>}
          <div data-setting-item="preset" tabIndex={-1}>
            <div className="settings-theme-header">
              <strong className="settings-theme-title">界面风格</strong>
              <span className="settings-theme-subtitle">选择偏好的工作台视觉配色</span>
            </div>
            <ThemePicker showModeSwitch={false} value={themePreset} onValueChange={value => setThemePreset(value)} />
          </div>
          <div data-setting-item="theme" tabIndex={-1}><SettingRow label="界面主题"><div className="settings-control"><SelectField
            hideLabel label="界面主题" value={themeMode} onValueChange={value => setTheme(value === "dark" || value === "light" ? value : "system", document.querySelector('.sk-dialog-content[data-state="open"]'))}
            options={[{ value: "system", label: "跟随系统" }, { value: "light", label: "浅色" }, { value: "dark", label: "深色" }]} /></div></SettingRow></div>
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
          <p className="ssh-hint">减少回滚行数会移除超出上限的历史输出。</p>
          {workspaceStorage.message && <Notice tone="warning">工作区保存已暂停，本次设置草稿尚未应用。请处理工作区存储或冲突提示后重试保存。</Notice>}
          {terminalFeedback && <p role="status">{terminalFeedback}</p>}
          <div className="setting-actions"><ActionButton action="save" loading={terminalSaving} label="保存终端设置" type="submit" /></div>
          </fieldset>
        </form></div>
          <div>{sshConfigSyncView({
            hosts,configHosts,onEdit:host=>{setTerminalSettingsOpen(false);openHost(host);},
            onCreate:()=>{setTerminalSettingsOpen(false);openHost();setDraft(current=>({...current,isJumpHost:true}));}})}
          <form id="ssh-settings-form" className="host-form" onSubmit={saveSshSettings}>
          <fieldset className="host-form-fields" disabled={sshSaving}>
          {(settingsError || sshError) && <Notice tone="danger">{settingsError || sshError}</Notice>}
          <div className="ssh-environment">
            <strong>{sshScanning ? "正在检测 SSH 环境…" : sshEnvironment?.available ? "OpenSSH 已就绪" : "SSH 环境待就绪"}</strong>
            <p>{sshEnvironment?.sshDirectory ?? "尚未检测到 .ssh 路径"}</p>
            <p>{sshEnvironment?.message}</p>
            {sshEnvironment?.configPath && <p>{sshEnvironment.configPath}</p>}
            {sshEnvironment?.configMessage && <p>{sshEnvironment.configMessage}</p>}
            <div className="ssh-environment-actions">
              <Button size="sm" icon="refresh" loading={sshScanning} onClick={() => void scanSshEnvironment()}>重新检测</Button>
              {sshEnvironment?.configPath && <Button size="sm" variant="secondary" onClick={() => {
                setSettingsError("");
                void invoke("ssh_config_open_source", { alias: null, source: sshEnvironment.configPath })
                  .catch(error => setSettingsError(String(error)));
              }}>打开 SSH 配置</Button>}
            </div>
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
          <p className="ssh-hint">选择“通用密钥”的主机使用此路径，留空可清除设置。专用密钥在各主机的连接配置中设置。</p>
          {sshFeedback && <p role="status">{sshFeedback}</p>}
          <div className="setting-actions"><ActionButton action="save" loading={sshSaving} label="保存设置" type="submit" /></div>
          </fieldset>
        </form>
          {savedSshPasswordsView}
          </div>
          <div className="settings-backup">
            <section data-setting-item="full-backup">
              <h3>全量备份与恢复 <Badge tone="accent">推荐</Badge></h3>
              <p>换电脑或重装系统时，桌面端可备份全部应用配置、OpenSSH 配置和 <code>known_hosts</code>，不含私钥和密码。</p>
              <div className="setting-actions">
                <Button variant="primary" icon="download" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("full-export")} disabled={settingsBusy}>导出全量备份</Button>
                <Button icon="folder" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("full-import")} disabled={settingsBusy}>恢复全量备份</Button>
              </div>
            </section>
            <section data-setting-item="connection-backup">
              <h3>仅主机资料备份与迁移</h3>
              <p>只迁移主机资料、登录方式和私钥路径，保留本机偏好。</p>
              <div className="setting-actions">
                <Button icon="download" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("export")} disabled={settingsBusy}>导出主机资料</Button>
                <Button icon="folder" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("import")} disabled={settingsBusy}>恢复主机资料</Button>
                <Button icon="file" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("migrate")} disabled={settingsBusy}>从 PuTTY / CSV 迁移</Button>
                <Button icon="refresh" aria-haspopup="dialog" onClick={() => void openBackupFromSettings("webdav")} disabled={settingsBusy}>WebDAV 主机同步</Button>
              </div>
            </section>
          </div>
          {enhancements.view}
          <div><p className="settings-scope">应用到全部录制</p>{recordingPolicy.view}</div>
        </SettingsCenter>}
      </Dialog>

      <Dialog
        nativeKind="replacement" activationKey={replacementIntent} nativeSource={replacementId ?? ""} open={replacementId !== null}
        modal={false} dismissOnOutsidePointer={false}
        onOpenChange={open => { if (!open) setReplacementId(null); }}
        title="更换主机"
        description="保留面板位置，更换连接引用。应用后仍需点击重新连接。"
        footer={<><ActionButton action="cancel" onClick={() => setReplacementId(null)} /><ActionButton action="confirm" label="应用到面板" disabled={!replacementHostId || Boolean(missingHostMessage(replacementHostId))} onClick={replaceHost} /></>}
      >
        {replacementId !== null && <>
          <SelectField label="选择替代主机" value={replacementHostId} onValueChange={setReplacementHostId} options={[{ value: "", label: "请选择主机" }, ...hosts.filter(host => !missingHostMessage(host.id)).map(host => ({ value: host.id, label: `${host.name} · ${host.user}@${host.address}` }))]} />
          {!hosts.length && <p>请先从连接面板添加主机，或重新检测 SSH config。</p>}
        </>}
      </Dialog>

      <Dialog
        nativeKind="reload-workspace" open={reloadWorkspaceOpen}
        onOpenChange={setReloadWorkspaceOpen}
        title="重新读取工作区"
        description="这会关闭本窗口的会话并读取已保存的布局。新布局保持断开，未保存的布局调整将放弃。存档仍异常时保留当前会话。"
        footer={<><ActionButton action="cancel" onClick={() => setReloadWorkspaceOpen(false)} /><ActionButton action="confirm" label="重新读取" onClick={reloadWorkspace} /></>}
      ><p>请确认已保存需要保留的终端内容。</p></Dialog>



      <Dialog
        nativeKind="help" activationKey={helpIntent} nativeSource="terminal-settings" open={helpOpen}
        modal={false} dismissOnOutsidePointer={false}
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
        {helpOpen && <div className="help-content">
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
          <p>打开左下角“应用设置”可搜索字号、配色和录制策略。默认编码在主机编辑器保存。当前会话编码可从终端命令中搜索。</p>
          <details className="help-license-details"><summary>终端增强第三方许可</summary><pre>{terminalThirdPartyNotices}</pre></details>
          <h3>终端快捷键</h3>
          <p>点击顶部“工作台命令”或按 Alt+F10 搜索命令。聚焦主机或标签后，按 Shift+F10 打开操作菜单。广播或触发规则启用时，顶栏可直接停止。</p>
          <p>Ctrl+Shift+F 打开浮动搜索框，Enter / Shift+Enter 查找下一项 / 上一项，Esc 关闭并返回原终端。Ctrl+C 有选择时复制，没有选择时发送中断，Ctrl+Shift+C 复制。右键有选区时复制并清除选区，无选区时粘贴。Ctrl+V、Ctrl+Shift+V 或 Shift+Insert 均可粘贴。命令片段填入后由你按回车执行。</p>
          <p>Ctrl++ / Ctrl+- 调整当前面板字号，Ctrl+0 重置。Ctrl+Shift+E 左右分屏，Ctrl+Shift+O 上下分屏，Ctrl+Shift+W 关闭面板，Ctrl+Shift+R 重连，Ctrl+Tab / Ctrl+Shift+Tab 切换标签，Ctrl+Shift+T 选择主机。编辑表单时保留表单快捷键。</p>
          <p>
            主机资料与密钥路径保存在本机。终端显示远端 Shell 的实际输出，关闭会话或退出应用会断开连接。
          </p>
        </div>}
      </Dialog>
    </div>
  );
}
