import {invoke as nativeInvoke} from '@tauri-apps/api/core';
import type {AppError, SuWifiRuntime} from './contracts.ts';

async function invoke<T>(command: string, args?: {req: unknown}): Promise<T> {
  try {
    return await nativeInvoke<T>(command, args);
  } catch (error) {
    if (error && typeof error === 'object' && 'kind' in error && 'message' in error) throw error;
    throw {kind: 'ipc', message: String(error)} satisfies AppError;
  }
}

export function createTauriRuntime(): SuWifiRuntime {
  return {
    readConfig: () => invoke('read_config'),
    listAdapters: req => invoke('list_adapters', {req}),
    listProfiles: req => invoke('list_profiles', {req}),
    readLink: req => invoke('read_link', {req}),
    scanSignals: (ticket, fresh) => invoke('scan_signals', {req: {ticket, fresh}}),
    probe: (ticket, policy) => invoke('probe_target', {req: {ticket, policy}}),
    readStatus: req => invoke('read_status', {req}),
    readDiagnostics: req => invoke('read_diagnostics', {req}),
    validateApply: req => invoke('validate_apply', {req}),
    apply: req => invoke('apply_settings', {req}),
    remove: req => invoke('remove_service', {req}),
    readUiPreferences: () => invoke('read_ui_preferences'),
    saveUiPreferences: req => invoke('save_ui_preferences', {req}),
    cancel: req => invoke('cancel_job', {req}),
    dispose() {},
  };
}
