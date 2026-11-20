import { sshRoute, type Host } from "./hosts.ts";

type EffectiveConfig = Record<string, string[]>;
type Endpoint = { address: string; port: number; user: string; sshAlias: string | null };

export function isQuickSftpHost(host: Host): boolean {
  return host.id.startsWith("quick-ssh:") && (host.auth ?? "default") === "default" && !host.sshAlias;
}

/** Mirrors the journal target built from the authenticated OpenSSH master. */
export function sftpEndpoint(host: Host, effective?: EffectiveConfig): Endpoint | null {
  if (!isQuickSftpHost(host)) {
    return { address: host.address, port: host.port, user: host.user, sshAlias: host.sshAlias ?? null };
  }
  const address = effective?.hostname?.[0];
  const user = effective?.user?.[0];
  const port = Number(effective?.port?.[0]);
  if (!address || !user || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { address, port, user, sshAlias: address !== host.address ? host.address : null };
}

export function sftpEndpointMatches(target: Endpoint, host: Host, effective?: EffectiveConfig): boolean {
  const live = sftpEndpoint(host, effective);
  return !!live && target.address === live.address && target.user === live.user &&
    target.port === live.port && target.sshAlias === live.sshAlias;
}

export function sftpEndpointText(host: Host, effective?: EffectiveConfig): string {
  const live = sftpEndpoint(host, effective);
  const address = live?.address ?? host.address;
  const user = live?.user ?? (host.useConfigUser ? "" : host.user);
  const port = live?.port ?? (host.useConfigPort ? undefined : host.port);
  return (user ? user + "@" : "") + (address.includes(":") ? "[" + address + "]" : address) +
    (port === undefined ? "" : ":" + port);
}

/** A saved quick host can carry the last resolved values as display hints. */
export function sameSftpHostConfig(left: Host, right: Host): boolean {
  const configUser = (host: Host) => isQuickSftpHost(host) && (!!host.useConfigUser || !host.user);
  return left.id === right.id && left.address === right.address &&
    (left.auth ?? "default") === (right.auth ?? "default") && (left.keyPath ?? "") === (right.keyPath ?? "") &&
    (left.sshAlias ?? "") === (right.sshAlias ?? "") && sshRoute(left) === sshRoute(right) &&
    !!left.useConfigPort === !!right.useConfigPort &&
    (!!left.useConfigPort || left.port === right.port) && configUser(left) === configUser(right) &&
    (configUser(left) || left.user === right.user);
}
