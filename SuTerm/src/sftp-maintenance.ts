export interface SftpMaintenanceSummary {
  id: string; kind: string; remote: string; roots: string[]; localLabel: string | null;
  total: number; counts: Record<string, number>; issues: string[]; state: string; completed: number; uncertain: boolean;
  target: { hostId: string | null; label: string; address: string; port: number; user: string; sshAlias: string | null; configRevision?: string | null };
  rootCount?: number; issueCount?: number; removable: boolean; cleanupPending: boolean;
}
export interface SftpMaintenancePlansPage { plans: SftpMaintenanceSummary[]; issues: string[]; cursor: number; next: number | null }
export interface SftpMaintenanceResult { state: string; message: string; temporary: string | null }
export interface SftpMaintenanceEntry {
  index: number; path: string; action: string;
  source: { kind: string; size: number | null; sha: string | null } | null;
  destination: { kind: string; size: number | null; sha: string | null } | null;
  result: SftpMaintenanceResult;
}
export interface SftpMaintenancePage { plan: SftpMaintenanceSummary; cursor: number; entries: SftpMaintenanceEntry[]; next: number | null }
export interface SftpModeResult { path: string; result: { state: string; permissions?: number | null; requested?: number; message?: string } }

export function sftpMode(mode: string): number | null { return /^[0-7]{3,4}$/u.test(mode) ? Number.parseInt(mode, 8) : null; }
export function sftpModeText(mode: number): string { return (mode & 0o7777).toString(8).padStart(4, "0"); }
export const sftpModeBits = [
  { label: "所有者读取", bit: 0o400 }, { label: "所有者写入", bit: 0o200 }, { label: "所有者执行", bit: 0o100 },
  { label: "组读取", bit: 0o040 }, { label: "组写入", bit: 0o020 }, { label: "组执行", bit: 0o010 },
  { label: "其他人读取", bit: 0o004 }, { label: "其他人写入", bit: 0o002 }, { label: "其他人执行", bit: 0o001 },
  { label: "setuid", bit: 0o4000 }, { label: "setgid", bit: 0o2000 }, { label: "sticky", bit: 0o1000 },
] as const;
export const sftpMaintenanceActions: Record<string, string> = { new: "新增", update: "更新", same: "相同", conflict: "类型冲突", extra: "目标多余项", unknown: "无法核实", delete: "删除" };
export const sftpMaintenanceStates: Record<string, string> = { preview: "待确认", preparing: "计划封存待完成", running: "执行中", pending: "待执行", intent: "派发意图已记录，结果待核实", completed: "已完成", partial: "部分失败", cancelled: "已取消", uncertain: "结果待核实", failed: "失败", cleanupPending: "本地材料清理待完成" };
