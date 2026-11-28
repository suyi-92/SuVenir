import React from 'react';
import {
  Check,
  Code2,
  Eye,
  FileCode2,
  FileDiff,
  Plus,
  Square,
  Terminal,
  X,
} from 'lucide-react';
import { IconButton, Spinner, Tooltip } from '@sukit/primitives';
import type { ActionState, BackgroundProcessInfo } from '../types.ts';
import type { ThreadArtifactItem } from './ArtifactPreviewPane.tsx';

export interface SubagentSummaryEntry {
  id: string;
  role: 'explore' | 'review';
  title: string;
  state: ActionState;
  detail: string | null;
}

export function InspectorRail({
  artifacts,
  subagents,
  runningSubagentCount,
  completedSubagentCount,
  bgProcesses,
  stoppingBgHandleId,
  onQuickCreateOutput,
  onOpenArtifact,
  onJumpToSubagent,
  onOpenBgProcess,
  onStopBgProcess,
}: {
  artifacts: ThreadArtifactItem[];
  subagents: SubagentSummaryEntry[];
  runningSubagentCount: number;
  completedSubagentCount: number;
  bgProcesses?: BackgroundProcessInfo[];
  stoppingBgHandleId?: string | null;
  onQuickCreateOutput: () => void;
  onOpenArtifact: (artifact: ThreadArtifactItem) => void;
  onJumpToSubagent: (itemId: string) => void;
  onOpenBgProcess?: (proc: BackgroundProcessInfo) => void;
  onStopBgProcess?: (handleId: string) => void;
}) {
  const runningBgCount = React.useMemo(
    () => (bgProcesses ?? []).filter((p) => p.status === 'running').length,
    [bgProcesses],
  );

  return (
    <aside
      className="sudex-inspector-rail"
      aria-label="输出内容、子智能体与后台进程概览"
      data-testid="sudex-inspector-rail"
    >
      <div className="sudex-inspector-card" data-testid="sudex-inspector-card">
        <div className="sudex-inspector-section">
          <div className="sudex-inspector-head">
            <span className="sudex-inspector-title">输出内容</span>
            <Tooltip
              content={
                artifacts.length > 0 ? '复制最新输出产物' : '创建结构化输出内容'
              }
              side="left"
            >
              <IconButton
                icon={<Plus size={13} strokeWidth={1.8} />}
                label="创建输出内容"
                variant="ghost"
                size="xs"
                onClick={onQuickCreateOutput}
                data-testid="sudex-inspector-add-output"
              />
            </Tooltip>
          </div>
          {artifacts.length > 0 ? (
            <div className="sudex-inspector-artifact-list">
              {artifacts.map((art) => (
                <button
                  key={art.id}
                  type="button"
                  className="sudex-inspector-artifact-btn"
                  onClick={() => onOpenArtifact(art)}
                  data-testid={`sudex-inspector-artifact-${art.kind}`}
                >
                  {art.kind === 'diff' ? (
                    <FileDiff size={12} strokeWidth={1.75} aria-hidden="true" />
                  ) : art.kind === 'html' || art.kind === 'svg' ? (
                    <Eye size={12} strokeWidth={1.75} aria-hidden="true" />
                  ) : art.kind === 'code' ? (
                    <Code2 size={12} strokeWidth={1.75} aria-hidden="true" />
                  ) : (
                    <FileCode2 size={12} strokeWidth={1.75} aria-hidden="true" />
                  )}
                  <span>{art.label}</span>
                </button>
              ))}
            </div>
          ) : (
            <button
              type="button"
              className="sudex-inspector-empty-btn"
              onClick={onQuickCreateOutput}
            >
              创建输出内容
            </button>
          )}
        </div>

        <div className="sudex-inspector-divider" role="separator" />

        <div className="sudex-inspector-section">
          <div className="sudex-inspector-head">
            <span className="sudex-inspector-title">子智能体</span>
            <span
              className="sudex-inspector-count-badge"
              data-running={runningSubagentCount > 0 ? 'true' : undefined}
              data-testid="sudex-inspector-subagent-summary"
            >
              {runningSubagentCount > 0
                ? `${runningSubagentCount} 运行中…`
                : `${completedSubagentCount} 完成`}
            </span>
          </div>
          {subagents.length > 0 ? (
            <div
              className="sudex-inspector-subagent-list"
              data-testid="sudex-inspector-subagent-list"
            >
              {subagents.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  className="sudex-inspector-subagent-item"
                  onClick={() => onJumpToSubagent(sub.id)}
                  title={sub.detail ? `${sub.title} · ${sub.detail}` : sub.title}
                  data-testid={`sudex-subagent-row-${sub.role}`}
                >
                  <span className="sudex-subagent-role-pill" data-role={sub.role}>
                    {sub.role === 'review' ? '审查' : '探索'}
                  </span>
                  <span className="sudex-inspector-subagent-title">{sub.title}</span>
                  <span
                    className="sudex-inspector-subagent-state"
                    data-state={sub.state}
                    aria-hidden="true"
                  >
                    {sub.state === 'running' || sub.state === 'queued' ? (
                      <Spinner size={12} />
                    ) : sub.state === 'succeeded' ? (
                      <Check size={12} strokeWidth={2} />
                    ) : (
                      <X size={12} strokeWidth={2} />
                    )}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="sudex-inspector-subagent-empty">暂无运行记录</div>
          )}
        </div>

        {bgProcesses !== undefined ? (
          <>
            <div className="sudex-inspector-divider" role="separator" />

            <div className="sudex-inspector-section" data-testid="sudex-inspector-bg-section">
              <div className="sudex-inspector-head">
                <span className="sudex-inspector-title">后台进程</span>
                <span
                  className="sudex-inspector-count-badge"
                  data-running={runningBgCount > 0 ? 'true' : undefined}
                  data-testid="sudex-inspector-bg-summary"
                >
                  {runningBgCount > 0
                    ? `${runningBgCount} 运行中…`
                    : bgProcesses.length > 0
                      ? `${bgProcesses.length} 已结束`
                      : '空闲'}
                </span>
              </div>
              {bgProcesses.length > 0 ? (
                <div
                  className="sudex-inspector-subagent-list"
                  data-testid="sudex-inspector-bg-list"
                >
                  {bgProcesses.map((proc) => {
                    const isRunning = proc.status === 'running';
                    const displayTitle = proc.label?.trim() || proc.command;
                    return (
                      <div
                        key={proc.handleId}
                        className="sudex-inspector-bg-row"
                        data-running={isRunning ? 'true' : undefined}
                        data-testid={`sudex-bg-row-${proc.handleId}`}
                      >
                        <button
                          type="button"
                          className="sudex-inspector-bg-main"
                          onClick={() => onOpenBgProcess?.(proc)}
                          title={`${displayTitle} (PID ${proc.pid} · 点击查看输出日志)`}
                          data-testid={`sudex-bg-open-${proc.handleId}`}
                        >
                          <Terminal size={12} strokeWidth={1.8} aria-hidden="true" />
                          <span className="sudex-inspector-subagent-title">{displayTitle}</span>
                        </button>
                        {isRunning && onStopBgProcess ? (
                          <Tooltip content={`终止进程 ${displayTitle} (PID ${proc.pid})`} side="left">
                            <IconButton
                              icon={<Square size={9.5} fill="currentColor" strokeWidth={2} />}
                              size="xs"
                              variant="ghost"
                              label={`停止后台进程 ${displayTitle}`}
                              loading={stoppingBgHandleId === proc.handleId}
                              onClick={() => onStopBgProcess(proc.handleId)}
                              data-testid={`sudex-bg-stop-btn-${proc.handleId}`}
                            />
                          </Tooltip>
                        ) : (
                          <span className="sudex-inspector-bg-ended">已停止</span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="sudex-inspector-subagent-empty">暂无受管后台进程</div>
              )}
            </div>
          </>
        ) : null}
      </div>
    </aside>
  );
}
