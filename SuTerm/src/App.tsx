import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import {
  ActionButton,
  Badge,
  Button,
  Dialog,
  EmptyState,
  IconButton,
  Notice,
  SearchField,
  SegmentedControl,
  SelectField,
  TextField,
  ThemeProvider,
  ThemeToggle,
  Tooltip,
  TooltipProvider,
  ToastProvider,
  useToast,
} from "@mono-ui/core";
import {
  Command,
  Plus,
  FolderOpen,
  Server,
  Terminal,
  Unplug,
} from "lucide-react";
import { TerminalPane } from "./TerminalPane";
import { HostCard } from "./HostCard";
import { WindowTheme } from "./WindowTheme";
import { hostStorageKey, sshCommand, type Host } from "./hosts";
import {
  commitHost,
  parseHostStorage,
  readHostStorage,
  repairHostStorage,
  type HostMutation,
} from "./host-storage";

interface Session {
  id: string;
  host: Host;
  connected: boolean;
  path: string;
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
}

const blankHost: HostDraft = {
  id: "",
  name: "",
  address: "",
  port: "22",
  user: "root",
  group: "开发环境",
  note: "",
};
const snippets = [
  { name: "查看目录", command: "ls -la", description: "列出当前目录文件" },
  { name: "系统信息", command: "uname -a", description: "查看系统与内核" },
  { name: "节点状态", command: "status", description: "查看模拟节点状态" },
];

function newSession(host: Host, existing: readonly Session[] = []): Session {
  const number =
    Math.max(
      0,
      ...existing
        .filter((session) => session.host.id === host.id)
        .map((session) => session.number),
    ) + 1;
  return {
    id: crypto.randomUUID(),
    host: { ...host },
    connected: true,
    path: "~/projects",
    number,
  };
}

export function App() {
  return (
    <ThemeProvider>
      <TooltipProvider>
        <ToastProvider duration={3200}>
          <WindowTheme />
          <Workbench />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}

function Workbench() {
  const [hostStorage, setHostStorage] = useState(() => readHostStorage());
  const hosts = hostStorage.hosts;
  const [sessions, setSessions] = useState<Session[]>(() =>
    hosts
      .filter((host, index) => index === 0 || host.id === "gpu-node")
      .map((host) => newSession(host)),
  );
  const [activeId, setActiveId] = useState<string | null>(
    () => sessions[0]?.id ?? null,
  );
  const [splitId, setSplitId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"hosts" | "terminal">("hosts");
  const [groupFilter, setGroupFilter] = useState<string | null>(null);
  const [commandsOpen, setCommandsOpen] = useState(false);
  const commandsTrigger = useRef<HTMLButtonElement>(null);
  const commandPanel = useRef<HTMLElement>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [recentOnly, setRecentOnly] = useState(false);
  const [hostDialog, setHostDialog] = useState(false);
  const [draft, setDraft] = useState<HostDraft>(blankHost);
  const [formError, setFormError] = useState("");
  const [saveConflict, setSaveConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const draftSource = useRef<Pick<HostMutation, "base" | "sourceRaw">>({
    base: null,
    sourceRaw: null,
  });
  const [connectionError, setConnectionError] = useState("");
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
  const [inputRequest, setInputRequest] = useState<{
    sessionId: string;
    id: string;
    text: string;
  } | null>(null);
  const sessionButtons = useRef(new Map<string, HTMLButtonElement>());
  const emptySessionAction = useRef<HTMLButtonElement>(null);
  const hostSearch = useRef<HTMLDivElement>(null);
  const active = sessions.find((session) => session.id === activeId) ?? null;
  const connectedCount = sessions.filter((session) => session.connected).length;
  const groups = Array.from(new Set(hosts.map((host) => host.group)));
  const visibleHosts = hosts.filter((host) => {
    const matches = `${host.name} ${host.address} ${host.user} ${host.note}`
      .toLowerCase()
      .includes(search.toLowerCase().trim());
    return (
      matches &&
      (groupFilter === null || host.group === groupFilter) &&
      (!recentOnly || sessions.some((session) => session.host.id === host.id))
    );
  });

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
    if (!commandsOpen) return;
    const keepTerminalVisible = () => {
      // The CSS breakpoint can turn the adjacent panel into an overlay while
      // xterm still owns keyboard input. Keep panel controls usable if they own focus.
      if (document.activeElement?.closest(".terminal-emulator")) closeOverlayCommands();
    };
    window.addEventListener("resize", keepTerminalVisible);
    return () => window.removeEventListener("resize", keepTerminalVisible);
  }, [commandsOpen]);

  function latestHost(id: string): Host | null {
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const host = snapshot.hosts.find((item) => item.id === id);
    if (!host) {
      setConnectionError(snapshot.message || "此主机配置已被删除，请从主机页选择其他连接。");
      return null;
    }
    setConnectionError("");
    return host;
  }

  function connect(host: Host) {
    const latest = latestHost(host.id);
    if (!latest) return;
    const session = newSession(latest, sessions);
    setSessions((current) => [...current, session]);
    setActiveId(session.id);
    setView("terminal");
  }

  function selectSession(id: string) {
    // Selecting the secondary pane keeps both visible and makes it the primary.
    if (id === splitId) setSplitId(activeId);
    setActiveId(id);
    setView("terminal");
  }

  function closeSession(id: string) {
    const index = sessions.findIndex((session) => session.id === id);
    const remaining = sessions.filter((session) => session.id !== id);
    const nextId =
      id === activeId
        ? (remaining[Math.min(index, remaining.length - 1)]?.id ?? null)
        : activeId;
    setSessions(remaining);
    setActiveId(nextId);
    if (id === splitId || splitId === nextId) setSplitId(null);
    requestAnimationFrame(() => {
      if (nextId) sessionButtons.current.get(nextId)?.focus();
      else emptySessionAction.current?.focus();
    });
  }

  function chooseHost() {
    setView("hosts");
    setGroupFilter(null);
    setSearch("");
    setRecentOnly(false);
    requestAnimationFrame(() => {
      hostSearch.current?.querySelector<HTMLInputElement>("input")?.focus();
    });
  }

  function toggleSplit() {
    setCommandsOpen(false);
    if (splitId) {
      setSplitId(null);
      return;
    }
    const candidate = sessions.find((session) => session.id !== activeId);
    if (candidate) {
      setSplitId(candidate.id);
    } else if (active) {
      const latest = latestHost(active.host.id);
      if (!latest) return;
      const session = newSession(latest, sessions);
      setSessions((current) => [...current, session]);
      setSplitId(session.id);
    }
  }

  function openHost(host?: Host) {
    const snapshot = readHostStorage();
    setHostStorage(snapshot);
    const latest = host ? snapshot.hosts.find((item) => item.id === host.id) : null;
    if (host && !latest) {
      setConnectionError(snapshot.message || "此主机配置已被删除，请从主机页选择其他连接。");
      return;
    }
    draftSource.current = { base: latest ? { ...latest } : null, sourceRaw: snapshot.raw };
    setDraft(latest ? { ...latest, port: String(latest.port) } : { ...blankHost });
    setFormError("");
    setSaveConflict(false);
    setConnectionError("");
    setHostDialog(true);
  }

  async function saveHost(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) return;
    const port = Number(draft.port);
    if (!draft.name.trim() || !draft.address.trim() || !draft.user.trim()) {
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
    if (
      /\s|[\u0000-\u001f\u007f]/u.test(draft.address + draft.user) ||
      draft.address.startsWith("-") ||
      draft.user.startsWith("-")
    ) {
      setFormError("主机地址和用户名不能包含空白、控制字符或以短横线开头。");
      return;
    }
    const host: Host = {
      ...draft,
      id: draft.id || crypto.randomUUID(),
      name: draft.name.trim(),
      address: draft.address.trim(),
      user: draft.user.trim(),
      note: draft.note.trim(),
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
    setDraft({ ...latest, port: String(latest.port) });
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
    if (repairingRef.current) return;
    const requestId = ++repairReadId.current;
    setRepairDraft(null);
    setRepairReading("");
    if (!file || hostStorage.status !== "invalid" || hostStorage.raw === null) return;
    const sourceRaw = hostStorage.raw;
    setRepairError("");
    setRepairReading(file.name);
    try {
      const raw = await file.text();
      if (requestId !== repairReadId.current) return;
      const candidate = parseHostStorage(raw);
      if (candidate.status !== "ready") {
        setRepairError("修复文件不是有效的主机列表，原始存档未改动。");
        return;
      }
      setRepairDraft({
        raw,
        sourceRaw,
        fileName: file.name,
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

  async function copyConnection() {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(sshCommand(active.host));
      toast("SSH 命令已复制", { tone: "positive" });
    } catch {
      toast("复制未完成，可从连接信息中选中并复制 SSH 命令。");
    }
  }

  function setConnected(connected: boolean) {
    if (!active) return;
    if (connected) {
      reconnect(active);
      return;
    }
    setSessions((current) =>
      current.map((session) =>
        session.id === active.id ? { ...session, connected } : session,
      ),
    );
  }

  function reconnect(session: Session) {
    const host = latestHost(session.host.id);
    if (!host) return;
    setSessions((current) =>
      current.map((item) => item.id === session.id
        ? { ...item, host: { ...host }, connected: true, path: "~/projects" }
        : item),
    );
    selectSession(session.id);
  }

  function closeOverlayCommands() {
    if (commandPanel.current && getComputedStyle(commandPanel.current).position === "absolute") {
      setCommandsOpen(false);
    }
  }

  function fillCommand(command: string) {
    if (!active?.connected) return;
    // The narrow layout overlays the terminal; expose it before handing off focus.
    closeOverlayCommands();
    setView("terminal");
    setInputRequest({
      sessionId: active.id,
      id: crypto.randomUUID(),
      text: command,
    });
  }

  return (
    <div className="workbench">
      <a className="skip-link" href="#workspace-main">
        跳到工作区
      </a>
      <aside className="workspace-sidebar" aria-label="工作区导航">
        <div className="app-brand">
          <span className="brand-mark">
            <Terminal size={18} strokeWidth={1.8} aria-hidden="true" />
          </span>
          <strong>SuTerm</strong>
        </div>
        <div className="workspace-identity">
          <span>
            <FolderOpen size={18} aria-hidden="true" />
          </span>
          <div>
            <strong>本地工作区</strong>
            <small>默认工作区</small>
          </div>
          <span className="workspace-indicator" title="本地配置" />
        </div>
        <nav className="primary-navigation" aria-label="主要导航">
          <div
            className="sidebar-navigation-row"
            data-active={view === "hosts" || undefined}
          >
            <Button
              variant="ghost"
              size="sm"
              fullWidth
              aria-current={view === "hosts" ? "page" : undefined}
              onClick={() => {
                setView("hosts");
                setGroupFilter(null);
              }}
            >
              <span className="navigation-label">
                <Server size={16} aria-hidden="true" />
                <span>主机连接</span>
              </span>
            </Button>
          </div>
          <div
            className="sidebar-navigation-row"
            data-active={view === "terminal" || undefined}
          >
            <Button
              variant="ghost"
              size="sm"
              fullWidth
              aria-current={view === "terminal" ? "page" : undefined}
              onClick={() => setView("terminal")}
            >
              <span className="navigation-label">
                <Terminal size={16} aria-hidden="true" />
                <span>终端</span>
              </span>
            </Button>
          </div>
        </nav>
        <div className="sidebar-section-label group-section-label">
          主机分组
        </div>
        <nav className="group-navigation" aria-label="主机分组">
          {groups.map((group) => (
            <div
              className="sidebar-navigation-row"
              data-active={
                (view === "hosts" && groupFilter === group) || undefined
              }
              key={group}
            >
              <Button
                variant="ghost"
                size="sm"
                fullWidth
                onClick={() => {
                  setView("hosts");
                  setGroupFilter(group);
                  setSearch("");
                }}
                aria-pressed={view === "hosts" && groupFilter === group}
              >
                <span className="navigation-label">
                  <FolderOpen size={15} aria-hidden="true" />
                  <span>{group}</span>
                  <small>
                    {hosts.filter((host) => host.group === group).length}
                  </small>
                </span>
              </Button>
            </div>
          ))}
        </nav>
        <div className="sidebar-session-section">
          <div className="sidebar-section-label">
            <span>会话</span>
            <span>{sessions.length}</span>
          </div>
          <nav className="sidebar-sessions" aria-label="已打开的会话">
            {sessions.map((session) => (
              <div
                className="sidebar-session"
                data-active={
                  (view === "terminal" && session.id === activeId) || undefined
                }
                key={session.id}
              >
                <Button
                  variant="ghost"
                  size="sm"
                  fullWidth
                  aria-label={`进入 ${session.host.name} 会话 ${session.number}`}
                  onClick={() => selectSession(session.id)}
                >
                  <span className="navigation-label">
                    <span
                      className="session-dot"
                      data-connected={session.connected}
                    />
                    <span>{session.host.name}</span>
                    <small>
                      {session.number > 1 ? `· ${session.number}` : ""}
                    </small>
                  </span>
                </Button>
              </div>
            ))}
          </nav>
          {!sessions.length && (
            <p className="sidebar-session-empty">从主机页打开一个终端</p>
          )}
        </div>
        <footer className="sidebar-footer">
          <span className="profile-avatar">S</span>
          <div>
            <strong>本地模式</strong>
            <span>SuTerm · 0.1</span>
          </div>
          <Tooltip content="使用帮助">
            <IconButton
              icon="info"
              label="使用帮助"
              size="sm"
              onClick={() => setHelpOpen(true)}
            />
          </Tooltip>
        </footer>
      </aside>

      <div className="workspace-content">
        <header className="workspace-topbar">
          <div className="workspace-location">
            <FolderOpen size={15} aria-hidden="true" />
            <span>本地工作区</span>
            <span className="location-divider">/</span>
            <strong>{view === "hosts" ? "主机连接" : "终端"}</strong>
          </div>
          <div className="workspace-topbar-actions">
            <Badge>演示环境</Badge>
            <span className="topbar-divider" />
            <ThemeToggle />
          </div>
        </header>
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
                  <Button size="sm" disabled={repairing} onClick={() => repairInput.current?.click()}>导入修复存档</Button>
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
          {view === "hosts" && (
            <section className="hosts-page" aria-label="主机连接">
              <header className="page-heading">
                <div>
                  <div className="page-eyebrow">CONNECTIONS</div>
                  <h1>{groupFilter ?? "主机连接"}</h1>
                  <p>选择主机，打开终端开始工作。</p>
                </div>
                <ActionButton
                  action="create"
                  label="新建连接"
                  onClick={() => openHost()}
                />
              </header>
              <div className="host-toolbar">
                <div className="host-search" ref={hostSearch}>
                  <SearchField
                    label="搜索主机"
                    placeholder="搜索主机名称、地址或备注…"
                    value={search}
                    onValueChange={setSearch}
                  />
                </div>
                <SegmentedControl
                  label="筛选主机"
                  value={recentOnly ? "opened" : "all"}
                  onValueChange={(value) => setRecentOnly(value === "opened")}
                  options={[
                    { value: "all", label: "全部主机" },
                    { value: "opened", label: "已打开" },
                  ]}
                />
              </div>
              <div className="host-results-heading">
                <span>
                  {groupFilter ?? "全部主机"}
                  <small>{visibleHosts.length}</small>
                </span>
                <span>{hostStorage.status === "missing" ? "示例配置 · 保存后写入本机" : hostStorage.message ? "配置暂不可用" : "配置保存在本机"}</span>
              </div>
              <div className="host-grid">
                {visibleHosts.map((host) => (
                  <HostCard
                    host={host}
                    key={host.id}
                    opened={sessions.some(
                      (session) => session.host.id === host.id,
                    )}
                    onConnect={() => connect(host)}
                    onEdit={() => openHost(host)}
                  />
                ))}
                {!search && !recentOnly && (
                  <article className="new-host-card">
                    <span className="new-host-symbol">
                      <Plus size={24} aria-hidden="true" />
                    </span>
                    <h2>添加一台主机</h2>
                    <p>保存连接配置，随时打开终端。</p>
                    <ActionButton
                      action="create"
                      label="添加主机"
                      emphasis="subtle"
                      size="sm"
                      onClick={() => openHost()}
                    />
                  </article>
                )}
              </div>
              {!visibleHosts.length && (search || recentOnly) && (
                <EmptyState
                  title="没有匹配的主机"
                  description="试试其他关键词，或切换到全部主机。"
                />
              )}
              <footer className="hosts-page-footer">
                <span>
                  <span className="connection-dot" data-connected={connectedCount > 0} />
                  {sessions.length} 个演示会话已打开 · {connectedCount} 个已连接
                </span>
                <span>所有连接与命令输出均为模拟数据</span>
              </footer>
            </section>
          )}

          <section
            className="terminal-page"
            hidden={view !== "terminal"}
            aria-label="终端工作区"
          >
            <header className="terminal-page-heading">
              <div className="terminal-page-copy">
                <div className="terminal-title">
                  <h1 title={active?.host.name}>{active?.host.name ?? "终端"}</h1>
                  {active && (
                    <Badge tone={active.connected ? "positive" : "neutral"}>
                      {active.connected ? "演示连接" : "已断开"}
                    </Badge>
                  )}
                </div>
                <p>
                  {active
                    ? `${active.host.user}@${active.host.address} · ${active.host.note || "SSH 会话"}`
                    : "从主机连接页打开一个终端"}
                </p>
              </div>
              <div className="terminal-page-actions">
                <Button
                  ref={commandsTrigger}
                  icon="code"
                  size="sm"
                  variant="ghost"
                  disabled={!active}
                  aria-expanded={commandsOpen}
                  onClick={() => setCommandsOpen((value) => !value)}
                >
                  命令片段
                </Button>
                <Button
                  icon="layout"
                  size="sm"
                  disabled={!active}
                  aria-pressed={Boolean(splitId)}
                  onClick={toggleSplit}
                >
                  {splitId ? "退出分屏" : "左右分屏"}
                </Button>
                <Tooltip content="连接信息">
                  <IconButton
                    icon="sliders"
                    label="连接信息"
                    disabled={!active}
                    size="sm"
                    onClick={() => setDetailsOpen(true)}
                  />
                </Tooltip>
              </div>
            </header>
            <section
              className="terminal-workspace"
              aria-label="终端会话"
              data-theme="dark"
            >
              <div className="session-bar">
                <nav className="session-tabs" aria-label="切换终端会话">
                  {sessions.map((session) => (
                    <div
                      className="session-tab"
                      data-active={session.id === activeId || undefined}
                      key={session.id}
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-pressed={session.id === activeId}
                        aria-label={`切换到 ${session.host.name} 会话 ${session.number}`}
                        ref={(node) => {
                          if (node)
                            sessionButtons.current.set(session.id, node);
                          else sessionButtons.current.delete(session.id);
                        }}
                        onClick={() => selectSession(session.id)}
                      >
                        <span className="session-tab-label">
                          <Terminal size={13} aria-hidden="true" />
                          <span className="session-tab-name">{session.host.name}</span>
                          {session.number > 1 && (
                            <small className="session-number">
                              · {session.number}
                            </small>
                          )}
                        </span>
                      </Button>
                      <IconButton
                        icon="close"
                        size="sm"
                        label={`关闭 ${session.host.name} 会话 ${session.number}`}
                        onClick={() => closeSession(session.id)}
                      />
                    </div>
                  ))}
                </nav>
                <Tooltip content={active ? "打开新的演示会话" : "选择主机打开演示会话"}>
                  <IconButton
                    icon="plus"
                    label={active ? "打开新的演示会话" : "选择主机打开演示会话"}
                    size="sm"
                    onClick={() => (active ? connect(active.host) : chooseHost())}
                  />
                </Tooltip>
                <div className="terminal-bar-end">
                  <span>SSH</span>
                  <Tooltip content="复制 SSH 命令">
                    <IconButton
                      icon="copy"
                      label="复制 SSH 命令"
                      disabled={!active}
                      size="sm"
                      onClick={copyConnection}
                    />
                  </Tooltip>
                </div>
              </div>
              <div className="terminal-content">
                <div className="terminal-stage" data-split={Boolean(splitId)}>
                  {sessions.map((session) => {
                    const visible =
                      view === "terminal" &&
                      (session.id === activeId || session.id === splitId);
                    return (
                      <section
                        className="session-pane"
                        data-primary={session.id === activeId}
                        hidden={
                          session.id !== activeId && session.id !== splitId
                        }
                        key={session.id}
                        aria-label={`${session.host.name} 终端面板`}
                      >
                        {splitId && (
                          <div className="pane-heading">
                            <span>
                              {session.host.user}@{session.host.name}
                            </span>
                            <span>
                              {session.id === activeId
                                ? "当前终端"
                                : "分屏终端"}
                            </span>
                          </div>
                        )}
                        <TerminalPane
                          sessionId={session.id}
                          host={session.host}
                          visible={visible}
                          connected={session.connected}
                          onFocus={() => {
                            closeOverlayCommands();
                            selectSession(session.id);
                          }}
                          onPathChange={(path) =>
                            setSessions((current) =>
                              current.map((item) =>
                                item.id === session.id
                                  ? { ...item, path }
                                  : item,
                              ),
                            )
                          }
                          inputRequest={
                            inputRequest?.sessionId === session.id
                              ? inputRequest
                              : undefined
                          }
                        />
                        {!session.connected && (
                          <div className="disconnected-overlay">
                            <Unplug size={24} aria-hidden="true" />
                            <strong>演示会话已断开</strong>
                            <Button
                              size="sm"
                              icon="refresh"
                              onClick={() => reconnect(session)}
                            >
                              重新连接
                            </Button>
                          </div>
                        )}
                      </section>
                    );
                  })}
                  {!active && (
                    <div className="terminal-empty">
                      <EmptyState
                        title="打开一个终端"
                        description="前往主机连接页，选择你要使用的主机。"
                        action={
                          <Button
                            ref={emptySessionAction}
                            onClick={chooseHost}
                            icon="monitor"
                          >
                            选择主机
                          </Button>
                        }
                      />
                    </div>
                  )}
                </div>
                {commandsOpen && (
                  <aside ref={commandPanel} className="command-panel" aria-label="命令片段">
                    <header>
                      <span>
                        <Command size={15} aria-hidden="true" />
                        命令片段
                      </span>
                      <IconButton
                        icon="close"
                        label="关闭命令面板"
                        size="sm"
                        onClick={() => {
                          setCommandsOpen(false);
                          commandsTrigger.current?.focus();
                        }}
                      />
                    </header>
                    <p>点击填入当前终端，回车执行。</p>
                    {snippets.map((snippet) => (
                      <div className="command-item" key={snippet.command}>
                        <strong>{snippet.name}</strong>
                        <p>{snippet.description}</p>
                        <Button
                          size="sm"
                          variant="secondary"
                          disabled={!active?.connected}
                          aria-label={`填入命令 ${snippet.command}`}
                          onClick={() => fillCommand(snippet.command)}
                        >
                          <code>{snippet.command}</code>
                        </Button>
                      </div>
                    ))}
                    <Button
                      icon="info"
                      size="sm"
                      disabled={!active?.connected}
                      onClick={() => fillCommand("help")}
                    >
                      查看全部演示命令
                    </Button>
                  </aside>
                )}
              </div>
              <footer className="terminal-statusbar">
                <div className="session-status">
                  <span
                    className="connection-dot"
                    data-connected={Boolean(active?.connected)}
                  />
                  <span>
                    {active
                      ? `${active.host.user}@${active.host.address}:${active.host.port}`
                      : "等待连接"}
                  </span>
                  <span className="status-divider" />
                  <span>{active?.path ?? "本地工作区"}</span>
                </div>
                <span className="demo-status">模拟终端</span>
              </footer>
            </section>
          </section>
        </main>
      </div>
      <input
        ref={repairInput}
        type="file"
        accept=".json,application/json"
        hidden
        aria-label="导入修复存档"
        onChange={readRepairFile}
      />
      <Dialog
        open={repairDraft !== null}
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
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        title="连接信息"
        description={
          active ? `${active.host.user}@${active.host.address}` : "当前会话资料"
        }
        placement="side"
        footer={
          <>
            <ActionButton
              action="cancel"
              label="关闭"
              onClick={() => setDetailsOpen(false)}
            />
            {active && (
              <Button
                icon={active.connected ? "pause" : "refresh"}
                onClick={() => setConnected(!active.connected)}
              >
                {active.connected ? "断开连接" : "重新连接"}
              </Button>
            )}
          </>
        }
      >
        {active && (
          <div className="connection-panel">
            <div className="connection-summary">
              <span className="server-symbol">
                <Server size={23} aria-hidden="true" />
              </span>
              <div>
                <h2>{active.host.name}</h2>
                <p>{active.host.note || "自定义主机"}</p>
              </div>
              <Badge tone={active.connected ? "positive" : "neutral"}>
                {active.connected ? "演示连接" : "已断开"}
              </Badge>
            </div>
            <dl className="connection-details">
              <div>
                <dt>主机地址</dt>
                <dd>{active.host.address}</dd>
              </div>
              <div>
                <dt>端口</dt>
                <dd>{active.host.port}</dd>
              </div>
              <div>
                <dt>用户名</dt>
                <dd>{active.host.user}</dd>
              </div>
              <div>
                <dt>分组</dt>
                <dd>{active.host.group}</dd>
              </div>
              <div>
                <dt>当前目录</dt>
                <dd>{active.path}</dd>
              </div>
            </dl>
            <div className="connection-command">
              <span>SSH 命令 · PowerShell</span>
              <code>{sshCommand(active.host)}</code>
            </div>
            <div className="connection-buttons">
              <ActionButton
                action="copy"
                label="复制 SSH 命令"
                onClick={copyConnection}
              />
              <Button
                icon="sliders"
                onClick={() => {
                  setDetailsOpen(false);
                  openHost(
                    hosts.find((host) => host.id === active.host.id) ??
                      active.host,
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
        open={hostDialog}
        onOpenChange={(open) => { if (!savingRef.current) setHostDialog(open); }}
        title={draft.id ? "编辑连接" : "新建连接"}
        description="保存主机资料，打开交互式演示终端。连接配置仅存储在本机。"
        footer={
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
            <TextField
              label="连接名称"
              placeholder="例如 mesh-dev"
              value={draft.name}
              maxLength={80}
              autoFocus
              required
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
            />
            <div className="host-form-address">
              <TextField
                label="主机地址"
                placeholder="IP 地址或主机名"
                value={draft.address}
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
                options={["开发环境", "计算节点", "其他"].map((group) => ({
                  value: group,
                  label: group,
                }))}
              />
            </div>
            <TextField
              label="备注"
              placeholder="这台主机用来做什么"
              value={draft.note}
              maxLength={200}
              onChange={(event) =>
                setDraft({ ...draft, note: event.target.value })
              }
            />
            <div className="form-note">
              <Terminal size={15} aria-hidden="true" />
              <span>当前使用模拟连接，可以先用示例资料体验。</span>
            </div>
          </fieldset>
        </form>
      </Dialog>

      <Dialog
        open={helpOpen}
        onOpenChange={setHelpOpen}
        title="SuTerm 交互预览"
        description="体验一张以 SSH 终端为中心的工作台。"
        footer={
          <ActionButton
            action="confirm"
            label="开始体验"
            onClick={() => setHelpOpen(false)}
          />
        }
      >
        <div className="help-content">
          <Notice tone="info">
            当前为模拟终端，主机、文件与命令输出均为演示数据。
          </Notice>
          <h3>可以这样试试</h3>
          <ol>
            <li>在主机连接页选择主机，打开新的终端。</li>
            <li>
              输入 <code>help</code>、<code>ls</code>、<code>pwd</code> 或{" "}
              <code>cat README.md</code>。
            </li>
            <li>点击终端右上角的分屏按钮，同时查看两个会话。</li>
            <li>打开命令片段填入命令，或从连接信息编辑主机配置。</li>
          </ol>
          <p>
            主机资料会保存在本机。终端内容与会话布局保留在当前窗口，真实
            SSH、认证和文件传输将在后续版本接入。
          </p>
        </div>
      </Dialog>
    </div>
  );
}
