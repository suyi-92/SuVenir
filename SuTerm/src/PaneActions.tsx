import { useEffect, useState } from "react";
import { Button, Dialog, Notice, SelectField } from "@mono-ui/core";
import type { SplitDirection, SplitDivider } from "./workspace";

interface PaneSession {
  id: string;
  host: { name: string };
  number: number;
}

interface PaneActionsProps {
  session: PaneSession | null;
  sessions: readonly PaneSession[];
  canDetach: boolean;
  dividers: readonly SplitDivider[];
  onResize: (id: string, ratio: number) => void;
  onDismiss: () => void;
  onDetach: (id: string) => string | null;
  onClose: (id: string) => void;
  onMove: (id: string, targetId: string, direction: SplitDirection) => string | null;
}

export function PaneActions({ session, sessions, canDetach, dividers, onResize, onDismiss, onDetach, onClose, onMove }: PaneActionsProps) {
  const [targetId, setTargetId] = useState("");
  const [direction, setDirection] = useState<SplitDirection>("horizontal");
  const [error, setError] = useState<string | null>(null);
  const [dividerId, setDividerId] = useState("");
  const targets = sessions.filter(item => item.id !== session?.id);
  const target = targets.find(item => item.id === targetId) ?? targets[0];
  const divider = dividers.find(item => item.id === dividerId) ?? dividers[0];
  const ratioLabel = divider?.direction === "horizontal" ? "左右分屏比例" : "上下分屏比例";

  function resizeDivider(ratio: number) {
    if (divider) onResize(divider.id, Math.max(divider.minRatio, Math.min(divider.maxRatio, ratio)));
  }

  useEffect(() => {
    setTargetId("");
    setDirection("horizontal");
    setError(null);
    setDividerId("");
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
          {divider && (
            <div className="pane-actions-ratio" role="group" aria-label="分屏比例">
              {dividers.length > 1 && (
                <SelectField
                  label="调整分隔线"
                  value={divider.id}
                  onValueChange={setDividerId}
                  options={dividers.map((item, index) => ({
                    value: item.id,
                    label: `${item.direction === "horizontal" ? "左右" : "上下"}分屏 ${index + 1}`,
                  }))}
                />
              )}
              <p className="pane-actions-ratio-label">{ratioLabel} · 前面板 {Math.round(divider.ratio * 100)}%</p>
              <div className="pane-actions-buttons">
                <Button
                  size="sm"
                  aria-label={`${ratioLabel}，缩小前面板`}
                  disabled={divider.ratio <= divider.minRatio}
                  onClick={() => resizeDivider(divider.ratio - 0.05)}
                >
                  缩小前面板
                </Button>
                <Button size="sm" aria-label={`${ratioLabel}，均分`} onClick={() => resizeDivider(0.5)}>均分</Button>
                <Button
                  size="sm"
                  aria-label={`${ratioLabel}，扩大前面板`}
                  disabled={divider.ratio >= divider.maxRatio}
                  onClick={() => resizeDivider(divider.ratio + 0.05)}
                >
                  扩大前面板
                </Button>
              </div>
            </div>
          )}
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
