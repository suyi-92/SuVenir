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
