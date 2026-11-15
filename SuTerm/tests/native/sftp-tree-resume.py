"""Directory recovery fault matrix against the production ToolJobs/NativeProcess.

Only generated keys and a loopback Paramiko server are used. Build the Rust test
runner separately, then pass --runner to avoid running Cargo while serving. The
default smoke matrix is live/resume in both directions; --all runs every fault.
"""
import argparse
from collections import Counter
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import posixpath
import stat
import struct
import subprocess
import threading
import time

import paramiko
from paramiko.message import Message
from paramiko.sftp import CMD_CLOSE, CMD_EXTENDED, CMD_INIT, CMD_MKDIR, CMD_VERSION, CMD_WRITE

SPEC = importlib.util.spec_from_file_location("tree_resume_base", Path(__file__).with_name("sftp-resume.py"))
resume = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(resume)
base = resume.base
ROOT = base.ROOT
RUNNER_TEST = "sftp_files::tree::recovery::native::native_tree_resume_fixture"
ACTIONS = ["live", "resume", "source-pending", "source-current", "source-completed", "target-completed",
           "part-change", "part-missing", "cancel", "unsealed", "new-source", "hard-stop"]
CASES = [(f"{action}-{direction}", direction, action) for action in ACTIONS for direction in ["upload", "download"]]
CASES += [(f"{action}-upload", "upload", action) for action in
          ["copy-reject", "copy-partial", "copy-lost", "copy-missing", "lost-mkdir", "lost-publish"]]
CASES += [(f"{action}-{mode}-download", "download", action) for action in ["target-conflict", "target-link"] for mode in ["safe", "once"]]
CASES += [("invalid-name-download", "download", "invalid-name")]
CASES += [(f"{action}-download", "download", action) for action in ["open-denied", "open-lost"]]
CASES += [(f"cancel-close-{direction}", direction, "cancel-close") for direction in ["upload", "download"]]
CASES += [(f"{action}-{direction}", direction, action) for action in ["ack-mkdir", "ack-publish"] for direction in ["upload", "download"]]
DEFAULTS = {"live-upload", "live-download", "resume-upload", "resume-download"}
DIFFERENCES = {"source-pending", "source-current", "source-completed", "target-completed", "part-change", "part-missing"}
COPY_FAULTS = {"copy-reject", "copy-partial", "copy-lost", "copy-missing"}
INTENT_FAULTS = {"lost-mkdir", "lost-publish"}
DIRECTORIES = {}
SOURCE_ROOTS = {}
INITIAL_SOURCE_STATS = {}


def payload(size, salt):
    pattern = bytes((index + salt) % 256 for index in range(256))
    return (pattern * ((size + 255) // 256))[:size]


TREE_FILES = {"00-done.bin": payload(64 * 1024, 7), "10-current.bin": payload(4 * 1024 * 1024, 23),
              "20-pending.bin": payload(64 * 1024, 53), ".hidden": b"hidden-tree-entry\n"}
SMALL = b"second-independent-upload-root\n"
MIXED = b"mixed-top-level-remote-file\n"


def digest(data):
    return hashlib.sha256(data).hexdigest()


def local_snapshot(directory):
    if not directory.exists():
        return {}
    result = {}
    for path in sorted(directory.rglob("*")):
        relative = path.relative_to(directory).as_posix()
        if path.is_symlink():
            result[relative] = {"kind": "symlink", "target": os.readlink(path)}
        elif path.is_dir():
            result[relative] = {"kind": "directory"}
        else:
            result[relative] = {"kind": "file", "bytes": path.stat().st_size, "sha256": digest(path.read_bytes())}
    return result


def remote_snapshot(fs):
    return {path: {"mode": node.mode, "bytes": len(node.data), "sha256": digest(node.data), "target": node.target}
            for path, node in fs.nodes.items()}


class TreeFS(resume.ResumeFS):
    def __init__(self, scenario):
        super().__init__(scenario)
        self.action, self.direction = scenario.rsplit("-", 1)
        self.nodes = {"/": base.Node(mode=stat.S_IFDIR | 0o755),
                      "/checkpoint": base.Node(mode=stat.S_IFDIR | 0o755),
                      "/checkpoint/treeA": base.Node(mode=stat.S_IFDIR | 0o755)}
        for name, data in TREE_FILES.items():
            self.nodes["/checkpoint/treeA/" + name] = base.Node(data)
        self.nodes["/checkpoint/treeA/empty"] = base.Node(mode=stat.S_IFDIR | 0o755)
        self.nodes["/checkpoint/mixed.txt"] = base.Node(MIXED)
        if self.action == "invalid-name":
            self.nodes["/checkpoint/CON"] = base.Node(b"invalid Windows root name")
            self.nodes["/checkpoint/treeA/bad?.bin"] = base.Node(b"invalid Windows child name")
        self.protected_local = None
        self.protected_exists = False
        self.protected_local_hash = None
        self.marker_command = None
        self.marker_remote_snapshot = None
        self.marker_local_snapshot = None
        self.marker_source_snapshots = None
        self.faults = set()

    def apply_marker(self):
        marker = resume.MARKERS.get(self.scenario)
        if self.marker_applied or not marker or not marker.exists():
            return
        command = json.loads(marker.read_text(encoding="utf-8"))
        with self.lock:
            for operation in ["mutate", "remove"]:
                path = command.get(operation)
                if not path:
                    continue
                normalized = self.path(path)
                node = self.lookup(normalized)
                before = digest(node.data)
                size, mtime = len(node.data), node.mtime
                if operation == "mutate":
                    assert node.data, "Mutation requires a real nonempty source, target or prefix"
                    node.data[0] ^= 255
                    assert len(node.data) == size and node.mtime == mtime
                    base.record("tree-fixture-mutate", scenario=self.scenario, path=normalized, before=before,
                                after=digest(node.data), size=size, mtime=mtime)
                else:
                    del self.nodes[normalized]
                    base.record("tree-fixture-remove", scenario=self.scenario, path=normalized, before=before, size=size)
            if command.get("add"):
                self.nodes[self.path(command["add"])] = base.Node(b"new source is outside the sealed plan")
                base.record("tree-fixture-add", scenario=self.scenario, path=command["add"])
            protected = command.get("protect")
            if protected:
                if protected.startswith("/"):
                    self.protected = self.path(protected)
                    self.protected_exists = self.protected in self.nodes
                    self.protected_hash = digest(self.nodes[self.protected].data) if self.protected_exists else None
                else:
                    self.protected_local = Path(protected)
                    self.protected_exists = self.protected_local.is_file()
                    self.protected_local_hash = digest(self.protected_local.read_bytes()) if self.protected_exists else None
                base.record("tree-protected-part", scenario=self.scenario, path=protected, exists=self.protected_exists,
                            sha256=self.protected_hash if self.protected else self.protected_local_hash)
            self.marker_command = command
            self.marker_remote_snapshot = remote_snapshot(self)
            self.marker_local_snapshot = local_snapshot(DIRECTORIES[self.scenario] / "download")
            self.marker_source_snapshots = [local_snapshot(root) for root in SOURCE_ROOTS[self.scenario]]
            self.marker_applied = True
            base.record("tree-marker-applied", scenario=self.scenario, command=command)

    def mutation(self, operation, **values):
        base.record("tree-mutation-request", scenario=self.scenario, operation=operation,
                    afterMarker=self.marker_applied, **values)


class TreeHandle(resume.ResumeHandle):
    def __init__(self, fs, path, flags):
        super().__init__(fs, path, flags)
        self.tree_read_bytes = 0
        self.owned_partial = posixpath.basename(path).startswith(".suterm-upload-") and bool(flags & os.O_CREAT)

    def read(self, offset, length):
        if self.open_flags & (os.O_WRONLY | os.O_RDWR) == os.O_WRONLY:
            base.record("tree-write-only-read-denied", scenario=self.fs.scenario, path=self.path)
            return paramiko.SFTP_PERMISSION_DENIED
        time.sleep(0.001)
        data = resume.BaseFileHandle.read(self, offset, length)
        if isinstance(data, bytes):
            self.tree_read_bytes += len(data)
        return data

    def write(self, offset, data):
        self.fs.mutation("write", path=self.path, offset=offset, bytes=len(data))
        return super().write(offset, data)


class TreeFiles(resume.ResumeFiles):
    def open(self, path, flags, attr):
        self.fs.apply_marker()
        normalized = self.fs.path(path)
        if self.fs.action == "open-denied" and normalized == "/checkpoint/treeA/10-current.bin" and list((DIRECTORIES[self.scenario] / "download").rglob(".suterm-download-*.part")):
            self.fs.faults.add(self.fs.action)
            base.record("tree-source-open-denied", scenario=self.scenario, path=normalized, localPartCreated=True)
            return paramiko.SFTP_PERMISSION_DENIED
        if flags & (os.O_CREAT | os.O_TRUNC):
            self.fs.mutation("open-create", path=normalized, flags=flags)
        if normalized == self.fs.protected and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
            base.record("forbidden-old-part-writable-open", scenario=self.scenario, path=normalized, flags=flags)
        return super().open(path, flags, attr)

    def mkdir(self, path, attr):
        self.fs.mutation("mkdir", path=self.fs.path(path))
        return super().mkdir(path, attr)

    def remove(self, path):
        self.fs.mutation("remove", path=self.fs.path(path))
        return super().remove(path)

    def rmdir(self, path):
        self.fs.mutation("rmdir", path=self.fs.path(path))
        return super().rmdir(path)

    def hardlink(self, oldpath, newpath):
        if self.fs.protected in {self.fs.path(oldpath), self.fs.path(newpath)}:
            base.record("forbidden-old-part-publication", scenario=self.scenario, source=oldpath, target=newpath)
        self.fs.mutation("hardlink", source=self.fs.path(oldpath), target=self.fs.path(newpath))
        return super().hardlink(oldpath, newpath)

    def _rename(self, oldpath, newpath, replace):
        if self.fs.protected in {self.fs.path(oldpath), self.fs.path(newpath)}:
            base.record("forbidden-old-part-rename", scenario=self.scenario, source=oldpath, target=newpath)
        self.fs.mutation("rename", source=self.fs.path(oldpath), target=self.fs.path(newpath), replace=replace)
        return super()._rename(oldpath, newpath, replace)


class TreeProtocol(resume.ResumeProtocol):
    def _send_server_version(self):
        packet_type, data = self._read_packet()
        if packet_type != CMD_INIT or len(data) != 4:
            raise EOFError("Expected SFTP INIT")
        response = Message().add_int(3)
        extensions = ["hardlink@openssh.com", "posix-rename@openssh.com"]
        if self.server.fs.action != "copy-missing":
            extensions.append("copy-data")
        for extension in extensions:
            response.add_string(extension).add_string("1")
        self._send_packet(CMD_VERSION, response)
        base.record("tree-version", scenario=self.server.scenario, client=struct.unpack(">I", data)[0],
                    copyData="copy-data" in extensions)
        return 3

    def _send_handle_response(self, request_number, handle, folder=False):
        fs = self.server.fs
        if fs.action == "open-lost" and not folder and isinstance(handle, TreeHandle) and handle.path == "/checkpoint/treeA/10-current.bin" and list((DIRECTORIES[fs.scenario] / "download").rglob(".suterm-download-*.part")):
            fs.faults.add(fs.action)
            base.record("tree-source-open-ack-lost", scenario=fs.scenario, path=handle.path, localPartCreated=True)
            self.sock.close()
            raise EOFError("Synthetic source OPEN acknowledgement loss after local EXCL")
        return super()._send_handle_response(request_number, handle, folder)

    def _send_status(self, request_number, code, desc=None):
        fs = self.server.fs
        if getattr(self, "closing_current", None) and code == paramiko.SFTP_OK and "cancel-close" not in fs.faults:
            fs.faults.add("cancel-close")
            marker = resume.MARKERS[fs.scenario]
            marker.with_suffix(".close-pending").write_text(json.dumps({"path": self.closing_current}), encoding="utf-8")
            base.record("tree-close-ack-pending", scenario=fs.scenario, path=self.closing_current, actualCloseCompleted=True)
            deadline = time.monotonic() + 20
            while not marker.with_suffix(".close-release").exists():
                assert time.monotonic() < deadline, "Native observer did not release the owned CLOSE acknowledgement"
                time.sleep(0.001)
            base.record("tree-close-ack-released", scenario=fs.scenario, path=self.closing_current)
        intent = getattr(self, "intent_fault", None)
        fs = self.server.fs
        if intent and code == paramiko.SFTP_OK and fs.action not in fs.faults:
            fs.faults.add(fs.action)
            base.record("tree-intent-executed-ack-lost", scenario=fs.scenario, operation=intent[0], path=intent[1], status=code)
            self.drop_status = True
        return super()._send_status(request_number, code, desc)

    def _process(self, packet_type, request_number, msg):
        fs = self.server.fs
        fs.apply_marker()
        self.intent_fault = None
        self.drop_status = False
        self.closing_current = None
        if packet_type == CMD_CLOSE and fs.action == "cancel-close":
            handle = self.file_table.get(Message(msg.get_remainder()).get_binary())
            if handle is not None:
                if fs.direction == "upload" and posixpath.basename(handle.path).startswith(".suterm-upload-") and len(handle.node.data) == len(TREE_FILES["10-current.bin"]):
                    self.closing_current = handle.path
                elif fs.direction == "download" and handle.path == "/checkpoint/treeA/10-current.bin" and getattr(handle, "tree_read_bytes", 0) == len(TREE_FILES["10-current.bin"]) and any(p.stat().st_size == len(TREE_FILES["10-current.bin"]) for p in (DIRECTORIES[fs.scenario] / "download").rglob(".suterm-download-*.part")):
                    self.closing_current = handle.path
        if packet_type == CMD_WRITE:
            handle, offset, data = msg.get_binary(), msg.get_int64(), msg.get_binary()
            opened = self.file_table[handle]
            base.record("tree-write-request", scenario=fs.scenario, path=opened.path, offset=offset,
                        bytes=len(data), afterMarker=fs.marker_applied)
            msg = Message(Message().add_string(handle).add_int64(offset).add_string(data).asbytes() + msg.get_remainder())
        if packet_type == CMD_MKDIR and fs.action == "lost-mkdir":
            path = msg.get_text()
            self.intent_fault = ("mkdir", fs.path(path))
            msg = Message(Message().add_string(path).asbytes() + msg.get_remainder())
        if packet_type == CMD_EXTENDED:
            tag = msg.get_text()
            if tag == "copy-data":
                source, source_offset, count = msg.get_binary(), msg.get_int64(), msg.get_int64()
                destination, destination_offset = msg.get_binary(), msg.get_int64()
                assert not msg.get_remainder(), "Unexpected copy-data trailing bytes"
                old, new = self.file_table[source], self.file_table[destination]
                base.record("copy-data", scenario=fs.scenario, source=old.path, destination=new.path,
                            sourceOffset=source_offset, destinationOffset=destination_offset, bytes=count,
                            sourceFlags=old.open_flags, destinationFlags=new.open_flags)
                assert old.path != new.path, "Recovery copied a partial in place"
                assert old.open_flags & (os.O_WRONLY | os.O_RDWR | os.O_TRUNC | os.O_CREAT) == 0
                assert new.open_flags & (os.O_WRONLY | os.O_RDWR), "Copy destination is not writable"
                if fs.action == "copy-reject":
                    fs.faults.add(fs.action)
                    base.record("tree-copy-rejected", scenario=fs.scenario)
                    return self._send_status(request_number, paramiko.SFTP_OP_UNSUPPORTED)
                limit = max(1, count // 2) if fs.action == "copy-partial" else count
                position = 0
                while position < limit:
                    data = old.read(source_offset + position, min(256 * 1024, limit - position))
                    if not isinstance(data, bytes):
                        return self._send_status(request_number, data)
                    if not data:
                        return self._send_status(request_number, paramiko.SFTP_FAILURE)
                    status = new.write(destination_offset + position, data)
                    if status != paramiko.SFTP_OK:
                        return self._send_status(request_number, status)
                    position += len(data)
                base.record("tree-copy-executed", scenario=fs.scenario, source=old.path, destination=new.path,
                            sourceOffset=source_offset, destinationOffset=destination_offset, requested=count, copied=position)
                if fs.action == "copy-partial":
                    fs.faults.add(fs.action)
                    assert 0 < position < count, "The partial-copy counterexample did not copy a strict prefix"
                if fs.action == "copy-lost" and fs.action not in fs.faults:
                    fs.faults.add(fs.action)
                    base.record("tree-copy-executed-ack-lost", scenario=fs.scenario, copied=position)
                    self.drop_status = True
                return self._send_status(request_number, paramiko.SFTP_OK)
            if tag == "hardlink@openssh.com" and fs.action == "lost-publish":
                source, target = msg.get_text(), msg.get_text()
                self.intent_fault = ("hardlink", fs.path(target))
                msg = Message(Message().add_string(tag).add_string(source).add_string(target).asbytes() + msg.get_remainder())
            else:
                msg = Message(Message().add_string(tag).asbytes() + msg.get_remainder())
        return super()._process(packet_type, request_number, msg)


def check_protected(fs, events):
    assert not [event for event in events if event["kind"].startswith("forbidden-")], "The old partial was written, opened writable or removed"
    if fs.protected:
        assert (fs.protected in fs.nodes) == fs.protected_exists, "The old remote partial appeared or disappeared"
        if fs.protected_exists:
            assert digest(fs.nodes[fs.protected].data) == fs.protected_hash, "The old remote partial changed"
    if fs.protected_local:
        assert fs.protected_local.is_file() == fs.protected_exists, "The old local partial appeared or disappeared"
        if fs.protected_exists:
            assert digest(fs.protected_local.read_bytes()) == fs.protected_local_hash, "The old local partial changed"


def check_final_tree(scenario, direction, fs):
    if direction == "upload":
        for root in SOURCE_ROOTS[scenario]:
            for relative, entry in local_snapshot(root).items():
                remote = "/checkpoint/" + root.name + "/" + relative
                if relative == "new-entry.bin":
                    assert remote not in fs.nodes, "A newly added source was automatically included"
                    continue
                node = fs.lookup(remote)
                if entry["kind"] == "directory":
                    assert stat.S_ISDIR(node.mode), remote
                else:
                    assert stat.S_ISREG(node.mode) and digest(node.data) == entry["sha256"], remote
    else:
        target = DIRECTORIES[scenario] / "download"
        for name, data in TREE_FILES.items():
            assert (target / "treeA" / name).read_bytes() == data, name
        assert (target / "treeA" / "empty").is_dir()
        assert (target / "mixed.txt").read_bytes() == MIXED
        assert not (target / "treeA" / "new-entry.bin").exists(), "A newly added remote source was automatically included"


def assert_outcomes(cases, output):
    product = [json.loads(line) for line in output.read_text(encoding="utf-8").splitlines() if line.strip()]
    results = [event for event in product if event.get("kind") == "tree-result"]
    assert Counter(event["scenario"] for event in results) == Counter(case[0] for case in cases), "Native tree-result events are missing or duplicated"
    reports = []
    for scenario, direction, action in cases:
        result = next(event for event in results if event["scenario"] == scenario)
        assert isinstance(result.get("adopted"), bool), result
        assert isinstance(result.get("recoveryId"), str) and result["recoveryId"], result
        assert isinstance(result.get("rootId"), str) and result["rootId"], result
        fs = base.FILESYSTEMS[scenario]
        events = [event for event in base.RECORDS if event.get("scenario") == scenario]
        after = [event for event in events if event["kind"] == "tree-mutation-request" and event["afterMarker"]]
        if action in {"ack-mkdir", "ack-publish"}:
            assert result["state"] == "uncertain" and result["ackCommitFailed"] and not result["adopted"]
            exact = result["uncertainPath"]
            if direction == "upload":
                assert exact in fs.nodes, "Directory-ledger ACK failure was before the actual remote operation"
                assert stat.S_ISDIR(fs.nodes[exact].mode) if action == "ack-mkdir" else stat.S_ISREG(fs.nodes[exact].mode)
            else:
                assert Path(exact).is_dir() if action == "ack-mkdir" else Path(exact).is_file()
            reports.append({"scenario": scenario, "state": result["state"], "uncertainPath": exact, "ackCommitFailed": True})
            continue
        if action in {"open-denied", "open-lost"}:
            assert result["state"] == "interrupted" and result.get("createdPartPreserved") is True
            temporary = Path(result["oldTemporary"])
            assert temporary.is_file(), "Source OPEN failure deleted an owned safe local temporary"
            store = output.parent / "journals" / scenario / "tree-recovery-v1"
            heads = list(store.glob("*/head.json"))
            assert len(heads) == 1, "Source OPEN failure changed or forked the original attempt"
            head = json.loads(heads[0].read_text(encoding="utf-8"))
            record = head["record"]
            assert record["id"] == result["recoveryId"] == record["rootId"] == result["rootId"]
            assert record["sealed"] and not record["retired"]
            checkpoint = json.loads((heads[0].parent / "checkpoint.json").read_text(encoding="utf-8"))["checkpoint"]
            plan = json.loads((heads[0].parent / head["plan"]["file"]).read_text(encoding="utf-8"))
            node = plan["nodes"][checkpoint["index"]]
            assert node["remote"] == "/checkpoint/treeA/10-current.bin" and node["kind"] == "file"
            assert checkpoint["phase"] == "temporaryIntent" and checkpoint["offset"] == 0
            assert checkpoint["temporary"] == str(temporary)
            assert checkpoint["total"] == node["size"] == len(TREE_FILES["10-current.bin"])
            assert checkpoint["sha256"] == node["sha256"] == digest(TREE_FILES["10-current.bin"])
            assert checkpoint["prefixSha256"] == digest(b"")
            assert temporary.stat().st_size == 0 and digest(temporary.read_bytes()) == digest(b"")
            assert not (DIRECTORIES[scenario] / "download" / "treeA" / "10-current.bin").exists()
            assert not (DIRECTORIES[scenario] / "download" / "treeA" / "20-pending.bin").exists()
            expected = "tree-source-open-denied" if action == "open-denied" else "tree-source-open-ack-lost"
            assert [event for event in events if event["kind"] == expected and event["localPartCreated"]]
            reports.append({"scenario": scenario, "state": result["state"], "createdPartPreserved": True})
            continue
        if action == "cancel-close":
            assert result["state"] in {"abandoned", "cancelled"} and result["sameConnectionUsable"]
            assert not Path(result["oldTemporary"]).exists() if direction == "download" else result["oldTemporary"] not in fs.nodes
            assert [event for event in events if event["kind"] == "tree-close-ack-pending" and event["actualCloseCompleted"]]
            assert [event for event in events if event["kind"] == "tree-close-ack-released"]
            if direction == "upload":
                assert "/checkpoint/sourceA/10-current.bin" not in fs.nodes and "/checkpoint/sourceA/20-pending.bin" not in fs.nodes
                assert bytes(fs.lookup("/checkpoint/after-cancel.txt").data) == SMALL
            else:
                assert not (DIRECTORIES[scenario] / "download" / "treeA" / "10-current.bin").exists()
                assert not (DIRECTORIES[scenario] / "download" / "treeA" / "20-pending.bin").exists()
                assert (DIRECTORIES[scenario] / "after-cancel.txt").read_bytes() == MIXED
            reports.append({"scenario": scenario, "state": result["state"], "sameConnectionUsable": True})
            continue
        if action in {"target-conflict", "target-link"}:
            target = DIRECTORIES[scenario] / "download"
            assert not [event for event in events if event["kind"] == "tree-mutation-request"], "Download conflict modified remote sources"
            assert (DIRECTORIES[scenario] / "outside" / "guard.bin").read_bytes() == b"outside guard"
            if action == "target-conflict":
                assert (target / "treeA").read_bytes() == b"existing target file"
                assert (target / "mixed.txt").read_bytes() == MIXED and result["state"] == "completed"
            else:
                assert not (target / "mixed.txt").exists(), "Safety link failure continued independent file work"
                assert sorted(p.name for p in (DIRECTORIES[scenario] / "outside").iterdir()) == ["guard.bin"]
                assert result["state"] in {"failed", "interrupted"}
            reports.append({"scenario": scenario, "state": result["state"], "recoverable": result["recoverable"], "outsideUnchanged": True})
            continue
        if action not in INTENT_FAULTS:
            assert fs.marker_applied, f"{scenario}: no marker was consumed before recovery/cancellation"
            assert [local_snapshot(root) for root in SOURCE_ROOTS[scenario]] == fs.marker_source_snapshots, "Product modified a local source tree"
        check_protected(fs, events)
        if action not in INTENT_FAULTS | {"unsealed"}:
            assert result["offsetBefore"] >= 256 * 1024, f"{scenario}: the current large file had no real confirmed prefix"
            assert result["completedBefore"] > 0, f"{scenario}: no earlier item was completed"
            assert isinstance(result.get("oldTemporary"), str) and result["oldTemporary"], result
            if action != "cancel":
                assert fs.marker_command.get("protect") == result["oldTemporary"], "The recovery marker did not protect the checkpoint's actual old partial"
        if action in DIFFERENCES:
            assert result["state"] == "blocked" and result["differences"] > 0 and not result["adopted"], result
            assert not after, f"{scenario}: read-only preflight attempted remote mutations: {after}"
            assert remote_snapshot(fs) == fs.marker_remote_snapshot, "Remote objects changed after the failing preflight"
            assert local_snapshot(DIRECTORIES[scenario] / "download") == fs.marker_local_snapshot, "Local targets changed after the failing preflight"
            if action.startswith("source-"):
                filename = {"source-pending": "20-pending.bin", "source-current": "10-current.bin", "source-completed": "00-done.bin"}[action]
                if direction == "upload":
                    source = SOURCE_ROOTS[scenario][0] / filename
                    assert source.read_bytes() != TREE_FILES[filename] and source.stat().st_size == len(TREE_FILES[filename])
                    assert (source.stat().st_size, source.stat().st_mtime_ns) == INITIAL_SOURCE_STATS[scenario][str(source)], "The source counterexample did not retain its size and mtime"
                else:
                    assert [event for event in events if event["kind"] == "tree-fixture-mutate" and event["path"] == "/checkpoint/treeA/" + filename], "The intended remote source mutation was not injected"
            elif action == "target-completed":
                if direction == "upload":
                    assert [event for event in events if event["kind"] == "tree-fixture-mutate" and event["path"] == "/checkpoint/sourceA/00-done.bin"]
                else:
                    target = DIRECTORIES[scenario] / "download" / "treeA" / "00-done.bin"
                    assert target.stat().st_size == len(TREE_FILES["00-done.bin"]) and target.read_bytes() != TREE_FILES["00-done.bin"]
            elif action == "part-change":
                if direction == "upload":
                    assert [event for event in events if event["kind"] == "tree-fixture-mutate" and event["path"] == result["oldTemporary"]]
                else:
                    old = Path(result["oldTemporary"]).read_bytes()
                    assert len(old) >= result["offsetBefore"] and old[0] != TREE_FILES["10-current.bin"][0]
            elif action == "part-missing":
                assert not fs.protected_exists, "The missing-part counterexample retained its old partial"
        elif action in {"live", "resume", "unsealed", "new-source", "hard-stop", "invalid-name"}:
            assert result["state"] == ("partial" if action == "invalid-name" else "completed"), result
            check_final_tree(scenario, direction, fs)
            if action == "live":
                assert result.get("continueGapInjected") is True, "Live continuation did not exercise the tree_step/step race"
            if action == "invalid-name":
                assert not (DIRECTORIES[scenario] / "download" / "CON").exists()
                assert not (DIRECTORIES[scenario] / "download" / "treeA" / "bad?.bin").exists()
            if action == "unsealed":
                assert not [event for event in events if event["kind"] == "tree-mutation-request" and not event["afterMarker"]], "Unsealed planning modified a remote target"
                assert not fs.marker_local_snapshot, "Unsealed planning modified a local target"
            elif direction == "upload":
                copies = [event for event in events if event["kind"] == "copy-data"]
                assert copies and fs.protected, "Upload continuation did not copy the protected confirmed prefix"
                destination = copies[0]["destination"]
                offset = 0
                for copy in copies:
                    assert copy["source"] == fs.protected and copy["destination"] == destination
                    assert copy["sourceOffset"] == copy["destinationOffset"] == offset
                    offset += copy["bytes"]
                assert offset == result["offsetBefore"], "Upload copied bytes outside the durable confirmed prefix"
                writes = [event for event in events if event["kind"] == "tree-write-request" and event["afterMarker"] and event["path"] == destination]
                assert writes and writes[0]["offset"] == offset, "Upload did not continue at the exact confirmed offset"
            else:
                marker_index = next(index for index, event in enumerate(events) if event["kind"] == "tree-marker-applied")
                reads = [event for event in events[marker_index + 1:] if event["kind"] == "read" and event["path"] == "/checkpoint/treeA/10-current.bin"]
                assert reads and reads[0]["offset"] == 0, "Download omitted the full source preflight"
                assert any(left["offset"] > result["offsetBefore"] and right["offset"] == result["offsetBefore"]
                           for left, right in zip(reads, reads[1:])), "Download did not reuse its confirmed nonzero prefix after full source preflight"
        elif action in COPY_FAULTS:
            assert result["state"] != "completed", result
            assert "/checkpoint/sourceA/10-current.bin" not in fs.nodes, "Failed copying published the current file"
            assert "/checkpoint/sourceA/20-pending.bin" not in fs.nodes, "Failed copying dispatched the pending file"
            assert not [event for event in after if event["operation"] in {"mkdir", "hardlink", "rename"}], "Failed copying published or created a later target"
            copies = [event for event in events if event["kind"] == "copy-data"]
            if action == "copy-missing":
                assert not copies and all(not event["copyData"] for event in events if event["kind"] == "tree-version")
            else:
                assert copies and action in fs.faults, "The requested copy fault did not execute"
            if action == "copy-lost":
                lost = [event for event in events if event["kind"] == "tree-copy-executed-ack-lost"]
                assert len(lost) == 1 and lost[0]["copied"] > 0, "Copy ACK loss was not after a real successful copy"
                assert [event for event in events if event["kind"] == "dropped-status"]
        elif action == "cancel":
            assert result["state"] in {"cancelled", "abandoned"} and not result["adopted"], result
            assert all(event["operation"] == "remove" and event["path"] == result["oldTemporary"] for event in after), "Cancel touched an object other than its owned current partial"
            if direction == "upload":
                assert bytes(fs.lookup("/checkpoint/sourceA/00-done.bin").data) == TREE_FILES["00-done.bin"]
                assert "/checkpoint/sourceA/10-current.bin" not in fs.nodes and "/checkpoint/sourceA/20-pending.bin" not in fs.nodes
                assert result["oldTemporary"] not in fs.nodes, "Cancel did not clean its healthy owned remote partial"
            else:
                target = DIRECTORIES[scenario] / "download" / "treeA"
                assert (target / "00-done.bin").read_bytes() == TREE_FILES["00-done.bin"]
                assert not (target / "10-current.bin").exists() and not (target / "20-pending.bin").exists()
                assert not Path(result["oldTemporary"]).exists(), "Cancel did not clean its healthy owned local partial"
        elif action in INTENT_FAULTS:
            assert result["state"] == "uncertain" and not result["adopted"], result
            lost = [event for event in events if event["kind"] == "tree-intent-executed-ack-lost"]
            assert len(lost) == 1 and lost[0]["status"] == paramiko.SFTP_OK
            assert lost[0]["path"] in fs.nodes, "Intent ACK was lost before the actual remote mutation"
            assert [event for event in events if event["kind"] == "dropped-status"]
        reports.append({"scenario": scenario, "state": result["state"], "offsetBefore": result["offsetBefore"],
                        "differences": result["differences"], "afterMarkerMutations": dict(Counter(event["operation"] for event in after)),
                        "oldPartUnchanged": True if fs.protected or fs.protected_local else None})
        base.record("tree-outcome-verified", **reports[-1])
    return reports


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    parser.add_argument("--runner", type=Path, required=True, help="Prebuilt Rust test binary; this fixture never builds or invokes Cargo")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--scenario", action="append", choices=[case[0] for case in CASES])
    selection.add_argument("--all", action="store_true", help="Run all 43 real-protocol fault cases")
    parser.add_argument("--evidence-root", type=Path, default=ROOT / ".local/sftp-tree-resume")
    args = parser.parse_args()
    selected = set(args.scenario or DEFAULTS)
    cases = [case for case in CASES if args.all or case[0] in selected]
    assert args.helper.is_file(), "Supply --helper with the production ASKPASS helper EXE"
    assert args.runner.is_file(), "Supply --runner with the separately built Rust test binary"
    run = args.evidence_root.resolve() / ("native-tree-resume-" + time.strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}")
    run.mkdir(parents=True)
    base.MemoryFS, base.FileHandle, base.Files, base.Protocol = TreeFS, TreeHandle, TreeFiles, TreeProtocol
    base.HOST_KEY, base.CLIENT_KEY = paramiko.RSAKey.generate(2048), paramiko.RSAKey.generate(2048)
    identity, known = run / "identity", run / "known_hosts"
    base.CLIENT_KEY.write_private_key_file(str(identity))
    base.protect_key(identity)
    server = base.Server(("127.0.0.1", 0), base.SSH)
    port = server.server_address[1]
    base.ALLOWED_PORTS.add(port)
    known.write_text(f"[127.0.0.1]:{port} {base.HOST_KEY.get_name()} {base.HOST_KEY.get_base64()}\n", encoding="utf-8")
    config = run / "config"
    config.write_text("".join(f"Host {case[0]}\n User {case[0]}\n" for case in cases) +
                      f'Host *\n HostName 127.0.0.1\n Port {port}\n IdentityFile "{identity.as_posix()}"\n UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n StrictHostKeyChecking yes\n', encoding="utf-8")
    plan_cases = []
    for scenario, direction, action in cases:
        local = run / scenario
        local.mkdir()
        roots = [local / "sourceA", local / "sourceB"]
        for root in roots:
            root.mkdir()
        for name, data in TREE_FILES.items():
            (roots[0] / name).write_bytes(data)
        (roots[0] / "empty").mkdir()
        (roots[1] / "small").write_bytes(SMALL)
        (local / "download").mkdir()
        if action in {"target-conflict", "target-link"}:
            outside = local / "outside"
            outside.mkdir()
            (outside / "guard.bin").write_bytes(b"outside guard")
            if action == "target-conflict":
                (local / "download" / "treeA").write_bytes(b"existing target file")
            else:
                subprocess.run(["cmd.exe", "/c", "mklink", "/J", str(local / "download" / "treeA"), str(outside)], check=True, capture_output=True)
        DIRECTORIES[scenario], SOURCE_ROOTS[scenario] = local, roots
        INITIAL_SOURCE_STATS[scenario] = {str(path): (path.stat().st_size, path.stat().st_mtime_ns)
                                          for root in roots for path in root.rglob("*") if path.is_file()}
        marker = local / "mutation.json"
        resume.MARKERS[scenario] = marker
        plan_cases.append({"scenario": scenario, "host": {"address": "127.0.0.1", "port": port, "user": scenario, "sshAlias": scenario, "auth": "default"},
                           "localDirectory": str(local), "upload": direction == "upload", "recoverable": "-once-" not in scenario, "action": action,
                           "mutationMarker": str(marker), "sourceRoots": [str(root) for root in roots],
                           "remoteRoots": ["/checkpoint/treeA", "/checkpoint/mixed.txt"] + (["/checkpoint/CON"] if action == "invalid-name" else [])})
    output, plan = run / "events.jsonl", run / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "knownHosts": str(known), "output": str(output),
                               "journalDirectory": str(run / "journals"), "cases": plan_cases}, ensure_ascii=False), encoding="utf-8")
    env = os.environ | {"SUTERM_SFTP_TREE_RESUME_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
    command = [str(args.runner.resolve()), RUNNER_TEST, "--ignored", "--exact", "--nocapture"]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        base.run_product(command, env, run)
        reports = assert_outcomes(cases, output)
        assert not [event for event in base.RECORDS if event["kind"].startswith("unexpected-")]
        (run / "assertions.json").write_text(json.dumps(reports, ensure_ascii=False, indent=2), encoding="utf-8")
        base.record("fixture-passed", scenarios=[case[0] for case in cases])
    finally:
        server.shutdown()
        server.server_close()
        (run / "server-records.json").write_text(json.dumps(base.RECORDS, ensure_ascii=False, indent=2), encoding="utf-8")
        (run / "filesystem-summary.json").write_text(json.dumps({scenario: remote_snapshot(fs) for scenario, fs in base.FILESYSTEMS.items()}, ensure_ascii=False, indent=2), encoding="utf-8")
        print(run)


if __name__ == "__main__":
    main()
