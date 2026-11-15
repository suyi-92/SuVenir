export interface SftpPhaseProgress {
  stage: "baseline" | "preflight" | "prefixCopy" | "verify" | "sourceRecheck" | "saving" | "publishing";
  role: "source" | "completedTarget" | "oldPrefix" | "temporary" | "metadata";
  path: string | null;
  done: number;
  total: number | null;
  checksDone: number | null;
  checksTotal: number | null;
}
const counter = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
export function validSftpPhaseProgress(value: unknown): value is SftpPhaseProgress | null {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const progress = value as SftpPhaseProgress;
  return ["baseline", "preflight", "prefixCopy", "verify", "sourceRecheck", "saving", "publishing"].includes(progress.stage) &&
    ["source", "completedTarget", "oldPrefix", "temporary", "metadata"].includes(progress.role) &&
    (progress.path === null || typeof progress.path === "string") && counter(progress.done) &&
    (progress.total === null || counter(progress.total) && progress.done <= progress.total) &&
    (progress.checksDone === null || counter(progress.checksDone)) &&
    (progress.checksTotal === null || counter(progress.checksTotal) && (progress.checksDone === null || progress.checksDone <= progress.checksTotal));
}
export function sameSftpPhaseProgress(left: SftpPhaseProgress | null, right: SftpPhaseProgress | null): boolean {
  return left === right || !!left && !!right && (["stage", "role", "path", "done", "total", "checksDone", "checksTotal"] as const).every(key => left[key] === right[key]);
}
export function sftpPhaseLabel(progress: SftpPhaseProgress): string {
  if (progress.stage === "preflight") return ({ source: "完整校验源文件", completedTarget: "完整校验已完成目标", oldPrefix: "校验可信旧前缀", temporary: "校验临时文件", metadata: "检查目录与文件资格" })[progress.role];
  return { baseline: "完整读取并建立源基线", prefixCopy: "复制并核实旧前缀", verify: "完整回读新临时文件", sourceRecheck: "发布前重新核实源文件", saving: "保存恢复资料", publishing: "确认发布结果" }[progress.stage];
}
export function sftpPhaseSummary(progress: SftpPhaseProgress, paused = false): string {
  const label = sftpPhaseLabel(progress);
  const position = progress.stage === "saving" || progress.stage === "publishing" ? "等待结果" :
    `${progress.done.toLocaleString("zh-CN")} / ${progress.total === null ? "未知" : progress.total.toLocaleString("zh-CN")} 字节`;
  return `${paused ? "已暂停 · 阶段：" : "正在"}${label} · ${position}${progress.checksDone === null ? "" : ` · 已检查 ${progress.checksDone} / ${progress.checksTotal ?? "未知"} 项`}`;
}
