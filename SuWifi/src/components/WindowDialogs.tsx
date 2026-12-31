import {useEffect, useState} from 'react';
import {ConfirmDialog} from '@sukit/primitives';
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
