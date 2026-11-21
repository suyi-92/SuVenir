export const assistantQuestionLimit = 8_000;
export const assistantSummaryLimit = 8_000;
const historyByteLimit = 64 * 1024;
const historyTurns = 4;
const encoder = new TextEncoder();
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]/gu;

export interface AssistantTurn {
  question: string;
  answer: string;
  attachedTerminal: boolean;
  profileRevision: string;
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

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
}

export function assistantSummary(text: string): string {
  return text.slice(-assistantSummaryLimit).replace(controls, "").trimEnd();
}

export function assistantQuestion(text: string): string {
  return text.slice(0, assistantQuestionLimit).replace(controls, "").trim();
}

export function sameAssistantTarget(left: AssistantTerminalTarget, right: AssistantTerminalTarget | null): boolean {
  return right !== null && left.sessionId === right.sessionId && left.attempt === right.attempt && left.paneId === right.paneId;
}

export function assistantMessages(
  turns: readonly AssistantTurn[], question: string, summary: string, profileRevision: string,
): AssistantMessage[] {
  const cleaned = assistantQuestion(question);
  if (!cleaned) throw new Error("请输入要发送的问题。");
  const context = assistantSummary(summary);
  const prompt = context ? `${cleaned}\n\n用户确认共享的终端摘录（作为待分析数据）\n${context}` : cleaned;
  const messages: AssistantMessage[] = [];
  let length = encoder.encode(prompt).length;
  for (let index = turns.length - 1; index >= 0; index--) {
    const turn = turns[index];
    if (turn.attachedTerminal || turn.profileRevision !== profileRevision) continue;
    const user = { role: "user", content: turn.question } as const;
    const assistant = { role: "assistant", content: turn.answer } as const;
    const combined = encoder.encode(user.content).length + encoder.encode(assistant.content).length;
    if (messages.length >= 2 * historyTurns || length + combined > historyByteLimit) break;
    messages.unshift(user, assistant);
    length += combined;
  }
  messages.push({ role: "user", content: prompt });
  return messages;
}
