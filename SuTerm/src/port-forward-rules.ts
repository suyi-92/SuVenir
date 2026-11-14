export interface ForwardSpec { localPort: number; target: string; targetPort: number }
export interface ForwardRule extends ForwardSpec { id: string; name: string; hostId: string }
export function validForwardTarget(target: string): boolean {
  if (!/^[\x00-\x7f]*$/u.test(target)) return false;
  if (target.includes(":")) {
    try { return !/[\s\[\]%/\\]/u.test(target) && new URL(`http://[${target}]/`).hostname.startsWith("["); }
    catch { return false; }
  }
  return target.length > 0 && target.length <= 253 && target.replace(/\.$/u, "").split(".")
    .every(part => part.length > 0 && part.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/iu.test(part));
}
export function isForwardRule(value: unknown): value is ForwardRule {
  if (!value || typeof value !== "object") return false;
  const rule = value as ForwardRule;
  return [rule.id, rule.name, rule.hostId].every(text => typeof text === "string" && text.trim().length > 0 && text.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(text))
    && [rule.localPort, rule.targetPort].every(port => Number.isInteger(port) && port > 0 && port <= 65535)
    && typeof rule.target === "string" && validForwardTarget(rule.target);
}
