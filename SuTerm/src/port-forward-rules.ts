export type ForwardKind = "local" | "remote" | "dynamic";
export type ForwardSpec =
  | { kind: "local" | "remote"; localPort: number; target: string; targetPort: number }
  | { kind: "dynamic"; localPort: number; target: ""; targetPort: 0 };
export type ForwardRule = ForwardSpec & { id: string; name: string; hostId: string; autoStart: boolean; autoReconnect: boolean };
export function validForwardTarget(target: string): boolean {
  if (!/^[\x00-\x7f]*$/u.test(target)) return false;
  if (target.includes(":")) {
    try { return !/[\s\[\]%/\\]/u.test(target) && new URL(`http://[${target}]/`).hostname.startsWith("["); }
    catch { return false; }
  }
  return target.length > 0 && target.length <= 253 && target.replace(/\.$/u, "").split(".")
    .every(part => part.length > 0 && part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu.test(part));
}
export function isLegacyForwardRule(value: unknown): value is Omit<ForwardRule, "kind" | "autoStart" | "autoReconnect"> {
  if (!value || typeof value !== "object") return false;
  const rule = value as ForwardRule;
  return [rule.id, rule.name, rule.hostId].every(text => typeof text === "string" && text.trim().length > 0 && text.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(text))
    && [rule.localPort, rule.targetPort].every(port => Number.isInteger(port) && port > 0 && port <= 65535)
    && typeof rule.target === "string" && validForwardTarget(rule.target);
}
export function isForwardRule(value: unknown): value is ForwardRule {
  if (!value || typeof value !== "object") return false;
  const rule = value as ForwardRule;
  const identity = [rule.id, rule.name, rule.hostId].every(text => typeof text === "string" && text.trim().length > 0 && text.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(text));
  const listen = Number.isInteger(rule.localPort) && rule.localPort <= 65535 && rule.localPort >= (rule.kind === "remote" ? 0 : 1);
  const endpoint = rule.kind === "dynamic" ? rule.target === "" && rule.targetPort === 0
    : (rule.kind === "local" || rule.kind === "remote") && typeof rule.target === "string" && validForwardTarget(rule.target)
      && Number.isInteger(rule.targetPort) && rule.targetPort > 0 && rule.targetPort <= 65535;
  return identity && listen && endpoint && typeof rule.autoStart === "boolean" && typeof rule.autoReconnect === "boolean";
}
export function forwardRoute(rule: ForwardSpec, allocatedPort?: number): string {
  const endpoint = `127.0.0.1:${allocatedPort ?? (rule.localPort || "服务端分配")}`;
  if (rule.kind === "dynamic") return `本机 ${endpoint} · SOCKS4/5 CONNECT`;
  const target = `${rule.target.includes(":") ? `[${rule.target}]` : rule.target}:${rule.targetPort}`;
  return rule.kind === "remote" ? `远端 ${endpoint} → 本机侧 ${target}` : `本机 ${endpoint} → 远端侧 ${target}`;
}
