import type {PointerEventHandler, ReactNode} from 'react';
import {Badge, Button, Checkbox, Tooltip, type MenuItemEntry} from '@sukit/primitives';
import {ArrowDown, ArrowUp, ArrowUpToLine, GripVertical, KeyRound, LockKeyhole, ShieldCheck, ShieldOff, Wifi} from 'lucide-react';
import {authLabel, canConnect, lockHint, lockReason} from '../domain/profiles';
import type {ColumnId} from '../domain/tableColumns';
import type {NearbyNetwork} from '../runtime/contracts';
import {copyToClipboard} from '../runtime/contextMenuGuard';
import type {ProfileRow as Row} from '../state/model';
import {DesktopContextMenu} from './DesktopContextMenu';

export function shortNearbyAuth(network: Pick<NearbyNetwork, 'auth' | 'security'>): string {
  if (network.security === 'open') return '开放网络';
  if (network.security === 'enhancedOpen') return 'OWE';
  if (network.security === 'enterprise') return '企业 802.1X';
  if (network.auth === 'WPA3SAE') return 'WPA3';
  if (network.auth === 'WPA2PSK') return 'WPA2';
  if (network.auth === 'WPAPSK') return 'WPA';
  return '受限制式';
}

interface Props {
  row: Row;
  columns: readonly ColumnId[];
  number: number;
  current: boolean;
  active: boolean;
  tabStop: boolean;
  connecting: boolean;
  connectDisabled: boolean;
  scanReady: boolean;
  signalUnavailable?: string;
  mismatchNetwork?: NearbyNetwork;
  canUpdateMismatch?: boolean;
  canMoveTop: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveTop: () => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onConnect: () => void;
  onUpdateMismatch?: () => void;
  dragging: boolean;
  insertion?: 'before' | 'after';
  disabled: boolean;
  onDragStart: PointerEventHandler<HTMLSpanElement>;
  onDragLost?: () => void;
  onFocus: () => void;
  onToggle: () => void;
  onRefresh?: () => void;
  refreshDisabled?: boolean;
  onForget?: () => void;
  forgetDisabled?: boolean;
}

export function Signal({
  quality,
  unavailable,
  outOfRange = false,
}: {
  quality: number | null;
  unavailable?: string;
  outOfRange?: boolean;
}) {
  if (unavailable) {
    return (
      <span className="signal" data-empty="true" title={unavailable}>
        <span className="signal-bars-slot" aria-hidden="true" />
        <span className="signal-value-slot">—</span>
      </span>
    );
  }
  if (quality == null) {
    return (
      <span className="signal" data-empty="true" title={outOfRange ? '当前周围未扫描到此热点信号' : '暂未扫描到信号'}>
        {outOfRange ? (
          <span className="signal-bars" data-tone="muted" aria-hidden="true">
            {[0, 25, 50, 75].map(level => <i key={level} data-lit={false} />)}
          </span>
        ) : (
          <span className="signal-bars-slot" aria-hidden="true" />
        )}
        <span className="signal-value-slot">—</span>
      </span>
    );
  }
  const tone = quality >= 60 ? 'positive' : quality >= 30 ? 'warning' : 'danger';
  return (
    <span className="signal" data-tone={tone}>
      <span className="signal-bars" data-tone={tone} aria-hidden="true">
        {[0, 25, 50, 75].map(level => <i key={level} data-lit={quality > level} />)}
      </span>
      <b className="signal-value signal-value-slot">{quality}%</b>
    </span>
  );
}

export function focusAfterConnect(row: HTMLElement) {
  row.dataset.keepActive = '1';
  row.focus({preventScroll: true});
  delete row.dataset.keepActive;
}

function retainRowFocus(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    if (document.activeElement !== button) return;
    const row = button.closest<HTMLElement>('[data-row-id]');
    queueMicrotask(() => {
      if (!button.isConnected && row?.isConnected && document.activeElement === document.body) {
        focusAfterConnect(row);
      }
    });
  };
}

export function ProfileRow({
  row,
  columns,
  number,
  current,
  active,
  tabStop,
  connecting,
  connectDisabled,
  scanReady,
  signalUnavailable,
  mismatchNetwork,
  canUpdateMismatch = false,
  canMoveTop,
  canMoveUp,
  canMoveDown,
  onMoveTop,
  onMoveUp,
  onMoveDown,
  onConnect,
  onUpdateMismatch,
  dragging,
  insertion,
  disabled,
  onDragStart,
  onDragLost,
  onFocus,
  onToggle,
  onRefresh,
  refreshDisabled = false,
  onForget,
  forgetDisabled = false,
}: Props) {
  const p = row.profile;
  const reason = lockReason(p);
  const hint = reason && lockHint(p, reason);
  const rawQuality = row.live ?? row.scanned;
  const quality = rawQuality ?? (mismatchNetwork ? mismatchNetwork.quality : null);
  const inRange = current || quality !== null;
  const outOfRange = !inRange && !signalUnavailable && scanReady;
  const presenceState = mismatchNetwork
    ? 'mismatch'
    : inRange
      ? (quality !== null && quality < 35 ? 'weak' : 'online')
      : outOfRange ? 'offline' : 'unknown';
  const mismatchAddable = Boolean(
    mismatchNetwork
    && mismatchNetwork.connectable
    && (mismatchNetwork.security === 'personal' || mismatchNetwork.security === 'open' || mismatchNetwork.security === 'enhancedOpen'),
  );
  const authDisplay = mismatchNetwork
    ? `${reason ?? authLabel(p)} → ${shortNearbyAuth(mismatchNetwork)}`
    : (reason ?? authLabel(p));

  const cells: Record<ColumnId, ReactNode> = {
    guard: (
      <div key="guard" className="row-controls">
        {!reason ? <>
          <span className="row-grip" onPointerDown={onDragStart} onLostPointerCapture={onDragLost} title="按住拖动调整守护顺序">
            <GripVertical size={15} />
          </span>
          <Checkbox checked={row.checked} tabIndex={-1} label={p.name} hideLabel disabled={disabled}
            onCheckedChange={onToggle} />
          {row.checked && <span className="row-order"><b>{String(number).padStart(2, '0')}</b></span>}
        </> : <Tooltip content={hint}><span className="row-lock"><LockKeyhole size={14} /></span></Tooltip>}
      </div>
    ),
    name: (
      <div key="name" className="profile-name">
        <i className="presence-dot" data-state={presenceState}
          title={mismatchNetwork ? '现场热点加密方式已变更，请更新配置' : inRange ? '当前在信号范围内' : outOfRange ? '当前未搜到此热点信号' : '等待扫描信号'}
          aria-hidden="true" />
        <span className="name-copy" title={p.name + (p.ssid && p.ssid !== p.name ? ' · ' + p.ssid : '')}>
          <strong>{p.name}</strong>
          {p.ssid && p.ssid !== p.name && <small>{p.ssid}</small>}
        </span>
        {current && <Badge tone="positive">当前</Badge>}
        {row.identityChanged && <Badge tone="warning">身份变更</Badge>}
        {mismatchNetwork && <Badge tone="warning">加密已变更</Badge>}
      </div>
    ),
    auth: (
      <span key="auth" className="auth-copy" title={authDisplay}>{authDisplay}</span>
    ),
    signal: (
      <Signal key="signal" quality={quality} unavailable={signalUnavailable} outOfRange={outOfRange} />
    ),
    actions: (
      <div key="actions" className="row-actions">
        {!reason ? (
          <span className="row-quick-move">
            <button
              type="button"
              className="row-step"
              tabIndex={-1}
              disabled={disabled || !canMoveTop}
              title={'置顶 ' + p.name}
              aria-label={'置顶 ' + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onMoveTop();
              }}
            >
              <ArrowUpToLine size={13} />
            </button>
            <button
              type="button"
              className="row-step"
              tabIndex={-1}
              disabled={disabled || !canMoveUp}
              title={'上移 ' + p.name}
              aria-label={'上移 ' + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onMoveUp();
              }}
            >
              <ArrowUp size={13} />
            </button>
            <button
              type="button"
              className="row-step"
              tabIndex={-1}
              disabled={disabled || !canMoveDown}
              title={'下移 ' + p.name}
              aria-label={'下移 ' + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onMoveDown();
              }}
            >
              <ArrowDown size={13} />
            </button>
          </span>
        ) : <span className="row-quick-move-empty" aria-hidden="true" />}
        <span className="row-connect-slot">
          {current ? (
            <span className="row-current-state">已连接</span>
          ) : mismatchNetwork && mismatchAddable && onUpdateMismatch ? (
            <Button ref={retainRowFocus} className="profile-connect" variant="secondary" size="sm"
              disabled={!canUpdateMismatch}
              tabIndex={active ? 0 : -1}
              title={'重新配置并覆盖更新 ' + p.name}
              aria-label={(mismatchNetwork.security === 'personal' ? '更新密码 ' : '更新配置 ') + p.name}
              onDoubleClick={e => e.stopPropagation()}
              onClick={e => {
                e.stopPropagation();
                onUpdateMismatch();
              }}>
              {mismatchNetwork.security === 'personal' ? '更新密码' : '更新配置'}
            </Button>
          ) : mismatchNetwork ? (
            <span className="nearby-system-note">需系统更新</span>
          ) : canConnect(p) ? (
            <Button ref={retainRowFocus} className="profile-connect" variant="secondary" size="sm"
              disabled={disabled || (connectDisabled && !connecting)} aria-busy={connecting} aria-disabled={connecting || undefined}
              tabIndex={active ? 0 : -1}
              title={outOfRange ? '当前未扫描到信号，点击仍可尝试连接至 ' + p.name : '连接至 ' + p.name}
              aria-label={'连接 ' + p.name}
              onDoubleClick={e => e.stopPropagation()} onClick={e => {
                e.stopPropagation();
                if (!connecting) onConnect();
              }}>{connecting ? '连接中' : '连接'}</Button>
          ) : null}
        </span>
      </div>
    ),
  };

  const menuItems: MenuItemEntry[] = [
    {type: 'label', id: 'row-title', label: p.name},
  ];
  if (current) {
    menuItems.push({
      id: 'connect-current',
      label: '当前已连接此网络',
      icon: <Wifi size={15} />,
      disabled: true,
      onSelect: () => {},
    });
  } else if (mismatchNetwork && mismatchAddable && onUpdateMismatch) {
    menuItems.push({
      id: 'update-mismatch',
      label: mismatchNetwork.security === 'personal' ? '更新无线密码…' : '更新无线配置…',
      icon: <KeyRound size={15} />,
      disabled: !canUpdateMismatch,
      onSelect: onUpdateMismatch,
    });
  } else if (canConnect(p)) {
    menuItems.push({
      id: 'connect',
      label: connecting ? '正在连接…' : '连接此网络',
      icon: <Wifi size={15} />,
      disabled: disabled || (connectDisabled && !connecting) || connecting,
      onSelect: () => {
        if (!connecting) onConnect();
      },
    });
  }
  if (!reason) {
    menuItems.push({
      id: 'toggle-guard',
      label: row.checked ? '移出守护白名单' : '加入守护白名单',
      icon: row.checked ? <ShieldOff size={15} /> : <ShieldCheck size={15} />,
      disabled,
      onSelect: onToggle,
    });
    menuItems.push(
      {type: 'separator', id: 'sep-order'},
      {
        id: 'move-top',
        label: '置顶守护优先级',
        icon: <ArrowUpToLine size={15} />,
        shortcut: 'Alt+Home',
        disabled: disabled || !canMoveTop,
        onSelect: onMoveTop,
      },
      {
        id: 'move-up',
        label: '上移一位',
        icon: <ArrowUp size={15} />,
        shortcut: 'Alt+↑',
        disabled: disabled || !canMoveUp,
        onSelect: onMoveUp,
      },
      {
        id: 'move-down',
        label: '下移一位',
        icon: <ArrowDown size={15} />,
        shortcut: 'Alt+↓',
        disabled: disabled || !canMoveDown,
        onSelect: onMoveDown,
      },
    );
  } else {
    menuItems.push({
      id: 'locked-reason',
      label: '不可加入守护（' + reason + '）',
      icon: <LockKeyhole size={15} />,
      disabled: true,
      onSelect: () => {},
    });
  }
  menuItems.push(
    {type: 'separator', id: 'sep-util'},
    {
      id: 'copy-name',
      action: 'copy',
      label: '复制网络名称',
      onSelect: () => copyToClipboard(p.ssid || p.name),
    },
  );
  if (onRefresh) {
    menuItems.push({
      id: 'refresh',
      action: 'refresh',
      label: '刷新无线列表',
      disabled: refreshDisabled,
      onSelect: onRefresh,
    });
  }
  if (onForget) {
    menuItems.push(
      {type: 'separator', id: 'sep-danger'},
      {
        id: 'forget-profile',
        action: 'delete',
        label: '忘记此网络…',
        disabled: forgetDisabled || p.availability === 'missing',
        onSelect: onForget,
      },
    );
  }

  return (
    <DesktopContextMenu label={p.name + ' 快捷操作'} items={menuItems}>
      <div className="profile-row" role="listitem" tabIndex={tabStop ? 0 : -1}
        aria-label={p.name + (hint ? '，' + hint : row.checked ? '，已勾选' : '，未勾选') + (mismatchNetwork ? '，加密方式已变更' : outOfRange ? '，当前不在信号范围' : '')}
        data-row-id={row.rowId} data-active={active} data-checked={row.checked} data-locked={!!reason}
        data-in-range={inRange ? 'true' : outOfRange ? 'false' : 'unknown'}
        data-mismatch={mismatchNetwork ? 'true' : undefined}
        data-dragging={dragging} data-insert={insertion}
        onFocus={event => {
          if (event.target === event.currentTarget && event.currentTarget.dataset.keepActive !== '1') onFocus();
        }}
        onClick={event => {
          if (!(event.target instanceof Element) || event.target.closest('[role="checkbox"], button')) return;
          if (!active && document.activeElement === event.currentTarget) onFocus();
          else event.currentTarget.focus({preventScroll: true});
          if (!disabled && reason) onToggle();
        }}
        onDoubleClick={event => {
          if (!disabled && !reason && event.target instanceof Element && event.target.closest('.profile-name')) onToggle();
        }}>
        {columns.map(colId => cells[colId])}
      </div>
    </DesktopContextMenu>
  );
}
