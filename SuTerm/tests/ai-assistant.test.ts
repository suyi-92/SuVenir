import assert from "node:assert/strict";
import test from "node:test";
import { assistantEndpoint, assistantMessages, assistantProviderFingerprint, assistantQuestionLimit,
  assistantSummary, assistantSummaryLimit, type AssistantTurn } from "../src/ai-assistant.ts";

test("terminal preview uses a bounded suffix without dropped surrogate pairs or escape bytes", () => {
  const text = `earlier${"😀".repeat(4_100)}\x1b\x01\u007f 末尾\n`;
  const summary = assistantSummary(text);
  assert.ok(summary.length <= assistantSummaryLimit);
  assert.ok(summary.startsWith("😀"));
  assert.ok(summary.endsWith("末尾"));
  assert.ok(!/earlier|[\x00-\x1f\x7f]/u.test(summary));
});

test("only the explicitly supplied terminal excerpt shares a request", () => {
  const turns: AssistantTurn[] = [
    { question: "ordinary question", answer: "ordinary answer", attachedTerminal: false, providerFingerprint: "current" },
    { question: "question with former log", answer: "former terminal output", attachedTerminal: true, providerFingerprint: "current" },
    { question: "another provider question", answer: "another provider answer", attachedTerminal: false, providerFingerprint: "previous" },
  ];
  assert.deepEqual(assistantMessages(turns, "next question", "", "current"), [
    { role: "user", content: "ordinary question" },
    { role: "assistant", content: "ordinary answer" },
    { role: "user", content: "next question" },
  ]);
  const attached = assistantMessages(turns, "next question", "edited terminal excerpt", "current");
  assert.match(attached.at(-1)!.content, /用户确认共享的终端摘录.*\nedited terminal excerpt/u);
  assert.ok(!JSON.stringify(attached).includes("former terminal output"));
  assert.ok(!JSON.stringify(attached).includes("another provider"));
});

test("conversation carries at most four complete previous turns and 64 KiB of UTF-8 text", () => {
  const turns: AssistantTurn[] = Array.from({ length: 7 }, (_, index) => ({
    question: `question ${index}`, answer: `answer ${index}`, attachedTerminal: false, providerFingerprint: "same",
  }));
  const recent = assistantMessages(turns, "current", "", "same");
  assert.equal(recent.length, 9);
  assert.equal(recent[0].content, "question 3");
  assert.equal(recent[7].content, "answer 6");
  const expansive = turns.map(turn => ({ ...turn, answer: "宽".repeat(10_000) }));
  const question = "问".repeat(assistantQuestionLimit);
  const budget = assistantMessages(expansive, question, "摘".repeat(assistantSummaryLimit), "same");
  assert.ok(new TextEncoder().encode(budget.map(message => message.content).join("")).length <= 64 * 1024);
  assert.equal(budget.length, 1);
  assert.throws(() => assistantMessages([], " \x1b ", "", "same"), /请输入/u);
});

test("history provider scope reflects the actual endpoint, model and submitted key", async () => {
  const url = assistantEndpoint("https://EXAMPLE.test/v1/chat/completions")!;
  const equivalent = assistantEndpoint("https://example.test:443/v1/chat/completions")!;
  const other = assistantEndpoint("https://example.test/another/chat/completions")!;
  const baseline = await assistantProviderFingerprint(url, "fixture", "first-key");
  assert.equal(await assistantProviderFingerprint(equivalent, "fixture", "first-key"), baseline);
  assert.notEqual(await assistantProviderFingerprint(url, "different", "first-key"), baseline);
  assert.notEqual(await assistantProviderFingerprint(url, "fixture", "new-key"), baseline);
  assert.notEqual(await assistantProviderFingerprint(other, "fixture", "first-key"), baseline);
  assert.equal(assistantEndpoint("https://example.test/v1/chat/completions?token=secret"), null);
});
