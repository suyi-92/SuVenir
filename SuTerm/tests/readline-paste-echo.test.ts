import assert from "node:assert/strict";
import test from "node:test";
import { ReadlinePasteEcho, singleLineBracketedPaste } from "../src/readline-paste-echo.ts";

test("only unwrapped single-line bracketed input can start a paste-echo match", () => {
  const wrap = (text: string) => `\x1b[200~${text}\x1b[201~`;
  assert.equal(singleLineBracketedPaste(wrap("中文 paste"), 15), "中文 paste");
  for (const input of ["abc", wrap(""), wrap("x\ry"), wrap("x\ty"), wrap("x\x1by"), wrap("x").concat("\r")]) {
    assert.equal(singleLineBracketedPaste(input, 15), undefined);
  }
  assert.equal(singleLineBracketedPaste(wrap("边界"), 4), undefined);
});

test("an exact split paste echo loses only its opening reverse attribute", () => {
  const echoed = "\x1b[7m218.19\x1b[27m";
  for (let offset = 1; offset < echoed.length; offset++) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect("218.19", () => true);
    assert.equal(matcher.display(echoed.slice(0, offset)), "");
    assert.equal(matcher.display(echoed.slice(offset) + "\x1b[7mnormal program output\x1b[27m"),
      "218.19\x1b[27m\x1b[7mnormal program output\x1b[27m");
  }
});

test("mismatched and interrupted echoes preserve the original terminal stream", () => {
  const chunks: string[] = [];
  const matcher = new ReadlinePasteEcho(text => chunks.push(text));
  matcher.expect("uptime", () => true);
  assert.equal(matcher.display("\x1b[7mupt"), "");
  assert.equal(matcher.display("own\x1b[27m"), "\x1b[7muptown\x1b[27m");
  matcher.expect("uptime", () => true);
  assert.equal(matcher.display("\x1b[7mup"), "");
  matcher.release();
  assert.deepEqual(chunks, ["\x1b[7mup"]);
  assert.equal(matcher.display("time\x1b[27m"), "time\x1b[27m");
});

test("successive Bash pastes preserve the exact prior-region repaint and remove only the new inverse", () => {
  // Captured from Bash 5 Readline in a PTY, with two successive bracketed ` Nov` pastes.
  const repaint = "\b\b\b\b Nov";
  const echoed = repaint + "\x1b[7m Nov\x1b[27m";
  for (let offset = 1; offset < echoed.length; offset++) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(" Nov", () => true, " Nov");
    assert.equal(matcher.display(echoed.slice(0, offset)), "");
    assert.equal(matcher.display(echoed.slice(offset)), repaint + " Nov\x1b[27m");
  }
});

test("a repaint must exactly match visible command cells and remain at the original cursor", () => {
  for (const [command, current, output] of [
    [" Nov", true, "\b\b\b\b Bad\x1b[7m Nov\x1b[27m"],
    [" Nov", true, "\b\b\b\b\b Nov\x1b[7m Nov\x1b[27m"],
    [" Nov", false, "\b\b\b\b Nov\x1b[7m Nov\x1b[27m"],
  ] as const) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(" Nov", () => current, command);
    assert.equal(matcher.display(output), output);
  }
});

test("a bounded burst matches coalesced and split echoes atomically", () => {
  const first = "\x1b[7m Nov\x1b[27m";
  const second = "\b\b\b\b Nov\x1b[7m Nov\x1b[27m";
  const original = first + second + second;
  const filtered = original.replaceAll("\x1b[7m", "");
  for (let offset = 1; offset < original.length; offset++) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(" Nov", () => true, "", 13);
    assert.equal(matcher.append(" Nov"), true);
    assert.equal(matcher.append(" Nov"), true);
    assert.equal(matcher.append("x"), false); // Reaches the last terminal column.
    assert.equal(matcher.display(original.slice(0, offset)), "");
    assert.equal(matcher.display(original.slice(offset)), filtered);
  }
});

test("an interrupted or mismatched burst releases the original echoes", () => {
  const original = "\x1b[7m Nov\x1b[27m";
  const chunks: string[] = [];
  const matcher = new ReadlinePasteEcho(text => chunks.push(text));
  matcher.expect(" Nov", () => true);
  assert.equal(matcher.append(" Nov"), true);
  assert.equal(matcher.display(original), "");
  matcher.release();
  assert.deepEqual(chunks, [original]);
  matcher.expect(" Nov", () => true);
  assert.equal(matcher.append(" Nov"), true);
  assert.equal(matcher.display(original + "\x1b[7mother\x1b[27m"), original + "\x1b[7mother\x1b[27m");
});

test("Readline's exact ASCII insert-width repaint keeps its ICH sequence", () => {
  const repaint = "\b".repeat(6) + "\x1b[6@uptime";
  const original = repaint + "\x1b[7muptime\x1b[27m";
  for (let offset = 1; offset < original.length; offset++) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect("uptime", () => true, "uptime");
    assert.equal(matcher.display(original.slice(0, offset)), "");
    assert.equal(matcher.display(original.slice(offset)), repaint + "uptime\x1b[27m");
  }
  const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
  matcher.expect("uptime", () => true, "uptime");
  const wrongWidth = original.replace("[6@", "[5@");
  assert.equal(matcher.display(wrongWidth), wrongWidth);
  matcher.expect("uptime", () => true);
  assert.equal(matcher.append("uptime"), true);
  assert.equal(matcher.append("uptime"), true);
  const burst = "\x1b[7muptime\x1b[27m" + original.repeat(2);
  assert.equal(matcher.display(burst), burst.replaceAll("\x1b[7m", ""));
});
