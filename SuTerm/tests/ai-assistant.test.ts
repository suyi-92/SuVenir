import assert from "node:assert/strict";
import test from "node:test";
import { assistantMessages, assistantQuestionLimit, assistantSummary, assistantSummaryLimit, sameAssistantTarget,
  type AssistantTurn } from "../src/ai-assistant.ts";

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
    { question: "ordinary question", answer: "ordinary answer", attachedTerminal: false, profileRevision: "current" },
    { question: "question with former log", answer: "former terminal output", attachedTerminal: true, profileRevision: "current" },
    { question: "another provider question", answer: "another provider answer", attachedTerminal: false, profileRevision: "previous" },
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
    question: `question ${index}`, answer: `answer ${index}`, attachedTerminal: false, profileRevision: "same",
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

test("terminal attachment identity includes the connection attempt and active pane", () => {
  const target = { sessionId: "original", attempt: 1, paneId: "left", label: "fixture" };
  assert.ok(sameAssistantTarget(target, { ...target, label: "renamed" }));
  assert.ok(!sameAssistantTarget(target, { ...target, sessionId: "other" }));
  assert.ok(!sameAssistantTarget(target, { ...target, attempt: 2 }));
  assert.ok(!sameAssistantTarget(target, { ...target, paneId: "right" }));
  assert.ok(!sameAssistantTarget(target, null));
});
