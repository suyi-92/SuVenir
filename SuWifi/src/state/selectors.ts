import {profileKey, type AdapterDraft, type Hint, type WindowState} from './model.ts';
import {allowed} from '../domain/profiles.ts';
import type {AdapterInfo, LinkSnapshot, ProfileInfo, Settings} from '../runtime/contracts.ts';
import {defaultSettings, normalize, samePolicy} from '../domain/settings.ts';
import {canonicalSsidKey} from './reducer.ts';

export function linkMatchesProfile(
  link: LinkSnapshot | null,
  profile: Pick<ProfileInfo, 'name' | 'ssid' | 'ssidHex' | 'metadataError' | 'availability'>,
): boolean {
  if (!link?.connected || link.radio === 'off' || (link.state && link.state !== 'connected')) return false;
  if (link.profileName !== profile.name) return false;
  const readable = profile.metadataError === 0
    && profile.availability !== 'unreadable'
    && profile.availability !== 'missing';
  if (!readable) return true;
  const profileKeyVal = canonicalSsidKey(profile.ssid, profile.ssidHex);
  if (profileKeyVal == null || profileKeyVal === '') return true;
  const linkKey = canonicalSsidKey(link.ssid, link.ssidHex);
  if (linkKey == null || linkKey === '') return false;
  return linkKey === profileKeyVal;
}

export function formatAdapterName(adapter?: AdapterInfo) {
  if (!adapter) return '已保存网卡';
  const description = adapter.description?.trim();
  return description && !adapter.name.includes(description) ? adapter.name + ' · ' + description : adapter.name;
}

export function linkLabel(link: LinkSnapshot | null, error: string | null) {
  if (error || link?.state === 'unknown') return '状态未知';
  if (link?.state === 'transitioning') return '切换中';
  return !link ? '暂无数据' : link.connected ? '已连接' : '未连接';
}

export function currentDraft(s: WindowState) {
  return s.selectedAdapter ? s.drafts.get(s.selectedAdapter) : undefined;
}

export function draftDirty(
  draft: Pick<AdapterDraft, 'settings' | 'clearedMissing'> & {changedIdentities?: ReadonlySet<string>},
  saved: Readonly<Settings> | null,
  pendingOpen?: ReadonlySet<string>,
) {
  const {settings, clearedMissing, changedIdentities} = draft;
  const base = saved ?? defaultSettings();
  if (clearedMissing.length || settings.bySignal !== base.bySignal || !samePolicy(settings, base)) return true;
  const original = base.adapter === settings.adapter ? base.profiles : [];
  return settings.profiles.length !== original.length || settings.profiles.some((p, i) => {
    const old = original[i];
    // Legacy name-only entries acquire a fingerprint on read, without a user edit.
    return old.name !== p.name || old.allowOpen !== p.allowOpen ||
      changedIdentities?.has(p.name) || pendingOpen?.has(profileKey(settings.adapter, p.name)) ||
      (!!old.ssidHex && normalize(old.ssidHex) !== normalize(p.ssidHex)) ||
      (!!old.authTag && normalize(old.authTag) !== normalize(p.authTag));
  });
}

export function canPollLink(s: WindowState) {
  return !!s.selectedAdapter && s.displayedAdapter === s.selectedAdapter &&
    !s.refreshing && !s.busy && !s.inheritedDeploying && !s.reconciling && !s.closingWindow && !s.adapterListError &&
    !s.adapters.find(a => a.adapterGuid === s.selectedAdapter)?.offline;
}

export function canScanAdapter(s: WindowState) {
  return canPollLink(s) && !s.adapterError;
}

export function ready(s: WindowState) {
  return canScanAdapter(s) && !s.readTimeout;
}

export function protectedSelection(s: WindowState, draft: AdapterDraft) {
  const names = new Set(draft.settings.profiles.map(p => p.name));
  if (s.saved?.adapter === draft.settings.adapter) s.saved.profiles.forEach(c => names.add(c.name));
  return draft.rows.some(row => row.profile.availability === 'unreadable' && names.has(row.profile.name));
}

export function selectedSettings(draft: AdapterDraft) {
  const candidates = new Map(draft.settings.profiles.map(p => [p.name, p]));
  return {...draft.settings, profiles: draft.rows.filter(r => r.checked && allowed(r.profile)).map(r => ({
    ...candidates.get(r.profile.name)!, allowOpen: r.profile.open && !r.pendingOpen,
  }))};
}

function canEditMissing(s: WindowState) {
  const draft = currentDraft(s);
  return ready(s) && !s.dialog && !s.externalChange && !s.readFailed && !!draft &&
    !protectedSelection(s, draft);
}

export function canClearMissing(s: WindowState) {
  return !!currentDraft(s)?.confirmedMissing.length && canEditMissing(s);
}

export function canRestoreMissing(s: WindowState) {
  return !!currentDraft(s)?.clearedMissing.length && canEditMissing(s);
}

export function canDeploy(s: WindowState) {
  const draft = currentDraft(s);
  return (!!s.service || s.serviceError) && ready(s) && !s.deploying && !s.inheritedDeploying && !s.reconciling && !s.closingWindow &&
    !s.externalChange && !s.readFailed && !!draft &&
    draft.rows.some(row => row.checked) && !protectedSelection(s, draft);
}

export function canRemove(s: WindowState) {
  return !!s.service?.installed && !s.serviceError && !s.externalChange && !s.readFailed &&
    !s.busy && !s.deploying && !s.inheritedDeploying && !s.reconciling && !s.closingWindow && !s.refreshing;
}

export function notice(s: WindowState): Hint {
  const draft = currentDraft(s);
  const warning = (message: string): Hint => ({tone: 'warning', message});
  if (s.busy) return {tone: 'info', message: s.busyKind === 'remove' ? '正在停用并卸载守护服务…' : '正在更新守护服务…'};
  if (s.inheritedDeploying) return {tone: 'info', message: '正在更新守护服务…'};
  if (s.hint?.windowError) return warning(s.hint.message);
  if (s.readFailed) return warning(s.readTimeout ?? s.adapterError ?? '配置暂时无法读取，已禁止覆盖与卸载。请刷新后重试。');
  if (s.externalChange) return warning('磁盘配置已更新，已保留所有网卡草稿。重新加载后才能应用或卸载。');
  if (s.adapterError) return warning(s.adapterError);
  if (draft && protectedSelection(s, draft)) return warning('已选配置暂不可读，已保护原白名单。请稍后刷新。');
  if (s.hint && !s.hint.connection && s.hint.tone !== 'positive') return {tone: s.hint.tone, message: s.hint.message};
  if (s.serviceError) return warning('服务状态暂不可读，应用将按实际注册状态安装或重启服务。');
  if (s.hint?.connection) return s.hint;
  if (s.linkError) return warning(s.linkError);
  if (s.configCorrupted) return warning('配置文件损坏，重新选择配置并确认后可重建。');
  if (s.scan?.state === 'denied' || s.scan?.state === 'failed') return warning(s.scan.notice);
  if (s.refreshing || s.reconciling) return {tone: 'info', message: '正在读取网卡和已保存配置…'};
  if (!s.selectedAdapter) return warning('未发现无线网卡，请检查设备后刷新。');
  if (s.adapters.find(a => a.adapterGuid === s.selectedAdapter)?.offline) {
    return warning('网卡离线，已保留配置。设备恢复后请刷新。');
  }
  if (!ready(s)) return {tone: 'info', message: '正在读取已保存的无线配置…'};
  if (draft?.clearedMissing.length) return warning('已释放 ' + draft.clearedMissing.length + ' 个缺失配置占位（保存后生效）');
  if (draft?.confirmedMissing.length) {
    const names = draft.confirmedMissing;
    return warning('已为 ' + names.length + ' 个缺失配置保留名额 · ' + names.slice(0, 2).join('、') + (names.length > 2 ? '…' : ''));
  }
  if (draft?.rows.some(r => r.identityChanged)) return warning(draft.rows.some(r => r.identityChanged && r.checked)
    ? '已重新勾选身份变更配置，保存时将确认并更新身份指纹。'
    : '同名配置的身份已变更，已暂停自动连接。请核对后重新勾选。');
  if (draft?.rows.some(r => r.checked && r.pendingOpen)) return warning('已选开放网络没有无线加密，保存前需要确认风险。');
  if (draft?.reservedMissing.length) return warning('已为缺失配置保留名额，保存时需确认是否移除。');
  if (s.service?.running) {
    const issues = [s.service.stale && '守护服务状态长时间未更新', s.service.validation === 'review' && '服务账户配置待复核',
      s.service.target === 'unreachable' && '当前探测目标不可达'].filter(Boolean);
    if (issues.length > 1) return warning(issues.join('，且') + '，请查看日志。');
    if (s.service.stale) return warning('守护服务状态长时间未更新，请打开查看日志核实运行情况。');
    if (s.service.validation === 'review') return warning('服务账户配置待复核，部分网络可能无法在登录前自动连接。');
    if (s.service.target === 'unreachable') return warning('当前探测目标不可达，守护服务正在按白名单监测恢复。');
  }
  if (!draft?.rows.length) return {tone: 'info', message: '当前网卡没有已保存的 Wi-Fi 配置，请先在 Windows 中连接并保存网络后刷新。'};
  if (!draft.rows.some(r => allowed(r.profile))) return warning('已保存的 Wi-Fi 均不符合无人值守准入条件，请核对各行锁定原因。');
  if (s.hint) return s.hint;
  if (!draft?.rows.some(r => r.checked)) return {tone: 'info', message: '勾选至少一个已保存的网络即可启用守护。未勾选时也可检测网络。'};
  return {tone: 'info', message: draft.settings.bySignal
    ? '故障时优先尝试信号更强的网络，信号相同时按列表顺序轮询。'
    : '故障时按白名单顺序尝试连接。拖动手柄或按 Alt + ↑ / ↓ 调整顺序。'};
}

export function bannerNotice(s: WindowState): Hint | null {
  const draft = currentDraft(s);
  if (s.busy || s.inheritedDeploying) return notice(s);
  if (s.hint) return notice(s);
  if (
    s.readFailed
    || s.externalChange
    || s.adapterError
    || (draft && protectedSelection(s, draft))
    || s.serviceError
    || s.linkError
    || s.configCorrupted
    || s.scan?.state === 'denied'
    || s.scan?.state === 'failed'
  ) {
    return notice(s);
  }
  if (s.refreshing || s.reconciling) return null;
  if (!s.selectedAdapter) return notice(s);
  if (s.adapters.find(a => a.adapterGuid === s.selectedAdapter)?.offline) return notice(s);
  if (!ready(s)) return null;
  if (
    draft?.clearedMissing.length
    || draft?.confirmedMissing.length
    || draft?.rows.some(r => r.identityChanged)
    || draft?.rows.some(r => r.checked && r.pendingOpen)
    || draft?.reservedMissing.length
  ) {
    return notice(s);
  }
  if (s.service?.running && (s.service.stale || s.service.validation === 'review' || s.service.target === 'unreachable')) {
    return notice(s);
  }
  if (draft?.rows.length && !draft.rows.some(r => allowed(r.profile))) {
    return notice(s);
  }
  return null;
}
