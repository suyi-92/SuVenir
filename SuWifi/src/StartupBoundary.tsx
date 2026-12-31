import {Component, useCallback, useEffect, useRef, useState, useSyncExternalStore, type PropsWithChildren} from 'react';
import {Button} from '@sukit/primitives';
import {WindowTitlebar, WorkbenchShell} from '@sukit/workbench';
import {
  cachedPreviewCloseAction,
  createDualChannelBridge,
  createWindowControls,
  getNativeDeployEpoch,
  handleBusyCloseRejection,
  hasNativeWindow,
  invokePlugin,
  isNativeDeploying,
  onNativeDeploymentChange,
  recheckNativeLifecycleNow,
  subscribeWindowEvent,
  type NativeCloseFallbacks,
} from './runtime/host';

function closeErrorMessage(err: unknown): string {
  if (err && typeof err === 'object' && 'message' in err && typeof (err as {message?: unknown}).message === 'string') {
    return (err as {message: string}).message;
  }
  return String(err);
}

export function StartupErrorView({title, detail}: {title: string; detail?: string}) {
  const nativeWindow = typeof window !== 'undefined' && hasNativeWindow();
  const previewDesktop = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).get('desktop') === '1';
  const showTitlebar = nativeWindow || previewDesktop;
  const [controls] = useState(() => (nativeWindow ? createWindowControls() : null));
  const [isMaximized, setIsMaximized] = useState(false);
  const deploying = useSyncExternalStore(onNativeDeploymentChange, isNativeDeploying, () => false);
  const [closePending, setClosePending] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [previewView, setPreviewView] = useState<'window' | 'tray' | 'closed'>('window');
  const closeInFlight = useRef(false);
  const busyRetries = useRef(0);

  const tryDestroy = useCallback(() => {
    if (!nativeWindow || closeInFlight.current) return;
    setCloseError(null);
    if (isNativeDeploying()) {
      setClosePending(true);
      return;
    }
    const sentEpoch = getNativeDeployEpoch();
    setClosePending(true);
    closeInFlight.current = true;
    void invokePlugin('close_window').then(
      () => {
        closeInFlight.current = false;
        busyRetries.current = 0;
        setClosePending(false);
      },
      (err: unknown) => {
        closeInFlight.current = false;
        if (err && typeof err === 'object' && 'kind' in err && (err as {kind?: string}).kind === 'busy') {
          if (handleBusyCloseRejection(sentEpoch) === 'retry-now') {
            if (busyRetries.current < 2) {
              busyRetries.current += 1;
              tryDestroy();
              return;
            }
            busyRetries.current = 0;
            setClosePending(false);
            setCloseError(closeErrorMessage(err));
            return;
          }
          busyRetries.current = 0;
          return;
        }
        busyRetries.current = 0;
        setClosePending(false);
        setCloseError(closeErrorMessage(err));
      },
    );
  }, [nativeWindow]);

  useEffect(() => {
    if (closePending && !deploying && !closeInFlight.current) {
      busyRetries.current = 0;
      tryDestroy();
    }
  }, [closePending, deploying, tryDestroy]);

  const requestClose = useCallback(() => {
    if (!nativeWindow) {
      if (!previewDesktop) return;
      if (cachedPreviewCloseAction() === 'exit') {
        (window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
        setPreviewView('closed');
        window.dispatchEvent(new Event('suwifi://preview-closed'));
      } else {
        (window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = true;
        setPreviewView('tray');
        window.dispatchEvent(new Event('suwifi://preview-tray-hidden'));
      }
      return;
    }
    if (isNativeDeploying()) recheckNativeLifecycleNow();
    if (!closeInFlight.current) busyRetries.current = 0;
    tryDestroy();
  }, [nativeWindow, previewDesktop, tryDestroy]);

  useEffect(() => {
    if (!nativeWindow || !controls) return;
    const host = window as Window & NativeCloseFallbacks;
    let fallbackClose: ((opId?: number) => void) | null = null;
    let fallbackExit: ((opId?: number) => void) | null = null;

    const closeBridge = createDualChannelBridge(
      () => requestClose(),
      () => {
        if (fallbackClose && host.__SUWIFI_FALLBACK_CLOSE__ === fallbackClose) {
          delete host.__SUWIFI_FALLBACK_CLOSE__;
        }
      },
    );
    const exitBridge = createDualChannelBridge(
      () => requestClose(),
      () => {
        if (fallbackExit && host.__SUWIFI_FALLBACK_EXIT__ === fallbackExit) {
          delete host.__SUWIFI_FALLBACK_EXIT__;
        }
      },
    );

    fallbackClose = () => closeBridge.onFallback([]);
    fallbackExit = (opId?: number) => exitBridge.onFallback([], opId);
    host.__SUWIFI_FALLBACK_CLOSE__ = fallbackClose;
    host.__SUWIFI_FALLBACK_EXIT__ = fallbackExit;

    void invokePlugin('sync_window_frame', {
      req: {theme: null, background: null, foreground: null},
    }).catch(() => {
      void invokePlugin('plugin:window|show', {label: 'main'}).catch(() => {});
    });
    let active = true;
    let stopMax: (() => void) | undefined;
    void controls.onMaximizedChanged(value => {
      if (active) setIsMaximized(value);
    }).then(unlisten => {
      if (active) stopMax = unlisten;
      else unlisten();
    }).catch(() => {});
    const stopClose = subscribeWindowEvent<unknown>(
      'tauri://close-requested',
      () => closeBridge.onEvent([]),
      {
        onFulfilled: () => closeBridge.onFulfilled(),
        onRejected: () => closeBridge.onRejected(),
      },
    );
    const stopExit = subscribeWindowEvent<unknown>(
      'suwifi://exit',
      payload => exitBridge.onEvent([], typeof payload === 'number' ? payload : undefined),
      {
        onFulfilled: () => exitBridge.onFulfilled(),
        onRejected: () => exitBridge.onRejected(),
      },
    );
    const onNativeExitFallback = (event: Event) => {
      if (!active || !(event instanceof CustomEvent)) return;
      exitBridge.onEvent([], typeof event.detail === 'number' ? event.detail : undefined);
    };
    host.addEventListener('suwifi://native-exit-fallback', onNativeExitFallback);
    return () => {
      active = false;
      host.removeEventListener('suwifi://native-exit-fallback', onNativeExitFallback);
      stopMax?.();
      closeBridge.dispose();
      exitBridge.dispose();
      fallbackClose = null;
      fallbackExit = null;
      stopClose();
      stopExit();
    };
  }, [controls, nativeWindow, requestClose]);

  if (!nativeWindow && previewDesktop && previewView === 'tray') {
    return (
      <main className="wifi-shell" role="status">
        <h1>SuWifi 已最小化至系统托盘</h1>
        <p>界面恢复窗口已隐藏至预览托盘，可随时恢复查看错误或重新加载。</p>
        <div className="dialog-actions">
          <Button variant="primary" onClick={() => {
            (window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
            setPreviewView('window');
            window.dispatchEvent(new Event('suwifi://preview-tray-restored'));
          }}>显示主窗口</Button>
          <Button data-danger="true" onClick={() => {
            (window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
            setPreviewView('closed');
            window.dispatchEvent(new Event('suwifi://preview-closed'));
          }}>彻底退出界面</Button>
        </div>
      </main>
    );
  }

  if (!nativeWindow && previewDesktop && previewView === 'closed') {
    return (
      <main className="wifi-shell" role="status">
        <h1>SuWifi 预览窗口已关闭</h1>
        <p>后台守护服务独立运行，不受管理窗口关闭影响。</p>
        <Button onClick={() => window.location.reload()}>重新打开预览窗口</Button>
      </main>
    );
  }

  const statusText = deploying
    ? (closePending ? '正在完成当前部署操作，完成后将自动关闭窗口…' : '正在完成当前部署操作，请稍候…')
    : (closeError ?? detail);

  const content = (
    <div className="wifi-shell" role="alert">
      <h1>{title}</h1>
      {statusText ? <p>{statusText}</p> : null}
      <Button disabled={deploying} onClick={() => {if (!isNativeDeploying()) window.location.reload();}}>
        重新加载窗口
      </Button>
    </div>
  );

  if (!showTitlebar) {
    return (
      <main className="wifi-shell" role="alert">
        <h1>{title}</h1>
        {statusText ? <p>{statusText}</p> : null}
        <Button disabled={deploying} onClick={() => {if (!isNativeDeploying()) window.location.reload();}}>
          重新加载窗口
        </Button>
      </main>
    );
  }

  return (
    <WorkbenchShell
      className="suwifi"
      titlebar={
        <WindowTitlebar
          className="suwifi-titlebar"
          role="group"
          aria-label="窗口标题栏"
          showWindowControls
          isMaximized={isMaximized}
          onMinimize={() => {
            if (controls) void controls.minimize().catch(() => {});
            else if (previewDesktop) {
              (window as unknown as {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = true;
              setPreviewView('tray');
              window.dispatchEvent(new Event('suwifi://preview-tray-hidden'));
            }
          }}
          onToggleMaximize={() => {
            if (controls) void controls.toggleMaximize().catch(() => {});
            else setIsMaximized(prev => !prev);
          }}
          onClose={requestClose}
          onStartDrag={() => {
            void controls?.startDragging().catch(() => {});
          }}
          leading={
            <span className="suwifi-window-brand">
              <span className="suwifi-brand-mark" aria-hidden="true">
                <img src="/suwifi-32.png" alt="" className="suwifi-brand-icon" width={18} height={18} draggable={false} />
              </span>
              <span className="suwifi-window-title">SuWifi</span>
            </span>
          }
        />
      }
    >
      {content}
    </WorkbenchShell>
  );
}

export class StartupBoundary extends Component<PropsWithChildren> {
  state = {failed: false};

  static getDerivedStateFromError() {
    return {failed: true};
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <StartupErrorView title="SuWifi 界面加载失败" />;
  }
}
