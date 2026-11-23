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

test("feedDisplay zero-copy fast path preserves ANSI CSI, OSC 52, split ESC, and split multi-byte UTF-8/GB18030", async () => {
  let output = "";
  const pipeline = new TerminalBytePipeline({
    encoding: "utf-8",
    onText: (value) => {
      output += value;
    },
  });
  const sample =
    "\x1b[38;5;39m[12:34:56]\x1b[0m 连接就绪 🚀 \x1b]52;c;YWJj\x07\r\n第二行 ANSI \x1b[1;32mOK\x1b[0m\r\n";
  const encoded = new TextEncoder().encode(sample);
  for (let i = 0; i < encoded.length; i += 5) {
    await pipeline.feed(encoded.subarray(i, Math.min(i + 5, encoded.length)));
  }
  assert.equal(output, sample);

  let gbOutput = "";
  const gbPipeline = new TerminalBytePipeline({
    encoding: "gb18030",
    onText: (value) => {
      gbOutput += value;
    },
  });
  const gbCodec = new TerminalCodec("gb18030");
  const gbSample = "\x1b[33m中文宽字符输出测试𠀀\x1b[0m:ok";
  const gbBytes = gbCodec.encode(gbSample);
  for (let i = 0; i < gbBytes.length; i += 3) {
    await gbPipeline.feed(gbBytes.subarray(i, Math.min(i + 3, gbBytes.length)));
  }
  assert.equal(gbOutput, gbSample);
});

test("feedDisplay handles consecutive ESC before APC Kitty graphics and tmux DCS passthrough in single and split chunks", async () => {
  const encode = (s: string) => new TextEncoder().encode(s);

  for (const split of [false, true]) {
    let text = "";
    const kittyPayloads: string[] = [];
    const pipeline = new TerminalBytePipeline({
      onText: (value) => {
        text += value;
      },
      onKitty: (payload) => {
        kittyPayloads.push(new TextDecoder("ascii").decode(payload));
      },
    });
    if (!split) {
      await pipeline.feed(encode("pre\x1b\x1b_Gi=1;AAAA\x1b\\post"));
    } else {
      await pipeline.feed(encode("pre\x1b"));
      await pipeline.feed(encode("\x1b_Gi=1;AAAA\x1b\\post"));
    }
    assert.equal(text, "pre\x1bpost");
    assert.deepEqual(kittyPayloads, ["i=1;AAAA"]);
  }

  for (const split of [false, true]) {
    let text = "";
    const pipeline = new TerminalBytePipeline({
      onText: (value) => {
        text += value;
      },
    });
    if (!split) {
      await pipeline.feed(encode("lead\x1b\x1bPtmux;\x1b\x1b]52;c;YWJj\x07\x1b\\tail"));
    } else {
      await pipeline.feed(encode("lead\x1b"));
      await pipeline.feed(encode("\x1bPtmux;\x1b\x1b]52;c;YWJj\x07\x1b\\tail"));
    }
    assert.equal(text, "lead\x1b\x1b]52;c;YWJj\x07tail");
  }
});

