import type {AdapterDraft, Hint, WindowState} from './model.ts';
import {allowed} from '../domain/profiles.ts';

export function currentDraft(s: WindowState) {
  return s.selectedAdapter ? s.drafts.get(s.selectedAdapter) : undefined;
}

export function ready(s: WindowState) {
  return !!s.selectedAdapter && s.displayedAdapter === s.selectedAdapter &&
    !s.refreshing && !s.busy && !s.adapterError && !s.adapters.find(a => a.adapterGuid === s.selectedAdapter)?.offline;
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

export function canClearMissing(s: WindowState) {
  const draft = currentDraft(s);
  return ready(s) && !s.dialog && !s.externalChange && !s.readFailed && !!draft?.confirmedMissing.length &&
    !protectedSelection(s, draft);
}

export function canDeploy(s: WindowState) {
  const draft = currentDraft(s);
  return ready(s) && !s.externalChange && !s.readFailed && !!draft &&
    draft.rows.some(row => row.checked) && !protectedSelection(s, draft);
}

export function canRemove(s: WindowState) {
  return !!s.service?.installed && !s.serviceError && !s.externalChange && !s.readFailed && !s.busy && !s.refreshing;
}

export function notice(s: WindowState): Hint {
  const draft = currentDraft(s);
  const warning = (message: string): Hint => ({tone: 'warning', message});
  if (s.readFailed) return warning('配置暂时无法读取，已禁止覆盖与卸载。请刷新后重试。');
  if (s.externalChange) return warning('磁盘配置已更新，已保留所有网卡草稿。重新加载后才能应用或卸载。');
  if (s.adapterError) return warning(s.adapterError);
  if (s.busy) return {tone: 'info', message: '正在更新守护服务…'};
  if (draft && protectedSelection(s, draft)) return warning('已选配置暂不可读，已保护原白名单。请稍后刷新。');
  if (s.hint) return s.hint;
  if (s.linkError) return warning(s.linkError);
  if (s.configCorrupted) return warning('配置文件损坏，重新选择配置并确认后可重建。');
  if (s.scan?.state === 'denied' || s.scan?.state === 'failed') return warning(s.scan.notice);
  if (s.serviceError) return warning('暂时无法读取服务状态。');
  if (s.refreshing) return {tone: 'info', message: '正在读取网卡和已保存配置…'};
  if (!s.selectedAdapter) return warning('未发现无线网卡，请检查设备后刷新。');
  if (s.adapters.find(a => a.adapterGuid === s.selectedAdapter)?.offline) {
    return warning('网卡离线，已保留配置。设备恢复后请刷新。');
  }
  if (!ready(s)) return {tone: 'info', message: '正在读取已保存的无线配置…'};
  if (draft?.rows.some(r => r.identityChanged)) return warning('同名配置的身份已变更，已暂停自动连接。请核对后重新勾选。');
  if (draft?.rows.some(r => r.checked && r.pendingOpen)) return warning('已选开放网络没有无线加密，保存前需要确认风险。');
  if (draft?.reservedMissing.length) return warning('已为缺失配置保留名额，保存时需确认是否移除。');
  if (s.scan?.notice) return {tone: 'info', message: s.scan.notice};
  if (!draft?.rows.some(r => r.checked)) return {tone: 'info', message: '勾选至少一个已保存的网络即可启用守护。未勾选时也可检测网络。'};
  return {tone: 'info', message: draft.settings.bySignal
    ? '故障时优先尝试信号更强的网络，信号相同时按列表顺序轮询。'
    : '故障时按白名单顺序尝试连接。拖动手柄或按 Alt + ↑ / ↓ 调整顺序。'};
}
