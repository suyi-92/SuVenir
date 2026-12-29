import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTauriRuntime} from '../src/runtime/tauri.ts';
import {defaultSettings} from '../src/domain/settings.ts';
import type {ApplyRequest, Ticket} from '../src/runtime/contracts.ts';

test('全部桌面 IPC 方法使用固定命令和 req 包装', async t => {
  const calls: unknown[] = [];
  const invoke = async (cmd: string, args: unknown) => { calls.push([cmd, args]); };
  Object.assign(globalThis, {window: {__TAURI_INTERNALS__: {invoke}}});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  const guid = '00000000-0000-0000-0000-000000000001';
  const ticket = (job: Ticket['job']): Ticket => ({job, adapterGuid: guid, generation: 2, seq: 1});
  const apply: ApplyRequest = {baseline: {kind: 'missing'}, settings: defaultSettings(guid)};
  const remove = {baseline: apply.baseline};
  const policy = {family: 'Any', preset: 'China', targets: []} as const;
  const theme = {preset: 'silk', mode: 'system'} as const;
  const diagnostics = {source: 'previousEvents'} as const;
  await rt.readConfig();
  await rt.listAdapters(ticket('adapters'));
  await rt.listProfiles(ticket('profiles'));
  await rt.readLink(ticket('link'));
  await rt.scanSignals(ticket('scan'), true);
  await rt.probe(ticket('probe'), {...policy, targets: []});
  await rt.readStatus(ticket('status'));
  await rt.readDiagnostics(diagnostics);
  await rt.validateApply(apply);
  await rt.apply(apply);
  await rt.remove(remove);
  await rt.readUiPreferences();
  await rt.saveUiPreferences(theme);
  await rt.cancel(ticket('scan'));
  assert.deepEqual(calls, [
    ['read_config', {}], ['list_adapters', {req: ticket('adapters')}],
    ['list_profiles', {req: ticket('profiles')}], ['read_link', {req: ticket('link')}],
    ['scan_signals', {req: {ticket: ticket('scan'), fresh: true}}],
    ['probe_target', {req: {ticket: ticket('probe'), policy}}],
    ['read_status', {req: ticket('status')}], ['read_diagnostics', {req: diagnostics}],
    ['validate_apply', {req: apply}], ['apply_settings', {req: apply}], ['remove_service', {req: remove}],
    ['read_ui_preferences', {}], ['save_ui_preferences', {req: theme}], ['cancel_job', {req: ticket('scan')}],
  ]);
});

test('原生错误保留事务与退出码，非结构化错误转成 AppError', async t => {
  const cancelled = {kind: 'cancelled', message: '已取消', win32Code: 1223, transactionId: 'fixture'};
  Object.assign(globalThis, {window: {__TAURI_INTERNALS__: {
    invoke: async (cmd: string) => { throw cmd === 'remove_service' ? cancelled : 'invalid req'; },
  }}});
  t.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  const rt = createTauriRuntime();
  await assert.rejects(rt.remove({baseline: {kind: 'missing'}}), cancelled);
  await assert.rejects(rt.readConfig(), {kind: 'ipc', message: 'invalid req'});
});
