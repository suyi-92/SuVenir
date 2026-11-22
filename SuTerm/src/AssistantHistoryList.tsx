import { useEffect, useRef, useState } from "react";
import { Button, Notice, TextField } from "@sukit/core";
import { History, Pencil, Trash2 } from "lucide-react";
import { SuTermTooltip } from "./SuTermTooltip";
import { assistantErrorText } from "./assistant-profile";
import {
  deleteAssistantHistorySession, listAssistantHistory, renameAssistantHistorySession, retryAssistantHistory,
  type AssistantHistorySessionSummary,
} from "./assistant-history";

interface Props {
  visible: boolean;
  activeSessionId: string | null;
  historyRevision: number;
  historyEnabled: boolean;
  disabled?: boolean;
  onSelect(sessionId: string): void;
  onDeleted(sessionId: string): void;
}

function formatHistoryTime(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  if (sameDay) return `${hh}:${mm}`;
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${month}-${day} ${hh}:${mm}`;
}

export function AssistantHistoryList({
  visible, activeSessionId, historyRevision, historyEnabled, disabled, onSelect, onDeleted,
}: Props) {
  const [sessions, setSessions] = useState<AssistantHistorySessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    void listAssistantHistory().then(items => {
      if (!cancelled) {
        setSessions(items);
        setLoading(false);
      }
    }, reason => {
      if (!cancelled) {
        setError(assistantErrorText(reason));
        setLoading(false);
      }
    });
    return () => { cancelled = true; };
  }, [visible, historyRevision, reloadToken]);

  function focusRowControl(sessionId: string, role: "open" | "rename" | "delete") {
    requestAnimationFrame(() => {
      const target = containerRef.current?.querySelector<HTMLElement>(`[data-history-focus="${sessionId}:${role}"]`)
        ?? containerRef.current;
      target?.focus({ preventScroll: true });
    });
  }

  async function retryLoad() {
    if (retrying) return;
    setRetrying(true);
    setError("");
    try {
      await retryAssistantHistory();
    } catch {
      // Fall through so reload reports the latest error message.
    } finally {
      setRetrying(false);
      setReloadToken(value => value + 1);
    }
  }

  async function commitRename(sessionId: string) {
    if (busyId !== null) return;
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setError("请输入会话标题。");
      return;
    }
    setBusyId(sessionId);
    setError("");
    try {
      const updated = await renameAssistantHistorySession(sessionId, trimmed);
      setSessions(previous => previous.map(item => item.id === sessionId ? updated : item));
      setRenamingId(null);
      setRenameDraft("");
      focusRowControl(sessionId, "open");
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusyId(null);
    }
  }

  async function confirmDelete(sessionId: string) {
    if (busyId !== null) return;
    setBusyId(sessionId);
    setError("");
    try {
      await deleteAssistantHistorySession(sessionId);
      setSessions(previous => previous.filter(item => item.id !== sessionId));
      setDeletingId(null);
      onDeleted(sessionId);
      requestAnimationFrame(() => {
        containerRef.current?.focus({ preventScroll: true });
      });
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusyId(null);
    }
  }

  const anyBusy = Boolean(disabled || busyId !== null || retrying);

  return <div ref={containerRef} className="ai-assistant-history ui-scroll-area" role="region" aria-label="历史会话列表" tabIndex={-1}>
    {!historyEnabled && <Notice tone="info">已关闭保存新会话历史，已有记录仍可查看和管理。</Notice>}
    {error && <div className="ai-assistant-history-error">
      <Notice tone="danger" announce>{error}</Notice>
      <Button type="button" size="sm" variant="secondary" loading={retrying} onClick={() => void retryLoad()}>重试读取</Button>
    </div>}
    {loading && !sessions.length ? <p role="status" className="ai-assistant-history-status">正在读取历史会话…</p>
      : !sessions.length && !error ? <div className="ai-assistant-empty">
        <History size={24} aria-hidden="true" />
        <p>暂无已保存的历史会话。</p>
      </div> : <ul className="ai-assistant-history-list" role="list" aria-label="AI 历史会话">
        {sessions.map(item => {
          const isActive = item.id === activeSessionId;
          const isRenaming = renamingId === item.id;
          const isDeleting = deletingId === item.id;
          const isRowBusy = busyId === item.id;
          return <li key={item.id} className="ai-assistant-history-item" data-active={isActive || undefined}>
            {isRenaming ? <form className="ai-assistant-history-rename" onSubmit={event => {
              event.preventDefault();
              void commitRename(item.id);
            }} onKeyDown={event => {
              if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                event.preventDefault();
                event.stopPropagation();
                if (anyBusy) return;
                setRenamingId(null);
                setRenameDraft("");
                focusRowControl(item.id, "rename");
              }
            }}>
              <TextField label="重命名会话" hideLabel maxLength={60} value={renameDraft} disabled={anyBusy}
                onChange={event => setRenameDraft(event.target.value)} autoFocus />
              <div className="ai-assistant-history-inline-actions">
                <Button type="button" size="sm" variant="secondary" disabled={anyBusy}
                  onClick={() => {
                    setRenamingId(null);
                    setRenameDraft("");
                    focusRowControl(item.id, "rename");
                  }}>取消</Button>
                <Button type="submit" size="sm" loading={isRowBusy} disabled={anyBusy || !renameDraft.trim()}>保存标题</Button>
              </div>
            </form> : <>
              <div className="ai-assistant-history-row">
                <button type="button" className="ai-assistant-history-open"
                  data-history-focus={`${item.id}:open`}
                  aria-current={isActive ? "true" : undefined} disabled={anyBusy}
                  onClick={() => onSelect(item.id)}>
                  <span className="ai-assistant-history-title">{item.title}</span>
                  <span className="ai-assistant-history-meta">{formatHistoryTime(item.updatedAt)} · {item.turnCount} 轮</span>
                </button>
                <div className="ai-assistant-history-actions">
                  <SuTermTooltip content="重命名会话">
                    <Button type="button" size="sm" variant="ghost" data-icon-only
                      data-history-focus={`${item.id}:rename`} aria-label={`重命名 ${item.title}`}
                      disabled={anyBusy} onClick={() => {
                        setDeletingId(null);
                        setRenamingId(item.id);
                        setRenameDraft(item.title);
                      }}>
                      <Pencil size={14} aria-hidden="true" />
                    </Button>
                  </SuTermTooltip>
                  <SuTermTooltip content="删除会话">
                    <Button type="button" size="sm" variant="ghost" data-icon-only
                      data-history-focus={`${item.id}:delete`} aria-label={`删除 ${item.title}`}
                      disabled={anyBusy} onClick={() => {
                        setRenamingId(null);
                        setDeletingId(item.id);
                      }}>
                      <Trash2 size={14} aria-hidden="true" />
                    </Button>
                  </SuTermTooltip>
                </div>
              </div>
              {isDeleting && <div className="ai-assistant-history-confirm" role="group" aria-label={`确认删除 ${item.title}`}
                onKeyDown={event => {
                  if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                    event.preventDefault();
                    event.stopPropagation();
                    if (anyBusy) return;
                    setDeletingId(null);
                    focusRowControl(item.id, "delete");
                  }
                }}>
                <span>删除这条历史会话？</span>
                <div className="ai-assistant-history-inline-actions">
                  <Button type="button" size="sm" variant="secondary" disabled={anyBusy} autoFocus
                    onClick={() => {
                      setDeletingId(null);
                      focusRowControl(item.id, "delete");
                    }}>取消</Button>
                  <Button type="button" size="sm" variant="danger" loading={isRowBusy} disabled={anyBusy}
                    onClick={() => void confirmDelete(item.id)}>确认删除</Button>
                </div>
              </div>}
            </>}
          </li>;
        })}
      </ul>}
  </div>;
}
