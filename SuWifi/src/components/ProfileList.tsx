import {useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react';
import {EmptyState, isImeComposingEvent} from '@sukit/primitives';
import {WifiOff} from 'lucide-react';
import {allowed} from '../domain/profiles';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {currentDraft, draftDirty, linkMatchesProfile, ready} from '../state/selectors';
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
  const tabStop = active < 0 ? 0 : active;
  const movable = rows.filter(r => allowed(r.profile)).length;
  const list = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const [drop, setDrop] = useState<{rowId: string; index: number} | null>(null);
  const before = useRef<Map<string, number> | null>(null);
  const disabled = !ready(state);
  const offline = state.adapters.find(a => a.adapterGuid === state.selectedAdapter)?.offline;
  const signalUnavailable = offline ? '网卡已离线' : state.link?.radio === 'off' ? '无线射频已关闭' : undefined;
  const cached = state.scan?.state === 'cached' || state.scan?.state === 'unconfirmedCache';
  const changeLabel = draft && state.dirty && draftDirty(draft, state.saved, state.pendingOpen) ? '未保存更改' :
    state.dirty ? '其他网卡有未保存更改' : state.service?.installed && state.selectedAdapter === state.saved?.adapter &&
      !draft?.reservedMissing.length ? '无未保存更改' : undefined;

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

  function moveFromToolbar(index: number) {
    const viewport = list.current;
    if (!viewport || active < 0) return;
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
        if (['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) move(destinations[e.key], rows[index].rowId);
      } else focus(Math.max(0, Math.min(rows.length - 1, destinations[e.key])));
    }
  }

  let number = 0;
  const source = drop ? rows.findIndex(r => r.rowId === drop.rowId) : -1;
  const emptyTitle = state.adapterError ? '无线配置不可用' : offline ? '网卡已离线' :
    state.refreshing || (state.selectedAdapter && !state.displayedAdapter) ? '正在读取配置…' :
    !state.selectedAdapter ? '未发现无线网卡' : '没有已保存的无线配置';
  return (
    <section className="panel profiles" aria-label="轮询白名单" aria-busy={state.refreshing}>
      <ProfileToolbar draft={draft} disabled={disabled || !!drop} active={active} movable={movable}
        changeLabel={changeLabel} move={moveFromToolbar} bySignal={actions.bySignal} />
      {(!state.displayedAdapter && !offline) || !rows.length ? (
        <EmptyState icon={<WifiOff size={24} />} title={emptyTitle}
          description={offline ? '设备恢复后刷新即可继续编辑。' : undefined} />
      ) : (
        <div className="profile-scroll" ref={list} role="list" aria-label="已保存的无线配置"
          onKeyDown={keyDown} onPointerMove={pointerMove} onPointerUp={end}
          onLostPointerCapture={cancelDrag} onPointerCancel={cancelDrag}>
          <div className="profile-columns" aria-hidden="true"><span>顺序</span><span>网络与配置</span><span>认证 / 准入</span>
            <span title={cached ? state.scan?.notice : undefined}>{cached && '缓存 · '}信号</span>
          </div>
          {rows.map((row, i) => (
            <ProfileRow key={row.rowId} row={row} current={linkMatchesProfile(state.link, row.profile)}
              number={row.checked ? ++number : 0} active={i === active} tabStop={i === tabStop} disabled={disabled}
              connecting={state.connecting === row.rowId}
              connectDisabled={disabled || state.reconciling || !!state.connecting || state.link?.radio === 'off'}
              signalUnavailable={signalUnavailable} onConnect={() => actions.connectProfile(row.rowId)}
              dragging={i === source} insertion={drop && i === drop.index && source !== i ? (source < i ? 'after' : 'before') : undefined}
              onDragStart={e => start(e, row.rowId)} onFocus={() => actions.focus(row.rowId)}
              onToggle={() => actions.toggle(row.rowId)} />
          ))}
        </div>
      )}
    </section>
  );
}
