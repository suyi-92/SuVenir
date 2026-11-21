import assert from "node:assert/strict";
import test from "node:test";
import { ReadlinePasteEcho, bracketedPasteText } from "../src/readline-paste-echo.ts";

const wrap = (text: string) => `\x1b[200~${text}\x1b[201~`;

test("bracketed paste text accepts soft wraps and excludes unsafe frame content", () => {
  assert.equal(bracketedPasteText(wrap("中文 paste"), 15), "中文 paste");
  for (const input of ["abc", wrap(""), wrap("x\ty"), wrap("x\x1by"), wrap("\ud800"), wrap("x").concat("\r")]) {
    assert.equal(bracketedPasteText(input, 15), undefined);
  }
  assert.equal(bracketedPasteText(wrap("边界"), 4), "边界");
  assert.equal(bracketedPasteText(wrap("折行，𠮷"), 1), "折行，𠮷");
  assert.equal(bracketedPasteText(wrap("abc"), 2), "abc");
  assert.equal(bracketedPasteText(wrap("abc"), 0), undefined);
  assert.equal(bracketedPasteText(wrap("a".repeat(16_384)), 100), "a".repeat(16_384));
  assert.equal(bracketedPasteText(wrap("a".repeat(16_385)), 100), undefined);
});

test("the bracketed frame must contain the entire multiline paste without a submit key", () => {
  for (const pasted of ["first\rsecond", "first\nsecond", "\rfirst\r\tsecond\r", "first\r\nsecond"]) {
    assert.equal(bracketedPasteText(wrap(pasted), 15), pasted);
    assert.equal(bracketedPasteText(wrap(pasted) + "\r", 15), undefined);
  }
  for (const pasted of ["\r\n", "x\ny\x00", "x\n\x1b[7my", "x\n" + "x".repeat(16_383)]) {
    assert.equal(bracketedPasteText(wrap(pasted), 15), undefined);
  }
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

test("multiline Readline echo strips only inverse across hard breaks, soft wraps and tabs", () => {
  // Bash 5.2.21 in an xterm-256color PTY, 40 columns and a 21-cell prompt.
  const hardBreak = "\r\n\r";
  const edge = "a".repeat(19);
  const wideEdge = "a".repeat(18);
  const unrelated = highlighted("program output");
  for (const [pasted, raw] of [
    ["foo\rbar", highlighted("foo") + hardBreak + highlighted("bar")],
    ["\nfoo\r\nbar\n", hardBreak + highlighted("foo") + "\r\n\r\n\r" + highlighted("bar") + hardBreak],
    ["中文\n试样", highlighted("中文") + hardBreak + highlighted("试样")],
    [edge + "\nz", highlighted(edge) + " " + hardBreak + highlighted("z")],
    [edge + "b\nz", highlighted(edge) + highlighted("b") + highlighted("\0") + hardBreak + highlighted("z")],
    [edge + "b\nz", highlighted(edge) + highlighted("b") + "\r" + highlighted("b") + hardBreak + highlighted("z")],
    [wideEdge + "中\n字", highlighted(wideEdge + " ") + "\x1b[K" + highlighted("中") + highlighted("\0") + hardBreak + highlighted("字")],
    [edge + "\u0301z\nq", highlighted(edge) + " \r" + highlighted("\u0301z") + hardBreak + highlighted("q")],
    ["\ta\n\tb", highlighted("   a") + hardBreak + highlighted("        b")],
    [edge + "\t\nz", highlighted(edge) + highlighted(" ") + highlighted("       \0") + hardBreak + highlighted("z")],
  ]) {
    const bytes = new TextEncoder().encode(raw);
    for (let offset = 1; offset < bytes.length; offset++) {
      const decoder = new TextDecoder();
      const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
      matcher.expect(pasted, () => true, "", 19, 40);
      assert.equal(matcher.display(decoder.decode(bytes.subarray(0, offset), { stream: true })), "");
      assert.equal(matcher.display(decoder.decode(bytes.subarray(offset)) + unrelated), raw.replaceAll(inverse, "") + unrelated);
    }
  }
});

test("a multiline echo preserves a prior repaint and rejects a wrong line or cursor", () => {
  const repaint = "\b".repeat(5) + "prior";
  const raw = repaint + highlighted("foo") + "\r\n\r" + highlighted("bar");
  const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
  matcher.expect("foo\rbar", () => true, "prior", 14, 40);
  assert.equal(matcher.append(" "), false);
  assert.equal(matcher.display(raw), raw.replaceAll(inverse, ""));
  for (const [output, current] of [
    [raw.replace("bar", "bad"), true],
    [raw.replace("\r\n\r", "\r\r"), true],
    [raw, false],
  ] as const) {
    matcher.expect("foo\rbar", () => current, "prior", 14, 40);
    assert.equal(matcher.display(output), output);
  }
});

test("an optional replay after a multiline echo checks the cursor after hard and soft wraps", () => {
  const edge = "a".repeat(19);
  const fullRow = "b".repeat(40);
  const raw = highlighted(edge) + " \r\n\r" + highlighted(fullRow) + highlighted("z");
  const replay = "\r" + highlighted("z");
  for (const [cursorAdvance, expected] of [[100, replay.replaceAll(inverse, "")], [19, replay]] as const) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(edge + "\r" + fullRow + "z", advance => advance === undefined || advance === cursorAdvance, "", 19, 40);
    assert.equal(matcher.display(raw), raw.replaceAll(inverse, ""));
    assert.equal(matcher.display(replay), expected);
  }
});

test("long multiline pastes over 512 chars strip inverse in both UTF-8 and C locales", () => {
  // Captured from Bash 5.2 in a 115x30 PTY with a 22-cell prompt (582 chars total).
  const longScript = [
    "# 1. 检查 qemu-ga 是否在运行，以及是否禁用了 guest-exec 等高危 RPC",
    "ps aux | grep -i '[q]emu-ga'",
    "systemctl status qemu-guest-agent --no-pager",
    "",
    "# 2. 检查 11 月 18 日以来的 qemu-ga 与系统日志（重点看 guest-exec 及关键词）",
    'journalctl -u qemu-guest-agent --since "2026-11-18" --no-pager | grep -Ei \'guest-exec|guest-file|\\.i3p|\\.i5q|epusdt|linghu|lhadmin|apkworkspace|base64\'',
    "grep -Eai 'qemu-ga|guest-exec|\\.i3p|\\.i5q|pay_linux' /var/log/qemu-ga* /var/log/syslog* /var/log/messages* 2>/dev/null | tail -n 50",
    "",
    "# 3. 检查临时目录隐藏文件残留与 SHA-256",
    "ls -la /dev/shm /tmp /var/tmp",
    "sha256sum /dev/shm/.i3p /tmp/.i3p /dev/shm/.i5q 2>/dev/null",
    "",
  ].join("\r");
  assert.ok(longScript.length > 512);
  assert.equal(bracketedPasteText(wrap(longScript), 93), longScript);

  const utf8Raw =
    highlighted("# 1. 检查 qemu-ga 是否在运行，以及是否禁用了 guest-exec 等高危 RPC") + "\r\n\r"
    + highlighted("ps aux | grep -i '[q]emu-ga'") + "\r\n\r"
    + highlighted("systemctl status qemu-guest-agent --no-pager") + "\r\n\r\n\r"
    + highlighted("# 2. 检查 11 月 18 日以来的 qemu-ga 与系统日志（重点看 guest-exec 及关键词）") + "\r\n\r"
    + highlighted('journalctl -u qemu-guest-agent --since "2026-11-18" --no-pager | grep -Ei \'guest-exec|guest-file|\\.i3p|\\.i5q|epusdt')
    + highlighted("|") + highlighted("linghu|lhadmin|apkworkspace|base64'\0") + "\r\n\r"
    + highlighted("grep -Eai 'qemu-ga|guest-exec|\\.i3p|\\.i5q|pay_linux' /var/log/qemu-ga* /var/log/syslog* /var/log/messages* 2>/dev/n")
    + highlighted("u") + highlighted("ll | tail -n 50\0") + "\r\n\r\n\r"
    + highlighted("# 3. 检查临时目录隐藏文件残留与 SHA-256") + "\r\n\r"
    + highlighted("ls -la /dev/shm /tmp /var/tmp") + "\r\n\r"
    + highlighted("sha256sum /dev/shm/.i3p /tmp/.i3p /dev/shm/.i5q 2>/dev/null") + "\r\n\r";

  const cLocaleRaw =
    highlighted("# 1. 检查 qemu-ga 是否在运行，以及是否禁用了 guest-exec 等高危 RPC") + "\r\n\r"
    + highlighted("ps aux | grep -i '[q]emu-ga'") + "\r\n\r"
    + highlighted("systemctl status qemu-guest-agent --no-pager") + "\r\n\r\n\r"
    + highlighted("# 2. 检查 11 月 18 日以来的 qemu-ga 与系统日志（重点看 guest-exec 及关键词）") + "\r\n\r"
    + highlighted('journalctl -u qemu-guest-agent --since "2026-11-18" --no-pager | grep -Ei \'guest-exec|guest-file|\\.i3p|\\.i5q|epusdt')
    + highlighted("|") + "\r" + highlighted("|linghu|lhadmin|apkworkspace|base64'") + "\r\n\r"
    + highlighted("grep -Eai 'qemu-ga|guest-exec|\\.i3p|\\.i5q|pay_linux' /var/log/qemu-ga* /var/log/syslog* /var/log/messages* 2>/dev/n")
    + highlighted("u") + "\r" + highlighted("ull | tail -n 50") + "\r\n\r\n\r"
    + highlighted("# 3. 检查临时目录隐藏文件残留与 SHA-256") + "\r\n\r"
    + highlighted("ls -la /dev/shm /tmp /var/tmp") + "\r\n\r"
    + highlighted("sha256sum /dev/shm/.i3p /tmp/.i3p /dev/shm/.i5q 2>/dev/null") + "\r\n\r";

  const unrelated = highlighted("program output");
  for (const raw of [utf8Raw, cLocaleRaw]) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(longScript, () => true, "", 93, 115, 30);
    // Split into realistic SSH chunks.
    const step = 97;
    let out = "";
    for (let offset = 0; offset < raw.length; offset += step) {
      out += matcher.display(raw.slice(offset, offset + step));
    }
    out += matcher.display(unrelated);
    assert.equal(out, raw.replaceAll(inverse, "") + unrelated);
  }
});

test("multiline paste exceeding viewport height matches plain scrolled rows and CR separators", () => {
  // Captured from Bash 5.2 when pasted lines overflow terminal rows.
  const unrelated = highlighted("program output");
  const cases: Array<[string, number, number, number, string]> = [
    [
      Array.from({ length: 15 }, (_, index) => `echo line_${index}`).join("\r"),
      18, 40, 8,
      "echo line_0\r\n\recho line_1\r\n\recho line_2\r\n\recho line_3\r\n\recho line_4\r\n\recho line_5\r\n\recho line_6\r\n\r"
      + highlighted("echo line_7") + "\r\n\r"
      + highlighted("echo line_8") + "\r"
      + highlighted("echo line_9") + "\r"
      + highlighted("echo line_10") + "\r"
      + highlighted("echo line_11") + "\r"
      + highlighted("echo line_12") + "\r"
      + highlighted("echo line_13") + "\r"
      + highlighted("echo line_14"),
    ],
    [
      ["echo 1", "echo " + "z".repeat(45), "echo 3", "echo 4"].join("\r"),
      27, 40, 3,
      "echo 1\r\n\recho " + "z".repeat(35)
      + highlighted("z") + highlighted("z".repeat(9) + "\0") + "\r\n\r"
      + highlighted("echo 3") + "\r"
      + highlighted("echo 4"),
    ],
  ];
  for (const [pasted, avail, cols, rows, raw] of cases) {
    const matcher = new ReadlinePasteEcho(() => assert.fail("Unexpected unfiltered output"));
    matcher.expect(pasted, () => true, "", avail, cols, rows);
    const out = matcher.display(raw.slice(0, 25)) + matcher.display(raw.slice(25) + unrelated);
    assert.equal(out, raw.replaceAll(inverse, "") + unrelated);
  }
});
