import test from "node:test";
import assert from "node:assert/strict";
import { parseOsc52CopyPayload } from "../src/terminal-osc52.ts";
import { TerminalBytePipeline } from "../src/terminal-protocols.ts";

test("parseOsc52CopyPayload decodes SuRelay-style vless links, UTF-8 Chinese, unpadded and wrapped Base64", () => {
  const vlessLink =
    "vless://2937b528-114b-4b47-a96e-58e49c740f21@203.0.113.42:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=abcDEF123_-xyz&sid=0123abcd&type=tcp#SuRelay-%E9%A6%99%E6%B8%AF%E8%8A%82%E7%82%B9";
  const encodedVless = Buffer.from(vlessLink, "utf8").toString("base64");
  assert.equal(parseOsc52CopyPayload(`c;${encodedVless}`), vlessLink);
  assert.equal(parseOsc52CopyPayload(`;${encodedVless}`), vlessLink);
  assert.equal(parseOsc52CopyPayload(`cp;${encodedVless}`), vlessLink);
  assert.equal(parseOsc52CopyPayload(`q;${encodedVless}`), vlessLink);
  assert.equal(parseOsc52CopyPayload(`cpq;${encodedVless}`), vlessLink);
  assert.equal(parseOsc52CopyPayload(`s0;${encodedVless}`), vlessLink);

  const chinese = "已复制订阅链接：中文节点 🚀";
  const unpadded = Buffer.from(chinese, "utf8").toString("base64").replace(/=+$/u, "");
  assert.equal(parseOsc52CopyPayload(`c;${unpadded}`), chinese);

  const wrapped = encodedVless.replace(/.{32}/gu, "$&\r\n  ");
  assert.equal(parseOsc52CopyPayload(`p;${wrapped}`), vlessLink);

  assert.equal(parseOsc52CopyPayload("c;"), "");
});

test("parseOsc52CopyPayload strictly rejects clipboard read queries, malformed payloads, and oversize payloads", () => {
  assert.equal(parseOsc52CopyPayload("c;?"), null);
  assert.equal(parseOsc52CopyPayload("p; ? "), null);
  assert.equal(parseOsc52CopyPayload(";?"), null);
  assert.equal(parseOsc52CopyPayload("?"), null);
  assert.equal(parseOsc52CopyPayload("no-semicolon"), null);
  assert.equal(parseOsc52CopyPayload("x;YWJj"), null);
  assert.equal(parseOsc52CopyPayload("c;a"), null);
  assert.equal(parseOsc52CopyPayload("c;not*valid*base64"), null);

  const big = Buffer.alloc(128, 0x61).toString("base64");
  assert.equal(parseOsc52CopyPayload(`c;${big}`, 128), "a".repeat(128));
  assert.equal(parseOsc52CopyPayload(`c;${big}`, 64), null);
});

test("TerminalBytePipeline unwraps tmux DCS passthrough OSC 52 sequences intact", async () => {
  const received: string[] = [];
  const pipeline = new TerminalBytePipeline({
    onText: (text) => {
      received.push(text);
    },
  });
  const link = "vless://example-node@198.51.100.9:443#SuRelay";
  const b64 = Buffer.from(link, "utf8").toString("base64");
  const passthrough = `before\x1bPtmux;\x1b\x1b]52;c;${b64}\x07\x1b\\after`;
  await pipeline.feed(new TextEncoder().encode(passthrough));

  const combined = received.join("");
  assert.equal(combined, `before\x1b]52;c;${b64}\x07after`);
  const match = combined.match(/\x1b\]52;([^\x07]*)\x07/u);
  assert.ok(match);
  assert.equal(parseOsc52CopyPayload(match[1]!), link);
});
