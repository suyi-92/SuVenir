import { memo, useRef } from "react";
import { Button, useToast } from "@sukit/primitives";
import { Pencil } from "lucide-react";
import type { Host } from "./hosts";
import { copyHostMetadata, joinWorkbenchMenuGroups, WorkbenchContextMenu } from "./WorkbenchContextMenu";
import type { SshStatus } from "./ssh";
import { SuTermTooltip as Tooltip } from "./SuTermTooltip";

export interface HostRowSession {
  id: string;
  status: SshStatus | "waiting";
  label: string;
}

interface HostRowProps {
  host: Host;
  session?: HostRowSession;
  current: boolean;
  identityLabel?: string;
  qualifier?: string;
  choosingSplitHost?: boolean;
  onOpen(host: Host): void;
  onSelectSession(id: string): void;
  onEdit(host: Host, entry: HTMLElement | null, intent?: "remove"): void;
  onForget?(host: Host, entry: HTMLElement | null): void;
}

function sameHostRowProps(previous: HostRowProps, next: HostRowProps): boolean {
  return previous.host === next.host
    && previous.current === next.current
    && previous.identityLabel === next.identityLabel
    && previous.qualifier === next.qualifier
    && previous.choosingSplitHost === next.choosingSplitHost
    && previous.onOpen === next.onOpen
    && previous.onSelectSession === next.onSelectSession
    && previous.onEdit === next.onEdit
    && previous.onForget === next.onForget
    && previous.session?.id === next.session?.id
    && previous.session?.status === next.session?.status
    && previous.session?.label === next.session?.label;
}

export const HostRow = memo(function HostRow({ host, session, current, identityLabel, qualifier, choosingSplitHost, onOpen, onSelectSession, onEdit, onForget }: HostRowProps) {
  const entry = useRef<HTMLButtonElement>(null);
  const { toast } = useToast();
  const status = session?.label ?? "无会话";
  const address = host.port === 22 ? host.address : `${host.address}:${host.port}`;
  const hostName = host.name.trim();
  const hostAddress = host.address.trim();
  const actionName = choosingSplitHost ? `在右侧打开 ${host.name} 终端` : session ? `切换到 ${host.name} 终端` : `打开 ${host.name} 终端`;
  const openButton = (
    <Button ref={entry} aria-keyshortcuts="Shift+F10" size="sm" variant="ghost" fullWidth
      aria-label={identityLabel ? `${actionName} · ${identityLabel}` : actionName}
      aria-description={`${status}，${host.user}@${address}`}
      onClick={() => session && !choosingSplitHost ? onSelectSession(session.id) : onOpen(host)}>
      <span className="host-row-content">
        <span className="session-dot" data-status={session?.status ?? "idle"} aria-hidden="true" />
        <span className="host-row-name">{host.name}</span>
        {qualifier && <small className="host-row-qualifier">{qualifier}</small>}
      </span>
    </Button>
  );
  const contextButton = <WorkbenchContextMenu label={`${host.name} 操作`} trigger={openButton} items={joinWorkbenchMenuGroups([
    [
      { id: "edit", label: "编辑主机", onSelect: () => onEdit(host, entry.current) },
      ...(session ? [{ id: "new-session", label: "另开会话", onSelect: () => onOpen(host) }] : []),
    ],
    [
      { id: "copy-host-name", label: "复制主机名称", disabled: !hostName, onSelect: () => { void copyHostMetadata(hostName, "主机名称", toast); } },
      { id: "copy-host-address", label: "复制主机地址", disabled: !hostAddress, onSelect: () => { void copyHostMetadata(hostAddress, "主机地址", toast); } },
    ],
    [
      ...(onForget ? [{ id: "forget", label: "忘记主机", onSelect: () => onForget(host, entry.current) }] : []),
      { id: "remove", label: "移除主机", danger: true, onSelect: () => onEdit(host, entry.current, "remove") },
    ],
  ])} />;
  return (
    <article className="host-row" aria-label={host.name} aria-current={current || undefined} data-opened={!!session} data-qualified={!!qualifier}>
      <div className="host-row-action">
        {identityLabel ? <Tooltip side="right" content={`${host.name} · ${identityLabel}`}><span className="host-row-tooltip">{contextButton}</span></Tooltip> : contextButton}
      </div>
      <Button size="sm" variant="ghost" data-icon-only aria-label={`编辑 ${host.name}${identityLabel ? ` · ${identityLabel}` : ""}`}
        onClick={event => onEdit(host, event.currentTarget)}>
        <Pencil size={14} aria-hidden="true" />
      </Button>
    </article>
  );
}, sameHostRowProps);
