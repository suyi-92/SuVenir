import {useEffect, useState} from 'react';
import {Button} from '@sukit/primitives';
import {WindowTitlebar} from '@sukit/workbench';
import {FileText, ShieldCheck, SlidersHorizontal, Wifi} from 'lucide-react';
import type {SuWifiRuntime} from '../runtime/contracts';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {ready} from '../state/selectors';
import {ThemeMenu} from './ThemeMenu';

export function AppHeader({state, actions, runtime}: {
  state: WindowState;
  actions: Controller;
  runtime?: SuWifiRuntime;
}) {
  const controls = runtime?.windowControls;
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    if (!controls) {
      setIsMaximized(false);
      return;
    }
    let active = true;
    let stop: (() => void) | undefined;
    void controls.onMaximizedChanged(value => {
      if (active) setIsMaximized(value);
    }).then(unlisten => {
      if (active) stop = unlisten;
      else unlisten();
    }).catch(() => {});
    return () => {
      active = false;
      stop?.();
    };
  }, [controls]);

  const handleMinimize = () => {
    void controls?.minimize().catch(() => {});
  };

  const handleToggleMaximize = () => {
    void controls?.toggleMaximize().catch(() => {});
  };

  const handleStartDrag = () => {
    void controls?.startDragging().catch(() => {});
  };

  const handleClose = () => {
    if (!actions.preventClose()) {
      void runtime?.destroyWindow?.().catch(() => {});
    }
  };

  return (
    <>
      {controls ? (
        <WindowTitlebar
          className="suwifi-titlebar"
          role="group"
          aria-label="窗口标题栏"
          showWindowControls
          isMaximized={isMaximized}
          onMinimize={handleMinimize}
          onToggleMaximize={handleToggleMaximize}
          onClose={handleClose}
          onStartDrag={handleStartDrag}
          leading={
            <span className="suwifi-window-brand">
              <span className="suwifi-brand-mark" aria-hidden="true">
                <Wifi size={12} strokeWidth={2.25} />
              </span>
              <span className="suwifi-window-title">SuWifi</span>
            </span>
          }
        />
      ) : null}
      <header className="app-header">
        <div className="header-content">
          <div className="task-heading">
            <span className="task-emblem"><ShieldCheck size={18} strokeWidth={1.65} /></span>
            <h1>WLAN 守护</h1><span>自动恢复无线连接</span>
          </div>
          <div className="header-tools">
            <Button className="view-logs" variant="ghost" icon={<FileText size={16} />}
              disabled={state.busy || state.deploying || state.inheritedDeploying || state.closingWindow}
              onClick={() => actions.diagnostics()}>查看日志</Button>
            <Button variant="ghost" icon={<SlidersHorizontal size={16} />}
              disabled={!ready(state) || state.deploying || state.reconciling}
              onClick={actions.editAdvanced}>高级参数</Button>
            <ThemeMenu closeAction={state.closeAction} onChange={actions.supportsTray ? actions.setCloseAction : undefined} />
          </div>
        </div>
      </header>
    </>
  );
}
