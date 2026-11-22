export const assistantQuestionLimit = 8_000;
export const assistantSummaryLimit = 8_000;
export const assistantSessionInfoLimit = 320;
export const assistantLocalFileLimitBytes = 512 * 1024;
export const assistantRichDocumentLimitBytes = 16 * 1024 * 1024;
export const assistantMaxImageCount = 4;
export const assistantMaxSingleImageBytes = 4 * 1024 * 1024;
export const assistantMaxTotalImageBytes = 8 * 1024 * 1024;
export const assistantDefaultImagePrompt = "请分析所附图片中的界面、报错或监控信息并给出排查建议。";
export const maxUserMemoryPromptChars = 2_400;
const userMemoryPromptHeader = "用户长期运维偏好（请在不违背安全只读与审批策略的前提下遵循）";
const maxKnowledgeRagChars = 6_000;
const maxMessageBytes = 64 * 1024;
const historyByteLimit = 64 * 1024;
const historyTurns = 4;
const encoder = new TextEncoder();
const utf8FatalDecoder = new TextDecoder("utf-8", { fatal: true });
const utf16LeDecoder = new TextDecoder("utf-16le");
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/gu;
const singleLineControls = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu;

export interface AssistantTurn {
  question: string;
  answer: string;
  attachedTerminal: boolean;
  profileRevision: string;
  truncated?: boolean;
}

export type AssistantImageMimeType = "image/png" | "image/jpeg" | "image/webp";

export type AssistantAttachmentKind = "selection" | "tail" | "local-file" | "sftp-file" | "image";

export interface AssistantImageInput {
  mimeType: AssistantImageMimeType;
  dataBase64: string;
}

export interface AssistantImageAttachment {
  id: string;
  name: string;
  mimeType: AssistantImageMimeType;
  byteLength: number;
  dataBase64: string;
  dataUrl: string;
}

export interface AssistantTerminalTarget {
  sessionId: string;
  attempt: number;
  paneId?: string;
  label: string;
}

export interface AssistantAttachment {
  target: AssistantTerminalTarget | null;
  label?: string;
  text: string;
  sourceNote?: string;
}

export interface AssistantSessionInfo {
  target: AssistantTerminalTarget;
  hostName: string;
  sessionType: string;
  shell?: string;
  cwd?: string;
}

export type AssistantMessage =
  | { role: "user"; content: string; images?: AssistantImageInput[] }
  | { role: "assistant"; content: string };

export interface AssistantToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type AssistantRequestMessage =
  | { role: "user"; content: string; images?: AssistantImageInput[] }
  | { role: "assistant"; content: string | null; toolCalls?: AssistantToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

export interface AssistantHostCandidate {
  id: string;
  name: string;
  group: string;
  tags?: readonly string[];
  alias?: string;
  note?: string;
  openSessions: number;
}

export interface AssistantListedHost {
  hostId: string;
  name: string;
  group: string;
  tags?: string[];
  alias?: string;
  openSessions: number;
  matched?: boolean;
  noteMatched?: boolean;
}

export interface AssistantHostSearchResult {
  totalHosts: number;
  matchedCount: number;
  hosts: AssistantListedHost[];
}

function cleanSingleLine(text: string, maxChars: number): string {
  const normalized = text.replace(singleLineControls, " ").replace(/\s+/gu, " ").trim();
  if (!normalized) return "";
  const chars = Array.from(normalized);
  return chars.length <= maxChars ? normalized : chars.slice(0, maxChars).join("").trimEnd();
}

export function assistantSummary(text: string): string {
  return text.slice(-assistantSummaryLimit).replace(controls, "").trimEnd();
}

export function assistantQuestion(text: string): string {
  return text.slice(0, assistantQuestionLimit).replace(controls, "").trim();
}

export function formatAssistantSessionInfo(info: AssistantSessionInfo | null): string {
  if (!info) return "";
  const hostName = cleanSingleLine(info.hostName, 64);
  if (!hostName) return "";
  const sessionType = cleanSingleLine(info.sessionType, 32);
  const shell = info.shell ? cleanSingleLine(info.shell, 32) : "";
  const cwd = info.cwd ? cleanSingleLine(info.cwd, 160) : "";
  const parts = [`主机：${hostName}`];
  if (sessionType) parts.push(`会话：${sessionType}`);
  if (shell) parts.push(`Shell：${shell}`);
  if (cwd) parts.push(`目录：${cwd}`);
  return cleanSingleLine(parts.join(" · "), assistantSessionInfoLimit);
}

export function sameAssistantTarget(left: AssistantTerminalTarget | null, right: AssistantTerminalTarget | null): boolean {
  return left !== null && right !== null
    && left.sessionId === right.sessionId
    && left.attempt === right.attempt
    && left.paneId === right.paneId;
}

export function attachmentDisplayLabel(attachment: Pick<AssistantAttachment, "target" | "label">): string {
  return cleanSingleLine(attachment.label || attachment.target?.label || "", 140);
}

function boundFileExcerpt(rawText: string, preferTail: boolean): { text: string; truncated: boolean } {
  const normalized = rawText
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .replace(controls, "")
    .trimEnd();
  const chars = Array.from(normalized);
  if (chars.length <= assistantSummaryLimit) {
    return { text: normalized, truncated: false };
  }
  const sliced = preferTail
    ? chars.slice(-assistantSummaryLimit).join("").trimStart()
    : chars.slice(0, assistantSummaryLimit).join("").trimEnd();
  return { text: sliced, truncated: true };
}

export function extractLocalTextFileExcerpt(
  fileName: string,
  bytes: Uint8Array,
): { label: string; text: string; sourceNote?: string } {
  if (bytes.byteLength === 0) {
    throw new Error("所选文件内容为空。");
  }
  if (bytes.byteLength > assistantLocalFileLimitBytes) {
    throw new Error("文件超过 512 KB 上限，请截取关键日志或配置片段后再添加。");
  }
  let decoded = "";
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    decoded = utf16LeDecoder.decode(bytes.subarray(2));
  } else {
    if (bytes.includes(0)) {
      throw new Error("仅支持 UTF-8 纯文本、日志或配置文件，不支持二进制文件。");
    }
    try {
      decoded = utf8FatalDecoder.decode(bytes);
    } catch {
      throw new Error("仅支持 UTF-8 纯文本、日志或配置文件，不支持二进制文件。");
    }
  }
  const cleanName = cleanSingleLine(fileName || "未命名文件", 96) || "未命名文件";
  const isLog = cleanName.toLowerCase().endsWith(".log");
  const bounded = boundFileExcerpt(decoded, isLog);
  if (!bounded.text.trim()) {
    throw new Error("所选文件没有可分析的纯文本内容。");
  }
  return {
    label: cleanName,
    text: bounded.text,
    ...(bounded.truncated
      ? {
          sourceNote: isLog
            ? `日志文件较长，已截取末尾 ${assistantSummaryLimit} 个字符，发送前可编辑。`
            : `文件较长，已截取前 ${assistantSummaryLimit} 个字符，发送前可编辑。`,
        }
      : {}),
  };
}

export function formatSftpFileExcerpt(
  hostName: string,
  remotePath: string,
  rawText: string,
): { label: string; text: string; sourceNote?: string } {
  const cleanHost = cleanSingleLine(hostName, 48) || "远端主机";
  const cleanPath = cleanSingleLine(remotePath, 100) || "/";
  const isLog = cleanPath.toLowerCase().endsWith(".log");
  const bounded = boundFileExcerpt(rawText, isLog);
  if (!bounded.text.trim()) {
    throw new Error("该远端文件为空或没有可分析的文本内容。");
  }
  return {
    label: cleanSingleLine(`${cleanHost}:${cleanPath}`, 140),
    text: bounded.text,
    ...(bounded.truncated
      ? {
          sourceNote: isLog
            ? `远端日志较长，已截取末尾 ${assistantSummaryLimit} 个字符，发送前可编辑。`
            : `远端文件较长，已截取前 ${assistantSummaryLimit} 个字符，发送前可编辑。`,
        }
      : {}),
  };
}

export function deriveSavedCommandDraft(rawTemplate: string): {
  name: string;
  group: string;
  description: string;
  template: string;
} {
  const normalized = rawTemplate.replace(/\r\n?/gu, "\n").replace(/\0/gu, "").trim();
  if (!normalized || normalized.length > 65_536) {
    throw new Error("命令内容需为 1–65,536 个字符。");
  }
  const firstMeaningfulLine = normalized
    .split("\n")
    .map(line => line.trim())
    .find(line => line.length > 0 && !line.startsWith("#"))
    ?? normalized.split("\n")[0];
  const snippet = cleanSingleLine(firstMeaningfulLine.replace(/^[#$>]\s*/u, ""), 34);
  return {
    name: snippet ? `AI · ${snippet}` : "AI 推荐命令",
    group: "AI 助手",
    description: "由 AI 助手对话生成并经人工核对保存",
    template: normalized,
  };
}

export interface AssistantKnowledgeCitation {
  docId: string;
  docTitle: string;
  sectionTitle: string;
  snippet: string;
  fileType?: string;
  matchSource?: "bm25" | "vector" | "hybrid";
  score?: number;
}

export function knowledgeMatchSourceLabel(
  matchSource?: "bm25" | "vector" | "hybrid",
): "混合命中" | "语义向量" | "关键词" {
  if (matchSource === "hybrid") return "混合命中";
  if (matchSource === "vector") return "语义向量";
  return "关键词";
}

export function isBinaryOfficeOrPdfFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return lower.endsWith(".pdf") || lower.endsWith(".docx") || lower.endsWith(".xlsx");
}

export function isImageFileName(fileName: string): boolean {
  const lower = fileName.trim().toLowerCase();
  return lower.endsWith(".png")
    || lower.endsWith(".jpg")
    || lower.endsWith(".jpeg")
    || lower.endsWith(".webp");
}

export function detectAssistantImageMimeType(bytes: Uint8Array): AssistantImageMimeType | null {
  if (
    bytes.byteLength >= 8
    && bytes[0] === 0x89
    && bytes[1] === 0x50
    && bytes[2] === 0x4e
    && bytes[3] === 0x47
    && bytes[4] === 0x0d
    && bytes[5] === 0x0a
    && bytes[6] === 0x1a
    && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.byteLength >= 12
    && bytes[0] === 0x52
    && bytes[1] === 0x49
    && bytes[2] === 0x46
    && bytes[3] === 0x46
    && bytes[8] === 0x57
    && bytes[9] === 0x45
    && bytes[10] === 0x42
    && bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function formatImageByteSize(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.trunc(bytes))} B`;
  if (bytes < 1024 * 1024) {
    const kb = bytes / 1024;
    return `${kb >= 10 || Number.isInteger(kb) ? Math.round(kb) : kb.toFixed(1)} KB`;
  }
  const mb = bytes / (1024 * 1024);
  return `${Number.isInteger(mb) ? mb : mb.toFixed(2).replace(/\.?0+$/u, "")} MB`;
}

export function prepareAssistantImageAttachment(
  fileName: string,
  rawBytes: Uint8Array,
  existingCount: number,
  existingTotalBytes: number,
): AssistantImageAttachment {
  if (existingCount >= assistantMaxImageCount) {
    throw new Error("单次提问最多附加 4 张图片。");
  }
  if (rawBytes.byteLength === 0) {
    throw new Error("所选图片文件为空。");
  }
  if (rawBytes.byteLength > assistantMaxSingleImageBytes) {
    throw new Error("单张图片超过 4 MB 上限，请压缩或裁剪后再添加。");
  }
  if (existingTotalBytes + rawBytes.byteLength > assistantMaxTotalImageBytes) {
    throw new Error("单次附加图片总大小超过 8 MB 上限。");
  }
  const mimeType = detectAssistantImageMimeType(rawBytes);
  if (!mimeType) {
    throw new Error("仅支持有效的 PNG、JPEG 或 WebP 图片文件。");
  }
  const ext = mimeType === "image/png" ? "png" : mimeType === "image/jpeg" ? "jpg" : "webp";
  const cleanedName = cleanSingleLine(fileName, 96);
  const name = cleanedName || `粘贴图片-${existingCount + 1}.${ext}`;
  const dataBase64 = uint8ArrayToBase64(rawBytes);
  return {
    id: crypto.randomUUID(),
    name,
    mimeType,
    byteLength: rawBytes.byteLength,
    dataBase64,
    dataUrl: `data:${mimeType};base64,${dataBase64}`,
  };
}

export function formatImageAttachmentLabel(
  images: ReadonlyArray<{ name: string; byteLength: number }>,
): string {
  if (images.length === 0) return "";
  if (images.length === 1) {
    const first = images[0];
    const cleanName = cleanSingleLine(first.name || "图片", 96) || "图片";
    return cleanSingleLine(`${cleanName} (${formatImageByteSize(first.byteLength)})`, 140);
  }
  const names = images
    .map(img => cleanSingleLine(img.name || "图片", 40) || "图片")
    .join("、");
  const prefix = `${images.length} 张（`;
  const suffix = "）";
  const full = `${prefix}${names}${suffix}`;
  if (Array.from(full).length <= 140) return full;
  const budget = Math.max(1, 140 - Array.from(prefix).length - Array.from(suffix).length - 1);
  return `${prefix}${Array.from(names).slice(0, budget).join("").trimEnd()}…${suffix}`;
}

export function formatMixedAttachmentLabel(sourceLabel: string, imageCount: number): string {
  const suffix = `含 ${imageCount} 张图片`;
  const cleaned = cleanSingleLine(sourceLabel, 140);
  if (!cleaned) return suffix;
  const sep = " · ";
  const maxBase = Math.max(1, 140 - Array.from(sep).length - Array.from(suffix).length);
  const chars = Array.from(cleaned);
  const boundedBase = chars.length <= maxBase
    ? cleaned
    : `${chars.slice(0, Math.max(1, maxBase - 1)).join("").trimEnd()}…`;
  return `${boundedBase}${sep}${suffix}`;
}

export function formatKnowledgeRagPromptBlock(hits: readonly AssistantKnowledgeCitation[]): string {
  if (!hits.length) return "";
  const blocks: string[] = [];
  let totalChars = 0;
  for (let i = 0; i < hits.length && i < 4; i++) {
    const hit = hits[i];
    const title = cleanSingleLine(hit.docTitle, 80) || "未命名文档";
    const section = cleanSingleLine(hit.sectionTitle, 80);
    const rawSnippet = hit.snippet.replace(controls, "").trim();
    if (!rawSnippet) continue;
    const header = section && section !== "正文" && section !== "概览"
      ? `[${blocks.length + 1}] 《${title}》 · ${section}`
      : `[${blocks.length + 1}] 《${title}》`;
    const remaining = maxKnowledgeRagChars - totalChars - header.length - 4;
    if (remaining < 80) break;
    const snippetChars = Array.from(rawSnippet);
    const boundedSnippet = snippetChars.length <= remaining
      ? rawSnippet
      : `${snippetChars.slice(0, remaining).join("").trimEnd()}…`;
    const entry = `${header}\n${boundedSnippet}`;
    blocks.push(entry);
    totalChars += entry.length;
  }
  if (!blocks.length) return "";
  return `本地知识库检索参考片段（若与问题相关请结合参考，并在回答中注明引用来源如「《文档标题》· 章节/页码」）：\n${blocks.join("\n\n")}`;
}

export function formatCitationAuditSummary(hits: readonly AssistantKnowledgeCitation[]): string {
  const titles: string[] = [];
  for (const hit of hits) {
    const clean = cleanSingleLine(hit.docTitle, 40);
    if (clean && !titles.includes(clean)) {
      titles.push(clean);
    }
  }
  const shown = titles.slice(0, 3).map(t => `《${t}》`).join("、");
  return `已引用知识库：${shown || "本地文档"}${titles.length > 3 ? "等" : ""}（${hits.length} 处片段）`;
}

export interface CustomSlashTemplateItem {
  id: string;
  command: string;
  title: string;
  description: string;
  prompt: string;
  updatedAt?: number;
}

export interface SlashTemplateOption {
  id: string;
  command: string;
  title: string;
  description: string;
  prompt: string;
  builtIn: boolean;
}

export const builtInSlashTemplates: readonly SlashTemplateOption[] = [
  {
    id: "builtin-diagnose",
    command: "diagnose",
    title: "主机快速巡检",
    description: "非侵入式检查负载、高占用进程、磁盘与近期错误日志",
    prompt: "请对当前主机进行非侵入式快速巡检：依次核查系统负载（uptime/load）、CPU 与内存高占用进程、各分区磁盘与 inode 使用率，以及近期关键错误日志，汇总异常点并给出下一步排查建议。",
    builtIn: true,
  },
  {
    id: "builtin-explain",
    command: "explain",
    title: "解释报错与日志",
    description: "解析终端报错或配置含义并给出定位修复步骤",
    prompt: "请详细解析所附或下方补充的报错输出、日志片段或配置项含义，说明触发根因、影响范围，并给出安全的验证方法与分步修复建议（附回滚注意项）：",
    builtIn: true,
  },
  {
    id: "builtin-port",
    command: "port",
    title: "端口与监听排查",
    description: "核查监听进程、连接状态、防火墙与反向代理链路",
    prompt: "请协助排查目标端口与网络监听异常：只读核查监听进程（ss -tulpn）、TCP 连接状态统计、防火墙规则及反向代理转发链路，定位端口不通或连接超时的原因。",
    builtIn: true,
  },
  {
    id: "builtin-disk",
    command: "disk",
    title: "磁盘与大文件分析",
    description: "分析分区容量、inode 占用与高占用目录清理方案",
    prompt: "请协助分析当前主机磁盘空间或 inode 告警：只读核查各挂载点使用率（df -h / df -i）、高占用目录分布与已删除未释放文件句柄，并给出安全可回滚的归档清理方案。",
    builtIn: true,
  },
  {
    id: "builtin-systemd",
    command: "systemd",
    title: "服务状态与日志",
    description: "排查 systemd 单元状态、重启原因与 journalctl 日志",
    prompt: "请协助排查目标 systemd 服务异常：只读检查单元运行状态（systemctl status --no-pager）、最近异常退出原因（journalctl -u <服务名> -n 100 --no-pager）及依赖配置，给出修复与验证步骤。",
    builtIn: true,
  },
  {
    id: "builtin-harden",
    command: "harden",
    title: "安全基线核查",
    description: "只读核查 SSH 配置、特权账户、暴露端口与权限基线",
    prompt: "请对当前 Linux 主机执行只读安全基线核查：检查 sshd_config 关键认证项、UID 0 与可登录特权账户、公网监听端口、计划任务及关键系统文件权限，列出风险项与加固建议（修改前需说明回退方式）。",
    builtIn: true,
  },
];

export function extractLeadingSlashQuery(inputText: string): string | null {
  const match = /^\/([a-zA-Z0-9_-]{0,24})$/u.exec(inputText);
  return match ? match[1].toLowerCase() : null;
}

export function filterSlashTemplates(
  query: string,
  customTemplates: readonly CustomSlashTemplateItem[] = [],
): SlashTemplateOption[] {
  const normalizedQuery = query.trim().replace(/^\/+/u, "").toLowerCase();
  const customOptions: SlashTemplateOption[] = customTemplates
    .map(item => ({
      id: item.id,
      command: cleanSingleLine(item.command, 24).replace(/^\/+/u, "").toLowerCase(),
      title: cleanSingleLine(item.title, 40),
      description: cleanSingleLine(item.description ?? "", 80),
      prompt: item.prompt.replace(controls, "").trim(),
      builtIn: false,
    }))
    .filter(item => Boolean(item.command && item.title && item.prompt));

  const merged: SlashTemplateOption[] = [...customOptions, ...builtInSlashTemplates];
  if (!normalizedQuery) return merged;

  const scored: Array<{ item: SlashTemplateOption; tier: number; order: number }> = [];
  merged.forEach((item, order) => {
    const cmdLower = item.command.toLowerCase();
    const titleLower = item.title.toLowerCase();
    const descLower = item.description.toLowerCase();
    if (cmdLower.startsWith(normalizedQuery)) {
      scored.push({ item, tier: item.builtIn ? 1 : 0, order });
    } else if (
      cmdLower.includes(normalizedQuery)
      || titleLower.includes(normalizedQuery)
      || descLower.includes(normalizedQuery)
    ) {
      scored.push({ item, tier: item.builtIn ? 3 : 2, order });
    }
  });
  scored.sort((a, b) => a.tier - b.tier || a.order - b.order);
  return scored.map(entry => entry.item);
}

export function formatUserMemoryPromptBlock(
  memories: ReadonlyArray<{ content: string; enabled: boolean }>,
  memoryEnabled: boolean,
): string {
  if (!memoryEnabled || !memories.length) return "";
  const bullets: string[] = [];
  let usedChars = Array.from(userMemoryPromptHeader).length;
  for (const entry of memories) {
    if (!entry.enabled) continue;
    const cleaned = cleanSingleLine(entry.content, 240);
    if (!cleaned) continue;
    const line = `- ${cleaned}`;
    const lineChars = Array.from(line).length;
    if (usedChars + 1 + lineChars <= maxUserMemoryPromptChars) {
      bullets.push(line);
      usedChars += 1 + lineChars;
    } else {
      const remaining = maxUserMemoryPromptChars - usedChars - 4;
      if (remaining >= 12) {
        bullets.push(`- ${Array.from(cleaned).slice(0, remaining).join("").trimEnd()}…`);
      }
      break;
    }
  }
  if (!bullets.length) return "";
  return `${userMemoryPromptHeader}\n${bullets.join("\n")}`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || !text) return "";
  if (encoder.encode(text).length <= maxBytes) return text;
  const ellipsis = "…";
  const ellipsisBytes = 3;
  if (maxBytes <= ellipsisBytes) return "";
  const targetBytes = maxBytes - ellipsisBytes;
  let usedBytes = 0;
  const kept: string[] = [];
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (usedBytes + chBytes > targetBytes) break;
    kept.push(ch);
    usedBytes += chBytes;
  }
  const prefix = kept.join("").trimEnd();
  return prefix ? `${prefix}${ellipsis}` : "";
}

export function assistantMessages(
  turns: readonly AssistantTurn[],
  question: string,
  summary: string,
  profileRevision: string,
  sessionInfo = "",
  attachmentMeta?: { kind: AssistantAttachmentKind; label?: string } | null,
  knowledgeContext = "",
  currentImages?: readonly AssistantImageInput[],
  userMemoryContext = "",
): AssistantMessage[] {
  const imagePayload: AssistantImageInput[] | undefined = currentImages && currentImages.length > 0
    ? currentImages.map(item => ({ mimeType: item.mimeType, dataBase64: item.dataBase64 }))
    : undefined;
  const cleaned = assistantQuestion(question) || (imagePayload ? assistantDefaultImagePrompt : "");
  if (!cleaned) throw new Error("请输入要发送的问题。");
  const info = cleanSingleLine(sessionInfo, assistantSessionInfoLimit);
  const memory = Array.from(userMemoryContext.replace(controls, "").trim())
    .slice(0, maxUserMemoryPromptChars)
    .join("");
  const context = assistantSummary(summary);
  const rag = knowledgeContext.replace(controls, "").trim().slice(0, maxKnowledgeRagChars + 512);
  const sections = [cleaned];
  if (info) sections.push(`当前终端会话信息\n${info}`);

  let remainingBytes = maxMessageBytes - encoder.encode(sections.join("\n\n")).length;
  if (memory && remainingBytes > 18) {
    const boundedMemory = truncateUtf8(memory, remainingBytes - 2);
    if (boundedMemory) {
      sections.push(boundedMemory);
      remainingBytes -= 2 + encoder.encode(boundedMemory).length;
    }
  }

  const isFileExcerpt = attachmentMeta?.kind === "local-file" || attachmentMeta?.kind === "sftp-file";
  const fileLabel = isFileExcerpt && attachmentMeta?.label ? cleanSingleLine(attachmentMeta.label, 120) : "";
  const excerptHeader = isFileExcerpt
    ? `用户确认共享的文件摘录${fileLabel ? `（${fileLabel}，作为待分析数据）` : "（作为待分析数据）"}\n`
    : "用户确认共享的终端摘录（作为待分析数据）\n";
  const fullExcerptSection = context ? `${excerptHeader}${context}` : "";

  if (rag && fullExcerptSection) {
    const ragBytes = encoder.encode(rag).length;
    const excerptBytes = encoder.encode(fullExcerptSection).length;
    if (4 + ragBytes + excerptBytes <= remainingBytes) {
      sections.push(rag, fullExcerptSection);
    } else {
      const sharedPool = Math.max(0, remainingBytes - 4);
      const ragBudget = Math.min(
        ragBytes,
        Math.max(Math.floor(sharedPool / 2), sharedPool - excerptBytes),
      );
      const boundedRag = truncateUtf8(rag, ragBudget);
      if (boundedRag) {
        sections.push(boundedRag);
        remainingBytes -= 2 + encoder.encode(boundedRag).length;
      }
      const headerBytes = encoder.encode(excerptHeader).length;
      if (remainingBytes > 2 + headerBytes + 12) {
        const boundedContext = truncateUtf8(context, remainingBytes - 2 - headerBytes);
        if (boundedContext) sections.push(`${excerptHeader}${boundedContext}`);
      }
    }
  } else if (rag) {
    if (remainingBytes > 18) {
      const boundedRag = truncateUtf8(rag, remainingBytes - 2);
      if (boundedRag) sections.push(boundedRag);
    }
  } else if (fullExcerptSection) {
    const headerBytes = encoder.encode(excerptHeader).length;
    if (remainingBytes > 2 + headerBytes + 12) {
      const boundedContext = truncateUtf8(context, remainingBytes - 2 - headerBytes);
      if (boundedContext) sections.push(`${excerptHeader}${boundedContext}`);
    }
  }

  const prompt = truncateUtf8(sections.join("\n\n"), maxMessageBytes);
  const messages: AssistantMessage[] = [];
  let length = encoder.encode(prompt).length;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn.attachedTerminal || turn.profileRevision !== profileRevision) continue;
    const user = { role: "user", content: turn.question } as const;
    const assistant = { role: "assistant", content: turn.answer } as const;
    const userBytes = encoder.encode(user.content).length;
    const assistantBytes = encoder.encode(assistant.content).length;
    if (userBytes > maxMessageBytes || assistantBytes > maxMessageBytes) continue;
    const combined = userBytes + assistantBytes;
    if (messages.length >= 2 * historyTurns || length + combined > historyByteLimit) break;
    messages.unshift(user, assistant);
    length += combined;
  }
  messages.push(
    imagePayload
      ? { role: "user", content: prompt, images: imagePayload }
      : { role: "user", content: prompt },
  );
  return messages;
}

const maxListedHosts = 80;

export type AssistantMode = "agent" | "multi" | "ask";

const forbiddenMcpEnvKeys = new Set([
  "COMSPEC",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "PATHEXT",
  "LD_PRELOAD",
  "DYLD_INSERT_LIBRARIES",
]);

export function parseMcpArgsInput(raw: string): string[] {
  const args = raw
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .split("\n")
    .map(line => line.replace(singleLineControls, "").trim())
    .filter(Boolean);
  if (args.length > 32) {
    throw new Error("命令行参数最多支持 32 行。");
  }
  for (const arg of args) {
    if (Array.from(arg).length > 2048) {
      throw new Error("单个命令行参数不能超过 2048 个字符。");
    }
  }
  return args;
}

export function parseMcpEnvInput(raw: string): Array<{ key: string; value: string }> {
  const lines = raw
    .replace(/\r\n/gu, "\n")
    .replace(/\r/gu, "\n")
    .split("\n")
    .map(line => line.trim())
    .filter(Boolean);
  if (lines.length > 32) {
    throw new Error("环境变量最多支持 32 项。");
  }
  const seen = new Set<string>();
  const result: Array<{ key: string; value: string }> = [];
  for (const line of lines) {
    const eq = line.indexOf("=");
    if (eq <= 0) {
      throw new Error(`环境变量“${line.slice(0, 32)}”格式无效，请按 KEY=VALUE 每行填写一项。`);
    }
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).replace(singleLineControls, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/u.test(key) || forbiddenMcpEnvKeys.has(key.toUpperCase())) {
      throw new Error(`环境变量名“${key}”无效或属于系统保留变量。`);
    }
    const upper = key.toUpperCase();
    if (seen.has(upper)) {
      throw new Error(`环境变量“${key}”重复。`);
    }
    if (Array.from(value).length > 2048) {
      throw new Error(`环境变量“${key}”的值超过 2048 个字符上限。`);
    }
    seen.add(upper);
    result.push({ key, value });
  }
  return result;
}

export function formatMcpEnvInput(entries: ReadonlyArray<{ key: string; value: string }>): string {
  return entries.map(entry => `${entry.key}=${entry.value}`).join("\n");
}

export function formatMcpArgumentsPreview(rawArguments: string): string {
  let formatted = rawArguments.trim() || "{}";
  try {
    const parsed = JSON.parse(formatted) as unknown;
    formatted = JSON.stringify(parsed, null, 2);
  } catch {
    // Keep raw text if malformed.
  }
  const clean = formatted.replace(controls, "");
  const chars = Array.from(clean);
  return chars.length <= 4000 ? clean : `${chars.slice(0, 4000).join("")}\n…（已截断）`;
}

export function mcpWireToolDisplayName(wireName: string): string {
  const match = /^mcp__[0-9a-f]{8}__(.+)$/u.exec(wireName);
  return match ? match[1] : wireName;
}

const base64ChunkBytes = 0x8000;

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return "";
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += base64ChunkBytes) {
    const slice = bytes.subarray(offset, Math.min(offset + base64ChunkBytes, bytes.length));
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

export function isLoopbackHttpEndpoint(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^http:\/\//iu.test(trimmed)) return false;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:") return false;
    if (url.username || url.password || url.search || url.hash || url.port === "0") return false;
    const host = url.hostname.toLowerCase();
    if (host === "localhost" || host === "[::1]" || host === "::1") return true;
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(host);
    if (!ipv4) return false;
    const octets = ipv4.slice(1).map(Number);
    return octets.every(octet => octet >= 0 && octet <= 255) && octets[0] === 127;
  } catch {
    return false;
  }
}

export function searchAssistantHosts(
  candidates: readonly AssistantHostCandidate[],
  rawQuery?: string,
): AssistantHostSearchResult {
  const cleanedQuery = cleanSingleLine(rawQuery ?? "", 128).toLowerCase();
  const tokens = cleanedQuery
    ? Array.from(new Set(cleanedQuery.split(/[\s,，、/|_-]+|的/gu).map(part => part.trim()).filter(Boolean)))
    : [];

  const scored = candidates.map((candidate, index) => {
    const hostId = cleanSingleLine(candidate.id, 128);
    const name = cleanSingleLine(candidate.name, 64);
    const group = cleanSingleLine(candidate.group, 64);
    const tags = (candidate.tags ?? []).map(tag => cleanSingleLine(tag, 32)).filter(Boolean);
    const alias = candidate.alias ? cleanSingleLine(candidate.alias, 64) : "";
    const note = cleanSingleLine(candidate.note ?? "", 256).toLowerCase();
    const visibleHaystack = `${name} ${group} ${tags.join(" ")} ${alias}`.toLowerCase();
    const fullHaystack = `${visibleHaystack} ${note}`;

    let score = 0;
    let noteMatched = false;
    if (cleanedQuery && visibleHaystack.includes(cleanedQuery)) score += tokens.length + 4;
    else if (cleanedQuery && fullHaystack.includes(cleanedQuery)) score += 2;
    for (const token of tokens) {
      if (visibleHaystack.includes(token)) {
        score += 4;
      } else if (note.includes(token)) {
        score += 1;
        noteMatched = true;
      }
    }
    const visibleFullMatch = tokens.length > 0 && tokens.every(token => visibleHaystack.includes(token));
    const fullMatch = tokens.length > 0 && tokens.every(token => fullHaystack.includes(token));
    if (visibleFullMatch) score += 6;
    else if (fullMatch) score += 3;

    const item: AssistantListedHost = {
      hostId,
      name,
      group,
      ...(tags.length ? { tags } : {}),
      ...(alias ? { alias } : {}),
      openSessions: Math.max(0, Math.trunc(candidate.openSessions)),
      ...(tokens.length > 0 && score > 0 ? { matched: fullMatch } : {}),
      ...(noteMatched ? { noteMatched: true } : {}),
    };
    return { item, score, fullMatch, index };
  }).filter(entry => Boolean(entry.item.hostId && entry.item.name));

  const matchedCount = tokens.length > 0
    ? scored.filter(entry => entry.fullMatch || entry.score > 0).length
    : scored.length;

  if (tokens.length > 0) {
    scored.sort((left, right) => right.score - left.score || left.index - right.index);
  }

  return {
    totalHosts: scored.length,
    matchedCount,
    hosts: scored.slice(0, maxListedHosts).map(entry => entry.item),
  };
}
