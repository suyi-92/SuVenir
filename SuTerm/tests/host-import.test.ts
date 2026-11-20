import assert from "node:assert/strict";
import test from "node:test";
import { importForeignHosts } from "../src/host-import.ts";
import { previewHostBackup, restoreHostBackup } from "../src/config-backup.ts";
import type { HostStorageAccess } from "../src/host-storage.ts";

const puttyRoot = "HKEY_CURRENT_USER\\Software\\SimonTatham\\PuTTY\\Sessions";
const reg = (...lines: string[]) => ["Windows Registry Editor Version 5.00", "", ...lines].join("\r\n");

test("reads PuTTY UTF-16LE names, SSH ports and account fields without retaining credentials or directives", () => {
  const raw = reg(
    `[${puttyRoot}\\Default%20Settings]`, '"HostName"="should-not-import"', '"UserName"="alice"', "",
    `[${puttyRoot}\\Engineering%20%F0%9F%94%90%25%%]`, '"HostName"="[2001:db8::55]"', '"UserName"="alice"',
    '"Protocol"="ssh"', '"PortNumber"=dword:000008ae', '"ProxyPassword"="demo-password"',
    '"PublicKeyFile"="C:\\\\private\\\\session.ppk"', '"RemoteCommand"="demo-command"', '"ProxyTelnetCommand"="demo-proxy"', "",
    `[${puttyRoot}\\NonSSH]`, '"HostName"="example.test"', '"UserName"="alice"', '"Protocol"="telnet"', "",
    `[${puttyRoot}\\NoUser]`, '"HostName"="example.test"', '"UserName"=""', "",
    "[HKEY_CURRENT_USER\\Software\\AnotherClient\\Sessions\\Other]", '"HostName"="unrelated.test"', '"UserName"="alice"',
  );
  const data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(raw, "utf16le")]);
  const actual = importForeignHosts(data, "putty");
  assert.deepEqual(actual, { hosts: [{
    id: "putty:0", name: "Engineering 🔐%%", address: "2001:db8::55", user: "alice", port: 2222, group: "PuTTY", note: "",
  }], skipped: 2 });
  for (const forbidden of ["demo-password", "session.ppk", "demo-command", "demo-proxy", "unrelated.test"]) {
    assert.equal(JSON.stringify(actual).includes(forbidden), false);
  }
});

test("skips ambiguous PuTTY sessions and rejects files from an unsupported registry format", () => {
  const raw = reg(
    `[${puttyRoot}\\Duplicate]`, '"HostName"="one.test"', '"UserName"="alice"',
    `[${puttyRoot}\\duplicate]`, '"HostName"="two.test"', '"UserName"="alice"',
    `[-${puttyRoot}\\Removed]`, '"HostName"="removed.test"', '"UserName"="alice"',
    `[${puttyRoot}\\MultipleNames]`, '"HostName"="one.test"', '"HOSTNAME"="two.test"', '"UserName"="alice"',
    `[${puttyRoot}\\InvalidPort]`, '"HostName"="one.test"', '"UserName"="alice"', '"PortNumber"=dword:00100000',
    `[${puttyRoot}\\SafeLiteral]`, '"HostName"="node.test"', '"UserName"="alice"',
  );
  const result = importForeignHosts(Buffer.from(raw), "putty");
  assert.deepEqual(result.hosts.map(host => host.address), ["node.test"]);
  assert.equal(result.skipped, 3);
  assert.throws(() => importForeignHosts(Buffer.from("some data"), "putty"), /无法识别/u);
  assert.throws(() => importForeignHosts(Uint8Array.of(0xff, 0xfe, 0xff), "putty"), /不支持此文件编码/u);
});

test("generic CSV uses a strict header and literal SSH destinations", () => {
  const raw = '\ufeffgroup,user,port,name,address\r\n'
    + '开发,alice,2200,"测试, 主机 ""一""",node.test\r\n'
    + ',bob,,IPv6,[2001:db8::70]\r\n'
    + 'blocked,alice,22,Option,-F /home/alice/test-config\r\n'
    + 'blocked,--proxy,22,Option,node.test\r\n'
    + 'blocked,alice,65536,Port,node.test\r\n'
    + 'blocked,alice,22,"Multiline\r\nname",node.test\r\n';
  const result = importForeignHosts(Buffer.from(raw), "csv");
  assert.deepEqual(result.hosts.map(({ name, address, user, port, group }) => ({ name, address, user, port, group })), [
    { name: '测试, 主机 "一"', address: "node.test", user: "alice", port: 2200, group: "开发" },
    { name: "IPv6", address: "2001:db8::70", user: "bob", port: 22, group: "导入的主机" },
  ]);
  assert.equal(result.skipped, 4);
  assert.throws(() => importForeignHosts(Buffer.from("name,address,user,password\nprivate,example.test,alice,secret"), "csv"), /CSV 表头/u);
  assert.throws(() => importForeignHosts(Buffer.from('name,address,user\n"open,node.test,alice'), "csv"), /引号尚未闭合/u);
});

test("migration previews source duplicates and persists as a single confirmed host merge", async () => {
  let raw: string | null = null;
  let writes = 0;
  const access: HostStorageAccess = {
    getStorage: () => ({ getItem: () => raw, setItem: (_key, value) => { raw = value; writes++; } }),
    withLock: async action => action(),
  };
  const parsed = importForeignHosts(Buffer.from("name,address,user\nA,same.test,alice\nB,same.test,alice"), "csv");
  const preview = previewHostBackup(parsed.hosts, access);
  assert.equal(preview.additions.length, 1);
  assert.equal(preview.conflicts.length, 1);
  assert.equal(writes, 0);
  const result = await restoreHostBackup(preview, access);
  assert.equal(result.ok, true);
  assert.equal(writes, 1);
  assert.notEqual(result.snapshot.hosts[0].id, parsed.hosts[0].id);
  assert.equal(result.snapshot.hosts[0].address, "same.test");
});
