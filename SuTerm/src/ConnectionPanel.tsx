import type { Ref } from "react";
import {
  ActionButton,
  Button,
  EmptyState,
  SearchField,
  SegmentedControl,
  SelectField,
} from "@mono-ui/core";
import { HostCard } from "./HostCard";
import type { Host } from "./hosts";
import { isDesktop, type SshEnvironment } from "./ssh";
import "./ConnectionPanel.css";

interface ConnectionPanelProps {
  open: boolean;
  hosts: readonly Host[];
  visibleHosts: readonly Host[];
  savedIds: ReadonlySet<string>;
  openedHostIds: ReadonlySet<string>;
  search: string;
  onSearchChange: (value: string) => void;
  searchRef?: Ref<HTMLDivElement>;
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
  onEdit: (host: Host) => void;
  onCreate: () => void;
}

export function ConnectionPanel({
  open,
  hosts,
  visibleHosts,
  savedIds,
  openedHostIds,
  search,
  onSearchChange,
  searchRef,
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
}: ConnectionPanelProps) {
  const groups = Array.from(new Set(hosts.map(host => host.group)));
  const discoveredCount = hosts.filter(host => !savedIds.has(host.id)).length;

  return (
    <aside
      id="connection-panel"
      className="connection-browser"
      aria-label="连接面板"
      hidden={!open}
    >
      <header className="connection-browser-heading">
        <h1>主机连接</h1>
        <ActionButton action="create" size="sm" label="新建连接" onClick={onCreate} />
      </header>
      <div className="connection-browser-filters">
        <div className="host-search" ref={searchRef}>
          <SearchField
            label="搜索主机"
            placeholder="名称、地址、用户名或备注"
            value={search}
            onValueChange={onSearchChange}
          />
        </div>
        <SegmentedControl
          label="筛选主机"
          value={recentOnly ? "recent" : openedOnly ? "opened" : "all"}
          onValueChange={value => { onRecentChange(value === "recent"); onOpenedChange(value === "opened"); }}
          options={[
            { value: "all", label: "全部主机" },
            { value: "opened", label: "已打开" },
            { value: "recent", label: "最近连接" },
          ]}
        />
        <SelectField
          label="主机分组"
          value={groupFilter === null ? "all" : `group:${groupFilter}`}
          onValueChange={value => onGroupChange(value === "all" ? null : value.slice(6))}
          options={[
            { value: "all", label: "全部分组" },
            ...groups.map(group => ({ value: `group:${group}`, label: group })),
          ]}
        />
      </div>
      <div className="connection-browser-results" aria-live="polite">
        <span>{visibleHosts.length} 台主机</span>
        <span>{hosts.length - discoveredCount} 台本机 · {discoveredCount} 台 config</span>
      </div>
      <div className="connection-browser-list">
        {visibleHosts.map(host => (
          <div className="connection-host" key={host.id}>
            <HostCard
              host={host}
              discovered={!savedIds.has(host.id)}
              opened={openedHostIds.has(host.id)}
              onConnect={() => onConnect(host)}
              onEdit={() => onEdit(host)}
            />
            <span className="connection-host-source">
              {savedIds.has(host.id) ? "本机保存" : "来自 config"}
            </span>
          </div>
        ))}
        {!visibleHosts.length && (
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
        <details className="connection-config" aria-label="SSH config 检测">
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
