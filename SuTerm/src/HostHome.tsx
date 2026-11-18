import type { Ref } from "react";
import { Button } from "@mono-ui/core";
import { ChevronRight, Server } from "lucide-react";
import type { Host } from "./hosts";
import "./HostHome.css";

interface HostHomeProps {
  hosts: readonly Host[];
  recentIds: readonly string[];
  disambiguators: ReadonlyMap<string, string>;
  browseRef: Ref<HTMLButtonElement>;
  onConnect: (host: Host) => void;
  sidebarOpen: boolean;
  browseBlocked: boolean;
  onBrowse: () => void;
  onCreate: () => void;
  onQuickConnect: () => void;
  onLocalPowerShell: () => void;
  onRecover?: () => void;
}

export function HostHome({ hosts, recentIds, disambiguators, browseRef, sidebarOpen, browseBlocked, onConnect, onBrowse, onCreate, onQuickConnect, onLocalPowerShell, onRecover }: HostHomeProps) {
  const byId = new Map(hosts.map(host => [host.id, host]));
  const recent = recentIds.map(id => byId.get(id)).filter((host): host is Host => !!host).slice(0, 4);

  return (
    <section className="host-home ui-scroll-area" id="host-home" aria-label="主机首页">
      <div className="host-home-content">
        <header className="host-home-brand">
          <img src="./icon.png" width="48" height="48" alt="" />
          <div><h1>SuTerm</h1><p>SSH 与本地终端工作台</p></div>
        </header>
        <section aria-labelledby="home-start-title">
          <h2 id="home-start-title">开始与管理</h2>
          <div className="host-home-actions">
            <Button variant="primary" size="sm" icon="plus" onClick={onCreate}>新建连接</Button>
            <Button variant="secondary" size="sm" disabled={browseBlocked} onClick={onQuickConnect}>快速连接 SSH</Button>
            <Button variant="secondary" size="sm" disabled={browseBlocked} onClick={onLocalPowerShell}>本地 PowerShell</Button>
            {!sidebarOpen && <Button ref={browseRef} disabled={browseBlocked} variant="secondary" size="sm" icon="folder" onClick={onBrowse}>浏览全部主机</Button>}
            {onRecover && <Button variant="secondary" size="sm" icon="clock" onClick={onRecover}>终端恢复</Button>}
          </div>
        </section>
        <section aria-labelledby="home-recent-title">
          <div className="host-home-section-title">
            <h2 id="home-recent-title">继续工作</h2>
          </div>
          {recent.length ? (
            <ul className="home-recent-list" aria-label="最近连接">
              {recent.map(host => {
                const detail = disambiguators.get(host.id) ?? `${host.user}@${host.address}:${host.port}`;
                return <li key={host.id}>
                  <Button variant="ghost" fullWidth aria-label={`继续连接 ${host.name}，${detail}`}
                    onClick={() => onConnect(host)}>
                    <span className="home-recent-row">
                      <Server size={16} aria-hidden="true" />
                      <span className="home-recent-host"><strong>{host.name}</strong><small>{detail}</small></span>
                      <ChevronRight size={14} aria-hidden="true" />
                    </span>
                  </Button>
                </li>;
              })}
            </ul>
          ) : <p className="home-empty-recent">{hosts.length ? "暂无最近连接" : "从新建连接开始，最近使用的主机会显示在这里。"}</p>}
        </section>
      </div>
    </section>
  );
}
