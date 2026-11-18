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
  const visible = records.filter(record => record.active || record.attention);
  return (
    <aside id="background-panel" aria-label="任务" hidden={!open} className="background-panel">
      <header className="connection-browser-heading"><h1>任务</h1></header>
      <p className="background-counts" role="status">
        {records.filter(r => r.active).length} 项活动工具 · {records.filter(r => r.attention).length} 项需关注工具
      </p>
      {error && <Notice tone="warning">{error}</Notice>}
      <div className="background-records ui-scroll-area" role="region" aria-label="任务列表" tabIndex={0}>
        <ul>{visible.map(record => (
          <li key={record.id} aria-label={record.title}>
            <div className="background-record-heading">
              <strong>{record.title}</strong>
              <Badge tone={record.attention ? "danger" : record.active ? "positive" : "neutral"}>{record.status}</Badge>
            </div>
            <p>{record.target}</p>
            <details><summary>作业详情</summary><p>{record.summary}</p></details>
            <Button size="sm" variant="secondary" disabled={blocked}
              aria-label={`打开并管理 ${record.title}`} onClick={e => onOpen(record.kind, e.currentTarget, record)}>打开并管理</Button>
          </li>
        ))}</ul>
      </div>
    </aside>
  );
}
