import {useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode} from 'react';
import {Button, EmptyState, isImeComposingEvent, Tooltip, useScrollArea, type MenuItemEntry} from '@sukit/primitives';
import {Check, ChevronDown, ChevronRight, Plus, RotateCcw, Wifi, WifiOff} from 'lucide-react';
import {allowed} from '../domain/profiles';
import {normalize} from '../domain/settings';
import {
  buildGridTemplateColumns,
  buildResponsiveGridTemplates,
  clampColumnWidth,
  COLUMN_SPECS,
  defaultColumnLayout,
  isDefaultColumnLayout,
  loadColumnLayout,
  saveColumnLayout,
  type ColumnId,
  type ColumnLayout,
} from '../domain/tableColumns';
import type {NearbyNetwork} from '../runtime/contracts';
import {copyToClipboard} from '../runtime/contextMenuGuard';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {canonicalSsidKey, compareRowsBySignal} from '../state/reducer';
import {currentDraft, draftDirty, linkMatchesProfile, ready} from '../state/selectors';
import {DesktopContextMenu} from './DesktopContextMenu';
import {ProfileRow, shortNearbyAuth, Signal} from './ProfileRow';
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

interface ColResizeState {
  pointerId: number;
  colId: ColumnId;
  startX: number;
  startWidth: number;
}

interface ColDragState {
  pointerId: number;
  colId: ColumnId;
  startX: number;
  dragging: boolean;
  targetIdx: number | null;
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
  const [colLayout, setColLayout] = useState<ColumnLayout>(() => loadColumnLayout());
  const [colDrop, setColDrop] = useState<{colId: ColumnId; targetIdx: number} | null>(null);

  useEffect(() => {
    setViewSort('priority');
  }, [state.selectedAdapter]);

  const updateColLayout = (updater: (prev: ColumnLayout) => ColumnLayout) => {
    setColLayout(prev => {
      const next = updater(prev);
      saveColumnLayout(next);
      return next;
    });
  };

  const priorityNumbers = useMemo(() => {
    let n = 0;
    const map = new Map<string, number>();
    for (const r of baseRows) {
      if (r.checked) map.set(r.rowId, ++n);
    }
    return map;
  }, [baseRows]);

  const movable = baseRows.filter(r => allowed(r.profile)).length;
  const list = useRef<HTMLDivElement>(null);
  const listScrollRef = useScrollArea(list);
  const headerRef = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const colResize = useRef<ColResizeState | null>(null);
  const colDrag = useRef<ColDragState | null>(null);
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

  const {mismatchByRowId, mismatchQualityByRowId, nearbyNetworks} = useMemo(() => {
    const mismatchMap = new Map<string, NearbyNetwork>();
    const mismatchQualities = new Map<string, number>();
    const claimedNearbyHex = new Set<string>();
    const rawNearby = (!signalUnavailable && state.scan?.nearby) ? state.scan.nearby : [];
    const nearbyByHex = new Map<string, NearbyNetwork>();
    const nearbyBySsid = new Map<string, NearbyNetwork>();
    for (const net of rawNearby) {
      const hex = normalize(net.ssidHex);
      if (hex && !nearbyByHex.has(hex)) nearbyByHex.set(hex, net);
      if (net.ssid && !nearbyBySsid.has(net.ssid)) nearbyBySsid.set(net.ssid, net);
    }

    const boundHexes = new Set<string>();
    const boundKeys = new Set<string>();
    for (const r of baseRows) {
      const isCurrent = linkMatchesProfile(state.link, r.profile);
      const hasBoundSignal = (r.live ?? r.scanned) !== null;
      if (isCurrent || hasBoundSignal) {
        const hex = normalize(r.profile.ssidHex);
        if (hex) boundHexes.add(hex);
        const key = canonicalSsidKey(r.profile.ssid, r.profile.ssidHex);
        if (key) boundKeys.add(key);
      }
    }
    for (const r of baseRows) {
      const isCurrent = linkMatchesProfile(state.link, r.profile);
      const hasBoundSignal = (r.live ?? r.scanned) !== null;
      if (isCurrent || hasBoundSignal) continue;
      if (scanReady && !r.scanStale && r.profile.metadataError === 0 && r.profile.availability !== 'missing' && r.profile.availability !== 'unreadable') {
        const hex = normalize(r.profile.ssidHex);
        const key = canonicalSsidKey(r.profile.ssid, r.profile.ssidHex);
        if ((hex && boundHexes.has(hex)) || (key && boundKeys.has(key))) continue;
        const matched = (hex && nearbyByHex.get(hex)) || (key && nearbyBySsid.get(key)) || nearbyBySsid.get(r.profile.name);
        if (matched) {
          mismatchMap.set(r.rowId, matched);
          mismatchQualities.set(r.rowId, matched.quality);
          claimedNearbyHex.add(normalize(matched.ssidHex));
        }
      }
    }

    const savedHex = new Set(baseRows.map(r => normalize(r.profile.ssidHex)).filter(Boolean));
    const savedNames = new Set(baseRows.flatMap(r => [r.profile.name, r.profile.ssid]).filter(Boolean));
    const filteredNearby = rawNearby.filter(
      n => !claimedNearbyHex.has(normalize(n.ssidHex)) && !savedHex.has(normalize(n.ssidHex)) && !savedNames.has(n.ssid),
    );

    return {
      mismatchByRowId: mismatchMap,
      mismatchQualityByRowId: mismatchQualities,
      nearbyNetworks: filteredNearby,
    };
  }, [baseRows, scanReady, signalUnavailable, state.link, state.scan]);

  const rows = useMemo(() => {
    if (viewSort === 'priority') return baseRows;
    return [...baseRows].sort((a, b) => {
      if (viewSort === 'signalDesc' || viewSort === 'signalAsc') {
        const cmp = compareRowsBySignal(a, b, state.link, viewSort === 'signalDesc' ? 'desc' : 'asc', mismatchQualityByRowId);
        return cmp || a.profile.name.localeCompare(b.profile.name, 'zh-CN');
      }
      const cmp = a.profile.name.localeCompare(b.profile.name, 'zh-CN');
      return viewSort === 'nameAsc' ? cmp : -cmp;
    });
  }, [baseRows, mismatchQualityByRowId, state.link, viewSort]);

  const active = rows.findIndex(r => r.rowId === draft?.activeRow);
  const tabStop = active < 0 ? 0 : active;

  function focus(index: number) {
    if (!list.current) return;
    const el = elements(list.current)[index];
    el?.focus({preventScroll: true});
    el?.scrollIntoView({block: 'nearest'});
  }

  function move(index: number, rowId = draft?.activeRow) {
    if (!list.current || !rowId || disabled || index < 0 || index >= movable) return;
    const sourceIdx = baseRows.findIndex(r => r.rowId === rowId);
    if (sourceIdx < 0 || sourceIdx === index || sourceIdx >= movable) return;
    if (viewSort !== 'priority') setViewSort('priority');
    before.current = new Map(elements(list.current).map(el => [el.dataset.rowId!, el.getBoundingClientRect().top]));
    actions.move(rowId, index);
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
    if (current) {
      drag.current = null;
      cancelAnimationFrame(current.frame);
      if (current.handle.hasPointerCapture(current.pointerId)) current.handle.releasePointerCapture(current.pointerId);
      setDrop(null);
    }
    if (colResize.current) {
      colResize.current = null;
      document.body.style.removeProperty('cursor');
    }
    if (colDrag.current) {
      colDrag.current = null;
      setColDrop(null);
    }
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

  function startColResize(e: PointerEvent<HTMLSpanElement>, colId: ColumnId, colIndex: number) {
    if (e.button !== 0 || !e.isPrimary || !headerRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const cells = Array.from(headerRef.current.querySelectorAll<HTMLElement>('.col-cell'));
    const cell = cells[colIndex];
    if (!cell) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    document.body.style.cursor = 'col-resize';
    colResize.current = {
      pointerId: e.pointerId,
      colId,
      startX: e.clientX,
      startWidth: cell.getBoundingClientRect().width,
    };
  }

  function moveColResize(e: PointerEvent<HTMLSpanElement>) {
    const activeResize = colResize.current;
    if (!activeResize || activeResize.pointerId !== e.pointerId) return;
    const dx = e.clientX - activeResize.startX;
    const nextWidth = clampColumnWidth(activeResize.colId, activeResize.startWidth + dx);
    updateColLayout(prev => ({...prev, widths: {...prev.widths, [activeResize.colId]: nextWidth}}));
  }

  function stopColResize() {
    if (!colResize.current) return;
    colResize.current = null;
    document.body.style.removeProperty('cursor');
  }

  function endColResize(e: PointerEvent<HTMLSpanElement>) {
    if (!colResize.current || colResize.current.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    stopColResize();
  }

  function startColDrag(e: PointerEvent<HTMLDivElement>, colId: ColumnId) {
    if (e.button !== 0 || !e.isPrimary || colResize.current) return;
    if (e.target instanceof Element && e.target.closest('.col-resizer')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    colDrag.current = {
      pointerId: e.pointerId,
      colId,
      startX: e.clientX,
      dragging: false,
      targetIdx: null,
    };
  }

  function moveColDrag(e: PointerEvent<HTMLDivElement>) {
    const activeDrag = colDrag.current;
    if (!activeDrag || activeDrag.pointerId !== e.pointerId || !headerRef.current) return;
    if (!activeDrag.dragging) {
      if (Math.abs(e.clientX - activeDrag.startX) < 5) return;
      activeDrag.dragging = true;
    }
    const cells = Array.from(headerRef.current.querySelectorAll<HTMLElement>('.col-cell'))
      .filter(el => el.dataset.colId !== activeDrag.colId);
    const hit = cells.findIndex(el => {
      const rect = el.getBoundingClientRect();
      return e.clientX < rect.left + rect.width / 2;
    });
    const targetIdx = hit < 0 ? cells.length : hit;
    if (targetIdx !== activeDrag.targetIdx) {
      activeDrag.targetIdx = targetIdx;
      setColDrop({colId: activeDrag.colId, targetIdx});
    }
  }

  function endColDrag(e: PointerEvent<HTMLDivElement>, colId: ColumnId) {
    const activeDrag = colDrag.current;
    if (!activeDrag || activeDrag.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    colDrag.current = null;
    setColDrop(null);
    if (!activeDrag.dragging) {
      if (COLUMN_SPECS[colId].sortable) cycleColumnSort(colId);
      return;
    }
    if (activeDrag.targetIdx !== null) {
      const targetIdx = activeDrag.targetIdx;
      updateColLayout(prev => {
        const currentIdx = prev.order.indexOf(activeDrag.colId);
        if (currentIdx < 0 || currentIdx === targetIdx) return prev;
        const nextOrder = prev.order.filter(id => id !== activeDrag.colId);
        nextOrder.splice(targetIdx, 0, activeDrag.colId);
        return {...prev, order: nextOrder};
      });
    }
  }

  function keyDown(e: KeyboardEvent<HTMLDivElement>) {
    if (isImeComposingEvent(e.nativeEvent)) return;
    if (drag.current || colDrag.current || colResize.current) {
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

  function cycleColumnSort(col: ColumnId) {
    if (col === 'guard') setViewSort('priority');
    else if (col === 'signal') setViewSort(prev => prev === 'signalDesc' ? 'signalAsc' : prev === 'signalAsc' ? 'priority' : 'signalDesc');
    else if (col === 'name') setViewSort(prev => prev === 'nameAsc' ? 'nameDesc' : prev === 'nameDesc' ? 'priority' : 'nameAsc');
  }

  function renderHeaderLabel(colId: ColumnId) {
    const spec = COLUMN_SPECS[colId];
    const arrow = colId === 'guard'
      ? (viewSort === 'priority' ? '↑' : '')
      : colId === 'name'
        ? (viewSort === 'nameAsc' ? '↑' : viewSort === 'nameDesc' ? '↓' : '')
        : colId === 'signal'
          ? (viewSort === 'signalDesc' ? '↓' : viewSort === 'signalAsc' ? '↑' : '')
          : '';
    return (
      <>
        {colId === 'signal' && (
          <i className="signal-cache-dot" data-visible={cached || undefined} aria-hidden="true" />
        )}
        <span className="col-label-text">{spec.label}</span>
        {spec.sortable && (
          <span className="col-sort-arrow" data-visible={Boolean(arrow) || undefined} aria-hidden="true">
            {arrow || '↓'}
          </span>
        )}
      </>
    );
  }

  function headerTitle(colId: ColumnId) {
    const dragHint = ' · 按住可拖动换列，拖动右缘调整列宽';
    if (colId === 'guard') return '点击按守护优先级顺序显示' + dragHint;
    if (colId === 'name') return '点击按网络名称排序浏览' + dragHint;
    if (colId === 'signal') {
      const prefix = cached ? (state.scan?.notice || '当前显示最近缓存信号。') + ' ' : '';
      return prefix + '点击按信号强弱排序浏览' + dragHint;
    }
    return COLUMN_SPECS[colId].label + dragHint;
  }

  const source = drop ? rows.findIndex(r => r.rowId === drop.rowId) : -1;
  const colDragSourceIdx = colDrop ? colLayout.order.indexOf(colDrop.colId) : -1;
  const emptyTitle = state.adapterError ? '无线配置不可用' : offline ? '网卡已离线' :
    state.refreshing || (state.selectedAdapter && !state.displayedAdapter) ? '正在读取配置…' :
    !state.selectedAdapter ? '未发现无线网卡' : '没有已保存的无线配置';
  const canAddNearby = Boolean(runtimeSupportsAdd(actions) && !disabled && !state.addingWifi && !state.forgettingWifi && !state.connecting);
  const canForgetSaved = Boolean(actions.canForgetProfiles && typeof actions.requestForgetWifi === 'function');
  const forgetDisabled = disabled || state.reconciling || state.addingWifi || state.forgettingWifi || Boolean(state.readTimeout);
  const refreshDisabled = state.busy || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow || state.refreshing;
  const gridTemplate = useMemo(() => buildGridTemplateColumns(colLayout), [colLayout]);
  const responsiveTemplates = useMemo(() => buildResponsiveGridTemplates(colLayout.order), [colLayout.order]);
  const hasCustomColumns = !isDefaultColumnLayout(colLayout);
  const headerMenuItems: MenuItemEntry[] = [
    {type: 'label', id: 'hdr-label', label: '列表排序与列布局'},
    {
      id: 'sort-priority',
      label: '按守护优先级顺序显示',
      icon: viewSort === 'priority' ? <Check size={15} /> : undefined,
      onSelect: () => setViewSort('priority'),
    },
    {
      id: 'sort-signal-desc',
      label: '按信号由强到弱排序',
      icon: viewSort === 'signalDesc' ? <Check size={15} /> : undefined,
      onSelect: () => setViewSort('signalDesc'),
    },
    {
      id: 'sort-signal-asc',
      label: '按信号由弱到强排序',
      icon: viewSort === 'signalAsc' ? <Check size={15} /> : undefined,
      onSelect: () => setViewSort('signalAsc'),
    },
    {
      id: 'sort-name-asc',
      label: '按网络名称 A → Z 排序',
      icon: viewSort === 'nameAsc' ? <Check size={15} /> : undefined,
      onSelect: () => setViewSort('nameAsc'),
    },
    {
      id: 'sort-name-desc',
      label: '按网络名称 Z → A 排序',
      icon: viewSort === 'nameDesc' ? <Check size={15} /> : undefined,
      onSelect: () => setViewSort('nameDesc'),
    },
    {type: 'separator', id: 'sep-reset-cols'},
    {
      id: 'reset-cols',
      label: '恢复默认列宽与列顺序',
      icon: <RotateCcw size={15} />,
      disabled: !hasCustomColumns,
      onSelect: () => updateColLayout(() => defaultColumnLayout()),
    },
  ];

  return (
    <section className="panel profiles" aria-label="已保存的 Wi-Fi" aria-busy={state.refreshing}>
      <ProfileToolbar draft={draft} disabled={disabled || !!drop} movable={movable}
        changeLabel={changeLabel}
        hasCustomColumns={hasCustomColumns}
        onResetColumns={() => updateColLayout(() => defaultColumnLayout())}
        bySignal={actions.bySignal} />
      {(!state.displayedAdapter && !offline) || (!rows.length && !nearbyNetworks.length) ? (
        <EmptyState icon={<WifiOff size={24} />} title={emptyTitle}
          description={offline ? '设备恢复后刷新即可继续编辑。' : undefined} />
      ) : (
        <div
          className="profile-scroll"
          ref={listScrollRef}
          role="list"
          aria-label="已保存的无线配置"
          style={{
            '--suwifi-table-cols': gridTemplate,
            '--suwifi-table-cols-narrow': responsiveTemplates.narrow,
            '--suwifi-table-cols-xs': responsiveTemplates.compact,
          } as CSSProperties}
          onKeyDown={keyDown}
          onPointerMove={pointerMove}
          onPointerUp={end}
          onLostPointerCapture={cancelDrag}
          onPointerCancel={cancelDrag}
        >
          <DesktopContextMenu label="列表排序与列布局" items={headerMenuItems}>
            <div
              ref={headerRef}
              className="profile-columns"
              aria-hidden="true"
            >
            {colLayout.order.map((colId, colIdx) => {
              const spec = COLUMN_SPECS[colId];
              const isSortActive = (colId === 'guard' && viewSort === 'priority')
                || (colId === 'name' && (viewSort === 'nameAsc' || viewSort === 'nameDesc'))
                || (colId === 'signal' && (viewSort === 'signalDesc' || viewSort === 'signalAsc'));
              const colInsert = colDrop && colIdx === colDrop.targetIdx && colDragSourceIdx !== colIdx
                ? (colDragSourceIdx < colIdx ? 'after' : 'before')
                : undefined;
              return (
                <div
                  key={colId}
                  data-col-id={colId}
                  data-align={spec.align}
                  data-active={isSortActive || undefined}
                  data-cached={colId === 'signal' && cached ? 'true' : undefined}
                  data-col-dragging={colDrop?.colId === colId || undefined}
                  data-col-insert={colInsert}
                  className={spec.sortable ? 'col-cell col-sortable' : 'col-cell'}
                  title={headerTitle(colId)}
                  onPointerDown={e => startColDrag(e, colId)}
                  onPointerMove={moveColDrag}
                  onPointerUp={e => endColDrag(e, colId)}
                  onLostPointerCapture={() => {
                    colDrag.current = null;
                    setColDrop(null);
                  }}
                  onPointerCancel={() => {
                    colDrag.current = null;
                    setColDrop(null);
                  }}
                >
                  <span className="col-label">{renderHeaderLabel(colId)}</span>
                  <span
                    className="col-resizer"
                    title="左右拖动调整列宽（双击恢复默认）"
                    onPointerDown={e => startColResize(e, colId, colIdx)}
                    onPointerMove={moveColResize}
                    onPointerUp={endColResize}
                    onPointerCancel={stopColResize}
                    onLostPointerCapture={stopColResize}
                    onDoubleClick={e => {
                      e.stopPropagation();
                      updateColLayout(prev => {
                        const nextWidths = {...prev.widths};
                        delete nextWidths[colId];
                        return {...prev, widths: nextWidths};
                      });
                    }}
                  />
                </div>
              );
            })}
            </div>
          </DesktopContextMenu>
          {rows.map((row, i) => {
            const baseIdx = baseRows.findIndex(r => r.rowId === row.rowId);
            const rowMovable = baseIdx >= 0 && baseIdx < movable;
            const mismatch = mismatchByRowId.get(row.rowId);
            return (
              <ProfileRow key={row.rowId} row={row} columns={colLayout.order}
                current={linkMatchesProfile(state.link, row.profile)}
                number={priorityNumbers.get(row.rowId) ?? 0} active={i === active} tabStop={i === tabStop} disabled={disabled}
                connecting={state.connecting === row.rowId}
                connectDisabled={disabled || state.reconciling || !!state.connecting || state.addingWifi || state.forgettingWifi || state.link?.radio === 'off'}
                scanReady={scanReady && !row.scanStale}
                signalUnavailable={signalUnavailable}
                mismatchNetwork={mismatch}
                canUpdateMismatch={canAddNearby}
                canMoveTop={rowMovable && baseIdx > 0}
                canMoveUp={rowMovable && baseIdx > 0}
                canMoveDown={rowMovable && baseIdx < movable - 1}
                onMoveTop={() => move(0, row.rowId)}
                onMoveUp={() => move(baseIdx - 1, row.rowId)}
                onMoveDown={() => move(baseIdx + 1, row.rowId)}
                onConnect={() => actions.connectProfile(row.rowId)}
                onUpdateMismatch={mismatch ? () => actions.openAddWifi(mismatch, row.profile.name) : undefined}
                dragging={i === source} insertion={drop && i === drop.index && source !== i ? (source < i ? 'after' : 'before') : undefined}
                onDragStart={e => start(e, row.rowId)}
                onDragLost={cancelDrag}
                onFocus={() => actions.focus(row.rowId)}
                onToggle={() => actions.toggle(row.rowId)}
                onRefresh={() => { void actions.refresh(); }}
                refreshDisabled={refreshDisabled}
                onForget={canForgetSaved ? () => actions.requestForgetWifi(row.rowId) : undefined}
                forgetDisabled={forgetDisabled} />
            );
          })}
          {nearbyNetworks.length > 0 && (
            <div className="nearby-section" role="group" aria-label="附近其他可用网络">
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
                  <Wifi size={14} />
                  <strong>附近其他网络</strong>
                  <span className="nearby-count-badge">{nearbyNetworks.length}</span>
                </div>
                <span className="nearby-toggle-text">{nearbyOpen ? '收起' : '展开'}</span>
              </div>
              {nearbyOpen && (
                <div className="nearby-list">
                  {nearbyNetworks.map(net => {
                    const addable = net.connectable && (net.security === 'personal' || net.security === 'open' || net.security === 'enhancedOpen');
                    const nearbyCells: Record<ColumnId, ReactNode> = {
                      guard: (
                        <div key="guard" className="nearby-lead">
                          <span className="nearby-new-dot" aria-hidden="true">+</span>
                        </div>
                      ),
                      name: (
                        <div key="name" className="nearby-name">
                          <strong title={net.ssid}>{net.ssid}</strong>
                        </div>
                      ),
                      auth: (
                        <span key="auth" className="nearby-auth">{shortNearbyAuth(net)}</span>
                      ),
                      signal: (
                        <Signal key="signal" quality={net.quality} />
                      ),
                      actions: (
                        <div key="actions" className="nearby-actions">
                          <span className="row-connect-slot">
                            {addable ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                className="nearby-add-btn"
                                disabled={!canAddNearby}
                                icon={<Plus size={13} />}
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
                          </span>
                        </div>
                      ),
                    };
                    const nearbyMenuItems: MenuItemEntry[] = [
                      {type: 'label', id: 'nearby-title', label: net.ssid},
                      {
                        id: 'nearby-add',
                        label: addable ? '添加并配置此网络…' : net.security === 'enterprise' ? '企业 802.1X 需在系统设置配网' : '暂不支持此加密制式',
                        icon: <Plus size={15} />,
                        disabled: !addable || !canAddNearby,
                        onSelect: () => actions.openAddWifi(net),
                      },
                      {type: 'separator', id: 'sep-nearby'},
                      {
                        id: 'nearby-copy',
                        action: 'copy',
                        label: '复制网络名称',
                        onSelect: () => copyToClipboard(net.ssid),
                      },
                      {
                        id: 'nearby-refresh',
                        action: 'refresh',
                        label: '刷新无线列表',
                        disabled: refreshDisabled,
                        onSelect: () => { void actions.refresh(); },
                      },
                    ];
                    return (
                      <DesktopContextMenu key={net.ssidHex} label={net.ssid + ' 快捷操作'} items={nearbyMenuItems}>
                        <div className="nearby-row" data-security={net.security}>
                          {colLayout.order.map(colId => nearbyCells[colId])}
                        </div>
                      </DesktopContextMenu>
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
