import { Button } from "@mono-ui/core";
import type { Host } from "./hosts";
import { HostToolMenu, type OpenHostTool } from "./HostToolMenu";
import type { SshStatus } from "./ssh";

export interface HostRowSession {
  id: string;
  status: SshStatus | "waiting";
  label: string;
}

interface HostRowProps {
  host: Host;
  session?: HostRowSession;
  current: boolean;
  discovered: boolean;
  showAddress: boolean;
  onOpen(host: Host): void;
  onSelectSession(id: string): void;
  onEdit(host: Host, entry: HTMLElement | null, details?: boolean): void;
  onOpenTool: OpenHostTool;
}

export function HostRow({ host, session, current, discovered, showAddress, onOpen, onSelectSession, onEdit, onOpenTool }: HostRowProps) {
  const status = session?.label ?? "无会话";
  const address = host.port === 22 ? host.address : `${host.address}:${host.port}`;
  return (
    <article className="host-row" aria-label={host.name} aria-current={current || undefined} data-opened={!!session}>
      <div className="host-row-action">
        <Button size="sm" variant="ghost" fullWidth
          aria-label={session ? `切换到 ${host.name} 终端` : `打开 ${host.name} 终端`}
          aria-description={`${status}，${host.user}@${address}`}
          onClick={() => session ? onSelectSession(session.id) : onOpen(host)}>
          <span className="host-row-content">
            <span className="session-dot" data-status={session?.status ?? "idle"} aria-hidden="true" />
            <span className="host-row-name">{host.name}</span>
            {showAddress && <small className="host-row-address">{address}</small>}
          </span>
        </Button>
      </div>
      <HostToolMenu hostId={host.id} hostName={host.name} onOpenTool={onOpenTool}
        actions={{
          openNew: () => onOpen(host),
          details: entry => onEdit(host, entry, true),
          edit: entry => onEdit(host, entry),
          editLabel: discovered ? "保存到本机" : "编辑连接",
        }} />
    </article>
  );
}
