import type {
  AddProfileRequest, AddProfileResult, AppError, ApplyRequest, ConfigSnapshot, DiagnosticsRequest,
  ForgetProfileRequest, ForgetProfileResult, LinkSnapshot,
  NearbyNetwork, ProfileInfo, ScanResult, SuWifiRuntime, Ticket, WindowControls,
} from './contracts.ts';
import {adapters, fixtureConfig, fixtureProfiles, scenarios} from './fixtures/scenarios.ts';
import {systemClock, type Clock} from './scheduler.ts';
import {checkBaseline, commandLength, preflight, submissionXml} from '../domain/deployment.ts';
import {activeTargets, effectiveScope, matchesFamily, validateProbe} from '../domain/probePolicy.ts';
import {serviceStatus, StatusAge} from '../domain/status.ts';
import {cachedTheme, normalizeTheme, themeKey} from './preferences.ts';
import {canConnect} from '../domain/profiles.ts';

const epoch = Date.UTC(2026, 0, 1, 9, 30);
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const id = (n: number) => n.toString(16).padStart(32, '0');
const jobKey = (t: Ticket) => JSON.stringify([t.job, t.adapterGuid, t.generation, t.seq]);
const asciiUpper = (value: string) => value.replace(/[a-z]/g, c => c.toUpperCase());
const toHex = (value: string) => [...new TextEncoder().encode(value)].map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
const fromHex = (hex: string) => {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
  } catch {
    return null;
  }
};
const mockNearbyPool: NearbyNetwork[] = [
  {ssid: 'Nearby-5G-Pro', ssidHex: toHex('Nearby-5G-Pro'), auth: 'WPA2PSK', cipher: 'AES', security: 'personal', quality: 89, connectable: true},
  {ssid: 'Studio-WPA3-Next', ssidHex: toHex('Studio-WPA3-Next'), auth: 'WPA3SAE', cipher: 'AES', security: 'personal', quality: 76, connectable: true},
  {ssid: 'Campus-Open-Guest', ssidHex: toHex('Campus-Open-Guest'), auth: 'OPEN', cipher: 'NONE', security: 'open', quality: 68, connectable: true},
  {ssid: 'Corp-8021X-EAP', ssidHex: toHex('Corp-8021X-EAP'), auth: 'WPA2ENT', cipher: 'AES', security: 'enterprise', quality: 62, connectable: true},
];
const executable = 'suwifi-service.exe';

export function createMockRuntime(name = 'default', clock: Pick<Clock, 'now'> = systemClock): SuWifiRuntime {
  const scene = scenarios.find(item => item === name) ?? 'default';
  let config: ConfigSnapshot = fixtureConfig(scene);
  let installed = config.baseline.kind !== 'missing';
  let running = !!config.settings;
  let generation = 1;
  let transaction = 0;
  let configReads = 0;
  let enumerations = 0;
  let linkReads = 0;
  let scanCount = 0;
  let probeCount = 0;
  let preferences = normalizeTheme(null);
  let committedUiSeq = 0;
  const start = clock.now();
  const time = () => epoch + clock.now() - start;
  let modified = epoch - (scene === 'stale' ? 240000 : 0);
  const age = new StatusAge();
  const scans = new Map<string, {at: number; result: ScanResult}>();
  const waits = new Map<string, () => void>();
  const history = new Map<string, string>();
  const connectedProfiles = new Map<string, string | null>();
  const addedProfiles = new Map<string, ProfileInfo[]>();
  const overwrittenProfiles = new Map<string, Map<string, ProfileInfo>>();
  const forgottenProfiles = new Map<string, Set<string>>();
  const forgottenNearby = new Map<string, Map<string, NearbyNetwork>>();
  let events = installed ? stamp(modified) + '  服务启动  读取守护配置\n' : '';
  let disposed = false;

  function delay(ticket: Ticket, ms: number): Promise<void> {
    const key = jobKey(ticket);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        waits.delete(key);
        resolve();
      }, ms);
      waits.set(key, () => {
        clearTimeout(timer);
        waits.delete(key);
        reject({kind: 'cancelled', message: '操作已取消'});
      });
    });
  }

  function profiles(guid: string) {
    const removed = forgottenProfiles.get(guid);
    const replaced = overwrittenProfiles.get(guid);
    const base = fixtureProfiles(scene, guid)
      .filter(p => !removed?.has(p.name))
      .map(p => replaced?.get(p.name) ? {...replaced.get(p.name)!} : p);
    const extra = (addedProfiles.get(guid) ?? []).filter(p => !removed?.has(p.name));
    return extra.length ? [...base, ...extra.map(p => ({...p}))] : base;
  }

  function link(guid: string, quality: number): LinkSnapshot {
    const rows = profiles(guid);
    const profile = connectedProfiles.has(guid)
      ? (connectedProfiles.get(guid) ? rows.find(p => p.name === connectedProfiles.get(guid)) ?? null : null)
      : (guid === adapters[0].adapterGuid ? rows[0] ?? null : null);
    return {
      adapterGuid: guid, connected: !!profile, state: profile ? 'connected' : 'disconnected', quality: profile ? quality : null, radio: 'on',
      profileName: profile?.name ?? null, ssid: profile?.ssid ?? null,
      addresses: profile ? ['192.0.2.24', '2001:db8::24'] : [], gateways: profile ? ['192.0.2.1'] : [],
    };
  }

  function statusText() {
    if (!running) return '';
    const failure = scene === 'degraded' && generation === 1;
    return stamp(modified) + (failure
      ? '  未通过检测  目标暂不可达，等待下一轮重试\n服务账户配置待复核'
      : '  联网正常  当前连接稳定，按策略定期检测\n服务账户配置检查通过');
  }

  function diagnostics({source, transactionId}: DiagnosticsRequest) {
    switch (source) {
      case 'status': return statusText();
      case 'events': return events;
      case 'previousEvents': return scene === 'degraded' ? stamp(epoch - 60000) + '  等待重试  <Fixture-A> & Fixture-B' : '';
      case 'setup': return transactionId ? history.get(transactionId) ?? '' : [...history.values()].join('\n');
    }
  }

  function validate(request: ApplyRequest) {
    const {settings, baseline} = request;
    if (!adapters.some(a => a.adapterGuid === settings.adapter) || ['no-adapter', 'wlan-stopped', 'no-wlan'].includes(scene)
      || (scene === 'offline' && settings.adapter === adapters[0].adapterGuid && enumerations < 2)) {
      throw {kind: 'offline', message: '请选择在线的无线网卡。'} satisfies AppError;
    }
    const issue = checkBaseline(baseline, config.baseline) ?? preflight(request, {
      saved: config.settings, profiles: profiles(settings.adapter), reservedMissing: [],
      externalChange: false, readFailed: false, executable,
    });
    if (issue) throw issue;
    const copy = structuredClone(settings);
    const current = profiles(settings.adapter);
    copy.profiles = copy.profiles.map(candidate => {
      const p = current.find(item => item.name === candidate.name)!;
      return {name: p.name, authTag: p.authTag, ssidHex: p.ssidHex, allowOpen: p.open && candidate.allowOpen};
    });
    return {settings: copy, commandLength: commandLength(executable, submissionXml(request))};
  }

  function begin() {
    if (disposed) throw new Error('窗口已关闭');
    const transactionId = id(++transaction + 4096);
    if (scene === 'uac-cancel') {
      throw {kind: 'cancelled', win32Code: 1223, transactionId, message: '用户取消了授权。'} satisfies AppError;
    }
    if (scene === 'setup-error') {
      const message = new Date(time()).toISOString() + '  ' +
        ['服务启动失败，已恢复原配置。', '已还原配置文件和服务启动方式。', '原服务已重新启动。'].join('\n');
      history.set(transactionId, transactionId + ' ' + message);
      throw {kind: 'setup', transactionId, message} satisfies AppError;
    }
    return transactionId;
  }

  return {
    async readConfig() {
      if (++configReads === 2 && scene === 'conflict' && generation === 1 && config.settings) {
        config = {baseline: {kind: 'valid', generation: id(++generation)}, settings: {...config.settings, interval: 30}};
      }
      return structuredClone(config);
    },
    async listAdapters() {
      if (scene === 'no-wlan') throw {kind: 'noWlan', message: '缺少无线组件，请检查 Windows Server 的 Wireless-Networking 功能。'};
      if (scene === 'wlan-stopped') throw {kind: 'wlanStopped', message: 'WlanSvc 未运行，请检查 WLAN AutoConfig 服务后刷新。'};
      if (scene === 'no-adapter') return [];
      const listed = scene === 'offline' && enumerations++ === 0 ? adapters.slice(1) : adapters;
      return listed.map(a => {
        const explicit = connectedProfiles.get(a.adapterGuid);
        const connected = explicit !== undefined
          ? Boolean(explicit && profiles(a.adapterGuid).some(p => p.name === explicit))
          : a.connected;
        return {...a, connected};
      });
    },
    async listProfiles(ticket) {
      const rows = profiles(ticket.adapterGuid!);
      if (scene === 'race' && ticket.seq <= 2) {
        await delay(ticket, ticket.seq === 1 ? 640 : 420);
        if (ticket.seq === 2) throw {kind: 'late', message: '过期的网卡查询失败'};
      }
      return rows;
    },
    async readLink(ticket): Promise<LinkSnapshot> {
      const guid = ticket.adapterGuid!;
      const quality = [86, 83, 87][linkReads++ % 3];
      if (scene === 'race' && ticket.seq === 1) await delay(ticket, 450);
      return link(guid, quality);
    },
    async connectProfile({ticket, profileName, ssidHex, authTag, allowOpen}) {
      const adapterGuid = ticket.adapterGuid!;
      const profile = profiles(adapterGuid).find(p => p.name === profileName);
      if (!adapters.some(a => a.adapterGuid === adapterGuid) || !profile || !canConnect(profile)) {
        throw {kind: 'invalidProfile', message: '找不到可连接的已保存配置。'};
      }
      if (asciiUpper(profile.ssidHex) !== asciiUpper(ssidHex) || asciiUpper(profile.authTag) !== asciiUpper(authTag)) {
        throw {kind: 'identityChanged', message: '同名配置的网络身份已变更，请刷新后重新核对。'} satisfies AppError;
      }
      if (profile.open && !allowOpen) throw {kind: 'openRisk', message: '请先确认开放网络风险。'};
      await delay(ticket, 200);
      connectedProfiles.set(adapterGuid, profileName);
      return {adapterGuid, profileName, connected: true, link: link(adapterGuid, 82), detail: '已切换至 ' + profileName};
    },
    async addWifiProfile(req: AddProfileRequest): Promise<AddProfileResult> {
      const adapterGuid = req.ticket.adapterGuid!;
      if (!adapters.some(a => a.adapterGuid === adapterGuid)) {
        throw {kind: 'invalidAdapter', message: '请选择有效的无线网卡。'} satisfies AppError;
      }
      const ssidHex = asciiUpper(req.ssidHex.trim());
      const ssid = fromHex(ssidHex);
      if (!ssid || !ssid.trim()) {
        throw {kind: 'invalidSsid', field: 'ssidHex', message: '无线网络 SSID 标识无效。'} satisfies AppError;
      }
      const auth = asciiUpper(req.auth.trim());
      const cipher = asciiUpper(req.cipher.trim());
      const secret = req.passphrase ?? '';
      if (auth === 'OPEN' && cipher === 'NONE') {
        if (!req.allowOpen) throw {kind: 'openRisk', message: '开放网络无加密保护，请先确认旁听风险。'} satisfies AppError;
        if (secret.length > 0) throw {kind: 'invalidPassphrase', field: 'passphrase', message: '开放网络无需输入无线密码。'} satisfies AppError;
      } else if (auth === 'OWE' && cipher === 'AES') {
        if (secret.length > 0) throw {kind: 'invalidPassphrase', field: 'passphrase', message: '增强开放网络（OWE）无需输入无线密码。'} satisfies AppError;
      } else if ((auth === 'WPAPSK' || auth === 'WPA2PSK') && (cipher === 'AES' || cipher === 'TKIP')) {
        const hexKey = secret.length === 64 && /^[0-9a-fA-F]+$/.test(secret);
        const asciiKey = secret.length >= 8 && secret.length <= 63 && /^[\x20-\x7E]+$/.test(secret);
        if (!hexKey && !asciiKey) {
          throw {kind: 'invalidPassphrase', field: 'passphrase', message: '请输入 8–63 位无线密码（或 64 位十六进制密钥）。'} satisfies AppError;
        }
      } else if (auth === 'WPA3SAE' && cipher === 'AES') {
        const asciiKey = secret.length >= 8 && secret.length <= 63 && /^[\x20-\x7E]+$/.test(secret);
        if (!asciiKey) {
          throw {kind: 'invalidPassphrase', field: 'passphrase', message: '请输入 8–63 位可打印 ASCII WPA3 无线密码。'} satisfies AppError;
        }
      } else {
        throw {kind: 'unsupportedSecurity', message: '此网络需企业证书或系统网络设置完成首次配网。'} satisfies AppError;
      }
      const existing = profiles(adapterGuid);
      const overwriteTarget = req.overwriteProfileName?.trim();
      if (overwriteTarget) {
        const target = existing.find(p => p.name === overwriteTarget);
        if (!target) {
          throw {kind: 'invalidProfile', message: '找不到待更新的已保存无线配置，请刷新后重试。'} satisfies AppError;
        }
        if (target.ssidHex && asciiUpper(target.ssidHex) !== ssidHex) {
          throw {kind: 'identityChanged', message: '同名配置的 SSID 已变化，请刷新列表后重新确认。'} satisfies AppError;
        }
      } else if (existing.some(p => p.name === ssid || asciiUpper(p.ssidHex) === ssidHex)) {
        throw {kind: 'alreadyExists', message: '该网络已在已保存的 Wi-Fi 列表中，请直接在上方连接。'} satisfies AppError;
      }
      await delay(req.ticket, 120);
      const open = auth === 'OPEN' && cipher === 'NONE';
      const profileName = overwriteTarget || ssid;
      const profile: ProfileInfo = {
        name: profileName,
        ssid,
        ssidHex,
        auth,
        authTag: `${auth}/${cipher}`,
        userOnly: false,
        canConnect: true,
        hasKey: !open && auth !== 'OWE',
        open,
        machineAuth: false,
        userAuth: false,
        metadataError: 0,
        availability: 'available',
      };
      forgottenProfiles.get(adapterGuid)?.delete(profileName);
      forgottenNearby.get(adapterGuid)?.delete(ssidHex);
      if (overwriteTarget) {
        const byAdapter = overwrittenProfiles.get(adapterGuid) ?? new Map<string, ProfileInfo>();
        byAdapter.set(overwriteTarget, profile);
        overwrittenProfiles.set(adapterGuid, byAdapter);
        const extras = addedProfiles.get(adapterGuid);
        if (extras?.some(p => p.name === overwriteTarget)) {
          addedProfiles.set(adapterGuid, extras.map(p => p.name === overwriteTarget ? profile : p));
        }
      } else {
        const prevExtras = (addedProfiles.get(adapterGuid) ?? []).filter(p => p.name !== profileName);
        addedProfiles.set(adapterGuid, [...prevExtras, profile]);
      }
      const cached = scans.get(adapterGuid);
      if (cached) {
        const hit = cached.result.nearby?.find(n => asciiUpper(n.ssidHex) === ssidHex);
        if (hit) cached.result.quality[profile.name] = hit.quality;
        cached.result.nearby = cached.result.nearby?.filter(n => asciiUpper(n.ssidHex) !== ssidHex);
      }
      return {
        adapterGuid,
        profile: structuredClone(profile),
        userOnly: false,
        detail: overwriteTarget
          ? `已更新「${profile.name}」的无线配置。`
          : `已将「${profile.name}」加入已保存的 Wi-Fi。`,
      };
    },
    async forgetWifiProfile(req: ForgetProfileRequest): Promise<ForgetProfileResult> {
      const adapterGuid = req.ticket.adapterGuid!;
      if (!adapters.some(a => a.adapterGuid === adapterGuid)) {
        throw {kind: 'invalidAdapter', message: '请选择有效的无线网卡。'} satisfies AppError;
      }
      const profileName = req.profileName;
      if (!profileName || !profileName.trim() || profileName.includes('\0') || profileName.length > 256) {
        throw {kind: 'invalidProfile', field: 'profileName', message: '待忘记的无线配置名称无效。'} satisfies AppError;
      }
      const currentLink = link(adapterGuid, 84);
      const existing = profiles(adapterGuid).find(p => p.name === profileName);
      const prevQuality = scans.get(adapterGuid)?.result.quality[profileName];
      await delay(req.ticket, 100);
      if (currentLink.profileName === profileName) {
        connectedProfiles.set(adapterGuid, null);
      } else if (!connectedProfiles.has(adapterGuid) && currentLink.profileName) {
        connectedProfiles.set(adapterGuid, currentLink.profileName);
      }
      const removed = forgottenProfiles.get(adapterGuid) ?? new Set<string>();
      removed.add(profileName);
      forgottenProfiles.set(adapterGuid, removed);
      const extras = addedProfiles.get(adapterGuid);
      if (extras) {
        addedProfiles.set(adapterGuid, extras.filter(p => p.name !== profileName));
      }
      overwrittenProfiles.get(adapterGuid)?.delete(profileName);
      if (existing && existing.availability === 'available' && existing.ssid && existing.ssidHex) {
        const hex = asciiUpper(existing.ssidHex);
        const [rawAuth = existing.auth || 'WPA2PSK', rawCipher = 'AES'] = asciiUpper(existing.authTag || '').split('/');
        const security: NearbyNetwork['security'] = existing.open
          ? 'open'
          : rawAuth === 'OWE'
            ? 'enhancedOpen'
            : (rawAuth === 'WPAPSK' || rawAuth === 'WPA2PSK' || rawAuth === 'WPA3SAE')
              ? 'personal'
              : (rawAuth.includes('ENT') || existing.machineAuth || existing.userAuth)
                ? 'enterprise'
                : 'unsupported';
        const byAdapter = forgottenNearby.get(adapterGuid) ?? new Map<string, NearbyNetwork>();
        byAdapter.set(hex, {
          ssid: existing.ssid,
          ssidHex: hex,
          auth: existing.open ? 'OPEN' : rawAuth,
          cipher: existing.open ? 'NONE' : rawCipher,
          security,
          quality: prevQuality ?? 78,
          connectable: existing.canConnect,
        });
        forgottenNearby.set(adapterGuid, byAdapter);
      }
      scans.delete(adapterGuid);
      return {
        adapterGuid,
        profileName,
        existed: Boolean(existing),
        detail: existing
          ? `已从系统忘记「${profileName}」。`
          : `系统已无「${profileName}」无线配置，已从列表移除。`,
        link: link(adapterGuid, 84),
      };
    },
    async scanSignals(ticket, fresh, passive) {
      const guid = ticket.adapterGuid!;
      if (scene === 'denied') return {adapterGuid: guid, quality: {}, nearby: [], state: 'denied', notice: '定位权限受限，无法扫描信号，按列表顺序轮询。'};
      const cached = scans.get(guid);
      if (!passive && cached && (!fresh || clock.now() - cached.at < 10000)) {
        return {...structuredClone(cached.result), state: 'cached', notice: '使用最近 10 秒内的扫描结果。'};
      }
      const levels = [81, 74, 68, 57, 46, 35, 23];
      const delta = scanCount++ % 3;
      const savedRows = profiles(guid);
      const savedHex = new Set(savedRows.map(p => asciiUpper(p.ssidHex)));
      const savedNames = new Set(savedRows.map(p => p.name));
      const mismatchTarget = scene === 'mismatch'
        ? savedRows.find(p => p.name === 'Atrium-Guest' && p.open)
        : undefined;
      const quality = Object.fromEntries(savedRows
        .filter(p => p.availability === 'available' && p.name !== mismatchTarget?.name)
        .map((p, i) => [p.name, Math.min(100, levels[i % levels.length] + delta)]));
      const nearbyPool = [
        ...mockNearbyPool,
        ...[...(forgottenNearby.get(guid)?.values() ?? [])].filter(
          item => !mockNearbyPool.some(m => asciiUpper(m.ssidHex) === asciiUpper(item.ssidHex)),
        ),
      ];
      const nearby = [
        ...(mismatchTarget ? [{
          ssid: mismatchTarget.ssid,
          ssidHex: mismatchTarget.ssidHex,
          auth: 'WPA2PSK',
          cipher: 'AES',
          security: 'personal' as const,
          quality: 97,
          connectable: true,
        }] : []),
        ...nearbyPool
          .filter(n => !savedHex.has(asciiUpper(n.ssidHex)) && !savedNames.has(n.ssid))
          .map(n => ({...n, quality: Math.min(100, n.quality + (delta === 2 ? -1 : delta))})),
      ];
      const result: ScanResult = {adapterGuid: guid, quality, nearby, state: passive ? 'cached' : 'fresh', notice: ''};
      scans.set(guid, {at: clock.now(), result});
      if (scene === 'race') await delay(ticket, 380);
      return structuredClone(result);
    },
    async probe(ticket, policy) {
      const invalid = validateProbe(policy, config.settings?.targets);
      if (invalid) throw invalid;
      const i = probeCount++;
      await delay(ticket, scene === 'race' ? 650 : 180);
      if (scene === 'race' && i === 0) throw {kind: 'late', message: '过期检测失败'};
      const target = activeTargets(policy).find(t => matchesFamily(t, policy.family))!;
      const ipv6 = target.host.includes(':');
      const online = scene !== 'degraded' && ticket.adapterGuid === adapters[0].adapterGuid;
      return {
        online, scope: effectiveScope(target), protocol: target.protocol,
        endpoint: (ipv6 ? '[' + target.host + ']' : target.host) + ':' + target.port,
        family: ipv6 || policy.family === 'IPv6Only' ? 'IPv6' : 'IPv4',
        detail: online ? '目标响应符合预期' : '未能通过所选网卡访问目标',
      };
    },
    async readStatus() {
      const now = time();
      if (running && (scene !== 'stale' || generation > 1) && now - modified >= 60000) modified = now;
      const text = statusText();
      const elapsed = age.observe(running, text, modified, now, clock.now());
      return serviceStatus({installed, running, automatic: installed, hasLog: !!events}, config.settings, text, elapsed, events);
    },
    async readDiagnostics(req) {
      return {...req, text: diagnostics(req), truncated: false};
    },
    async validateApply(req) {
      return validate(req);
    },
    async apply(req) {
      const {settings} = validate(req);
      const transactionId = begin();
      config = {baseline: {kind: 'valid', generation: id(++generation)}, settings};
      running = installed = true;
      modified = time();
      events += stamp(modified) + '  配置检查通过  已载入新代次\n';
      return {transactionId, baseline: structuredClone(config.baseline), warnings: []};
    },
    async remove(req) {
      const issue = checkBaseline(req.baseline, config.baseline);
      if (issue) throw issue;
      const transactionId = begin();
      installed = running = false;
      events += stamp(time()) + '  已停止  已保留配置与日志\n';
      return {transactionId, baseline: structuredClone(config.baseline), warnings: []};
    },
    async readUiPreferences() {
      return typeof window === 'undefined' ? {...preferences} : cachedTheme();
    },
    async saveUiPreferences(next, sequence = committedUiSeq + 1) {
      if (sequence <= committedUiSeq) return;
      const theme = normalizeTheme(next);
      if (typeof window !== 'undefined') localStorage.setItem(themeKey, JSON.stringify(theme));
      preferences = theme;
      committedUiSeq = sequence;
    },
    async syncWindowFrame() {},
    ...(typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('desktop') === '1' && (() => {
      let maximized = false;
      const listeners = new Set<(value: boolean) => void>();
      const hidePreviewToTray = async () => {
        if (typeof window !== 'undefined') {
          (window as Window & {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = true;
          window.dispatchEvent(new Event('suwifi://preview-tray-hidden'));
        }
      };
      const windowControls: WindowControls = {
        minimize: hidePreviewToTray,
        async toggleMaximize() {
          maximized = !maximized;
          for (const listener of listeners) listener(maximized);
          return maximized;
        },
        async isMaximized() {
          return maximized;
        },
        async startDragging() {},
        async onMaximizedChanged(listener) {
          listeners.add(listener);
          listener(maximized);
          return () => {listeners.delete(listener);};
        },
      };
      return {
        windowControls,
        async syncTrayState() {},
        hideToTray: hidePreviewToTray,
        async restoreWindow() {
          if (typeof window !== 'undefined') {
            (window as Window & {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
            window.dispatchEvent(new Event('suwifi://preview-tray-restored'));
            window.dispatchEvent(new Event('focus'));
          }
        },
        async destroyWindow() {
          disposed = true;
          for (const stop of waits.values()) stop();
          if (typeof window !== 'undefined') {
            (window as Window & {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
            window.dispatchEvent(new Event('suwifi://preview-closed'));
          }
        },
      };
    })()),
    async cancel(ticket) {
      // Simulate a driver that completes even after cancellation.
      if (scene !== 'race') waits.get(jobKey(ticket))?.();
    },
    dispose() {
      disposed = true;
      if (typeof window !== 'undefined') {
        (window as Window & {__SUWIFI_PREVIEW_IN_TRAY__?: boolean}).__SUWIFI_PREVIEW_IN_TRAY__ = false;
      }
      for (const stop of waits.values()) stop();
    },
  };
}
