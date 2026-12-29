import {useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react';
import {EmptyState, isImeComposingEvent} from '@sukit/primitives';
import {WifiOff} from 'lucide-react';
import {allowed} from '../domain/profiles';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {currentDraft, ready} from '../state/selectors';
import {ProfileRow} from './ProfileRow';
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

export function ProfileList({state, actions}: {state: WindowState; actions: Controller}) {
  const draft = currentDraft(state);
  const rows = draft?.rows ?? [];
  const active = rows.findIndex(r => r.rowId === draft?.activeRow);
  const movable = rows.filter(r => allowed(r.profile)).length;
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<{rowId: string; index: number} | null>(null);
  const before = useRef<Map<string, number> | null>(null);
  const disabled = !ready(state);
  const offline = state.adapters.find(a => a.adapterGuid === state.selectedAdapter)?.offline;

  function focus(index: number) {
    if (!list.current) return;
    const el = elements(list.current)[index];
    el?.focus({preventScroll: true});
    el?.scrollIntoView({block: 'nearest'});
  }

  function move(index: number, rowId = draft?.activeRow) {
    if (!list.current || !rowId || disabled || index < 0 || index >= movable) return;
    const source = rows.findIndex(r => r.rowId === rowId);
    if (source < 0 || source === index || source >= movable) return;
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
    selected?.scrollIntoView({block: 'nearest'});
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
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
      viewport.scrollTop = selected.offsetTop;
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
    const {top, bottom} = viewport.getBoundingClientRect();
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
    if (disabled || active < 0 || e.ctrlKey || e.metaKey) return;
    const rowHeight = elements(e.currentTarget)[active]?.offsetHeight || 44;
    const page = Math.max(1, Math.floor(e.currentTarget.clientHeight / rowHeight));
    const destinations: Record<string, number> = {
      ArrowUp: active - 1, ArrowDown: active + 1, Home: 0, End: rows.length - 1,
      PageUp: active - page, PageDown: active + page,
    };
    if (e.key === ' ') {
      e.preventDefault();
      if (!e.repeat) {
        focus(active);
        actions.toggle(rows[active].rowId);
      }
    } else if (Object.hasOwn(destinations, e.key)) {
      e.preventDefault();
      if (e.altKey) {
        if (['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) move(destinations[e.key]);
      } else focus(Math.max(0, Math.min(rows.length - 1, destinations[e.key])));
    }
  }

  let number = 0;
  const source = drop ? rows.findIndex(r => r.rowId === drop.rowId) : -1;
  const emptyTitle = state.adapterError ? '无线配置不可用' : offline ? '网卡已离线' :
    state.refreshing || (state.selectedAdapter && !state.displayedAdapter) ? '正在读取配置…' :
    !state.selectedAdapter ? '未发现无线网卡' : '没有已保存的无线配置';
  return (
    <section className="panel profiles" aria-label="轮询白名单">
      <ProfileToolbar draft={draft} disabled={disabled || !!drop} active={active} movable={movable}
        move={index => move(index)} bySignal={actions.bySignal} />
      {!state.displayedAdapter || !rows.length ? (
        <EmptyState icon={<WifiOff size={24} />} title={emptyTitle}
          description={offline ? '设备恢复后刷新即可继续编辑。' : undefined} />
      ) : <>
        <div className="profile-columns" aria-hidden="true"><span>顺序</span><span>网络与配置</span><span>认证 / 准入</span><span>信号</span></div>
        <div className="profile-scroll" ref={list} role="list" aria-label="已保存的无线配置"
          onKeyDown={keyDown} onPointerMove={pointerMove} onPointerUp={end}
          onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag}>
          {rows.map((row, i) => (
            <ProfileRow key={row.rowId} row={row} current={!!state.link?.connected && row.profile.name === state.link.profileName}
              number={row.checked ? ++number : 0} active={i === active} disabled={disabled}
              dragging={i === source} insertion={drop && i === drop.index && source !== i ? (source < i ? 'after' : 'before') : undefined}
              onDragStart={e => start(e, row.rowId)} onFocus={() => actions.focus(row.rowId)}
              onToggle={() => actions.toggle(row.rowId)} />
          ))}
        </div>
      </>}
    </section>
  );
}
