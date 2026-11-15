"""Loopback recursive SFTP acceptance against the production Rust tree actor.

The existing sftp-files.py supplies authentication, binary SFTP handles, process
tracking and the Paramiko transport. Only this module adds directory fixtures and
faults. No user host, SSH config, credentials or filesystem tree is used.
"""

import argparse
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
from paramiko import SFTPHandle
from paramiko.message import Message
from paramiko.sftp import CMD_CLOSE, CMD_EXTENDED, CMD_NAME


SPEC = importlib.util.spec_from_file_location("suterm_sftp_files", Path(__file__).with_name("sftp-files.py"))
base = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(base)
ROOT = base.ROOT
SCENARIOS = [
    "tree-journal-intent-failure", "tree-journal-publish-failure",
    "tree-roundtrip", "tree-conflicts", "tree-dot-pages", "tree-empty-pages",
    "tree-repeat", "tree-invalid-name", "tree-invalid-utf8", "tree-depth",
    "tree-permission", "tree-source-change", "tree-cancel-scan",
    "tree-cancel-write", "tree-cancel-close", "tree-uncertain",
    "tree-open-ack-lost", "tree-local-cleanup-residual", "tree-close-denied",
]
UPLOAD_ONLY = {"tree-cancel-write", "tree-cancel-close", "tree-uncertain", "tree-open-ack-lost", "tree-close-denied", "tree-journal-intent-failure", "tree-journal-publish-failure"}
SCAN_FAILURE = {"tree-empty-pages", "tree-repeat", "tree-invalid-name", "tree-depth", "tree-cancel-scan"}
ORIGINAL = b"LOCAL-ORIGINAL-MUST-NOT-BE-OVERWRITTEN"
MIXED = b"independent mixed file\x00\xff\n"
OUTSIDE = b"OUTSIDE-GUARD-MUST-REMAIN-UNCHANGED"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def mkdirs(nodes, path):
    parent = posixpath.dirname(path)
    if parent and parent not in nodes:
        mkdirs(nodes, parent)
    nodes.setdefault(path, base.Node(mode=stat.S_IFDIR | 0o755))


class MemoryFS(base.MemoryFS):
    def __init__(self, scenario):
        self.scenario = scenario
        self.lock = threading.RLock()
        self.lstats = {}
        self.nodes = {"/": base.Node(mode=stat.S_IFDIR | 0o755)}
        mkdirs(self.nodes, "/checkpoint/treeA")
        for directory in ["empty", "deep/中文/empty", ".hidden-directory/empty"]:
            mkdirs(self.nodes, "/checkpoint/treeA/" + directory)
        if scenario == "tree-local-cleanup-residual":
            # Schedule this file ahead of the ordinary files so the runner's
            # first 64 KiB checkpoint belongs to this delayed active part.
            self.nodes["/checkpoint/treeA/payload.bin"] = base.Node(base.PAYLOAD * 64)
        for index in range(80):
            self.nodes[f"/checkpoint/treeA/file-{index:03}.bin"] = base.Node(bytes([index]) * (1024 + index))
        self.nodes["/checkpoint/treeA/.hidden"] = base.Node(b"hidden-content\0")
        self.nodes["/checkpoint/treeA/deep/中文/Unicode 😀.txt"] = base.Node("多层目录内容 😀".encode())
        self.nodes["/checkpoint/treeA/as-file.bin"] = base.Node(b"remote-file")
        self.nodes["/checkpoint/mixed.txt"] = base.Node(MIXED)
        self.nodes["/outside-guard.bin"] = base.Node(OUTSIDE)
        self.nodes["/checkpoint/treeA/link-outside"] = base.Node(mode=stat.S_IFLNK | 0o777, target="/outside-guard.bin")
        if scenario == "tree-repeat":
            self.nodes["/checkpoint/treeA/repeat.bin"] = base.Node(b"repeat")
        if scenario == "tree-depth":
            path = "/checkpoint/treeA"
            for index in range(65):
                path += f"/d{index:02}"
                mkdirs(self.nodes, path)
            self.nodes[path + "/too-deep.bin"] = base.Node(b"depth-guard")
        if scenario == "tree-conflicts":
            for name in ["Case.bin", "case.bin", "bad?.bin", "CON"]:
                self.nodes["/checkpoint/treeA/" + name] = base.Node(name.encode())
        if scenario == "tree-permission":
            self.nodes["/checkpoint/treeA/scan-denied"] = base.Node(mode=stat.S_IFDIR | 0o755)
            self.nodes["/checkpoint/treeA/blocked.bin"] = base.Node(b"lstat-denied")
            self.nodes["/checkpoint/treeA/open-denied.bin"] = base.Node(b"open-denied")
        if scenario == "tree-source-change":
            self.nodes["/checkpoint/treeA/changed.bin"] = base.Node(b"original-before-change")


class FileHandle(base.FileHandle):
    def read(self, offset, length):
        if self.fs.scenario == "tree-local-cleanup-residual" and self.path == "/checkpoint/treeA/payload.bin":
            base.record("tree-read-delayed", scenario=self.fs.scenario, path=self.path, offset=offset, delayMs=50)
            time.sleep(0.05)
        return super().read(offset, length)

    def write(self, offset, data):
        if self.fs.scenario == "tree-cancel-write":
            time.sleep(0.05)
        return super().write(offset, data)

    def close(self):
        if self.fs.scenario == "tree-cancel-close" and posixpath.basename(self.path).startswith(".suterm-upload-"):
            base.record("tree-close-delayed", scenario=self.fs.scenario, path=self.path, delayMs=800)
            time.sleep(0.8)
        return super().close()


class Files(base.Files):
    def list_folder(self, path):
        if self.scenario == "tree-permission" and self.fs.path(path).endswith("/scan-denied"):
            base.record("tree-permission-denied", scenario=self.scenario, path=self.fs.path(path), operation="opendir")
            return paramiko.SFTP_PERMISSION_DENIED
        entries = super().list_folder(path)
        if isinstance(entries, list) and self.fs.path(path) == "/checkpoint/treeA":
            if self.scenario == "tree-invalid-name":
                entries.insert(2, base.Node().attributes("bad/name"))
            if self.scenario == "tree-invalid-utf8":
                entries.insert(2, base.Node().attributes(b"invalid-\xff-name"))
        return entries

    def lstat(self, path):
        normalized = self.fs.path(path)
        with self.fs.lock:
            count = self.fs.lstats[normalized] = self.fs.lstats.get(normalized, 0) + 1
            base.record("tree-lstat", scenario=self.scenario, path=normalized, count=count)
            if self.scenario == "tree-permission" and normalized.endswith("/blocked.bin"):
                base.record("tree-permission-denied", scenario=self.scenario, path=normalized, operation="lstat")
                return paramiko.SFTP_PERMISSION_DENIED
            if self.scenario == "tree-source-change" and normalized.endswith("/changed.bin") and count == 2:
                node = self.fs.nodes[normalized]
                node.data.extend(b"-CHANGED")
                node.mtime += 10
                base.record("tree-source-changed", scenario=self.scenario, path=normalized, count=count)
        return super().lstat(path)

    def open(self, path, flags, attr):
        normalized = self.fs.path(path)
        if self.scenario == "tree-permission" and normalized.endswith("/open-denied.bin"):
            base.record("tree-permission-denied", scenario=self.scenario, path=normalized, operation="open")
            return paramiko.SFTP_PERMISSION_DENIED
        result = super().open(path, flags, attr)
        return FileHandle(self.fs, normalized, flags) if isinstance(result, base.FileHandle) else result


class Protocol(base.Protocol):
    def _send_handle_response(self, request_number, handle, folder=False):
        if (self.server.scenario == "tree-open-ack-lost" and not folder and isinstance(handle, FileHandle)
                and posixpath.basename(handle.path).startswith(".suterm-upload-")):
            # Files.open has already performed the real exclusive CREATE. The
            # client never learns the handle, so the exact part must survive in
            # its paused result rather than being silently treated as absent.
            assert handle.path in self.server.fs.nodes
            base.record("tree-open-ack-dropped", scenario=self.server.scenario, path=handle.path)
            self.sock.close()
            raise EOFError("Synthetic upload OPEN HANDLE acknowledgement loss")
        return super()._send_handle_response(request_number, handle, folder)

    def _open_folder(self, request_number, path):
        entries = self.server.list_folder(path)
        if not isinstance(entries, list):
            return self._send_status(request_number, entries)
        folder = SFTPHandle()
        folder.tree_path = self.server.fs.path(path)
        folder.tree_reads = 0
        if self.server.scenario == "tree-dot-pages":
            entries = [entry for entry in entries if entry.filename not in [".", ".."]]
        folder._set_files(entries)
        self._send_handle_response(request_number, folder, True)

    def _name_page(self, request_number, entries):
        response = Message()
        response.add_int(request_number)
        response.add_int(len(entries))
        for entry in entries:
            response.add_string(entry.filename)
            response.add_string(entry)
            entry._pack(response)
        self._send_packet(CMD_NAME, response)

    def _read_folder(self, request_number, folder):
        scenario = self.server.scenario
        folder.tree_reads += 1
        base.record("tree-readdir", scenario=scenario, path=folder.tree_path, page=folder.tree_reads)
        if scenario == "tree-cancel-scan":
            time.sleep(0.2)
        if scenario == "tree-empty-pages" and folder.tree_path == "/checkpoint/treeA":
            return self._name_page(request_number, [])
        if scenario == "tree-repeat" and folder.tree_path == "/checkpoint/treeA":
            return self._name_page(request_number, [base.Node(b"repeat").attributes("repeat.bin")])
        if scenario == "tree-dot-pages" and folder.tree_reads == 1:
            base.record("tree-dot-only-page", scenario=scenario, path=folder.tree_path)
            return self._name_page(request_number, [base.Node(mode=stat.S_IFDIR | 0o755).attributes(name) for name in [".", ".."]])
        return super()._read_folder(request_number, folder)

    def _process(self, packet_type, request_number, msg):
        if packet_type == CMD_CLOSE and self.server.scenario == "tree-close-denied":
            handle_name = Message(msg.get_remainder()).get_binary()
            handle = self.file_table.get(handle_name)
            if handle is not None:
                # A real denied CLOSE keeps the server-side handle open. Do
                # not run Paramiko's normal close path or erase its table slot.
                base.record("tree-close-denied", scenario=self.server.scenario, path=handle.path, openHandles=len(self.file_table))
                self._send_status(request_number, paramiko.SFTP_PERMISSION_DENIED)
                assert self.file_table.get(handle_name) is handle
                return
        if packet_type == CMD_EXTENDED and self.server.scenario == "tree-uncertain":
            copy = Message(msg.get_remainder())
            tag = copy.get_text()
            if tag == "hardlink@openssh.com":
                source, target = copy.get_text(), copy.get_text()
                result = self.server.hardlink(source, target)
                base.record("tree-hardlink-ack-dropped", scenario=self.server.scenario, source=source, target=target, result=result)
                assert result == paramiko.SFTP_OK, "uncertain injection must follow a successful actual publication"
                self.sock.close()
                raise EOFError("Synthetic directory publication ACK loss")
            msg = Message(Message().add_string(tag).asbytes() + copy.get_remainder())
        return super()._process(packet_type, request_number, msg)


def local_manifest(root):
    files, directories, links = {}, {""}, set()
    for parent, names, filenames in os.walk(root, followlinks=False):
        relative = Path(parent).relative_to(root)
        for name in names:
            target = Path(parent) / name
            key = (relative / name).as_posix()
            (links if target.is_symlink() else directories).add(key)
        for name in filenames:
            target = Path(parent) / name
            key = (relative / name).as_posix()
            if target.is_symlink():
                links.add(key)
            else:
                files[key] = {"bytes": target.stat().st_size, "sha256": sha(target.read_bytes())}
    return {"files": files, "directories": sorted(directories), "links": sorted(links)}


def remote_manifest(fs, root):
    files, directories, links = {}, set(), set()
    with fs.lock:
        for path, node in fs.nodes.items():
            if path != root and not path.startswith(root.rstrip("/") + "/"):
                continue
            relative = path[len(root):].lstrip("/")
            if stat.S_ISDIR(node.mode):
                directories.add(relative)
            elif stat.S_ISLNK(node.mode):
                links.add(relative)
            else:
                files[relative] = {"bytes": len(node.data), "sha256": sha(node.data)}
    return {"files": files, "directories": sorted(directories), "links": sorted(links)}


def seed_local(directory, scenario):
    directory.mkdir()
    (directory / "download").mkdir()
    (directory / "outside-guard.bin").write_bytes(OUTSIDE)
    for name in ["sourceA", "sourceB"]:
        root = directory / name
        for relative in ["empty", "deep/中文/empty", ".hidden-directory/empty"]:
            (root / relative).mkdir(parents=True)
        count = 80 if name == "sourceA" else 3
        for index in range(count):
            (root / f"local-{index:03}.bin").write_bytes(bytes([index]) * (32 + index))
        (root / ".hidden").write_bytes(b"local-hidden\0")
        (root / "deep/中文/Unicode 😀.txt").write_text("本地多层目录 😀", encoding="utf-8")
        (root / "payload.bin").write_bytes(base.PAYLOAD * (128 if scenario == "tree-cancel-write" else 1))
        try:
            (root / "link-outside").symlink_to(directory / "outside-guard.bin")
            base.record("local-link-created", scenario=scenario, path=str(root / "link-outside"))
        except OSError as exc:
            base.record("local-link-unavailable", scenario=scenario, reason=str(exc))
    if scenario == "tree-conflicts":
        target = directory / "download/treeA"
        target.mkdir()
        (target / "file-000.bin").write_bytes(ORIGINAL)
        (target / "deep").write_bytes(ORIGINAL)
        (target / "empty").mkdir()
        (target / "as-file.bin").mkdir()
        (directory / "download/mixed.txt").write_bytes(ORIGINAL)
    return {name: local_manifest(directory / name) for name in ["sourceA", "sourceB"]}


def assert_download(fs, directory, scenario):
    target = directory / "download"
    expected = remote_manifest(fs, "/checkpoint/treeA")
    expected["links"] = []
    if scenario == "tree-conflicts":
        assert (target / "treeA/file-000.bin").read_bytes() == ORIGINAL, "same-name file was overwritten"
        assert (target / "treeA/deep").read_bytes() == ORIGINAL, "directory/file type conflict overwrote the original"
        assert (target / "treeA/as-file.bin").is_dir(), "file/directory type conflict replaced a directory"
        assert (target / "mixed.txt").read_bytes() == ORIGINAL, "mixed existing file was overwritten"
        assert (target / "treeA/file-001.bin").read_bytes() == bytes(fs.nodes["/checkpoint/treeA/file-001.bin"].data), "independent item did not continue"
        assert (target / "treeA/empty").is_dir(), "same-name directory did not merge"
        names = {item.name for item in (target / "treeA").iterdir()}
        assert "Case.bin" in names and "case.bin" not in names, "case collision was renamed or silently overwritten"
        assert (target / "treeA/Case.bin").read_bytes() == b"Case.bin"
        assert not names.intersection({"bad?.bin", "CON"}), "invalid Windows names reached the local tree"
        assert not (target / "treeA/link-outside").exists(), "remote symlink was followed"
        return
    if scenario == "tree-permission":
        expected["directories"].remove("scan-denied")
        for name in ["blocked.bin", "open-denied.bin"]:
            expected["files"].pop(name)
    if scenario == "tree-source-change":
        expected["files"].pop("changed.bin")
    actual = local_manifest(target / "treeA")
    assert actual == expected, f"{scenario} tree mismatch: actual={actual}, expected={expected}"
    assert (target / "mixed.txt").read_bytes() == MIXED, "independent selected root was not downloaded"


def assert_outcomes(scenarios, directories, uploads, output):
    product_events = base.events(output)
    assert output.is_file() and product_events, "Rust tree runner emitted no JSONL evidence"
    for scenario in scenarios:
        own = [item for item in base.RECORDS if item.get("scenario") == scenario]
        mutations = [item for item in own if item["kind"] in ["write", "mkdir", "hardlink", "rename", "remove"]
                     and not (item["kind"] == "mkdir" and item.get("path") == "/checkpoint/independent")]
        assert any(item["kind"] == "version" for item in own), f"{scenario} never reached the actual SFTP server"
        fs = base.FILESYSTEMS[scenario]
        directory = directories[scenario]
        terminal = [item["batch"] for item in product_events if item.get("jobId") == scenario and isinstance(item.get("batch"), dict)
                    and item["batch"].get("state") not in ["scanning", "queued", "transferring"]]
        assert terminal, f"{scenario} emitted no final batch summary"
        expected_state = ("uncertain" if scenario in ["tree-uncertain", "tree-journal-publish-failure"] else "paused" if scenario in ["tree-open-ack-lost", "tree-local-cleanup-residual", "tree-close-denied", "tree-journal-intent-failure"] else "cancelled" if scenario.startswith("tree-cancel-") else
                          "failed" if scenario in SCAN_FAILURE else "partial" if scenario in ["tree-conflicts", "tree-invalid-utf8", "tree-permission", "tree-source-change"] else "completed")
        assert all(value["state"] == expected_state for value in terminal), f"{scenario} terminal states were {[value['state'] for value in terminal]}"
        assert bytes(fs.nodes["/outside-guard.bin"].data) == OUTSIDE, "remote outside guard changed"
        assert (directory / "outside-guard.bin").read_bytes() == OUTSIDE, "local outside guard changed"
        if scenario == "tree-roundtrip":
            for name, expected in uploads[scenario].items():
                expected = expected | {"links": []}
                assert remote_manifest(fs, "/checkpoint/" + name) == expected, f"{name} upload structure/SHA mismatch"
            assert_download(fs, directory, scenario)
        elif scenario in SCAN_FAILURE:
            assert local_manifest(directory / "download") == {"files": {}, "directories": [""], "links": []}, f"{scenario} wrote targets before scanning completed"
            assert not mutations, f"{scenario} mutated the remote tree"
            reads = [item for item in own if item["kind"] == "tree-readdir" and item["path"] == "/checkpoint/treeA"]
            if scenario == "tree-empty-pages":
                assert 16 <= len(reads) <= 20, f"no-progress budget was not enforced: {len(reads)} requests"
            if scenario == "tree-repeat":
                assert 2 <= len(reads) <= 5, f"repeated NAME pages were not stopped: {len(reads)} requests"
            base.record("tree-scan-zero-write-verified", scenario=scenario, readdirRequests=len(reads))
        elif scenario in UPLOAD_ONLY:
            publications = [item for item in own if item["kind"] == "hardlink"]
            if scenario.startswith("tree-journal-"):
                opens = [item for item in own if item["kind"] == "open"]
                if scenario == "tree-journal-intent-failure":
                    assert not opens and not publications, "failed tree intent still created a file"
                else:
                    assert len(opens) == 1 and len(publications) == 1, "tree durable-confirmation failure continued to later files"
                    assert not [item for item in own if item["kind"] == "remove"], "failed tree durable confirmation performed cleanup"
                    assert terminal[-1]["uncertainPath"] == publications[0]["target"]
                    assert terminal[-1]["residual"] == publications[0]["source"]
                base.record("tree-journal-failure-verified", scenario=scenario, noLaterFileCreation=True)
            elif scenario == "tree-uncertain":
                dropped = [item for item in own if item["kind"] == "tree-hardlink-ack-dropped"]
                assert len(dropped) == 1 and len(publications) == 1, "uncertainty did not follow exactly one actual publication"
                published = dropped[0]
                assert published["source"] in fs.nodes and published["target"] in fs.nodes, "uncertain published and temporary paths were not retained"
                assert bytes(fs.nodes[published["source"]].data) == bytes(fs.nodes[published["target"]].data), "uncertain target bytes differ from the published source"
                original = directory / published["target"].removeprefix("/checkpoint/")
                assert sha(original.read_bytes()) == sha(fs.nodes[published["target"]].data), "uncertain publication SHA differs from its original local file"
                assert terminal[-1]["uncertainPath"] == published["target"], "uncertain summary did not preserve the exact published path"
                assert terminal[-1]["residual"] == published["source"], "uncertain summary did not preserve the exact temporary path"
                base.record("tree-uncertain-path-verified", scenario=scenario, source=published["source"], target=published["target"], sha256=sha(fs.nodes[published["target"]].data))
            elif scenario == "tree-open-ack-lost":
                dropped = [item for item in own if item["kind"] == "tree-open-ack-dropped"]
                assert len(dropped) == 1, "OPEN acknowledgement loss did not follow exactly one exclusive CREATE"
                residual = dropped[0]["path"]
                assert any(item["kind"] == "open" and item.get("path") == residual and item.get("exclusive") for item in own), "OPEN loss was not injected after an exclusive CREATE"
                assert terminal[-1]["residual"] == residual, "paused OPEN result lost its exact temporary path"
                assert residual in fs.nodes and stat.S_ISREG(fs.nodes[residual].mode), "unacknowledged CREATE left no verifiable part"
                assert not fs.nodes[residual].data, "unacknowledged OPEN unexpectedly received file data"
                assert not publications and not [item for item in own if item["kind"] == "write"], "OPEN acknowledgement loss continued or published the transfer"
                assert "/checkpoint/sourceA/payload.bin" not in fs.nodes, "OPEN acknowledgement loss published the final payload"
                base.record("tree-open-residual-verified", scenario=scenario, path=residual, bytes=0)
            elif scenario == "tree-close-denied":
                denied = [item for item in own if item["kind"] == "tree-close-denied"]
                assert len(denied) == 1 and denied[0]["openHandles"] == 1, "denied file CLOSE was retried or allowed additional live file handles"
                residual = denied[0]["path"]
                assert terminal[-1]["residual"] == residual and residual in fs.nodes, "paused denied-CLOSE result lost the exact retained part"
                part = bytes(fs.nodes[residual].data)
                details = [entry for item in product_events if item.get("jobId") == scenario and isinstance(item.get("page"), dict)
                           for entry in item["page"].get("entries", []) if entry.get("residual") == residual]
                targets = {entry["path"] for entry in details}
                assert len(targets) == 1, "denied-CLOSE detail did not preserve the exact final target associated with its part"
                target = targets.pop()
                original = directory / target.removeprefix("/checkpoint/")
                assert part and part == original.read_bytes(), "denied CLOSE residual bytes/SHA differ from the complete original source"
                assert target not in fs.nodes and "/checkpoint/sourceA/payload.bin" not in fs.nodes and not publications, "denied CLOSE still published a final file"
                base.record("tree-close-residual-verified", scenario=scenario, path=residual, target=target, bytes=len(part), sha256=sha(part), openHandles=1)
            else:
                assert "/checkpoint/sourceA/payload.bin" not in fs.nodes, "cancelled large file was published"
                assert not [path for path in fs.nodes if posixpath.basename(path).startswith(".suterm-upload-")], "cancelled transfer left an owned temporary file"
                if scenario == "tree-cancel-close":
                    assert any(item["kind"] == "tree-close-delayed" for item in own), "CLOSE cancellation did not reach the delayed ACK"
                    assert not publications, "CLOSE cancellation published a file after cancellation"
                else:
                    assert any(item["kind"] == "write" and item["bytes"] > 0 for item in own), "write cancellation never transferred bytes"
        elif scenario == "tree-local-cleanup-residual":
            residual = terminal[-1].get("residual")
            assert residual, "paused local cleanup result lost the exact part path"
            part = Path(residual)
            assert part.is_file(), f"reported local residual does not exist: {residual}"
            normalized_part = Path(str(part.resolve()).removeprefix("\\\\?\\"))
            normalized_root = Path(str((directory / "download").resolve()).removeprefix("\\\\?\\"))
            relative = normalized_part.relative_to(normalized_root)
            assert relative.parts[0] == "treeA" and part.name.startswith(".suterm-download-") and part.suffix == ".part", "residual escaped the selected download tree"
            partial = part.read_bytes()
            source = bytes(fs.nodes["/checkpoint/treeA/payload.bin"].data)
            assert 65536 <= len(partial) < len(source), "cleanup cancellation did not retain an incomplete transferred part"
            assert partial == source[:len(partial)], "retained local part bytes differ from their source prefix"
            assert not (directory / "download/treeA/payload.bin").exists(), "local cleanup failure published the incomplete payload"
            assert (directory / "download/treeA/empty").is_dir(), "connection cancellation removed a completed directory"
            assert (directory / "download/mixed.txt").read_bytes() == MIXED, "connection cancellation removed a completed independent file"
            assert any(item["kind"] == "tree-read-delayed" for item in own), "cleanup failure did not exercise delayed streaming reads"
            assert not mutations, "local download cleanup failure mutated the remote filesystem"
            if os.name == "nt":
                assert part.stat().st_file_attributes & stat.FILE_ATTRIBUTE_READONLY, "cleanup residual was not the deliberately readonly owned part"
            base.record("tree-local-residual-verified", scenario=scenario, path=residual, bytes=len(partial), sha256=sha(partial), completedDirectoriesRetained=True)
        else:
            assert_download(fs, directory, scenario)
            assert not mutations, "download mutated the remote tree"
        if scenario == "tree-dot-pages":
            assert any(item["kind"] == "tree-dot-only-page" for item in own), "dot-only NAME page was not exercised"
            assert max(item["page"] for item in own if item["kind"] == "tree-readdir") > 1, "dot-only page was mistaken for EOF"
        if scenario == "tree-permission":
            assert {item["operation"] for item in own if item["kind"] == "tree-permission-denied"} == {"lstat", "open", "opendir"}
        if scenario == "tree-source-change":
            assert any(item["kind"] == "tree-source-changed" for item in own), "source change was not injected during revalidation"
        base.record("tree-scenario-verified", scenario=scenario, localDownload=local_manifest(directory / "download"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    parser.add_argument("--evidence-root", type=Path, default=ROOT / ".local/selection-recursive-sftp")
    parser.add_argument("--runner", type=Path, help="Prebuilt Rust test executable; otherwise Cargo runs native_tree_fixture")
    parser.add_argument("--scenario", action="append", choices=SCENARIOS, help="Repeat to restrict scenarios; default tree-roundtrip")
    args = parser.parse_args()
    scenarios = args.scenario or ["tree-roundtrip"]
    assert args.helper.is_file(), "Supply an existing product EXE for the production ASKPASS helper"
    run = args.evidence_root.resolve() / ("native-tree-" + time.strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}")
    run.mkdir(parents=True)
    base.MemoryFS, base.Files, base.Protocol = MemoryFS, Files, Protocol
    base.HOST_KEY, base.CLIENT_KEY = paramiko.RSAKey.generate(2048), paramiko.RSAKey.generate(2048)
    identity, known, config = run / "tree key", run / "known_hosts", run / "config"
    base.CLIENT_KEY.write_private_key_file(str(identity))
    base.protect_key(identity)
    server = base.Server(("127.0.0.1", 0), base.SSH)
    port = server.server_address[1]
    base.ALLOWED_PORTS.add(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    known.write_text(f"[127.0.0.1]:{port} {base.HOST_KEY.get_name()} {base.HOST_KEY.get_base64()}\n", encoding="utf-8")
    config.write_text("".join(f"Host {scenario}\n User {scenario}\n" for scenario in scenarios)
                      + f'Host *\n HostName 127.0.0.1\n Port {port}\n IdentityFile "{identity.as_posix()}"\n'
                      + f' UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n'
                      + " StrictHostKeyChecking yes\n BatchMode yes\n", encoding="utf-8")
    directories, uploads, cases = {}, {}, []
    for scenario in scenarios:
        directory = directories[scenario] = run / ("local-" + scenario)
        uploads[scenario] = seed_local(directory, scenario)
        case = {"jobId": scenario, "host": {"address": "127.0.0.1", "port": port, "user": scenario, "sshAlias": scenario, "auth": "default"},
                "commonKeyPath": None, "answers": [], "scenario": scenario, "localDirectory": str(directory),
                "remoteDirectory": "/checkpoint", "expectedPayloadFile": str(directory / "sourceA/payload.bin")}
        if scenario in ["tree-cancel-write", "tree-local-cleanup-residual"]:
            case["cancelAfterBytes"] = 65536
        if scenario in ["tree-cancel-scan", "tree-cancel-close"]:
            case["cancelAtState"] = "scanning" if scenario == "tree-cancel-scan" else "completing"
        cases.append(case)
    output, plan = run / "events.jsonl", run / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "knownHosts": str(known), "output": str(output), "cases": cases}, ensure_ascii=False), encoding="utf-8")
    base.record("tree-environment", clientSha256=sha((ROOT / "vendor/openssh-byte-input/ssh.exe").read_bytes()), helper=str(args.helper.resolve()))
    try:
        env = os.environ | {"SUTERM_SFTP_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
        test = "sftp_files::tests::native_tree_fixture"
        command = ([str(args.runner.resolve()), test, "--ignored", "--exact", "--nocapture"] if args.runner else
                   ["cargo", "test", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"), test, "--", "--ignored", "--exact", "--nocapture"])
        base.run_product(command, env, run)
        assert_outcomes(scenarios, directories, uploads, output)
        assert not [item for item in base.RECORDS if item["kind"].startswith("unexpected-")], "recursive SFTP requested a forbidden session or forwarding"
        base.record("tree-fixture-passed", scenarios=scenarios)
    finally:
        server.shutdown()
        server.server_close()
        (run / "server-records.json").write_text(json.dumps(base.RECORDS, ensure_ascii=False, indent=2), encoding="utf-8")
        summary = {scenario: remote_manifest(fs, "/") for scenario, fs in base.FILESYSTEMS.items()}
        (run / "filesystem-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        (run / "expected-uploads.json").write_text(json.dumps(uploads, ensure_ascii=False, indent=2), encoding="utf-8")
        print(run)


if __name__ == "__main__":
    main()
