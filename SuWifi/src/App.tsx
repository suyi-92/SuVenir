import {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Button, ConfirmDialog, isImeComposingEvent, Notice, useScrollArea} from '@sukit/primitives';
import type {CloseAction, SuWifiRuntime, UiPreferences} from './runtime/contracts';
import {hasNativeWindow} from './runtime/host';
import {serviceLabel} from './domain/status';
import {WindowTheme} from './components/WindowTheme';
import {WorkbenchShell} from '@sukit/workbench';
import {Power, Save, ShieldCheck} from 'lucide-react';
import {useSuWifiController} from './state/useSuWifiController';
import {bannerNotice, canClearMissing, canDeploy, canRemove, canRestoreMissing, currentDraft, linkLabel, ready} from './state/selectors';
import {AppHeader} from './components/AppHeader';
import {ServiceOverview} from './components/ServiceOverview';
import {ProfileList} from './components/ProfileList';
import {LinkSummary} from './components/LinkSummary';
import {ManualProbe} from './components/ManualProbe';
import {PolicySummary} from './components/PolicySummary';
import {WindowDialogs} from './components/WindowDialogs';

function revealInScroller(target: HTMLElement, workspace: HTMLElement | null) {
  for (const scroller of [target.closest<HTMLElement>('.profile-scroll'), workspace]) {
    if (!scroller?.contains(target)) continue;
    const box = target.getBoundingClientRect();
    const view = scroller.getBoundingClientRect();
    if (box.top < view.top || box.bottom > view.bottom) {
      target.scrollIntoView({block: 'nearest'});
      return;
    }
  }
}

export function App({runtime, pendingTheme, closeAction}: {
  runtime: SuWifiRuntime; pendingTheme?: Promise<UiPreferences | null>; closeAction?: CloseAction;
}) {
  const [previewClosed, setPreviewClosed] = useState(false);
  const [previewTrayHidden, setPreviewTrayHidden] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || hasNativeWindow() || !runtime.windowControls) return;
    const onPreviewClosed = () => {
      setPreviewTrayHidden(false);
      setPreviewClosed(true);
    };
    const onPreviewHidden = () => setPreviewTrayHidden(true);
    const onPreviewRestored = () => setPreviewTrayHidden(false);
    window.addEventListener('suwifi://preview-closed', onPreviewClosed);
    window.addEventListener('suwifi://preview-tray-hidden', onPreviewHidden);
    window.addEventListener('suwifi://preview-tray-restored', onPreviewRestored);
    return () => {
      window.removeEventListener('suwifi://preview-closed', onPreviewClosed);
      window.removeEventListener('suwifi://preview-tray-hidden', onPreviewHidden);
      window.removeEventListener('suwifi://preview-tray-restored', onPreviewRestored);
    };
  }, [runtime]);
  const {state, actions} = useSuWifiController(runtime, closeAction);
  const serviceSummary = state.service ? serviceLabel(state.service) : state.serviceError ? '状态未知' : '正在读取';
  const linkName = (state.link?.connected && (state.link.ssid || state.link.profileName)) || linkLabel(state.link, state.linkError);
  const linkSummary = state.inTray ? '上次 · ' + linkName : linkName;
  const hasUnsaved = state.dirty || state.dialogDirty;
  useEffect(() => {
    void runtime.syncTrayState?.({
      serviceSummary,
      linkSummary,
      closeAction: state.closeAction,
      ...(hasUnsaved && {protectClose: true}),
    }).catch(() => {});
  }, [runtime, serviceSummary, linkSummary, state.closeAction, hasUnsaved]);
  const closing = state.closeIntent === 'confirm';
  const waiting = state.busy || state.addingWifi || state.forgettingWifi || state.deploying || state.inheritedDeploying || state.reconciling || state.refreshing;
  const workspace = useRef<HTMLDivElement>(null);
  const workspaceScrollRef = useScrollArea(workspace);
  const primary = useRef<HTMLButtonElement>(null);
  const promptTitle = useRef<HTMLSpanElement>(null);
  const wasClosing = useRef(false);
  const wasDialog = useRef(false);
  const refocus = useRef<'prompt' | 'dialog' | 'busy' | null>(null);
  useLayoutEffect(() => {
    if (!closing) return;
    function cancelPrompt(event: KeyboardEvent) {
      if (event.key !== 'Escape' || isImeComposingEvent(event)) return;
      event.preventDefault();
      event.stopPropagation();
      actions.cancelClose();
    }
    window.addEventListener('keydown', cancelPrompt, true);
    return () => window.removeEventListener('keydown', cancelPrompt, true);
  }, [actions, closing]);
  useLayoutEffect(() => {
    if (!closing) return;
    const frame = requestAnimationFrame(() => {
      const prompt = promptTitle.current?.closest<HTMLElement>('[role="alertdialog"]');
      if (!prompt || (document.activeElement !== document.body && document.activeElement !== prompt)) return;
      const target = waiting ? prompt : prompt.querySelector<HTMLButtonElement>('button[data-variant="secondary"]');
      target?.focus({preventScroll: true});
    });
    return () => cancelAnimationFrame(frame);
  }, [closing, waiting]);
  useLayoutEffect(() => {
    if (wasClosing.current && !closing) refocus.current = 'prompt';
    else if (wasDialog.current && !state.dialog) refocus.current = 'dialog';
    else if (state.busy && !refocus.current) refocus.current = 'busy';
    wasClosing.current = closing;
    wasDialog.current = Boolean(state.dialog);
    if (closing || !refocus.current || waiting || (!state.service && !state.serviceError)) return;
    const closedPrompt = refocus.current === 'prompt';
    let frame = 0;
    const restore = () => {
      const dialog = state.dialog ? document.querySelector<HTMLElement>('.sk-dialog-content[data-state="open"]') : null;
      const trigger = closedPrompt ? actions.closeTrigger : actions.dialogTrigger;
      if (document.activeElement === document.body || (dialog && (closedPrompt || !dialog.contains(document.activeElement)))) {
        const candidates = dialog
          ? [closedPrompt && dialog.contains(trigger) ? trigger : null,
            dialog.querySelector<HTMLElement>('[data-autofocus="true"]'),
            ...dialog.querySelectorAll<HTMLElement>('.sk-dialog-footer button'),
            dialog.querySelector<HTMLElement>('.sk-dialog-close'), dialog]
          : [trigger, primary.current,
            document.querySelector<HTMLElement>('.adapter-refresh'),
            document.querySelector<HTMLElement>('.profile-row[tabindex="0"]'),
            document.querySelector<HTMLElement>('.view-logs')];
        for (const target of candidates) {
          if (!target || !target.isConnected || target.matches(':disabled')) continue;
          target.focus({preventScroll: true});
          if (document.activeElement === target) {
            if (!dialog) revealInScroller(target, workspace.current);
            break;
          }
        }
      }
      if (document.activeElement !== document.body && (!dialog || dialog.contains(document.activeElement))) {
        refocus.current = null;
      }
    };
    const timer = refocus.current !== 'busy'
      ? window.setTimeout(() => {frame = requestAnimationFrame(restore);}, 0)
      : (frame = requestAnimationFrame(restore), undefined);
    return () => {
      if (timer !== undefined) clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
  }, [actions, closing, state.busy, waiting, state.service, state.serviceError, state.dialog]);
  useLayoutEffect(() => {
    if (previewClosed) return;
    let active = true;
    let stop: (() => void) | undefined;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (actions.protectClose) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    const enableBeforeUnload = () => {
      if (active) window.addEventListener('beforeunload', beforeUnload);
    };
    window.addEventListener('suwifi://close-fallback-active', enableBeforeUnload);
    if (runtime.onCloseRequested) {
      queueMicrotask(() => {
        if (!active) return;
        void runtime.onCloseRequested!(actions.preventClose, actions.setCloseAction).then(unlisten => {
          if (active) stop = unlisten;
          else unlisten();
        }).catch(enableBeforeUnload);
      });
    } else enableBeforeUnload();
    return () => {
      active = false;
      stop?.();
      window.removeEventListener('suwifi://close-fallback-active', enableBeforeUnload);
      window.removeEventListener('beforeunload', beforeUnload);
    };
  }, [actions, previewClosed, runtime]);
  const banner = bannerNotice(state);
  const draft = currentDraft(state);
  const hasChecked = Boolean(draft?.rows.some(r => r.checked));
  const installed = state.service?.installed;
  const isBusyBanner = state.busy || state.inheritedDeploying;
  const isHintBanner = Boolean(banner && state.hint && banner.message === state.hint.message);
  const [dismissedBannerKey, setDismissedBannerKey] = useState<string | null>(null);
  const [toastHovered, setToastHovered] = useState(false);
  const bannerKey = banner && !isBusyBanner && !isHintBanner
    ? `${state.selectedAdapter ?? ''}\0${state.listGeneration}\0${banner.tone}\0${banner.message}`
    : null;
  const visibleBanner = banner && (isBusyBanner || isHintBanner || bannerKey !== dismissedBannerKey)
    ? banner
    : null;
  useEffect(() => {
    if (!visibleBanner) setToastHovered(false);
  }, [visibleBanner]);
  useEffect(() => {
    if (!visibleBanner || !isHintBanner || !state.hint || toastHovered) return;
    const h = state.hint;
    const delayMs = h.tone === 'positive'
      ? 3600
      : (h.localCancel || h.rowId || h.transient)
        ? 4500
        : null;
    if (delayMs === null) return;
    const timer = window.setTimeout(() => {
      actions.dismissHint();
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [actions, isHintBanner, state.hint, toastHovered, visibleBanner]);
  const showMissingClear = canClearMissing(state);
  const showMissingRestore = canRestoreMissing(state);
  const noticeAction = showMissingClear || showMissingRestore ? (
    <>
      {showMissingClear && <Button size="sm" onClick={actions.clearMissing}>清除缺失占位</Button>}
      {showMissingRestore && <Button size="sm" onClick={actions.restoreMissing}>撤销</Button>}
    </>
  ) : undefined;
  const handleDismissBanner = !isBusyBanner ? () => {
    if (isHintBanner) actions.dismissHint();
    else if (bannerKey) setDismissedBannerKey(bannerKey);
  } : undefined;
  const footerText = state.serviceError
    ? '服务状态未知 · 点击应用将安装或重启服务'
    : installed && !state.dirty && state.selectedAdapter === state.saved?.adapter && !draft?.reservedMissing.length
      ? '当前无未保存更改 · 点击将重新应用并重启服务'
      : installed === false && !hasChecked
        ? (actions.supportsTray && state.closeAction === 'tray'
            ? '勾选要守护的 Wi-Fi 即可启用 · 关闭窗口将最小化至托盘'
            : '勾选要守护的 Wi-Fi 即可启用 · 关闭窗口不影响后台服务')
        : installed === false && canDeploy(state)
          ? (actions.supportsTray && state.closeAction === 'tray'
              ? '自动切网可能改变本机地址 · 关闭窗口将最小化至托盘'
              : '自动切网可能改变本机地址 · 关闭窗口不影响后台服务')
          : actions.supportsTray && state.closeAction === 'tray'
            ? '关闭窗口将最小化至托盘 · 后台服务独立运行'
            : '关闭窗口不影响后台服务';
  const footer = (
    <div className="operation-bar">
      <Button variant="ghost" data-danger="true" icon={<Power size={15} />} disabled={!canRemove(state)}
        loading={state.busyKind === 'remove'} title={installed === false ? '尚未注册开机守护服务' : undefined}
        onClick={actions.requestRemove}>停用并卸载服务</Button>
      <span>{footerText}</span>
      <Button ref={primary} variant="primary" size="lg" disabled={!canDeploy(state)} loading={state.busyKind === 'apply'}
        icon={installed ? <Save size={17} /> : <ShieldCheck size={17} />} onClick={actions.requestApply}>
        {state.serviceError ? '应用守护配置' : !state.service ? '正在核实服务状态…' :
          installed ? '保存并重启守护服务' : '启用开机守护服务'}
      </Button>
    </div>
  );
  if (previewClosed) {
    return (
      <main className="wifi-shell" role="status">
        <h1>SuWifi 预览窗口已关闭</h1>
        <p>后台守护服务独立运行，不受管理窗口关闭影响。</p>
        <Button onClick={() => window.location.reload()}>重新打开预览窗口</Button>
      </main>
    );
  }
  if (previewTrayHidden) {
    return (
      <main className="wifi-shell" role="status">
        <h1>SuWifi 已最小化至系统托盘</h1>
        <p>守护服务：{serviceSummary} · 当前无线：{linkSummary}</p>
        <div className="dialog-actions">
          <Button variant="primary" onClick={() => {void runtime.restoreWindow?.();}}>显示主窗口</Button>
          <Button data-danger="true" onClick={() => {
            void runtime.restoreWindow?.();
            actions.preventClose(true);
          }}>彻底退出界面</Button>
        </div>
      </main>
    );
  }
  return (
    <WorkbenchShell className="suwifi" titlebar={<AppHeader state={state} actions={actions} runtime={runtime} />}>
      <WindowTheme runtime={runtime} pending={pendingTheme} save={actions.saveTheme}
        closeAction={state.closeAction} setCloseAction={actions.setCloseAction} />
      <div ref={workspaceScrollRef} className="workspace">
        <div className="workspace-content">
          <ServiceOverview state={state} actions={actions} />
          <div className="workspace-body">
            <ProfileList state={state} actions={actions} />
            <aside className="observations" aria-label="网卡观测">
              <LinkSummary link={state.link} error={state.linkError} />
              <ManualProbe state={state} onProbe={actions.probe} />
              <PolicySummary settings={draft?.settings} disabled={!ready(state) || state.deploying || state.reconciling} onEdit={actions.editAdvanced} />
            </aside>
          </div>
        </div>
      </div>
      {visibleBanner && (
        <div className="workspace-toast-layer">
          <Notice
            className="workspace-notice"
            tone={visibleBanner.tone}
            action={noticeAction}
            onDismiss={handleDismissBanner}
            onPointerEnter={() => setToastHovered(true)}
            onPointerLeave={() => setToastHovered(false)}
          >
            {visibleBanner.message}
            {installed === false && canDeploy(state) &&
              ((/[。！？.!?]$/.test(visibleBanner.message) ? ' ' : ' · ') + '自动切换 Wi-Fi 可能改变本机地址并中断远程会话。')}
          </Notice>
        </div>
      )}
      <footer className="operation-footer">{footer}</footer>
      {state.dialog && (!closing || (!state.busy && state.dialog.kind !== 'failure')) && <WindowDialogs state={state} actions={actions} />}
      {closing && <ConfirmDialog open tone="danger" loading={waiting}
        title={<span ref={promptTitle}>{waiting ? '请稍候再退出' : hasUnsaved ? '放弃未保存的更改？' : '退出 SuWifi 界面？'}</span>}
        description={waiting ? ((state.busy || state.deploying || state.inheritedDeploying) ? '正在完成当前部署操作，请稍候…' : '正在刷新配置，请稍候…') :
          hasUnsaved ? '关闭窗口将丢弃所有网卡尚未保存的草稿和高级参数更改。后台服务不受影响。' :
            '当前没有未保存的更改。退出管理窗口不影响后台守护服务。'}
        cancelLabel={hasUnsaved ? '继续编辑' : '留在窗口'} confirmLabel={hasUnsaved ? '放弃并关闭' : '退出界面'}
        onOpenChange={open => {if (!open) actions.cancelClose();}}
        onConfirm={() => actions.destroyWindow(hasUnsaved)} />}
    </WorkbenchShell>
  );
}
