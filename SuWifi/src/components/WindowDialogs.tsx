import {useEffect, useState} from 'react';
import {ConfirmDialog, Notice} from '@sukit/primitives';
import {remainingSlots} from '../domain/settings';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {currentDraft} from '../state/selectors';
import {AddWifiDialog} from './AddWifiDialog';
import {AdvancedDialog} from './AdvancedDialog';
import {DeploymentFlow} from './DeploymentFlow';
import {DiagnosticsDialog} from './DiagnosticsDialog';
import {focusAfterConnect} from './ProfileRow';

export function WindowDialogs({state, actions}: {state: WindowState; actions: Controller}) {
  const [trigger] = useState(() => actions.dialogTrigger);
  const [row] = useState(() => trigger?.closest<HTMLElement>('[data-row-id]'));
  useEffect(() => () => {
    requestAnimationFrame(() => {
      if (document.activeElement === document.body && actions.dialogTrigger === trigger) {
        if (trigger?.isConnected) trigger.focus({preventScroll: true});
        else if (row?.isConnected) focusAfterConnect(row);
      }
    });
  }, [actions, trigger, row]);
  const dialog = state.dialog;
  if (!dialog) return null;
  if (dialog.kind === 'connect') return <ConfirmDialog open tone="danger" title="连接到开放网络"
    description={'「' + dialog.name + '」' + (dialog.ssid && dialog.ssid !== dialog.name ? '（SSID：' + dialog.ssid + '）' : '') +
      '没有无线加密，附近的人可能旁听通信。是否立即连接？'}
    confirmLabel="立即连接" cancelLabel="取消"
    confirmDisabled={state.busy || state.refreshing || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow || Boolean(state.readTimeout)}
    onOpenChange={open => !open && actions.closeDialog()}
    onConfirm={() => actions.confirm(dialog)} />;
  if (dialog.kind === 'forgetWifi') {
    const nameLabel = '「' + dialog.profileName + '」'
      + (dialog.ssid && dialog.ssid !== dialog.profileName ? '（SSID：' + dialog.ssid + '）' : '');
    const details = [
      '将从 Windows 系统中彻底移除 ' + nameLabel + ' 的已保存无线配置与密码。之后再次连接此热点需重新输入密码。',
      dialog.isCurrent ? '当前正连接在此网络，忘记后无线连接将立即断开。' : '',
      dialog.isSavedInService
        ? '该网络原已部署在开机守护白名单中，移除后请保存守护配置以同步后台服务。'
        : dialog.isChecked
          ? '该网络也将一并从当前守护草稿白名单中取消勾选。'
          : '',
    ].filter(Boolean).join(' ');
    return (
      <ConfirmDialog
        open
        tone="danger"
        title="忘记此无线网络？"
        description={details}
        confirmLabel="忘记此网络"
        cancelLabel="取消"
        loading={state.forgettingWifi}
        confirmDisabled={
          state.forgettingWifi || state.addingWifi || state.busy || state.refreshing
          || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow
          || Boolean(state.readTimeout)
        }
        onOpenChange={open => {
          if (!open && !state.forgettingWifi) actions.closeDialog();
        }}
        onConfirm={() => actions.confirm(dialog)}
      >
        {dialog.error && <Notice tone="danger">{dialog.error}</Notice>}
      </ConfirmDialog>
    );
  }
  if (dialog.kind === 'addWifi') {
    const draft = currentDraft(state);
    const whitelistFull = Boolean(
      draft && remainingSlots(draft.rows.filter(r => r.checked).length, draft.reservedMissing.length) <= 0,
    );
    return (
      <AddWifiDialog
        network={dialog.network}
        overwriteProfileName={dialog.overwriteProfileName}
        error={dialog.error}
        busy={state.addingWifi || state.busy || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow}
        radioOff={state.link?.radio === 'off'}
        whitelistFull={whitelistFull}
        readTimeout={state.readTimeout ?? undefined}
        actions={actions}
      />
    );
  }
  if (dialog.kind === 'advanced') return <AdvancedDialog settings={dialog.settings} actions={actions}
    locked={state.busy || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow}
    readOnly={Boolean(state.readTimeout)}
    readTimeout={state.readTimeout ?? undefined}
    windowError={state.hint?.windowError ? state.hint.message : undefined} />;
  if (dialog.kind === 'diagnostics') {
    return <DiagnosticsDialog dialog={dialog} actions={actions} service={state.serviceError ? null : state.service} />;
  }
  return <DeploymentFlow dialog={dialog} actions={actions} state={state} />;
}
