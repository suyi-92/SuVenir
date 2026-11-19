import { Badge, Button, Notice } from "@mono-ui/core";
import { type ToolKind, type ToolRecord } from "./tool-workflow";
import "./background-panel.css";

interface BackgroundPanelProps {
  open: boolean;
  records: readonly ToolRecord[];
  blocked: boolean;
  error: string;
  onOpen: (kind: ToolKind, entry: HTMLElement, record?: ToolRecord) => void;
}

export function BackgroundPanel({ open, records, blocked, error, onOpen }: BackgroundPanelProps) {
  const attention = records.filter(record => record.attention);
  const active = records.filter(record => record.active && !record.attention && !record.idleFileConnection);
  const connected = records.filter(record => record.active && record.idleFileConnection);
  const activeCount = records.filter(record => record.active).length;
  const groups = [
    { title: "需关注", records: attention },
    { title: "进行中", records: active },
    { title: "文件已连接", records: connected },
  ];
  return (
    <aside id="background-panel" aria-label="任务" hidden={!open} className="background-panel">
      <header className="connection-browser-heading"><h1>任务</h1></header>
      <p className="background-counts" role="status">
        {activeCount} 项活动工具 · {attention.length} 项需关注工具
      </p>
      {error && <Notice tone="warning">{error}</Notice>}
      <div className="background-records ui-scroll-area" role="region" aria-label="任务列表" tabIndex={0}>
        <ul className="background-record-list">{groups.flatMap(group => group.records.length ? [
          <li className="background-group-heading" role="presentation" key={group.title}><h2>{group.title}</h2></li>,
          ...group.records.map(record => <li key={record.id} aria-label={record.title}
            className={record.idleFileConnection ? "background-record background-file-connection" : "background-record"}>
            <div className="background-record-heading">
              <strong>{record.title}</strong>
              {!record.idleFileConnection && <Badge tone={record.attention ? "danger" : record.active ? "positive" : "neutral"}>{record.status}</Badge>}
            </div>
            <p className="background-record-target">{record.target}</p>
            {!record.idleFileConnection && (record.transferDetails?.length ? <ul className="background-transfer-details">
              {record.transferDetails.map((line, index) => <li key={index}>{line}</li>)}
            </ul> : record.summary && <p className="background-record-summary">{record.summary}</p>)}
            <Button size="sm" variant={record.idleFileConnection ? "ghost" : "secondary"} disabled={blocked}
              aria-label={`打开并管理 ${record.title}`} onClick={event => onOpen(record.kind, event.currentTarget, record)}>打开并管理</Button>
          </li>),
        ] : [])}</ul>
      </div>
    </aside>
  );
}
