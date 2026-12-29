import {Button, Toggle} from '@sukit/primitives';
import {ArrowDown, ArrowUp, ArrowUpToLine, ListOrdered} from 'lucide-react';
import type {AdapterDraft} from '../state/model';

interface Props {
  draft?: AdapterDraft;
  disabled: boolean;
  active: number;
  movable: number;
  move: (index: number) => void;
  bySignal: (checked: boolean) => void;
}

export function ProfileToolbar({draft, disabled, active, movable, move, bySignal}: Props) {
  const count = draft?.rows.filter(r => r.checked).length ?? 0;
  const reserved = draft?.reservedMissing.length ?? 0;
  const locked = disabled || active < 0 || active >= movable;
  return (
    <div className="profile-toolbar">
      <div className="list-heading">
        <h2><ListOrdered size={18} />轮询白名单</h2>
        <span className="selected-count">已选 <b>{count}</b> / {draft?.rows.length ?? 0}</span>
        {reserved > 0 && <span className="reserved">保留 {reserved} 个名额</span>}
      </div>
      <div className="list-tools">
        <Toggle label="故障时优先强信号" checked={draft?.settings.bySignal ?? false}
          size="sm" onCheckedChange={bySignal} disabled={disabled} />
        <div className="sort-tools">
          <Button size="sm" disabled={locked || active === 0} icon={<ArrowUpToLine size={14} />} onClick={() => move(0)}>置顶</Button>
          <Button size="sm" disabled={locked || active === 0} icon={<ArrowUp size={14} />} onClick={() => move(active - 1)}>上移</Button>
          <Button size="sm" disabled={locked || active === movable - 1} icon={<ArrowDown size={14} />} onClick={() => move(active + 1)}>下移</Button>
        </div>
      </div>
    </div>
  );
}
