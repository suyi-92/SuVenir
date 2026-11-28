import React from 'react';
import { Clock, Search, Trash2, X } from 'lucide-react';
import {
  Badge,
  EmptyState,
  IconButton,
  Inline,
  NavItem,
  Spinner,
  Stack,
  Text,
  TextField,
  Tooltip,
} from '@sukit/primitives';
import { isImeComposing } from '../ime.ts';
import type { HistoryGroup, HistorySearchResult } from '../types.ts';

function formatProjectBadge(
  workspaceRoot?: string | null,
  scopeLabel?: string | null,
): string {
  const root = workspaceRoot?.trim();
  if (root) {
    const parts = root.replace(/[\\/]+$/, '').split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] ?? root;
  }
  const scope = scopeLabel?.trim();
  if (scope) {
    return scope;
  }
  return '通用对话';
}

function formatRelativeTime(epochMs: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const d = new Date(epochMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export interface HistorySubViewProps {
  historyQuery: string;
  onHistoryQueryChange: (next: string) => void;
  historyCurrentProjectOnly: boolean;
  onHistoryCurrentProjectOnlyChange: (next: boolean | ((prev: boolean) => boolean)) => void;
  threadWorkspaceRoot: string;
  threadWorkspaceTag: string | null;
  searchResult: HistorySearchResult | null;
  filteredHistoryGroups: HistoryGroup[];
  onOpenHistoryHit: (threadId: string, itemId: string | null) => Promise<void>;
  onDeleteHistoryThread: (threadId: string) => Promise<void>;
  onExitHistory: () => void;
}

export function HistorySubView({
  historyQuery,
  onHistoryQueryChange,
  historyCurrentProjectOnly,
  onHistoryCurrentProjectOnlyChange,
  threadWorkspaceRoot,
  threadWorkspaceTag,
  searchResult,
  filteredHistoryGroups,
  onOpenHistoryHit,
  onDeleteHistoryThread,
  onExitHistory,
}: HistorySubViewProps) {
  const historyComposingRef = React.useRef(false);

  const handleHistorySearchKeyDown = React.useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      const legacyKeyCode = (e.nativeEvent as KeyboardEvent & { keyCode?: number }).keyCode;
      if (
        isImeComposing({
          isComposing: e.nativeEvent.isComposing,
          keyCode: legacyKeyCode,
          composingTracked: historyComposingRef.current,
        })
      ) {
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (historyQuery.length > 0) {
          onHistoryQueryChange('');
        } else {
          onExitHistory();
        }
      }
    },
    [historyQuery, onExitHistory, onHistoryQueryChange],
  );

  return (
    <div className="sudex-subview" data-testid="sudex-history-view">
      <div className="sudex-history-searchbar">
        <div className="sudex-subview-inner">
          <TextField
            aria-label="搜索历史对话"
            leading={<Search size={14} strokeWidth={1.7} />}
            type="search"
            autoFocus
            placeholder="输入中文短词（如 证书、端口）或片段秒搜…"
            value={historyQuery}
            onChange={(e) => onHistoryQueryChange(e.target.value)}
            onCompositionStart={() => {
              historyComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              historyComposingRef.current = false;
            }}
            onKeyDown={handleHistorySearchKeyDown}
            data-testid="sudex-history-search-input"
            trailing={
              historyQuery ? (
                <IconButton
                  icon={<X size={13} strokeWidth={1.8} />}
                  label="清空搜索词"
                  variant="ghost"
                  size="xs"
                  onClick={() => onHistoryQueryChange('')}
                />
              ) : undefined
            }
          />
          {threadWorkspaceRoot ? (
            <div className="sudex-history-filter-bar" data-testid="sudex-history-filter-bar">
              <button
                type="button"
                className="sudex-codex-pill sudex-history-filter-pill"
                data-active={!historyCurrentProjectOnly ? 'true' : undefined}
                aria-pressed={!historyCurrentProjectOnly}
                onClick={() => onHistoryCurrentProjectOnlyChange(false)}
                data-testid="sudex-history-all-filter"
              >
                全部项目
              </button>
              <button
                type="button"
                className="sudex-codex-pill sudex-history-filter-pill"
                data-active={historyCurrentProjectOnly ? 'true' : undefined}
                aria-pressed={historyCurrentProjectOnly}
                onClick={() => onHistoryCurrentProjectOnlyChange((v) => !v)}
                data-testid="sudex-history-project-filter"
              >
                {`仅当前项目 · ${threadWorkspaceTag ?? threadWorkspaceRoot}`}
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <div className="sudex-history-body sk-scroll">
        <div className="sudex-subview-inner">
          {historyQuery.trim() ? (
            !searchResult || searchResult.query !== historyQuery.trim() ? (
              <div className="sudex-thinking-placeholder">
                <Spinner size={14} />
                <Text size="small" tone="muted">
                  正在检索本地历史…
                </Text>
              </div>
            ) : searchResult.hits.length > 0 ? (
              <Stack gap={2}>
                <Text size="small" tone="muted">
                  找到 {searchResult.hits.length} 条匹配（
                  {searchResult.matchStrategy === 'fts5Trigram'
                    ? 'FTS5 全文索引'
                    : '中文短词精准匹配'}
                  ）
                </Text>
                <div className="sudex-history-list">
                  {searchResult.hits.map((hit, idx) => (
                    <div
                      key={`${hit.threadId}-${hit.itemId ?? idx}`}
                      className="sudex-history-card"
                      onClick={(e) => {
                        if ((e.target as HTMLElement).closest('button')) return;
                        void onOpenHistoryHit(hit.threadId, hit.itemId);
                      }}
                    >
                      <div className="sudex-history-card-top">
                        <div className="sudex-history-title-btn">
                          <NavItem
                            compact
                            label={hit.threadTitle}
                            onClick={() => void onOpenHistoryHit(hit.threadId, hit.itemId)}
                            data-testid={`sudex-search-hit-${idx}`}
                          />
                        </div>
                        <Inline gap={2} wrap>
                          <Badge tone="neutral">
                            {formatProjectBadge(hit.workspaceRoot, hit.scopeLabel)}
                          </Badge>
                          <Text size="small" tone="muted">
                            {formatRelativeTime(hit.updatedAt)}
                          </Text>
                        </Inline>
                      </div>
                      <Text size="small" tone="secondary">
                        {hit.snippet}
                      </Text>
                    </div>
                  ))}
                </div>
              </Stack>
            ) : (
              <EmptyState
                icon={<Search size={18} strokeWidth={1.7} />}
                title="未找到匹配的历史记录"
                description="可尝试更短的关键词（支持 1～2 字中文短词检索）或清空搜索词浏览全部会话。"
              />
            )
          ) : filteredHistoryGroups.length > 0 ? (
            <Stack gap={5}>
              {filteredHistoryGroups.map((group) => (
                <div key={group.bucket} className="sudex-history-group">
                  <div className="sudex-history-group-title">
                    <Text size="small" tone="muted">
                      {group.label}
                    </Text>
                  </div>
                  <div className="sudex-history-list">
                    {group.threads.map((th) => (
                      <div key={th.id} className="sudex-history-row">
                        <div className="sudex-history-row-main">
                          <div className="sudex-history-title-btn">
                            <NavItem
                              compact
                              label={th.title}
                              onClick={() => void onOpenHistoryHit(th.id, null)}
                            />
                          </div>
                        </div>
                        <div className="sudex-history-row-meta">
                          <Badge tone="neutral">
                            {formatProjectBadge(th.workspaceRoot, th.scopeLabel)}
                          </Badge>
                          <span className="sudex-history-time">
                            {formatRelativeTime(th.updatedAt)}
                          </span>
                          <Tooltip content="删除此会话">
                            <IconButton
                              icon={<Trash2 size={14} strokeWidth={1.7} />}
                              label={`删除会话 ${th.title}`}
                              variant="ghost"
                              size="sm"
                              onClick={() => void onDeleteHistoryThread(th.id)}
                            />
                          </Tooltip>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </Stack>
          ) : (
            <EmptyState
              icon={<Clock size={18} strokeWidth={1.7} />}
              title="暂无历史会话"
              description="发起提问后，所有对话会自动保存在本地 SQLite 数据库中。"
            />
          )}
        </div>
      </div>
    </div>
  );
}
