export interface SshHostKeyConflict {
  /** Bare IP or hostname extracted from OpenSSH's offending-host diagnostic, if present. */
  target: string | null;
  /** Short `known_hosts:<line>` reference when OpenSSH reported an offending record. */
  location: string | null;
  /**Concise Chinese status summary suitable for single-line connection status bars. */
  summary: string;
}

function normalizeOffendingTarget(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const bracketEnd = trimmed.indexOf("]");
    if (bracketEnd > 1) {
      const inner = trimmed.slice(1, bracketEnd).trim();
      return inner || null;
    }
  }
  return trimmed;
}

function formatKnownHostsLocation(rawPath: string, line: string): string {
  const normalized = rawPath.trim().replace(/\\+/gu, "/");
  const base = normalized.slice(normalized.lastIndexOf("/") + 1) || "known_hosts";
  return `${base}:${line}`;
}

export function parseSshHostKeyConflict(message: string | undefined | null): SshHostKeyConflict | null {
  if (!message) return null;
  const changed = /REMOTE HOST IDENTIFICATION HAS CHANGED/iu.test(message)
    || /Host key for\s+\S+\s+has changed/iu.test(message)
    || /Offending\s+\S+\s+key\s+in\s+\S+:\d+/iu.test(message);
  const failed = /Host key verification failed/iu.test(message);
  if (!changed && !failed) return null;

  const hostMatch = message.match(/Host key for\s+(\S+)\s+has changed/iu);
  const offendingMatch = message.match(/Offending\s+\S+\s+key\s+in\s+([^\s:]+(?::[\\/][^\s:]+)?):(\d+)/iu);
  const target = hostMatch ? normalizeOffendingTarget(hostMatch[1]) : null;
  const location = offendingMatch ? formatKnownHostsLocation(offendingMatch[1], offendingMatch[2]) : null;

  if (changed) {
    const detail = location ? `（${location} 指纹冲突）` : "";
    return {
      target,
      location,
      summary: `远端主机密钥已变更${detail}，请核实后清除旧指纹再重连`,
    };
  }

  return {
    target,
    location,
    summary: "主机密钥校验未通过，请核实远端主机指纹后再重连",
  };
}
