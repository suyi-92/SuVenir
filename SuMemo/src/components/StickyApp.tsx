import React from 'react';
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Layers,
  Lock,
  LockOpen,
  Palette,
  Pin,
  Plus,
  X,
} from 'lucide-react';
import {
  Checkbox,
  IconButton,
  Inline,
  Popover,
  Stack,
  Text,
  ThemeProvider,
  ToastProvider,
  Tooltip,
  TooltipProvider,
  isImeComposingEvent,
  useTheme,
} from '@sukit/primitives';
import { getSuMemoClient, isTauriRuntime } from '../lib/client.ts';
import { getQuadrant } from '../lib/memoLogic.ts';
import {
  PIN_LAYER_LABELS,
  QUADRANT_META,
  type Item,
  type NoteColor,
  type PinLayer,
  type StickyWindowConfig,
  type WorkspaceSnapshot,
} from '../types.ts';
import { ColorPickerRow } from './ColorPickerRow.tsx';

const PIN_CYCLE: PinLayer[] = ['desktop_embed', 'normal', 'always_on_top'];

function nextPinLayer(current: PinLayer): PinLayer {
  const idx = PIN_CYCLE.indexOf(current);
  return PIN_CYCLE[(idx + 1) % PIN_CYCLE.length] ?? 'desktop_embed';
}

function StickyInner() {
  const client = React.useMemo(() => getSuMemoClient(), []);
  const inTauri = React.useMemo(() => isTauriRuntime(), []);
  const { setPreset, setMode } = useTheme();

  const windowId = React.useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('windowId') ?? 'sticky_welcome';
  }, []);
  const originId = `sticky-${windowId}`;

  const [snapshot, setSnapshot] = React.useState<WorkspaceSnapshot | null>(null);
  const [draftTitle, setDraftTitle] = React.useState('');
  const [draftBody, setDraftBody] = React.useState('');
  const [quickTodo, setQuickTodo] = React.useState('');
  const initializedDraftRef = React.useRef<string | null>(null);
  const saveTimerRef = React.useRef<number | null>(null);

  const loadSnapshot = React.useCallback(async () => {
    const snap = await client.snapshot();
    setSnapshot(snap);
    setPreset(snap.settings.themePreset);
    setMode(snap.settings.themeMode);
  }, [client, setMode, setPreset]);

  React.useEffect(() => {
    void loadSnapshot().finally(() => {
      if (inTauri) void client.windowReady().catch(() => {});
    });
    let unState: (() => void) | undefined;
    let unTheme: (() => void) | undefined;
    void client.onStateChanged((ev) => {
      if (ev.originWindowId === originId && ev.reason === 'item_updated') return;
      void loadSnapshot();
    }).then((fn) => {
      unState = fn;
    });
    void client.onThemeChanged((ev) => {
      setPreset(ev.themePreset);
      setMode(ev.themeMode);
    }).then((fn) => {
      unTheme = fn;
    });
    return () => {
      unState?.();
      unTheme?.();
    };
  }, [client, inTauri, loadSnapshot, originId, setMode, setPreset]);

  const stickyCfg = React.useMemo<StickyWindowConfig | null>(() => {
    if (!snapshot) return null;
    return snapshot.stickyWindows.find((w) => w.id === windowId) ?? snapshot.stickyWindows[0] ?? null;
  }, [snapshot, windowId]);

  const targetItem = React.useMemo<Item | null>(() => {
    if (!snapshot || !stickyCfg?.targetItemId) return null;
    return snapshot.items.find((it) => it.id === stickyCfg.targetItemId) ?? null;
  }, [snapshot, stickyCfg]);

  React.useEffect(() => {
    if (!targetItem) return;
    if (initializedDraftRef.current !== targetItem.id) {
      initializedDraftRef.current = targetItem.id;
      setDraftTitle(targetItem.title);
      setDraftBody(targetItem.contentMd);
    }
  }, [targetItem]);

  const persistNote = (itemId: string, title: string, contentMd: string) => {
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      void client.updateItem({ id: itemId, title, contentMd, originWindowId: originId });
    }, 220);
  };

  const patchSelf = async (patch: Partial<StickyWindowConfig>) => {
    if (!stickyCfg) return;
    if (patch.colorToken && targetItem) {
      await client.updateItem({
        id: targetItem.id,
        colorToken: patch.colorToken,
        originWindowId: originId,
      });
    }
    await client.patchSticky({
      id: stickyCfg.id,
      title: patch.title,
      colorToken: patch.colorToken,
      pinLayer: patch.pinLayer,
      clickThrough: patch.clickThrough,
      opacity: patch.opacity,
      collapsed: patch.collapsed,
      visible: patch.visible,
      originWindowId: originId,
    });
    await loadSnapshot();
  };

  const activeColor: NoteColor = targetItem?.colorToken ?? stickyCfg?.colorToken ?? 'default';
  const pinLayer: PinLayer = stickyCfg?.pinLayer ?? 'desktop_embed';
  const collapsed = stickyCfg?.collapsed ?? false;
  const opacity = stickyCfg?.opacity ?? 0.96;
  const widgetType = stickyCfg?.widgetType ?? 'note';

  const openTodos = React.useMemo(
    () => (snapshot?.items ?? []).filter((it) => it.trashedAt === null && it.kind === 'todo'),
    [snapshot],
  );

  const handleHeaderMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    if (!inTauri || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea, [data-no-drag="true"]')) return;
    e.preventDefault();
    void client.startDragging().catch(() => {});
  };

  const handleQuickTodoAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickTodo.trim();
    if (!clean) return;
    await client.createItem({
      kind: 'todo',
      title: clean,
      dueAt: Date.now() + 2 * 3600_000,
      originWindowId: originId,
    });
    setQuickTodo('');
    await loadSnapshot();
  };

  return (
    <div
      className="sm-sticky-root"
      data-sumemo-tint={activeColor}
      style={!inTauri ? { opacity } : undefined}
    >
      <header
        className="sm-sticky-header"
        onMouseDown={handleHeaderMouseDown}
      >
        <div className="sm-sticky-header-title">
          <img src="/sumemo-32.png" alt="SuMemo" className="sm-brand-icon" />
          <span>{targetItem?.title || stickyCfg?.title || 'SuMemo'}</span>
        </div>

        <div className="sm-sticky-actions" data-no-drag="true">
          <Tooltip content={`层级：${PIN_LAYER_LABELS[pinLayer]}（点击切换）`}>
            <IconButton
              size="xs"
              variant={pinLayer === 'always_on_top' ? 'accent' : 'ghost'}
              label={`切换贴片层级，当前为${PIN_LAYER_LABELS[pinLayer]}`}
              icon={pinLayer === 'desktop_embed' ? <Layers size={12} /> : <Pin size={12} />}
              onClick={() => void patchSelf({ pinLayer: nextPinLayer(pinLayer) })}
            />
          </Tooltip>

          <Popover
            title="纸色与透明度"
            align="end"
            trigger={
              <IconButton size="xs" variant="ghost" label="调整纸色与透明度" icon={<Palette size={12} />} />
            }
          >
            <Stack gap={3}>
              <ColorPickerRow
                value={activeColor}
                onChange={(colorToken) => void patchSelf({ colorToken })}
              />
              <Inline gap={2} align="center" justify="between">
                <Text size="xs" tone="secondary">
                  透明度 {Math.round(opacity * 100)}%
                </Text>
                <input
                  type="range"
                  min={45}
                  max={100}
                  value={Math.round(opacity * 100)}
                  className="sm-opacity-slider"
                  onChange={(e) => void patchSelf({ opacity: Number(e.target.value) / 100 })}
                />
              </Inline>
            </Stack>
          </Popover>

          <Tooltip content={stickyCfg?.clickThrough ? '解除鼠标穿透' : '鼠标穿透'}>
            <IconButton
              size="xs"
              variant={stickyCfg?.clickThrough ? 'accent' : 'ghost'}
              label="切换鼠标穿透"
              icon={stickyCfg?.clickThrough ? <Lock size={12} /> : <LockOpen size={12} />}
              onClick={() => void patchSelf({ clickThrough: !stickyCfg?.clickThrough })}
            />
          </Tooltip>

          <Tooltip content={collapsed ? '展开' : '折叠'}>
            <IconButton
              size="xs"
              variant="ghost"
              label={collapsed ? '展开' : '折叠'}
              icon={collapsed ? <ChevronDown size={12} /> : <ChevronUp size={12} />}
              onClick={() => void patchSelf({ collapsed: !collapsed })}
            />
          </Tooltip>

          <Tooltip content="主工作台">
            <IconButton
              size="xs"
              variant="ghost"
              label="打开主工作台"
              icon={<ExternalLink size={12} />}
              onClick={() => void client.showMainWindow()}
            />
          </Tooltip>

          <Tooltip content="关闭">
            <IconButton
              size="xs"
              variant="ghost"
              label="关闭贴片"
              icon={<X size={12} />}
              onClick={() => {
                if (stickyCfg) {
                  void client.closeSticky(stickyCfg.id, false, originId).catch(() => {
                    if (inTauri) void client.closeWindow().catch(() => {});
                  });
                } else if (inTauri) {
                  void client.closeWindow().catch(() => {});
                }
              }}
            />
          </Tooltip>
        </div>
      </header>

      {!collapsed ? (
        <div className="sm-sticky-body">
          {widgetType === 'todo_view' ? (
            <>
              <form onSubmit={(e) => void handleQuickTodoAdd(e)}>
                <Inline gap={1}>
                  <input
                    className="sm-quick-input"
                    placeholder="添加待办，回车保存…"
                    value={quickTodo}
                    onChange={(e) => setQuickTodo(e.target.value)}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e)) e.stopPropagation();
                    }}
                  />
                  <IconButton type="submit" size="xs" variant="ghost" label="添加待办" icon={<Plus size={13} />} />
                </Inline>
              </form>
              <Stack gap={1}>
                {openTodos.map((todo) => (
                  <div key={todo.id} className="sm-quadrant-row">
                    <Checkbox
                      checked={todo.status === 'done'}
                      aria-label={`完成 ${todo.title}`}
                      onCheckedChange={() =>
                        void client
                          .updateItem({
                            id: todo.id,
                            status: todo.status === 'done' ? 'open' : 'done',
                            originWindowId: originId,
                          })
                          .then(() => loadSnapshot())
                      }
                    />
                    <span
                      className="sm-quadrant-row-title"
                      data-done={todo.status === 'done' ? 'true' : undefined}
                    >
                      {todo.title}
                    </span>
                  </div>
                ))}
              </Stack>
            </>
          ) : widgetType === 'quadrant' ? (
            <div className="sm-quadrant-grid">
              {QUADRANT_META.map((q) => {
                const list = openTodos.filter((it) => getQuadrant(it) === q.key && it.status === 'open');
                return (
                  <div key={q.key} className="sm-quadrant-card" style={{ minHeight: 110, padding: 10 }}>
                    <div className="sm-quadrant-head">
                      <span className="sm-quadrant-title">
                        <span className="sm-q-dot" data-q={q.key} />
                        <span>{q.title}</span>
                      </span>
                      <span className="sm-nav-count">{list.length}</span>
                    </div>
                    <Stack gap={1}>
                      {list.slice(0, 4).map((it) => (
                        <div key={it.id} className="sm-quadrant-row" style={{ padding: '4px 4px' }}>
                          <Checkbox
                            checked={false}
                            aria-label={`完成 ${it.title}`}
                            onCheckedChange={() =>
                              void client
                                .updateItem({ id: it.id, status: 'done', originWindowId: originId })
                                .then(() => loadSnapshot())
                            }
                          />
                          <span className="sm-quadrant-row-title">{it.title}</span>
                        </div>
                      ))}
                    </Stack>
                  </div>
                );
              })}
            </div>
          ) : targetItem ? (
            <>
              <input
                className="sm-sticky-note-title"
                aria-label="便签标题"
                placeholder="无标题"
                value={draftTitle}
                onChange={(e) => {
                  const next = e.target.value;
                  setDraftTitle(next);
                  persistNote(targetItem.id, next, draftBody);
                }}
              />
              <textarea
                className="sm-sticky-note-textarea"
                aria-label="便签正文"
                placeholder="开始书写…"
                value={draftBody}
                onChange={(e) => {
                  const next = e.target.value;
                  setDraftBody(next);
                  persistNote(targetItem.id, draftTitle, next);
                }}
              />
            </>
          ) : (
            <Text size="xs" tone="muted">
              关联便签已移除。
            </Text>
          )}
        </div>
      ) : null}
    </div>
  );
}

export function StickyApp() {
  return (
    <ThemeProvider defaultPreset="pure" defaultMode="light" storageKey="sumemo-theme-v2">
      <TooltipProvider>
        <ToastProvider>
          <StickyInner />
        </ToastProvider>
      </TooltipProvider>
    </ThemeProvider>
  );
}
