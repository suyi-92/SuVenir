import type {AppError, ApplyRequest, Candidate, ConfigBaseline, ProfileInfo, Settings} from '../runtime/contracts.ts';
import {MAX_PROFILES, normalize, validateSettings} from './settings.ts';
import {allowed, authLabel, identityChanged} from './profiles.ts';

interface IdentityChange {
  name: string;
  auth: string;
  authTag: string;
  previousAuth?: string;
  ssidHex?: string;
  previousSsidHex?: string;
}

export type Confirmation =
  | {kind: 'switchAdapter' | 'repair'}
  | {kind: 'identityChanged'; changes: IdentityChange[]}
  | {kind: 'openRisk' | 'removeMissing'; names: string[]};

export function rememberIdentity(candidate: Candidate, observed?: ProfileInfo): Candidate {
  if (!observed || observed.metadataError || !observed.ssidHex || !observed.authTag) return candidate;
  const hex = normalize(candidate.ssidHex);
  const tag = normalize(candidate.authTag);
  if ((hex && hex !== normalize(observed.ssidHex)) || (tag && tag !== normalize(observed.authTag))) return candidate;
  if (hex && tag) return candidate;
  return {...candidate, ssidHex: hex ? candidate.ssidHex : observed.ssidHex, authTag: tag ? candidate.authTag : observed.authTag};
}

export function confirmationQueue(
  {settings, baseline}: ApplyRequest,
  {saved, profiles, reservedMissing, clearedMissing = [], baselineProfiles = []}:
    Pick<DeploymentContext, 'saved' | 'profiles' | 'reservedMissing'> &
    {clearedMissing?: string[]; baselineProfiles?: readonly Candidate[]},
  changedInDraft: ReadonlySet<string> = new Set(),
): Confirmation[] {
  const steps: Confirmation[] = [];
  const switching = saved && saved.adapter.toLowerCase() !== settings.adapter.toLowerCase();
  if (switching) steps.push({kind: 'switchAdapter'});
  if (baseline.kind === 'corrupt') steps.push({kind: 'repair'});
  const changes: IdentityChange[] = [];
  const open: string[] = [];
  for (const {name} of settings.profiles) {
    const p = profiles.find(item => item.name === name);
    if (!p) continue;
    const previous = switching ? null : saved;
    const different = changedInDraft.has(name) || identityChanged(settings, p) ||
      (previous && identityChanged(previous, p));
    if (different) {
      const old = previous?.profiles.find(c => c.name === name);
      const remembered = baselineProfiles.find(c => c.name === name);
      const previousAuth = old?.authTag || remembered?.authTag;
      const prevSsidHex = old?.ssidHex || remembered?.ssidHex;
      changes.push({name, auth: authLabel(p), authTag: p.authTag, previousAuth,
        ...(prevSsidHex && normalize(prevSsidHex) !== normalize(p.ssidHex) &&
          {ssidHex: p.ssidHex, previousSsidHex: prevSsidHex})});
    }
    if (p.open && (different || !previous?.profiles.some(c => c.name === name && c.allowOpen))) open.push(name);
  }
  if (changes.length) steps.push({kind: 'identityChanged', changes});
  if (open.length) steps.push({kind: 'openRisk', names: open});
  const missing = new Set([...reservedMissing, ...clearedMissing]);
  for (const {name} of settings.profiles) missing.delete(name);
  if (missing.size) steps.push({kind: 'removeMissing', names: [...missing]});
  return steps;
}

export function checkBaseline(expected: ConfigBaseline, current: ConfigBaseline): AppError | null {
  if (expected.kind === 'unreadable' || current.kind === 'unreadable') {
    return {kind: 'unreadable', message: '配置暂时无法读取，请刷新后重试。'};
  }
  if (expected.kind !== current.kind || (expected.kind === 'valid' &&
      current.kind === 'valid' && expected.generation !== current.generation)) {
    return {kind: 'conflict', message: '配置已被其他窗口或进程更新，请刷新后重试。'};
  }
  return null;
}

const escapeText = (text: string) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const attr = (key: string, value: string | number | boolean) =>
  ' ' + key + '="' + escapeText(String(value)).replaceAll('"', '&quot;') + '"';

export function submissionXml({settings: s, baseline}: ApplyRequest): string {
  if (baseline.kind === 'unreadable') throw new Error('配置暂时无法读取。');
  const marker = baseline.kind === 'valid' ? attr('generation', baseline.generation)
    : attr(baseline.kind === 'missing' ? 'create' : 'repair', true);
  const keys = ['adapter', 'bySignal', 'interval', 'failures', 'joinSeconds', 'roundDelay', 'preset', 'family'] as const;
  const rows = ['<SuWifi' + marker + keys.map(k => attr(k, s[k])).join('') + '>'];
  for (const t of s.targets) {
    rows.push('  <target' + attr('protocol', t.protocol) + attr('host', t.host) + attr('port', t.port) +
      (t.explicitScope ? attr('scope', t.explicitScope) : '') +
      (t.expectedStatus ? attr('expectedStatus', t.expectedStatus) : '') +
      (t.protocol !== 'Tcp' && t.sniHost ? attr('sni', t.sniHost) : '') +
      (t.protocol === 'Https' ? attr('path', t.path ?? '/') : '') + ' />');
  }
  for (const p of s.profiles) {
    const hex = normalize(p.ssidHex);
    const tag = normalize(p.authTag);
    rows.push('  <profile' + (p.allowOpen ? attr('allowOpen', true) : '') +
      (hex ? attr('ssid', hex) : '') + (tag ? attr('auth', tag) : '') + '>' + escapeText(p.name) + '</profile>');
  }
  return [...rows, '</SuWifi>'].join('\r\n');
}

export const COMMAND_LIMIT = 30_000;

export function commandLength(executable: string, xml: string): number {
  const bytes = new TextEncoder().encode(xml).length;
  return executable.length + 4 + 33 + 9 + 8 + 4 * Math.ceil(bytes / 3);
}

export function checkCapacity(executable: string, request: ApplyRequest): AppError | null {
  const {settings, baseline} = request;
  if (baseline.kind === 'unreadable') return {kind: 'unreadable', message: '配置暂时无法读取，请刷新后重试。'};
  if (commandLength(executable, submissionXml(request)) <= COMMAND_LIMIT) return null;
  const reduced: Settings = {...settings, preset: 'China', targets: []};
  if (settings.targets.length && commandLength(executable, submissionXml({baseline, settings: reduced})) <= COMMAND_LIMIT) {
    return {kind: 'targetsTooLong', field: 'targets', message: '请减少自定义端点或缩短主机名和路径。'};
  }
  return {kind: 'profilesTooLong', field: 'profiles', message: '请减少勾选的无线配置。'};
}

export interface DeploymentContext {
  saved: Readonly<Settings> | null;
  profiles: ProfileInfo[];
  reservedMissing: string[];
  externalChange: boolean;
  readFailed: boolean;
  executable: string;
}

export function preflight(request: ApplyRequest, context: DeploymentContext): AppError | null {
  const {settings, baseline} = request;
  const {saved, profiles, reservedMissing, readFailed, externalChange, executable} = context;
  if (readFailed || baseline.kind === 'unreadable') return {kind: 'unreadable', message: '请刷新后重读配置。'};
  if (externalChange) return {kind: 'conflict', message: '磁盘配置已更新，请刷新后重试。'};
  const selected = new Set(settings.profiles.map(p => p.name));
  const protectedNames = new Set([...selected, ...reservedMissing]);
  if (saved?.adapter.toLowerCase() === settings.adapter.toLowerCase()) {
    saved.profiles.forEach(p => protectedNames.add(p.name));
  }
  if (profiles.some(p => p.availability === 'unreadable' && protectedNames.has(p.name))) {
    return {kind: 'profileUnreadable', message: '已选配置暂不可读，请刷新后重试。'};
  }
  if (selected.size + reservedMissing.length > MAX_PROFILES) {
    return {kind: 'profileLimit', field: 'profiles', message: '最多勾选 128 个轮询配置。'};
  }
  const invalid = validateSettings(settings, saved ?? undefined);
  if (invalid) return invalid;
  for (const {name, allowOpen} of settings.profiles) {
    const p = profiles.find(item => item.name === name);
    if (!p || !allowed(p)) return {kind: 'profileUnavailable', message: '请选择所有用户可用且可连接的配置。'};
    if (identityChanged(settings, p)) return {kind: 'identityChanged', message: '配置身份已变更，请重新确认。'};
    if (p.open && !allowOpen) return {kind: 'openRisk', message: '请先确认开放网络风险。'};
  }
  return checkCapacity(executable, request);
}
