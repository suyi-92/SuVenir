import type {AdapterInfo, Candidate, CloseAction, ConfigBaseline, ConfigSnapshot, LinkSnapshot, ProfileInfo, ScanResult, Settings} from '../runtime/contracts.ts';
import {checkBaseline, rememberIdentity} from '../domain/deployment.ts';
import {allowed, identityChanged, lockHint, lockReason, visibleProfile} from '../domain/profiles.ts';
import {cloneForAdapter, cloneSettings, defaultSettings, MAX_PROFILES, normalize, samePolicy, sameSettings} from '../domain/settings.ts';
import {profileKey, type AdapterDraft, type ProfileRow, type WindowDialog, type WindowState} from './model.ts';
import {canClearMissing, canRestoreMissing, currentDraft, draftDirty, linkMatchesProfile, ready} from './selectors.ts';

function sameEditableDialog(a: WindowDialog | null, b: WindowDialog | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'advanced' && b.kind === 'advanced') return a.settings.adapter === b.settings.adapter;
  if (a.kind === 'addWifi' && b.kind === 'addWifi') {
    return a.adapterGuid === b.adapterGuid
      && normalize(a.network.ssidHex) === normalize(b.network.ssidHex)
      && a.overwriteProfileName === b.overwriteProfileName;
  }
  return false;
}

export function compareRowsBySignal(
  a: ProfileRow,
  b: ProfileRow,
  link: LinkSnapshot | null,
  dir: 'desc' | 'asc' = 'desc',
  fallbackQuality?: ReadonlyMap<string, number>,
): number {
  const qa = a.live ?? a.scanned ?? fallbackQuality?.get(a.rowId) ?? null;
  const qb = b.live ?? b.scanned ?? fallbackQuality?.get(b.rowId) ?? null;
  const ca = linkMatchesProfile(link, a.profile);
  const cb = linkMatchesProfile(link, b.profile);
  const group = (q: number | null, current: boolean) => (q !== null ? 0 : current ? 1 : 2);
  const ga = group(qa, ca);
  const gb = group(qb, cb);
  if (ga !== gb) return ga - gb;
  if (qa !== null && qb !== null && qa !== qb) {
    return dir === 'desc' ? qb - qa : qa - qb;
  }
  return Number(cb) - Number(ca);
}

export function initialState(closeAction: CloseAction = 'tray'): WindowState {
  return {
    closeAction, closeIntent: 'idle', inTray: false, connecting: null, addingWifi: false, forgettingWifi: false,
    saved: null, unverifiedApplied: null, baseline: {kind: 'missing'}, selectedAdapter: null, displayedAdapter: null,
    drafts: new Map(), explicitlyUnchecked: new Set(), pendingOpen: new Set(),
    dirty: false, externalChange: false, readFailed: false, configCorrupted: false, busy: false, busyKind: null,
    deploying: false, inheritedDeploying: false, reconciling: false, closingWindow: false,
    listGeneration: 0, adapters: [], refreshing: false, adapterError: null, adapterListError: false, readTimeout: null,
    link: null, linkCurrent: false, linkObserved: false, lastLinkMode: 'none', lastNetwork: null, linkError: null, scan: null,
    scanInvalidatedByAdapter: {}, scanInvalidatedAtByAdapter: {},
    observedProfileIdentities: {}, unverifiedSignalProfiles: {}, staleSignalSsids: {}, verifiedSignalSsids: {},
    probeGeneration: 0, probeObservation: 0, lastOfflineObservation: 0,
    probe: null, probing: false, probeError: null, service: null,
    serviceError: false, hint: null, dialog: null, dialogDirty: false,
  };
}

export type RefreshReason = 'manual' | 'reload' | {kind: 'apply' | 'remove'; baseline: ConfigBaseline};

type Action =
  | {type: 'patch'; patch: Partial<WindowState>}
  | {type: 'applied'; baseline: ConfigBaseline; settings: Settings}
  | {type: 'refresh'; config: ConfigSnapshot; adapters: AdapterInfo[]; reason: RefreshReason; error?: string}
  | {type: 'refreshFailed'; adapters?: AdapterInfo[]; adapterError: string | null; adapterListError: boolean; readTimeout: string | null; dropDialog: boolean}
  | {type: 'select'; guid: string | null; generation: number}
  | {type: 'profiles'; profiles: ProfileInfo[]}
  | {type: 'clearMissing'}
  | {type: 'restoreMissing'}
  | {type: 'linkFailed'; message: string}
  | {type: 'link'; link: LinkSnapshot; observation: number}
  | {type: 'scan'; scan: ScanResult; observation: number}
  | {type: 'advanced'; settings: Settings}
  | {type: 'bySignal'; checked: boolean}
  | {type: 'sortOrderBySignal'}
  | {type: 'profileAdded'; profile: ProfileInfo; quality: number | null; whitelist: boolean}
  | {type: 'profileForgotten'; profileName: string}
  | {type: 'focus' | 'toggle'; rowId: string}
  | {type: 'move'; rowId: string; index: number};

function hasEdits(s: WindowState, draft: AdapterDraft) {
  return draftDirty(draft, s.saved, s.pendingOpen) || draft.order.some((name, i) => name !== draft.initialOrder[i]);
}

function update(s: WindowState, draft: AdapterDraft, edit = false): WindowState {
  if (edit) {
    const candidates = new Map(draft.settings.profiles.map(c => [c.name, c]));
    const profiles = draft.order.flatMap(name => candidates.get(name) ?? []);
    draft = {...draft, settings: {...draft.settings, profiles}};
    draft.edited = hasEdits(s, draft);
  }
  const drafts = new Map(s.drafts).set(draft.settings.adapter, draft);
  return {...s, drafts, ...(edit && {dirty: [...drafts.values()].some(d => draftDirty(d, s.saved, s.pendingOpen)), hint: null})};
}

function newDraft(s: WindowState, guid: string, saved = s.saved): AdapterDraft {
  const previous = s.drafts.get(guid);
  const settings = saved?.adapter === guid ? cloneSettings(saved) : cloneForAdapter(saved ?? defaultSettings(), guid);
  const order = settings.profiles.map(p => p.name);
  return {settings, edited: false, initialOrder: order, order, rows: previous?.rows ?? [],
    baselineProfiles: structuredClone(settings.profiles), lastProfiles: previous?.lastProfiles ?? [],
    hasScanned: false,
    scanInvalidated: !!s.scanInvalidatedByAdapter[guid],
    reservedMissing: [], clearedMissing: [], confirmedMissing: [], changedIdentities: new Set(), activeRow: previous?.activeRow ?? null};
}

function applied(s: WindowState, {settings, baseline}: Extract<Action, {type: 'applied'}>): WindowState {
  const guid = settings.adapter;
  const drafts = new Map([...s.drafts].filter(([id, d]) => id !== guid && hasEdits(s, d)));
  const saved = cloneSettings(settings);
  const draft = newDraft(s, guid, saved);
  const kept = new Set([...drafts.keys()].map(id => id.toLowerCase()));
  const retain = (keys: Set<string>) => new Set([...keys].filter(key => kept.has(JSON.parse(key)[0])));
  const pendingOpen = retain(s.pendingOpen);
  const next = {...s, saved, baseline, drafts, configCorrupted: false, probe: null, probeError: null,
    unverifiedApplied: baseline.kind === 'unreadable' ? saved : null,
    dirty: [...drafts.values()].some(d => draftDirty(d, saved, pendingOpen)), explicitlyUnchecked: retain(s.explicitlyUnchecked),
    pendingOpen};
  const preserveObservations = guid === s.selectedAdapter
    && s.link?.radio !== 'off'
    && !s.adapters.find(a => a.adapterGuid === guid)?.offline;
  return update(next, mergeProfiles(next, draft, undefined, preserveObservations));
}

function reconcileAdapterItems(s: WindowState, adapters: AdapterInfo[], reloadSelected?: string | null) {
  const items = [...adapters].sort((a, b) => Number(b.connected) - Number(a.connected));
  for (const guid of [s.saved?.adapter, ...s.drafts.keys()]) {
    if (!guid || items.some(a => a.adapterGuid === guid)) continue;
    const old = s.adapters.find(a => a.adapterGuid === guid);
    items.push({adapterGuid: guid, name: old?.name ?? '已保存网卡', description: old?.description ?? '', connected: false, offline: true});
  }
  const selected = reloadSelected || s.selectedAdapter;
  const selectedAdapter = items.find(a => a.adapterGuid === selected)?.adapterGuid ?? items[0]?.adapterGuid ?? null;
  const selectedOffline = Boolean(selectedAdapter && items.find(a => a.adapterGuid === selectedAdapter)?.offline);
  const adapterChangedOrOffline = selectedAdapter !== s.selectedAdapter || selectedOffline;
  return {items, selectedAdapter, selectedOffline, adapterChangedOrOffline};
}

function refresh(s: WindowState, action: Extract<Action, {type: 'refresh'}>): WindowState {
  const {config, adapters, reason, error} = action;
  const force = reason === 'reload';
  const expected = typeof reason === 'object' ? reason.baseline : s.baseline;
  const readFailed = config.baseline.kind === 'unreadable';
  const pending = s.unverifiedApplied;
  const changed = !readFailed && !pending && !!checkBaseline(expected, config.baseline);
  const reference = pending ?? s.saved;
  const mismatch = !readFailed && !changed && !!reference &&
    (config.baseline.kind !== 'valid' || !config.settings || !sameSettings(reference, config.settings));
  const protect = s.dirty || s.dialogDirty || (typeof reason === 'object' && (reason.kind === 'apply' || [...s.drafts.values()].some(d => d.edited)));
  const conflict = !force && (s.externalChange || mismatch || (changed && protect));
  const reload = !readFailed && !conflict && (force || changed);
  if (pending && !readFailed && !conflict) s = {...s, baseline: config.baseline, unverifiedApplied: null};
  if (readFailed && !s.dirty && s.baseline.kind === 'missing') s = {...s, baseline: config.baseline};
  if (reload) {
    const drafts = new Map<string, AdapterDraft>();
    const shown = s.displayedAdapter;
    if (reason === 'manual' && shown && shown === (config.settings?.adapter ?? s.selectedAdapter)) {
      drafts.set(shown, newDraft(s, shown, config.settings));
    }
    s = {...s, saved: config.settings && cloneSettings(config.settings), baseline: config.baseline,
      configCorrupted: config.baseline.kind === 'corrupt', dirty: false, drafts,
      explicitlyUnchecked: new Set(), pendingOpen: new Set(), probe: null, probeError: null};
  }
  const {items, selectedAdapter, adapterChangedOrOffline} = reconcileAdapterItems(s, adapters, reload ? s.saved?.adapter : null);
  const keepHint = (!reload && Boolean(s.hint?.windowError || s.hint?.localCancel)) || (reason !== 'reload' && s.hint?.tone === 'warning' &&
    Boolean(s.hint.deployment || s.hint.transactionWarning || s.hint.windowError || s.hint.localCancel)) || !reload;
  return {...s, ...(adapterChangedOrOffline && {...invalidateProbe(s), linkObserved: false}),
    readFailed, externalChange: conflict, adapters: items, selectedAdapter,
    adapterError: error ?? null, adapterListError: Boolean(error), readTimeout: readFailed ? s.readTimeout : null,
    refreshing: false, hint: keepHint ? s.hint : null};
}

function signalKey(adapter: string, name: string) {
  return adapter + '\0' + name;
}

function hasIdentityMetadata(profile: ProfileInfo) {
  return profile.metadataError === 0 && profile.availability !== 'unreadable' && profile.availability !== 'missing';
}

const utf8Strict = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const utf8Encoder = new TextEncoder();

function validHex(hex: string) {
  return hex.length >= 2 && hex.length % 2 === 0 && /^[0-9A-F]+$/.test(hex);
}

function decodeHexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

export function canonicalSsidKey(ssid: string | null | undefined, ssidHex?: string | null): string | null {
  const hex = normalize(ssidHex ?? '');
  if (validHex(hex)) {
    try {
      return utf8Strict.decode(decodeHexBytes(hex));
    } catch {
      // Lone high surrogate U+D800 cannot appear in any TextDecoder('utf-8') output, guaranteeing
      // zero collision between raw non-UTF-8 SSID bytes (e.g. 0xFF) and valid UTF-8 SSIDs (e.g. "raw:FF").
      return '\uD800raw:' + hex;
    }
  }
  if (ssid == null) return null;
  return utf8Strict.decode(utf8Encoder.encode(ssid));
}

function profileFingerprint(profile: Pick<ProfileInfo, 'ssid' | 'ssidHex' | 'authTag'>) {
  const hex = normalize(profile.ssidHex);
  return JSON.stringify([validHex(hex) ? hex : profile.ssid, normalize(profile.authTag)]);
}

function profileRisk(s: WindowState, baseline: Settings, profile: ProfileInfo, previousChange: boolean, changed = false) {
  const saved = s.saved?.adapter === baseline.adapter ? s.saved : null;
  const unverified = previousChange && (!hasIdentityMetadata(profile) || !baseline.profiles.some(c => c.name === profile.name));
  const different = changed || unverified || identityChanged(baseline, profile) || !!(saved && identityChanged(saved, profile));
  const pendingOpen = profile.open && (different || !saved?.profiles.some(p => p.name === profile.name && p.allowOpen));
  return {identityChanged: different, pendingOpen};
}

function mergeProfiles(s: WindowState, draft: AdapterDraft,
  profiles = draft.lastProfiles.length ? draft.lastProfiles : draft.rows.map(r => r.profile),
  preserveObservations = false): AdapterDraft {
  const observed = new Map(profiles.map(p => [p.name, p]));
  const previous = new Map(draft.rows.map(r => [r.profile.name, r]));
  const remember = (c: Candidate) => rememberIdentity(c, observed.get(c.name));
  const settings = {...draft.settings, profiles: draft.settings.profiles.map(remember)};
  const baselineProfiles = draft.baselineProfiles.map(remember);
  const baseline = {...settings, profiles: baselineProfiles};
  const changedIdentities = new Set(draft.changedIdentities);
  const cleared = new Set(draft.clearedMissing);
  const order = [...new Set([...draft.order, ...profiles.map(p => p.name)])];
  const initialOrder = [...draft.initialOrder, ...order.slice(draft.order.length)];
  const rank = new Map(order.map((name, i) => [name, i]));
  const rows = profiles.filter(visibleProfile).sort((a, b) =>
    Number(allowed(b)) - Number(allowed(a)) || rank.get(a.name)! - rank.get(b.name)!
  ).map((profile): ProfileRow => {
    const rowId = profileKey(settings.adapter, profile.name);
    const known = settings.profiles.find(c => c.name === profile.name);
    const changed = identityChanged(settings, profile);
    const readable = hasIdentityMetadata(profile);
    const {identityChanged: different, pendingOpen} = profileRisk(s, baseline, profile, changedIdentities.has(profile.name), changed);
    if (!different) changedIdentities.delete(profile.name);
    const checked = allowed(profile) && !!known && !changed && !cleared.has(profile.name) && !s.explicitlyUnchecked.has(rowId) &&
      (!pendingOpen || s.pendingOpen.has(rowId) || (draft.edited && known.allowOpen && !different));
    const key = signalKey(settings.adapter, profile.name);
    const old = previous.get(profile.name);
    const readableOld = old && hasIdentityMetadata(old.profile) ? old : undefined;
    const previousFingerprint = readableOld ? profileFingerprint(readableOld.profile) : s.observedProfileIdentities[key];
    const marker = s.staleSignalSsids[key];
    const same = !readable || previousFingerprint === undefined || previousFingerprint === profileFingerprint(profile);
    const scanStale = readable && (!!marker?.stale || !same || !!readableOld?.scanStale);
    const verifiedSsid = Object.hasOwn(s.verifiedSignalSsids, key) ? s.verifiedSignalSsids[key] : undefined;
    const expectedSsid = canonicalSsidKey(profile.ssid, profile.ssidHex);
    const signalSsid = marker?.ssid != null && same
      ? marker.ssid
      : same && readableOld
        ? readableOld.signalSsid
        : same && verifiedSsid !== undefined
          ? verifiedSsid
          : expectedSsid;
    const invalidatedAt = s.scanInvalidatedAtByAdapter[settings.adapter] ?? 0;
    const keepSignals = preserveObservations && readable && same && !scanStale && !draft.scanInvalidated && Boolean(readableOld);
    return {rowId, profile, checked, identityChanged: different, pendingOpen,
      signalSsid,
      scanStale,
      live: keepSignals ? readableOld!.live : null,
      scanned: keepSignals ? readableOld!.scanned : null,
      liveAt: same && old ? old.liveAt : 0,
      staleAt: Math.max(same && old ? old.staleAt : 0, invalidatedAt)};
  });
  const checked = new Set(rows.filter(r => r.checked).map(r => r.profile.name));
  const reservedMissing = settings.profiles.filter(c => !checked.has(c.name) && !cleared.has(c.name) &&
    !s.explicitlyUnchecked.has(profileKey(settings.adapter, c.name))).map(c => c.name);
  const activeRow = rows.find(r => r.rowId === draft.activeRow)?.rowId ?? null;
  const confirmedMissing = reservedMissing.filter(name => !observed.has(name) || observed.get(name)?.availability === 'missing');
  return {...draft, settings, baselineProfiles, lastProfiles: profiles, changedIdentities,
    order, initialOrder, rows, hasScanned: preserveObservations && draft.hasScanned,
    reservedMissing, confirmedMissing, activeRow};
}

function invalidateProbe(s: WindowState) {
  return {
    probeGeneration: s.probeGeneration + 1,
    probeObservation: 0,
    lastLinkMode: 'none' as const,
    lastNetwork: null,
    probe: null,
    probing: false,
    probeError: null,
  };
}

export function cachedScan(state: ScanResult['state']) {
  return state === 'cached' || state === 'unconfirmedCache' || state === 'cooldown';
}

export function reducer(s: WindowState, action: Action): WindowState {
  switch (action.type) {
    case 'patch': {
      const {patch} = action;
      const resetDialogDirty = patch.dialog !== undefined && !sameEditableDialog(s.dialog, patch.dialog);
      return {...s, ...patch, ...(resetDialogDirty && {dialogDirty: false})};
    }
    case 'applied': return applied(s, action);
    case 'refresh': return refresh(s, action);
    case 'refreshFailed': {
      const {adapters, adapterError, adapterListError, readTimeout, dropDialog} = action;
      const base: WindowState = {
        ...s,
        adapterError,
        adapterListError,
        readTimeout: readTimeout ?? s.readTimeout,
        readFailed: true,
        refreshing: false,
        ...(dropDialog ? {dialog: null, dialogDirty: false} : {}),
      };
      if (!adapters) return base;
      const {items, selectedAdapter, adapterChangedOrOffline} = reconcileAdapterItems(base, adapters);
      if (!adapterChangedOrOffline) {
        const preservedProfileError = !s.adapterListError ? s.adapterError : null;
        const effectiveAdapterError = adapterError ?? preservedProfileError;
        return {
          ...base,
          adapterError: effectiveAdapterError,
          adapterListError: adapterError !== null ? adapterListError : false,
          adapters: items,
          selectedAdapter,
        };
      }
      let clearedDrafts = base.drafts;
      if (s.displayedAdapter && clearedDrafts.has(s.displayedAdapter)) {
        const oldDraft = clearedDrafts.get(s.displayedAdapter)!;
        if (oldDraft.rows.some(r => r.live !== null || r.scanned !== null)) {
          clearedDrafts = new Map(clearedDrafts).set(s.displayedAdapter, {
            ...oldDraft,
            rows: oldDraft.rows.map(r => (r.live === null && r.scanned === null ? r : {...r, live: null, scanned: null})),
          });
        }
      }
      const next: WindowState = {
        ...base,
        ...invalidateProbe(base),
        drafts: clearedDrafts,
        adapters: items,
        selectedAdapter,
        displayedAdapter: null,
        link: null,
        linkCurrent: false,
        linkObserved: false,
        linkError: null,
        scan: null,
      };
      if (!selectedAdapter || next.drafts.has(selectedAdapter)) return next;
      return update(next, newDraft(next, selectedAdapter));
    }
    case 'select': {
      const {guid, generation} = action;
      const offline = s.adapters.find(a => a.adapterGuid === guid)?.offline;
      const sameActiveAdapter = Boolean(guid && guid === s.selectedAdapter && !offline);
      const keep = !!guid && guid === s.displayedAdapter && s.drafts.has(guid) &&
        !s.adapterError && !offline;
      const next = {...s, selectedAdapter: guid, displayedAdapter: keep ? guid : null, listGeneration: generation,
        refreshing: keep, link: keep ? s.link : null, linkCurrent: false,
        linkObserved: sameActiveAdapter ? s.linkObserved : false,
        lastLinkMode: sameActiveAdapter ? s.lastLinkMode : 'none' as const,
        lastNetwork: sameActiveAdapter ? s.lastNetwork : null,
        linkError: null, scan: keep ? s.scan : null, probing: false, connecting: null, addingWifi: false, forgettingWifi: false,
        ...((s.dialog?.kind === 'addWifi' || s.dialog?.kind === 'forgetWifi') && guid !== s.selectedAdapter && {dialog: null, dialogDirty: false}),
        hint: guid === s.selectedAdapter ? s.hint : null,
        ...((offline || guid !== s.selectedAdapter) && {...invalidateProbe(s), lastOfflineObservation: 0}),
        ...(guid !== s.selectedAdapter && {adapterError: null, adapterListError: false})};
      if (!guid || s.drafts.has(guid)) return next;
      return update(next, newDraft(s, guid));
    }
    case 'advanced': {
      if (s.readTimeout) return s;
      const {adapter, interval, failures, joinSeconds, roundDelay, preset, family, targets} = action.settings;
      const draft = s.drafts.get(adapter);
      if (!draft) return s;
      const old = draft.settings;
      if (samePolicy(action.settings, old)) return {...s, dialog: null, dialogDirty: false};
      const settings = {...old, interval, failures, joinSeconds, roundDelay, preset, family, targets: structuredClone(targets)};
      const reset = adapter === s.selectedAdapter ? {probe: null, probing: false, probeError: null} : {};
      return update({...s, ...reset, dialog: null, dialogDirty: false}, {...draft, settings}, true);
    }
  }

  const draft = currentDraft(s);
  if (!draft) return s;
  const {rows, settings} = draft;
  if (action.type === 'profiles') {
    const previousRows = new Map(rows.map(r => [r.profile.name, r]));
    const observedProfileIdentities = {...s.observedProfileIdentities};
    const unverifiedSignalProfiles = {...s.unverifiedSignalProfiles};
    const staleSignalSsids = {...s.staleSignalSsids};
    const verifiedSignalSsids = {...s.verifiedSignalSsids};
    for (const profile of action.profiles) {
      if (!hasIdentityMetadata(profile)) continue;
      const key = signalKey(settings.adapter, profile.name);
      const fingerprint = profileFingerprint(profile);
      const previousFingerprint = observedProfileIdentities[key];
      const ssid = canonicalSsidKey(profile.ssid, profile.ssidHex);
      const prevRow = previousRows.get(profile.name);
      const priorReadableRowSsid = prevRow && hasIdentityMetadata(prevRow.profile) ? prevRow.signalSsid : undefined;
      const priorVerifiedSsid = Object.hasOwn(verifiedSignalSsids, key) ? verifiedSignalSsids[key] : undefined;
      const conflictingConfirmedSsid = !staleSignalSsids[key]?.stale
        && ((priorReadableRowSsid !== undefined && priorReadableRowSsid !== ssid)
          || (priorVerifiedSsid !== undefined && priorVerifiedSsid !== ssid));
      const wasUnverified = Boolean(unverifiedSignalProfiles[key]);
      delete unverifiedSignalProfiles[key];
      if ((previousFingerprint !== undefined && previousFingerprint !== fingerprint) || wasUnverified || conflictingConfirmedSsid) {
        staleSignalSsids[key] = {ssid, stale: true};
        verifiedSignalSsids[key] = ssid;
      } else if (!Object.hasOwn(verifiedSignalSsids, key)) {
        verifiedSignalSsids[key] = ssid;
      }
      observedProfileIdentities[key] = fingerprint;
    }
    const merged = mergeProfiles({...s, staleSignalSsids, verifiedSignalSsids}, draft, action.profiles);
    for (const row of merged.rows) {
      if (!hasIdentityMetadata(row.profile)) continue;
      const key = signalKey(settings.adapter, row.profile.name);
      verifiedSignalSsids[key] = row.signalSsid;
      if (row.scanStale) staleSignalSsids[key] = {ssid: row.signalSsid, stale: true};
    }
    return update({...s, observedProfileIdentities, unverifiedSignalProfiles, staleSignalSsids, verifiedSignalSsids,
      linkCurrent: false, displayedAdapter: settings.adapter, refreshing: false},
      merged, merged.changedIdentities.size !== draft.changedIdentities.size);
  }
  if (action.type === 'linkFailed') {
    const next = rows.map(r => r.live === null ? r : {...r, live: null});
    const hint = s.hint?.connection && s.hint.tone !== 'warning' ? null : s.hint;
    return update({...s, ...invalidateProbe(s), link: null, linkCurrent: false, lastNetwork: null, linkError: action.message, hint}, {...draft, rows: next});
  }
  if (action.type === 'link') {
    const {link, observation} = action;
    if (link.adapterGuid !== settings.adapter) return s;
    const radioOff = link.radio === 'off';
    const connected = !radioOff && link.connected && (!link.state || link.state === 'connected');
    const uncertain = !radioOff && (link.state === 'transitioning' || link.state === 'unknown');
    const linkKey = canonicalSsidKey(link.ssid, link.ssidHex);
    const previous = s.lastNetwork;
    const nextMode: 'connected' | 'disconnected' | 'radioOff' = radioOff ? 'radioOff' : connected ? 'connected' : 'disconnected';
    const newerThanObservation = s.probeObservation > observation || s.linkError !== null;
    const initialOfflineEstablishment = !connected && (
      s.probing
        ? newerThanObservation
        : s.probe === null || (!s.probe.health.online && newerThanObservation)
    );
    const initialEstablishment = !s.linkObserved && previous === null && (connected || initialOfflineEstablishment);
    const sameProfile = previous !== null && previous.profileName === link.profileName;
    const sameLinkState = initialEstablishment
      || (nextMode === 'connected' && s.lastLinkMode === 'connected' && sameProfile && previous!.ssid === linkKey)
      || (nextMode === 'disconnected' && s.lastLinkMode === 'disconnected')
      || (nextMode === 'radioOff' && s.lastLinkMode === 'radioOff');
    const invalid = !uncertain && !sameLinkState;
    const clearContradictedPositiveProbe = !invalid && !uncertain && !connected && Boolean(s.probe?.health.online);
    const lastNetwork = connected ? {profileName: link.profileName, ssid: linkKey} : uncertain ? previous : null;
    const lastLinkMode = uncertain ? s.lastLinkMode : nextMode;
    const lastOfflineObservation = !uncertain && !connected ? Math.max(s.lastOfflineObservation, observation) : s.lastOfflineObservation;
    const current = connected ? rows.find(r => r.profile.name === link.profileName && hasIdentityMetadata(r.profile)) : undefined;
    const currentKey = current ? signalKey(settings.adapter, current.profile.name) : null;
    const connectedKey = connected && link.profileName ? signalKey(settings.adapter, link.profileName) : null;
    const priorVerifiedSsid = connectedKey && Object.hasOwn(s.verifiedSignalSsids, connectedKey)
      ? s.verifiedSignalSsids[connectedKey]
      : undefined;
    const unreadableChangedSsid = Boolean(!current && connectedKey && linkKey != null
      && (priorVerifiedSsid === undefined || priorVerifiedSsid !== linkKey));
    const changedSsid = Boolean(current && linkKey != null && current.signalSsid !== linkKey);
    const scanInvalidatedByAdapter = radioOff
      ? {...s.scanInvalidatedByAdapter, [settings.adapter]: true as const} : s.scanInvalidatedByAdapter;
    const scanInvalidatedAtByAdapter = radioOff
      ? {...s.scanInvalidatedAtByAdapter, [settings.adapter]: observation} : s.scanInvalidatedAtByAdapter;
    const unverifiedSignalProfiles = unreadableChangedSsid
      ? {...s.unverifiedSignalProfiles, [connectedKey!]: true as const}
      : s.unverifiedSignalProfiles;
    const staleSignalSsids = changedSsid
      ? {...s.staleSignalSsids, [currentKey!]: {ssid: linkKey, stale: true}}
      : s.staleSignalSsids;
    const verifiedSignalSsids = currentKey && linkKey != null
      ? {...s.verifiedSignalSsids, [currentKey]: linkKey}
      : unreadableChangedSsid
        ? {...s.verifiedSignalSsids, [connectedKey!]: linkKey}
        : s.verifiedSignalSsids;
    const quality = connected && !changedSsid ? link.quality ?? null : null;
    const next = rows.map(r => {
      if (radioOff) return {...r, live: null, scanned: null, liveAt: observation, staleAt: observation};
      if (r !== current) return r.live === null ? r : {...r, live: null};
      if (changedSsid) return {...r, live: null, scanned: null, liveAt: observation, staleAt: observation, signalSsid: linkKey, scanStale: true};
      return {...r, live: quality, liveAt: quality === null ? r.liveAt : observation, signalSsid: linkKey ?? r.signalSsid};
    });
    const adapters = uncertain ? s.adapters : s.adapters.map(a => a.adapterGuid === link.adapterGuid ? {...a, connected} : a);
    const observed = {...link, connected, quality};
    let {hint} = s;
    if (hint?.connection && (hint.tone === 'positive' || (connected && link.profileName === hint.connection) ||
      (hint.tone === 'info' && (link.radio === 'off' || connected || link.state === 'disconnected')))) hint = null;
    return update({
      ...s,
      ...(invalid && invalidateProbe(s)),
      ...(clearContradictedPositiveProbe && {
        probe: null,
        probeError: null,
        ...(!s.probing && {probeGeneration: s.probeGeneration + 1}),
      }),
      lastLinkMode,
      lastOfflineObservation,
      lastNetwork,
      adapters,
      link: observed,
      linkCurrent: true,
      linkObserved: uncertain ? s.linkObserved : true,
      linkError: null, hint, scan: radioOff ? null : s.scan, scanInvalidatedByAdapter, scanInvalidatedAtByAdapter, unverifiedSignalProfiles, staleSignalSsids, verifiedSignalSsids},
      {...draft, rows: next, hasScanned: !radioOff && draft.hasScanned, scanInvalidated: radioOff || draft.scanInvalidated});
  }
  if (action.type === 'scan') {
    const {scan, observation} = action;
    if (scan.adapterGuid !== settings.adapter || s.link?.radio === 'off') return s;
    const invalidatedAt = s.scanInvalidatedAtByAdapter[settings.adapter] ?? 0;
    if (draft.scanInvalidated && (cachedScan(scan.state) || observation <= invalidatedAt ||
      (rows.length && rows.every(r => observation <= r.staleAt)))) return s;
    const fresh = scan.state === 'fresh';
    const scanInvalidatedByAdapter = {...s.scanInvalidatedByAdapter};
    const scanInvalidatedAtByAdapter = {...s.scanInvalidatedAtByAdapter};
    const unverifiedSignalProfiles = {...s.unverifiedSignalProfiles};
    const staleSignalSsids = {...s.staleSignalSsids};
    const verifiedSignalSsids = {...s.verifiedSignalSsids};
    for (const name of Object.keys(scan.quality)) {
      const key = signalKey(settings.adapter, name);
      if (!Object.hasOwn(s.observedProfileIdentities, key)) {
        unverifiedSignalProfiles[key] = true;
      }
    }
    if (fresh) {
      delete scanInvalidatedByAdapter[settings.adapter];
      delete scanInvalidatedAtByAdapter[settings.adapter];
    }
    const next = rows.map(r => {
      if (!hasIdentityMetadata(r.profile) || observation <= r.staleAt || (!fresh && (draft.scanInvalidated || r.scanStale))) return r;
      const scanned = Object.hasOwn(scan.quality, r.profile.name) ? scan.quality[r.profile.name] : null;
      const liveSsid = s.linkCurrent && s.link?.connected && s.link.profileName === r.profile.name
        ? canonicalSsidKey(s.link.ssid, s.link.ssidHex)
        : null;
      const key = signalKey(settings.adapter, r.profile.name);
      const confirmed = fresh && scanned !== null;
      const signalSsid = confirmed
        ? liveSsid ?? (r.scanStale ? canonicalSsidKey(r.profile.ssid, r.profile.ssidHex) : r.signalSsid)
        : r.signalSsid;
      if (confirmed) {
        delete unverifiedSignalProfiles[key];
        delete staleSignalSsids[key];
        verifiedSignalSsids[key] = signalSsid;
      }
      const scanStale = r.scanStale && !confirmed;
      if (observation <= r.liveAt) {
        return r.scanStale === scanStale && r.signalSsid === signalSsid ? r : {...r, scanStale, signalSsid};
      }
      return {...r, scanned, scanStale, signalSsid};
    });
    const confirmedScan = (scan.state === 'fresh' || scan.state === 'cached')
      && (Array.isArray(scan.nearby) || Object.keys(scan.quality).length > 0);
    return update({...s, scan, scanInvalidatedByAdapter, scanInvalidatedAtByAdapter, unverifiedSignalProfiles, staleSignalSsids, verifiedSignalSsids},
      {...draft, rows: next, hasScanned: (draft.hasScanned || confirmedScan) && !(draft.scanInvalidated && !fresh), scanInvalidated: draft.scanInvalidated && !fresh});
  }
  if (action.type === 'profileAdded') {
    const {profile, quality, whitelist} = action;
    const adapter = settings.adapter;
    const key = signalKey(adapter, profile.name);
    const ssid = canonicalSsidKey(profile.ssid, profile.ssidHex);
    const existed = draft.lastProfiles.some(p => p.name === profile.name);
    const observedProfileIdentities = {...s.observedProfileIdentities, [key]: profileFingerprint(profile)};
    const verifiedSignalSsids = {...s.verifiedSignalSsids, [key]: ssid};
    const staleSignalSsids = {...s.staleSignalSsids};
    delete staleSignalSsids[key];
    const unverifiedSignalProfiles = {...s.unverifiedSignalProfiles};
    delete unverifiedSignalProfiles[key];
    const nextProfiles = existed
      ? draft.lastProfiles.map(p => p.name === profile.name ? profile : p)
      : [...draft.lastProfiles, profile];
    const hadCandidate = draft.settings.profiles.some(p => p.name === profile.name);
    const updatedDraftBase: AdapterDraft = hadCandidate
      ? {
          ...draft,
          changedIdentities: new Set([...draft.changedIdentities].filter(n => n !== profile.name)),
          settings: {
            ...draft.settings,
            profiles: draft.settings.profiles.map(p => p.name === profile.name ? {
              name: profile.name,
              ssidHex: profile.ssidHex,
              authTag: profile.authTag,
              allowOpen: profile.open ? p.allowOpen : false,
            } : p),
          },
        }
      : draft;
    let merged = mergeProfiles(
      {...s, observedProfileIdentities, verifiedSignalSsids, staleSignalSsids, unverifiedSignalProfiles},
      updatedDraftBase,
      nextProfiles,
      true,
    );
    const newRowId = profileKey(adapter, profile.name);
    merged = {
      ...merged,
      activeRow: newRowId,
      rows: merged.rows.map(r => r.rowId === newRowId && quality !== null ? {...r, scanned: quality, scanStale: false} : r),
    };
    const nextScan = s.scan && s.scan.adapterGuid === adapter
      ? {
          ...s.scan,
          ...(quality !== null ? {quality: {...s.scan.quality, [profile.name]: quality}} : {}),
          ...(s.scan.nearby ? {nearby: s.scan.nearby.filter(n => normalize(n.ssidHex) !== normalize(profile.ssidHex) && n.ssid !== profile.name)} : {}),
        }
      : s.scan;
    let edited = hadCandidate;
    const explicitlyUnchecked = new Set(s.explicitlyUnchecked);
    const pendingOpen = new Set(s.pendingOpen);
    if (whitelist && allowed(profile)) {
      const usedSlots = merged.rows.filter(r => r.checked).length + merged.reservedMissing.length;
      if (usedSlots < MAX_PROFILES && !merged.rows.find(r => r.rowId === newRowId)?.checked) {
        explicitlyUnchecked.delete(newRowId);
        pendingOpen.delete(newRowId);
        merged = {
          ...merged,
          rows: merged.rows.map(r => r.rowId === newRowId ? {...r, checked: true, pendingOpen: false} : r),
          settings: {
            ...merged.settings,
            profiles: [...merged.settings.profiles.filter(p => p.name !== profile.name), {
              name: profile.name,
              ssidHex: profile.ssidHex,
              authTag: profile.authTag,
              allowOpen: profile.open,
            }],
          },
        };
        edited = true;
      }
    }
    return update(
      {...s, observedProfileIdentities, verifiedSignalSsids, staleSignalSsids, unverifiedSignalProfiles, explicitlyUnchecked, pendingOpen, scan: nextScan},
      merged,
      edited,
    );
  }
  if (action.type === 'profileForgotten') {
    const {profileName} = action;
    const adapter = settings.adapter;
    const key = signalKey(adapter, profileName);
    const targetRowId = profileKey(adapter, profileName);
    const observedProfileIdentities = {...s.observedProfileIdentities};
    delete observedProfileIdentities[key];
    const verifiedSignalSsids = {...s.verifiedSignalSsids};
    delete verifiedSignalSsids[key];
    const staleSignalSsids = {...s.staleSignalSsids};
    delete staleSignalSsids[key];
    const unverifiedSignalProfiles = {...s.unverifiedSignalProfiles};
    delete unverifiedSignalProfiles[key];
    const explicitlyUnchecked = new Set(s.explicitlyUnchecked);
    explicitlyUnchecked.delete(targetRowId);
    const pendingOpen = new Set(s.pendingOpen);
    pendingOpen.delete(targetRowId);

    const nextProfiles = draft.lastProfiles.filter(p => p.name !== profileName);
    const hadCandidate = draft.settings.profiles.some(p => p.name === profileName);
    const wasInSaved = Boolean(s.saved?.adapter === adapter && s.saved.profiles.some(p => p.name === profileName));
    const nextDraftBase: AdapterDraft = {
      ...draft,
      order: draft.order.filter(name => name !== profileName),
      initialOrder: wasInSaved ? draft.initialOrder : draft.initialOrder.filter(name => name !== profileName),
      changedIdentities: new Set([...draft.changedIdentities].filter(n => n !== profileName)),
      reservedMissing: draft.reservedMissing.filter(n => n !== profileName),
      confirmedMissing: draft.confirmedMissing.filter(n => n !== profileName),
      clearedMissing: draft.clearedMissing.filter(n => n !== profileName),
      settings: {
        ...draft.settings,
        profiles: draft.settings.profiles.filter(p => p.name !== profileName),
      },
    };
    const merged = mergeProfiles(
      {...s, observedProfileIdentities, verifiedSignalSsids, staleSignalSsids, unverifiedSignalProfiles, explicitlyUnchecked, pendingOpen},
      nextDraftBase,
      nextProfiles,
      true,
    );
    let nextScan = s.scan;
    if (nextScan && nextScan.adapterGuid === adapter) {
      const nextQuality = {...nextScan.quality};
      delete nextQuality[profileName];
      nextScan = {...nextScan, quality: nextQuality};
    }
    return update(
      {...s, observedProfileIdentities, verifiedSignalSsids, staleSignalSsids, unverifiedSignalProfiles, explicitlyUnchecked, pendingOpen, scan: nextScan},
      merged,
      hadCandidate || wasInSaved,
    );
  }
  if (!ready(s)) return s;
  if (action.type === 'sortOrderBySignal') {
    const movableCount = rows.filter(r => allowed(r.profile)).length;
    if (movableCount <= 1) return s;
    const movableRows = rows.slice(0, movableCount);
    const sortedMovable = movableRows
      .map((r, idx) => ({r, idx}))
      .sort((a, b) => compareRowsBySignal(a.r, b.r, s.link, 'desc') || a.idx - b.idx)
      .map(item => item.r);
    if (sortedMovable.every((r, idx) => r.rowId === movableRows[idx].rowId)) return s;
    const nextRows = [...sortedMovable, ...rows.slice(movableCount)];
    const movableNames = new Set(sortedMovable.map(r => r.profile.name));
    let i = 0;
    const order = draft.order.map(name => movableNames.has(name) ? sortedMovable[i++].profile.name : name);
    return update(s, {...draft, order, rows: nextRows}, true);
  }
  if (action.type === 'clearMissing') {
    if (!canClearMissing(s)) return s;
    const missing = new Set(draft.confirmedMissing);
    return update(s, {...draft, confirmedMissing: [], clearedMissing: [...draft.clearedMissing, ...missing],
      reservedMissing: draft.reservedMissing.filter(name => !missing.has(name))}, true);
  }
  if (action.type === 'restoreMissing') {
    if (!canRestoreMissing(s)) return s;
    if (rows.filter(r => r.checked).length + draft.reservedMissing.length + draft.clearedMissing.length > MAX_PROFILES) {
      return {...s, hint: {tone: 'warning', message: '恢复占位将超过 128 个名额，请先取消勾选新增配置。'}};
    }
    const restored = mergeProfiles(s, {...draft, clearedMissing: []});
    const checked = new Set(restored.rows.filter(r => r.checked).map(r => r.rowId));
    return update(s, {...restored, rows: rows.map(r => ({...r, checked: checked.has(r.rowId)}))}, true);
  }
  if (action.type === 'bySignal') {
    return update({...s, probing: false}, {...draft, settings: {...settings, bySignal: action.checked}}, true);
  }
  const {rowId} = action;
  const index = rows.findIndex(r => r.rowId === rowId);
  if (index < 0) return s;
  const row = rows[index];
  if (action.type === 'focus') return update(s.hint?.rowId && s.hint.rowId !== rowId ? {...s, hint: null} : s,
    {...draft, activeRow: rowId});
  const reason = lockReason(row.profile);
  if (reason) return {...s, hint: {tone: 'warning', rowId, message: row.profile.name + ' · ' + lockHint(row.profile, reason)}};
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
    return {...s, hint: {tone: 'warning', rowId, message: '最多勾选 128 个轮询配置，包含为缺失配置保留的名额。'}};
  }
  const explicitlyUnchecked = new Set(s.explicitlyUnchecked);
  const pendingOpen = new Set(s.pendingOpen);
  const changedIdentities = new Set(draft.changedIdentities);
  const profiles = settings.profiles.filter(p => p.name !== name);
  const toggled = {...row, checked: !row.checked};
  pendingOpen.delete(rowId);
  changedIdentities.delete(name);
  if (row.checked) {
    explicitlyUnchecked.add(rowId);
  } else {
    explicitlyUnchecked.delete(rowId);
    Object.assign(toggled, profileRisk(s, {...settings, profiles: draft.baselineProfiles}, row.profile, row.identityChanged));
    if (toggled.identityChanged) changedIdentities.add(name);
    if (toggled.pendingOpen) pendingOpen.add(rowId);
    profiles.push({name, ssidHex, authTag, allowOpen: open && !toggled.pendingOpen});
  }
  const next = rows.map(r => r === row ? toggled : r);
  return update({...s, explicitlyUnchecked, pendingOpen}, {...draft, changedIdentities, rows: next,
    settings: {...settings, profiles}, reservedMissing, clearedMissing: draft.clearedMissing.filter(n => n !== name)}, true);
}
