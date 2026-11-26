import type { Host } from "./hosts";

export type SessionSource = "saved-ssh" | "temporary-ssh" | "local-powershell";

export const localSshShells = ["powerShell7", "windowsPowerShell", "cmd", "gitBash"] as const;
export type DetectedLocalSshShell = typeof localSshShells[number];
export type LocalSshShell = DetectedLocalSshShell | "powerShell";
export const localSshShellLabels: Record<LocalSshShell, string> = {
  powerShell: "PowerShell", windowsPowerShell: "Windows PowerShell", powerShell7: "PowerShell 7", cmd: "CMD", gitBash: "Git Bash",
};

export function formatLocalShellVersionLabel(shell: LocalSshShell, version?: string): string {
  const base = localSshShellLabels[shell];
  const trimmed = version?.trim();
  if (!trimmed) return base;
  if (shell === "powerShell7" || shell === "windowsPowerShell" || shell === "powerShell") {
    return `${base} (${trimmed})`;
  }
  return base;
}

export function isLocalSshShell(value: unknown): value is LocalSshShell {
  return value === "powerShell" || localSshShells.some(shell => shell === value);
}

// A local pane shares presentation fields with the terminal UI. It has no SSH
// destination and its native start request carries only the pane ID and size.
export function localShellDisplay(shell?: LocalSshShell): Host {
  return {
    id: `local:${(shell ?? "powerShell").toLowerCase()}`, name: `本地 ${localSshShellLabels[shell ?? "powerShell"]}`,
    address: "", user: "", port: 0, group: "", note: "",
  };
}

export function sameQuickTarget(host: Host, input: Pick<Host, "address" | "port" | "user" | "useConfigPort">): boolean {
  return host.user === input.user && host.address === input.address && host.port === input.port
    && host.useConfigPort === input.useConfigPort;
}

export function terminalEndpoint(host: Host, effective?: Record<string, string[]>) {
  const user = host.user && !host.useConfigUser ? host.user : effective?.user?.[0];
  const resolved = Number(effective?.port?.[0]);
  const port = host.useConfigPort ? (Number.isInteger(resolved) && resolved > 0 && resolved <= 65535 ? resolved : undefined) : host.port;
  const address = effective?.hostname?.[0] || host.address;
  const literal = address.includes(":") ? `[${address}]` : address;
  return { address, user, port, label: `${user ? user + "@" : ""}${literal}${port ? ":" + port : ""}` };
}

export function temporarySaveTarget(host: Host, effective?: Record<string, string[]>): Pick<Host, "address" | "user" | "port"> | null {
  const { address, user, port } = terminalEndpoint(host, effective);
  return user && port ? { address, user, port } : null;
}

export function availableSshAlias(address: string, aliases: readonly string[]): string {
  const stem = address.replace(/[^a-z0-9._-]+/gi, "-").replace(/^-+|-+$/g, "").slice(0, 238) || "host";
  const used = new Set(aliases.map(alias => alias.toLowerCase()));
  let candidate = stem;
  for (let suffix = 2; used.has(candidate.toLowerCase()); suffix++) candidate = `${stem}-${suffix}`;
  return candidate;
}
