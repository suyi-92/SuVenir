import assert from "node:assert/strict";
import test from "node:test";
import { resolveQuickConnection, formatQuickTarget } from "../src/quick-connection.ts";
import type { Host } from "../src/hosts.ts";

const saved: Host = {
  id: "lab", name: "测试服务器", address: "10.0.0.8", user: "dev", port: 2222,
  group: "测试", note: "", auth: "dedicated", keyPath: "C:\\keys\\lab",
};
const alias: Host = {
  ...saved, id: "ssh-config:jump_target", name: "jump_target", sshAlias: "jump_target", auth: "default",
};

test("saved names, config names and explicit matching endpoints keep their original identities", () => {
  for (const text of ["测试服务器", "10.0.0.8", "dev@10.0.0.8:2222", "ssh -p 2222 dev@10.0.0.8"]) {
    assert.deepEqual(resolveQuickConnection(text, [saved]), { kind: "existing", host: saved }, text);
  }
  for (const text of ["JUMP_TARGET", "ssh jump_target"]) {
    assert.deepEqual(resolveQuickConnection(text, [alias]), { kind: "existing", host: alias }, text);
  }
  assert.equal(resolveQuickConnection("dev@10.0.0.8", [saved]).kind, "temporary");
  assert.equal(resolveQuickConnection("10.0.0.8", [{ ...saved, removed: true }]).kind, "temporary");
  assert.deepEqual(resolveQuickConnection("dev@10.0.0.8:2222", [saved, alias]), { kind: "ambiguous", hosts: [saved, alias] });
});

test("OpenSSH receives explicit alias options and resolves unspecified user or port itself", () => {
  for (const text of ["dev@jump_target", "ssh ops@jump_target", "ssh unknown_alias.example"]) {
    const address = text.endsWith("jump_target") ? "jump_target" : "unknown_alias.example";
    const user = text.startsWith("dev@") ? "dev" : text.includes("ops@") ? "ops" : "";
    assert.deepEqual(resolveQuickConnection(text, [alias]), {
      kind: "temporary", target: { user, address, port: 22, useConfigPort: true },
    });
  }
  for (const text of ["ssh -p 22 dev@jump_target", "dev@jump_target:22", "ssh -p 2222 dev@jump_target"]) {
    assert.deepEqual(resolveQuickConnection(text, [alias]), {
      kind: "temporary", target: { user: "dev", address: "jump_target", port: text.includes("2222") ? 2222 : 22 },
    });
  }
  assert.equal(formatQuickTarget({ user: "dev", address: "jump_target", port: 22 }), "dev@jump_target:22");
  assert.equal(formatQuickTarget({ user: "dev", address: "jump_target", port: 22, useConfigPort: true }), "dev@jump_target");
});

test("recognized addresses and the limited SSH syntax yield structured fields", () => {
  for (const [input, user, address, port] of [
    ["dev@box", "dev", "box", 22],
    ["ssh box", "", "box", 22],
    ["198.51.100.2", "", "198.51.100.2", 22],
    ["suterm.example:2222", "", "suterm.example", 2222],
    ["ssh -p 2222 dev@10.0.0.8", "dev", "10.0.0.8", 2222],
    ["dev@[2001:db8::4]:2200", "dev", "2001:db8::4", 2200],
    ["ssh -p 2222 dev@[fe80::a%12]", "dev", "fe80::a%12", 2222],
    ["2001:db8::1", "", "2001:db8::1", 22],
  ] as const) {
    const target = { user, address, port, ...(port === 22 && { useConfigPort: true as const }) };
    assert.deepEqual(resolveQuickConnection(input, []), { kind: "temporary", target }, input);
    if (address !== "box" || user) assert.deepEqual(resolveQuickConnection(formatQuickTarget(target), []), { kind: "temporary", target });
  }
  assert.deepEqual(resolveQuickConnection("dev@[2001:db8:0::4]:2222", [{ ...saved, address: "2001:db8::4" }]), {
    kind: "existing", host: { ...saved, address: "2001:db8::4" },
  });
});

test("ordinary searches, options, command text and malformed endpoints never start a connection", () => {
  for (const input of ["", "   ", "dev", "主机 备注", "开发", "测试服"]) {
    assert.deepEqual(resolveQuickConnection(input, [saved]), { kind: "search" });
  }
  for (const input of [
    "ssh -i id user@box", "ssh -o ProxyCommand=sample user@box", "ssh -P 22 user@box", "ssh -p 0 box",
    "ssh -p 65536 dev@box", "ssh -p 23 dev@box:23", "ssh dev@box whoami",
    "dev@box;echo", "dev@$(echo)", "dev@`echo`", "dev@box && echo", "ssh -bad", "user@@box",
    "@box", "user@bad..box", "dev@999.1.1.1", "dev@[1::2::3]", "dev@[example]:22", "dev@[::1]:",
    "dev@box\n", "dev@box\r\necho", "dev@box\u0000", "user@/tmp/shell", "u@box:1e2",
  ]) {
    assert.equal(resolveQuickConnection(input, [saved]).kind, "invalid", input);
  }
});
