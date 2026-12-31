import {Button, Toggle} from '@sukit/primitives';
import {ListOrdered, RotateCcw} from 'lucide-react';
import type {AdapterDraft} from '../state/model';

interface Props {
  draft?: AdapterDraft;
  disabled: boolean;
  movable: number;
  changeLabel?: string;
  hasCustomColumns?: boolean;
  onResetColumns: () => void;
  bySignal: (checked: boolean) => void;
}

export function ProfileToolbar({
  draft,
  disabled,
  movable,
  changeLabel,
  hasCustomColumns = false,
  onResetColumns,
  bySignal,
}: Props) {
  const count = draft?.rows.filter(r => r.checked).length ?? 0;
  const total = draft?.rows.length ?? 0;
  const reserved = draft?.reservedMissing.length ?? 0;
  return (
    <div className="profile-toolbar">
      <div className="list-heading">
        <h2><ListOrdered size={17} />已保存的 Wi-Fi</h2>
        <span className="selected-count">
          已守护 <b>{count}</b> / 可选 {movable}{total > movable && ' · 共 ' + total}
        </span>
        {reserved > 0 && <span className="reserved">保留 {reserved} 个名额</span>}
        {changeLabel && <span className="change-label" title={changeLabel}>{changeLabel}</span>}
        <div className="toolbar-actions">
          <Button size="sm" variant="ghost" className="reset-columns-btn" tabIndex={-1}
            disabled={disabled || !hasCustomColumns}
            icon={<RotateCcw size={13} />}
            title="恢复默认列顺序与列宽"
            onClick={onResetColumns}>
            重置列
          </Button>
          <Toggle label="故障时优先强信号" checked={draft?.settings.bySignal ?? false}
            size="sm" onCheckedChange={bySignal} disabled={disabled} />
        </div>
      </div>
    </div>
  );
}
