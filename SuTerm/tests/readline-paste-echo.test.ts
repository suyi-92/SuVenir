import assert from "node:assert/strict";
import test from "node:test";
import { ReadlinePasteEcho, singleLineBracketedPaste } from "../src/readline-paste-echo.ts";

test("single-line bracketed paste accepts soft wraps and excludes control characters", () => {
  const wrap = (text: string) => `\x1b[200~${text}\x1b[201~`;
  assert.equal(singleLineBracketedPaste(wrap("中文 paste"), 15), "中文 paste");
  for (const input of ["abc", wrap(""), wrap("x\ry"), wrap("x\ty"), wrap("x\x1by"), wrap("\ud800"), wrap("x").concat("\r")]) {
    assert.equal(singleLineBracketedPaste(input, 15), undefined);
  }
  assert.equal(singleLineBracketedPaste(wrap("边界"), 4), "边界");
  assert.equal(singleLineBracketedPaste(wrap("折行，𠮷"), 1), "折行，𠮷");
  assert.equal(singleLineBracketedPaste(wrap("abc"), 2), "abc");
  assert.equal(singleLineBracketedPaste(wrap("abc"), 0), undefined);
  assert.equal(singleLineBracketedPaste(wrap("a".repeat(513)), 100), undefined);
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

const inverse = "\x1b[7m";
const normal = "\x1b[27m";
const highlighted = (text: string) => inverse + text + normal;

test("wrapped Bash echoes match both captured locales at every stream boundary", () => {
  // Bash 5.2, 40 columns, 21 prompt cells. C replays the first glyph after CR.
  const first = ": abcdefghijklmnopq";
  const second = "rstuvwxyz0123456789abcdefghijklmnopqrstu";
  const third = "vwxyz0123";
  const actualOutput = highlighted("program output");
  for (const [text, raw] of [
    [first, highlighted(first) + " \r"],
    [first + "r", highlighted(first) + highlighted("r")],
    [first + "r", highlighted(first) + highlighted("r") + "\r" + highlighted("r")],
    [first + second + third, highlighted(first) + highlighted("r") + highlighted(second.slice(1))
      + highlighted("v") + highlighted(third.slice(1))],
    [first + second, highlighted(first) + highlighted("r") + "\r" + highlighted(second) + " \r"],
    [first + second + third, highlighted(first) + highlighted("r") + "\r" + highlighted(second)
      + highlighted("v") + "\r" + highlighted(third)],
  ] as const) {
    for (let offset = 1; offset < raw.length; offset++) {
      const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
      matcher.expect(text, () => true, "", 19, 40);
      const firstOutput = matcher.display(raw.slice(0, offset));
      const secondOutput = matcher.display(raw.slice(offset) + actualOutput);
      assert.equal(firstOutput + secondOutput, raw.replaceAll(inverse, "") + actualOutput);
    }
  }
});

test("wrapped UTF-8 Bash echoes preserve exact spacing, erasure and redraw at every byte boundary", () => {
  // Bash 5.2 C.UTF-8 PTY, 40 columns and a 21-cell prompt, unless specified.
  const prefix = "a".repeat(17);
  const padded = prefix + "a";
  const exact = padded + "a";
  const second = "b".repeat(37);
  const erase = "\x1b[K";
  const wrapBlank = " \r";
  const actualOutput = highlighted("普通反显");
  for (const [pasted, raw, available = 19] of [
    ["中文", highlighted("中文")],
    [prefix + "中", highlighted(prefix + "中") + wrapBlank],
    [prefix + "中，z", highlighted(prefix + "中") + highlighted("，") + highlighted("z")],
    [padded + "中，z", highlighted(padded + " ") + erase + highlighted("中") + highlighted("，z")],
    ["中，z", highlighted(" ") + erase + highlighted("中") + highlighted("，z"), 1],
    [exact + "中" + second + "，z", highlighted(exact) + highlighted("中")
      + highlighted(second + " ") + erase + highlighted("，") + highlighted("z")],
    [exact + "𠮷z", highlighted(exact) + highlighted("𠮷") + highlighted("z")],
    [exact + "e\u0301z", highlighted(exact) + highlighted("e") + highlighted("\u0301z")],
    [padded + "e\u0301z", highlighted(padded + "e") + wrapBlank + highlighted("\u0301z")],
    [padded + "中\u0301z", highlighted(padded + " ") + erase + highlighted("中") + highlighted("\u0301z")],
  ] as const) {
    const bytes = new TextEncoder().encode(raw);
    for (let offset = 1; offset < bytes.length; offset++) {
      const decoder = new TextDecoder();
      const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
      matcher.expect(pasted, () => true, "", available, 40);
      assert.equal(matcher.display(decoder.decode(bytes.subarray(0, offset), { stream: true })), "");
      assert.equal(matcher.display(decoder.decode(bytes.subarray(offset)) + actualOutput),
        raw.replaceAll(inverse, "") + actualOutput);
    }
  }
});

test("a wrapped Unicode echo must match its text, padding, erase and prompt position", () => {
  const prefix = "a".repeat(18);
  const raw = highlighted(prefix + " ") + "\x1b[K" + highlighted("中") + highlighted("，z");
  const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
  for (const [output, current] of [
    [raw.replace("，", "、"), true],
    [raw.replace(" \x1b[27m", "\x1b[27m"), true],
    [raw.replace("\x1b[K", "\x1b[1K"), true],
    [raw, false],
  ] as const) {
    matcher.expect(prefix + "中，z", () => current, "", 19, 40);
    assert.equal(matcher.display(output), output);
  }
});

test("an edge-plus-one UTF-8 echo displays immediately and its optional replay checks the advanced cursor", () => {
  const raw = highlighted("one") + highlighted("x");
  const replay = "\r" + highlighted("x");
  const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
  let cursorAdvance = 0;
  matcher.expect("onex", (advance = 0) => advance === cursorAdvance, "", 3, 40);
  assert.equal(matcher.display(raw), raw.replaceAll(inverse, ""));
  cursorAdvance = 4;
  assert.equal(matcher.display(replay), "\rx" + normal);
  cursorAdvance = 0;
  matcher.expect("onex", (advance = 0) => advance === cursorAdvance, "", 3, 40);
  assert.equal(matcher.display(raw), raw.replaceAll(inverse, ""));
  assert.equal(matcher.display(replay), replay);
});

test("wrong wrap geometry and ordinary inverse output remain intact", () => {
  const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
  const text = "onexyz";
  for (const raw of [highlighted(text), highlighted("on") + highlighted("e") + highlighted("xyz"),
    highlighted("one") + highlighted("x") + "\r" + highlighted("ayz")]) {
    matcher.expect(text, () => true, "", 3, 40);
    assert.equal(matcher.display(raw), raw);
  }
  const exact = highlighted("one");
  matcher.expect("one", () => true, "", 3, 40);
  assert.equal(matcher.display(exact), "");
  assert.equal(matcher.display(highlighted("program output")), exact + highlighted("program output"));
});

test("a same-row paste burst can cross the margin on its last echo", () => {
  const first = ": 0000000000";
  const second = " abcdefghijklmnopq";
  const repaint = "\b".repeat(first.length) + first;
  const raw = highlighted(first) + repaint + highlighted(" abcdef") + highlighted("g") + highlighted("hijklmnopq");
  for (let offset = 1; offset < raw.length; offset++) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(first, () => true, "", 19, 40);
    assert.equal(matcher.append(second), true);
    assert.equal(matcher.append(" fallback"), false);
    assert.equal(matcher.display(raw.slice(0, offset)), "");
    assert.equal(matcher.display(raw.slice(offset)), raw.replaceAll(inverse, ""));
  }
});
