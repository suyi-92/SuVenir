import test from "node:test";
import assert from "node:assert/strict";
import {
  TerminalBytePipeline,
  TerminalCodec,
  type TerminalEncoding,
} from "../src/terminal-protocols.ts";

test("terminal codecs encode and incrementally decode every supported legacy character set", () => {
  const cases: Array<[TerminalEncoding, string]> = [
    ["utf-8", "中文日本語한국어😀"],
    ["gb18030", "中文𠀀"],
    ["gbk", "中文"],
    ["big5", "漢字"],
    ["shift-jis", "日本語"],
    ["euc-jp", "日本語"],
    ["euc-kr", "한국어"],
    ["windows-1252", "café €"],
  ];
  for (const [encoding, text] of cases) {
    const codec = new TerminalCodec(encoding);
    const bytes = codec.encode(text);
    let result = "";
    for (const byte of bytes) result += codec.decode(Uint8Array.of(byte));
    result += codec.finish();
    assert.equal(result, text, encoding);
  }
});

test("encoding errors and decoder tails are explicit", () => {
  const issues: string[] = [];
  const codec = new TerminalCodec("utf-8", (issue) => issues.push(issue.type));
  assert.equal(codec.decode(Uint8Array.of(0xe4)), "");
  assert.equal(codec.setEncoding("gbk"), "�");
  assert.throws(() => codec.encode("😀"), /无法无损/);
  assert.equal(codec.decode(Uint8Array.of(0xff)), "�");
  assert.deepEqual(issues, [
    "incomplete-sequence",
    "unencodable",
    "invalid-input",
  ]);
});

test("binary transfer filtering precedes codec and replay bypasses local transfers", async () => {
  const observed: number[][] = [];
  const text: string[] = [];
  let pipeline: TerminalBytePipeline;
  pipeline = new TerminalBytePipeline({
    encoding: "gbk",
    onText: (value) => text.push(value),
    transfer: {
      feed: (bytes) => {
        observed.push(Array.from(bytes));
        pipeline.feedDisplay(bytes.subarray(2));
      },
      dispose: () => undefined,
    },
  });
  const input = Uint8Array.of(0, 255, 0xd6, 0xd0);
  await pipeline.feed(input);
  assert.deepEqual(observed, [[0, 255, 214, 208]]);
  assert.equal(text.join(""), "中");
  await pipeline.feed(Uint8Array.of(0x41), true);
  assert.equal(observed.length, 1);
  assert.equal(text.join(""), "中A");
});

test("ordinary ANSI output stays in one display write per frame", async () => {
  const writes: string[] = [];
  const input = "\x1b[31mroot\x1b[0m:~# \x1b[7mNov\x1b[27m";
  const pipeline = new TerminalBytePipeline({ onText: (value) => { writes.push(value); } });
  await pipeline.feed(new TextEncoder().encode(input));
  assert.deepEqual(writes, [input]);
});

test("Kitty APC is chunk safe and its asynchronous work retains channel credit", async () => {
  const text: string[] = [];
  const packets: string[] = [];
  let release: () => void = () => undefined;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pipeline = new TerminalBytePipeline({
    onText: (value) => text.push(value),
    onKitty: async (bytes) => {
      packets.push(new TextDecoder().decode(bytes));
      await blocked;
    },
  });
  await pipeline.feed(new TextEncoder().encode("hello\x1b_"));
  let finished = false;
  const work = pipeline
    .feed(new TextEncoder().encode("Gi=7,a=q;AAAA\x1b\\world"))
    .then(() => {
      finished = true;
    });
  await Promise.resolve();
  assert.equal(finished, false);
  release();
  await work;
  assert.deepEqual(packets, ["i=7,a=q;AAAA"]);
  assert.equal(text.join(""), "helloworld");
});

test("tmux DCS passthrough unescapes Kitty before the text codec", async () => {
  const packets: string[] = [];
  let text = "";
  const pipeline = new TerminalBytePipeline({
    onText: (value) => {
      text += value;
    },
    onKitty: (bytes) => {
      packets.push(new TextDecoder().decode(bytes));
    },
  });
  const wrapped = "before\x1bPtmux;\x1b\x1b_Gi=1;AAAA\x1b\x1b\\\x1b\\after";
  for (const byte of new TextEncoder().encode(wrapped))
    await pipeline.feed(Uint8Array.of(byte));
  assert.deepEqual(packets, ["i=1;AAAA"]);
  assert.equal(text, "beforeafter");
});

test("oversized APC discards the entire remainder across chunks until ST", async () => {
  const errors: string[] = [];
  let text = "";
  let images = 0;
  const pipeline = new TerminalBytePipeline({
    maxControlBytes: 32,
    onText: (value) => {
      text += value;
    },
    onError: (value) => errors.push(value),
    onKitty: () => {
      images++;
    },
  });
  await pipeline.feed(
    new TextEncoder().encode("start\x1b_Gi=1;" + "A".repeat(40)),
  );
  await pipeline.feed(new TextEncoder().encode("binary\x1b[31m"));
  await pipeline.feed(new TextEncoder().encode("\x1b\\end"));
  assert.equal(text, "startend");
  assert.equal(images, 0);
  assert.equal(errors.length, 1);
});

test("pending APC and tmux passthrough prefixes replay byte faithfully", async () => {
  for (const prefix of ["\x1b", "\x1b_Gi=1;AAAA", "\x1bPtmux;\x1b\x1b_Gi=1;AAAA"]) {
    const pipeline = new TerminalBytePipeline({ onText: () => undefined });
    await pipeline.feed(new TextEncoder().encode(prefix));
    assert.equal(pipeline.replayPrefix(), prefix);
    pipeline.reset();
    assert.equal(pipeline.replayPrefix(), "");
  }
  const pipeline = new TerminalBytePipeline({ onText: () => undefined, maxControlBytes: 32 });
  await pipeline.feed(new TextEncoder().encode("\x1b_G" + "A".repeat(40)));
  assert.throws(() => pipeline.replayPrefix(), /超/u);
});

test("one MiB unknown APC and Kitty without a handler preserve the following stream", async () => {
  for (const header of ["\x1b_X", "\x1b_G"]) {
    let text = "";
    const pipeline = new TerminalBytePipeline({ onText: (value) => { text += value; } });
    const input = header + "A".repeat(1024 * 1024) + "\x1b\\tail";
    await pipeline.feed(new TextEncoder().encode(input));
    assert.equal(text, input);
    assert.equal(pipeline.replayPrefix(), "");
    await pipeline.feed(new TextEncoder().encode("-after"));
    assert.equal(text, input + "-after");
  }
});
