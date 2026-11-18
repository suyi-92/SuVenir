import { useEffect, useMemo, useState, type Ref } from "react";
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
import type { OpenHostTool } from "./HostToolMenu";
import { hostRowQualifiers, type Host } from "./hosts";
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
  searchOpen: boolean;
  onSearchToggle: () => void;
  groupFilter: string | null;
  onGroupChange: (value: string | null) => void;
  recentOnly: boolean;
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
  onEdit: (host: Host, entry: HTMLElement | null, details?: boolean) => void;
  onCreate: () => void;
  onOpenTool: OpenHostTool;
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
  searchOpen,
  onSearchToggle,
  groupFilter,
  onGroupChange,
  recentOnly,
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
  onEdit,
  onCreate,
  onOpenTool,
}: ConnectionPanelProps) {
  const [groupOpen, setGroupOpen] = useState(false);
  const qualifiers = useMemo(() => hostRowQualifiers(hosts, disambiguators), [hosts, disambiguators]);
  const groups = Array.from(new Set(hosts.map(host => host.group)));
  const discoveredCount = hosts.filter(host => !savedIds.has(host.id)).length;
  const missingGroup = groupFilter !== null && !groups.includes(groupFilter);
  const groupOptions = [
    { value: "all", label: "全部分组" },
    ...groups.map(group => ({ value: `group:${group}`, label: group })),
    ...(missingGroup ? [{ value: `group:${groupFilter}`, label: `${groupFilter}（已不存在）`, disabled: true }] : []),
  ];
  const filtering = search.trim() !== "" || groupFilter !== null || recentOnly || openedOnly;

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
          {filtering ? `${visibleHosts.length} / ${hosts.length}` : hosts.length}
        </span>
        <IconButton icon="search" size="sm" label="搜索主机" aria-expanded={searchOpen} aria-controls={searchOpen ? "connection-search" : undefined} onClick={onSearchToggle} />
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
          <SelectField
            label="主机分组"
            value={groupFilter === null ? "all" : `group:${groupFilter}`}
            onValueChange={value => {
              onGroupChange(value === "all" ? null : value.slice(6));
              setGroupOpen(false);
            }}
            options={groupOptions}
          />
          <p className="connection-source-summary">
            {hosts.length - discoveredCount} 台本机 · {discoveredCount} 台 config
          </p>
        </Popover>
        <IconButton icon="plus" size="sm" label="添加主机连接" onClick={onCreate} />
      </header>
      {(searchOpen || groupFilter !== null || recentOnly || openedOnly) && <div className="connection-browser-filters">
        {searchOpen && (
          <div id="connection-search" className="host-search" ref={searchRef}>
            <SearchField label="搜索主机" placeholder="名称、地址、用户名或备注" value={search} onValueChange={onSearchChange} />
          </div>
        )}
        {(groupFilter !== null || recentOnly || openedOnly) && (
          <div className="connection-active-group">
            <span>{[recentOnly ? "最近" : openedOnly ? "已打开" : "", groupFilter && `${groupFilter}${missingGroup ? "（已不存在）" : ""}`].filter(Boolean).join(" · ")}</span>
            <IconButton icon="close" size="sm" label="清除主机筛选" onClick={() => { onGroupChange(null); onRecentChange(false); onOpenedChange(false); }} />
          </div>
        )}
      </div>}
      <div className="connection-browser-results" role="status" aria-label="匹配主机数量">
        匹配 {visibleHosts.length} 台主机，共 {hosts.length} 台
      </div>
      <div className="connection-browser-list ui-scroll-area">
        {visibleHosts.length ? (
          <ul className="connection-host-list" aria-label="主机列表">
            {visibleHosts.map(host => (
              <li key={host.id}>
                <HostRow
                  host={host}
                  current={host.id === currentHostId}
                  discovered={!savedIds.has(host.id)}
                  session={hostSessions.get(host.id)}
                  identityLabel={disambiguators.get(host.id)}
                  qualifier={qualifiers.get(host.id)}
                  onOpen={onConnect}
                  onSelectSession={onSelectSession}
                  onEdit={onEdit}
                  onOpenTool={onOpenTool}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title={hosts.length ? "没有匹配的主机" : "添加第一台主机"}
            description={hosts.length ? "试试其他关键词或分组。" : "保存连接配置后即可打开终端。"}
            action={!hosts.length && (
              <ActionButton action="create" size="sm" label="添加主机" onClick={onCreate} />
            )}
          />
        )}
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
