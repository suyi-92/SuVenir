"""Synthetic loopback maintenance acceptance using the production SFTP Actor.

Requires a prebuilt Rust test runner. Never starts Cargo or visits a user host.
"""
import argparse
import errno
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import posixpath
import stat
import threading
import time

import paramiko
from paramiko.sftp import CMD_EXTENDED, CMD_REMOVE

SPEC = importlib.util.spec_from_file_location("suterm_sftp_base", Path(__file__).with_name("sftp-files.py"))
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
ROOT = base.ROOT
SCENARIOS = ["maint-edit", "maint-edit-conflict", "maint-edit-unknown", "maint-chmod", "maint-chmod-denied", "maint-delete", "maint-delete-unknown", "maint-mirror-upload", "maint-mirror-download", "maint-mirror-copy-failure", "maint-mirror-reordered-failure"]
ORIGINAL = "原文😀\r\nsecond\rthird\nlast"
SUFFIX = "末尾X"

class Node(base.Node):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.atime = self.mtime

    def attributes(self, name=None):
        result = super().attributes(name)
        result.st_atime = self.atime
        return result

def directories(nodes, path):
    parent = posixpath.dirname(path)
    if parent and parent not in nodes:
        directories(nodes, parent)
    nodes[path] = base.Node(mode=stat.S_IFDIR | 0o755)

class MemoryFS(base.MemoryFS):
    def __init__(self, scenario):
        self.scenario = scenario
        self.lock = threading.RLock()
        self.failed = False
        self.nodes = {"/": base.Node(mode=stat.S_IFDIR | 0o755)}
        for path in ["/checkpoint", "/outside", "/checkpoint/delete/nested/empty", "/checkpoint/mirror", "/checkpoint/mirror/extra/deep"]:
            directories(self.nodes, path)
        self.nodes["/outside/guard"] = base.Node(b"OUTSIDE-MUST-REMAIN")
        self.nodes["/checkpoint/text.txt"] = base.Node(ORIGINAL.encode("utf-8"), mode=stat.S_IFREG | 0o6751)
        self.nodes["/checkpoint/utf16le.txt"] = base.Node(b"\xff\xfe" + ORIGINAL.encode("utf-16-le"))
        self.nodes["/checkpoint/utf16be.txt"] = base.Node(b"\xfe\xff" + ORIGINAL.encode("utf-16-be"))
        self.nodes["/checkpoint/link"] = base.Node(mode=stat.S_IFLNK | 0o777, target="/outside/guard")
        self.nodes["/checkpoint/delete/.hidden"] = base.Node(b"HIDDEN")
        self.nodes["/checkpoint/delete/nested/link"] = base.Node(mode=stat.S_IFLNK | 0o777, target="/outside/guard")
        for index in range(140):
            self.nodes[f"/checkpoint/delete/file-{index:03}"] = base.Node(str(index).encode())
        self.nodes["/checkpoint/mirror/same.txt"] = base.Node(b"SAME")
        self.nodes["/checkpoint/mirror/update.txt"] = base.Node(b"OLD!")
        self.nodes["/checkpoint/mirror/extra/deep/file"] = base.Node(b"EXTRA")
        self.nodes["/checkpoint/mirror/extra-link"] = base.Node(mode=stat.S_IFLNK | 0o777, target="/outside/guard")
        if "download" in scenario:
            for path in list(self.nodes):
                if path.startswith("/checkpoint/mirror/extra"):
                    del self.nodes[path]
            self.nodes["/checkpoint/mirror/update.txt"] = base.Node(b"NEW!")
            self.nodes["/checkpoint/mirror/new.txt"] = base.Node(b"NEW-FILE")
            directories(self.nodes, "/checkpoint/mirror/empty")

class Handle(base.FileHandle):
    def read(self, offset, length):
        result = super().read(offset, length)
        self.node.atime = int(time.time())
        return result

    def chattr(self, attr):
        assert attr.st_size is None and attr.st_uid is None and attr.st_gid is None and attr.st_atime is None and attr.st_mtime is None, "FSETSTAT changed unrelated fields"
        self.node.mode = stat.S_IFMT(self.node.mode) | (attr.st_mode & 0o7777)
        base.record("fsetstat-mode", scenario=self.fs.scenario, path=self.path, mode=self.node.mode)
        return paramiko.SFTP_OK

    def write(self, offset, data):
        if self.fs.scenario == "maint-edit-conflict" and ".suterm-edit-" in self.path and offset == 0:
            self.fs.nodes["/checkpoint/text.txt"].data = bytearray(b"EXTERNAL-CONCURRENT-WRITE")
            base.record("external-write", scenario=self.fs.scenario, path="/checkpoint/text.txt")
        if self.fs.scenario in ["maint-mirror-copy-failure", "maint-mirror-reordered-failure"] and ".suterm-mirror-" in self.path and not self.fs.failed:
            self.fs.failed = True
            base.record("copy-failure", scenario=self.fs.scenario, path=self.path)
            return paramiko.SFTP_PERMISSION_DENIED
        return super().write(offset, data)

class Files(base.Files):
    def chattr(self, path, attr):
        assert attr.st_size is None and attr.st_uid is None and attr.st_gid is None and attr.st_atime is None and attr.st_mtime is None, "SETSTAT changed unrelated fields"
        if self.scenario == "maint-chmod-denied":
            return paramiko.SFTP_PERMISSION_DENIED
        try:
            node = self.fs.lookup(path)
            node.mode = stat.S_IFMT(node.mode) | (attr.st_mode & 0o7777)
            base.record("setstat-mode", scenario=self.scenario, path=path, mode=node.mode)
            return paramiko.SFTP_OK
        except OSError as error:
            return base.error(error)

class Protocol(base.Protocol):
    def _process(self, packet_type, request_number, message):
        lost = self.server.scenario == "maint-delete-unknown" and packet_type == CMD_REMOVE
        if self.server.scenario == "maint-edit-unknown" and packet_type == CMD_EXTENDED:
            payload = message.get_remainder()
            probe = paramiko.Message(payload)
            lost = probe.get_text() == "posix-rename@openssh.com"
            message = paramiko.Message(payload)
        if lost:
            self.drop_status = True
            # The base _process resets drop_status. Call Paramiko directly so
            # the mutation takes effect and the inherited status sender drops it.
            return paramiko.SFTPServer._process(self, packet_type, request_number, message)
        return super()._process(packet_type, request_number, message)

def prepare_local(path, download):
    path.mkdir()
    (path / "same.txt").write_bytes(b"SAME")
    (path / "update.txt").write_bytes(b"OLD!" if download else b"NEW!")
    if download:
        (path / "extra" / "deep").mkdir(parents=True)
        (path / "extra" / "deep" / "file").write_bytes(b"EXTRA")
    else:
        (path / "new.txt").write_bytes(b"NEW-FILE")
        (path / "empty").mkdir()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path, required=True)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    parser.add_argument("--scenario", action="append", choices=SCENARIOS)
    parser.add_argument("--evidence-root", type=Path, default=ROOT / ".local/sftp-maintenance")
    args = parser.parse_args()
    scenarios = args.scenario or SCENARIOS
    run = args.evidence_root.resolve() / (time.strftime("native-%Y%m%d-%H%M%S") + f"-{os.getpid()}")
    run.mkdir(parents=True)
    base.Node, base.MemoryFS, base.FileHandle, base.Files, base.Protocol = Node, MemoryFS, Handle, Files, Protocol
    base.HOST_KEY = paramiko.RSAKey.generate(2048)
    base.CLIENT_KEY = paramiko.RSAKey.generate(2048)
    key, known, config = run / "synthetic key", run / "known_hosts", run / "config"
    base.CLIENT_KEY.write_private_key_file(str(key)); base.protect_key(key)
    server = base.Server(("127.0.0.1", 0), base.SSH)
    port = server.server_address[1]
    base.ALLOWED_PORTS.add(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    known.write_text(f"[127.0.0.1]:{port} {base.HOST_KEY.get_name()} {base.HOST_KEY.get_base64()}\n", encoding="utf-8")
    config.write_text("".join(f"Host {scenario}\n User {scenario}\n" for scenario in scenarios) + f'Host *\n HostName 127.0.0.1\n Port {port}\n IdentityFile "{key.as_posix()}"\n UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n', encoding="utf-8")
    cases = []
    for scenario in scenarios:
        local = run / (scenario + "-local")
        prepare_local(local, "download" in scenario)
        cases.append({"scenario": scenario, "host": {"address": "127.0.0.1", "port": port, "user": scenario, "sshAlias": scenario, "auth": "default"}, "localDirectory": str(local)})
    plan = run / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "knownHosts": str(known), "output": str(run / "events.jsonl"), "journalDirectory": str(run / "journal"), "cases": cases}), encoding="utf-8")
    try:
        env = os.environ | {"SUTERM_MAINTENANCE_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
        base.run_product([str(args.runner.resolve()), "sftp_files::maintenance::native::native_fixture", "--ignored", "--exact", "--nocapture"], env, run)
        for case in cases:
            scenario = case["scenario"]
            nodes = base.FILESYSTEMS[scenario].nodes
            assert bytes(nodes["/outside/guard"].data) == b"OUTSIDE-MUST-REMAIN"
            events = [record for record in base.RECORDS if record.get("scenario") == scenario]
            if scenario == "maint-edit":
                assert bytes(nodes["/checkpoint/text.txt"].data) == (ORIGINAL + SUFFIX).encode("utf-8")
                assert bytes(nodes["/checkpoint/utf16le.txt"].data) == b"\xff\xfe" + (ORIGINAL + SUFFIX).encode("utf-16-le")
                assert bytes(nodes["/checkpoint/utf16be.txt"].data) == b"\xfe\xff" + (ORIGINAL + SUFFIX).encode("utf-16-be")
                assert nodes["/checkpoint/text.txt"].mode & 0o7777 == 0o6751
            if scenario == "maint-edit-conflict":
                assert bytes(nodes["/checkpoint/text.txt"].data) == b"EXTERNAL-CONCURRENT-WRITE"
                assert not any(record["kind"] == "rename" for record in events)
            if scenario == "maint-edit-unknown":
                assert bytes(nodes["/checkpoint/text.txt"].data) == (ORIGINAL + SUFFIX).encode("utf-8")
            if scenario.startswith("maint-chmod"):
                assert not any(record.get("path") == "/checkpoint/link" and record["kind"] == "setstat-mode" for record in events)
            if scenario == "maint-delete":
                assert not any(path.startswith("/checkpoint/delete") for path in nodes)
            if scenario == "maint-delete-unknown":
                assert len([record for record in events if record["kind"] == "remove"]) == 1
            if scenario in ["maint-mirror-upload", "maint-mirror-copy-failure"]:
                assert bytes(nodes["/checkpoint/mirror/update.txt"].data) == b"NEW!"
                assert bytes(nodes["/checkpoint/mirror/new.txt"].data) == b"NEW-FILE"
                assert not any(path.startswith("/checkpoint/mirror/extra") for path in nodes)
            if scenario == "maint-mirror-reordered-failure":
                assert "/checkpoint/mirror/extra/deep/file" in nodes
                assert not any(record["kind"] in ["remove", "rmdir"] for record in events)
            if scenario == "maint-mirror-download":
                local = Path(case["localDirectory"])
                assert (local / "update.txt").read_bytes() == b"NEW!"
                assert (local / "new.txt").read_bytes() == b"NEW-FILE"
                assert (local / "empty").is_dir() and not (local / "extra").exists()
        print(json.dumps({"passed": scenarios, "evidence": str(run)}))
    finally:
        server.shutdown(); server.server_close()
        (run / "server-records.json").write_text(json.dumps(base.RECORDS, ensure_ascii=False, indent=2), encoding="utf-8")
        summary = {scenario: {path: {"mode": node.mode, "bytes": len(node.data), "sha256": hashlib.sha256(node.data).hexdigest()} for path, node in fs.nodes.items()} for scenario, fs in base.FILESYSTEMS.items()}
        (run / "filesystem-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

if __name__ == "__main__":
    main()
