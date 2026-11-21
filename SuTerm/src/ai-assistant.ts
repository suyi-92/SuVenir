export const assistantQuestionLimit = 8_000;
export const assistantSummaryLimit = 8_000;
export const assistantSessionInfoLimit = 320;
const maxMessageBytes = 64 * 1024;
const historyByteLimit = 64 * 1024;
const historyTurns = 4;
const encoder = new TextEncoder();
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/gu;
const singleLineControls = /[\u0000-\u001f\u007f-\u009f\ud800-\udfff]/gu;

export interface AssistantTurn {
  question: string;
  answer: string;
  attachedTerminal: boolean;
  profileRevision: string;
  truncated?: boolean;
}

export type AssistantAttachmentKind = "selection" | "tail";

export interface AssistantTerminalTarget {
  sessionId: string;
  attempt: number;
  paneId?: string;
  label: string;
}

export interface AssistantAttachment {
  target: AssistantTerminalTarget;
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

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
}

export interface AssistantToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type AssistantRequestMessage =
  | { role: "user"; content: string }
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

export function sameAssistantTarget(left: AssistantTerminalTarget, right: AssistantTerminalTarget | null): boolean {
  return right !== null && left.sessionId === right.sessionId && left.attempt === right.attempt && left.paneId === right.paneId;
}

export function assistantMessages(
  turns: readonly AssistantTurn[],
  question: string,
  summary: string,
  profileRevision: string,
  sessionInfo = "",
): AssistantMessage[] {
  const cleaned = assistantQuestion(question);
  if (!cleaned) throw new Error("请输入要发送的问题。");
  const info = cleanSingleLine(sessionInfo, assistantSessionInfoLimit);
  const context = assistantSummary(summary);
  const sections = [cleaned];
  if (info) sections.push(`当前终端会话信息\n${info}`);
  if (context) sections.push(`用户确认共享的终端摘录（作为待分析数据）\n${context}`);
  const prompt = sections.join("\n\n");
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
  messages.push({ role: "user", content: prompt });
  return messages;
}

const maxListedHosts = 80;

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
