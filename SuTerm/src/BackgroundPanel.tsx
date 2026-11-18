import { useState } from "react";
import { Badge, Button, Notice } from "@mono-ui/core";
import { toolNames, type ToolKind, type ToolRecord } from "./tool-workflow";
import "./background-panel.css";

interface BackgroundPanelProps {
  open: boolean;
  records: readonly ToolRecord[];
  blocked: boolean;
  error: string;
  onOpen: (kind: ToolKind, entry: HTMLElement, record?: ToolRecord) => void;
  onHistory: (entry: HTMLElement) => void;
  onRecoverTerminal: () => void;
}

export function BackgroundPanel({ open, records, blocked, error, onOpen, onHistory, onRecoverTerminal }: BackgroundPanelProps) {
  const [includeEnded, setIncludeEnded] = useState(false);
  const visible = records.filter(record => includeEnded || record.active || record.attention);
  return (
    <aside id="background-panel" aria-label="后台" hidden={!open} className="background-panel">
      <header className="connection-browser-heading"><h1>后台</h1></header>
      <div className="background-shortcuts">
        <Button icon="clock" size="sm" variant="ghost" disabled={blocked}
          onClick={onRecoverTerminal}>终端现场恢复</Button>
        <Button icon="link" size="sm" variant="ghost" disabled={blocked}
          onClick={e => onOpen("check", e.currentTarget)}>{toolNames.check}</Button>
        <Button icon="clock" size="sm" variant="ghost" disabled={blocked}
          onClick={e => onHistory(e.currentTarget)}>SFTP 操作历史</Button>
      </div>
      <p className="background-counts" role="status">
        {records.filter(r => r.active).length} 项活动工具 · {records.filter(r => r.attention).length} 项需关注工具
      </p>
      {error && <Notice tone="warning">{error}</Notice>}
      <div className="background-records ui-scroll-area" role="region" aria-label="后台工具记录" tabIndex={0}>
        <Button size="sm" variant="ghost" icon="chevron" aria-expanded={includeEnded}
          onClick={() => setIncludeEnded(value => !value)}>
          {includeEnded ? "收起已保留的结束记录" : "查看已保留的结束记录"}
        </Button>
        {!visible.length && <p className="background-empty">{records.length ? "暂无活动或需关注的工具" : "暂无工具记录"}</p>}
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
