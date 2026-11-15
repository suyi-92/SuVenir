"""Ordinary-transfer pause/recovery acceptance using the existing loopback fixture.

The server, authentication, process ownership checks and filesystem implementation
come from sftp-files.py. Only copy-data and recovery-specific faults extend it.
"""
import argparse
import hashlib
import importlib.util
import itertools
import json
import os
from pathlib import Path
import stat
import struct
import threading
import time

import paramiko
from paramiko.message import Message
from paramiko.sftp import CMD_EXTENDED, CMD_INIT, CMD_OPENDIR, CMD_VERSION

SPEC = importlib.util.spec_from_file_location("sftp_base", Path(__file__).with_name("sftp-files.py"))
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
ROOT = base.ROOT
PAYLOAD = bytes(range(256)) * (32 * 1024)
CASES = [
    ("pause-upload-baseline", "upload", "baseline", "continue"),
    ("pause-download-baseline", "download", "baseline", "continue"),
    ("pause-upload-transfer", "upload", "transfer", "continue"),
    ("pause-download-transfer", "download", "transfer", "continue"),
    ("resume-upload", "upload", "transfer", "reconnect"),
    ("resume-download", "download", "transfer", "reconnect"),
    ("changed-upload-source", "upload", "transfer", "source-change"),
    ("changed-download-source", "download", "transfer", "source-change"),
    ("changed-upload-part", "upload", "transfer", "part-change"),
    ("changed-download-part", "download", "transfer", "part-change"),
    ("missing-copy", "upload", "transfer", "copy-missing"),
    ("reject-copy", "upload", "transfer", "copy-reject"),
    ("partial-copy", "upload", "transfer", "copy-partial"),
    ("restart-upload", "upload", "transfer", "restart"),
    ("lost-publish", "upload", "none", "lost-publish"),
    ("no-size-download", "download", "none", "nonresumable"),
    ("recovery-checkpoint-failure", "upload", "transfer", "checkpoint-failure"),
    ("seed-short", "upload", "transfer", "seed-short"),
    ("seed-fstat-denied", "upload", "transfer", "seed-fstat-denied"),
    ("no-size-retry", "download", "none", "nonresumable-retry"),
    ("no-size-invalidate-read", "download", "none", "invalidate-read"),
    ("cancel-seed", "upload", "transfer", "cancel-seed"),
]
MARKERS = {}
HANDLE_IDS = itertools.count(1)
NO_SIZE_SCENARIOS = {"no-size-download", "no-size-retry", "no-size-invalidate-read"}
BaseMemoryFS, BaseFileHandle, BaseFiles, BaseProtocol = base.MemoryFS, base.FileHandle, base.Files, base.Protocol


class ResumeFS(BaseMemoryFS):
    def __init__(self, scenario):
        super().__init__(scenario)
        self.nodes["/checkpoint/payload.bin"] = base.Node(PAYLOAD)
        self.protected = None
        self.protected_hash = None
        self.marker_applied = False
        self.read_fault_injected = False
        self.seed_copy_delayed = False

    def apply_marker(self):
        marker = MARKERS.get(self.scenario)
        if self.marker_applied or not marker or not marker.exists():
            return
        command = json.loads(marker.read_text(encoding="utf-8"))
        with self.lock:
            if command.get("truncate"):
                node = self.lookup(command["truncate"])
                before_size, before_mtime = len(node.data), node.mtime
                del node.data[1:]
                base.record("short-seed-replacement", scenario=self.scenario, path=command["truncate"], beforeSize=before_size,
                            afterSize=len(node.data), beforeMtime=before_mtime, afterMtime=node.mtime)
            if command.get("mutate"):
                node = self.lookup(command["mutate"])
                before = hashlib.sha256(node.data).hexdigest()
                assert node.data, "Mutation needs an existing nonempty prefix"
                node.data[0] ^= 255
                base.record("same-size-mtime-mutation", scenario=self.scenario, path=command["mutate"],
                            before=before, after=hashlib.sha256(node.data).hexdigest(), size=len(node.data), mtime=node.mtime)
            self.protected = command.get("protect")
            if self.protected:
                self.protected_hash = hashlib.sha256(self.lookup(self.protected).data).hexdigest()
                base.record("protected-old-part", scenario=self.scenario, path=self.protected, sha256=self.protected_hash)
            self.marker_applied = True


class ResumeHandle(BaseFileHandle):
    def __init__(self, fs, path, flags):
        super().__init__(fs, path, flags)
        self.open_flags = flags
        self.trace_id = next(HANDLE_IDS)
        self.protected_candidate = path == fs.protected
        self.owned_partial = path.startswith("/checkpoint/.suterm-upload-") and bool(flags & os.O_CREAT)

    def read(self, offset, length):
        if self.open_flags & (os.O_WRONLY | os.O_RDWR) == os.O_WRONLY:
            return paramiko.SFTP_PERMISSION_DENIED
        if self.path == "/checkpoint/payload.bin" and self.fs.scenario == "no-size-retry" and offset > 0 and not self.fs.read_fault_injected:
            self.fs.read_fault_injected = True
            base.record("no-size-read-denied", scenario=self.fs.scenario, path=self.path, offset=offset)
            return paramiko.SFTP_PERMISSION_DENIED
        if self.path == "/checkpoint/payload.bin" and self.fs.scenario == "no-size-invalidate-read" and offset == 0:
            time.sleep(0.12)
            base.record("no-size-first-read-delayed", scenario=self.fs.scenario, path=self.path, offset=offset, delayMs=120)
        if self.path == "/checkpoint/payload.bin" and self.fs.scenario == "no-size-invalidate-read" and offset > 0 and not self.fs.read_fault_injected:
            self.fs.read_fault_injected = True
            marker = MARKERS[self.fs.scenario]
            marker.write_text(json.dumps({"readWaiting": True, "offset": offset}), encoding="utf-8")
            base.record("no-size-read-waiting", scenario=self.fs.scenario, path=self.path, offset=offset)
            deadline = time.monotonic() + 15
            while not marker.with_suffix(".invalidated").exists():
                assert time.monotonic() < deadline, "Native observer did not invalidate the waiting READ"
                time.sleep(0.001)
            time.sleep(0.2)
            base.record("no-size-read-released", scenario=self.fs.scenario, path=self.path, offset=offset, delayMs=200)
        time.sleep(0.002)
        return super().read(offset, length)

    def write(self, offset, data):
        time.sleep(0.002)
        if self.path == self.fs.protected:
            base.record("forbidden-old-part-write", scenario=self.fs.scenario, path=self.path, offset=offset, bytes=len(data))
        if self.open_flags & (os.O_WRONLY | os.O_RDWR) == os.O_RDONLY:
            return paramiko.SFTP_PERMISSION_DENIED
        return super().write(offset, data)

    def stat(self):
        if self.fs.scenario == "seed-fstat-denied" and self.protected_candidate:
            base.record("old-part-fstat-denied", scenario=self.fs.scenario, path=self.path, handle=self.trace_id)
            return paramiko.SFTP_PERMISSION_DENIED
        attrs = super().stat()
        if self.fs.scenario in NO_SIZE_SCENARIOS and self.path == "/checkpoint/payload.bin":
            attrs.st_size = None
            base.record("no-size-fstat", scenario=self.fs.scenario, path=self.path, regular=stat.S_ISREG(attrs.st_mode))
        return attrs

    def close(self):
        result = super().close()
        # Classify at OPEN time so late teardown of the original transport
        # cannot impersonate the new read-only recovery candidate's CLOSE.
        if self.protected_candidate:
            base.record("old-part-close", scenario=self.fs.scenario, path=self.path, handle=self.trace_id, status=result)
        if self.owned_partial:
            base.record("owned-part-close", scenario=self.fs.scenario, path=self.path, handle=self.trace_id, status=result)
        return result


class ResumeFiles(BaseFiles):
    def lstat(self, path):
        attrs = super().lstat(path)
        if self.scenario in NO_SIZE_SCENARIOS and self.fs.path(path) == "/checkpoint/payload.bin":
            attrs.st_size = None
            base.record("no-size-lstat", scenario=self.scenario, path=path, regular=stat.S_ISREG(attrs.st_mode))
        return attrs

    def open(self, path, flags, attr):
        self.fs.apply_marker()
        if self.fs.path(path) == self.fs.protected:
            base.record("old-part-open", scenario=self.scenario, path=path, flags=flags)
        handle = super().open(path, flags, attr)
        if isinstance(handle, ResumeHandle):
            if handle.protected_candidate:
                base.record("old-part-handle-open", scenario=self.scenario, path=path, flags=flags, handle=handle.trace_id)
            if handle.owned_partial:
                base.record("owned-part-open", scenario=self.scenario, path=path, flags=flags, handle=handle.trace_id)
        return handle

    def remove(self, path):
        if self.fs.path(path) == self.fs.protected:
            base.record("forbidden-old-part-remove", scenario=self.scenario, path=path)
        return super().remove(path)


class ResumeProtocol(BaseProtocol):
    def _send_server_version(self):
        packet_type, data = self._read_packet()
        if packet_type != CMD_INIT or len(data) != 4:
            raise EOFError("Expected SFTP INIT")
        response = Message().add_int(3)
        for name in ["hardlink@openssh.com", "posix-rename@openssh.com"]:
            response.add_string(name).add_string("1")
        if self.server.scenario not in ["missing-copy", "restart-upload"]:
            response.add_string("copy-data").add_string("1")
        self._send_packet(CMD_VERSION, response)
        base.record("version", scenario=self.server.scenario, client=struct.unpack(">I", data)[0], copyData=self.server.scenario not in ["missing-copy", "restart-upload"])
        return 3

    def _process(self, packet_type, request_number, msg):
        self.server.fs.apply_marker()
        if packet_type == CMD_OPENDIR and self.server.scenario in ["seed-short", "seed-fstat-denied", "cancel-seed"] and self.server.fs.marker_applied:
            path = msg.get_text()
            if path == "/checkpoint/child":
                base.record("seed-failure-live-handles", scenario=self.server.scenario, path=path, count=len(self.file_table),
                            handles=[handle.trace_id for handle in self.file_table.values()])
            msg = Message(Message().add_string(path).asbytes() + msg.get_remainder())
        if packet_type == CMD_EXTENDED:
            tag = msg.get_text()
            if tag == "copy-data":
                source, source_offset, count, destination, destination_offset = msg.get_binary(), msg.get_int64(), msg.get_int64(), msg.get_binary(), msg.get_int64()
                assert not msg.get_remainder(), "Unexpected copy-data trailing bytes"
                source_handle, destination_handle = self.file_table[source], self.file_table[destination]
                fs, scenario = self.server.fs, self.server.scenario
                base.record("copy-data", scenario=scenario, source=source_handle.path, destination=destination_handle.path,
                            sourceOffset=source_offset, destinationOffset=destination_offset, bytes=count)
                assert source_handle.path != destination_handle.path, "Recovery attempted in-place copying"
                if scenario == "reject-copy":
                    return self._send_status(request_number, paramiko.SFTP_OP_UNSUPPORTED)
                data = source_handle.read(source_offset, count)
                if scenario == "partial-copy":
                    data = data[:max(1, len(data) // 2)]
                result = destination_handle.write(destination_offset, data)
                if scenario == "cancel-seed" and not fs.seed_copy_delayed:
                    fs.seed_copy_delayed = True
                    assert result == paramiko.SFTP_OK and data
                    marker = MARKERS[scenario]
                    marker.with_suffix(".seed-pending").write_text(json.dumps({"seedPending": True, "source": source_handle.path,
                        "destination": destination_handle.path, "copied": len(data)}), encoding="utf-8")
                    base.record("seed-copy-pending", scenario=scenario, source=source_handle.path, destination=destination_handle.path,
                                sourceHandle=source_handle.trace_id, destinationHandle=destination_handle.trace_id, copied=len(data))
                    deadline = time.monotonic() + 15
                    while not marker.with_suffix(".seed-release").exists():
                        assert time.monotonic() < deadline, "Native runner did not request pause and release the copied seed ACK"
                        time.sleep(0.001)
                    base.record("seed-copy-ack-released", scenario=scenario, source=source_handle.path, destination=destination_handle.path)
                return self._send_status(request_number, result)
            if tag == "hardlink@openssh.com" and self.server.scenario == "lost-publish":
                result = self.server.hardlink(msg.get_text(), msg.get_text())
                self.drop_status = True
                return self._send_status(request_number, result)
            msg = Message(Message().add_string(tag).asbytes() + msg.get_remainder())
        return super()._process(packet_type, request_number, msg)


def assert_outcomes(cases, output):
    events = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()]
    passed = {item["scenario"] for item in events if item.get("kind") == "case-passed"}
    assert passed == {case[0] for case in cases}, f"Cases missing product assertions: {passed}"
    for scenario, direction, _, action in cases:
        fs = base.FILESYSTEMS[scenario]
        own = [item for item in base.RECORDS if item.get("scenario") == scenario]
        assert not [item for item in own if item["kind"].startswith("forbidden-")], "The old partial was modified or deleted"
        for item in own:
            if item["kind"] == "old-part-open":
                assert item["flags"] & (os.O_WRONLY | os.O_RDWR | os.O_TRUNC | os.O_CREAT) == 0, item
        if fs.protected:
            assert fs.protected in fs.nodes, "The old partial disappeared"
            assert hashlib.sha256(fs.nodes[fs.protected].data).hexdigest() == fs.protected_hash, "The old partial changed during recovery"
        if direction == "upload" and action in ["continue", "reconnect", "restart", "lost-publish"]:
            assert bytes(fs.nodes["/checkpoint/published.bin"].data) == PAYLOAD
        if action in ["source-change", "part-change", "copy-missing", "copy-reject", "copy-partial", "seed-short", "seed-fstat-denied", "cancel-seed"]:
            assert "/checkpoint/published.bin" not in fs.nodes, "Unsafe recovery published a target"
        if action == "copy-missing":
            assert not [item for item in own if item["kind"] == "copy-data"], "Unadvertised copy-data was sent"
        if action == "restart":
            assert not [item for item in own if item["kind"] == "copy-data"], "Explicit restart reused the old prefix"
        if direction == "upload" and action == "reconnect":
            assert [item for item in own if item["kind"] == "copy-data"], "Upload recovery did not exercise copy-data"
        if action == "source-change":
            if direction == "download":
                assert [item for item in own if item["kind"] == "same-size-mtime-mutation"]
        if action in ["nonresumable", "nonresumable-retry", "invalidate-read"]:
            assert [item for item in own if item["kind"] == "no-size-lstat" and item["regular"]], "LSTAT did not exercise a regular source without size"
            assert [item for item in own if item["kind"] == "no-size-fstat" and item["regular"]], "FSTAT did not exercise a regular source without size"
            if action != "invalidate-read":
                assert (MARKERS[scenario].parent / "first-final.bin").read_bytes() == PAYLOAD
            if action == "nonresumable-retry":
                faults = [item for item in own if item["kind"] == "no-size-read-denied"]
                assert len(faults) == 1 and faults[0]["offset"] > 0, "The first attempt did not fail once after real bytes"
                assert len([item for item in own if item["kind"] == "read" and item["path"] == "/checkpoint/payload.bin" and item["offset"] == 0]) == 2, "Retry did not restart the source at byte zero"
            if action == "invalidate-read":
                waiting = [item for item in own if item["kind"] == "no-size-read-waiting"]
                assert len(waiting) == 1 and waiting[0]["offset"] > 0
                assert len([item for item in own if item["kind"] == "no-size-read-released"]) == 1
                reads = [item for item in own if item["kind"] == "read" and item["path"] == "/checkpoint/payload.bin"]
                assert len(reads) >= 2 and reads[0]["offset"] == 0, "Invalidation did not follow a successful payload prefix"
                assert not (MARKERS[scenario].parent / "first-final.bin").exists(), "An invalidated download published a target"
        if action == "checkpoint-failure":
            assert not [item for item in own if item["kind"] in ["hardlink", "rename", "remove"]], "Recovery-store failure published or deleted a remote object"
            checkpoint = next(item for item in events if item.get("kind") == "checkpoint" and item.get("scenario") == scenario)
            parts = [path for path in fs.nodes if path.startswith("/checkpoint/.suterm-upload-")]
            assert parts == [checkpoint["temporary"]], "Recovery-store failure created another upload partial or lost the original"
            assert checkpoint["offset"] <= len(fs.nodes[parts[0]].data) < len(PAYLOAD), "Transfer did not stop before completing after the checkpoint fault"
            assert "/checkpoint/published.bin" not in fs.nodes and "/checkpoint/not-started.bin" not in fs.nodes
            creates = [item for item in own if item["kind"] == "open" and item["flags"] & os.O_CREAT]
            assert len(creates) == 1 and creates[0]["path"] == parts[0], "The queued second transfer was dispatched after recovery-store failure"
            assert {item["path"] for item in own if item["kind"] == "write"} == {parts[0]}, "The queued transfer wrote a second partial"
        if action in ["seed-short", "seed-fstat-denied", "cancel-seed"]:
            from collections import Counter
            candidate_opens = [item for item in own if item["kind"] == "old-part-handle-open"]
            candidate_closes = [item for item in own if item["kind"] == "old-part-close"]
            owned_opens = [item for item in own if item["kind"] == "owned-part-open"]
            owned_closes = [item for item in own if item["kind"] == "owned-part-close"]
            assert len(candidate_opens) == 1, "The FSTAT fault did not open exactly one read-only candidate"
            assert Counter(item["handle"] for item in candidate_opens) == Counter(item["handle"] for item in candidate_closes), "Candidate OPEN/CLOSE were not symmetric"
            assert len(owned_opens) == 2, "The original and recovery attempts did not each own a new temporary"
            assert Counter(item["handle"] for item in owned_opens) == Counter(item["handle"] for item in owned_closes), "Owned temporary OPEN/CLOSE were not symmetric"
            assert all(item["status"] == paramiko.SFTP_OK for item in candidate_closes + owned_closes), "A CLOSE failed or was silently ignored"
            health = [item for item in own if item["kind"] == "seed-failure-live-handles"]
            assert health and all(item["count"] == 0 for item in health), "File handles remained open while the recovered connection was still live"
            if action == "seed-short":
                replacement = next(item for item in own if item["kind"] == "short-seed-replacement")
                assert replacement["beforeSize"] > replacement["afterSize"] == 1 and replacement["beforeMtime"] == replacement["afterMtime"]
            elif action == "seed-fstat-denied":
                assert [item for item in own if item["kind"] == "old-part-fstat-denied"], "The candidate FSTAT permission fault did not run"
            else:
                pending = [item for item in own if item["kind"] == "seed-copy-pending"]
                assert len(pending) == 1 and len([item for item in own if item["kind"] == "seed-copy-ack-released"]) == 1
                assert len([item for item in own if item["kind"] == "copy-data"]) == 1, "Seed copying continued after pause/cancel"
                assert pending[0]["destination"] not in fs.nodes, "Explicit cancel did not clean its new owned partial"
                removed = [item for item in own if item["kind"] == "remove"]
                assert len(removed) == 1 and removed[0]["path"] == pending[0]["destination"], "Cancel removed something other than its own new partial"
                assert not [item for item in own if item["kind"] in ["hardlink", "rename"]], "Cancelled seed copy published a target"
        base.record("recovery-outcome-verified", scenario=scenario, action=action, oldPartUnchanged=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    parser.add_argument("--runner", type=Path, help="Prebuilt Rust test binary; avoids Cargo while serving")
    parser.add_argument("--scenario", action="append", choices=[case[0] for case in CASES])
    parser.add_argument("--evidence-root", type=Path, default=ROOT / ".local/select-sftp-resume")
    args = parser.parse_args()
    cases = [case for case in CASES if not args.scenario or case[0] in args.scenario]
    run = args.evidence_root.resolve() / ("native-resume-" + time.strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}")
    run.mkdir(parents=True)
    base.MemoryFS, base.FileHandle, base.Files, base.Protocol = ResumeFS, ResumeHandle, ResumeFiles, ResumeProtocol
    base.HOST_KEY, base.CLIENT_KEY = paramiko.RSAKey.generate(2048), paramiko.RSAKey.generate(2048)
    identity, known = run / "identity", run / "known_hosts"
    base.CLIENT_KEY.write_private_key_file(str(identity)); base.protect_key(identity)
    server = base.Server(("127.0.0.1", 0), base.SSH)
    port = server.server_address[1]
    base.ALLOWED_PORTS.add(port)
    known.write_text(f"[127.0.0.1]:{port} {base.HOST_KEY.get_name()} {base.HOST_KEY.get_base64()}\n", encoding="utf-8")
    config = run / "config"
    config.write_text("".join(f"Host {case[0]}\n User {case[0]}\n" for case in cases) +
        f'Host *\n HostName 127.0.0.1\n Port {port}\n IdentityFile "{identity.as_posix()}"\n UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n', encoding="utf-8")
    plan_cases = []
    for scenario, direction, pause_at, action in cases:
        local = run / scenario; local.mkdir()
        payload = local / "source.bin"; payload.write_bytes(PAYLOAD)
        marker = local / "mutation.json"; MARKERS[scenario] = marker
        plan_cases.append({"scenario": scenario, "host": {"address": "127.0.0.1", "port": port, "user": scenario, "sshAlias": scenario, "auth": "default"},
                           "localDirectory": str(local), "payloadFile": str(payload), "direction": direction, "pauseAt": pause_at, "action": action,
                           "payloadSha256": hashlib.sha256(PAYLOAD).hexdigest(), "mutationMarker": str(marker)})
    output, plan = run / "events.jsonl", run / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "knownHosts": str(known), "output": str(output), "journalDirectory": str(run / "journals"), "cases": plan_cases}, ensure_ascii=False), encoding="utf-8")
    assert args.helper.is_file(), "Supply --helper with the production ASKPASS helper EXE"
    env = os.environ | {"SUTERM_SFTP_RESUME_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
    command = ([str(args.runner), "sftp_files::resume_native::native_resume_fixture", "--ignored", "--exact", "--nocapture"] if args.runner else
               ["cargo", "test", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"), "sftp_files::resume_native::native_resume_fixture", "--", "--ignored", "--exact", "--nocapture"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        base.run_product(command, env, run)
        assert_outcomes(cases, output)
        assert not [item for item in base.RECORDS if item["kind"].startswith("unexpected-")]
        base.record("fixture-passed", scenarios=[case[0] for case in cases])
    finally:
        server.shutdown(); server.server_close()
        (run / "server-records.json").write_text(json.dumps(base.RECORDS, ensure_ascii=False, indent=2), encoding="utf-8")
        summary = {scenario: {path: {"bytes": len(node.data), "sha256": hashlib.sha256(node.data).hexdigest(), "mode": node.mode} for path, node in fs.nodes.items()}
                   for scenario, fs in base.FILESYSTEMS.items()}
        (run / "filesystem-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(run)


if __name__ == "__main__":
    main()
