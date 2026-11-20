import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeTmuxOctal,
  parseTmuxLayout,
  parseTmuxPaneDisplayState,
  tmuxPaneDisplayControls,
  validateTmuxSnapshot,
  TmuxControlClient,
  TmuxControlPrelude,
  TmuxControlParser,
  type TmuxControlEvent,
} from "../src/tmux-control.ts";
const bytes = (value: string) => new TextEncoder().encode(value);

test("early tmux prelude retains every split remote attach byte", () => {
  const attach = "\x1bP1000p%begin 1 1 0\n%end 1 1 0\n%output %3 prompt\n";
  const prelude = new TmuxControlPrelude();
  for (const byte of bytes(attach)) prelude.append(Uint8Array.of(byte));
  assert.deepEqual(prelude.take(), bytes(attach));
  assert.deepEqual(prelude.take(), new Uint8Array());
});

test("early tmux prelude bounds buffering and cancellation discards a partial frame", () => {
  const prelude = new TmuxControlPrelude(32);
  prelude.append(bytes("\x1bP100"));
  prelude.clear();
  assert.deepEqual(prelude.take(), new Uint8Array());
  prelude.append(bytes("\x1bP1000p"));
  assert.throws(() => prelude.append(bytes("x".repeat(32))), /预算/u);
  assert.deepEqual(prelude.take(), new Uint8Array());
});

test("tmux octal decoding preserves all 256 pane byte values", () => {
  const encoded = Array.from(
    { length: 256 },
    (_, value) => `\\${value.toString(8).padStart(3, "0")}`,
  ).join("");
  assert.deepEqual(
    decodeTmuxOctal(encoded),
    Uint8Array.from({ length: 256 }, (_, index) => index),
  );
});

test("tmux preserves the native ZMODEM header's unescaped high byte at every split", () => {
  const wire = Buffer.from(
    "256f757470757420253230202a2a5c3033304230313030303030303233626535305c3031358a5c3032310d0a",
    "hex",
  );
  const expected = Uint8Array.from(Buffer.from("2a2a184230313030303030303233626535300d8a11", "hex"));
  for (let split = 0; split <= wire.length; split++) {
    const events: TmuxControlEvent[] = [];
    const parser = new TmuxControlParser(event => events.push(event));
    parser.feed(wire.subarray(0, split));
    parser.feed(wire.subarray(split));
    assert.deepEqual(events, [{ type: "output", paneId: "%20", bytes: expected }], `split ${split}`);
  }
});

test("tmux output variants preserve mixed raw and octal bytes with CRLF and DCS framing", () => {
  const expected = Uint8Array.from({ length: 256 }, (_, index) => index);
  const payload = Buffer.concat(Array.from(expected, byte =>
    byte < 32 || byte === 127 || byte === 92
      ? Buffer.from(`\\${byte.toString(8).padStart(3, "0")}`)
      : Buffer.from([byte]),
  ));
  for (const prefix of ["%output %3 ", "%extended-output %3 7 : ", "%extended-output %3 7 提示 : "]) {
    const output = prefix.startsWith("%output")
      ? { type: "output", paneId: "%3", bytes: expected }
      : { type: "output", paneId: "%3", age: 7, bytes: expected };
    for (const ending of ["\n", "\r\n"]) {
      for (const wrapped of [false, true]) {
        const wire = Buffer.concat([
          Buffer.from((wrapped ? "\x1bP1000p" : "") + prefix),
          payload,
          Buffer.from((wrapped ? "\x1b\\" : "") + ending),
        ]);
        for (let split = 0; split <= wire.length; split++) {
          const events: TmuxControlEvent[] = [];
          const parser = new TmuxControlParser(event => events.push(event));
          parser.feed(wire.subarray(0, split));
          parser.feed(wire.subarray(split));
          assert.deepEqual(events, [output], `${prefix}, ${JSON.stringify(ending)}, wrapped ${wrapped}, split ${split}`);
        }
        const events: TmuxControlEvent[] = [];
        const parser = new TmuxControlParser(event => events.push(event));
        for (const byte of wire) parser.feed(Uint8Array.of(byte));
        assert.deepEqual(events, [output]);
      }
    }
  }
});

test("tmux UTF8 notifications and response text retain capture and response priority", () => {
  const events: TmuxControlEvent[] = [];
  const parser = new TmuxControlParser(event => events.push(event));
  const stream = bytes(
    "\x1bP1000p%begin 1 9 0\r\n%output %3 retained\\377\r\n中文 😀\r\n%end 1 9 0\x1b\\\r\n%window-renamed @1 中文 😀\r\n",
  );
  for (const byte of stream) parser.feed(Uint8Array.of(byte));
  assert.equal(events.length, 2);
  assert.equal(events[0].type, "response");
  if (events[0].type === "response") assert.deepEqual(events[0].lines, ["%output %3 retained\\377", "中文 😀"]);
  assert.deepEqual(events[1], { type: "notification", name: "window-renamed", arguments: "@1 中文 😀" });
  assert.deepEqual(Buffer.from(decodeTmuxOctal("中文 😀\\000\\377")), Buffer.concat([Buffer.from("中文 😀"), Buffer.from([0, 255])]));
});

test("tmux response budgets count UTF8 wire bytes at the exact boundary", () => {
  const line = "界".repeat(5);
  const accepted: TmuxControlEvent[] = [];
  new TmuxControlParser(event => accepted.push(event), 32)
    .feed(bytes(`%begin 1 9 0\n${line}\n${line}\n%end 1 9 0\n`));
  assert.equal(accepted[0].type, "response");
  if (accepted[0].type === "response") assert.equal(accepted[0].size, 32);
  const rejected: TmuxControlEvent[] = [];
  new TmuxControlParser(event => rejected.push(event), 32)
    .feed(bytes(`%begin 1 9 0\n${line}\n${line}\nx\n%end 1 9 0\n`));
  assert.equal(rejected[0].type, "error");
});
test("tmux control parser survives every-byte boundaries and frames responses", () => {
  const events: TmuxControlEvent[] = [];
  const parser = new TmuxControlParser((event) => events.push(event));
  const stream =
    "\x1bP1000p%begin 1 9 0\r\nready\n%end 1 9 0\n%output %3 a\\000\\377\n%extended-output %3 7 : b\\033[31m\n";
  for (const byte of bytes(stream)) parser.feed(Uint8Array.of(byte));
  assert.equal(events[0].type, "response");
  assert.deepEqual(events[1], {
    type: "output",
    paneId: "%3",
    bytes: Uint8Array.of(97, 0, 255),
  });
  assert.deepEqual(events[2], {
    type: "output",
    paneId: "%3",
    age: 7,
    bytes: bytes("b\x1b[31m"),
  });
});
test("tmux layouts retain stable pane identities and reject trailing or oversized trees", () => {
  const layout = parseTmuxLayout(
    "abcd,120x40,0,0{59x40,0,0,7,60x40,60,0[60x19,60,0,8,60x20,60,20,9]}",
  );
  assert.equal(layout.direction, "horizontal");
  assert.equal(layout.children?.[0].paneId, "%7");
  assert.equal(layout.children?.[1].children?.[1].paneId, "%9");
  assert.throws(() => parseTmuxLayout("80x24,0,0,1junk"));
  assert.throws(() => parseTmuxLayout("0x24,0,0,1"));
});
test("commands queued before attach wait for its response and ignore duplicate command IDs", async () => {
  const sent: string[] = [];
  const client = new TmuxControlClient({
    send: (data) => {
      sent.push(new TextDecoder().decode(data));
    },
    onPaneBytes: () => undefined,
  });
  const command = client.command("display-message -p hello");
  assert.deepEqual(sent, []);
  client.feed(bytes("%begin 1 4 0\nattached\n%end 1 4 0\n"));
  assert.deepEqual(sent, ["display-message -p hello\n"]);
  client.feed(bytes("%begin 1 4 0\nold\n%end 1 4 0\n"));
  client.feed(bytes("%begin 2 5 0\nhello\n%end 2 5 0\n"));
  assert.deepEqual(await command, ["hello"]);
  client.dispose();
});
test("control responses and incomplete lines have bounded storage", () => {
  const events: TmuxControlEvent[] = [];
  const parser = new TmuxControlParser((event) => events.push(event), 32);
  parser.feed(bytes("x".repeat(100) + "\n%output %1 ok\n"));
  assert.equal(events[0].type, "error");
  assert.deepEqual(events[1], {
    type: "output",
    paneId: "%1",
    bytes: bytes("ok"),
  });
});

test("capture commits at its response boundary before following live output", async () => {
  let commandId = 2;
  const output: Array<{ text: string; replay: boolean; reset?: boolean }> = [];
  const state = "7,4,0,1,0,1,1,1,0,0,0,1,,0,1,,0,23,-1,-1";
  const client = new TmuxControlClient({
    send: (data) => {
      const command = new TextDecoder().decode(data);
      const capture = command.startsWith("capture-pane");
      const id = commandId++;
      queueMicrotask(() => client.feed(bytes(
        `%begin 1 ${id} 0\n${capture ? "history" : state}\n%end 1 ${id} 0\n` +
        (capture ? "%output %1 live\n" : ""),
      )));
    },
    onPaneBytes: (_id, data, replay, reset) =>
      output.push({ text: new TextDecoder().decode(data), replay, reset }),
  });
  client.feed(bytes("%begin 1 1 0\nattached\n%end 1 1 0\n"));
  await client.capture("%1");
  assert.equal(output[0].reset, true);
  assert.equal(output[0].replay, true);
  assert.match(output[0].text, /history$/u);
  assert.deepEqual(output[1], { text: "live", replay: false, reset: undefined });
  assert.equal(output[2].reset, false);
  assert.match(output[2].text, /\x1b\[5;8H$/u);
  assert.match(output[2].text, /\x1b\[\?66h/u);
  client.dispose();
});

test("pane display state validates geometry and retains exposed modes", () => {
  const pane = { width: 80, height: 24 };
  const value = "7,4,1,1,0,1,1,1,0,0,0,1,,0,1,,0,23,79,23";
  const state = parseTmuxPaneDisplayState(value, pane);
  assert.equal(state.alternate, true);
  assert.equal(state.savedX, 79);
  assert.equal(state.flags[9], undefined);
  assert.match(new TextDecoder().decode(tmuxPaneDisplayControls(state)), /\x1b\[5;8H$/u);
  assert.throws(() => parseTmuxPaneDisplayState(value.replace(/^7,4/u, "80,4"), pane));
  assert.throws(() => parseTmuxPaneDisplayState(value.replace(",23,79,23", ",99,79,23"), pane));
  assert.throws(() => parseTmuxPaneDisplayState("7,4", pane));
});

test("snapshot validation rejects duplicate identities and unsafe geometry", () => {
  const pane = { id: "%1", windowId: "@1", width: 80, height: 24, x: 0, y: 0, active: true, title: "" };
  const snapshot = { sessionId: "$1", sessionName: "", windows: [{ id: "@1", index: 0, name: "", active: true, layout: parseTmuxLayout("80x24,0,0,1") }], panes: [pane], connected: true, generation: 1 };
  validateTmuxSnapshot(snapshot);
  assert.throws(() => validateTmuxSnapshot({ ...snapshot, panes: [pane, pane] }), /duplicate/u);
  assert.throws(() => validateTmuxSnapshot({ ...snapshot, panes: [{ ...pane, width: 65535 }] }), /budget/u);
  assert.throws(() => validateTmuxSnapshot({ ...snapshot, panes: [{ ...pane, width: 79 }] }), /layout changed/u);
});
