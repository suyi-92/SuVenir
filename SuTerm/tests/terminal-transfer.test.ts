import test from "node:test";
import assert from "node:assert/strict";
import {
  TerminalTransferController,
  type TerminalTransferFiles,
  type TerminalTransferEndResult,
  type TerminalTransferEntry,
} from "../src/terminal-transfer.ts";

// Captured from the native tmux pane before its first rz header.
const nativeZrinit = Buffer.from(
  "727a0d0a1b5b3f323030346c0d727a2077616974696e6720746f20726563656976652e2a2a184230313030303030303233626535300d8a11",
  "hex",
);
const zrinitHeader = nativeZrinit.subarray(-21);
const zrqinitHeader = Buffer.from("**\x18B00000000000000\r\n\x11", "latin1");

function transferProbe(chooseUpload?: () => Promise<TerminalTransferEntry[]>) {
  const selections: string[] = [];
  const displayed: Buffer[] = [];
  const errors: string[] = [];
  const files: TerminalTransferFiles = {
    begin: async () => undefined,
    chooseUpload: async () => {
      selections.push("upload");
      return chooseUpload ? chooseUpload() : [];
    },
    chooseDownload: async () => {
      selections.push("download");
      return false;
    },
    read: async () => new Uint8Array(),
    create: async () => { throw new Error("Unexpected file creation"); },
    write: async () => undefined,
    finish: async () => undefined,
    finishUpload: async () => undefined,
    end: async () => ({ evidence: [], recordError: null }),
  };
  const controller = new TerminalTransferController({
    sendRaw: () => undefined,
    onTerminalBytes: bytes => displayed.push(Buffer.from(bytes)),
    createFiles: () => files,
    onError: message => errors.push(message),
  });
  return { controller, selections, displayed, errors };
}

async function settleTransfer() {
  await new Promise<void>(resolve => setImmediate(resolve));
}

function assertInitialHeaderDisplay(displayed: Buffer[], input: Buffer) {
  const output = Buffer.concat(displayed);
  // A split trailing XON can be consumed by the already-confirmed session.
  assert.ok(output.equals(input) || (input.at(-1) === 17 && output.equals(input.subarray(0, -1))));
}

async function waitForCancelledSelection(probe: ReturnType<typeof transferProbe>, count: number) {
  await new Promise<void>(resolve => {
    const check = () => {
      if (probe.selections.length >= count && probe.controller.getSnapshot().state === "cancelled") {
        unsubscribe();
        resolve();
      }
    };
    const unsubscribe = probe.controller.subscribe(check);
    check();
  });
  await settleTransfer();
}

test("ZMODEM initial headers survive every SSH and tmux split after ordinary output", async context => {
  context.mock.method(console, "debug", () => undefined);
  const asciiZrinit = Buffer.from(nativeZrinit);
  asciiZrinit[asciiZrinit.length - 2] = 10;
  const streams = [
    { bytes: nativeZrinit, direction: "upload" },
    { bytes: nativeZrinit.subarray(0, -1), direction: "upload" },
    { bytes: asciiZrinit, direction: "upload" },
    { bytes: Buffer.concat([nativeZrinit.subarray(0, -21), zrqinitHeader]), direction: "download" },
    { bytes: Buffer.concat([nativeZrinit.subarray(0, -21), zrqinitHeader.subarray(0, -1)]), direction: "download" },
  ];
  for (const { bytes, direction } of streams) {
    for (let split = 0; split <= bytes.length; split++) {
      const probe = transferProbe();
      try {
        await probe.controller.feed(bytes.subarray(0, split));
        await probe.controller.feed(bytes.subarray(split));
        await settleTransfer();
        assert.deepEqual(probe.selections, [direction], `split ${split} of ${bytes.toString("hex")}`);
        assertInitialHeaderDisplay(probe.displayed, bytes);
        assert.deepEqual(probe.errors, []);
      } finally { probe.controller.dispose(); }
    }
    const probe = transferProbe();
    try {
      for (const byte of bytes) await probe.controller.feed(Uint8Array.of(byte));
      await settleTransfer();
      assert.deepEqual(probe.selections, [direction]);
      assertInitialHeaderDisplay(probe.displayed, bytes);
      assert.deepEqual(probe.errors, []);
    } finally { probe.controller.dispose(); }
  }
});

test("a valid ZMODEM header after invalid CRC candidates is detected in the same input", async context => {
  context.mock.method(console, "debug", () => undefined);
  const invalid = Buffer.from(zrinitHeader);
  invalid[14] = invalid[14] === 48 ? 49 : 48;
  const bytes = Buffer.concat([nativeZrinit.subarray(0, -21), invalid, Buffer.from("ordinary **\x18B0"), invalid, zrinitHeader]);
  for (let split = 0; split <= bytes.length; split++) {
    const probe = transferProbe();
    try {
      await probe.controller.feed(bytes.subarray(0, split));
      await probe.controller.feed(bytes.subarray(split));
      await settleTransfer();
      assert.deepEqual(probe.selections, ["upload"], `split ${split}`);
      assertInitialHeaderDisplay(probe.displayed, bytes);
    } finally { probe.controller.dispose(); }
  }
  const probe = transferProbe();
  try {
    for (const byte of bytes) await probe.controller.feed(Uint8Array.of(byte));
    await settleTransfer();
    assert.deepEqual(probe.selections, ["upload"]);
    assertInitialHeaderDisplay(probe.displayed, bytes);
  } finally { probe.controller.dispose(); }
});

test("ordinary output and invalid ZMODEM prefixes display immediately with a bounded cache", async () => {
  const probe = transferProbe();
  const accepted: Buffer[] = [];
  const invalid = Buffer.from(zrinitHeader);
  invalid[14] = 48;
  const chunks = [Buffer.alloc(32 * 1024, 120), Buffer.from("**\x18B0"), invalid, Buffer.from(" tail\r\n")];
  try {
    for (const chunk of chunks) {
      await probe.controller.feed(chunk);
      accepted.push(chunk);
      assert.deepEqual(Buffer.concat(probe.displayed), Buffer.concat(accepted));
      assert.ok(Reflect.get(Reflect.get(probe.controller, "sentry"), "_cache").length <= 21);
    }
    await settleTransfer();
    assert.deepEqual(probe.selections, []);
  } finally { probe.controller.dispose(); }
});

test("disposing a partial ZMODEM header clears its cache and ignores the remaining bytes", async () => {
  const probe = transferProbe();
  await probe.controller.feed(nativeZrinit.subarray(0, -7));
  probe.controller.dispose();
  assert.equal(Reflect.get(Reflect.get(probe.controller, "sentry"), "_cache").length, 0);
  const displayed = Buffer.concat(probe.displayed);
  await probe.controller.feed(nativeZrinit.subarray(-7));
  await settleTransfer();
  assert.deepEqual(probe.selections, []);
  assert.deepEqual(Buffer.concat(probe.displayed), displayed);
});

test("an active ZMODEM session receives binary chunks without initial-header buffering", async context => {
  context.mock.method(console, "debug", () => undefined);
  let release!: (entries: TerminalTransferEntry[]) => void;
  const probe = transferProbe(() => new Promise(resolve => { release = resolve; }));
  try {
    await probe.controller.feed(nativeZrinit);
    await settleTransfer();
    const session = Reflect.get(probe.controller, "zsession");
    assert.ok(session);
    const consumed: Buffer[] = [];
    const consume = session.consume;
    session.consume = (bytes: number[]) => consumed.push(Buffer.from(bytes));
    const chunks = [Buffer.from([0, 255, 24, 42]), Buffer.alloc(64 * 1024, 90), zrinitHeader];
    try {
      for (const chunk of chunks) await probe.controller.feed(chunk);
      assert.deepEqual(consumed, chunks);
      assert.deepEqual(probe.selections, ["upload"]);
    } finally { session.consume = consume; }
  } finally {
    release?.([]);
    await settleTransfer();
    probe.controller.dispose();
  }
});

test("trzsz cancellation and successive ZMODEM directions retain fragmented detection", { timeout: 5000 }, async context => {
  context.mock.method(console, "debug", () => undefined);
  const probe = transferProbe();
  try {
    await probe.controller.feed(Buffer.from("::TRZSZ:TRANSFER:R:1.1.7:1234567890100\r\n"));
    await waitForCancelledSelection(probe, 1);
    for (const byte of nativeZrinit) await probe.controller.feed(Uint8Array.of(byte));
    await settleTransfer();
    assert.deepEqual(probe.selections, ["upload", "upload"]);
    await probe.controller.feed(Buffer.from("::TRZSZ:TRANSFER:R:1.1.7:1234567890200\r\n"));
    await waitForCancelledSelection(probe, 3);
    for (const byte of zrqinitHeader) await probe.controller.feed(Uint8Array.of(byte));
    await settleTransfer();
    assert.deepEqual(probe.selections, ["upload", "upload", "upload", "download"]);
    assert.deepEqual(probe.errors, []);
  } finally { probe.controller.dispose(); }
});

test("a journal failure preserves transfer evidence and exposes its durability error", async () => {
  const result: TerminalTransferEndResult = {
    evidence: [
      { name: "published", status: "completed", bytes: 3, residual: null },
      { name: "partial", status: "interrupted", bytes: 2, residual: "fixture.part" },
    ],
    recordError: "fixture journal replacement failed",
  };
  const files: TerminalTransferFiles = {
    begin: async () => undefined,
    chooseUpload: async () => [],
    chooseDownload: async () => true,
    read: async () => new Uint8Array(),
    create: async () => { throw new Error("Unexpected file creation"); },
    write: async () => undefined,
    finish: async () => undefined,
    finishUpload: async () => undefined,
    end: async () => result,
  };
  const controller = new TerminalTransferController({
    sendRaw: () => undefined,
    onTerminalBytes: () => undefined,
    createFiles: () => files,
  });
  try {
    await Reflect.get(controller, "start").call(controller, "trzsz", "download");
    await Reflect.get(controller, "end").call(controller, "interrupted", "Connection ended");
    const snapshot = controller.getSnapshot();
    assert.deepEqual(snapshot.evidence, result.evidence);
    assert.equal(snapshot.state, "interrupted");
    assert.match(snapshot.message, /本地证据持久化失败/u);
    assert.match(snapshot.message, /fixture journal replacement failed/u);
  } finally {
    controller.dispose();
  }
});

test("feed zero-copy fast path forwards colon-heavy ordinary output and still detects split trzsz and zmodem headers", async context => {
  context.mock.method(console, "debug", () => undefined);
  const probe = transferProbe();
  try {
    const ordinary = Buffer.from(
      "[22:30:01] vless://uuid@198.51.100.10:443?security=reality#SuRelay\r\nkey:value:::not-trzsz\r\n".repeat(8),
      "utf8",
    );
    await probe.controller.feed(ordinary);
    assert.equal(Buffer.concat(probe.displayed).toString("utf8"), ordinary.toString("utf8"));
    assert.deepEqual(probe.selections, []);

    probe.displayed.length = 0;
    const prefixPart1 = Buffer.from("lead-text::TRZSZ:TRAN", "utf8");
    const prefixPart2 = Buffer.from("SFER:S:1.1.7:1234567890300\r\n", "utf8");
    await probe.controller.feed(prefixPart1);
    assert.equal(Buffer.concat(probe.displayed).toString("utf8"), "lead-text");
    await probe.controller.feed(prefixPart2);
    await waitForCancelledSelection(probe, 1);
    assert.deepEqual(probe.selections, ["download"]);
  } finally {
    probe.controller.dispose();
  }

  const zmodemProbe = transferProbe();
  try {
    const largeLead = Buffer.alloc(64, 0x41);
    const splitPoint = 10;
    await zmodemProbe.controller.feed(
      Buffer.concat([largeLead, zrinitHeader.subarray(0, splitPoint)]),
    );
    await zmodemProbe.controller.feed(zrinitHeader.subarray(splitPoint));
    await settleTransfer();
    assert.deepEqual(zmodemProbe.selections, ["upload"]);
  } finally {
    zmodemProbe.controller.dispose();
  }
});

