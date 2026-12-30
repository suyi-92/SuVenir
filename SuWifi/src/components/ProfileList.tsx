import {useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react';
import {Badge, Button, EmptyState, isImeComposingEvent, Tooltip} from '@sukit/primitives';
import {ChevronDown, ChevronRight, Plus, Wifi, WifiOff} from 'lucide-react';
import {allowed} from '../domain/profiles';
import {normalize} from '../domain/settings';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {compareRowsBySignal} from '../state/reducer';
import {currentDraft, draftDirty, linkMatchesProfile, ready} from '../state/selectors';
import {nearbyAuthLabel} from './AddWifiDialog';
import {ProfileRow, Signal} from './ProfileRow';
import {ProfileToolbar} from './ProfileToolbar';

interface Drag {
  handle: HTMLSpanElement;
  pointerId: number;
  rowId: string;
  startX: number;
  startY: number;
  y: number;
  target: number | null;
  frame: number;
}

function elements(list: HTMLDivElement) {
  return Array.from(list.querySelectorAll<HTMLElement>('[data-row-id]'));
}

type ViewSort = 'priority' | 'signalDesc' | 'signalAsc' | 'nameAsc' | 'nameDesc';

export function ProfileList({state, actions}: {state: WindowState; actions: Controller}) {
  const draft = currentDraft(state);
  const baseRows = draft?.rows ?? [];
  const [viewSort, setViewSort] = useState<ViewSort>('priority');
  const [nearbyOpen, setNearbyOpen] = useState(true);
  useEffect(() => {
    setViewSort('priority');
  }, [state.selectedAdapter]);

  const priorityNumbers = useMemo(() => {
    let n = 0;
    const map = new Map<string, number>();
    for (const r of baseRows) {
      if (r.checked) map.set(r.rowId, ++n);
    }
    return map;
  }, [baseRows]);

  const rows = useMemo(() => {
    if (viewSort === 'priority') return baseRows;
    return [...baseRows].sort((a, b) => {
      if (viewSort === 'signalDesc' || viewSort === 'signalAsc') {
        const cmp = compareRowsBySignal(a, b, state.link, viewSort === 'signalDesc' ? 'desc' : 'asc');
        return cmp || a.profile.name.localeCompare(b.profile.name, 'zh-CN');
      }
      const cmp = a.profile.name.localeCompare(b.profile.name, 'zh-CN');
      return viewSort === 'nameAsc' ? cmp : -cmp;
    });
  }, [baseRows, state.link, viewSort]);

  const baseActive = baseRows.findIndex(r => r.rowId === draft?.activeRow);
  const active = rows.findIndex(r => r.rowId === draft?.activeRow);
  const tabStop = active < 0 ? 0 : active;
  const movable = baseRows.filter(r => allowed(r.profile)).length;
  const list = useRef<HTMLDivElement>(null);
  const nearbyRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<{rowId: string; index: number} | null>(null);
  const before = useRef<Map<string, number> | null>(null);
  const disabled = !ready(state);
  const offline = state.adapters.find(a => a.adapterGuid === state.selectedAdapter)?.offline;
  const signalUnavailable = offline ? '网卡已离线' : state.link?.radio === 'off' ? '无线射频已关闭' : undefined;
  const scanReady = Boolean(
    !signalUnavailable
    && draft?.hasScanned
    && !draft.scanInvalidated
    && state.scan
    && state.scan.adapterGuid === state.displayedAdapter
    && (state.scan.state === 'fresh' || state.scan.state === 'cached'),
  );
  const cached = state.scan?.state === 'cached' || state.scan?.state === 'unconfirmedCache';
  const changeLabel = draft && state.dirty && draftDirty(draft, state.saved, state.pendingOpen) ? '未保存更改' :
    state.dirty ? '其他网卡有未保存更改' : state.service?.installed && state.selectedAdapter === state.saved?.adapter &&
      !draft?.reservedMissing.length ? '无未保存更改' : undefined;

  const {inRangeCount, outOfRangeCount, canSortBySignal} = useMemo(() => {
    let inRange = 0;
    let outRange = 0;
    for (const r of baseRows) {
      const present = linkMatchesProfile(state.link, r.profile) || (r.live ?? r.scanned) !== null;
      if (present) inRange++;
      else if (scanReady && !r.scanStale) outRange++;
    }
    const movableRows = baseRows.slice(0, movable);
    const alreadySorted = movableRows.every((r, idx) =>
      idx === 0 || compareRowsBySignal(movableRows[idx - 1], r, state.link, 'desc') <= 0,
    );
    return {
      inRangeCount: scanReady ? inRange : undefined,
      outOfRangeCount: scanReady ? outRange : undefined,
      canSortBySignal: movable > 1 && inRange > 0 && !alreadySorted,
    };
  }, [baseRows, movable, scanReady, state.link]);

  const nearbyNetworks = useMemo(() => {
    if (!state.scan?.nearby?.length || signalUnavailable) return [];
    const savedHex = new Set(baseRows.map(r => normalize(r.profile.ssidHex)).filter(Boolean));
    const savedNames = new Set(baseRows.flatMap(r => [r.profile.name, r.profile.ssid]).filter(Boolean));
    return state.scan.nearby.filter(n => !savedHex.has(normalize(n.ssidHex)) && !savedNames.has(n.ssid));
  }, [baseRows, signalUnavailable, state.scan]);

  function focus(index: number) {
    if (!list.current) return;
    const el = elements(list.current)[index];
    el?.focus({preventScroll: true});
    el?.scrollIntoView({block: 'nearest'});
  }

  function move(index: number, rowId = draft?.activeRow) {
    if (!list.current || !rowId || disabled || index < 0 || index >= movable) return;
    const source = baseRows.findIndex(r => r.rowId === rowId);
    if (source < 0 || source === index || source >= movable) return;
    if (viewSort !== 'priority') setViewSort('priority');
    before.current = new Map(elements(list.current).map(el => [el.dataset.rowId!, el.getBoundingClientRect().top]));
    actions.move(rowId, index);
  }

  function moveFromToolbar(index: number) {
    const viewport = list.current;
    if (!viewport || baseActive < 0) return;
    if (viewSort !== 'priority') {
      setViewSort('priority');
      move(index);
      return;
    }
    const row = elements(viewport)[active];
    const bounds = row.getBoundingClientRect();
    if (bounds.bottom <= viewport.firstElementChild!.getBoundingClientRect().bottom ||
        bounds.top >= viewport.getBoundingClientRect().bottom) {
      row.focus({preventScroll: true});
      row.scrollIntoView({block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
      return;
    }
    move(index);
  }

  useLayoutEffect(() => {
    const previous = before.current;
    if (!list.current || !previous) return;
    before.current = null;
    const items = elements(list.current);
    const selected = items[active];
    selected?.focus({preventScroll: true});
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    selected?.scrollIntoView({block: 'nearest', behavior: reduceMotion ? 'instant' : 'smooth'});
    for (const item of items) {
      const top = previous.get(item.dataset.rowId!);
      item.getAnimations().forEach(a => a.cancel());
      const dy = (top ?? 0) - item.getBoundingClientRect().top;
      if (!reduceMotion && top != null && dy && Math.abs(dy) <= list.current.clientHeight) {
        item.animate([{transform: 'translateY(' + dy + 'px)'}, {transform: 'none'}], {duration: 140, easing: 'ease-out'});
      }
    }
  }, [rows, active]);

  useLayoutEffect(() => {
    const viewport = list.current;
    if (!viewport) return;
    const selected = viewport.querySelector<HTMLElement>('[data-active="true"]');
    if (selected && selected.offsetTop + selected.offsetHeight > viewport.clientHeight) {
      viewport.scrollTop = selected.offsetTop - viewport.firstElementChild!.getBoundingClientRect().height;
    }
    const observer = new ResizeObserver(() => {
      if (viewport.contains(document.activeElement)) document.activeElement?.scrollIntoView({block: 'nearest'});
    });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [state.displayedAdapter]);

  function cancelDrag() {
    const current = drag.current;
    if (!current) return;
    drag.current = null;
    cancelAnimationFrame(current.frame);
    if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
    setDrop(null);
  }

  useEffect(() => {
    window.addEventListener('blur', cancelDrag);
    return () => {
      window.removeEventListener('blur', cancelDrag);
      cancelDrag();
    };
  }, [state.listGeneration]);

  function start(e: PointerEvent<HTMLSpanElement>, rowId: string) {
    if (disabled || drag.current || e.button !== 0 || !e.isPrimary) return;
    if (viewSort !== 'priority') setViewSort('priority');
    e.preventDefault();
    e.currentTarget.closest<HTMLElement>('[data-row-id]')?.focus({preventScroll: true});
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = {handle: e.currentTarget, rowId, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY, y: e.clientY, target: null, frame: 0};
  }

  function locate() {
    const current = drag.current;
    const viewport = list.current;
    if (!current || !viewport) return;
    const {bottom} = viewport.getBoundingClientRect();
    const top = viewport.firstElementChild!.getBoundingClientRect().bottom;
    const y = current.y;
    const items = elements(viewport).slice(0, movable).filter(el => el.dataset.rowId !== current.rowId);
    const hit = items.findIndex(el => {
      const rect = el.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    const index = hit < 0 ? items.length : hit;
    if (index !== current.target) {
      current.target = index;
      setDrop({rowId: current.rowId, index});
    }
    const speed = y < top + 32 ? -10 : y > bottom - 32 ? 10 : 0;
    cancelAnimationFrame(current.frame);
    if (speed) {
      const prior = viewport.scrollTop;
      viewport.scrollTop += speed;
      if (prior !== viewport.scrollTop) current.frame = requestAnimationFrame(locate);
    }
  }

  function pointerMove(e: PointerEvent) {
    const current = drag.current;
    if (!current || current.pointerId !== e.pointerId) return;
    if (current.target === null && Math.hypot(e.clientX - current.startX, e.clientY - current.startY) < 5) return;
    current.y = e.clientY;
    locate();
  }

  function end(e: PointerEvent) {
    const current = drag.current;
    if (!current || current.pointerId !== e.pointerId) return;
    cancelDrag();
    if (current.target !== null) move(current.target, current.rowId);
  }

  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposingEvent(e.nativeEvent)) return;
    if (drag.current) {
      e.preventDefault();
      if (e.key === 'Escape') cancelDrag();
      return;
    }
    if (disabled || e.ctrlKey || e.metaKey) return;
    if (e.target instanceof Element && e.target.closest('.nearby-section, .profile-columns')) return;
    const button = e.target instanceof Element && e.target.closest('button, [role="checkbox"]');
    if (button && e.key === ' ') return;
    const rowId = e.target instanceof Element && e.target.closest<HTMLElement>('[data-row-id]')?.dataset.rowId;
    const index = rowId ? rows.findIndex(row => row.rowId === rowId) : active;
    if (index < 0) return;
    const rowHeight = elements(e.currentTarget)[index]?.offsetHeight || 44;
    const header = e.currentTarget.firstElementChild!.getBoundingClientRect().height;
    const page = Math.max(1, Math.floor((e.currentTarget.clientHeight - header) / rowHeight));
    const destinations: Record<string, number> = {
      ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: rows.length - 1,
      PageUp: index - page, PageDown: index + page,
    };
    if (e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) {
        focus(index);
        actions.toggle(rows[index].rowId);
      }
    } else if (Object.hasOwn(destinations, e.key)) {
      e.preventDefault();
      if (e.altKey) {
        if (['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) {
          const baseIndex = baseRows.findIndex(r => r.rowId === rows[index].rowId);
          const targetIdx = e.key === 'Home' ? 0 : e.key === 'ArrowUp' ? baseIndex - 1 : baseIndex + 1;
          move(targetIdx, rows[index].rowId);
        }
      } else focus(Math.max(0, Math.min(rows.length - 1, destinations[e.key])));
    }
  }

  const viewSortLabel = viewSort === 'signalDesc' ? '信号强 → 弱'
    : viewSort === 'signalAsc' ? '信号弱 → 强'
    : viewSort === 'nameAsc' ? '名称 A → Z'
    : viewSort === 'nameDesc' ? '名称 Z → A'
    : undefined;

  function cycleColumnSort(col: 'priority' | 'name' | 'signal') {
    if (col === 'priority') setViewSort('priority');
    else if (col === 'signal') setViewSort(prev => prev === 'signalDesc' ? 'signalAsc' : prev === 'signalAsc' ? 'priority' : 'signalDesc');
    else setViewSort(prev => prev === 'nameAsc' ? 'nameDesc' : prev === 'nameDesc' ? 'priority' : 'nameAsc');
  }

  function jumpToNearby() {
    setNearbyOpen(true);
    requestAnimationFrame(() => {
      nearbyRef.current?.scrollIntoView({
        block: 'start',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
  }

  const source = drop ? rows.findIndex(r => r.rowId === drop.rowId) : -1;
  const emptyTitle = state.adapterError ? '无线配置不可用' : offline ? '网卡已离线' :
    state.refreshing || (state.selectedAdapter && !state.displayedAdapter) ? '正在读取配置…' :
    !state.selectedAdapter ? '未发现无线网卡' : '没有已保存的无线配置';
  const canAddNearby = Boolean(runtimeSupportsAdd(actions) && !disabled && !state.addingWifi && !state.connecting);
  return (
    <section className="panel profiles" aria-label="已保存的 Wi-Fi" aria-busy={state.refreshing}>
      <ProfileToolbar draft={draft} disabled={disabled || !!drop} active={baseActive} movable={movable}
        changeLabel={changeLabel} inRangeCount={inRangeCount} outOfRangeCount={outOfRangeCount}
        nearbyCount={nearbyNetworks.length} onJumpNearby={jumpToNearby}
        canSortBySignal={canSortBySignal} viewSortLabel={viewSortLabel}
        onResetViewSort={() => setViewSort('priority')}
        move={moveFromToolbar} bySignal={actions.bySignal}
        sortOrderBySignal={() => {
          setViewSort('priority');
          actions.sortOrderBySignal();
        }} />
      {(!state.displayedAdapter && !offline) || (!rows.length && !nearbyNetworks.length) ? (
        <EmptyState icon={<WifiOff size={24} />} title={emptyTitle}
          description={offline ? '设备恢复后刷新即可继续编辑。' : undefined} />
      ) : (
        <div className="profile-scroll" ref={list} role="list" aria-label="已保存的无线配置"
          onKeyDown={keyDown} onPointerMove={pointerMove} onPointerUp={end}
          onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag}>
          <div className="profile-columns" aria-hidden="true">
            <span className="col-sortable" data-active={viewSort === 'priority'} title="点击按守护优先级顺序显示"
              onClick={() => cycleColumnSort('priority')}>
              顺序{viewSort === 'priority' ? ' ↑' : ''}
            </span>
            <span className="col-sortable" data-active={viewSort === 'nameAsc' || viewSort === 'nameDesc'} title="点击按网络名称排序浏览"
              onClick={() => cycleColumnSort('name')}>
              网络名称{viewSort === 'nameAsc' ? ' ↑' : viewSort === 'nameDesc' ? ' ↓' : ''}
            </span>
            <span>安全类型</span>
            <span className="col-sortable col-right" data-active={viewSort === 'signalDesc' || viewSort === 'signalAsc'}
              title={(cached && state.scan?.notice ? state.scan.notice + ' ' : '') + '点击按信号强弱排序浏览'}
              onClick={() => cycleColumnSort('signal')}>
              {cached && '缓存 · '}信号{viewSort === 'signalDesc' ? ' ↓' : viewSort === 'signalAsc' ? ' ↑' : ''}
            </span>
            <span className="col-right">操作</span>
          </div>
          {rows.map((row, i) => {
            const baseIdx = baseRows.findIndex(r => r.rowId === row.rowId);
            const rowMovable = baseIdx >= 0 && baseIdx < movable;
            return (
              <ProfileRow key={row.rowId} row={row} current={linkMatchesProfile(state.link, row.profile)}
                number={priorityNumbers.get(row.rowId) ?? 0} active={i === active} tabStop={i === tabStop} disabled={disabled}
                connecting={state.connecting === row.rowId}
                connectDisabled={disabled || state.reconciling || !!state.connecting || state.addingWifi || state.link?.radio === 'off'}
                scanReady={scanReady && !row.scanStale}
                signalUnavailable={signalUnavailable}
                canMoveUp={rowMovable && baseIdx > 0}
                canMoveDown={rowMovable && baseIdx < movable - 1}
                onMoveUp={() => move(baseIdx - 1, row.rowId)}
                onMoveDown={() => move(baseIdx + 1, row.rowId)}
                onConnect={() => actions.connectProfile(row.rowId)}
                dragging={i === source} insertion={drop && i === drop.index && source !== i ? (source < i ? 'after' : 'before') : undefined}
                onDragStart={e => start(e, row.rowId)} onFocus={() => actions.focus(row.rowId)}
                onToggle={() => actions.toggle(row.rowId)} />
            );
          })}
          {nearbyNetworks.length > 0 && (
            <div ref={nearbyRef} className="nearby-section" role="group" aria-label="附近其他可用网络">
              <div
                className="nearby-header"
                role="button"
                tabIndex={0}
                aria-expanded={nearbyOpen}
                onClick={() => setNearbyOpen(v => !v)}
                onKeyDown={e => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setNearbyOpen(v => !v);
                  }
                }}
              >
                <div className="nearby-heading">
                  {nearbyOpen ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                  <Wifi size={15} />
                  <strong>附近其他可用网络</strong>
                  <span className="nearby-count-badge">未保存 · {nearbyNetworks.length}</span>
                  <span className="nearby-subtitle">与上方已保存的 Wi-Fi 区分展示，添加后即可连接或勾选守护</span>
                </div>
                <span className="nearby-toggle-text">{nearbyOpen ? '收起' : '展开'}</span>
              </div>
              {nearbyOpen && (
                <div className="nearby-list">
                  {nearbyNetworks.map(net => {
                    const addable = net.connectable && (net.security === 'personal' || net.security === 'open' || net.security === 'enhancedOpen');
                    return (
                      <div key={net.ssidHex} className="nearby-row" data-security={net.security}>
                        <div className="nearby-lead">
                          <span className="nearby-new-dot" aria-hidden="true">+</span>
                        </div>
                        <div className="nearby-name">
                          <strong>{net.ssid}</strong>
                          <span className="nearby-unsaved-pill">未保存</span>
                          {net.security === 'open' && <Badge tone="warning">无加密</Badge>}
                        </div>
                        <span className="nearby-auth">{nearbyAuthLabel(net)}</span>
                        <Signal quality={net.quality} />
                        <div className="nearby-actions">
                          {addable ? (
                            <Button
                              size="sm"
                              variant="secondary"
                              className="nearby-add-btn"
                              disabled={!canAddNearby}
                              icon={<Plus size={14} />}
                              title={'添加并配置 ' + net.ssid}
                              aria-label={'添加 ' + net.ssid}
                              onClick={() => actions.openAddWifi(net)}
                            >
                              添加
                            </Button>
                          ) : net.security === 'enterprise' ? (
                            <Tooltip content="802.1X 企业网络需证书或域账号认证，请先在 Windows 系统网络设置完成首次连接，保存后将自动同步至上方已保存列表。">
                              <span className="nearby-system-note">需系统配网</span>
                            </Tooltip>
                          ) : (
                            <span className="nearby-system-note">暂不支持</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function runtimeSupportsAdd(actions: Controller): boolean {
  return typeof actions.openAddWifi === 'function';
}
