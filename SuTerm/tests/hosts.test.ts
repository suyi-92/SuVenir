import assert from "node:assert/strict";
import test from "node:test";
import { isHost, mergeConfigHosts, sshCommand, sshRoute, type Host, type SshConfigHost } from "../src/hosts.ts";

const host: Host = {
  id: "host-a", name: "Host A", address: "192.0.2.10", port: 2202,
  user: "alice", group: "tests", note: "",
};

test("legacy hosts and each supported authentication mode remain valid", () => {
  assert.equal(isHost(host), true);
  assert.equal(isHost({ ...host, auth: "default" }), true);
  assert.equal(isHost({ ...host, auth: "common" }), true);
  assert.equal(isHost({ ...host, auth: "dedicated", keyPath: "C:\\Keys\\my private key" }), true);
});

test("route preferences retain legacy booleans and accept the explicit direct choice", () => {
  assert.equal(isHost({ ...host, useLocalProxy: true }), true);
  assert.equal(isHost({ ...host, useLocalProxy: false }), true);
  for (const useLocalProxy of ["true", 1, null, {}]) assert.equal(isHost({ ...host, useLocalProxy }), false);
  assert.equal(isHost({ ...host, sshRoute: "direct" }), true);
  for (const invalid of ["local", "config", true, null]) assert.equal(isHost({ ...host, sshRoute: invalid }), false);
  assert.equal(sshRoute({ ...host, useLocalProxy: false }), "config");
  assert.equal(sshRoute({ ...host, useLocalProxy: true }), "local");
  assert.equal(sshRoute({ ...host, useLocalProxy: true, sshRoute: "direct" }), "direct");
});

test("invalid authentication fields cannot enter the host archive", () => {
  for (const fields of [
    { auth: "password" }, { auth: null }, { auth: ["default"] },
    { auth: "dedicated" }, { auth: "dedicated", keyPath: "   " },
    { auth: "dedicated", keyPath: 7 }, { keyPath: null },
    { auth: "dedicated", keyPath: "C:\\Keys\\my\nkey" },
    { auth: "common", keyPath: "C:\\Keys\\my\u0000key" },
  ]) {
    assert.equal(isHost({ ...host, ...fields }), false, JSON.stringify(fields));
  }
});

test("the default command retains system identities and verifies host keys", () => {
  const command = sshCommand(host);
  assert.match(command, /-o StrictHostKeyChecking=ask/u);
  assert.match(command, /-o ConnectTimeout=20/u);
  assert.match(command, /-o ServerAliveInterval=15 -o ServerAliveCountMax=6 -o TCPKeepAlive=yes/u);
  assert.match(command, /-p 2202 -l 'alice' -- '192\.0\.2\.10'$/u);
  assert.doesNotMatch(command, /IdentityAgent|IdentitiesOnly|IdentityFile| -F /u);
});

test("common and dedicated keys select one identity without password fallback", () => {
  const keyPath = "C:\\Keys\\common key";
  const common = sshCommand({ ...host, auth: "common", keyPath: "C:\\Keys\\unused" }, keyPath);
  const dedicated = sshCommand({ ...host, auth: "dedicated", keyPath }, "C:\\Keys\\unused");
  assert.equal(common, dedicated);
  assert.match(common, /-F none -o IdentityAgent=none -o IdentitiesOnly=yes/u);
  assert.match(common, /-o PreferredAuthentications=publickey -o PasswordAuthentication=no -o KbdInteractiveAuthentication=no/u);
  assert.ok(common.includes("-o 'IdentityFile=\"C:\\Keys\\common key\"'"));
  assert.ok(!common.includes("unused"));
  assert.equal(sshCommand({ ...host, auth: "common" }), "请先设置所选登录方式的私钥路径。");
});

test("PowerShell arguments escape literal and typographic quotes without interpolation", () => {
  const keyPath = "C:\\Keys\\O'Brien’s ‘key’ $(Get-Item .) ` & key";
  const command = sshCommand({ ...host, auth: "dedicated", keyPath, user: "o'brien" });
  assert.ok(command.includes("-o 'IdentityFile=\"C:\\Keys\\O''Brien’’s ‘‘key’’ $(Get-Item .) ` & key\"'"));
  assert.ok(command.includes("-l 'o''brien'"));
});

test("identity configuration preserves literal percent tokens and embedded quotes", () => {
  const command = sshCommand({ ...host, auth: "dedicated", keyPath: 'C:\\Keys\\%literal "key" with spaces' });
  assert.ok(command.includes('-o \'IdentityFile="C:\\Keys\\%%literal \\"key\\" with spaces"\''));
  assert.doesNotMatch(command, / -i /u);
});

const config: SshConfigHost = {
  alias: "mesh-dev", address: "192.0.2.88", port: 2222, user: "config-user", identityFile: "~/.ssh/mesh",
};

test("config aliases are validated and default commands defer connection parameters to OpenSSH", () => {
  assert.equal(isHost({ ...host, sshAlias: "mesh-dev" }), true);
  for (const sshAlias of ["", "-bad", "!excluded", "bad host", "user@host", "all*", "dir/host", 2, null]) {
    assert.equal(isHost({ ...host, sshAlias }), false);
  }
  const command = sshCommand({ ...host, sshAlias: "mesh-dev" });
  assert.match(command, /-- 'mesh-dev'$/u);
  assert.doesNotMatch(command, / -p | -l |192\.0\.2\.10/u);
  assert.equal(isHost({ ...host, sshAlias: "mesh-dev", user: "Windows User" }), true);
  assert.equal(sshCommand({ ...host, sshAlias: "mesh-dev", user: "Windows User" }), command);
  const direct = sshCommand({ ...host, sshAlias: "mesh-dev", sshRoute: "direct" }, null, "C:\\SSH config");
  assert.match(direct, /-o ProxyCommand=none -o ProxyJump=none -o ControlPath=none -F 'C:\\SSH config' -- 'mesh-dev'$/u);
  assert.doesNotMatch(direct, / -p | -l | -F none/u);
  assert.doesNotMatch(command, /ProxyCommand|ProxyJump|ControlPath/u);
  const dedicated = sshCommand({ ...host, sshAlias: "mesh-dev", auth: "dedicated", keyPath: "C:\\Keys\\one" });
  assert.match(dedicated, /-p 2202 -l 'alice' -- '192\.0\.2\.10'$/u);
});

test("discovered hosts have stable identities and merge without mutating saved records", () => {
  const saved = [{ ...host }];
  const merged = mergeConfigHosts(saved, [config]);
  assert.deepEqual(merged[0], host);
  assert.equal(merged[1].id, "ssh-config:mesh-dev");
  assert.equal(merged[1].sshAlias, "mesh-dev");
  assert.equal(merged[1].port, 2222);
  assert.equal(merged[1].group, "SSH config");
  assert.equal(merged[1].keyPath, undefined);
  assert.deepEqual(saved, [host]);
  const caseSensitive = mergeConfigHosts([], [config, { ...config, alias: "MESH-DEV" }]);
  assert.equal(caseSensitive.length, 2);
  assert.notEqual(caseSensitive[0].id, caseSensitive[1].id);
  assert.equal(caseSensitive[1].sshAlias, "MESH-DEV");
});

test("saved config aliases use fresh previews and local overrides suppress duplicate discovery cards", () => {
  const aliasHost: Host = { ...host, name: "My name", sshAlias: "mesh-dev" };
  const merged = mergeConfigHosts([aliasHost], [config]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].name, "My name");
  assert.equal(merged[0].address, config.address);
  assert.equal(merged[0].user, config.user);
  assert.equal(aliasHost.address, host.address);
  const override: Host = { ...host, id: "ssh-config:mesh-dev" };
  assert.deepEqual(mergeConfigHosts([override], [config]), [override]);
});

test("an alias reused after multiple renames or deletion never claims an old tool identity", () => {
  const config = (alias:string) => ({alias,address:"test.example",user:"user",port:22});
  const first = mergeConfigHosts([], [config("x")])[0];
  const rename = (host:typeof first, alias:string) => ({...host,sshAlias:alias,configLinked:true});
  const saved = [rename(first,"y")];
  const second = mergeConfigHosts(saved,[config("y"),config("x")]).find(host=>host.sshAlias==="x")!;
  saved.push(rename(second,"z"));
  const third = mergeConfigHosts(saved,[config("x"),config("z"),config("y")]).find(host=>host.sshAlias==="x")!;
  const deleted = {...third,removed:true,configLinked:true};
  const fourth = mergeConfigHosts([...saved,deleted],[config("x"),config("z"),config("y")]).find(host=>host.sshAlias==="x")!;
  assert.equal(new Set([first,second,third,fourth].map(h=>h.id)).size,4);
});
