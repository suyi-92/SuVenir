import { test } from "node:test";
import assert from "node:assert/strict";
import { TerminalVtPrefix } from "../src/terminal-protocols-vt-prefix.ts";

test("checkpoint prefixes retain CSI, OSC, SIXEL and escaped terminators across chunks", () => {
  for (const sequence of ["\x1b[38;2;10;20;30m", "\x1b]0;title\x07", "\x1b]8;;https://example.test\x1b\\", "\x1bPq#1~\x1b\\", "\x1b_Ga=t;AAAA\x1b\\"]) {
    for (let split = 1; split < sequence.length; split++) {
      const tracker = new TerminalVtPrefix(); tracker.feed("before" + sequence.slice(0, split));
      assert.equal(tracker.prefix, sequence.slice(0, split)); tracker.feed(sequence.slice(split) + "after"); assert.equal(tracker.prefix, "");
    }
  }
});
test("aborted strings, parser resets and completed charset escapes discard stale prefixes", () => {
  const tracker = new TerminalVtPrefix(); tracker.feed("\x1b]unfinished\x1b"); tracker.feed("[3"); assert.equal(tracker.prefix,"\x1b[3");
  tracker.feed("1m"); assert.equal(tracker.prefix, ""); tracker.feed("\x1b(0"); assert.equal(tracker.prefix, "");
  tracker.feed("\x1bPunfinished"); tracker.feed("\x18"); assert.equal(tracker.prefix, "");
  tracker.feed("\x1b\n[31"); assert.equal(tracker.prefix, "\x1b[31"); tracker.reset(); assert.equal(tracker.prefix, "");
});
test("unfinished control budgets fail without retaining unbounded input", () => {
  const tracker = new TerminalVtPrefix(64); assert.throws(() => tracker.feed("\x1b]" + "x".repeat(64)), /预算/u); assert.equal(tracker.prefix, "");
});
