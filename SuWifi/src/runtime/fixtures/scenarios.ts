import type {AdapterInfo, ConfigSnapshot, ProfileInfo} from '../contracts.ts';
import {defaultSettings} from '../../domain/settings.ts';
import {profileAvailability} from '../../domain/profiles.ts';

export const scenarios = [
  'default', 'installed', 'degraded', 'conflict', 'corrupt', 'unreadable', 'offline',
  'no-wlan', 'wlan-stopped', 'no-adapter', 'denied', 'transient', 'identity', 'open',
  'capacity', 'missing', 'stale', 'race', 'setup-error', 'uac-cancel', 'mismatch',
] as const;
export type Scenario = typeof scenarios[number];

export const adapters: AdapterInfo[] = [
  {adapterGuid: '00000000-0000-0000-0000-00000000000a', name: 'WLAN', description: 'Intel(R) Wi-Fi 6E AX210 160MHz', connected: true, offline: false},
  {adapterGuid: '00000000-0000-0000-0000-00000000000b', name: 'WLAN 2', description: 'USB Wireless AC1300 Adapter', connected: false, offline: false},
];

function profile(name: string, auth = 'WPA2PSK', extra: Partial<ProfileInfo> = {}): ProfileInfo {
  const open = auth === 'OPEN';
  const ssidHex = Array.from(new TextEncoder().encode(name), b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const p: ProfileInfo = {
    name, ssid: name, ssidHex, auth, authTag: auth + (open ? '/NONE' : '/AES'),
    userOnly: false, canConnect: true, hasKey: auth.endsWith('PSK') || auth === 'WPA3SAE',
    open, machineAuth: false, userAuth: false, metadataError: 0, availability: 'available', ...extra,
  };
  return {...p, availability: profileAvailability(p)};
}

export function fixtureProfiles(scene: Scenario, guid: string): ProfileInfo[] {
  if (guid === adapters[1].adapterGuid) return [
    profile('Fixture-B'), profile('USB-Lab-5G', 'WPA3SAE'), profile('Annex-Guest', 'OPEN'),
  ];
  if (scene === 'capacity' || scene === 'missing') {
    const count = scene === 'capacity' ? 130 : 129;
    return Array.from({length: count}, (_, i) => profile('Fixture-' + String(i + 1).padStart(3, '0')));
  }
  const rows = [
    profile('Office-5G-Lab', 'WPA3SAE'),
    profile('Studio-Lab', 'WPA2PSK', scene === 'transient' ? {metadataError: 170} :
      scene === 'identity' ? {authTag: 'WPA2PSK/TKIP'} : {}),
    profile('Campus-Corp-Auto', 'WPA2', {machineAuth: true, authTag: 'WPA2/AES/MACHINE'}),
    profile('Workshop-Lab', 'OWE'),
    profile('Atrium-Guest', 'OPEN'),
    profile('Archive-2.4G', 'WPA2PSK'),
    profile('Meeting-Lab', 'WPA3SAE'),
    profile('Design-Lab', 'WPA2PSK', {userOnly: true}),
    profile('Campus-User', 'WPA2', {userAuth: true, authTag: 'WPA2/AES/USER'}),
    profile('Restricted-Lab', 'WPA2PSK', {metadataError: 5, canConnect: false}),
  ];
  if (scene === 'open') rows.unshift(profile('Lounge-Open', 'OPEN'));
  return rows;
}

export function fixtureConfig(scene: Scenario): ConfigSnapshot {
  if (scene === 'unreadable') return {baseline: {kind: 'unreadable', reason: '配置文件暂时无法读取'}, settings: null};
  if (scene === 'corrupt') return {baseline: {kind: 'corrupt'}, settings: null};
  if (['default', 'no-wlan', 'wlan-stopped', 'no-adapter', 'denied', 'open', 'race'].includes(scene)) {
    return {baseline: {kind: 'missing'}, settings: null};
  }
  const settings = defaultSettings(adapters[0].adapterGuid);
  if (scene === 'stale') {
    settings.preset = 'Custom';
    settings.targets = [{protocol: 'Https', host: 'legacy.example', port: 443, path: '/' + 'a'.repeat(280), expectedStatus: 0}];
  }
  const count = scene === 'capacity' ? 128 : scene === 'missing' ? 127 : 3;
  settings.profiles = fixtureProfiles(scene, settings.adapter).slice(0, count)
    .map(({name, ssidHex, authTag}) => ({name, ssidHex, authTag, allowOpen: false}));
  if (scene === 'identity') Object.assign(settings.profiles[1], {ssidHex: '414243', authTag: 'WPA2PSK/AES'});
  if (scene === 'missing') settings.profiles.splice(1, 0, {name: 'Fixture-Former', allowOpen: false});
  return {baseline: {kind: 'valid', generation: '1'.padStart(32, '0')}, settings};
}
