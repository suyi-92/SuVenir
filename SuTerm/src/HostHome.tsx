import type { Ref } from "react";
import { ActionButton, EmptyState, SearchField, SelectField } from "@mono-ui/core";
import { HostCard } from "./HostCard";
import type { Host } from "./hosts";
import "./HostHome.css";
import type {OpenHostTool} from './HostToolMenu';

interface HostHomeProps {
  hosts: readonly Host[];
  visibleHosts: readonly Host[];
  savedIds: ReadonlySet<string>;
  openedHostIds: ReadonlySet<string>;
  search: string;
  onSearchChange: (value: string) => void;
  searchRef?: Ref<HTMLDivElement>;
  groupFilter: string | null;
  onGroupChange: (value: string | null) => void;
  onConnect: (host: Host) => void;
  onEdit: (host: Host) => void;
  onCreate: () => void;
  onOpenTool:OpenHostTool;
}

export function HostHome({
  hosts,
  visibleHosts,
  savedIds,
  openedHostIds,
  search,
  onSearchChange,
  searchRef,
  groupFilter,
  onGroupChange,
  onConnect,
  onEdit,
  onCreate,
  onOpenTool,
}: HostHomeProps) {
  const groups = Array.from(new Set(hosts.map(host => host.group)));
  const missingGroup = groupFilter !== null && !groups.includes(groupFilter);
  const filtering = search.trim() !== "" || groupFilter !== null || visibleHosts.length !== hosts.length;

  return (
    <section className="host-home ui-scroll-area" id="host-home" aria-label="主机首页">
      <header className="host-home-heading">
        <div className="host-home-title">
          <h1>主机</h1>
          <span className="host-home-count" aria-label="主机数量">
            {filtering ? `${visibleHosts.length} / ${hosts.length}` : hosts.length}
          </span>
        </div>
        <ActionButton action="create" size="sm" label="新建连接" onClick={onCreate} />
      </header>

      <div className="host-home-filters">
        <div className="host-home-search" ref={searchRef}>
          <SearchField
            label="搜索主机"
            placeholder="名称、地址、用户名或备注"
            value={search}
            onValueChange={onSearchChange}
          />
        </div>
        <div className="host-home-group">
          <SelectField
            label="主机分组"
            hideLabel
            value={groupFilter === null ? "all" : `group:${groupFilter}`}
            onValueChange={value => onGroupChange(value === "all" ? null : value.slice(6))}
            options={[
              { value: "all", label: "全部分组" },
              ...groups.map(group => ({ value: `group:${group}`, label: group })),
              ...(missingGroup ? [{ value: `group:${groupFilter}`, label: `${groupFilter}（已不存在）`, disabled: true }] : []),
            ]}
          />
        </div>
      </div>

      <div className="host-home-results" role="status" aria-label="匹配主机数量">
        匹配 {visibleHosts.length} 台主机，共 {hosts.length} 台
      </div>

      {visibleHosts.length > 0 ? (
        <ul className="host-home-grid" aria-label="主机列表">
          {visibleHosts.map(host => (
            <li key={host.id}>
              <HostCard
                host={host}
                discovered={!savedIds.has(host.id)}
                opened={openedHostIds.has(host.id)}
                onConnect={() => onConnect(host)}
                onEdit={() => onEdit(host)}
                onOpenTool={onOpenTool}
              />
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState
          title={hosts.length ? "没有匹配的主机" : "添加第一台主机"}
          description={hosts.length ? "试试其他关键词或分组。" : "保存连接配置后即可打开终端。"}
        />
      )}
    </section>
  );
}
