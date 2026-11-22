export type SubagentRole =
  | "host_inspector"
  | "knowledge_researcher"
  | "command_architect"
  | "mcp_specialist";

export type AssistantAgentRole = "supervisor" | SubagentRole;

export type SubagentTaskStatus =
  | "running"
  | "waiting_approval"
  | "completed"
  | "failed"
  | "cancelled";

export interface SubagentTaskItem {
  taskId: string;
  title: string;
  role: SubagentRole;
  objective: string;
  hostId?: string;
  hostName?: string;
  status: SubagentTaskStatus;
  attempts: number;
  toolSteps: string[];
  livePreview: string;
  resultSummary: string;
  error?: string;
}

export interface SubagentBoardState {
  planSummary: string;
  tasks: SubagentTaskItem[];
}

export type StoredSubagentTaskStatus = "completed" | "failed" | "cancelled";

export interface AssistantStoredSubagentTask {
  taskId: string;
  title: string;
  role: SubagentRole;
  hostId?: string;
  hostName?: string;
  status: StoredSubagentTaskStatus;
  attempts: number;
  toolSteps: string[];
  resultSummary: string;
  error?: string;
}

export interface AssistantStoredSubagentBoard {
  planSummary: string;
  tasks: AssistantStoredSubagentTask[];
}

export interface ParsedSubagentSpec {
  taskId: string;
  title: string;
  role: SubagentRole;
  objective: string;
  hostId?: string;
}

export const maxTasksPerDispatch = 4;
export const maxTotalBoardTasks = 8;
export const maxSubagentRounds = 4;
export const maxSubagentAttempts = 2;

export const subagentRoleLabels: Record<SubagentRole, string> = {
  host_inspector: "主机巡检员",
  knowledge_researcher: "知识研究员",
  command_architect: "方案架构师",
  mcp_specialist: "MCP 专员",
};

const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/gu;
const singleLineControls = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu;

function cleanLine(text: string, maxChars: number): string {
  const cleaned = text.replace(singleLineControls, " ").replace(/\s+/gu, " ").trim();
  const chars = Array.from(cleaned);
  return chars.length <= maxChars ? cleaned : chars.slice(0, maxChars).join("").trimEnd();
}

function cleanMultiline(text: string, maxChars: number): string {
  const cleaned = text.replace(/\r\n?/gu, "\n").replace(controls, "").trim();
  const chars = Array.from(cleaned);
  return chars.length <= maxChars ? cleaned : `${chars.slice(0, maxChars).join("").trimEnd()}…`;
}

export function isSubagentRole(value: unknown): value is SubagentRole {
  return (
    value === "host_inspector"
    || value === "knowledge_researcher"
    || value === "command_architect"
    || value === "mcp_specialist"
  );
}

const subagentAllowedBuiltInTools: Record<SubagentRole, ReadonlySet<string>> = {
  host_inspector: new Set([
    "list_ssh_hosts",
    "get_workbench_status",
    "read_active_terminal_output",
    "read_sftp_file",
    "run_ssh_diagnostic",
  ]),
  knowledge_researcher: new Set([
    "search_knowledge_base",
    "read_knowledge_document",
    "search_saved_commands",
  ]),
  command_architect: new Set([
    "search_saved_commands",
    "search_knowledge_base",
    "get_workbench_status",
  ]),
  mcp_specialist: new Set([
    "list_ssh_hosts",
    "get_workbench_status",
  ]),
};

export function isToolAllowedForSubagent(role: SubagentRole, toolName: string): boolean {
  if (
    toolName === "dispatch_subagents"
    || toolName === "retry_subagent_task"
    || toolName === "connect_ssh_host"
  ) {
    return false;
  }
  if (role === "mcp_specialist" && /^mcp__[0-9a-f]{8}__/u.test(toolName)) {
    return true;
  }
  return subagentAllowedBuiltInTools[role].has(toolName);
}

function sanitizeTaskId(raw: unknown, fallbackIndex: number, usedIds: Set<string>): string {
  const candidate = typeof raw === "string"
    ? raw.trim().replace(/[^A-Za-z0-9_-]/gu, "-").replace(/-+/gu, "-").replace(/^-|-$/gu, "").slice(0, 32)
    : "";
  const base = candidate || `sub-${fallbackIndex}`;
  if (!usedIds.has(base)) {
    usedIds.add(base);
    return base;
  }
  let suffix = 2;
  while (usedIds.has(`${base}-${suffix}`)) {
    suffix++;
  }
  const unique = `${base}-${suffix}`;
  usedIds.add(unique);
  return unique;
}

export function parseDispatchSubagentsInput(
  rawArguments: string,
  existingBoard: SubagentBoardState | null,
):
  | { ok: true; planSummary: string; tasks: ParsedSubagentSpec[] }
  | { ok: false; error: string } {
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(rawArguments || "{}");
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      return { ok: false, error: "dispatch_subagents 参数必须为 JSON 对象。" };
    }
    parsed = val as Record<string, unknown>;
  } catch {
    return { ok: false, error: "dispatch_subagents 参数不是合法的 JSON。" };
  }

  if (!Array.isArray(parsed.tasks) || parsed.tasks.length === 0) {
    return { ok: false, error: "tasks 至少需要包含 1 个子任务。" };
  }
  if (parsed.tasks.length > maxTasksPerDispatch) {
    return { ok: false, error: `单次并行派发最多支持 ${maxTasksPerDispatch} 个子任务。` };
  }
  const existingCount = existingBoard?.tasks.length ?? 0;
  if (existingCount + parsed.tasks.length > maxTotalBoardTasks) {
    return { ok: false, error: `单轮对话累计子任务数量不能超过 ${maxTotalBoardTasks} 个。` };
  }

  const usedIds = new Set<string>((existingBoard?.tasks ?? []).map(item => item.taskId));
  const planSummary = typeof parsed.planSummary === "string"
    ? cleanLine(parsed.planSummary, 160)
    : (existingBoard?.planSummary ?? "");

  const specs: ParsedSubagentSpec[] = [];
  for (let i = 0; i < parsed.tasks.length; i++) {
    const rawItem = parsed.tasks[i];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
      return { ok: false, error: `第 ${i + 1} 个子任务格式无效。` };
    }
    const item = rawItem as Record<string, unknown>;
    if (!isSubagentRole(item.role)) {
      return {
        ok: false,
        error: `第 ${i + 1} 个子任务角色无效（需为 host_inspector、knowledge_researcher、command_architect 或 mcp_specialist）。`,
      };
    }
    const title = typeof item.title === "string" ? cleanLine(item.title, 80) : "";
    const objective = typeof item.objective === "string" ? cleanMultiline(item.objective, 2_000) : "";
    if (!title || !objective) {
      return { ok: false, error: `第 ${i + 1} 个子任务必须提供非空的 title 与 objective。` };
    }
    const hostId = typeof item.hostId === "string" ? cleanLine(item.hostId, 128) : "";
    const taskId = sanitizeTaskId(item.taskId, existingCount + i + 1, usedIds);
    specs.push({
      taskId,
      title,
      role: item.role,
      objective,
      ...(hostId ? { hostId } : {}),
    });
  }

  return { ok: true, planSummary, tasks: specs };
}

export function parseRetrySubagentInput(
  rawArguments: string,
  board: SubagentBoardState | null,
):
  | { ok: true; taskId: string; revisedObjective?: string; fallbackRole?: SubagentRole }
  | { ok: false; error: string } {
  if (!board || board.tasks.length === 0) {
    return { ok: false, error: "当前共享任务看板尚无已派发的子任务。" };
  }
  let parsed: Record<string, unknown>;
  try {
    const val = JSON.parse(rawArguments || "{}");
    if (!val || typeof val !== "object" || Array.isArray(val)) {
      return { ok: false, error: "retry_subagent_task 参数必须为 JSON 对象。" };
    }
    parsed = val as Record<string, unknown>;
  } catch {
    return { ok: false, error: "retry_subagent_task 参数不是合法的 JSON。" };
  }

  const taskId = typeof parsed.taskId === "string" ? cleanLine(parsed.taskId, 64) : "";
  if (!taskId) {
    return { ok: false, error: "缺少待重试的子任务 taskId。" };
  }
  const target = board.tasks.find(item => item.taskId === taskId);
  if (!target) {
    return { ok: false, error: `未在共享任务看板中找到子任务“${taskId}”。` };
  }
  if (target.status !== "failed") {
    return { ok: false, error: `子任务“${taskId}”当前状态为 ${target.status}，仅失败任务需要恢复重试。` };
  }
  if (target.attempts >= maxSubagentAttempts) {
    return { ok: false, error: `子任务“${taskId}”已达到最大尝试次数（${maxSubagentAttempts} 次），请直接降级汇总。` };
  }
  let fallbackRole: SubagentRole | undefined;
  if (parsed.fallbackRole !== undefined) {
    if (!isSubagentRole(parsed.fallbackRole)) {
      return { ok: false, error: "fallbackRole 角色无效。" };
    }
    fallbackRole = parsed.fallbackRole;
  }
  const revisedObjective = typeof parsed.revisedObjective === "string"
    ? cleanMultiline(parsed.revisedObjective, 2_000)
    : "";

  return {
    ok: true,
    taskId,
    ...(revisedObjective ? { revisedObjective } : {}),
    ...(fallbackRole ? { fallbackRole } : {}),
  };
}

export function buildSubagentPrompt(
  task: SubagentTaskItem,
  board: SubagentBoardState,
  sessionInfoText = "",
): string {
  const sections: string[] = [
    `子智能体角色：${subagentRoleLabels[task.role]}（${task.role}）`,
    `子任务标识：${task.taskId}`,
    `子任务标题：${task.title}`,
  ];
  if (task.hostId) {
    sections.push(`指定目标主机：${task.hostName ? `${task.hostName}（hostId: ${task.hostId}）` : task.hostId}`);
  }
  if (task.attempts > 1) {
    sections.push(
      `失败恢复说明：当前为第 ${task.attempts} 次执行${task.error ? `（上次失败原因：${cleanLine(task.error, 200)}）` : ""}，请按最新任务目标稳妥完成汇报。`,
    );
  }
  sections.push(`执行目标与要求：\n${task.objective}`);

  const cleanSession = cleanLine(sessionInfoText, 320);
  if (cleanSession) {
    sections.push(`当前工作台终端会话信息：\n${cleanSession}`);
  }

  const completedPeers = board.tasks.filter(
    peer => peer.taskId !== task.taskId && peer.status === "completed" && peer.resultSummary.trim(),
  );
  if (completedPeers.length > 0) {
    const peerBlocks: string[] = [];
    let totalChars = 0;
    for (const peer of completedPeers) {
      const excerpt = cleanMultiline(peer.resultSummary, 600);
      const entry = `- [${peer.taskId}] ${subagentRoleLabels[peer.role]}《${peer.title}》：\n${excerpt}`;
      if (totalChars + entry.length > 2_400) break;
      peerBlocks.push(entry);
      totalChars += entry.length;
    }
    if (peerBlocks.length > 0) {
      sections.push(`共享任务看板已完成同伴结论（供协同参考，无需重复执行）：\n${peerBlocks.join("\n\n")}`);
    }
  }

  return sections.join("\n\n");
}

export function summarizeSubagentBoardResult(
  board: SubagentBoardState,
  batchTaskIds?: readonly string[],
) {
  const completedCount = board.tasks.filter(t => t.status === "completed").length;
  const failedCount = board.tasks.filter(t => t.status === "failed").length;
  const cancelledCount = board.tasks.filter(t => t.status === "cancelled").length;
  const recoveredCount = board.tasks.filter(t => t.status === "completed" && t.attempts > 1).length;

  return {
    ok: true,
    planSummary: board.planSummary || undefined,
    totalTasks: board.tasks.length,
    completedCount,
    failedCount,
    cancelledCount,
    recoveredCount,
    ...(batchTaskIds?.length ? { batchTaskIds: [...batchTaskIds] } : {}),
    tasks: board.tasks.map(task => ({
      taskId: task.taskId,
      title: task.title,
      role: task.role,
      roleLabel: subagentRoleLabels[task.role],
      ...(task.hostName ? { hostName: task.hostName } : task.hostId ? { hostId: task.hostId } : {}),
      status: task.status,
      attempts: task.attempts,
      canRetry: task.status === "failed" && task.attempts < maxSubagentAttempts,
      toolSteps: task.toolSteps.slice(0, 6),
      ...(task.status === "completed"
        ? { findings: cleanMultiline(task.resultSummary, 2_200) }
        : {}),
      ...(task.error ? { error: cleanLine(task.error, 260) } : {}),
    })),
  };
}

export function formatMultiAgentAuditSummary(board: SubagentBoardState): string {
  const total = board.tasks.length;
  const completed = board.tasks.filter(t => t.status === "completed").length;
  const failed = board.tasks.filter(t => t.status === "failed").length;
  const recovered = board.tasks.filter(t => t.status === "completed" && t.attempts > 1).length;
  const notes: string[] = [];
  if (recovered > 0) notes.push(`含 ${recovered} 次失败恢复`);
  if (failed > 0) notes.push(`${failed} 项失败`);
  const suffix = notes.length > 0 ? `（${notes.join(" · ")}）` : "";
  return completed === total && total > 0
    ? `已完成多智能体协同：${completed}/${total} 项子任务完成${suffix}`
    : `多智能体协同结束：${completed}/${total} 项子任务完成${suffix}`;
}

function cleanStoredMultiline(text: string, maxChars: number): string {
  const cleaned = text.replace(/\r\n?/gu, "\n").replace(controls, "").trim();
  const chars = Array.from(cleaned);
  return chars.length <= maxChars ? cleaned : chars.slice(0, maxChars).join("").trimEnd();
}

export function toStoredSubagentBoard(
  board: SubagentBoardState | null | undefined,
): AssistantStoredSubagentBoard | undefined {
  if (!board || !Array.isArray(board.tasks) || board.tasks.length === 0) {
    return undefined;
  }
  const tasks: AssistantStoredSubagentTask[] = [];
  for (const rawTask of board.tasks.slice(0, maxTotalBoardTasks)) {
    if (!isSubagentRole(rawTask.role)) continue;
    const taskId = cleanLine(rawTask.taskId, 64);
    const title = cleanLine(rawTask.title, 80);
    if (!taskId || !title) continue;
    const status: StoredSubagentTaskStatus =
      rawTask.status === "completed" || rawTask.status === "failed"
        ? rawTask.status
        : "cancelled";
    const hostId = rawTask.hostId ? cleanLine(rawTask.hostId, 128) : "";
    const hostName = rawTask.hostName ? cleanLine(rawTask.hostName, 80) : "";
    const attempts = Math.min(maxSubagentAttempts, Math.max(1, Math.trunc(rawTask.attempts || 1)));
    const toolSteps = (rawTask.toolSteps ?? [])
      .map(step => cleanLine(step, 200))
      .filter(Boolean)
      .slice(0, 6);
    const resultSummary = cleanStoredMultiline(rawTask.resultSummary ?? "", 2_200);
    const error = rawTask.error ? cleanLine(rawTask.error, 260) : "";
    tasks.push({
      taskId,
      title,
      role: rawTask.role,
      ...(hostId ? { hostId } : {}),
      ...(hostName ? { hostName } : {}),
      status,
      attempts,
      toolSteps,
      resultSummary,
      ...(error ? { error } : {}),
    });
  }
  if (tasks.length === 0) return undefined;
  return {
    planSummary: cleanLine(board.planSummary ?? "", 160),
    tasks,
  };
}

export function restoreSubagentBoard(
  stored: AssistantStoredSubagentBoard | null | undefined,
): SubagentBoardState | undefined {
  if (!stored || !Array.isArray(stored.tasks) || stored.tasks.length === 0) {
    return undefined;
  }
  const tasks: SubagentTaskItem[] = [];
  for (const rawTask of stored.tasks.slice(0, maxTotalBoardTasks)) {
    if (!isSubagentRole(rawTask.role)) continue;
    const taskId = cleanLine(rawTask.taskId ?? "", 64);
    const title = cleanLine(rawTask.title ?? "", 80);
    if (!taskId || !title) continue;
    const rawStatus = rawTask.status as string;
    const status: StoredSubagentTaskStatus =
      rawStatus === "completed" || rawStatus === "failed"
        ? rawStatus
        : "cancelled";
    const hostId = rawTask.hostId ? cleanLine(rawTask.hostId, 128) : "";
    const hostName = rawTask.hostName ? cleanLine(rawTask.hostName, 80) : "";
    const attempts = Math.min(maxSubagentAttempts, Math.max(1, Math.trunc(rawTask.attempts || 1)));
    const toolSteps = Array.isArray(rawTask.toolSteps)
      ? rawTask.toolSteps.map(step => cleanLine(String(step), 200)).filter(Boolean).slice(0, 6)
      : [];
    const resultSummary = cleanStoredMultiline(rawTask.resultSummary ?? "", 2_200);
    const error = rawTask.error ? cleanLine(rawTask.error, 260) : "";
    tasks.push({
      taskId,
      title,
      role: rawTask.role,
      objective: "",
      ...(hostId ? { hostId } : {}),
      ...(hostName ? { hostName } : {}),
      status,
      attempts,
      toolSteps,
      livePreview: "",
      resultSummary,
      ...(error ? { error } : {}),
    });
  }
  if (tasks.length === 0) return undefined;
  return {
    planSummary: cleanLine(stored.planSummary ?? "", 160),
    tasks,
  };
}
