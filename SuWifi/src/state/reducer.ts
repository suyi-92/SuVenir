import type {AdapterInfo, ConfigSnapshot, LinkSnapshot, ProfileInfo, ScanResult, Settings} from '../runtime/contracts.ts';
import {checkBaseline, rememberIdentity} from '../domain/deployment.ts';
import {allowed, identityChanged, lockReason, visibleProfile} from '../domain/profiles.ts';
import {cloneForAdapter, cloneSettings, defaultSettings, MAX_PROFILES} from '../domain/settings.ts';
import {profileKey, type AdapterDraft, type ProfileRow, type WindowState} from './model.ts';
import {canClearMissing, currentDraft, ready} from './selectors.ts';

export function initialState(): WindowState {
  return {
    saved: null, baseline: {kind: 'missing'}, selectedAdapter: null, displayedAdapter: null,
    drafts: new Map(), explicitlyUnchecked: new Set(), pendingOpen: new Set(),
    dirty: false, externalChange: false, readFailed: false, configCorrupted: false, busy: false,
    listGeneration: 0, adapters: [], refreshing: false, adapterError: null,
    link: null, linkError: null, scan: null, probe: null, probing: false, probeError: null, service: null,
    serviceError: false, hint: null, dialog: null,
  };
}

type Action =
  | {type: 'patch'; patch: Partial<WindowState>}
  | {type: 'refresh'; config: ConfigSnapshot; adapters: AdapterInfo[]; force: boolean; error?: string}
  | {type: 'select'; guid: string | null; generation: number}
  | {type: 'profiles'; profiles: ProfileInfo[]}
  | {type: 'clearMissing'}
  | {type: 'linkFailed'; message: string}
  | {type: 'link'; link: LinkSnapshot; observation: number}
  | {type: 'scan'; scan: ScanResult; observation: number}
  | {type: 'advanced'; settings: Settings}
  | {type: 'bySignal'; checked: boolean}
  | {type: 'focus' | 'toggle'; rowId: string}
  | {type: 'move'; rowId: string; index: number};

function update(s: WindowState, draft: AdapterDraft, edited = false): WindowState {
  if (edited) {
    const candidates = new Map(draft.settings.profiles.map(c => [c.name, c]));
    const profiles = draft.order.flatMap(name => candidates.get(name) ?? []);
    draft = {...draft, settings: {...draft.settings, profiles}};
  }
  const drafts = new Map(s.drafts).set(draft.settings.adapter, draft);
  return {...s, drafts, ...(edited && {dirty: true, hint: null})};
}

function refresh(s: WindowState, action: Extract<Action, {type: 'refresh'}>): WindowState {
  const {config, adapters, force, error} = action;
  const readFailed = config.baseline.kind === 'unreadable';
  const changed = !readFailed && !!checkBaseline(s.baseline, config.baseline);
  const conflict = !force && (s.externalChange || (changed && s.dirty));
  const reload = !readFailed && !conflict && (force || changed);
  if (readFailed && !s.dirty && s.baseline.kind === 'missing') s = {...s, baseline: config.baseline};
  if (reload) {
    s = {...s, saved: config.settings && cloneSettings(config.settings), baseline: config.baseline,
      configCorrupted: config.baseline.kind === 'corrupt', dirty: false, drafts: new Map(),
      explicitlyUnchecked: new Set(), pendingOpen: new Set(), probe: null, probeError: null};
  }
  const items = [...adapters].sort((a, b) => Number(b.connected) - Number(a.connected));
  for (const guid of [s.saved?.adapter, ...s.drafts.keys()]) {
    if (!guid || items.some(a => a.adapterGuid === guid)) continue;
    const old = s.adapters.find(a => a.adapterGuid === guid);
    items.push({adapterGuid: guid, name: old?.name ?? '已保存网卡', connected: false, offline: true});
  }
  const selected = (reload && s.saved?.adapter) || s.selectedAdapter;
  const selectedAdapter = items.find(a => a.adapterGuid === selected)?.adapterGuid ?? items[0]?.adapterGuid ?? null;
  return {...s, readFailed, externalChange: conflict, adapters: items, selectedAdapter,
    adapterError: error ?? null, refreshing: false, hint: null};
}

function mergeProfiles(s: WindowState, draft: AdapterDraft, profiles: ProfileInfo[]): AdapterDraft {
  const observed = new Map(profiles.map(p => [p.name, p]));
  const settings = {...draft.settings, profiles: draft.settings.profiles.map(c => rememberIdentity(c, observed.get(c.name)))};
  const saved = s.saved?.adapter === settings.adapter ? s.saved : null;
  const order = [...new Set([...draft.order, ...profiles.map(p => p.name)])];
  const rank = new Map(order.map((name, i) => [name, i]));
  const rows = profiles.filter(visibleProfile).sort((a, b) =>
    Number(allowed(b)) - Number(allowed(a)) || rank.get(a.name)! - rank.get(b.name)!
  ).map((profile): ProfileRow => {
    const rowId = profileKey(settings.adapter, profile.name);
    const known = settings.profiles.find(c => c.name === profile.name);
    const changed = identityChanged(settings, profile);
    const different = changed || draft.changedIdentities.has(profile.name) || !!(saved && identityChanged(saved, profile));
    const pendingOpen = profile.open && (different || !saved?.profiles.some(p => p.name === profile.name && p.allowOpen));
    const checked = allowed(profile) && !!known && !changed && !s.explicitlyUnchecked.has(rowId) &&
      (!pendingOpen || s.pendingOpen.has(rowId));
    return {rowId, profile, checked, identityChanged: different, pendingOpen,
      live: null, scanned: null, liveAt: 0};
  });
  const checked = new Set(rows.filter(r => r.checked).map(r => r.profile.name));
  const reservedMissing = settings.profiles.filter(c => !checked.has(c.name) &&
    !s.explicitlyUnchecked.has(profileKey(settings.adapter, c.name))).map(c => c.name);
  const activeRow = rows.find(r => r.rowId === draft.activeRow)?.rowId ?? rows[0]?.rowId ?? null;
  const confirmedMissing = reservedMissing.filter(name => !observed.has(name) || observed.get(name)?.availability === 'missing');
  return {...draft, settings, order, rows, reservedMissing, confirmedMissing, activeRow};
}

export function reducer(s: WindowState, action: Action): WindowState {
  switch (action.type) {
    case 'patch': return {...s, ...action.patch};
    case 'refresh': return refresh(s, action);
    case 'select': {
      const {guid, generation} = action;
      const next = {...s, selectedAdapter: guid, displayedAdapter: null, listGeneration: generation,
        link: null, linkError: null, scan: null, probing: false, hint: null,
        ...(guid !== s.selectedAdapter && {probe: null, probeError: null, adapterError: null})};
      if (!guid || s.drafts.has(guid)) return next;
      const settings = s.saved?.adapter === guid ? cloneSettings(s.saved) : cloneForAdapter(s.saved ?? defaultSettings(), guid);
      return update(next, {settings, order: settings.profiles.map(p => p.name), rows: [], reservedMissing: [],
        confirmedMissing: [], changedIdentities: new Set(), activeRow: null});
    }
    case 'advanced': {
      const {adapter, interval, failures, joinSeconds, roundDelay, preset, family, targets} = action.settings;
      const draft = s.drafts.get(adapter);
      if (!draft) return s;
      const settings = {...draft.settings, interval, failures, joinSeconds, roundDelay, preset, family, targets: structuredClone(targets)};
      const reset = adapter === s.selectedAdapter ? {probe: null, probing: false, probeError: null} : {};
      return update({...s, ...reset, dialog: null}, {...draft, settings}, true);
    }
  }

  const draft = currentDraft(s);
  if (!draft) return s;
  const {rows, settings} = draft;
  if (action.type === 'profiles') {
    return update({...s, displayedAdapter: settings.adapter, refreshing: false}, mergeProfiles(s, draft, action.profiles));
  }
  if (action.type === 'linkFailed') {
    const next = rows.map(r => r.live === null ? r : {...r, live: null});
    return update({...s, link: null, linkError: action.message}, {...draft, rows: next});
  }
  if (action.type === 'link') {
    const {link, observation} = action;
    if (link.adapterGuid !== settings.adapter) return s;
    const same = link.connected && link.profileName === s.link?.profileName;
    const quality = link.quality ?? (same ? s.link?.quality ?? null : null);
    const next = rows.map(r => {
      if (!link.connected || r.profile.name !== link.profileName) return r.live === null ? r : {...r, live: null};
      return {...r, live: quality, liveAt: quality === null ? r.liveAt : observation};
    });
    const adapters = s.adapters.map(a => a.adapterGuid === link.adapterGuid ? {...a, connected: link.connected} : a);
    return update({...s, adapters, link: {...link, quality}, linkError: null}, {...draft, rows: next});
  }
  if (action.type === 'scan') {
    const {scan, observation} = action;
    if (scan.adapterGuid !== settings.adapter) return s;
    const next = rows.map(r => observation <= r.liveAt ? r :
      {...r, scanned: Object.hasOwn(scan.quality, r.profile.name) ? scan.quality[r.profile.name] : null});
    return update({...s, scan}, {...draft, rows: next});
  }
  if (!ready(s)) return s;
  if (action.type === 'clearMissing') {
    if (!canClearMissing(s)) return s;
    const missing = new Set(draft.confirmedMissing);
    const explicitlyUnchecked = new Set(s.explicitlyUnchecked);
    const pendingOpen = new Set(s.pendingOpen);
    for (const name of missing) {
      const id = profileKey(settings.adapter, name);
      explicitlyUnchecked.add(id);
      pendingOpen.delete(id);
    }
    return update({...s, explicitlyUnchecked, pendingOpen}, {...draft, confirmedMissing: [],
      reservedMissing: draft.reservedMissing.filter(name => !missing.has(name)),
      settings: {...settings, profiles: settings.profiles.filter(p => !missing.has(p.name))}}, true);
  }
  if (action.type === 'bySignal') {
    return update({...s, probing: false}, {...draft, settings: {...settings, bySignal: action.checked}}, true);
  }
  const {rowId} = action;
  const index = rows.findIndex(r => r.rowId === rowId);
  if (index < 0) return s;
  const row = rows[index];
  if (action.type === 'focus') return update(s, {...draft, activeRow: rowId});
  const reason = lockReason(row.profile);
  if (reason) return {...s, hint: {tone: 'warning', message: row.profile.name + ' · ' + reason}};
  if (action.type === 'move') {
    const last = rows.filter(r => allowed(r.profile)).length - 1;
    const to = Math.max(0, Math.min(last, action.index));
    if (to === index) return s;
    const next = rows.slice();
    next.splice(index, 1);
    next.splice(to, 0, row);
    // Leave holes for temporarily absent profiles so they return to their previous positions.
    const movable = new Set(next.slice(0, last + 1).map(r => r.profile.name));
    let i = 0;
    const order = draft.order.map(name => movable.has(name) ? next[i++].profile.name : name);
    return update(s, {...draft, order, rows: next, activeRow: rowId}, true);
  }
  const {name, ssidHex, authTag, open} = row.profile;
  const reservedMissing = draft.reservedMissing.filter(n => n !== name);
  if (!row.checked && rows.filter(r => r.checked).length + reservedMissing.length >= MAX_PROFILES) {
    return {...s, hint: {tone: 'warning', message: '最多勾选 128 个轮询配置，包含为缺失配置保留的名额。'}};
  }
  const explicitlyUnchecked = new Set(s.explicitlyUnchecked);
  const pendingOpen = new Set(s.pendingOpen);
  const changedIdentities = new Set(draft.changedIdentities);
  const profiles = settings.profiles.filter(p => p.name !== name);
  if (row.checked) {
    explicitlyUnchecked.add(rowId);
    pendingOpen.delete(rowId);
  } else {
    explicitlyUnchecked.delete(rowId);
    if (row.identityChanged) changedIdentities.add(name);
    if (row.pendingOpen) pendingOpen.add(rowId);
    profiles.push({name, ssidHex, authTag, allowOpen: open && !row.pendingOpen});
  }
  const next = rows.map(r => r === row ? {...r, checked: !r.checked} : r);
  return update({...s, explicitlyUnchecked, pendingOpen}, {...draft, changedIdentities, rows: next, activeRow: rowId,
    settings: {...settings, profiles}, reservedMissing}, true);
}
