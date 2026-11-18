import { useId } from "react";
import { Badge, Button, IconButton } from "@mono-ui/core";
import { Server } from "lucide-react";
import { HostToolMenu, type OpenHostTool } from "./HostToolMenu";
import type { Host } from "./hosts";
import "./HostCard.css";

interface HostCardProps {
  host: Host;
  opened: boolean;
  discovered?: boolean;
  onConnect: () => void;
  onEdit: () => void;
  onOpenTool: OpenHostTool;
}

export function HostCard({ host, opened, discovered, onConnect, onEdit, onOpenTool }: HostCardProps) {
  const titleId = useId();
  const address = `${host.user}@${host.address}:${host.port}`;

  return (
    <article
      className="host-card"
      data-opened={opened || undefined}
      aria-labelledby={titleId}
    >
      <div className="host-card-heading">
        <span className="host-card-icon" aria-hidden="true">
          <Server size={18} strokeWidth={1.7} />
        </span>
        <h2 id={titleId}>{host.name}</h2>
        <span className="host-card-status">
          <Badge tone={opened ? "positive" : "neutral"}>
            {opened ? "会话已打开" : host.sshAlias ? "config" : "SSH"}
          </Badge>
        </span>
      </div>
      <p className="host-card-address">{address}</p>
      {host.note && <p className="host-card-note">{host.note}</p>}

      <footer className="host-card-actions">
        <div className="host-card-buttons">
          <Button size="sm" icon="code" aria-label={`打开 ${host.name} 终端`} onClick={onConnect}>
            打开终端
          </Button>
          <div className="host-tool-actions">
            <HostToolMenu hostId={host.id} hostName={host.name} onOpenTool={onOpenTool} />
            <IconButton
              icon="sliders"
              size="sm"
              label={discovered ? `保存 ${host.name} 到本机` : `编辑 ${host.name}`}
              onClick={onEdit}
            />
          </div>
        </div>
      </footer>
    </article>
  );
}
