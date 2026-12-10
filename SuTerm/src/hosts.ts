import type { ConnectionRoute } from "./ssh-routing.ts";
export type SshRoute = 'config' | 'direct' | 'local';

export interface SshRoutePreference {
  sshRoute?: 'direct';
  useLocalProxy?: boolean;
}

export function sshRoute(host: SshRoutePreference): SshRoute {
  return host.sshRoute === 'direct' ? 'direct' : host.useLocalProxy ? 'local' : 'config';
}

export function sshRoutePreference(route: SshRoute): SshRoutePreference {
  if (route === 'direct') return { sshRoute: 'direct' };
  if (route === 'local') return { useLocalProxy: true };
  return {};
}

/** Keep existing connection fingerprints stable for saved config and SOCKS5 hosts. */
export function sshRouteKey(host: SshRoutePreference): 'direct' | boolean {
  const route = sshRoute(host);
  return route === 'direct' ? route : route === 'local';
}

export interface Host extends SshRoutePreference {
  routeManaged?: true;
  isJumpHost?: boolean;
  jumpDisabled?: boolean;
  configRoute?: ConnectionRoute;
  id: string;
  name: string;
  address: string;
  port: number;
  /** A quick target without an explicit port leaves it to OpenSSH. */
  useConfigPort?: true;
  useConfigUser?: true;
  /** Local favorite that invokes an original OpenSSH target with explicit overrides. */
  configTarget?: string;
  user: string;
  group: string;
  tags?: string[];
  note: string;
  auth?: 'default' | 'common' | 'dedicated';
  keyPath?: string;
  sshAlias?: string;
  configLinked?: boolean;
  removed?: boolean;
  // A runtime-only fingerprint of the applicable OpenSSH rules.
  targetRevision?: string;
}

export interface SshConfigHost {
  route?: ConnectionRoute;
  referencedBy?: string[];
  alias: string;
  address: string;
  port: number;
  user: string;
  identityFile?: string;
  editable?: boolean;
  canOverride?: boolean;
  isOverride?: boolean;
  sourcePaths?: string[];
  editReason?: string;
  localIdentities?: string[];
  localProxyConfigured?: boolean;
  identityFiles?: {path: string; source: string}[];
  targetRevision?: string;
}

export const hostStorageKey = 'suterm.hosts.v1';
export const ungroupedHostGroup = '未分组';

export function hostGroupPath(group: string): string {
  return group.split("/").map(part => part.trim()).filter(Boolean).join("/") || ungroupedHostGroup;
}

export function hostGroupMatches(group: string, filter: string | null): boolean {
  if (filter === null) return true;
  const path = hostGroupPath(group);
  const parent = hostGroupPath(filter);
  return path === parent || path.startsWith(parent + "/");
}

export function hostDisambiguators(hosts: readonly Host[]): Map<string, string> {
  const counts = new Map<string, number>();
  const identities = hosts.map(host => {
    const login = `${host.user}@${host.address}:${host.port}`;
    const parts = [host.name, login, host.group, host.sshAlias ?? ""];
    const keys = parts.map((_, index) => JSON.stringify(parts.slice(0, index + 1)));
    for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
    return { host, login, keys };
  });
  const labels = new Map<string, string>();
  for (const { host, login, keys: [name, endpoint, group, alias] } of identities) {
    if (counts.get(name) === 1) continue;
    let detail = login;
    if (counts.get(endpoint) !== 1) {
      const qualifier = counts.get(group) === 1 ? host.group
        : counts.get(alias) === 1 ? `${host.sshAlias || "本机"} · ${host.group}` : host.id;
      detail = `${qualifier} · ${login}`;
    }
    labels.set(host.id, detail);
  }
  return labels;
}

/** Pick a short, visibly distinct fact for each same-name entry in the host list. */
export function hostRowQualifiers(hosts: readonly Host[], details: ReadonlyMap<string, string>): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  const choices = new Map<string, string[]>();
  for (const host of hosts) {
    const full = details.get(host.id);
    if (!full) continue;
    const values = [`端口 ${host.port}`, `账号 ${host.user}`, host.address];
    if (host.group) values.push(`分组 ${host.group}`);
    if (host.sshAlias) values.push(`别名 ${host.sshAlias}`);
    if (host.group) values.push(`${host.group} · ${host.user}`);
    values.push(full);
    choices.set(host.id, values);
    const seen = counts.get(host.name) ?? new Map<string, number>();
    counts.set(host.name, seen);
    for (const value of new Set(values)) seen.set(value, (seen.get(value) ?? 0) + 1);
  }
  const labels = new Map<string, string>();
  for (const host of hosts) {
    const values = choices.get(host.id);
    const seen = counts.get(host.name);
    if (values && seen) labels.set(host.id, values.find(value => seen.get(value) === 1) ?? host.id);
  }
  return labels;
}

export function hostPickerOptions(hosts: readonly Host[], snapshots: readonly Host[] = []) {
  const current = new Set(hosts.map(host => host.id));
  const available = new Map(hosts.map(host => [host.id, host]));
  for (const host of snapshots) if (!available.has(host.id)) available.set(host.id, host);
  const choices = [...available.values()];
  const details = hostDisambiguators(choices);
  return choices.map(host => {
    const detail = details.get(host.id);
    const label = detail ? `${host.name} · ${detail}` : host.name;
    return { value: host.id, label: current.has(host.id) ? label : `${label}（连接快照）` };
  });
}

export function isHost(value: unknown): value is Host {
  if (!value || typeof value !== 'object') return false;
  const host = value as Record<string, unknown>;
  return ['id', 'name', 'address', 'user', 'group', 'note'].every(key => typeof host[key] === 'string')
    && ['id', 'name', 'address', 'user', 'group'].every(key => (host[key] as string).trim().length > 0)
    && (host.tags === undefined || Array.isArray(host.tags) && host.tags.length <= 12
      && host.tags.every(tag => typeof tag === 'string' && tag.length <= 32 && tag === tag.trim()
        && tag.length > 0 && !/[,，\u0000-\u001f\u007f]/u.test(tag)))
    && Number.isInteger(host.port) && Number(host.port) > 0 && Number(host.port) <= 65535
    && (host.auth === undefined || host.auth === 'default' || host.auth === 'common' || host.auth === 'dedicated')
    && (host.sshRoute === undefined || host.sshRoute === 'direct')
    && ['isJumpHost','jumpDisabled'].every(key => host[key] === undefined || typeof host[key] === 'boolean')
    && (host.routeManaged === undefined || host.routeManaged === true)
    && (host.useLocalProxy === undefined || typeof host.useLocalProxy === 'boolean')
    && (host.configTarget === undefined || typeof host.configTarget === 'string' && host.configTarget === host.address
      && !host.sshAlias && !host.configLinked && !/^[!-]|[\s\u0000-\u001f\u007f*?\\/@]/u.test(host.configTarget))
    && (host.useConfigUser === undefined || host.useConfigUser === true && !!host.configTarget)
    && (host.useConfigPort === undefined || host.useConfigPort === true && !!host.configTarget)
    && (host.keyPath === undefined || typeof host.keyPath === 'string' && !/[\u0000-\u001f\u007f]/u.test(host.keyPath))
    && (host.sshAlias === undefined || typeof host.sshAlias === 'string'
      && host.sshAlias.length > 0 && !host.sshAlias.startsWith('-')
      && !host.sshAlias.startsWith('!')
      && !/[\s\u0000-\u001f\u007f*?\\/@]/u.test(host.sshAlias))
    && (host.auth !== 'dedicated' || typeof host.keyPath === 'string' && host.keyPath.trim().length > 0);
}

export function mergeConfigHosts(records: readonly Host[], config: readonly SshConfigHost[], revisions?: Readonly<Record<string,string>>): Host[] {
  const saved = records;
  const byAlias = new Map(config.map(host => [host.alias, host]));
  const savedIds = new Set(saved.map(host => host.id));
  const savedAliases = new Set(saved.flatMap(host => !host.removed && host.sshAlias ? [host.sshAlias] : []));
  const local = saved.filter(host => !host.removed && (!host.configLinked || !!host.sshAlias && byAlias.has(host.sshAlias))).map(host => {
    if (host.configTarget) {
      const original = byAlias.get(host.configTarget);
      const revision = original?.targetRevision ?? revisions?.[host.configTarget];
      return { ...host, ...(original && host.useConfigPort && { port: original.port }),
        ...(original && host.useConfigUser && { user: original.user }), ...(revision && { targetRevision: revision }) };
    }
    const current = host.sshAlias && (host.auth ?? 'default') === 'default'
      ? byAlias.get(host.sshAlias) : undefined;
    return current ? { ...host, ...(host.routeManaged ? {sshRoute: undefined, useLocalProxy: false} : {}), configRoute: current.route, address: current.address, port: current.port, user: current.user,
      ...(current.targetRevision ? { targetRevision: current.targetRevision } : {}) } : revisions?.[host.sshAlias ?? host.address] && (host.auth ?? "default") === "default" ? {...host,targetRevision:revisions[host.sshAlias ?? host.address]} : host;
  });
  const canonical = new Set(config.map(host => `ssh-config:${host.alias}`));
  const discovered = config.filter(host => !savedAliases.has(host.alias)
    && !saved.some(local => local.id === `ssh-config:${host.alias}` && !local.configLinked && !local.removed)).map(host => {
    let id = `ssh-config:${host.alias}`;
    if (savedIds.has(id)) {
      do {id = `ssh-config:alias:${id}`;} while (savedIds.has(id) || canonical.has(id));
    }
    savedIds.add(id);
    return {
      id,
      ...(host.targetRevision ? {targetRevision: host.targetRevision} : {}),
      configRoute: host.route,
      name: host.alias,
      address: host.address,
      port: host.port,
      user: host.user,
      group: 'SSH config',
      note: host.identityFile ? `config 私钥 · ${host.identityFile}` : '来自 .ssh/config',
      auth: 'default' as const,
      sshAlias: host.alias,
    };
  });
  return [...local, ...discovered];
}

function quotePowerShell(value: string): string {
  // PowerShell recognizes typographic single quotes as string delimiters too.
  return `'${value.replace(/['\u2018\u2019]/gu, "$&$&")}'`;
}

export function sshCommand(host: Host, commonKeyPath?: string | null, configFile?: string | null): string {
  const args = ['ssh', '-tt', '-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=6', '-o', 'TCPKeepAlive=yes'];
  if (sshRoute(host) === 'direct') {
    // An existing external master may have connected through a proxy.
    args.push('-o', 'ProxyCommand=none', '-o', 'ProxyJump=none', '-o', 'ControlPath=none');
  }
  const auth = host.auth ?? 'default';
  if (auth === 'default' && configFile) args.push('-F',quotePowerShell(configFile));
  if (auth === 'default' && host.sshAlias) {
    args.push('--', quotePowerShell(host.sshAlias));
    return args.join(' ');
  }
  if (auth !== 'default') {
    const keyPath = auth === 'common' ? commonKeyPath : host.keyPath;
    if (!keyPath?.trim()) return '请先设置所选登录方式的私钥路径。';
    // IdentityFile expands % tokens. Its config form also avoids -i's early file check.
    const identity = keyPath.trim().replaceAll('%', '%%').replaceAll('"', '\\"');
    args.push('-F', 'none', '-o', 'IdentityAgent=none', '-o', 'IdentitiesOnly=yes',
      '-o', 'PreferredAuthentications=publickey', '-o', 'PasswordAuthentication=no',
      '-o', 'KbdInteractiveAuthentication=no', '-o', quotePowerShell(`IdentityFile="${identity}"`));
  }
  if (!host.useConfigPort) args.push('-p', String(host.port));
  if (host.user && !host.useConfigUser) args.push('-l', quotePowerShell(host.user));
  args.push('--', quotePowerShell(host.address));
  return args.join(' ');
}
