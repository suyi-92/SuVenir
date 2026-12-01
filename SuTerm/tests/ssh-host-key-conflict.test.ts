import assert from "node:assert/strict";
import test from "node:test";
import { parseSshHostKeyConflict } from "../src/ssh-host-key-conflict.ts";

test("parseSshHostKeyConflict summarizes Windows OpenSSH known_hosts conflicts cleanly", () => {
  const raw = [
    "SSH transport 已断开: @@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @",
    "@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@",
    "IT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!",
    "The fingerprint for the ED25519 key sent by the remote host is SHA256:S607dEVFtpKJyU4ltf7zxmAGIGYvPQ/dngXIDAzQn4.",
    "Offending ED25519 key in C:\\\\Users\\\\suyi/.ssh/known_hosts:273",
    "Host key for 216.36.89.73 has changed and you have requested strict checking.",
    "Host key verification failed.",
  ].join(" ");

  const conflict = parseSshHostKeyConflict(raw);
  assert.deepEqual(conflict, {
    target: "216.36.89.73",
    location: "known_hosts:273",
    summary: "远端主机密钥已变更（known_hosts:273 指纹冲突），请核实后清除旧指纹再重连",
  });
});

test("parseSshHostKeyConflict strips brackets and port from non-default SSH port targets", () => {
  const conflict = parseSshHostKeyConflict(
    "SSH transport 已断开：Offending ED25519 key in /home/demo/.ssh/known_hosts2:18 Host key for [2001:db8::9]:65332 has changed and you have requested strict checking. Host key verification failed.",
  );
  assert.deepEqual(conflict, {
    target: "2001:db8::9",
    location: "known_hosts2:18",
    summary: "远端主机密钥已变更（known_hosts2:18 指纹冲突），请核实后清除旧指纹再重连",
  });
});

test("parseSshHostKeyConflict ignores ordinary SSH disconnect messages", () => {
  assert.equal(parseSshHostKeyConflict("SSH transport 已断开，原 channel 已结束"), null);
  assert.equal(parseSshHostKeyConflict("Connection timed out"), null);
  assert.equal(parseSshHostKeyConflict(""), null);
});
