import type {DiagnosticsRequest, ServiceSnapshot, Settings} from '../runtime/contracts.ts';
import {hasInternet} from './probePolicy.ts';

export type DiagnosticLogSource = Exclude<DiagnosticsRequest['source'], 'status'>;

export function orderLogNewestFirst(raw: string, source: DiagnosticLogSource): string {
  const normalized = raw.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  if (!normalized) return '';
  const lines = normalized.split('\n');
  if (source === 'setup' && lines.some(line => /^[a-f0-9]{32} /i.test(line))) {
    const blocks: string[][] = [];
    for (const line of lines) {
      if (/^[a-f0-9]{32} /i.test(line) || blocks.length === 0) {
        blocks.push([line]);
      } else {
        blocks[blocks.length - 1].push(line);
      }
    }
    return blocks.reverse().map(block => block.join('\n')).join('\n');
  }
  return lines.reverse().join('\n');
}

export function staleThreshold(deployed: Pick<Settings, 'interval' | 'roundDelay'> | null): number {
  return Math.max(60, deployed?.interval ?? 8, 120, deployed?.roundDelay ?? 15) + 60;
}

export class StatusAge {
  private last?: {text: string; modifiedMs: number; startMs: number};

  observe(running: boolean, text: string, modifiedMs: number, utcMs: number, elapsedMs: number): number {
    if (!running || !text) {
      this.last = undefined;
      return 0;
    }
    if (this.last?.text !== text || this.last.modifiedMs !== modifiedMs) {
      const initial = this.last ? 0 : Math.max(0, utcMs - modifiedMs);
      this.last = {text, modifiedMs, startMs: elapsedMs - initial};
    }
    return Math.max(0, elapsedMs - this.last.startMs);
  }
}

function parseLine(line: string) {
  return /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d  (.+?)  (.*)$/.exec(line);
}

function legacyValidation(log: string): string {
  let result = '等待服务账户校验';
  for (const line of log.split(/\r?\n/).reverse()) {
    switch (parseLine(line)?.[1]) {
      case '已停止': return '';
      case '服务启动': return result;
      case '配置检查通过': result = '服务账户配置检查通过'; break;
      case '启动检查': result = '服务账户配置待复核'; break;
    }
  }
  return '';
}

export function serviceStatus(
  scm: Pick<ServiceSnapshot, 'installed' | 'running' | 'automatic' | 'hasLog'>,
  deployed: Settings | null, text: string, ageMs: number, events = '',
): ServiceSnapshot {
  const [line, validationLine] = text.split(/\r?\n/);
  const parsed = parseLine(line);
  const stateText = parsed?.[1] ?? '';
  const staleAfterSeconds = staleThreshold(deployed);
  const stale = scm.running && !!line && ageMs > staleAfterSeconds * 1000;
  const summary = validationLine?.trim() ?? legacyValidation(events);
  const validation = !scm.running ? 'unknown' : summary === '服务账户配置检查通过' ? 'passed'
    : summary === '服务账户配置待复核' ? 'review' : 'pending';
  let target: ServiceSnapshot['target'] = 'unknown';
  if (scm.running && !stale) {
    if (stateText === '联网正常') target = 'reachable';
    else if (['未通过检测', '连接请求失败', '无线射频已关闭，等待开启'].includes(stateText)) target = 'unreachable';
    else if (/^(复查网络|等待重试|第 \d+ 轮|正在尝试|原地复测|回到局域网|等待设备或服务)$/.test(stateText)) target = 'recovering';
  }
  return {
    ...scm, reportedAt: parsed ? line.slice(0, 19) : undefined,
    ageSeconds: parsed && scm.running ? Math.floor(ageMs / 1000) : undefined,
    validation, target, stateText, detail: parsed?.[2] ?? '', stale, staleAfterSeconds,
    targetScope: deployed && target !== 'unknown' ? (hasInternet(deployed) ? 'Internet' : 'Lan') : null,
  };
}

export function accountLabel(s: Pick<ServiceSnapshot, 'validation' | 'stale'>) {
  const labels = {unknown: '尚未校验', pending: '等待校验', passed: '校验通过', review: '待复核'};
  return labels[s.validation] + (s.stale ? '（历史）' : '');
}

export function targetLabel(s: Pick<ServiceSnapshot, 'target' | 'targetScope' | 'stale'>, compact = false): string {
  if (s.stale) return '状态已陈旧';
  if (s.target === 'unknown') return compact ? '暂无结论' : '尚未探测';
  const result = {reachable: '可达', unreachable: '不可达', recovering: '恢复中'}[s.target];
  const scope = s.targetScope === 'Internet' ? '公网' : s.targetScope === 'Lan' ? '局域网' : null;
  return scope ? scope + (compact ? '' : '目标') + result : '目标' + result + '，作用域未知';
}

export function serviceLabel(status: ServiceSnapshot): string {
  if (!status.installed) return '尚未启用';
  if (!status.running) return '已注册但未运行';
  if (status.stale) return '状态长时间未更新';
  if (!status.stateText) return '等待首次状态上报';
  return status.automatic ? '运行中 · 开机自启' : '运行中 · 手动启动';
}

export function pickPrimaryAddress(items: string[] | undefined): {primary: string | null; extra: string[]} {
  if (!items?.length) return {primary: null, extra: []};
  const unique = [...new Set(items.map(s => s.trim()).filter(Boolean))];
  if (!unique.length) return {primary: null, extra: []};
  const isIpv6LinkLocal = (ip: string) => /^fe[89ab][0-9a-f]:/i.test(ip) || ip.includes('%');
  const isIpv4LinkLocal = (ip: string) => ip.startsWith('169.254.');
  const routableV4Idx = unique.findIndex(ip => !ip.includes(':') && !isIpv4LinkLocal(ip));
  const routableV6Idx = unique.findIndex(ip => ip.includes(':') && !isIpv6LinkLocal(ip));
  const anyV4Idx = unique.findIndex(ip => !ip.includes(':'));
  const chosenIdx = routableV4Idx >= 0 ? routableV4Idx : routableV6Idx >= 0 ? routableV6Idx : anyV4Idx >= 0 ? anyV4Idx : 0;
  const primary = unique[chosenIdx];
  const extra = unique.filter((_, idx) => idx !== chosenIdx);
  return {primary, extra};
}
