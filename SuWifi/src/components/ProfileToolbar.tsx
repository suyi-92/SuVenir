import {Button, Toggle} from '@sukit/primitives';
import {ArrowDown, ArrowDownWideNarrow, ArrowUp, ArrowUpToLine, ListOrdered} from 'lucide-react';
import type {AdapterDraft} from '../state/model';

interface Props {
  draft?: AdapterDraft;
  disabled: boolean;
  active: number;
  movable: number;
  changeLabel?: string;
  inRangeCount?: number;
  outOfRangeCount?: number;
  nearbyCount?: number;
  onJumpNearby?: () => void;
  canSortBySignal?: boolean;
  viewSortLabel?: string;
  onResetViewSort?: () => void;
  move: (index: number) => void;
  bySignal: (checked: boolean) => void;
  sortOrderBySignal: () => void;
}

export function ProfileToolbar({
  draft,
  disabled,
  active,
  movable,
  changeLabel,
  inRangeCount,
  outOfRangeCount,
  nearbyCount,
  onJumpNearby,
  canSortBySignal = false,
  viewSortLabel,
  onResetViewSort,
  move,
  bySignal,
  sortOrderBySignal,
}: Props) {
  const count = draft?.rows.filter(r => r.checked).length ?? 0;
  const total = draft?.rows.length ?? 0;
  const row = active >= 0 && active < movable ? draft?.rows[active] : undefined;
  const target = row && '调序目标 · ' + row.profile.name;
  const reserved = draft?.reservedMissing.length ?? 0;
  const locked = disabled || active < 0 || active >= movable;
  return (
    <div className="profile-toolbar">
      <div className="list-heading">
        <h2><ListOrdered size={18} />已保存的 Wi-Fi</h2>
        {inRangeCount !== undefined && outOfRangeCount !== undefined && total > 0 && (
          <span className="presence-summary" title="绿点代表当前在信号范围内可直接连接；未搜到的已保存网络仍可预先勾选守护">
            <i className="presence-dot" data-state="online" aria-hidden="true" />
            在场 <b>{inRangeCount}</b>
            {outOfRangeCount > 0 && <> · 未搜到 {outOfRangeCount}</>}
          </span>
        )}
        {nearbyCount !== undefined && nearbyCount > 0 && onJumpNearby && (
          <button
            type="button"
            className="nearby-jump-pill"
            title="展开并定位到下方周围搜到的未保存无线网络"
            onClick={onJumpNearby}
          >
            附近未保存 · {nearbyCount} ↓
          </button>
        )}
        <Button size="sm" variant="ghost" className="sort-by-signal-btn"
          disabled={disabled || !canSortBySignal}
          icon={<ArrowDownWideNarrow size={14} />}
          title="将所有可守护的已保存 Wi-Fi 一键按信号从强到弱重排（未搜到的自动沉底）"
          onClick={sortOrderBySignal}>
          按信号排顺序
        </Button>
        {changeLabel && <span className="change-label">{changeLabel}</span>}
        {viewSortLabel && onResetViewSort && (
          <button type="button" className="view-sort-pill" onClick={onResetViewSort} title="点击切回守护优先级顺序">
            视图：{viewSortLabel} ×
          </button>
        )}
        <span className="selected-count">已选 <b>{count}</b> / 可选 {movable}{total > movable && ' · 共 ' + total}</span>
        {reserved > 0 && <span className="reserved">保留 {reserved} 个名额</span>}
      </div>
      <div className="list-tools">
        <Toggle label="故障时优先强信号" checked={draft?.settings.bySignal ?? false}
          size="sm" onCheckedChange={bySignal} disabled={disabled} />
        <span className="sort-target" title={target}>{active < 0 ? <span>点击行或拖动手柄调整顺序</span> :
          <>调序项：<span>{row?.profile.name ?? '不可调序'}</span>{row && !row.checked && '（未勾选）'}</>}</span>
        <div className="sort-tools">
          <Button size="sm" title={target} disabled={locked || active === 0} icon={<ArrowUpToLine size={14} />} onClick={() => move(0)}>置顶</Button>
          <Button size="sm" title={target} disabled={locked || active === 0} icon={<ArrowUp size={14} />} onClick={() => move(active - 1)}>上移</Button>
          <Button size="sm" title={target} disabled={locked || active === movable - 1} icon={<ArrowDown size={14} />} onClick={() => move(active + 1)}>下移</Button>
        </div>
      </div>
    </div>
  );
}
