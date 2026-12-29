import {isTauri} from '@tauri-apps/api/core';
import type {SuWifiRuntime} from './contracts.ts';

declare const __SUWIFI_DESKTOP_ONLY__: boolean;

export async function createRuntime(): Promise<SuWifiRuntime> {
  if (isTauri() && '__TAURI_INTERNALS__' in window) {
    const {createTauriRuntime} = await import('./tauri.ts');
    return createTauriRuntime();
  }
  if (__SUWIFI_DESKTOP_ONLY__) throw new Error('未检测到 Tauri 宿主，请从 SuWifi 桌面应用启动。');
  const {createMockRuntime} = await import('./mock.ts');
  return createMockRuntime(new URLSearchParams(location.search).get('fixture') ?? 'default');
}
