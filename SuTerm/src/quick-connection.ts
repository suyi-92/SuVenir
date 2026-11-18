import type { Host } from "./hosts.ts";

export interface QuickSshTarget {
  /** An empty user leaves account selection to OpenSSH. */
  user: string;
  address: string;
  port: number;
  /** No port was typed. OpenSSH may supply one through a matching config rule. */
  useConfigPort?: true;
}

export type QuickConnection =
  | { kind: "search" }
  | { kind: "invalid"; message: string }
  | { kind: "existing"; host: Host }
  | { kind: "ambiguous"; hosts: Host[] }
  | { kind: "temporary"; target: QuickSshTarget };

const invalidTarget: QuickConnection = {
  kind: "invalid",
  message: "请输入 user@host、[IPv6]:端口，或 ssh -p 端口 user@host。",
};

function existing(matches: Host[]): QuickConnection | undefined {
  if (matches.length === 1) return { kind: "existing", host: matches[0] };
  if (matches.length > 1) return { kind: "ambiguous", hosts: matches };
}

function addressKey(value: string): string | undefined {
  if (value.includes(":")) {
    const match = /^([0-9a-f:.]+)(%[a-z0-9_.-]+)?$/i.exec(value);
    if (!match) return;
    try {
      // URL's IPv6 parser rejects malformed groups and normalizes equivalent spellings.
      return new URL(`http://[${match[1]}]/`).hostname + (match[2] ?? "");
    } catch { return; }
  }
  const name = value.replace(/\.$/, "");
  if (!name || name.length > 253) return;
  // Accept underscores in unevaluated OpenSSH aliases as well as DNS labels.
  if (/^[\d.]+$/.test(name)) {
    const octets = name.split(".");
    if (octets.length !== 4 || !octets.every(octet => /^(0|[1-9]\d{0,2})$/.test(octet) && Number(octet) <= 255)) return;
  } else if (!name.split(".").every(label => /^[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?$/i.test(label))) return;
  return name.toLowerCase();
}

export function formatQuickTarget(target: QuickSshTarget): string {
  const address = target.address.includes(":") ? `[${target.address}]` : target.address;
  return `${target.user ? `${target.user}@` : ""}${address}${target.useConfigPort ? "" : `:${target.port}`}`;
}

/** Parse only the supported SSH destination grammar. No shell or command-line expansion is used. */
export function resolveQuickConnection(input: string, hosts: readonly Host[]): QuickConnection {
  if (input.length > 1024 || /[\u0000-\u001f\u007f]/u.test(input)) return invalidTarget;
  const value = input.trim();
  if (!value) return { kind: "search" };
  const available = hosts.filter(host => !host.removed);
  const exact = existing(available.filter(host =>
    host.name.toLowerCase() === value.toLowerCase() || host.sshAlias?.toLowerCase() === value.toLowerCase()));
  if (exact) return exact;

  const isCommand = /^ssh(?: |$)/i.test(value);
  const command = /^[sS][sS][hH] +(?:-p +(\d{1,5}) +)?([^ ]+)$/.exec(value);
  if (isCommand && !command) return invalidTarget;
  const destination = command?.[2] ?? value;
  const structured = isCommand || /[@:[\]]/.test(value) || /^[^\s]+\.[^\s]+$/.test(value);
  const at = destination.indexOf("@");
  const user = at < 0 ? "" : destination.slice(0, at);
  if (at >= 0 && !/^[a-z\d_][a-z\d_.-]{0,63}$/i.test(user)) return invalidTarget;
  // Keep unbracketed IPv6 whole. Only a bracketed IPv6 literal can carry a suffix port.
  const addressPart = destination.slice(at + 1);
  const bracket = /^\[([^\]]+)\](?::(\d{1,5}))?$/.exec(addressPart);
  const hostPort = /^([^:]+):(\d{1,5})$/.exec(addressPart);
  const address = bracket?.[1] ?? hostPort?.[1] ?? addressPart;
  const portText = bracket?.[2] ?? hostPort?.[2];
  if ((addressPart.startsWith("[") && (!bracket || !address.includes(":"))) || (portText && command?.[1])) return invalidTarget;
  const explicitPort = portText ?? command?.[1];
  const port = Number(explicitPort ?? 22);
  if (port < 1 || port > 65535) return invalidTarget;
  const target: QuickSshTarget = { user, address, port, ...(!explicitPort && { useConfigPort: true }) };
  // A bare known alias keeps its saved settings. With explicit options, pass
  // those fields and the alias itself to OpenSSH so config still supplies the rest.
  const configAliases = available.filter(host => host.sshAlias?.toLowerCase() === address.toLowerCase());
  if (configAliases.length) {
    if (!user && !explicitPort) return existing(configAliases)!;
    return /^[a-z\d_][a-z\d_.-]*$/i.test(address) ? { kind: "temporary", target } : invalidTarget;
  }
  const namedHost = existing(available.filter(host =>
    host.name.toLowerCase() === address.toLowerCase()
    && (!user || host.user === user)
    && (!explicitPort || host.port === port)));
  if (namedHost) return namedHost;
  const key = addressKey(address);
  if (!key) return structured ? invalidTarget : { kind: "search" };
  const endpoints = existing(available.filter(host => addressKey(host.address) === key
    && (!user || host.user === user) && (!(user || explicitPort) || host.port === port)));
  if (endpoints) return endpoints;
  return structured ? { kind: "temporary", target } : { kind: "search" };
}
