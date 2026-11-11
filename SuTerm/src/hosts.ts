export interface Host {
  id: string;
  name: string;
  address: string;
  port: number;
  user: string;
  group: string;
  note: string;
  auth?: 'default' | 'common' | 'dedicated';
  keyPath?: string;
  sshAlias?: string;
}

export interface SshConfigHost {
  alias: string;
  address: string;
  port: number;
  user: string;
  identityFile?: string;
}

export const hostStorageKey = 'suterm.hosts.v1';

export function isHost(value: unknown): value is Host {
  if (!value || typeof value !== 'object') return false;
  const host = value as Record<string, unknown>;
  return ['id', 'name', 'address', 'user', 'group', 'note'].every(key => typeof host[key] === 'string')
    && ['id', 'name', 'address', 'user', 'group'].every(key => (host[key] as string).trim().length > 0)
    && Number.isInteger(host.port) && Number(host.port) > 0 && Number(host.port) <= 65535
    && (host.auth === undefined || host.auth === 'default' || host.auth === 'common' || host.auth === 'dedicated')
    && (host.keyPath === undefined || typeof host.keyPath === 'string' && !/[\u0000-\u001f\u007f]/u.test(host.keyPath))
    && (host.sshAlias === undefined || typeof host.sshAlias === 'string'
      && host.sshAlias.length > 0 && !host.sshAlias.startsWith('-')
      && !host.sshAlias.startsWith('!')
      && !/[\s\u0000-\u001f\u007f*?\\/@]/u.test(host.sshAlias))
    && (host.auth !== 'dedicated' || typeof host.keyPath === 'string' && host.keyPath.trim().length > 0);
}

export function mergeConfigHosts(saved: readonly Host[], config: readonly SshConfigHost[]): Host[] {
  const byAlias = new Map(config.map(host => [host.alias, host]));
  const savedIds = new Set(saved.map(host => host.id));
  const savedAliases = new Set(saved.flatMap(host => host.sshAlias ? [host.sshAlias] : []));
  const local = saved.map(host => {
    const current = host.sshAlias && (host.auth ?? 'default') === 'default'
      ? byAlias.get(host.sshAlias) : undefined;
    return current ? { ...host, address: current.address, port: current.port, user: current.user } : host;
  });
  const discovered = config.filter(host => !savedAliases.has(host.alias)
    && !savedIds.has(`ssh-config:${host.alias}`)).map(host => ({
      id: `ssh-config:${host.alias}`,
      name: host.alias,
      address: host.address,
      port: host.port,
      user: host.user,
      group: 'SSH config',
      note: host.identityFile ? `config 私钥 · ${host.identityFile}` : '来自 .ssh/config',
      auth: 'default' as const,
      sshAlias: host.alias,
    }));
  return [...local, ...discovered];
}

function quotePowerShell(value: string): string {
  // PowerShell recognizes typographic single quotes as string delimiters too.
  return `'${value.replace(/['\u2018\u2019]/gu, "$&$&")}'`;
}

export function sshCommand(host: Host, commonKeyPath?: string | null): string {
  const args = ['ssh', '-tt', '-o', 'StrictHostKeyChecking=ask', '-o', 'ConnectTimeout=20',
    '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3'];
  const auth = host.auth ?? 'default';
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
  args.push('-p', String(host.port), '-l', quotePowerShell(host.user), '--', quotePowerShell(host.address));
  return args.join(' ');
}
