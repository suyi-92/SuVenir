import {
  cloneElement,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button, IconButton, Notice, TextField } from "@sukit/core";
import { History, Pencil, Trash2 } from "lucide-react";

export interface AssistantHistorySessionItem {
  id: string;
  title: string;
  profileId?: string;
  turnCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AssistantHistoryViewProps {
  sessions: readonly AssistantHistorySessionItem[];
  activeSessionId: string | null;
  historyEnabled?: boolean;
  loading?: boolean;
  retrying?: boolean;
  error?: string;
  disabled?: boolean;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
  formatTime?: (timestamp: number) => string;
  formatError?: (reason: unknown) => string;
  onSelect(sessionId: string): void;
  onRename(sessionId: string, nextTitle: string): Promise<void>;
  onDelete(sessionId: string): Promise<void>;
  onRetry?: () => void | Promise<void>;
}

export function defaultFormatHistoryTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}-${day} ${hh}:${mm}`;
}

function defaultFormatError(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  return "历史会话操作失败。";
}

function escapeSelectorValue(val: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(val)
    : val.replace(/["\\]/gu, "\\$&");
}

function isFocusableControl(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if ("disabled" in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
    return false;
  }
  return true;
}

export function AssistantHistoryView({
  sessions,
  activeSessionId,
  historyEnabled = true,
  loading = false,
  retrying = false,
  error = "",
  disabled = false,
  renderTooltip,
  formatTime = defaultFormatHistoryTime,
  formatError = defaultFormatError,
  onSelect,
  onRename,
  onDelete,
  onRetry,
}: AssistantHistoryViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const suppressTooltipFocusRef = useRef(false);

  const [filterQuery, setFilterQuery] = useState("");
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [localError, setLocalError] = useState("");

  const anyBusy = Boolean(disabled || busyId !== null || retrying);
  const displayError = error || localError;
  const trimmedFilter = filterQuery.trim();
  const normalizedFilter = trimmedFilter.toLowerCase();
  const filteredSessions = normalizedFilter
    ? sessions.filter(item => item.title.toLowerCase().includes(normalizedFilter))
    : sessions;

  // Synchronize transient filter/inline state when sessions become empty or inline targets are filtered/removed
  if (!loading && !error && sessions.length === 0) {
    if (filterQuery !== "") setFilterQuery("");
    if (renamingId !== null) setRenamingId(null);
    if (renameDraft !== "") setRenameDraft("");
    if (deletingId !== null) setDeletingId(null);
  } else {
    if (renamingId !== null && !filteredSessions.some(item => item.id === renamingId)) {
      setRenamingId(null);
      if (renameDraft !== "") setRenameDraft("");
    }
    if (deletingId !== null && !filteredSessions.some(item => item.id === deletingId)) {
      setDeletingId(null);
    }
  }

  function focusQuietly(el: HTMLElement | null | undefined) {
    if (!el) return;
    suppressTooltipFocusRef.current = true;
    try {
      el.focus({ preventScroll: true });
    } finally {
      suppressTooltipFocusRef.current = false;
    }
  }

  const wrapTip = (
    content: string,
    element: ReactElement<{ onFocus?: (event: FocusEvent<HTMLElement>) => void }>,
  ): ReactNode => {
    if (!renderTooltip) return element;
    const originalOnFocus = element.props.onFocus;
    const guarded = cloneElement(element, {
      onFocus(event: FocusEvent<HTMLElement>) {
        if (suppressTooltipFocusRef.current) {
          event.preventDefault();
        }
        originalOnFocus?.(event);
      },
    });
    return renderTooltip(content, guarded);
  };

  function getFilterInput(): HTMLInputElement | null {
    const input = toolbarRef.current?.querySelector<HTMLInputElement>("input") ?? null;
    return isFocusableControl(input) ? input : null;
  }

  function focusRowControl(sessionId: string, role: "open" | "rename" | "delete") {
    requestAnimationFrame(() => {
      const escaped = escapeSelectorValue(`${sessionId}:${role}`);
      const candidate =
        containerRef.current?.querySelector<HTMLElement>(`[data-history-focus="${escaped}"]`)
        ?? null;
      if (isFocusableControl(candidate)) {
        focusQuietly(candidate);
        return;
      }
      focusQuietly(getFilterInput() ?? containerRef.current);
    });
  }

  function handleFilterChange(nextQuery: string) {
    setFilterQuery(nextQuery);
    const nextNormalized = nextQuery.trim().toLowerCase();
    if (!nextNormalized) return;
    if (renamingId !== null) {
      const target = sessions.find(item => item.id === renamingId);
      if (!target || !target.title.toLowerCase().includes(nextNormalized)) {
        setRenamingId(null);
        setRenameDraft("");
      }
    }
    if (deletingId !== null) {
      const target = sessions.find(item => item.id === deletingId);
      if (!target || !target.title.toLowerCase().includes(nextNormalized)) {
        setDeletingId(null);
      }
    }
  }

  function handleRootKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "Escape"
      || event.defaultPrevented
      || event.nativeEvent.isComposing
      || event.keyCode === 229
    ) {
      return;
    }

    const activeRenameVisible =
      renamingId !== null && filteredSessions.some(item => item.id === renamingId);
    const activeDeleteVisible =
      deletingId !== null && filteredSessions.some(item => item.id === deletingId);

    // Priority 1: Close active visible inline rename or delete confirmation first without clearing filterQuery
    if (activeRenameVisible || activeDeleteVisible) {
      event.preventDefault();
      event.stopPropagation();
      if (anyBusy) return;
      if (activeRenameVisible && renamingId !== null) {
        const targetId = renamingId;
        setRenamingId(null);
        setRenameDraft("");
        focusRowControl(targetId, "rename");
        return;
      }
      if (activeDeleteVisible && deletingId !== null) {
        const targetId = deletingId;
        setDeletingId(null);
        focusRowControl(targetId, "delete");
        return;
      }
    }

    // Priority 2: Clear non-empty filterQuery and restore focus to filter input
    if (sessions.length > 0 && filterQuery.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      setFilterQuery("");
      requestAnimationFrame(() => {
        (getFilterInput() ?? containerRef.current)?.focus({ preventScroll: true });
      });
      return;
    }

    // Priority 3: No inline state and empty filterQuery -> bubble to AssistantShell to return to chat
  }

  async function commitRename(sessionId: string) {
    if (busyId !== null) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setLocalError("请输入会话标题。");
      return;
    }
    setBusyId(sessionId);
    setLocalError("");
    let renamed = false;
    try {
      await onRename(sessionId, trimmed);
      setRenamingId(null);
      setRenameDraft("");
      renamed = true;
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusyId(null);
      if (renamed) {
        focusRowControl(sessionId, "open");
      }
    }
  }

  async function confirmDelete(sessionId: string) {
    if (busyId !== null) return;
    const wasFiltering = filterQuery.length > 0;
    const currentIdx = filteredSessions.findIndex(item => item.id === sessionId);
    const neighborId =
      (currentIdx >= 0
        ? (filteredSessions[currentIdx + 1]?.id ?? filteredSessions[currentIdx - 1]?.id)
        : undefined) ?? null;

    setBusyId(sessionId);
    setLocalError("");
    let deleted = false;
    try {
      await onDelete(sessionId);
      setDeletingId(null);
      deleted = true;
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusyId(null);
      if (deleted) {
        requestAnimationFrame(() => {
          if (wasFiltering) {
            const filterInput = getFilterInput();
            if (filterInput) {
              filterInput.focus({ preventScroll: true });
              return;
            }
          }
          if (neighborId) {
            const escaped = escapeSelectorValue(`${neighborId}:open`);
            const neighborBtn =
              containerRef.current?.querySelector<HTMLElement>(
                `[data-history-focus="${escaped}"]`,
              ) ?? null;
            if (isFocusableControl(neighborBtn)) {
              neighborBtn.focus({ preventScroll: true });
              return;
            }
          }
          (getFilterInput() ?? containerRef.current)?.focus({ preventScroll: true });
        });
      }
    }
  }

  return (
    <div
      ref={containerRef}
      className="ai-assistant-history ui-scroll-area"
      role="region"
      aria-label="历史会话列表"
      tabIndex={-1}
      onKeyDown={handleRootKeyDown}
    >
      {!historyEnabled && (
        <Notice tone="info">已关闭保存新会话历史，已有记录仍可查看和管理。</Notice>
      )}
      {displayError && (
        <div className="ai-assistant-history-error">
          <Notice tone="danger" announce>{displayError}</Notice>
          {error && onRetry && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={retrying}
              onClick={() => {
                setLocalError("");
                void onRetry();
              }}
            >
              重试读取
            </Button>
          )}
        </div>
      )}

      {sessions.length > 0 && (
        <div ref={toolbarRef} className="ai-assistant-history-toolbar">
          <TextField
            label="筛选历史会话"
            hideLabel
            icon="search"
            placeholder="搜索历史会话…"
            value={filterQuery}
            onChange={event => handleFilterChange(event.target.value)}
            trailing={
              trimmedFilter ? (
                <span className="ai-assistant-history-clear">
                  {wrapTip(
                    "清除筛选",
                    <IconButton
                      type="button"
                      label="清除筛选"
                      icon="close"
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setFilterQuery("");
                        requestAnimationFrame(() => {
                          (getFilterInput() ?? containerRef.current)?.focus({
                            preventScroll: true,
                          });
                        });
                      }}
                    />,
                  )}
                </span>
              ) : undefined
            }
          />
        </div>
      )}

      {loading && !sessions.length ? (
        <p role="status" className="ai-assistant-history-status">
          正在读取历史会话…
        </p>
      ) : !sessions.length && !error ? (
        <div className="ai-assistant-empty">
          <History size={24} aria-hidden="true" />
          <p>暂无已保存的历史会话。</p>
        </div>
      ) : sessions.length > 0 && !filteredSessions.length ? (
        <p role="status" className="ai-assistant-history-status">
          未找到匹配「{trimmedFilter}」的历史会话。
        </p>
      ) : (
        <ul className="ai-assistant-history-list" role="list" aria-label="AI 历史会话">
          {filteredSessions.map(item => {
            const isActive = item.id === activeSessionId;
            const isRenaming = renamingId === item.id;
            const isDeleting = deletingId === item.id;
            const isRowBusy = busyId === item.id;
            return (
              <li
                key={item.id}
                className="ai-assistant-history-item"
                data-active={isActive || undefined}
              >
                {isRenaming ? (
                  <form
                    className="ai-assistant-history-rename"
                    onSubmit={event => {
                      event.preventDefault();
                      void commitRename(item.id);
                    }}
                  >
                    <TextField
                      label="重命名会话"
                      hideLabel
                      maxLength={60}
                      value={renameDraft}
                      disabled={anyBusy}
                      onChange={event => setRenameDraft(event.target.value)}
                      autoFocus
                    />
                    <div className="ai-assistant-history-inline-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={anyBusy}
                        onClick={() => {
                          setRenamingId(null);
                          setRenameDraft("");
                          focusRowControl(item.id, "rename");
                        }}
                      >
                        取消
                      </Button>
                      <Button
                        type="submit"
                        size="sm"
                        loading={isRowBusy}
                        disabled={anyBusy || !renameDraft.trim()}
                      >
                        保存标题
                      </Button>
                    </div>
                  </form>
                ) : (
                  <>
                    <div className="ai-assistant-history-row">
                      <div className="ai-assistant-history-open-wrap ai-assistant-history-open">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          fullWidth
                          data-history-focus={`${item.id}:open`}
                          aria-current={isActive ? "true" : undefined}
                          disabled={anyBusy}
                          onClick={() => onSelect(item.id)}
                        >
                          <span className="ai-assistant-history-open-body">
                            <span className="ai-assistant-history-title" title={item.title}>
                              {item.title}
                            </span>
                            <span className="ai-assistant-history-meta-row">
                              {isActive && (
                                <span className="ai-assistant-history-current-badge">当前</span>
                              )}
                              <span className="ai-assistant-history-meta">
                                {formatTime(item.updatedAt)} · {item.turnCount} 轮
                              </span>
                            </span>
                          </span>
                        </Button>
                      </div>
                      <div className="ai-assistant-row-actions">
                        <span className="ai-assistant-row-action-slot">
                          {wrapTip(
                            "重命名会话",
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              data-icon-only
                              data-history-focus={`${item.id}:rename`}
                              aria-label={`重命名 ${item.title}`}
                              disabled={anyBusy}
                              onClick={() => {
                                setDeletingId(null);
                                setRenamingId(item.id);
                                setRenameDraft(item.title);
                              }}
                            >
                              <Pencil size={14} aria-hidden="true" />
                            </Button>,
                          )}
                        </span>
                        <span
                          className="ai-assistant-row-action-slot"
                          data-active={isDeleting ? "true" : undefined}
                        >
                          {wrapTip(
                            "删除会话",
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              data-icon-only
                              data-history-focus={`${item.id}:delete`}
                              aria-label={`删除 ${item.title}`}
                              disabled={anyBusy}
                              onClick={() => {
                                setRenamingId(null);
                                setDeletingId(prev => (prev === item.id ? null : item.id));
                              }}
                            >
                              <Trash2 size={14} aria-hidden="true" />
                            </Button>,
                          )}
                        </span>
                      </div>
                    </div>
                    {isDeleting && (
                      <div
                        className="ai-assistant-history-confirm"
                        role="group"
                        aria-label={`确认删除 ${item.title}`}
                      >
                        <span>删除这条历史会话？</span>
                        <div className="ai-assistant-history-inline-actions">
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={anyBusy}
                            autoFocus
                            onClick={() => {
                              setDeletingId(null);
                              focusRowControl(item.id, "delete");
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="danger"
                            loading={isRowBusy}
                            disabled={anyBusy}
                            onClick={() => void confirmDelete(item.id)}
                          >
                            确认删除
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
