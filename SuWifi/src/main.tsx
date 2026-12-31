import '@sukit/workbench/styles.css';
import './styles/app.css';

// R3-02 & R4-02/07/08: Zero static JS imports and zero top-level await in the entry module so `index-*.js`
// executes and renders a working frameless recovery shell (both native Tauri and `?desktop=1` preview)
// even when any secondary JS chunk (`boot-*.js`, `tauri-*.js`, `mock-*.js`) fails to link.
type MinimalInternals = {
  metadata?: {currentWindow?: {label?: unknown}};
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback: (fn: (event: {payload: unknown}) => void, once?: boolean) => number;
  unregisterCallback?: (id: number) => void;
};

type MinimalHostWindow = Window & {
  __TAURI_INTERNALS__?: MinimalInternals;
  __SUWIFI_FALLBACK_CLOSE__?: (opId?: number) => void;
  __SUWIFI_FALLBACK_EXIT__?: (opId?: number) => void;
  __SUWIFI_NATIVE_DEPLOYING__?: boolean;
  __SUWIFI_PREVIEW_IN_TRAY__?: boolean;
  __SUWIFI_LIFECYCLE_TIMEOUT_MS__?: number;
} & Record<string, unknown>;

function readPreviewCloseAction(): 'tray' | 'exit' {
  try {
    const raw = window.localStorage.getItem('suwifi-theme-v2');
    if (raw && JSON.parse(raw)?.closeAction === 'exit') return 'exit';
  } catch {
    // ignore localStorage access failures
  }
  return 'tray';
}

function formatCloseError(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as {message?: unknown}).message === 'string') {
    return (err as {message: string}).message;
  }
  return String(err);
}

function renderStaticBootFailure(container: HTMLElement, detail: string) {
  const win = window as unknown as MinimalHostWindow;
  const internals = win.__TAURI_INTERNALS__;
  const rawLabel = internals?.metadata?.currentWindow?.label;
  const nativeWindow = Boolean(internals && typeof rawLabel === 'string');
  const label = typeof rawLabel === 'string' ? rawLabel : 'main';
  const previewDesktop = new URLSearchParams(window.location.search).get('desktop') === '1';
  const showTitlebar = nativeWindow || previewDesktop;

  let closePending = false;
  let closeInFlight = false;
  let closeError: string | null = null;
  let eventEpoch = 0;
  let latchedBusyEpoch: number | null = null;
  let busyRetries = 0;
  let previewView: 'window' | 'tray' | 'closed' = 'window';

  const isDeploying = () =>
    Boolean(win.__SUWIFI_NATIVE_DEPLOYING__) || (latchedBusyEpoch !== null && latchedBusyEpoch === eventEpoch);

  let reloadBtnRef: HTMLButtonElement | null = null;
  let msgRef: HTMLParagraphElement | null = null;
  let detachResize: (() => void) | null = null;
  let recheckTimer: ReturnType<typeof setTimeout> | null = null;
  let recheckInFlight = false;
  let recheckAttempt = 0;
  let recheckSeq = 0;
  let initialProbePending = Boolean(nativeWindow && internals && !isDeploying());
  let initialProbeRetries = 0;
  const RECHECK_BACKOFF_MS = [200, 400, 800, 1500, 2000];
  const MAX_INITIAL_PROBE_RETRIES = 6;

  const lifecycleTimeoutMs = () => {
    const raw = win.__SUWIFI_LIFECYCLE_TIMEOUT_MS__;
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 1500;
  };

  const needsLifecycleProbe = () => isDeploying() || initialProbePending;
  const shouldScheduleAutomaticProbe = () =>
    isDeploying() || (initialProbePending && initialProbeRetries < MAX_INITIAL_PROBE_RETRIES);

  const stopLifecycleRecheck = (abortInFlight = false) => {
    if (recheckTimer !== null) {
      clearTimeout(recheckTimer);
      recheckTimer = null;
    }
    if (abortInFlight && recheckInFlight) {
      ++recheckSeq;
      recheckInFlight = false;
    }
    recheckAttempt = 0;
  };

  const syncDeployUi = () => {
    const busy = isDeploying();
    if (reloadBtnRef) reloadBtnRef.disabled = busy;
    if (msgRef) {
      msgRef.textContent = busy
        ? (closePending ? '正在完成当前部署操作，完成后将自动关闭窗口…' : '正在完成当前部署操作，请稍候…')
        : (closeError ?? detail);
    }
  };

  const renderPreviewView = () => {
    detachResize?.();
    detachResize = null;
    container.textContent = '';
    if (!nativeWindow && previewDesktop && previewView === 'tray') {
      win.__SUWIFI_PREVIEW_IN_TRAY__ = true;
      const trayMain = document.createElement('main');
      trayMain.className = 'wifi-shell';
      trayMain.setAttribute('role', 'status');
      const h1 = document.createElement('h1');
      h1.textContent = 'SuWifi 已最小化至系统托盘';
      const p = document.createElement('p');
      p.textContent = '启动恢复窗口已隐藏至预览托盘，可随时恢复查看错误或重新加载。';
      const actions = document.createElement('div');
      actions.className = 'dialog-actions';
      const showBtn = document.createElement('button');
      showBtn.type = 'button';
      showBtn.className = 'boot-fallback-reload';
      showBtn.textContent = '显示主窗口';
      showBtn.addEventListener('click', () => {
        win.__SUWIFI_PREVIEW_IN_TRAY__ = false;
        previewView = 'window';
        window.dispatchEvent(new Event('suwifi://preview-tray-restored'));
        renderPreviewView();
      });
      const exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.className = 'boot-fallback-reload';
      exitBtn.textContent = '彻底退出界面';
      exitBtn.addEventListener('click', () => {
        win.__SUWIFI_PREVIEW_IN_TRAY__ = false;
        previewView = 'closed';
        window.dispatchEvent(new Event('suwifi://preview-closed'));
        renderPreviewView();
      });
      actions.append(showBtn, exitBtn);
      trayMain.append(h1, p, actions);
      container.append(trayMain);
      return;
    }

    if (!nativeWindow && previewDesktop && previewView === 'closed') {
      win.__SUWIFI_PREVIEW_IN_TRAY__ = false;
      const closedMain = document.createElement('main');
      closedMain.className = 'wifi-shell';
      closedMain.setAttribute('role', 'status');
      const h1 = document.createElement('h1');
      h1.textContent = 'SuWifi 预览窗口已关闭';
      const p = document.createElement('p');
      p.textContent = '后台守护服务独立运行，不受管理窗口关闭影响。';
      const reopenBtn = document.createElement('button');
      reopenBtn.type = 'button';
      reopenBtn.className = 'boot-fallback-reload';
      reopenBtn.textContent = '重新打开预览窗口';
      reopenBtn.addEventListener('click', () => window.location.reload());
      closedMain.append(h1, p, reopenBtn);
      container.append(closedMain);
      return;
    }

    const shell = document.createElement(showTitlebar ? 'div' : 'main');
    shell.className = showTitlebar ? 'boot-fallback-shell suwifi' : 'wifi-shell';
    if (!showTitlebar) shell.setAttribute('role', 'alert');

    const alertBox = showTitlebar ? document.createElement('div') : shell;
    const heading = document.createElement('h1');
    heading.textContent = 'SuWifi 启动失败';
    const msg = document.createElement('p');
    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'boot-fallback-reload';
    reloadBtn.textContent = '重新加载窗口';
    reloadBtn.addEventListener('click', () => {
      if (!isDeploying()) window.location.reload();
    });
    msgRef = msg;
    reloadBtnRef = reloadBtn;

    if (showTitlebar) {
      const bar = document.createElement('header');
      bar.className = 'boot-fallback-titlebar suwifi-titlebar';
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '窗口标题栏');

      const brand = document.createElement('span');
      brand.className = 'suwifi-window-brand';
      const mark = document.createElement('span');
      mark.className = 'suwifi-brand-mark';
      mark.setAttribute('aria-hidden', 'true');
      const markImg = document.createElement('img');
      markImg.src = '/suwifi-32.png';
      markImg.alt = '';
      markImg.className = 'suwifi-brand-icon';
      markImg.width = 18;
      markImg.height = 18;
      markImg.draggable = false;
      markImg.addEventListener('error', () => {
        markImg.remove();
        mark.textContent = 'W';
      });
      mark.append(markImg);
      const titleSpan = document.createElement('span');
      titleSpan.className = 'suwifi-window-title';
      titleSpan.textContent = 'SuWifi';
      brand.append(mark, titleSpan);

      const controlsBox = document.createElement('div');
      controlsBox.className = 'boot-fallback-controls';
      controlsBox.setAttribute('aria-label', '窗口控制');

      let maximized = false;
      let maxSeq = 0;

      const minBtn = document.createElement('button');
      minBtn.type = 'button';
      minBtn.className = 'boot-fallback-win-btn';
      minBtn.setAttribute('aria-label', '最小化');
      minBtn.textContent = '−';
      minBtn.addEventListener('click', () => {
        if (nativeWindow && internals) {
          void internals.invoke('plugin:window|minimize', {label}).catch(() => {});
        } else if (previewDesktop) {
          previewView = 'tray';
          window.dispatchEvent(new Event('suwifi://preview-tray-hidden'));
          renderPreviewView();
        }
      });

      const maxBtn = document.createElement('button');
      maxBtn.type = 'button';
      maxBtn.className = 'boot-fallback-win-btn';
      const syncMaxLabel = (val: boolean) => {
        maximized = val;
        maxBtn.setAttribute('aria-label', val ? '还原窗口' : '最大化');
        maxBtn.textContent = val ? '❐' : '□';
      };
      syncMaxLabel(false);

      const refreshMax = () => {
        if (!nativeWindow || !internals) return;
        const cur = ++maxSeq;
        void internals.invoke('plugin:window|is_maximized', {label}).then(val => {
          if (cur === maxSeq) syncMaxLabel(Boolean(val));
        }).catch(() => {});
      };

      const toggleMax = () => {
        if (nativeWindow && internals) {
          ++maxSeq;
          void internals.invoke('plugin:window|toggle_maximize', {label}).then(refreshMax).catch(() => {});
        } else {
          syncMaxLabel(!maximized);
        }
      };
      maxBtn.addEventListener('click', toggleMax);
      if (nativeWindow && internals) {
        win.addEventListener('resize', refreshMax);
        detachResize = () => win.removeEventListener('resize', refreshMax);
        refreshMax();
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'boot-fallback-win-btn boot-fallback-win-close';
      closeBtn.setAttribute('aria-label', '关闭窗口');
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', () => requestClose());

      bar.addEventListener('mousedown', e => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        if (e.detail >= 2) toggleMax();
        else if (nativeWindow && internals) void internals.invoke('plugin:window|start_dragging', {label}).catch(() => {});
      });

      controlsBox.append(minBtn, maxBtn, closeBtn);
      bar.append(brand, controlsBox);
      shell.append(bar);

      alertBox.className = 'wifi-shell';
      alertBox.setAttribute('role', 'alert');
      shell.append(alertBox);
    }

    alertBox.append(heading, msg, reloadBtn);
    container.append(shell);
    syncDeployUi();
  };

  const scheduleLifecycleRecheck = (advance = false) => {
    if (!nativeWindow || !internals || !shouldScheduleAutomaticProbe()) {
      stopLifecycleRecheck();
      return;
    }
    if (recheckTimer !== null || recheckInFlight) return;
    const idx = Math.min(recheckAttempt, RECHECK_BACKOFF_MS.length - 1);
    const delay = RECHECK_BACKOFF_MS[idx];
    if (advance) recheckAttempt = Math.min(recheckAttempt + 1, RECHECK_BACKOFF_MS.length - 1);
    recheckTimer = setTimeout(() => {
      recheckTimer = null;
      void runLifecycleRecheck();
    }, delay);
  };

  const runLifecycleRecheck = async () => {
    if (!nativeWindow || !internals || recheckInFlight || !needsLifecycleProbe()) return;
    recheckInFlight = true;
    const attemptId = ++recheckSeq;
    const queryEpoch = eventEpoch;
    let timedOut = false;
    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    try {
      const snap = await Promise.race([
        Promise.resolve().then(() => internals.invoke('read_lifecycle_state')),
        new Promise<undefined>(resolve => {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            resolve(undefined);
          }, lifecycleTimeoutMs());
        }),
      ]);
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      if (attemptId !== recheckSeq) return;
      if (eventEpoch !== queryEpoch) return;
      if (!timedOut && snap && typeof snap === 'object' && 'deploying' in snap
        && typeof (snap as {deploying?: unknown}).deploying === 'boolean') {
        initialProbePending = false;
        initialProbeRetries = 0;
        const active = (snap as {deploying: boolean}).deploying;
        if (!active) {
          if (isDeploying()) {
            win.__SUWIFI_NATIVE_DEPLOYING__ = false;
            latchedBusyEpoch = null;
            eventEpoch += 1;
            stopLifecycleRecheck();
            syncDeployUi();
            if (closePending && !closeInFlight) {
              busyRetries = 0;
              tryNativeClose();
            }
          }
          return;
        }
        const wasDeploying = isDeploying();
        win.__SUWIFI_NATIVE_DEPLOYING__ = true;
        if (!wasDeploying) {
          eventEpoch += 1;
          syncDeployUi();
        }
        return;
      }
      if (initialProbePending) {
        initialProbeRetries += 1;
      }
    } catch {
      if (attemptId === recheckSeq && initialProbePending) {
        initialProbeRetries += 1;
      }
    } finally {
      if (timeoutHandle !== null) clearTimeout(timeoutHandle);
      if (attemptId === recheckSeq) {
        recheckInFlight = false;
        if (shouldScheduleAutomaticProbe()) scheduleLifecycleRecheck(true);
        else if (!needsLifecycleProbe()) stopLifecycleRecheck();
      }
    }
  };

  const tryNativeClose = () => {
    if (!nativeWindow || !internals || closeInFlight) return;
    closeError = null;
    if (isDeploying()) {
      closePending = true;
      syncDeployUi();
      scheduleLifecycleRecheck(false);
      return;
    }
    const sentEpoch = eventEpoch;
    closePending = true;
    closeInFlight = true;
    void internals.invoke('close_window').then(
      () => {
        closeInFlight = false;
        closePending = false;
        busyRetries = 0;
      },
      (err: unknown) => {
        closeInFlight = false;
        if (err && typeof err === 'object' && 'kind' in err && (err as {kind?: string}).kind === 'busy') {
          if (!isDeploying() && eventEpoch !== sentEpoch) {
            if (busyRetries < 2) {
              busyRetries += 1;
              tryNativeClose();
              return;
            }
            busyRetries = 0;
            closePending = false;
            closeError = formatCloseError(err);
            syncDeployUi();
            return;
          }
          busyRetries = 0;
          stopLifecycleRecheck(true);
          if (!win.__SUWIFI_NATIVE_DEPLOYING__) {
            latchedBusyEpoch = sentEpoch;
          }
          syncDeployUi();
          scheduleLifecycleRecheck(false);
          return;
        }
        busyRetries = 0;
        closePending = false;
        closeError = formatCloseError(err);
        syncDeployUi();
      },
    );
  };

  const requestClose = () => {
    if (!nativeWindow) {
      if (!previewDesktop) return;
      if (readPreviewCloseAction() === 'exit') {
        previewView = 'closed';
        window.dispatchEvent(new Event('suwifi://preview-closed'));
      } else {
        previewView = 'tray';
        window.dispatchEvent(new Event('suwifi://preview-tray-hidden'));
      }
      renderPreviewView();
      return;
    }
    if (needsLifecycleProbe()) {
      initialProbeRetries = 0;
      stopLifecycleRecheck(true);
      void runLifecycleRecheck();
    }
    if (!closeInFlight) busyRetries = 0;
    tryNativeClose();
  };

  win.addEventListener('suwifi://native-deploying', (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'boolean') {
      return;
    }
    win.__SUWIFI_NATIVE_DEPLOYING__ = event.detail;
    initialProbePending = false;
    initialProbeRetries = 0;
    eventEpoch += 1;
    latchedBusyEpoch = null;
    stopLifecycleRecheck(true);
    if (isDeploying()) scheduleLifecycleRecheck(false);
    syncDeployUi();
    if (!isDeploying() && closePending && !closeInFlight) {
      busyRetries = 0;
      tryNativeClose();
    }
  });
  win.addEventListener('focus', () => {
    if (needsLifecycleProbe()) {
      initialProbeRetries = 0;
      stopLifecycleRecheck(true);
      void runLifecycleRecheck();
    }
  });
  if (isDeploying()) scheduleLifecycleRecheck(false);
  else if (initialProbePending) void runLifecycleRecheck();

  renderPreviewView();

  if (nativeWindow && internals) {
    // R-08: tauri://close-requested has null payload (paired via un-ID'd fallback credits),
    // while suwifi://exit carries numeric opId on both channels.
    let closeFallbackEnabled = true;
    let closeListenRejected = false;
    let closeCredits = 0;
    let closeSameTurn = false;
    const closeTimers = new Set<ReturnType<typeof setTimeout>>();
    const clearCloseCredits = () => {
      closeCredits = 0;
      for (const timer of closeTimers) clearTimeout(timer);
      closeTimers.clear();
    };
    const triggerCloseOnceInTurn = () => {
      if (closeSameTurn) return;
      closeSameTurn = true;
      queueMicrotask(() => {
        closeSameTurn = false;
      });
      requestClose();
    };
    const onCloseFallback = () => {
      if (!closeFallbackEnabled || closeSameTurn) return;
      if (!closeListenRejected) {
        closeCredits += 1;
        const timer = setTimeout(() => {
          closeTimers.delete(timer);
          if (closeCredits > 0) closeCredits -= 1;
        }, 1000);
        closeTimers.add(timer);
      }
      triggerCloseOnceInTurn();
    };
    const disableCloseFallback = () => {
      closeFallbackEnabled = false;
      if (win.__SUWIFI_FALLBACK_CLOSE__ === onCloseFallback) delete win.__SUWIFI_FALLBACK_CLOSE__;
    };

    const seenExitOps: number[] = [];
    const hasSeenExit = (opId?: number) => {
      if (typeof opId !== 'number' || !Number.isFinite(opId)) return false;
      if (seenExitOps.includes(opId)) return true;
      seenExitOps.push(opId);
      if (seenExitOps.length > 32) seenExitOps.shift();
      return false;
    };
    let exitFallbackEnabled = true;
    const onExitFallback = (opId?: number) => {
      if (!exitFallbackEnabled || hasSeenExit(opId)) return;
      requestClose();
    };
    const disableExitFallback = () => {
      exitFallbackEnabled = false;
      if (win.__SUWIFI_FALLBACK_EXIT__ === onExitFallback) delete win.__SUWIFI_FALLBACK_EXIT__;
    };

    win.__SUWIFI_FALLBACK_CLOSE__ = onCloseFallback;
    win.__SUWIFI_FALLBACK_EXIT__ = onExitFallback;
    win.addEventListener('suwifi://native-exit-fallback', (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const opId = typeof event.detail === 'number' ? event.detail : undefined;
      if (!hasSeenExit(opId)) requestClose();
    });
    void internals.invoke('sync_window_frame', {
      req: {theme: null, background: null, foreground: null},
    }).catch(() => {
      void internals.invoke('plugin:window|show', {label}).catch(() => {});
    });

    const closeCbId = internals.transformCallback(() => {
      disableCloseFallback();
      if (closeCredits > 0) {
        closeCredits -= 1;
        const first = closeTimers.values().next().value;
        if (first !== undefined) {
          clearTimeout(first);
          closeTimers.delete(first);
        }
        return;
      }
      triggerCloseOnceInTurn();
    });
    void internals.invoke('plugin:event|listen', {
      event: 'tauri://close-requested',
      target: {kind: 'Window', label},
      handler: closeCbId,
    }).then(
      () => {
        disableCloseFallback();
        clearCloseCredits();
      },
      () => {
        closeListenRejected = true;
        clearCloseCredits();
        internals.unregisterCallback?.(closeCbId);
        Reflect.deleteProperty(win, `_${closeCbId}`);
      },
    );

    const exitCbId = internals.transformCallback(e => {
      disableExitFallback();
      const opId = typeof e.payload === 'number' ? e.payload : undefined;
      if (!hasSeenExit(opId)) requestClose();
    });
    void internals.invoke('plugin:event|listen', {
      event: 'suwifi://exit',
      target: {kind: 'Window', label},
      handler: exitCbId,
    }).then(
      () => {
        disableExitFallback();
      },
      () => {
        internals.unregisterCallback?.(exitCbId);
        Reflect.deleteProperty(win, `_${exitCbId}`);
      },
    );
  }
}

const editableFieldSelector =
  'input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="tel"], input[type="password"], input[type="number"], textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

document.addEventListener('contextmenu', event => {
  if (event.defaultPrevented) return;
  const target = event.target instanceof Element ? event.target.closest<HTMLElement>(editableFieldSelector) : null;
  if (!target || (target as HTMLInputElement).disabled) {
    event.preventDefault();
  }
});

document.addEventListener('keydown', event => {
  const win = window as unknown as MinimalHostWindow;
  if (!win.__TAURI_INTERNALS__ || typeof win.__TAURI_INTERNALS__.metadata?.currentWindow?.label !== 'string') return;
  const key = event.key.toLowerCase();
  const ctrlOrMeta = event.ctrlKey || event.metaKey;
  if (
    event.key === 'F5'
    || (ctrlOrMeta && (key === 'r' || key === 'p' || key === 'u'))
    || (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
  ) {
    event.preventDefault();
  }
});

const rootEl = document.getElementById('root')!;
void import('./boot')
  .then(({bootApp}) => bootApp(rootEl))
  .catch((error: unknown) => {
    renderStaticBootFailure(rootEl, error instanceof Error ? error.message : String(error));
  });
