import { sshRouteKey, type Host } from "./hosts.ts";
import type { ToolEvent, ToolJobManager } from "./tool-runtime";

const outputLimit = 48 * 1024;
const listenerLimit = 128;

export interface LinuxListener {
  endpoint: string;
  target: string | null;
  port: number;
  processes: string[];
  unavailable?: string;
}

export interface ListenerDiscoveryTarget {
  host: Host;
  commonKeyPath: string | null;
  configRevision?: string;
  fingerprint: string;
}

export interface ListenerDiscovery {
  listeners: LinuxListener[];
  limited: boolean;
  securityContext: string;
}

export function listenerDiscoveryTarget(host: Host, commonKeyPath: string | null, configRevision?: string): ListenerDiscoveryTarget {
  const auth = host.auth ?? "default";
  const revision = auth === "default" ? host.targetRevision ?? configRevision : undefined;
  const key = auth === "common" ? commonKeyPath : null;
  const fingerprint = JSON.stringify([host.id, host.address, host.port, host.user, host.sshAlias,
    host.configTarget, !!host.useConfigPort, !!host.useConfigUser, auth, host.keyPath, sshRouteKey(host), key, revision]);
  return { host: { ...host }, commonKeyPath: key, configRevision: revision, fingerprint };
}

function marker(id: string): string {
  if (!/^[a-z0-9-]{1,64}$/iu.test(id)) throw new Error("监听发现标识无效。");
  return `SUTERM_LISTENERS_V1_${id}`;
}

/** The SSH account reads its own Linux TCP listener table without privilege escalation. */
export function linuxListenersCommand(id: string): string {
  const script = String.raw`export LC_ALL=C
mark() { printf '%s\t%s\n' '${marker(id)}' "$1"; }
mark begin
if [ "$(uname -s 2>/dev/null)" != 'Linux' ]; then
  mark linux-required
  exit 0
fi
found=no
if command -v ss >/dev/null 2>&1; then
  found=yes
  mark ss4
  ss -4 -H -l -t -n -p
  ipv4=$?
  mark ss6
  ss -6 -H -l -t -n -p
  ipv6=$?
  if [ "$ipv4" -eq 0 ] && [ "$ipv6" -eq 0 ]; then mark end; exit 0; fi
fi
if command -v netstat >/dev/null 2>&1; then
  found=yes
  mark netstat
  if netstat -W -lntp 2>/dev/null; then mark end; exit 0; fi
  mark netstat
  if netstat -lntp; then mark end; exit 0; fi
fi
if [ "$found" = yes ]; then mark command-failed; else mark missing; fi`;
  return `sh -c '${script.replaceAll("'", "'\\''")}'`;
}

function parseEndpoint(value: string, family: 4 | 6): Omit<LinuxListener, "processes"> | null {
  const split = value.lastIndexOf(":");
  if (split < 1) return null;
  let address = value.slice(0, split);
  const portText = value.slice(split + 1);
  if (!/^[1-9]\d{0,4}$/u.test(portText) || Number(portText) > 65535) return null;
  const port = Number(portText);
  if (family === 6 && address.startsWith("[") && address.endsWith("]")) address = address.slice(1, -1);
  const parts = address.split("%");
  if (parts.length > 2) return null;
  const [rawIp, zone] = parts;
  if (zone !== undefined && !/^[a-z0-9_.:@-]{1,32}$/iu.test(zone)) return null;
  const ip = rawIp === "*" ? family === 4 ? "0.0.0.0" : "::" : rawIp;
  if (family === 4) {
    const octets = ip.split(".");
    if (octets.length !== 4 || octets.some(part => !/^(?:0|[1-9]\d{0,2})$/u.test(part) || Number(part) > 255)) return null;
    const firstOctet = Number(octets[0]);
    const unsupported = zone !== undefined || firstOctet >= 224 && firstOctet <= 239 || ip === "255.255.255.255";
    return { endpoint: `${ip}${zone ? `%${zone}` : ""}:${port}`, port, target: unsupported ? null : ip === "0.0.0.0" ? "127.0.0.1" : ip,
      ...(unsupported && { unavailable: "此地址无法作为 TCP 转发目标。" }) };
  }
  if (!ip.includes(":") || !/^[0-9a-f:.]{2,45}$/iu.test(ip)) return null;
  let normalized: string;
  try { normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1); }
  catch { return null; }
  const unsupported = zone !== undefined || /^(?:fe[89ab][0-9a-f]|ff[0-9a-f]{2}):/u.test(normalized);
  return { endpoint: `[${normalized}${zone ? `%${zone}` : ""}]:${port}`, port,
    target: unsupported ? null : normalized === "::" ? "::1" : normalized,
    ...(unsupported && { unavailable: "此 IPv6 地址需要接口范围或无法作为 TCP 转发目标。" }) };
}

export function parseLinuxListeners(stdout: string, id: string): Omit<ListenerDiscovery, "securityContext"> {
  if (stdout.length > outputLimit) throw new Error("监听输出超过读取上限，请通过终端核对监听端口。");
  const tag = `${marker(id)}\t`;
  const listeners = new Map<string, LinuxListener>();
  const loopbacks = new Set<string>();
  let stage: "waiting" | "begin" | "ss4" | "ss6" | "netstat" | "end" = "waiting";
  let invalid = false;
  let limited = false;
  const invalidFrame = () => new Error("未收到完整的 Linux 监听端口列表，请重新刷新。");
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith(tag)) {
      const control = line.slice(tag.length);
      if (control === "begin" && stage === "waiting") stage = "begin";
      else if (control === "ss4" && stage === "begin") stage = "ss4";
      else if (control === "ss6" && stage === "ss4") stage = "ss6";
      else if (control === "netstat" && (stage === "begin" || stage === "ss6" || stage === "netstat")) {
        stage = "netstat";
        listeners.clear();
        loopbacks.clear();
        invalid = limited = false;
      } else if (control === "end" && (stage === "ss6" || stage === "netstat")) stage = "end";
      else if (control === "linux-required" && stage === "begin") throw new Error("监听发现需要 Linux 主机。");
      else if (control === "missing" && stage === "begin") throw new Error("远端缺少 ss 和 netstat。安装 iproute2 或 net-tools 后刷新。");
      else if (control === "command-failed" && stage !== "waiting" && stage !== "end") throw new Error("远端监听查询失败。请在该主机终端检查 ss 或 netstat 是否可用。");
      else throw invalidFrame();
      continue;
    }
    if (stage !== "ss4" && stage !== "ss6" && stage !== "netstat" || !line.trim()) continue;
    const fields = line.trim().split(/\s+/u, 8);
    let family: 4 | 6;
    let endpoint: string;
    let processes: string[];
    if (stage === "netstat") {
      if (/^\s*(?:Active Internet connections |Proto\s)/u.test(line)) continue;
      if (!/^(?:tcp6?|tcp[46])$/u.test(fields[0]) || fields[5] !== "LISTEN") { invalid = true; continue; }
      family = fields[0] === "tcp6" || fields[3]?.split(":").length > 2 ? 6 : 4;
      endpoint = fields[3];
      const process = /^\d+\/([\w.+:@-]{1,48})$/u.exec(fields[6] ?? "")?.[1];
      processes = process ? [process] : [];
    } else {
      const offset = fields[0] === "tcp" ? 1 : 0;
      if (fields[offset] !== "LISTEN" || !fields[offset + 3]) { invalid = true; continue; }
      family = stage === "ss4" ? 4 : 6;
      endpoint = fields[offset + 3];
      processes = [...new Set([...line.matchAll(/\("([\w.+:@-]{1,48})",pid=\d+/gu)].map(match => match[1]))].slice(0, 3);
    }
    const parsed = parseEndpoint(endpoint, family);
    if (!parsed) { invalid = true; continue; }
    if (parsed.endpoint === `127.0.0.1:${parsed.port}` || parsed.endpoint === `[::1]:${parsed.port}`) loopbacks.add(parsed.endpoint);
    const existing = listeners.get(parsed.endpoint);
    if (existing) existing.processes = [...new Set([...existing.processes, ...processes])].slice(0, 3);
    else if (listeners.size < listenerLimit) listeners.set(parsed.endpoint, { ...parsed, processes });
    else limited = true;
  }
  if (stage !== "end" || invalid) throw invalidFrame();
  const rows = [...listeners.values()].sort((a, b) => a.port - b.port || a.endpoint.localeCompare(b.endpoint));
  for (const listener of rows) {
    const wildcardOverlap = listener.endpoint === `0.0.0.0:${listener.port}` && loopbacks.has(`127.0.0.1:${listener.port}`)
      || listener.endpoint === `[::]:${listener.port}` && loopbacks.has(`[::1]:${listener.port}`);
    if (wildcardOverlap) {
      listener.target = null;
      listener.unavailable = "对应回环地址还有单独的监听，请选择具体地址。";
    }
  }
  return { listeners: rows, limited };
}

export function discoverLinuxListeners(tools: Pick<ToolJobManager, "startExec" | "cancel">,
  target: ListenerDiscoveryTarget, id: string, signal: AbortSignal): Promise<ListenerDiscovery> {
  return new Promise((resolve, reject) => {
    const decoder = new TextDecoder();
    let stdout = "";
    let bytes = 0;
    let securityContext = "";
    let done = false;
    const finish = () => { done = true; signal.removeEventListener("abort", cancel); };
    const cancel = () => { finish(); tools.cancel(id); reject(new Error("已取消监听刷新。")); };
    const receive = (event: ToolEvent) => {
      if (done) return;
      if (event.type === "transport") securityContext = event.securityContext ?? "";
      if (event.type === "output") {
        bytes += event.data.length;
        if (bytes > outputLimit) {
          finish();
          tools.cancel(id);
          reject(new Error("监听输出超过读取上限，请通过终端核对监听端口。"));
        } else if (event.stream === "stdout") stdout += decoder.decode(new Uint8Array(event.data), { stream: true });
      }
      if (event.type !== "finished") return;
      finish();
      if (event.reason !== "completed" || event.exitCode !== 0) {
        reject(new Error(event.reason === "completed" ? `监听查询未完成（退出码 ${event.exitCode ?? "未知"}）。` : event.message));
        return;
      }
      try {
        const result = parseLinuxListeners(stdout + decoder.decode(), id);
        if (!securityContext) throw new Error("无法核实本次 SSH 连接的安全上下文，请重新刷新。");
        resolve({ ...result, securityContext });
      } catch (error) { reject(error); }
    };
    if (signal.aborted) { cancel(); return; }
    signal.addEventListener("abort", cancel, { once: true });
    try {
      tools.startExec(target.host, target.commonKeyPath, { id, owner: "forward-discovery", label: "发现远端监听端口",
        command: linuxListenersCommand(id), timeoutMs: 45_000, expectedConfigRevision: target.configRevision, onEvent: receive });
    } catch (error) { finish(); reject(error); }
  });
}
