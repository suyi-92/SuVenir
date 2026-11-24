import type { Ref } from "react";
import { Button } from "@sukit/core";
import { ChevronRight, Server } from "lucide-react";
import type { Host } from "./hosts";
import type { DetectedLocalSshShell } from "./session-source";
import { NewSessionMenu } from "./WorkspaceTabs";
import "./HostHome.css";

interface HostHomeProps {
  hosts: readonly Host[];
  recentIds: readonly string[];
  disambiguators: ReadonlyMap<string, string>;
  browseRef: Ref<HTMLButtonElement>;
  assistantRef?: Ref<HTMLButtonElement>;
  onConnect: (host: Host) => void;
  sidebarOpen: boolean;
  browseBlocked: boolean;
  onBrowse: () => void;
  onCreate: () => void;
  onQuickConnect: () => void;
  onLocalShell: (shell?: DetectedLocalSshShell) => void;
  onRemoteDesktop: () => void;
  onOpenAssistant?: () => void;
  onRecover?: () => void;
}

export function HostHome({ hosts, recentIds, disambiguators, browseRef, assistantRef, sidebarOpen, browseBlocked, onConnect, onBrowse, onCreate, onQuickConnect, onLocalShell, onRemoteDesktop, onOpenAssistant, onRecover }: HostHomeProps) {
  const byId = new Map(hosts.map(host => [host.id, host]));
  const recent = recentIds.map(id => byId.get(id)).filter((host): host is Host => !!host).slice(0, 4);
  const suggested = recent.length ? recent : hosts.slice(0, 4);

  return (
    <section className="host-home ui-scroll-area" id="host-home" aria-label="主机首页">
      <div className="host-home-content">
        <header className="host-home-brand">
          <img src="./icon.png" width="48" height="48" alt="" />
          <div><h1>SuTerm</h1><p>SSH 与本地终端工作台</p></div>
        </header>
        <section aria-labelledby="home-start-title">
          <h2 id="home-start-title">开始工作</h2>
          <div className="host-home-actions">
            <Button variant="primary" size="sm" icon="plus" onClick={onCreate}>新建连接</Button>
            <Button variant="secondary" size="sm" disabled={browseBlocked} onClick={onQuickConnect}>快速连接 SSH</Button>
            <Button variant="secondary" size="sm" disabled={browseBlocked} onClick={() => onLocalShell()}>本地 PowerShell</Button>
            <NewSessionMenu disabled={browseBlocked} onLocalShell={onLocalShell} />
            <Button variant="secondary" size="sm" disabled={browseBlocked} onClick={onRemoteDesktop}>远程桌面</Button>
            {onOpenAssistant && <Button ref={assistantRef} variant="secondary" size="sm" icon="columns" disabled={browseBlocked} onClick={onOpenAssistant}>SuDex 助手</Button>}
            {!sidebarOpen && <Button ref={browseRef} disabled={browseBlocked} variant="secondary" size="sm" icon="folder" onClick={onBrowse}>浏览全部主机</Button>}
            {onRecover && <Button variant="secondary" size="sm" icon="clock" onClick={onRecover}>终端恢复</Button>}
          </div>
        </section>
        {suggested.length ? <section aria-labelledby="home-recent-title">
          <div className="host-home-section-title">
            <h2 id="home-recent-title">{recent.length ? "继续工作" : "可连接主机"}</h2>
          </div>
          <ul className="home-recent-list" aria-label={recent.length ? "最近连接" : "可连接主机"}>
            {suggested.map(host => {
              const detail = disambiguators.get(host.id) ?? `${host.user}@${host.address}:${host.port}`;
              return <li key={host.id}>
                <Button variant="ghost" fullWidth aria-label={`${recent.length ? "继续连接" : "连接主机"} ${host.name}，${detail}`}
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
        </section> : <p className="host-home-hint">快速连接支持 user@host、SSH config 别名和 ssh 命令。</p>}
      </div>
    </section>
  );
}
