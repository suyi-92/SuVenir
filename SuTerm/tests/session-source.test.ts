import assert from "node:assert/strict";
import test from "node:test";
import type { Host } from "../src/hosts.ts";
import { sshCommand } from "../src/hosts.ts";
import { availableSshAlias, sameQuickTarget, temporarySaveTarget } from "../src/session-source.ts";

const implicit: Host = { id: "quick-ssh:1", name: "example", address: "example", user: "", port: 22,
  useConfigPort: true, group: "临时连接", note: "" };

test("implicit and explicit port 22 have different identities, commands and saved destinations", () => {
  const explicit = { ...implicit, useConfigPort: undefined, user: "dev" };
  assert.equal(sameQuickTarget(implicit, { ...implicit }), true);
  assert.equal(sameQuickTarget(implicit, { ...implicit, useConfigPort: undefined }), false);
  assert.doesNotMatch(sshCommand(implicit), / -p | -l /);
  assert.match(sshCommand(explicit), /-p 22 -l 'dev'/);
  assert.equal(temporarySaveTarget(implicit), null);
  assert.equal(temporarySaveTarget(implicit, { user: ["dev"], port: ["0"] }), null);
  const effective = { hostname: ["internal.example"], user: ["actual"], port: ["2222"] };
  assert.deepEqual(temporarySaveTarget(implicit, effective), { address: "internal.example", user: "actual", port: 2222 });
  assert.deepEqual(temporarySaveTarget(explicit, effective), { address: "internal.example", user: "dev", port: 22 });
});

test("save aliases are valid for IPv6 and avoid existing OpenSSH declarations case-insensitively", () => {
  assert.equal(availableSshAlias("fe80::abc%3", ["FE80-ABC-3", "fe80-abc-3-2"]), "fe80-abc-3-3");
});
