import type { WireProtocol } from './types.ts';

export type EndpointPreviewResult =
  | {
      ok: true;
      normalizedInput: string;
      requestUrl: string;
      modelsUrl: string;
      isLocalLoopback: boolean;
    }
  | {
      ok: false;
      error: string;
    };

const KNOWN_PROTOCOL_SUFFIXES = [
  '/chat/completions',
  '/responses',
  '/messages',
  '/models',
] as const;

function stripTrailingSlashes(path: string): string {
  return path.replace(/\/+$/, '');
}

function stripKnownProtocolSuffix(pathNoTrailingSlash: string): string {
  for (const suffix of KNOWN_PROTOCOL_SUFFIXES) {
    if (pathNoTrailingSlash.endsWith(suffix)) {
      return pathNoTrailingSlash.slice(0, pathNoTrailingSlash.length - suffix.length);
    }
  }
  return pathNoTrailingSlash;
}

function stripAuthorityUserinfo(authority: string): string {
  const atIdx = authority.lastIndexOf('@');
  return atIdx >= 0 ? authority.slice(atIdx + 1) : authority;
}

export function sanitizeUrlForDisplay(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const noFrag = trimmed.split('#')[0] ?? trimmed;
    const noQuery = noFrag.split('?')[0] ?? noFrag;
    const schemeIdx = noQuery.indexOf('://');
    if (schemeIdx >= 0) {
      const scheme = noQuery.slice(0, schemeIdx);
      const rest = noQuery.slice(schemeIdx + 3);
      const slashIdx = rest.indexOf('/');
      const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
      const path = slashIdx >= 0 ? rest.slice(slashIdx) : '';
      return `${scheme}://${stripAuthorityUserinfo(authority)}${path}`;
    }
    if (noQuery.startsWith('//')) {
      const rest = noQuery.slice(2);
      const slashIdx = rest.indexOf('/');
      const authority = slashIdx >= 0 ? rest.slice(0, slashIdx) : rest;
      const path = slashIdx >= 0 ? rest.slice(slashIdx) : '';
      return `//${stripAuthorityUserinfo(authority)}${path}`;
    }
    return noQuery;
  }
}

function parseStrictPort(portStr: string): string | null {
  if (!/^\d+$/.test(portStr)) {
    return '接口地址端口号无效';
  }
  const num = Number(portStr);
  if (!Number.isInteger(num) || num > 65535) {
    return '接口地址端口号无效';
  }
  if (num === 0) {
    return '接口地址端口号不能为 0';
  }
  return null;
}

export function resolveEndpointPreview(
  rawEndpoint: string,
  protocol: WireProtocol,
): EndpointPreviewResult {
  const trimmed = rawEndpoint.trim();
  if (!trimmed) {
    return { ok: false, error: '接口地址不能为空' };
  }
  if (/[\s\x00-\x1f\x7f]/.test(trimmed)) {
    return { ok: false, error: '接口地址不能包含空白或控制字符' };
  }
  if (trimmed.includes('\\')) {
    return { ok: false, error: '接口地址不允许包含反斜杠 (\\)' };
  }

  let scheme: 'https' | 'http';
  let rest: string;
  if (trimmed.startsWith('https://')) {
    scheme = 'https';
    rest = trimmed.slice('https://'.length);
  } else if (trimmed.startsWith('http://')) {
    scheme = 'http';
    rest = trimmed.slice('http://'.length);
  } else {
    return {
      ok: false,
      error: '接口地址必须以 https:// 或本地回环 http:// 开头',
    };
  }

  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd >= 0 ? rest.slice(0, authorityEnd) : rest;
  if (!authority) {
    return { ok: false, error: '接口地址缺少主机名' };
  }
  if (authority.includes('@')) {
    return { ok: false, error: '接口地址不允许包含用户信息段 (@)' };
  }

  let rawHost: string;
  if (authority.startsWith('[')) {
    const closeIdx = authority.indexOf(']');
    if (closeIdx < 0) {
      return { ok: false, error: 'IPv6 地址缺少闭合右括号 ]' };
    }
    const after = authority.slice(closeIdx + 1);
    if (after.length > 0) {
      if (!after.startsWith(':')) {
        return { ok: false, error: 'IPv6 地址端口格式无效' };
      }
      const portErr = parseStrictPort(after.slice(1));
      if (portErr) {
        return { ok: false, error: portErr };
      }
    }
    rawHost = authority.slice(0, closeIdx + 1);
  } else {
    const lastColon = authority.lastIndexOf(':');
    if (lastColon >= 0) {
      const h = authority.slice(0, lastColon);
      const portStr = authority.slice(lastColon + 1);
      if (h.includes(':')) {
        return { ok: false, error: 'IPv6 地址请使用方括号包裹，例如 [::1]' };
      }
      const portErr = parseStrictPort(portStr);
      if (portErr) {
        return { ok: false, error: portErr };
      }
      rawHost = h;
    } else {
      rawHost = authority;
    }
  }

  if (!rawHost) {
    return { ok: false, error: '接口地址主机名不能为空' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '接口地址 URL 格式无效' };
  }

  if (parsed.protocol !== `${scheme}:`) {
    return { ok: false, error: '接口地址协议头不一致' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '接口地址不允许包含用户名或口令信息' };
  }
  if (parsed.port === '0') {
    return { ok: false, error: '接口地址端口号不能为 0' };
  }

  const parsedHostLower = parsed.hostname.toLowerCase();
  if (!parsedHostLower || parsedHostLower !== rawHost.toLowerCase()) {
    return { ok: false, error: '接口地址主机名格式异常' };
  }

  const isLocalLoopback =
    parsedHostLower === 'localhost' ||
    parsedHostLower === '127.0.0.1' ||
    parsedHostLower === '[::1]';

  if (scheme === 'http' && !isLocalLoopback) {
    return {
      ok: false,
      error:
        '公网接口强制要求 https://；http:// 仅允许 localhost / 127.0.0.1 / [::1] 本地回环地址',
    };
  }

  const targetSuffix =
    protocol === 'openAiResponses'
      ? '/responses'
      : protocol === 'anthropicMessages'
        ? '/messages'
        : '/chat/completions';

  const rawPath = stripTrailingSlashes(parsed.pathname);
  const resolvedRequestPath = rawPath.endsWith(targetSuffix)
    ? rawPath
    : (() => {
        const basePath = stripTrailingSlashes(stripKnownProtocolSuffix(rawPath));
        return basePath ? `${basePath}${targetSuffix}` : `/v1${targetSuffix}`;
      })();

  const resolvedModelsPath = rawPath.endsWith('/models')
    ? rawPath
    : (() => {
        const basePath = stripTrailingSlashes(stripKnownProtocolSuffix(rawPath));
        return basePath ? `${basePath}/models` : '/v1/models';
      })();

  const reqUrl = new URL(parsed.toString());
  reqUrl.pathname = resolvedRequestPath;
  const modUrl = new URL(parsed.toString());
  modUrl.pathname = resolvedModelsPath;

  return {
    ok: true,
    normalizedInput: trimmed,
    requestUrl: sanitizeUrlForDisplay(reqUrl.toString()),
    modelsUrl: sanitizeUrlForDisplay(modUrl.toString()),
    isLocalLoopback,
  };
}
