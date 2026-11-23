import { useEffect, useState } from "react";
import { AssistantHistoryView } from "./AssistantHistoryView";
import { SuTermTooltip } from "./SuTermTooltip";
import {
  deleteAssistantHistorySession,
  listAssistantHistory,
  renameAssistantHistorySession,
  retryAssistantHistory,
  type AssistantHistorySessionSummary,
} from "./assistant-history";
import { assistantErrorText } from "./assistant-profile";

interface Props {
  visible: boolean;
  activeSessionId: string | null;
  historyRevision: number;
  historyEnabled: boolean;
  disabled?: boolean;
  onSelect(sessionId: string): void;
  onDeleted(sessionId: string): void;
}

export function AssistantHistoryList({
  visible,
  activeSessionId,
  historyRevision,
  historyEnabled,
  disabled,
  onSelect,
  onDeleted,
}: Props) {
  const [sessions, setSessions] = useState<AssistantHistorySessionSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState("");
  const [reloadToken, setReloadToken] = useState(0);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    void listAssistantHistory().then(
      items => {
        if (!cancelled) {
          setSessions(items);
          setLoading(false);
        }
      },
      reason => {
        if (!cancelled) {
          setError(assistantErrorText(reason));
          setLoading(false);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [visible, historyRevision, reloadToken]);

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

  return (
    <AssistantHistoryView
      sessions={sessions}
      activeSessionId={activeSessionId}
      historyEnabled={historyEnabled}
      loading={loading}
      retrying={retrying}
      error={error}
      disabled={disabled}
      renderTooltip={(content, child) => <SuTermTooltip content={content}>{child}</SuTermTooltip>}
      formatError={assistantErrorText}
      onSelect={onSelect}
      onRetry={retryLoad}
      onRename={async (sessionId, nextTitle) => {
        setError("");
        const updated = await renameAssistantHistorySession(sessionId, nextTitle);
        setSessions(previous => previous.map(item => (item.id === sessionId ? updated : item)));
      }}
      onDelete={async sessionId => {
        setError("");
        await deleteAssistantHistorySession(sessionId);
        setSessions(previous => previous.filter(item => item.id !== sessionId));
        onDeleted(sessionId);
      }}
    />
  );
}
