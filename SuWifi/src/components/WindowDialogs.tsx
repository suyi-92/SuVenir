import {useEffect, useState} from 'react';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {AdvancedDialog} from './AdvancedDialog';
import {DeploymentFlow} from './DeploymentFlow';
import {DiagnosticsDialog} from './DiagnosticsDialog';

export function WindowDialogs({state, actions}: {state: WindowState; actions: Controller}) {
  const [trigger] = useState(() => document.activeElement);
  useEffect(() => () => {
    if (trigger instanceof HTMLElement && document.activeElement === document.body) trigger.focus({preventScroll: true});
  }, [trigger]);
  const dialog = state.dialog;
  if (!dialog) return null;
  if (dialog.kind === 'advanced') return <AdvancedDialog settings={dialog.settings} actions={actions} />;
  if (dialog.kind === 'diagnostics') {
    return <DiagnosticsDialog dialog={dialog} actions={actions} service={state.serviceError ? null : state.service} />;
  }
  return <DeploymentFlow dialog={dialog} actions={actions} busy={state.busy} />;
}
