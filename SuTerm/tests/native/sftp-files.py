"""Synthetic loopback SFTP v3 acceptance fixture for the production Rust runner.

No user SSH configuration, credentials, or host is used. The optional engine probe
only checks the embedded executable; the default path calls NativeProcess/ToolJobs
through sftp_files::tests::native_fixture and is the product integration test.
"""

import argparse
import errno
import hashlib
import json
import os
from pathlib import Path
import posixpath
import select
import socket
import socketserver
import stat
import struct
import subprocess
import threading
import time

import paramiko
import psutil
from paramiko import SFTPAttributes, SFTPHandle, SFTPServer, SFTPServerInterface
from paramiko.message import Message
from paramiko.sftp import (
    CMD_ATTRS, CMD_DATA, CMD_EXTENDED, CMD_HANDLE, CMD_INIT,
    CMD_MKDIR, CMD_NAME, CMD_READDIR, CMD_REMOVE, CMD_RENAME, CMD_RMDIR,
    CMD_STATUS, CMD_VERSION,
)

ROOT = Path(__file__).resolve().parents[2]
PASSWORD = "synthetic-口令-😀"
PASSPHRASE = "encrypted-密钥-😀"
PAYLOAD = bytes(range(256)) * 256
SPECIAL_NAMES = ["中文 😀.txt", "space 'double\".txt", "back\\slash*?.txt", "line\nfeed.txt", "-leading.txt"]
ENGINE_PROBE_SCENARIOS = ["checkpoint", "twohop", "external-proxy", "fragmented", "large"]
SCENARIOS = [
    "journal-intent-failure", "journal-publish-failure", "download-cleanup-residual",
    "idle-eof", "metadata-eof", "timeout-mkdir-ack", "truncated-download", "download-retry",
    "checkpoint", "twohop", "twohop-password", "external-proxy", "password", "encrypted-key", "no-hardlink",
    "reject-hardlink", "no-posix", "cleanup-failure", "lost-link-ack",
    "lost-mkdir-ack", "lost-rename-ack", "lost-remove-ack", "lost-rmdir-ack",
    "drop-before-link", "cancel-write", "cancel-close", "invalidate-close", "slow-list", "invalid-utf8", "malformed-name-count",
    "invalid-name-entry", "malformed-name-string", "malformed-longname-string",
    "malformed-handle-string", "malformed-status-string", "malformed-status-language",
    "malformed-attrs-extension-count", "malformed-attrs-extension-name", "malformed-attrs-extension-data",
    "malformed-name-attrs-extension-count", "malformed-name-attrs-extension-name", "malformed-name-attrs-extension-data",
    "trailing-status", "trailing-handle", "trailing-name", "trailing-attrs",
    "lstat-denied", "lstat-unsupported",
    "malformed-data-length", "missing-attrs", "wrong-id",
    "bad-version", "oversize-frame", "short-frame", "server-eof", "no-response",
    "fragmented", "large", "remote-copy",
]
RECORDS = []
RECORD_LOCK = threading.Lock()
FILESYSTEMS = {}
ALLOWED_PORTS = set()
HOST_KEY = None
CLIENT_KEY = None


def record(kind, **values):
    with RECORD_LOCK:
        RECORDS.append({"kind": kind, **values})


def error(exc):
    return SFTPServer.convert_errno(exc.errno or errno.EIO)


class Node:
    def __init__(self, data=b"", mode=stat.S_IFREG | 0o644, target=None):
        self.data = bytearray(data)
        self.mode = mode
        self.target = target
        self.mtime = 1_700_000_000

    def attributes(self, name=None):
        result = SFTPAttributes()
        result.st_mode = self.mode
        result.st_size = len(self.data)
        result.st_uid = result.st_gid = 1000
        result.st_atime = result.st_mtime = self.mtime
        if name is not None:
            result.filename = name
        return result


class MemoryFS:
    """POSIX names and atomic mutations, including byte names Windows cannot hold."""
    def __init__(self, scenario):
        self.scenario = scenario
        self.lock = threading.RLock()
        self.nodes = {
            "/": Node(mode=stat.S_IFDIR | 0o755),
            "/checkpoint": Node(mode=stat.S_IFDIR | 0o755),
            "/checkpoint/child": Node(mode=stat.S_IFDIR | 0o755),
            "/checkpoint/payload.bin": Node(PAYLOAD),
            "/checkpoint/empty.bin": Node(),
            "/checkpoint/existing.bin": Node(b"ORIGINAL-UNCHANGED"),
            "/checkpoint/link-to-payload": Node(mode=stat.S_IFLNK | 0o777, target="/checkpoint/payload.bin"),
        }
        for name in SPECIAL_NAMES:
            self.nodes["/checkpoint/" + name] = Node(name.encode("utf-8"))
        for index in range(300):
            self.nodes[f"/checkpoint/page-{index:03}.txt"] = Node(str(index).encode())
        if scenario == "checkpoint":
            for branch in ("left", "right"):
                self.nodes[f"/checkpoint/{branch}"] = Node(mode=stat.S_IFDIR | 0o755)
                for index in range(270):
                    self.nodes[f"/checkpoint/{branch}/same-{index:03}"] = Node()
        if scenario == "download-cleanup-residual":
            self.nodes["/checkpoint/payload.bin"] = Node(PAYLOAD * 64)
        if scenario in ["large", "cancel-write"]:
            self.nodes["/checkpoint/payload.bin"] = Node(bytes(range(256)) * (256 * 1024))
        if scenario == "remote-copy":
            self.nodes["/checkpoint/payload.bin"] = Node(PAYLOAD * 9)
        if scenario == "remote-copy-target":
            self.nodes["/checkpoint/child/existing.bin"] = Node(b"TARGET-UNCHANGED")

    def path(self, value):
        if "\0" in value:
            raise OSError(errno.EINVAL, "NUL in path")
        return posixpath.normpath(value if value.startswith("/") else "/checkpoint/" + value)

    def lookup(self, path, follow=False):
        path = self.path(path)
        if path not in self.nodes:
            raise OSError(errno.ENOENT, path)
        node = self.nodes[path]
        if follow and stat.S_ISLNK(node.mode):
            return self.lookup(node.target)
        return node

    def parent(self, path):
        parent = self.lookup(posixpath.dirname(path))
        if not stat.S_ISDIR(parent.mode):
            raise OSError(errno.ENOTDIR, path)


class FileHandle(SFTPHandle):
    def __init__(self, fs, path, flags):
        super().__init__(flags)
        self.fs, self.path, self.node = fs, path, fs.lookup(path)

    def read(self, offset, length):
        if self.fs.scenario == "download-cleanup-residual":
            time.sleep(0.05)
        if self.fs.scenario == "truncated-download" and offset >= 32768:
            record("truncated-eof", scenario=self.fs.scenario, offset=offset)
            return b""
        with self.fs.lock:
            record("read", scenario=self.fs.scenario, path=self.path, offset=offset, bytes=min(length, max(0, len(self.node.data) - offset)))
            return bytes(self.node.data[offset:offset + min(length, 256 * 1024)])

    def write(self, offset, data):
        if self.fs.scenario == "cancel-write":
            time.sleep(0.05)
        with self.fs.lock:
            if offset + len(data) > 80 * 1024 * 1024:
                return paramiko.SFTP_FAILURE
            if offset + len(data) > len(self.node.data):
                self.node.data.extend(b"\0" * (offset + len(data) - len(self.node.data)))
            self.node.data[offset:offset + len(data)] = data
            record("write", scenario=self.fs.scenario, path=self.path, offset=offset, bytes=len(data))
            return paramiko.SFTP_OK

    def stat(self):
        return self.node.attributes()

    def close(self):
        if self.fs.scenario in ["cancel-close", "invalidate-close"] and posixpath.basename(self.path).startswith(".suterm-upload-"):
            record("close-ack-delayed", scenario=self.fs.scenario, path=self.path, delayMs=800)
            # The product emits completing before sending CLOSE. Its native
            # runner cancels that task while the remote CLOSE ACK is pending.
            time.sleep(0.8)
        record("close", scenario=self.fs.scenario, path=self.path)
        return paramiko.SFTP_OK


class Files(SFTPServerInterface):
    def __init__(self, server, *args, **kwargs):
        super().__init__(server, *args, **kwargs)
        self.fs = FILESYSTEMS.setdefault(server.username, MemoryFS(server.username))
        self.scenario = server.username

    def canonicalize(self, path):
        try:
            normalized = self.fs.path(path)
            node = self.fs.lookup(normalized)
            result = node.target if stat.S_ISLNK(node.mode) else normalized
            record("realpath", scenario=self.scenario, path=path, result=result)
            return result
        except OSError:
            return self.fs.path(path)

    def list_folder(self, path):
        try:
            path = self.fs.path(path)
            with self.fs.lock:
                if not stat.S_ISDIR(self.fs.lookup(path).mode):
                    return paramiko.SFTP_FAILURE
                result = [self.fs.lookup(path).attributes("."), self.fs.lookup("/").attributes("..")]
                result += [node.attributes(posixpath.basename(name)) for name, node in self.fs.nodes.items()
                           if name != path and posixpath.dirname(name) == path]
                if self.scenario == "missing-attrs":
                    for entry in result:
                        if entry.filename == "payload.bin":
                            entry.st_size = entry.st_atime = entry.st_mtime = entry.st_mode = None
                if self.scenario == "invalid-utf8":
                    result.append(Node().attributes(b"invalid-\xff-name"))
                # Invalid NAME entries must never become operable paths.
                if self.scenario == "invalid-name-entry":
                    result += [Node().attributes(name) for name in ["", "bad/name", "nul\0name"]]
                record("list", scenario=self.scenario, path=path, entries=len(result))
                return result
        except OSError as exc:
            return error(exc)

    def lstat(self, path):
        try:
            if self.fs.path(path) == "/checkpoint/existing.bin" and self.scenario in ["lstat-denied", "lstat-unsupported"]:
                code = paramiko.SFTP_PERMISSION_DENIED if self.scenario == "lstat-denied" else paramiko.SFTP_OP_UNSUPPORTED
                record("lstat-fault", scenario=self.scenario, path=path, status=code)
                return code
            return self.fs.lookup(path).attributes()
        except OSError as exc:
            return error(exc)

    def stat(self, path):
        try:
            return self.fs.lookup(path, follow=True).attributes()
        except OSError as exc:
            return error(exc)

    def open(self, path, flags, attr):
        try:
            path = self.fs.path(path)
            with self.fs.lock:
                exists = path in self.fs.nodes
                if flags & os.O_EXCL and exists:
                    return paramiko.SFTP_FAILURE
                if not exists:
                    if not flags & os.O_CREAT:
                        return paramiko.SFTP_NO_SUCH_FILE
                    self.fs.parent(path)
                    self.fs.nodes[path] = Node()
                node = self.fs.lookup(path)
                if not stat.S_ISREG(node.mode):
                    return paramiko.SFTP_PERMISSION_DENIED
                if flags & os.O_TRUNC:
                    node.data.clear()
                record("open", scenario=self.scenario, path=path, flags=flags, exclusive=bool(flags & os.O_EXCL))
                return FileHandle(self.fs, path, flags)
        except OSError as exc:
            return error(exc)

    def mkdir(self, path, attr):
        try:
            path = self.fs.path(path)
            with self.fs.lock:
                if path in self.fs.nodes:
                    return paramiko.SFTP_FAILURE
                self.fs.parent(path)
                self.fs.nodes[path] = Node(mode=stat.S_IFDIR | 0o755)
                record("mkdir", scenario=self.scenario, path=path)
                return paramiko.SFTP_OK
        except OSError as exc:
            return error(exc)

    def remove(self, path):
        try:
            path = self.fs.path(path)
            with self.fs.lock:
                node = self.fs.lookup(path)
                if stat.S_ISDIR(node.mode):
                    return paramiko.SFTP_FAILURE
                if self.scenario == "cleanup-failure" and ".suterm-" in path:
                    return paramiko.SFTP_PERMISSION_DENIED
                del self.fs.nodes[path]
                record("remove", scenario=self.scenario, path=path)
                return paramiko.SFTP_OK
        except OSError as exc:
            return error(exc)

    def rmdir(self, path):
        try:
            path = self.fs.path(path)
            with self.fs.lock:
                node = self.fs.lookup(path)
                if not stat.S_ISDIR(node.mode) or any(name.startswith(path + "/") for name in self.fs.nodes):
                    return paramiko.SFTP_FAILURE
                del self.fs.nodes[path]
                record("rmdir", scenario=self.scenario, path=path)
                return paramiko.SFTP_OK
        except OSError as exc:
            return error(exc)

    def rename(self, oldpath, newpath):
        return self._rename(oldpath, newpath, False)

    def posix_rename(self, oldpath, newpath):
        if self.scenario == "no-posix":
            return paramiko.SFTP_OP_UNSUPPORTED
        return self._rename(oldpath, newpath, True)

    def _rename(self, oldpath, newpath, replace):
        try:
            oldpath, newpath = self.fs.path(oldpath), self.fs.path(newpath)
            with self.fs.lock:
                node = self.fs.lookup(oldpath)
                self.fs.parent(newpath)
                if newpath in self.fs.nodes and not replace:
                    return paramiko.SFTP_FAILURE
                self.fs.nodes[newpath] = node
                del self.fs.nodes[oldpath]
                for name in list(self.fs.nodes):
                    if name.startswith(oldpath + "/"):
                        self.fs.nodes[newpath + name[len(oldpath):]] = self.fs.nodes.pop(name)
                record("rename", scenario=self.scenario, source=oldpath, target=newpath, replace=replace)
                return paramiko.SFTP_OK
        except OSError as exc:
            return error(exc)

    def hardlink(self, oldpath, newpath):
        if self.scenario in ["no-hardlink", "reject-hardlink"]:
            return paramiko.SFTP_OP_UNSUPPORTED if self.scenario == "no-hardlink" else paramiko.SFTP_PERMISSION_DENIED
        try:
            oldpath, newpath = self.fs.path(oldpath), self.fs.path(newpath)
            with self.fs.lock:
                node = self.fs.lookup(oldpath)
                if not stat.S_ISREG(node.mode) or newpath in self.fs.nodes:
                    return paramiko.SFTP_FAILURE
                self.fs.parent(newpath)
                self.fs.nodes[newpath] = node
                record("hardlink", scenario=self.scenario, source=oldpath, target=newpath)
                return paramiko.SFTP_OK
        except OSError as exc:
            return error(exc)

    def readlink(self, path):
        try:
            node = self.fs.lookup(path)
            return node.target if stat.S_ISLNK(node.mode) else paramiko.SFTP_FAILURE
        except OSError as exc:
            return error(exc)


class Protocol(SFTPServer):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.drop_status = False

    def _send_server_version(self):
        packet_type, data = self._read_packet()
        if packet_type != CMD_INIT or len(data) != 4:
            raise EOFError("Expected SFTP INIT")
        version = struct.unpack(">I", data)[0]
        response = Message()
        response.add_int(4 if self.server.scenario == "bad-version" else 3)
        if self.server.scenario != "no-hardlink":
            response.add_string("hardlink@openssh.com")
            response.add_string("1")
        if self.server.scenario != "no-posix":
            response.add_string("posix-rename@openssh.com")
            response.add_string("1")
        self._send_packet(CMD_VERSION, response)
        if self.server.scenario in ["idle-eof", "metadata-eof"]:
            def close_naturally():
                time.sleep(1.5)
                record("natural-eof", scenario=self.server.scenario)
                self.sock.close()
            threading.Thread(target=close_naturally, daemon=True).start()
        record("version", scenario=self.server.scenario, client=version)
        return version

    def _send_handle_response(self, request_number, handle, folder=False):
        if not isinstance(handle, SFTPHandle):
            return self._send_status(request_number, handle)
        # Opaque handles contain NUL and invalid UTF-8; all later requests must
        # echo every byte unchanged, including folder handles.
        name = b"\0\xff\x80SuTerm\0" + struct.pack(">I", self.next_handle)
        self.next_handle += 1
        handle._set_name(name)
        (self.folder_table if folder else self.file_table)[name] = handle
        self._response(request_number, CMD_HANDLE, name)
        record("binary-handle", scenario=self.server.scenario, hex=name.hex(), folder=folder)

    def _send_status(self, request_number, code, desc=None):
        if getattr(self, "withhold_status", False):
            record("withheld-status", scenario=self.server.scenario, requestId=request_number, status=code)
            return
        if self.drop_status:
            record("dropped-status", scenario=self.server.scenario, requestId=request_number, status=code)
            self.sock.close()
            raise EOFError("Synthetic ACK loss after mutation")
        return super()._send_status(request_number, code, desc)

    def _read_folder(self, request_number, folder):
        began = time.monotonic()
        record("readdir", scenario=self.server.scenario, requestId=request_number, monotonic=began)
        if self.server.scenario == "slow-list":
            # 300 ordinary entries plus the fixed special entries require over
            # 20 replies, totalling over 40s while each individual RTT is 2s.
            # Even the first 256-item product page takes over 30s. A per-request
            # deadline succeeds; one deadline for the complete listing fails.
            time.sleep(2.0)
        result = super()._read_folder(request_number, folder)
        record("readdir-sent", scenario=self.server.scenario, requestId=request_number,
               monotonic=time.monotonic(), elapsedMs=round((time.monotonic() - began) * 1000))
        return result

    def _process(self, packet_type, request_number, msg):
        scenario = self.server.scenario
        self.drop_status = False
        self.withhold_status = scenario == "timeout-mkdir-ack" and packet_type == CMD_MKDIR
        if scenario in ["oversize-frame", "short-frame", "server-eof", "no-response"]:
            record("fault-injection", scenario=scenario, requestId=request_number)
            if scenario == "oversize-frame":
                self.sock.sendall(struct.pack(">I", 0xffffffff))
            elif scenario == "short-frame":
                self.sock.sendall(struct.pack(">I", 1) + bytes([CMD_STATUS]))
            elif scenario == "server-eof":
                self.sock.close()
                raise EOFError("Synthetic premature EOF")
            # no-response deliberately never ACKs this request, but keeps the
            # transport alive so product request deadlines and Job cleanup run.
            return
        if scenario == "wrong-id":
            self._send_status(request_number + 1, paramiko.SFTP_OK)
            return
        if scenario == "malformed-name-count" and packet_type == CMD_READDIR:
            response = Message(struct.pack(">II", request_number, 0xffffffff))
            self._send_packet(CMD_NAME, response)
            return
        if scenario == "malformed-name-string" and packet_type == CMD_READDIR:
            response = Message(struct.pack(">III", request_number, 1, 0xffffffff))
            self._send_packet(CMD_NAME, response)
            return
        if scenario == "malformed-longname-string" and packet_type == CMD_READDIR:
            response = Message(struct.pack(">III", request_number, 1, 1) + b"x" + struct.pack(">I", 0xffffffff))
            self._send_packet(CMD_NAME, response)
            return
        if ((scenario.startswith("malformed-attrs-extension-") and packet_type in [7, 8, 17]) or
                (scenario.startswith("malformed-name-attrs-extension-") and packet_type == CMD_READDIR)):
            response = Message()
            response.add_int(request_number)
            nested = scenario.startswith("malformed-name-")
            if nested:
                response.add_int(1)
                response.add_string("x")
                response.add_string("")
            response.add_int(0x80000000)
            if scenario.endswith("count"):
                response.add_int(0xffffffff)
            else:
                response.add_int(1)
                if scenario.endswith("name"):
                    response.add_int(0xffffffff)
                else:
                    response.add_string("x")
                    response.add_int(0xffffffff)
            self._send_packet(CMD_NAME if nested else CMD_ATTRS, response)
            return
        if scenario in ["malformed-status-string", "malformed-status-language"]:
            response = Message()
            response.add_int(request_number)
            response.add_int(paramiko.SFTP_FAILURE)
            if scenario.endswith("language"):
                response.add_string("")
            response.add_int(0xffffffff)
            self._send_packet(CMD_STATUS, response)
            return
        if scenario == "malformed-data-length" and packet_type == 5:
            self._send_packet(CMD_DATA, Message(struct.pack(">II", request_number, 0xffffffff)))
            return
        drop_kinds = {"lost-mkdir-ack": CMD_MKDIR, "lost-rename-ack": CMD_RENAME,
                      "lost-remove-ack": CMD_REMOVE, "lost-rmdir-ack": CMD_RMDIR}
        self.drop_status = drop_kinds.get(scenario) == packet_type
        if packet_type == CMD_EXTENDED:
            tag = msg.get_text()
            if tag == "hardlink@openssh.com":
                if scenario == "drop-before-link":
                    record("dropped-before-mutation", scenario=scenario)
                    self.sock.close()
                    raise EOFError("Synthetic drop before hardlink")
                self.drop_status = scenario == "lost-link-ack"
                result = self.server.hardlink(msg.get_text(), msg.get_text())
                self._send_status(request_number, result)
                return
            # Preserve Paramiko's normal extension parser after peeking.
            msg = Message(Message().add_string(tag).asbytes() + msg.get_remainder())
        return super()._process(packet_type, request_number, msg)

    def _send_packet(self, packet_type, packet):
        if getattr(self, "server", None):
            scenario = self.server.scenario
            trailing = {"trailing-status": CMD_STATUS, "trailing-handle": CMD_HANDLE,
                        "trailing-name": CMD_NAME, "trailing-attrs": CMD_ATTRS}
            if trailing.get(scenario) == packet_type:
                packet = Message(packet.asbytes() + b"\xa5")
            elif scenario == "malformed-handle-string" and packet_type == CMD_HANDLE:
                packet = Message(packet.asbytes()[:4] + struct.pack(">I", 0xffffffff))
        if getattr(self, "server", None) and self.server.scenario == "fragmented":
            payload = bytes([packet_type]) + packet.asbytes()
            frame = struct.pack(">I", len(payload)) + payload
            for offset in range(0, len(frame), 7):
                self.sock.sendall(frame[offset:offset + 7])
            return
        return super()._send_packet(packet_type, packet)


def bridge(channel, destination):
    try:
        with socket.create_connection(destination, timeout=10) as target:
            target.settimeout(None)
            sources = [channel, target]
            while sources:
                for source in select.select(sources, [], [], 0.1)[0]:
                    data = source.recv(65536)
                    other = target if source is channel else channel
                    if data:
                        other.sendall(data)
                    else:
                        sources.remove(source)
                        if other is target:
                            target.shutdown(socket.SHUT_WR)
                        else:
                            channel.shutdown_write()
    except (OSError, EOFError):
        pass
    finally:
        channel.close()


class Auth(paramiko.ServerInterface):
    def __init__(self):
        self.username = "checkpoint"
        self.destinations = {}

    def check_auth_publickey(self, username, key):
        self.username = username
        accepted = username != "password" and key.asbytes() == CLIENT_KEY.asbytes()
        record("publickey", scenario=username, accepted=accepted)
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def check_auth_password(self, username, password):
        self.username = username
        accepted = password == PASSWORD
        record("password", scenario=username, accepted=accepted)
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return "password" if username == "password" else "publickey"

    def check_channel_request(self, kind, channel_id):
        record("channel" if kind == "session" else "unexpected-channel", scenario=self.username, channel=kind)
        return paramiko.OPEN_SUCCEEDED if kind == "session" else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_subsystem_request(self, channel, name):
        record("subsystem", scenario=self.username, name=name)
        return super().check_channel_subsystem_request(channel, name) if name == "sftp" else False

    def check_channel_pty_request(self, *args):
        record("unexpected-pty", scenario=self.username)
        return False

    def check_channel_exec_request(self, channel, command):
        record("unexpected-exec", scenario=self.username, command=command.decode("utf-8", "backslashreplace"))
        return False

    def check_channel_shell_request(self, channel):
        record("unexpected-shell", scenario=self.username)
        return False

    def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
        if destination[0] != "127.0.0.1" or destination[1] not in ALLOWED_PORTS:
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.destinations[channel_id] = destination
        record("jump", scenario=self.username, destination=destination)
        return paramiko.OPEN_SUCCEEDED

    def check_port_forward_request(self, address, port):
        record("unexpected-remote-forward", scenario=self.username, address=address, port=port)
        return False

    def check_channel_forward_agent_request(self, channel):
        record("unexpected-agent-forward", scenario=self.username)
        return False

    def check_channel_x11_request(self, *args):
        record("unexpected-x11", scenario=self.username)
        return False


class SSH(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.add_server_key(HOST_KEY)
        transport.set_subsystem_handler("sftp", Protocol, Files)
        auth = Auth()
        try:
            transport.start_server(server=auth)
            while transport.is_active():
                channel = transport.accept(0.1)
                if channel and channel.get_id() in auth.destinations:
                    threading.Thread(target=bridge, args=(channel, auth.destinations[channel.get_id()]), daemon=True).start()
        except (OSError, EOFError, paramiko.SSHException):
            pass
        finally:
            transport.close()


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = False


def protect_key(path):
    if os.name == "nt":
        account = subprocess.check_output(["whoami"], text=True).strip()
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"{account}:(F)"], check=True, capture_output=True)
    else:
        path.chmod(0o600)


class PipeChannel:
    """Minimal channel adapter for an explicitly labelled engine-only probe."""
    def __init__(self, process):
        self.process = process
    def send(self, data):
        count = self.process.stdin.write(data)
        self.process.stdin.flush()
        return count
    def recv(self, count):
        return self.process.stdout.read(count)
    def close(self):
        self.process.stdin.close()
    def get_name(self):
        return "embedded-engine-probe"


def engine_probe(config, scenarios, run):
    for scenario in scenarios:
        env = os.environ | {"SUTERM_SFTP_MODE": "1"}
        process = subprocess.Popen([str(ROOT / "vendor/openssh-byte-input/ssh.exe"), "-F", str(config), "-T", "-s", scenario, "sftp"], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, bufsize=0)
        try:
            client = paramiko.SFTPClient(PipeChannel(process))
            assert client.normalize(".") == "/checkpoint"
            entries = client.listdir_attr("/checkpoint")
            assert all(name in [entry.filename for entry in entries] for name in SPECIAL_NAMES)
            expected = bytes(range(256)) * (256 * 1024) if scenario == "large" else PAYLOAD
            with client.open("/checkpoint/payload.bin", "rb") as source:
                assert hashlib.sha256(source.read()).digest() == hashlib.sha256(expected).digest()
            part = "/checkpoint/.suterm-engine-probe.part"
            with client.open(part, "wx") as target:
                target.write(PAYLOAD)
            client._request(CMD_EXTENDED, "hardlink@openssh.com", part, "/checkpoint/published.bin")
            client.remove(part)
            with client.open("/checkpoint/published.bin", "rb") as source:
                assert source.read() == PAYLOAD
            with client.open(part, "wx") as target:
                target.write(PAYLOAD)
            client.posix_rename(part, "/checkpoint/existing.bin")
            with client.open("/checkpoint/existing.bin", "rb") as source:
                assert source.read() == PAYLOAD
            client.close()
            record("engine-probe-passed", scenario=scenario, sha256=hashlib.sha256(expected).hexdigest(), bytes=len(expected))
        finally:
            process.kill() if process.poll() is None else None
            _, diagnostic = process.communicate(timeout=10)
            (run / f"engine-{scenario}.stderr").write_bytes(diagnostic)


def events(path):
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def assert_scenario_outcomes(scenarios, output):
    for scenario in ["journal-intent-failure", "journal-publish-failure"]:
        if scenario not in scenarios:
            continue
        own = [item for item in RECORDS if item.get("scenario") == scenario]
        fs = FILESYSTEMS[scenario]
        assert "/checkpoint/not-started.bin" not in fs.nodes, "journal failure allowed a subsequent mutation"
        if scenario == "journal-intent-failure":
            assert not [item for item in own if item["kind"] in ["open", "write", "hardlink", "rename"]], "failed intent was dispatched"
        else:
            assert "/checkpoint/published.bin" in fs.nodes, "failure was not injected after publication ACK"
            assert any(item["kind"] == "hardlink" for item in own)
            assert not [item for item in own if item["kind"] == "remove"], "failed durable confirmation proceeded to cleanup"
        record("journal-failure-verified", scenario=scenario, noSubsequentMutation=True)
    product_events = events(output)
    if "remote-copy" in scenarios:
        source = FILESYSTEMS["remote-copy"].nodes
        target = FILESYSTEMS["remote-copy-target"].nodes
        assert bytes(source["/checkpoint/payload.bin"].data) == PAYLOAD * 9
        assert bytes(target["/checkpoint/child/payload.bin"].data) == PAYLOAD * 9
        assert bytes(target["/checkpoint/child/empty.bin"].data) == b""
        assert bytes(target["/checkpoint/child/existing.bin"].data) == b"TARGET-UNCHANGED"
        assert not any(posixpath.basename(path).startswith(".suterm-upload-") for path in target)
        assert not any(item["kind"] in {"write", "hardlink", "rename", "remove"} and item.get("scenario") == "remote-copy" for item in RECORDS)
        assert any(item.get("jobId") == "remote-copy" and item.get("remoteCopy", {}).get("outcome") == "failed" for item in product_events)
    for scenario in scenarios:
        assert any(item["kind"] == "version" and item.get("scenario") == scenario for item in RECORDS), f"Scenario {scenario} never reached the actual SFTP server; check Host User alias configuration"
    for scenario in ["lstat-denied", "lstat-unsupported"]:
        if scenario not in scenarios:
            continue
        own = [item for item in RECORDS if item.get("scenario") == scenario]
        assert any(item["kind"] == "lstat-fault" for item in own), f"{scenario} did not exercise existing-file LSTAT"
        assert not [item for item in own if item["kind"] in ["open", "write", "rename", "hardlink"]], f"{scenario} changed files after indeterminate LSTAT"
        assert bytes(FILESYSTEMS[scenario].nodes["/checkpoint/existing.bin"].data) == b"ORIGINAL-UNCHANGED", f"{scenario} altered the original file"
        record("lstat-fault-verified", scenario=scenario, originalPreserved=True, noFileMutation=True)
    for close_scenario in ["cancel-close", "invalidate-close"]:
        if close_scenario not in scenarios:
            continue
        fs = FILESYSTEMS[close_scenario]
        own = [item for item in RECORDS if item.get("scenario") == close_scenario]
        assert any(item["kind"] == "close-ack-delayed" for item in own), "cancel-close never reached the delayed CLOSE ACK"
        assert "/checkpoint/published.bin" not in fs.nodes, "CLOSE cancellation still published the final path"
        parts = [path for path in fs.nodes if posixpath.basename(path).startswith(".suterm-upload-")]
        if close_scenario == "cancel-close":
            assert not parts, "Explicit CLOSE cancellation did not clean its owned part file"
        else:
            assert len(parts) == 1 and bytes(fs.nodes[parts[0]].data) == PAYLOAD, "Connection stop did not preserve its exact verified partial"
        assert bytes(fs.nodes["/checkpoint/existing.bin"].data) == b"ORIGINAL-UNCHANGED", "CLOSE cancellation altered an existing file"
        transfers = [item["event"]["event"]["task"] for item in product_events
                     if item.get("jobId") == close_scenario and item.get("event", {}).get("type") == "sftp"
                     and item["event"]["event"].get("type") == "transfer"]
        states = [task["state"] for task in transfers if task["direction"] == "upload"]
        assert "completing" in states and ("cancelled" if close_scenario == "cancel-close" else "interrupted") in states, f"CLOSE cancellation states were {states}"
        assert not any(state in ["completed", "uncertain"] for state in states), "CLOSE cancellation reported publication"
        record("cancel-close-verified", scenario=close_scenario, noPublication=True, partCleaned=close_scenario == "cancel-close", partPreserved=close_scenario == "invalidate-close", states=states)
    if "slow-list" in scenarios:
        own = [item for item in RECORDS if item.get("scenario") == "slow-list"]
        began = [item["monotonic"] for item in own if item["kind"] == "readdir"]
        sent = [item for item in own if item["kind"] == "readdir-sent"]
        assert began and sent and sent[-1]["monotonic"] - began[0] > 30, "slow-list did not exceed the old whole-operation timeout"
        assert max(item["elapsedMs"] for item in sent) < 30_000, "slow-list stalled one individual request"
        pages = [item["event"]["event"] for item in product_events
                 if item.get("jobId") == "slow-list" and item.get("event", {}).get("type") == "sftp"
                 and item["event"]["event"].get("type") == "directory"]
        assert pages and not pages[-1]["more"], "slow-list did not finish all product pages"
        assert any(entry["name"] == "page-299.txt" for page in pages for entry in page["entries"]), "slow-list omitted the last entry"
        record("slow-list-verified", elapsedMs=round((sent[-1]["monotonic"] - began[0]) * 1000),
               requests=len(sent), productPages=len(pages), maximumRoundtripMs=max(item["elapsedMs"] for item in sent))


def run_product(command, env, run):
    tracked = {}
    peak_rss = {}
    with (run / "runner.log").open("w", encoding="utf-8") as log:
        process = subprocess.Popen(command, cwd=ROOT, env=env, stdout=log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 360
        while process.poll() is None and time.monotonic() < deadline:
            try:
                root_process = psutil.Process(process.pid)
                for child in [root_process] + root_process.children(recursive=True):
                    name = child.name().lower()
                    if name in ["ssh.exe", "suterm.exe", "suterm-askpass.exe"] or name.startswith("suterm_lib-"):
                        if child.pid != process.pid:
                            tracked[child.pid] = child.create_time()
                        peak_rss[name] = max(peak_rss.get(name, 0), child.memory_info().rss)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                pass
            time.sleep(0.02)
        if process.poll() is None:
            # Only descendants of this fixture's process are terminated.
            try:
                children = psutil.Process(process.pid).children(recursive=True)
            except psutil.NoSuchProcess:
                children = []
            for child in reversed(children):
                try:
                    child.kill()
                except psutil.NoSuchProcess:
                    pass
            process.kill()
            process.wait(timeout=15)
            raise AssertionError("Product native runner exceeded 360 seconds")
    alive = []
    for pid, created in tracked.items():
        try:
            if psutil.Process(pid).create_time() == created:
                alive.append(pid)
        except psutil.NoSuchProcess:
            pass
    (run / "processes.json").write_text(json.dumps({"observed": tracked, "aliveAfter": alive, "peakRss": peak_rss}), encoding="utf-8")
    assert not alive, f"Owned clients/helpers survived product cleanup: {alive}"
    assert process.returncode == 0, f"Product runner failed; see {run / 'runner.log'}"


def main():
    global HOST_KEY, CLIENT_KEY
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    parser.add_argument("--evidence-root", type=Path, default=ROOT / ".local/sftp-files")
    parser.add_argument("--runner", type=Path, help="Prebuilt Rust unit-test executable (avoids another Cargo build)")
    parser.add_argument("--scenario", action="append", choices=SCENARIOS, help="Repeat to restrict scenarios; default checkpoint")
    parser.add_argument("--engine-probe", action="store_true", help="Engine transport check only, not product acceptance")
    args = parser.parse_args()
    scenarios = args.scenario or ["checkpoint"]
    if args.engine_probe and any(scenario not in ENGINE_PROBE_SCENARIOS for scenario in scenarios):
        parser.error("--engine-probe supports only " + ", ".join(ENGINE_PROBE_SCENARIOS) + "; use the product runner for fault/cancellation scenarios")
    run = args.evidence_root.resolve() / ("native-" + time.strftime("%Y%m%d-%H%M%S") + f"-{os.getpid()}")
    run.mkdir(parents=True)
    HOST_KEY, CLIENT_KEY = paramiko.RSAKey.generate(2048), paramiko.RSAKey.generate(2048)
    identity, encrypted, known = run / "plain key", run / "encrypted key", run / "known_hosts"
    CLIENT_KEY.write_private_key_file(str(identity))
    CLIENT_KEY.write_private_key_file(str(encrypted), password=PASSPHRASE)
    protect_key(identity)
    protect_key(encrypted)
    server = Server(("127.0.0.1", 0), SSH)
    port = server.server_address[1]
    ALLOWED_PORTS.add(port)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    known.write_text(f"[127.0.0.1]:{port} {HOST_KEY.get_name()} {HOST_KEY.get_base64()}\n", encoding="utf-8")
    probe, probes = run / "probe.cmd", run / "environment-probes.txt"
    probe.write_text("@echo off\n" + f'if defined SUTERM_SFTP_MODE (echo leaked-sftp>>"{probes}") else (echo clean-sftp>>"{probes}")\n'
                     + f'if defined SUTERM_FORWARD_NONCE (echo leaked-forward>>"{probes}") else (echo clean-forward>>"{probes}")\n'
                     + f'if defined SUTERM_ASKPASS_ENDPOINT (echo askpass-endpoint-present>>"{probes}")\n'
                     + f'if defined SUTERM_ASKPASS_TOKEN (echo askpass-token-present>>"{probes}")\n'
                     + "exit /b 0\n", encoding="utf-8")
    config = run / "config"
    external_config = run / "external-config"
    external_config.write_text(
        f'Host *\n HostName 127.0.0.1\n Port {port}\n User checkpoint\n IdentityFile "{identity.as_posix()}"\n'
        f' UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n'
        " StrictHostKeyChecking yes\n" + (f'Match exec "{probe.as_posix()}"\n' if os.name == "nt" else ""), encoding="utf-8")
    forbidden_command = run / "forbidden-local-command.txt"
    forbidden_control = run / "forbidden-control"
    implicit_listener = socket.socket()
    implicit_listener.bind(("127.0.0.1", 0))
    implicit_port = implicit_listener.getsockname()[1]
    implicit_listener.close()
    config.write_text(
        # Product default authentication deliberately does not pass -l when an
        # alias is selected. Bind every synthetic identity in the actual config,
        # so the server's username really selects this case's fault/filesystem.
        "".join(f"Host {scenario}\n User {scenario}\n" for scenario in [*SCENARIOS, "remote-copy-target"])
        + "Host twohop\n ProxyJump jump1,jump2\n"
        "Host twohop-password\n ProxyJump passjump1,passjump2\n"
        "Host passjump1 passjump2\n User password\n IdentityFile none\n PreferredAuthentications password\n"
        f'Host external-proxy\n ProxyCommand "{(ROOT / "vendor/openssh-byte-input/ssh.exe").as_posix()}" -F "{external_config.as_posix()}" -T -W "[%h]:%p" transport\n'
        f'Host encrypted-key\n IdentityFile "{encrypted.as_posix()}"\n'
        "Host password\n IdentityFile none\n PreferredAuthentications password\n"
        "Host jump1 jump2\n User checkpoint\n"
        f'Host * !encrypted-key !password !passjump1 !passjump2\n IdentityFile "{identity.as_posix()}"\n'
        f'Host *\n HostName 127.0.0.1\n Port {port}\n'
        f' UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n'
        " StrictHostKeyChecking yes\n StdinNull yes\n SessionType none\n RequestTTY force\n"
        f' ClearAllForwardings no\n RemoteCommand forbidden\n PermitLocalCommand yes\n LocalCommand echo forbidden > "{forbidden_command.as_posix()}"\n'
        f' ForkAfterAuthentication yes\n ControlMaster auto\n ControlPersist 30\n ControlPath "{forbidden_control.as_posix()}"\n'
        " ForwardAgent yes\n ForwardX11 yes\n Tunnel point-to-point\n"
        f" LocalForward 127.0.0.1:{implicit_port} 127.0.0.1:{port}\n RemoteForward 11111 127.0.0.1:{port}\n"
        + (f'Match exec "{probe.as_posix()}"\n' if os.name == "nt" else ""), encoding="utf-8")
    payload_file = run / "payload.bin"
    payload_file.write_bytes(PAYLOAD)
    cases = []
    for scenario in scenarios:
        destination = run / ("local-" + scenario)
        destination.mkdir()
        expected_payload = payload_file
        if scenario in ["large", "cancel-write"]:
            expected_payload = run / "payload-64m.bin"
            with expected_payload.open("wb") as target:
                for _ in range(1024):
                    target.write(PAYLOAD)
        answers = [PASSWORD, PASSWORD] if scenario == "twohop-password" else [PASSWORD] if scenario == "password" else [PASSPHRASE] if scenario == "encrypted-key" else []
        case = {"jobId": scenario, "host": {"address": "127.0.0.1", "port": port, "user": scenario, "sshAlias": scenario, "auth": "default"},
                "commonKeyPath": None, "answers": answers,
                "scenario": scenario, "localDirectory": str(destination), "remoteDirectory": "/checkpoint", "expectedPayloadFile": str(payload_file)}
        case["expectedPayloadFile"] = str(expected_payload)
        if scenario == "cancel-write":
            case["cancelAfterBytes"] = 65536
        if scenario in ["cancel-close", "invalidate-close"]:
            case["cancelAtState"] = "completing"
        cases.append(case)
    output, plan = run / "events.jsonl", run / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "knownHosts": str(known), "output": str(output), "cases": cases}, ensure_ascii=False), encoding="utf-8")
    record("environment", clientSha256=hashlib.sha256((ROOT / "vendor/openssh-byte-input/ssh.exe").read_bytes()).hexdigest(), productRunner=not args.engine_probe)
    try:
        if args.engine_probe:
            engine_probe(config, scenarios, run)
        else:
            assert args.helper.is_file(), "Supply --helper with an existing EXE containing the production ASKPASS helper"
            env = os.environ | {"SUTERM_SFTP_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
            command = ([str(args.runner), "sftp_files::tests::native_fixture", "--ignored", "--exact", "--nocapture"] if args.runner else
                       ["cargo", "test", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"), "sftp_files::tests::native_fixture", "--", "--ignored", "--exact", "--nocapture"])
            run_product(command, env, run)
            assert output.is_file() and events(output), "Product runner emitted no JSONL events"
            assert_scenario_outcomes(scenarios, output)
        assert not [item for item in RECORDS if item["kind"].startswith("unexpected-")], "SFTP or automatic jumps requested a forbidden session/forward"
        assert not forbidden_command.exists(), "SFTP or automatic jump ran config LocalCommand"
        assert not forbidden_control.exists(), "SFTP or automatic jump created config control socket"
        if probes.is_file():
            assert "leaked" not in probes.read_text(), "Private root mode escaped into Match exec"
        with socket.socket() as check:
            check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            check.bind(("127.0.0.1", implicit_port))
        record("fixture-passed", scenarios=scenarios)
    finally:
        server.shutdown()
        server.server_close()
        (run / "server-records.json").write_text(json.dumps(RECORDS, ensure_ascii=False, indent=2), encoding="utf-8")
        summary = {scenario: {path: {"bytes": len(node.data), "sha256": hashlib.sha256(node.data).hexdigest(), "mode": node.mode}
                              for path, node in fs.nodes.items()} for scenario, fs in FILESYSTEMS.items()}
        (run / "filesystem-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
        print(run)


if __name__ == "__main__":
    main()
