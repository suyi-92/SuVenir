import {useEffect, useState} from 'react';
import type {CloseAction, SuWifiRuntime} from '../runtime/contracts.ts';
import {createController} from './controller.ts';
import {initialState} from './reducer.ts';

export function useSuWifiController(runtime: SuWifiRuntime, closeAction?: CloseAction) {
  const [state, setState] = useState(() => initialState(closeAction));
  const [actions] = useState(() => createController(runtime, setState, undefined, closeAction));
  useEffect(() => {
    // StrictMode runs a setup/cleanup pair before the real mount.
    let stopped = false;
    let started = false;
    queueMicrotask(() => {
      if (stopped) return;
      started = true;
      void actions.start();
    });
    return () => {
      stopped = true;
      if (started) actions.dispose();
    };
  }, [actions]);
  return {state, actions};
}
