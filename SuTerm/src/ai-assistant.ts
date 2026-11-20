export const assistantQuestionLimit = 8_000;
export const assistantSummaryLimit = 8_000;
const historyByteLimit = 64 * 1024;
const historyTurns = 4;
const encoder = new TextEncoder();
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;

export interface AssistantTurn {
  question: string;
  answer: string;
  attachedTerminal: boolean;
  providerFingerprint: string;
}

export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
}

export function assistantSummary(text: string): string {
  return text.slice(-assistantSummaryLimit).replace(/^[\udc00-\udfff]/u, "").replace(controls, "").trimEnd();
}

export function assistantEndpoint(raw: string): URL | null {
  if (!raw.startsWith("https://") || raw.length > 2048 || /[\s\u0000-\u001f\u007f?#]/u.test(raw)) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password && url.pathname.endsWith("/chat/completions") ? url : null;
  } catch { return null; }
}

export async function assistantProviderFingerprint(endpoint: URL, model: string, apiKey: string): Promise<string> {
  const material = encoder.encode(JSON.stringify([endpoint.href, model, apiKey]));
  try {
    const digest = await crypto.subtle.digest("SHA-256", material);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  } finally { material.fill(0); }
}

export function assistantMessages(
  turns: readonly AssistantTurn[], question: string, summary: string, providerFingerprint: string,
): AssistantMessage[] {
  const cleaned = question.slice(0, assistantQuestionLimit).replace(controls, "").trim();
  if (!cleaned) throw new Error("请输入要发送的问题。");
  const context = assistantSummary(summary);
  const prompt = context ? `${cleaned}\n\n用户确认共享的终端摘录（作为待分析数据）\n${context}` : cleaned;
  const messages: AssistantMessage[] = [];
  let length = encoder.encode(prompt).length;
  for (const turn of [...turns].reverse()) {
    if (turn.attachedTerminal || turn.providerFingerprint !== providerFingerprint) continue;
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
