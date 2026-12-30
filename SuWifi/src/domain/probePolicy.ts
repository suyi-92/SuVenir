import type {
  AppError, ProbePolicy, ProbePreset, ProbeProtocol, ProbeScope, ProbeTarget,
} from '../runtime/contracts.ts';

export function presetTargets(preset: Exclude<ProbePreset, 'Custom'>): ProbeTarget[] {
  const hosts = preset === 'China'
    ? ['www.baidu.com', 'www.microsoft.com', 'www.qq.com']
    : ['www.microsoft.com', 'www.cloudflare.com', 'www.apple.com', '1.1.1.1'];
  return hosts.map(host => ({
    protocol: 'Tls', host, port: 443, expectedStatus: 0,
    ...(host === '1.1.1.1' && {sniHost: 'cloudflare-dns.com'}),
  }));
}

interface Literal {
  family: 'IPv4Only' | 'IPv6Only';
  private: boolean;
  usable: boolean;
}

function literal(host: string, resolved = false): Literal | null {
  if (/^\d+(?:\.\d+){3}$/.test(host)) {
    const bytes = host.split('.').map(Number);
    if (bytes.some(n => n > 255) || bytes.join('.') !== host) return null;
    const [a, b] = bytes;
    return {
      family: 'IPv4Only',
      private: a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168),
      usable: a > 0 && a < 224 && a !== 127 && !(a === 169 && b === 254) &&
        !(resolved && a === 198 && (b === 18 || b === 19)),
    };
  }
  if (!host.includes(':') || !/^[\da-f:.]+$/i.test(host)) return null;
  try {
    const ip = new URL('http://[' + host + ']').hostname.slice(1, -1);
    const prefix = parseInt(ip.split(':')[0] || '0', 16);
    return {
      family: 'IPv6Only',
      private: (prefix & 0xfe00) === 0xfc00,
      usable: ip !== '::' && ip !== '::1' && !/^::ffff:[\da-f]+:[\da-f]+$/.test(ip) &&
        (prefix & 0xffc0) !== 0xfe80 && (prefix & 0xff00) !== 0xff00,
    };
  } catch {
    return null;
  }
}

export function isPrivateLiteral(host: string): boolean {
  return literal(host)?.private ?? false;
}

export function usableDestination(protocol: ProbeProtocol, ip: string, resolved = true): boolean {
  const address = literal(ip, resolved);
  return !!address?.usable && (protocol !== 'Tcp' || address.private);
}

export function domainName(host: string): string | null {
  if (!host || host.length > 256 || /[\p{Cc}\s%:/\\?#@\[\]]/u.test(host)) return null;
  try {
    // The suffix keeps URL from interpreting numeric labels as a legacy IPv4 address.
    const ascii = new URL('http://' + host + '.invalid').hostname.slice(0, -8).replace(/\.$/, '');
    if (ascii.length > 253 || /^(?:0x[\da-f]+|\d+)(?:\.(?:0x[\da-f]+|\d+))*$/i.test(ascii)) return null;
    return ascii.split('.').every(label => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))
      ? ascii : null;
  } catch {
    return null;
  }
}

export function effectiveScope(target: ProbeTarget): ProbeScope {
  if (target.protocol === 'Tcp') return 'Lan';
  return target.explicitScope ?? (isPrivateLiteral(target.host) ? 'Lan' : 'Internet');
}

export function hasInternet(policy: ProbePolicy): boolean {
  return policy.preset !== 'Custom' || policy.targets.some(t => effectiveScope(t) === 'Internet');
}

export function activeTargets(policy: ProbePolicy): ProbeTarget[] {
  if (policy.preset !== 'Custom') return presetTargets(policy.preset);
  const scope = hasInternet(policy) ? 'Internet' : 'Lan';
  return policy.targets.filter(t => effectiveScope(t) === scope);
}

export function matchesFamily(target: ProbeTarget, family: ProbePolicy['family']): boolean {
  return family === 'Any' || (literal(target.host)?.family ?? family) === family;
}

export function changeProtocol(target: ProbeTarget, protocol: ProbeProtocol): ProbeTarget {
  const next = {...target, protocol};
  if (protocol === 'Tcp') {
    delete next.sniHost;
    if (next.explicitScope === 'Internet') delete next.explicitScope;
  }
  if (protocol === 'Https') next.path ??= '/';
  else {
    delete next.path;
    next.expectedStatus = 0;
  }
  return next;
}

export function acceptsStatus(target: ProbeTarget, status: number): boolean {
  if (target.expectedStatus) return status === target.expectedStatus;
  if (target.protocol === 'Https' && /^\/generate_204(?:\?|$)/.test(target.path ?? '')) return status === 204;
  return status >= 200 && status < 300;
}

export function validateTarget(t: ProbeTarget, preset: ProbePreset, originalPath?: string): AppError | null {
  const error = (field: keyof ProbeTarget, message: string): AppError => ({kind: 'invalidTarget', field, message});
  if (!['Tls', 'Https', 'Tcp'].includes(t.protocol)) return error('protocol', '探测协议无效。');
  if (t.explicitScope !== undefined && !['Internet', 'Lan'].includes(t.explicitScope)) {
    return error('explicitScope', '探测作用域无效。');
  }
  if (!Number.isInteger(t.port) || t.port < 1 || t.port > 65535) return error('port', '端口应为 1 至 65535。');
  const ip = literal(t.host);
  if (ip ? t.host.length > 253 || !ip.usable : !domainName(t.host)) {
    return error('host', '探测地址必须是有效的域名或单播地址。');
  }
  if (t.protocol === 'Tcp') {
    if (preset !== 'Custom' || t.explicitScope === 'Internet' || (ip && !ip.private)) {
      return error('host', '纯 TCP 仅允许用于自定义局域网端点。');
    }
  } else if (!domainName(t.sniHost || t.host)) {
    return error('sniHost', '直连 IP 必须指定有效的证书校验域名。');
  }
  if (t.protocol === 'Https' && (!t.path || !/^\/[!-~]*$/.test(t.path) ||
      (t.path.length > 256 && t.path !== originalPath))) {
    return error('path', '路径应以 / 开头，最多 256 个可见 ASCII 字符，请使用 URL 编码。');
  }
  if (t.expectedStatus !== 0 && (t.protocol !== 'Https' || !Number.isInteger(t.expectedStatus) ||
      t.expectedStatus < 200 || t.expectedStatus > 399)) {
    return error('expectedStatus', 'HTTPS 预期状态码应为 0 或 200 至 399。');
  }
  return null;
}

export function targetErrors(policy: ProbePolicy, previous: readonly ProbeTarget[] = []) {
  const originals = previous.filter(t => t.protocol === 'Https').map(t => t.path);
  return policy.targets.map((target, targetIndex) => {
    const index = originals.indexOf(target.path);
    const error = validateTarget(target, policy.preset, index < 0 ? undefined : originals.splice(index, 1)[0]);
    return error && {...error, targetIndex};
  });
}

export function validateProbe(policy: ProbePolicy, previous: readonly ProbeTarget[] = []): AppError | null {
  const {preset, family, targets} = policy;
  if (!['China', 'Global', 'Custom'].includes(preset) || !['Any', 'IPv4Only', 'IPv6Only'].includes(family)) {
    return {kind: 'invalidSettings', message: '探测预设或地址族策略无效。'};
  }
  if (targets.length > 8 || (preset === 'Custom' && !targets.length)) {
    return {kind: 'invalidSettings', field: 'targets', message: '自定义探测需要 1 至 8 个端点。'};
  }
  const error = targetErrors(policy, previous).find(Boolean);
  if (error) return error;
  if (preset === 'Custom' && !activeTargets(policy).some(t => matchesFamily(t, family))) {
    return {kind: 'invalidSettings', field: 'family', message: '生效探测目标的 IP 地址与地址族策略不匹配。'};
  }
  return null;
}
