import type {
  AppError, ApplyRequest, ConfigSnapshot, DiagnosticsRequest, LinkSnapshot, ScanResult,
  SuWifiRuntime, Ticket,
} from './contracts.ts';
import {adapters, fixtureConfig, fixtureProfiles, scenarios} from './fixtures/scenarios.ts';
import {systemClock, type Clock} from './scheduler.ts';
import {checkBaseline, commandLength, preflight, submissionXml} from '../domain/deployment.ts';
import {activeTargets, effectiveScope, matchesFamily, validateProbe} from '../domain/probePolicy.ts';
import {serviceStatus, StatusAge} from '../domain/status.ts';
import {normalizeTheme, themeKey} from './preferences.ts';

const epoch = Date.UTC(2026, 0, 1, 9, 30);
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
const id = (n: number) => n.toString(16).padStart(32, '0');
const jobKey = (t: Ticket) => JSON.stringify([t.job, t.adapterGuid, t.generation, t.seq]);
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
  const start = clock.now();
  const time = () => epoch + clock.now() - start;
  let modified = epoch - (scene === 'stale' ? 240000 : 0);
  const age = new StatusAge();
  const scans = new Map<string, {at: number; result: ScanResult}>();
  const waits = new Map<string, () => void>();
  const history = new Map<string, string>();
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
    return fixtureProfiles(scene, guid);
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
      const message = ['服务启动失败，已恢复原配置。', '已还原配置文件和服务启动方式。', '原服务已重新启动。'].join('\n');
      history.set(transactionId, transactionId + ' ' + stamp(time()) + '\n' + message);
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
      return structuredClone(scene === 'offline' && enumerations++ === 0 ? adapters.slice(1) : adapters);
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
      const connected = guid === adapters[0].adapterGuid;
      const first = profiles(guid)[0];
      return {
        adapterGuid: guid, connected, quality: connected ? quality : null, radio: 'on',
        profileName: connected ? first.name : null, ssid: connected ? first.ssid : null,
        addresses: connected ? ['192.0.2.24', '2001:db8::24'] : [], gateways: connected ? ['192.0.2.1'] : [],
      };
    },
    async scanSignals(ticket, fresh) {
      const guid = ticket.adapterGuid!;
      if (scene === 'denied') return {adapterGuid: guid, quality: {}, state: 'denied', notice: '定位权限受限，无法扫描信号，按列表顺序轮询。'};
      const cached = scans.get(guid);
      if (cached && (!fresh || clock.now() - cached.at < 10000)) {
        return {...structuredClone(cached.result), state: 'cached', notice: '使用最近 10 秒内的扫描结果。'};
      }
      const levels = [81, 74, 68, 57, 46, 35, 23];
      const delta = scanCount++ % 3;
      const quality = Object.fromEntries(profiles(guid).filter(p => p.availability === 'available')
        .map((p, i) => [p.name, levels[i % levels.length] + delta]));
      const result: ScanResult = {adapterGuid: guid, quality, state: 'fresh', notice: ''};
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
      if (typeof window === 'undefined') return {...preferences};
      try {
        return normalizeTheme(JSON.parse(window.localStorage.getItem(themeKey) ?? 'null'));
      } catch {
        return normalizeTheme(null);
      }
    },
    async saveUiPreferences(next) {
      preferences = normalizeTheme(next);
      if (typeof window !== 'undefined') localStorage.setItem(themeKey, JSON.stringify(preferences));
    },
    async cancel(ticket) {
      // Simulate a driver that completes even after cancellation.
      if (scene !== 'race') waits.get(jobKey(ticket))?.();
    },
    dispose() {
      disposed = true;
      for (const stop of waits.values()) stop();
    },
  };
}
