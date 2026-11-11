import { useEffect, useState } from "react";
import { Button, Dialog, Notice, SelectField } from "@mono-ui/core";
import type { SplitDirection } from "./workspace";

interface PaneSession {
  id: string;
  host: { name: string };
  number: number;
}

interface PaneActionsProps {
  session: PaneSession | null;
  sessions: readonly PaneSession[];
  canDetach: boolean;
  onDismiss: () => void;
  onDetach: (id: string) => string | null;
  onClose: (id: string) => void;
  onMove: (id: string, targetId: string, direction: SplitDirection) => string | null;
}

export function PaneActions({ session, sessions, canDetach, onDismiss, onDetach, onClose, onMove }: PaneActionsProps) {
  const [targetId, setTargetId] = useState("");
  const [direction, setDirection] = useState<SplitDirection>("horizontal");
  const [error, setError] = useState<string | null>(null);
  const targets = sessions.filter(item => item.id !== session?.id);
  const target = targets.find(item => item.id === targetId) ?? targets[0];

  useEffect(() => {
    setTargetId("");
    setDirection("horizontal");
    setError(null);
  }, [session?.id]);

  return (
    <Dialog
      open={session !== null}
      onOpenChange={open => { if (!open) onDismiss(); }}
      title="面板操作"
      description={session ? `${session.host.name} 会话 ${session.number}` : undefined}
      footer={<Button variant="secondary" onClick={onDismiss}>关闭</Button>}
    >
      {session && (
        <div className="pane-actions">
          <div className="pane-actions-buttons">
            <Button disabled={!canDetach} onClick={() => setError(onDetach(session.id))}>移至独立标签</Button>
            <Button onClick={() => onClose(session.id)}>关闭面板</Button>
          </div>
          {targets.length > 0 && (
            <form onSubmit={event => {
              event.preventDefault();
              if (target) setError(onMove(session.id, target.id, direction));
            }}>
              <SelectField
                label="目标面板"
                value={target?.id ?? ""}
                onValueChange={value => { setTargetId(value); setError(null); }}
                options={targets.map(item => ({ value: item.id, label: `${item.host.name} 会话 ${item.number}` }))}
              />
              <SelectField
                label="放置方向"
                value={direction}
                onValueChange={value => { setDirection(value as SplitDirection); setError(null); }}
                options={[{ value: "horizontal", label: "左右" }, { value: "vertical", label: "上下" }]}
              />
              {error && <Notice tone="warning">{error}</Notice>}
              <Button type="submit">移动面板</Button>
            </form>
          )}
        </div>
      )}
    </Dialog>
  );
}
