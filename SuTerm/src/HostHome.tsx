import type { Ref } from "react";
import { Button } from "@sukit/primitives";
import { ChevronRight, Monitor, Server, Terminal, Zap } from "lucide-react";
import type { Host } from "./hosts";
import type { DetectedLocalSshShell } from "./session-source";
import { NewSessionMenu } from "./WorkspaceTabs";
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
  onLocalShell: (shell?: DetectedLocalSshShell) => void;
  onRemoteDesktop: () => void;
  onRecover?: () => void;
}

export function HostHome({ hosts, recentIds, disambiguators, browseRef, sidebarOpen, browseBlocked, onConnect, onBrowse, onCreate, onQuickConnect, onLocalShell, onRemoteDesktop, onRecover }: HostHomeProps) {
  const byId = new Map(hosts.map(host => [host.id, host]));
  const recent = recentIds.map(id => byId.get(id)).filter((host): host is Host => !!host).slice(0, 6);
  const suggested = recent.length ? recent : hosts.slice(0, 6);

  return (
    <section className="host-home sk-scroll" id="host-home" aria-label="主机首页">
      <div className="host-home-content">
        <header className="host-home-brand">
          <div className="host-home-brand-main">
            <span className="host-home-emblem" aria-hidden="true">
              <img src="./icon.png" width="32" height="32" alt="" />
            </span>
            <div>
              <h1>SuTerm</h1>
              <p>SSH、SFTP 与多会话专业终端工作台</p>
            </div>
          </div>
          <div className="host-home-inventory" aria-hidden="true">
            <span className="host-home-stat-dot" data-empty={hosts.length === 0 ? "true" : undefined} />
            <span>{hosts.length} 台已配置主机</span>
          </div>
        </header>

        <section className="host-home-launchpad" aria-labelledby="home-start-title">
          <div className="host-home-section-title">
            <h2 id="home-start-title">开始工作</h2>
            <span className="host-home-kbd-hint" aria-hidden="true">快速启动或按 Alt+F10 打开命令面板</span>
          </div>
          <div className="host-home-actions">
            <Button variant="primary" size="sm" icon="plus" onClick={onCreate}>新建连接</Button>
            <Button variant="secondary" size="sm" icon={<Zap size={14} strokeWidth={1.75} />} disabled={browseBlocked} onClick={onQuickConnect}>快速连接 SSH</Button>
            <Button variant="secondary" size="sm" icon={<Terminal size={14} strokeWidth={1.75} />} disabled={browseBlocked} onClick={() => onLocalShell()}>本地 PowerShell</Button>
            <NewSessionMenu disabled={browseBlocked} onLocalShell={onLocalShell} />
            <Button variant="secondary" size="sm" icon={<Monitor size={14} strokeWidth={1.75} />} disabled={browseBlocked} onClick={onRemoteDesktop}>远程桌面</Button>
            {(!sidebarOpen || hosts.length > suggested.length) && <Button ref={!sidebarOpen ? browseRef : undefined} disabled={browseBlocked} variant="secondary" size="sm" icon="folder" onClick={onBrowse}>浏览全部主机</Button>}
            {onRecover && <Button variant="secondary" size="sm" icon="clock" onClick={onRecover}>终端恢复</Button>}
          </div>
        </section>

        {suggested.length ? <section className="host-home-hosts" aria-labelledby="home-recent-title">
          <div className="host-home-section-title">
            <h2 id="home-recent-title">{recent.length ? "继续工作" : "可连接主机"}</h2>
            <span className="host-home-count-meta" aria-hidden="true">{suggested.length} / {hosts.length}</span>
          </div>
          <ul className="home-recent-list" aria-label={recent.length ? "最近连接" : "可连接主机"}>
            {suggested.map(host => {
              const detail = disambiguators.get(host.id) ?? `${host.user}@${host.address}:${host.port}`;
              return <li key={host.id}>
                <Button variant="ghost" fullWidth aria-label={`${recent.length ? "继续连接" : "连接主机"} ${host.name}，${detail}`}
                  onClick={() => onConnect(host)}>
                  <span className="home-recent-row">
                    <span className="home-recent-icon" aria-hidden="true">
                      <Server size={16} strokeWidth={1.75} />
                    </span>
                    <span className="home-recent-host">
                      <span className="home-recent-head">
                        <strong>{host.name}</strong>
                        {host.group ? <span className="home-recent-group">{host.group}</span> : null}
                      </span>
                      <small>{detail}</small>
                    </span>
                    <span className="home-recent-arrow" aria-hidden="true">
                      <ChevronRight size={14} />
                    </span>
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
