import type {AppError, Candidate, Settings} from '../runtime/contracts.ts';
import {validateProbe} from './probePolicy.ts';

export const MAX_PROFILES = 128;
export const timingBounds = {
  interval: [3, 120],
  failures: [2, 10],
  joinSeconds: [8, 90],
  roundDelay: [5, 300],
} as const;

export function defaultSettings(adapter = ''): Settings {
  return {
    adapter, bySignal: false, interval: 8, failures: 3, joinSeconds: 16, roundDelay: 15,
    preset: 'China', family: 'Any', targets: [], profiles: [],
  };
}

export function cloneSettings(settings: Readonly<Settings>): Settings {
  return structuredClone(settings);
}

export function cloneForAdapter(settings: Readonly<Settings>, adapter: string): Settings {
  return cloneSettings({...settings, adapter, profiles: []});
}

export function samePolicy(a: Settings, b: Settings) {
  return a.interval === b.interval && a.failures === b.failures && a.joinSeconds === b.joinSeconds &&
    a.roundDelay === b.roundDelay && a.preset === b.preset && a.family === b.family &&
    a.targets.length === b.targets.length && a.targets.every((t, i) => {
      const other = b.targets[i];
      return t.protocol === other.protocol && t.host === other.host && t.port === other.port &&
        t.explicitScope === other.explicitScope && (t.sniHost || '') === (other.sniHost || '') &&
        (t.path ?? '/') === (other.path ?? '/') && t.expectedStatus === other.expectedStatus;
    });
}

export function sameSettings(a: Readonly<Settings>, b: Readonly<Settings>) {
  return a.adapter.toLowerCase() === b.adapter.toLowerCase() && a.bySignal === b.bySignal &&
    samePolicy(a, b) && a.profiles.length === b.profiles.length && a.profiles.every((profile, i) => {
      const other = b.profiles[i];
      return profile.name === other.name && profile.allowOpen === other.allowOpen &&
        normalize(profile.ssidHex) === normalize(other.ssidHex) && normalize(profile.authTag) === normalize(other.authTag);
    });
}

export function remainingSlots(checked: number, reservedMissing: number): number {
  return Math.max(0, MAX_PROFILES - checked - reservedMissing);
}

export function validateTiming(settings: Settings): AppError | null {
  for (const field of Object.keys(timingBounds) as (keyof typeof timingBounds)[]) {
    const [min, max] = timingBounds[field];
    const value = settings[field];
    if (!Number.isInteger(value) || value < min || value > max) {
      return {kind: 'invalidSettings', field, message: '检测间隔或重试设置超出范围。'};
    }
  }
  return null;
}

export function normalize(value?: string): string {
  return value?.trim().toUpperCase() ?? '';
}

export function validIdentity(candidate: Pick<Candidate, 'ssidHex' | 'authTag'>): boolean {
  const hex = normalize(candidate.ssidHex);
  const tag = normalize(candidate.authTag);
  return (!hex || /^(?:[0-9A-F]{2}){1,32}$/.test(hex)) && tag.length <= 96 && !/\p{Cc}/u.test(tag);
}

export function validateSettings(s: Settings, previous?: Readonly<Settings>): AppError | null {
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(s.adapter) || !/[^0-]/.test(s.adapter)) {
    return {kind: 'invalidSettings', field: 'adapter', message: '请选择无线网卡。'};
  }
  const names = s.profiles.map(p => p.name);
  if (names.length > MAX_PROFILES) {
    return {kind: 'profileLimit', field: 'profiles', message: '最多勾选 128 个轮询配置。'};
  }
  if (!names.length || names.some(n => !n || n.length > 255 || /\p{Cc}/u.test(n)) ||
      new Set(names).size !== names.length || !s.profiles.every(validIdentity)) {
    return {kind: 'invalidSettings', field: 'profiles', message: '至少勾选一个有效配置，名称不能重复。'};
  }
  return validateTiming(s) ?? validateProbe(s, previous?.targets);
}
