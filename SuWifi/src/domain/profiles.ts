import type {ProfileAvailability, ProfileInfo, Settings} from '../runtime/contracts.ts';
import {normalize, remainingSlots} from './settings.ts';

const personal = new Set(['WPAPSK', 'WPA2PSK', 'WPA3SAE']);
const enterprise = new Set(['WPA', 'WPA2', 'WPA3', 'WPA3ENT', 'WPA3ENT192']);

type Metadata = Omit<ProfileInfo, 'availability'>;

export function isEnterprise(p: Metadata): boolean {
  return enterprise.has(p.auth);
}

export function authLabel(p: Metadata) {
  return p.open ? '开放网络' : isEnterprise(p) ? '企业 · 机器认证' :
    p.auth === 'WPA3SAE' ? 'WPA3' : p.auth === 'WPA2PSK' ? 'WPA2' : p.auth;
}

export function profileAvailability(p: Metadata): ProfileAvailability {
  if (p.metadataError === 2 || p.metadataError === 1168) return 'missing';
  if (p.metadataError === 5) return 'locked';
  if (p.metadataError !== 0) return 'unreadable';
  if (p.userOnly || !p.canConnect) return 'locked';
  return (personal.has(p.auth) && p.hasKey) || p.open || p.auth === 'OWE' || (isEnterprise(p) && p.machineAuth)
    ? 'available' : 'locked';
}

export function allowed(p: ProfileInfo): boolean {
  return p.availability === 'available' && profileAvailability(p) === 'available';
}

export function canConnect(p: ProfileInfo) {
  return p.canConnect && !p.metadataError && p.availability !== 'missing' && p.availability !== 'unreadable';
}

export function visibleProfile(p: ProfileInfo): boolean {
  return p.availability === 'unreadable' || p.metadataError === 5 ||
    (p.metadataError === 0 && (p.hasKey || p.open || p.auth === 'OWE' || isEnterprise(p)));
}

export function identityChanged(settings: Settings, p: ProfileInfo): boolean {
  const known = settings.profiles.find(c => c.name === p.name);
  if (!known || p.metadataError) return false;
  const hex = normalize(known.ssidHex);
  const tag = normalize(known.authTag);
  return (!!hex && hex !== normalize(p.ssidHex)) || (!!tag && tag !== normalize(p.authTag));
}

export function authorized(settings: Settings, p: ProfileInfo): boolean {
  const candidate = settings.profiles.find(c => c.name === p.name);
  return !!candidate && allowed(p) && (!p.open || candidate.allowOpen) && !identityChanged(settings, p);
}

export function canSelect(p: ProfileInfo, checked: number, reservedMissing: number): boolean {
  return allowed(p) && remainingSlots(checked, reservedMissing) > 0;
}

export function lockReason(p: ProfileInfo): string | null {
  if (allowed(p)) return null;
  if (p.availability === 'unreadable') return '暂不可读';
  if (p.availability === 'missing') return '配置已缺失';
  if (!p.canConnect || p.metadataError === 5) return '无连接权限';
  if (p.userOnly) return '仅当前用户';
  if (isEnterprise(p)) return p.userAuth ? '企业 / 需用户登录' : '企业 / 凭据未证实';
  return '不支持此认证';
}

export function lockHint(p: ProfileInfo, reason: string) {
  return canConnect(p) ? reason + '，无法用于后台开机守护。当前用户仍可点击“连接”手动切换。' : reason;
}
