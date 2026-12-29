import {useEffect, useState} from 'react';
import type {SuWifiRuntime} from '../runtime/contracts.ts';
import {createController} from './controller.ts';
import {initialState} from './reducer.ts';

export function useSuWifiController(runtime: SuWifiRuntime) {
  const [state, setState] = useState(initialState);
  const [actions] = useState(() => createController(runtime, setState));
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
