import { useEffect, useId, useMemo, useState, type Ref } from "react";
import {
  ActionButton,
  Button,
  EmptyState,
  IconButton,
  Popover,
  SearchField,
  SelectField,
  TabBar,
} from "@mono-ui/core";
import { HostRow, type HostRowSession } from "./HostRow";
import { ChevronDown, ChevronRight } from "lucide-react";
import { hostGroupMatches, hostGroupPath, hostRowQualifiers, type Host } from "./hosts";
import { formatQuickTarget, resolveQuickConnection, type QuickSshTarget } from "./quick-connection";
import { isDesktop, type SshEnvironment } from "./ssh";
import "./ConnectionPanel.css";
import "./scrollbars.css";

interface ConnectionPanelProps {
  open: boolean;
  hosts: readonly Host[];
  visibleHosts: readonly Host[];
  disambiguators: ReadonlyMap<string, string>;
  savedIds: ReadonlySet<string>;
  hostSessions: ReadonlyMap<string, HostRowSession>;
  onSelectSession: (id: string) => void;
  currentHostId: string;
  search: string;
  onSearchChange: (value: string) => void;
  searchRef?: Ref<HTMLDivElement>;
  onSearchFocus: () => void;
  groupFilter: string | null;
  onGroupChange: (value: string | null) => void;
  recentOnly: boolean;
  recentIds: readonly string[];
  onRecentChange: (value: boolean) => void;
  openedOnly: boolean;
  onOpenedChange: (value: boolean) => void;
  sshEnvironment: SshEnvironment | null;
  sshScanning: boolean;
  sshError: string;
  onScan: () => void;
  sessionCount: number;
  activeSessionCount: number;
  onConnect: (host: Host) => void;
  onTemporaryConnect: (target: QuickSshTarget) => void;
  choosingSplitHost?: boolean;
  onCancelSplitHost: () => void;
  onEdit: (host: Host, entry: HTMLElement | null, intent?: "remove") => void;
  onCreate: () => void;
  onBackup: () => void;
}

interface HostGroup {
  key: string;
  name: string;
  count: number;
  hosts: Host[];
  children: Map<string, HostGroup>;
}

const noCollapsedGroups: ReadonlySet<string> = new Set();
const hostSortPreferenceKey = "suterm.host-sort.v1";
const hostSortOptions = [
  { value: "name-asc", label: "名称升序" },
  { value: "name-desc", label: "名称降序" },
  { value: "original", label: "原始顺序" },
] as const;
type HostSortOrder = typeof hostSortOptions[number]["value"];
const hostNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "accent" });

function readHostSortOrder(): HostSortOrder {
  try {
    const saved = localStorage.getItem(hostSortPreferenceKey);
    return hostSortOptions.find(option => option.value === saved)?.value ?? "name-asc";
  } catch {
    return "name-asc";
  }
}

function groupHosts(hosts: readonly Host[], sortOrder: HostSortOrder = "original") {
  const groups = new Map<string, HostGroup>();
  for (const host of hosts) {
    let children = groups;
    let key = "";
    let leaf: HostGroup | undefined;
    for (const name of hostGroupPath(host.group).split("/")) {
      key = key ? key + "/" + name : name;
      let group = children.get(name);
      if (!group) {
        group = { key, name, count: 0, hosts: [], children: new Map() };
        children.set(name, group);
      }
      group.count++;
      children = group.children;
      leaf = group;
    }
    leaf?.hosts.push(host);
  }
  if (sortOrder !== "original") {
    const direction = sortOrder === "name-asc" ? 1 : -1;
    function sortRows(groups: Iterable<HostGroup>) {
      for (const group of groups) {
        group.hosts.sort((first, second) => direction * hostNameCollator.compare(first.name, second.name));
        sortRows(group.children.values());
      }
    }
    sortRows(groups.values());
  }
  return groups;
}

function allGroupPaths(groups: Iterable<HostGroup>): string[] {
  return [...groups].flatMap(group => [group.key, ...allGroupPaths(group.children.values())]);
}

function groupLabel(path: string) { return path.split("/").join(" / "); }

function HostGroupRows({ group, depth = 0, collapsed, toggle, renderHost }: {
  group: HostGroup;
  depth?: number;
  collapsed: ReadonlySet<string>;
  toggle: (key: string) => void;
  renderHost: (host: Host) => React.ReactNode;
}) {
  const listId = useId();
  const expanded = !collapsed.has(group.key);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <li className="connection-host-group">
    <div className="connection-group-heading" style={{ marginInlineStart: Math.min(depth, 3) * 10 }}>
      <Button variant="ghost" size="sm" fullWidth aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
        onClick={() => toggle(group.key)}>
        <span className="connection-group-label">
          <Chevron size={13} aria-hidden="true" /><span>{group.name}</span><small aria-hidden="true">{group.count}</small>
        </span>
      </Button>
    </div>
    {expanded && <ul className="connection-host-list" id={listId}>
      {group.hosts.map(renderHost)}
      {[...group.children.values()].map(child => <HostGroupRows key={child.key} group={child} depth={depth + 1}
        collapsed={collapsed} toggle={toggle} renderHost={renderHost} />)}
    </ul>}
  </li>;
}

export function ConnectionPanel({
  open,
  hosts,
  visibleHosts,
  disambiguators,
  savedIds,
  hostSessions,
  onSelectSession,
  currentHostId,
  search,
  onSearchChange,
  searchRef,
  onSearchFocus,
  groupFilter,
  onGroupChange,
  recentOnly,
  recentIds,
  onRecentChange,
  openedOnly,
  onOpenedChange,
  sshEnvironment,
  sshScanning,
  sshError,
  onScan,
  sessionCount,
  activeSessionCount,
  onConnect,
  onTemporaryConnect,
  choosingSplitHost = false,
  onCancelSplitHost,
  onEdit,
  onCreate,
  onBackup,
}: ConnectionPanelProps) {
  const [groupOpen, setGroupOpen] = useState(false);
  const [sortOrder, setSortOrder] = useState(readHostSortOrder);
  const [submittedQuery, setSubmittedQuery] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(noCollapsedGroups);
  const [filteredCollapse, setFilteredCollapse] = useState<{ key: string; collapsed: ReadonlySet<string> }>();
  const quick = useMemo(() => resolveQuickConnection(search, hosts), [search, hosts]);
  const exactHosts = quick.kind === "ambiguous" ? quick.hosts : quick.kind === "existing" ? [quick.host] : [];
  const exactInScope = exactHosts.filter(host => hostGroupMatches(host.group, groupFilter)
    && (!openedOnly || hostSessions.has(host.id)) && (!recentOnly || recentIds.includes(host.id)));
  const listedHosts = exactInScope.length && !visibleHosts.length ? exactInScope : visibleHosts;
  const qualifiers = useMemo(() => hostRowQualifiers(hosts, disambiguators), [hosts, disambiguators]);
  const groups = useMemo(() => allGroupPaths(groupHosts(hosts).values()), [hosts]);
  const discoveredCount = useMemo(() => hosts.filter(host => !savedIds.has(host.id)).length, [hosts, savedIds]);
  const selectedGroup = groupFilter === null ? null : hostGroupPath(groupFilter);
  const missingGroup = selectedGroup !== null && !groups.includes(selectedGroup);
  const groupOptions = [
    { value: "all", label: "全部分组" },
    ...groups.map(group => ({ value: `group:${group}`, label: groupLabel(group) })),
    ...(missingGroup ? [{ value: `group:${selectedGroup}`, label: `${groupLabel(selectedGroup)}（已不存在）`, disabled: true }] : []),
  ];
  const filtering = search.trim() !== "" || groupFilter !== null || recentOnly || openedOnly;
  const filterKey = JSON.stringify([search, groupFilter, openedOnly]);
  const shownCollapsed = !filtering ? collapsed
    : filteredCollapse?.key === filterKey ? filteredCollapse.collapsed : noCollapsedGroups;
  const hostGroups = useMemo(() => recentOnly ? [] : [...groupHosts(listedHosts, sortOrder).values()], [listedHosts, recentOnly, sortOrder]);

  function changeSortOrder(value: string) {
    const option = hostSortOptions.find(item => item.value === value);
    if (!option) return;
    setSortOrder(option.value);
    try { localStorage.setItem(hostSortPreferenceKey, option.value); }
    catch { /* Keep the selection for the current window if storage is unavailable. */ }
    setGroupOpen(false);
  }

  function toggleGroup(key: string) {
    const next = new Set(shownCollapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (filtering) setFilteredCollapse({ key: filterKey, collapsed: next });
    else setCollapsed(next);
  }

  function renderHost(host: Host) {
    return <li key={host.id}>
      <HostRow
        host={host}
        current={host.id === currentHostId}
        session={hostSessions.get(host.id)}
        identityLabel={disambiguators.get(host.id)}
        qualifier={qualifiers.get(host.id)}
        onOpen={onConnect}
        choosingSplitHost={choosingSplitHost}
        onSelectSession={onSelectSession}
        onEdit={onEdit}
      />
    </li>;
  }

  function connectQuick() {
    if (quick.kind === "temporary") onTemporaryConnect(quick.target);
    if (quick.kind === "existing" && exactInScope.length) {
      const opened = hostSessions.get(quick.host.id);
      if (opened && !choosingSplitHost) onSelectSession(opened.id);
      else onConnect(quick.host);
    }
    setSubmittedQuery(search);
  }

  useEffect(() => {
    if (!open) setGroupOpen(false);
  }, [open]);

  return (
    <aside
      id="connection-panel"
      className="connection-browser"
      aria-label="连接面板"
      hidden={!open}
    >
      <header className="connection-browser-heading">
        <h1>主机</h1>
        <span className="connection-host-count" aria-label="主机数量">
          {filtering ? `${listedHosts.length} / ${hosts.length}` : hosts.length}
        </span>
        <IconButton icon="search" size="sm" label="搜索主机" aria-controls="connection-search" onClick={onSearchFocus} />
        <Popover
          open={open && groupOpen}
          onOpenChange={setGroupOpen}
          title="筛选主机"
          trigger={<IconButton icon="sliders" label="筛选主机" size="sm" aria-pressed={groupFilter !== null || recentOnly || openedOnly} />}
        >
          <TabBar
            label="主机范围"
            value={recentOnly ? "recent" : openedOnly ? "opened" : "all"}
            onValueChange={value => {
              onRecentChange(value === "recent");
              onOpenedChange(value === "opened");
              setGroupOpen(false);
            }}
            items={[
              { value: "all", label: "全部" },
              { value: "opened", label: "已打开" },
              { value: "recent", label: "最近" },
            ]}
          />
          <div className="connection-filter-fields">
            <SelectField
              label="主机分组"
              value={selectedGroup === null ? "all" : `group:${selectedGroup}`}
              onValueChange={value => {
                onGroupChange(value === "all" ? null : value.slice(6));
                setGroupOpen(false);
              }}
              options={groupOptions}
            />
            {!recentOnly && <SelectField
              label="排序方式"
              value={sortOrder}
              onValueChange={changeSortOrder}
              options={hostSortOptions}
            />}
          </div>
          <p className="connection-source-summary">
            {hosts.length - discoveredCount} 台本机 · {discoveredCount} 台 config
          </p>
          <div className="connection-management-action">
            <Button variant="secondary" size="sm" fullWidth onClick={() => { setGroupOpen(false); onBackup(); }}>连接备份</Button>
          </div>
        </Popover>
        <IconButton icon="plus" size="sm" label="添加主机连接" onClick={onCreate} />
      </header>
      <div className="connection-browser-filters">
        {choosingSplitHost && <div className="connection-active-group">
          <span>选择右侧 SSH 面板</span>
          <IconButton icon="close" size="sm" label="取消选择右侧 SSH 面板" onClick={onCancelSplitHost} />
        </div>}
        <div id="connection-search" className="host-search" ref={searchRef} onKeyDown={event => {
          if (event.key !== "Enter" || !(event.target instanceof HTMLInputElement)
            || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229 || event.repeat) return;
          event.preventDefault();
          connectQuick();
        }}>
          <SearchField label="搜索主机" placeholder="搜索主机或输入 user@host" value={search}
            onValueChange={value => { setSubmittedQuery(null); onSearchChange(value); }} />
          {quick.kind === "temporary" && <Button size="sm" variant="secondary" fullWidth onClick={connectQuick}>
            <span className="quick-connection-label">临时连接 {formatQuickTarget(quick.target)}</span>
          </Button>}
          {quick.kind === "ambiguous" && exactInScope.length > 0 && <p className="quick-connection-message" role="status">有多个相符的主机，请从列表中选择。</p>}
          {exactHosts.length > 0 && !exactInScope.length && submittedQuery === search && <p className="quick-connection-message" role="status">匹配的主机在当前筛选范围外。</p>}
          {quick.kind === "invalid" && submittedQuery === search && <p className="quick-connection-message" role="status">{quick.message}</p>}
        </div>
        {(groupFilter !== null || recentOnly || openedOnly) && (
          <div className="connection-active-group">
            <span>{[recentOnly ? "最近" : openedOnly ? "已打开" : "", selectedGroup !== null && `${groupLabel(selectedGroup)}${missingGroup ? "（已不存在）" : ""}`].filter(Boolean).join(" · ")}</span>
            <IconButton icon="close" size="sm" label="清除主机筛选" onClick={() => { onGroupChange(null); onRecentChange(false); onOpenedChange(false); }} />
          </div>
        )}
      </div>
      <div className="connection-browser-results" role="status" aria-label="匹配主机数量">
        匹配 {listedHosts.length} 台主机，共 {hosts.length} 台
      </div>
      <div className="connection-browser-results-area">
        <div className="connection-list-frame" data-framed={listedHosts.length > 0 || undefined}>
          <div className="connection-browser-list ui-scroll-area">
            {listedHosts.length ? (
              <ul className="connection-host-list" aria-label="主机列表">
                {recentOnly ? listedHosts.map(renderHost) : hostGroups.map(group => (
                  <HostGroupRows key={group.key} group={group} collapsed={shownCollapsed} toggle={toggleGroup} renderHost={renderHost} />
                ))}
              </ul>
            ) : quick.kind === "temporary" ? null : sshScanning && !hosts.length ? (
              <EmptyState title="正在检测 SSH 主机" description="正在读取 .ssh/config…" />
            ) : (
              <EmptyState
                title={hosts.length ? "没有匹配的主机" : sshError ? "SSH config 检测失败" : "添加第一台主机"}
                description={hosts.length ? "试试其他关键词或分组。" : sshError || "保存连接配置后即可打开终端。"}
                action={!hosts.length && (
                  <ActionButton action="create" size="sm" label="添加主机" onClick={onCreate} />
                )}
              />
            )}
          </div>
        </div>
      </div>
      {isDesktop() && (
        <details className="connection-config ui-scroll-area" aria-label="SSH config 检测">
          <summary>SSH config 主机{sshScanning ? " · 检测中" : ""}</summary>
          <div aria-live="polite">
            <p>{sshScanning ? "正在读取 .ssh/config…" : sshError || sshEnvironment?.configMessage || "等待 config 检测"}</p>
            {sshEnvironment?.configPath && <p>{sshEnvironment.configPath}</p>}
            <Button size="sm" icon="refresh" loading={sshScanning} onClick={onScan}>
              重新检测 config
            </Button>
          </div>
        </details>
      )}
      <footer className="hosts-page-footer">
        <span>
          <span className="connection-dot" data-connected={activeSessionCount > 0} />
          {sessionCount} 个会话已打开 · {activeSessionCount} 个运行中
        </span>
      </footer>
    </aside>
  );
}
