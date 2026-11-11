import { useId } from "react";
import { Badge, Button, IconButton, Tooltip } from "@mono-ui/core";
import { Server } from "lucide-react";
import type { Host } from "./hosts";
import "./HostCard.css";

interface HostCardProps {
  host: Host;
  opened: boolean;
  discovered?: boolean;
  onConnect: () => void;
  onEdit: () => void;
}

export function HostCard({ host, opened, discovered, onConnect, onEdit }: HostCardProps) {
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
          <Server size={19} strokeWidth={1.7} />
        </span>
        <Badge tone={opened ? "positive" : "neutral"}>
          {opened ? "会话已打开" : host.sshAlias ? "config" : "SSH"}
        </Badge>
      </div>

      <div className="host-card-copy">
        <h2 id={titleId} title={host.name}>
          {host.name}
        </h2>
        <p className="host-card-address" title={address}>
          {address}
        </p>
        <p className="host-card-note" title={host.note || "自定义主机"}>
          {host.note || "自定义主机"}
        </p>
      </div>

      <footer className="host-card-actions">
        <Button
          variant="secondary"
          size="sm"
          icon="code"
          aria-label={`打开 ${host.name} 终端`}
          onClick={onConnect}
        >
          打开终端
        </Button>
        <Tooltip content={discovered ? `保存 ${host.name} 到本机` : `编辑 ${host.name} 的连接配置`}>
          <IconButton
            icon="sliders"
            size="sm"
            label={discovered ? `保存 ${host.name} 到本机` : `编辑 ${host.name}`}
            onClick={onEdit}
          />
        </Tooltip>
      </footer>
    </article>
  );
}
