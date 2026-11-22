"""Loopback regression through SuTerm's actual Rust tool job implementation."""

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import secrets
import select
import shutil
import socket
import socketserver
import subprocess
import struct
import threading
import time

import paramiko
import psutil

ROOT = Path(__file__).resolve().parents[2]
RUN = ROOT / ".local" / "openssh-tools" / ("native-" + time.strftime("%Y%m%d-%H%M%S"))
RUN.mkdir(parents=True)
PASSWORD = "synthetic-中文-😀"
PASSPHRASE = "key-口令-😀"
KBDINT_OTP = "654321"
KBDINT_NEG_MODES = [
    "seed-vault",
    "otp-code",
    "otp-password",
    "zh-otp",
    "zh-tw-otp",
    "zh-privkey",
    "new-password",
    "verify-password",
    "privkey-password",
    "passphrase-word",
    "echo-on",
    "multi-prompt",
    "pubkey-partial",
    "two-step-mfa",
    "two-step-tacacs",
]
host_key = paramiko.RSAKey.generate(2048)
client_key = paramiko.RSAKey.generate(2048)
jump_key = paramiko.RSAKey.generate(2048)
agent_key = paramiko.RSAKey.generate(2048)
encrypted_key = RUN / "encrypted key"
client_key.write_private_key_file(str(encrypted_key), password=PASSPHRASE)
plain_key = RUN / "plain key"
client_key.write_private_key_file(str(plain_key))
jump_identity = RUN / "jump key"
jump_key.write_private_key_file(str(jump_identity))
records = []
record_lock = threading.Lock()
agent_path = r"\\.\pipe\suterm-tools-agent-" + secrets.token_hex(8)
agent_stop = threading.Event()


def record(**event):
    with record_lock:
        records.append(event)


def serve_agent():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.CreateNamedPipeW.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.DWORD,
        ctypes.c_void_p,
    ]
    kernel.CreateNamedPipeW.restype = wintypes.HANDLE
    kernel.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
    kernel.DisconnectNamedPipe.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.ReadFile.argtypes = [
        wintypes.HANDLE,
        ctypes.c_void_p,
        wintypes.DWORD,
        ctypes.POINTER(wintypes.DWORD),
        ctypes.c_void_p,
    ]
    kernel.WriteFile.argtypes = kernel.ReadFile.argtypes

    def read(handle, count):
        result = bytearray()
        while len(result) < count:
            buffer = ctypes.create_string_buffer(count - len(result))
            received = wintypes.DWORD()
            if (
                not kernel.ReadFile(
                    handle, buffer, len(buffer), ctypes.byref(received), None
                )
                or not received.value
            ):
                raise EOFError()
            result.extend(buffer.raw[: received.value])
        return bytes(result)

    def ssh_string(data):
        return struct.pack(">I", len(data)) + data

    while not agent_stop.is_set():
        handle = kernel.CreateNamedPipeW(agent_path, 3, 8, 255, 65536, 65536, 0, None)
        if handle == ctypes.c_void_p(-1).value:
            return
        try:
            if (
                not kernel.ConnectNamedPipe(handle, None)
                and ctypes.get_last_error() != 535
            ):
                continue
            while not agent_stop.is_set():
                length = struct.unpack(">I", read(handle, 4))[0]
                if length > 262144:
                    raise ValueError("Agent request exceeds fixture budget")
                request = paramiko.Message(read(handle, length))
                kind = request.get_byte()[0]
                if kind == 11:
                    response = (
                        bytes([12])
                        + struct.pack(">I", 1)
                        + ssh_string(agent_key.asbytes())
                        + ssh_string(b"SuTerm synthetic tool agent")
                    )
                    record(event="agent-identities")
                elif kind == 13:
                    requested = request.get_binary()
                    payload = request.get_binary()
                    flags = request.get_int()
                    algorithm = (
                        "rsa-sha2-512"
                        if flags & 4
                        else "rsa-sha2-256" if flags & 2 else "ssh-rsa"
                    )
                    response = (
                        bytes([14])
                        + ssh_string(
                            agent_key.sign_ssh_data(
                                payload, algorithm=algorithm
                            ).asbytes()
                        )
                        if requested == agent_key.asbytes()
                        else bytes([5])
                    )
                    record(event="agent-sign")
                else:
                    response = bytes([5])
                framed = struct.pack(">I", len(response)) + response
                sent = wintypes.DWORD()
                if not kernel.WriteFile(
                    handle, framed, len(framed), ctypes.byref(sent), None
                ):
                    break
        except (EOFError, OSError, ValueError):
            pass
        finally:
            kernel.DisconnectNamedPipe(handle)
            kernel.CloseHandle(handle)


class Authentication(paramiko.ServerInterface):
    def __init__(self):
        self.exec_ready = threading.Event()
        self.command = ""
        self.destinations = {}
        self.kbdint_user = ""
        self.kbdint_step = 0
        self.kbdint_banner_pending = False
        self.neg_mode = None
        self.pubkey_calls = 0

    def _ensure_neg_mode(self):
        if self.neg_mode is None:
            with record_lock:
                self.neg_mode = KBDINT_NEG_MODES.pop(0)
        return self.neg_mode

    def check_auth_password(self, username, password):
        accepted = username == "synthetic" and password == PASSWORD
        record(event="password", accepted=accepted)
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def check_auth_publickey(self, username, key):
        if (
            username == "synthetic-kbdint-neg"
            and self._ensure_neg_mode() == "pubkey-partial"
        ):
            accepted = key.asbytes() == client_key.asbytes()
            self.pubkey_calls += 1
            record(event="key-partial", accepted=accepted, call=self.pubkey_calls)
            return (
                paramiko.AUTH_PARTIALLY_SUCCESSFUL
                if accepted
                else paramiko.AUTH_FAILED
            )
        keys = {
            "synthetic-key": client_key,
            "synthetic-jump": jump_key,
            "synthetic-agent": agent_key,
        }
        accepted = username in keys and key.asbytes() == keys[username].asbytes()
        record(event="key", accepted=accepted)
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def check_auth_interactive(self, username, submethods):
        self.kbdint_user = username
        self.kbdint_step = 1
        self.kbdint_banner_pending = False
        if username == "synthetic-kbdint":
            return paramiko.InteractiveQuery("", "", ("Password: ", False))
        if username == "synthetic-kbdint-zh":
            return paramiko.InteractiveQuery("", "", ("密码：", False))
        if username == "synthetic-kbdint-bsd":
            return paramiko.InteractiveQuery(
                "", "", ("Password for alpine@coder: ", False)
            )
        if username == "synthetic-kbdint-neg":
            mode = self._ensure_neg_mode()
            if mode in [
                "seed-vault",
                "pubkey-partial",
                "two-step-mfa",
                "two-step-tacacs",
            ]:
                return paramiko.InteractiveQuery("", "", ("Password: ", False))
            if mode == "otp-code":
                return paramiko.InteractiveQuery("", "", ("Verification code: ", False))
            if mode == "otp-password":
                return paramiko.InteractiveQuery("", "", ("One-time password: ", False))
            if mode == "zh-otp":
                return paramiko.InteractiveQuery("", "", ("动态口令：", False))
            if mode == "zh-tw-otp":
                return paramiko.InteractiveQuery("", "", ("動態口令：", False))
            if mode == "zh-privkey":
                return paramiko.InteractiveQuery("", "", ("私钥密码：", False))
            if mode == "new-password":
                return paramiko.InteractiveQuery("", "", ("New password: ", False))
            if mode == "verify-password":
                return paramiko.InteractiveQuery("", "", ("Verify password: ", False))
            if mode == "privkey-password":
                return paramiko.InteractiveQuery(
                    "", "", ("Private key password: ", False)
                )
            if mode == "passphrase-word":
                return paramiko.InteractiveQuery(
                    "", "", ("Passphrase or password: ", False)
                )
            if mode == "echo-on":
                return paramiko.InteractiveQuery("", "", ("Password: ", True))
            if mode == "multi-prompt":
                return paramiko.InteractiveQuery(
                    "",
                    "",
                    ("Password: ", False),
                    ("Verification code: ", False),
                )
        return paramiko.AUTH_FAILED

    def check_auth_interactive_response(self, responses):
        if self.kbdint_user == "synthetic-kbdint":
            if self.kbdint_banner_pending:
                self.kbdint_banner_pending = False
                assert responses == [], responses
                return paramiko.AUTH_SUCCESSFUL
            if self.kbdint_step == 1 and responses == ["synthetic-stale-in-conv"]:
                record(
                    event="kbdint",
                    accepted=False,
                    step=self.kbdint_step,
                    in_conv_retry=True,
                )
                self.kbdint_step = 2
                return paramiko.InteractiveQuery("", "", ("Password: ", False))
            accepted = responses == [PASSWORD]
            record(event="kbdint", accepted=accepted, step=self.kbdint_step)
            if accepted:
                self.kbdint_banner_pending = True
                return paramiko.InteractiveQuery("", "Last login: synthetic PAM info")
            return paramiko.AUTH_FAILED
        if self.kbdint_user == "synthetic-kbdint-zh":
            accepted = responses == [PASSWORD]
            record(event="kbdint-zh", accepted=accepted)
            return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
        if self.kbdint_user == "synthetic-kbdint-bsd":
            accepted = responses == [PASSWORD]
            record(event="kbdint-bsd", accepted=accepted)
            return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
        if self.kbdint_user == "synthetic-kbdint-neg":
            mode = self.neg_mode
            if mode in ["seed-vault", "pubkey-partial"]:
                accepted = responses == [PASSWORD]
                record(event="kbdint-neg", mode=mode, accepted=accepted)
                return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
            if mode in [
                "otp-code",
                "otp-password",
                "zh-otp",
                "zh-tw-otp",
                "zh-privkey",
                "new-password",
                "verify-password",
                "privkey-password",
                "passphrase-word",
                "echo-on",
            ]:
                accepted = responses == [KBDINT_OTP]
                record(event="kbdint-neg", mode=mode, accepted=accepted)
                return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
            if mode == "multi-prompt":
                accepted = responses == [PASSWORD, KBDINT_OTP]
                record(event="kbdint-neg", mode=mode, accepted=accepted)
                return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
            if mode in ["two-step-mfa", "two-step-tacacs"]:
                if self.kbdint_step == 1:
                    accepted = responses == [PASSWORD]
                    record(event="kbdint-neg", mode=mode, step=1, accepted=accepted)
                    if not accepted:
                        return paramiko.AUTH_FAILED
                    self.kbdint_step = 2
                    second_prompt = (
                        "TACACS password: "
                        if mode == "two-step-tacacs"
                        else "Verification code: "
                    )
                    return paramiko.InteractiveQuery("", "", (second_prompt, False))
                accepted = responses == [KBDINT_OTP]
                record(event="kbdint-neg", mode=mode, step=2, accepted=accepted)
                return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED
        return paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        if username in ["synthetic-key", "synthetic-jump", "synthetic-agent"]:
            return "publickey"
        if username == "synthetic-kbdint":
            return "publickey,keyboard-interactive,password"
        if username in ["synthetic-kbdint-zh", "synthetic-kbdint-bsd"]:
            return "keyboard-interactive"
        if username == "synthetic-kbdint-neg":
            if self._ensure_neg_mode() == "pubkey-partial" and self.pubkey_calls < 2:
                return "publickey,keyboard-interactive"
            return "keyboard-interactive"
        return "password"

    def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
        if destination != ("127.0.0.1", target_port):
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.destinations[channel_id] = destination
        record(event="proxyjump", destination=destination)
        return paramiko.OPEN_SUCCEEDED

    def check_channel_request(self, kind, channel_id):
        return (
            paramiko.OPEN_SUCCEEDED
            if kind == "session"
            else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        )

    def check_channel_pty_request(self, *args):
        record(event="pty")
        return False

    def check_channel_exec_request(self, channel, command):
        self.command = command.decode()
        record(event="exec", command=self.command)
        self.exec_ready.set()
        return True


class Connection(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.add_server_key(host_key)
        auth = Authentication()
        try:
            transport.start_server(server=auth)
            if self.server.role == "jump":
                while transport.is_active():
                    channel = transport.accept(0.2)
                    if channel is not None and channel.get_id() in auth.destinations:
                        threading.Thread(
                            target=forward,
                            args=(channel, auth.destinations[channel.get_id()]),
                            daemon=True,
                        ).start()
                return
            channel = transport.accept(15)
            if channel is None or not auth.exec_ready.wait(5):
                return
            channel.settimeout(2)
            # The product always gives exec an EOF on stdin.
            assert channel.recv(1) == b""
            record(event="stdin-eof", command=auth.command)
            if auth.command == "stream":
                for index in range(200):
                    channel.sendall(f"SAMPLE-{index}\n".encode())
                    time.sleep(0.02)
            elif auth.command == "flood":
                errors = threading.Thread(
                    target=lambda: channel.sendall_stderr(b"E" * 1048576)
                )
                errors.start()
                channel.sendall(b"O" * 1048576)
                errors.join()
            elif auth.command == "binary":
                channel.sendall(bytes(range(256)) * 100)
                channel.sendall_stderr(b"ERROR-\xff\x00\xe4\xb8\xad")
            elif auth.command == "network":
                transport.close()
                return
            else:
                channel.sendall(b"SUTERM_TOOL_OK\n")
                channel.sendall_stderr(b"SYNTHETIC_STDERR\n")
            code = int(auth.command) if auth.command in ["7", "255"] else 0
            channel.send_exit_status(code)
            channel.close()
            deadline = time.monotonic() + 20
            while transport.is_active() and time.monotonic() < deadline:
                time.sleep(0.01)
        except (OSError, EOFError, paramiko.SSHException) as error:
            record(event="closed", message=str(error))
        finally:
            transport.close()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def forward(channel, destination):
    try:
        with socket.create_connection(destination) as target:
            while not channel.closed:
                for source in select.select([channel, target], [], [], 0.2)[0]:
                    data = source.recv(32768)
                    if not data:
                        return
                    (target if source is channel else channel).sendall(data)
    except (OSError, EOFError):
        pass
    finally:
        channel.close()


def run_group(name, cases, config):
    plan = RUN / (name + "-plan.json")
    output = RUN / (name + "-events.jsonl")
    plan.write_text(
        json.dumps({"config": str(config), "output": str(output), "cases": cases}),
        encoding="utf-8",
    )
    environment = os.environ | {
        "SUTERM_NATIVE_PLAN": str(plan),
        "SUTERM_NATIVE_HELPER": str(helper_path),
        "SSH_AUTH_SOCK": agent_path,
    }
    process = subprocess.Popen(
        [
            "cargo",
            "test",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            "--lib",
            "tool_jobs::tests::native_fixture",
            "--",
            "--ignored",
            "--nocapture",
        ],
        cwd=ROOT,
        env=environment,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    captured_log = []
    log_reader = threading.Thread(
        target=lambda: captured_log.append(process.stdout.read()), daemon=True
    )
    log_reader.start()
    tracked = {}
    deadline = time.monotonic() + 180
    while process.poll() is None and time.monotonic() < deadline:
        try:
            for child in psutil.Process(process.pid).children(recursive=True):
                if child.name().lower() in [
                    "ssh.exe",
                    "suterm.exe",
                    "suterm-askpass.exe",
                ]:
                    tracked[child.pid] = child.create_time()
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
        time.sleep(0.01)
    if process.poll() is None:
        process.kill()
        raise AssertionError("Native fixture timed out")
    log_reader.join(timeout=5)
    assert not log_reader.is_alive(), "Native fixture log reader did not finish"
    log = b"".join(captured_log).decode("utf-8", errors="replace")
    (RUN / (name + "-cargo.log")).write_text(log, encoding="utf-8")
    assert process.returncode == 0, log
    events = [
        json.loads(line) for line in output.read_text(encoding="utf-8").splitlines()
    ]
    for case in cases:
        own = [item["event"] for item in events if item["jobId"] == case["jobId"]]
        assert len([event for event in own if event["type"] == "finished"]) == 1
    alive = []
    for pid, created in tracked.items():
        try:
            if psutil.Process(pid).create_time() == created:
                alive.append(pid)
        except psutil.NoSuchProcess:
            pass
    assert not alive, f"Owned clients/helpers survived product cleanup {alive}"
    (RUN / (name + "-processes.json")).write_text(
        json.dumps({"observed": tracked, "aliveAfter": alive}), encoding="utf-8"
    )
    return events


def case(name, alias="password", command="echo SUTERM_TOOL_OK", **options):
    value = {
        "jobId": name,
        "host": {
            "address": "127.0.0.1",
            "port": 22,
            "user": "synthetic",
            "auth": "default",
            "sshAlias": alias,
        },
        "commonKeyPath": None,
        "command": command,
        "timeoutMs": 10000,
        "outputBudget": 65536,
        "answers": [PASSWORD],
    }
    value.update(options)
    return value


def main():
    global helper_path, target_port
    parser = argparse.ArgumentParser()
    parser.add_argument("--probe", action="store_true")
    parser.add_argument("--saved-passwords", action="store_true")
    parser.add_argument(
        "--helper",
        type=Path,
        default=ROOT / "src-tauri" / "target" / "release" / "suterm.exe",
    )
    args = parser.parse_args()
    helper_path = args.helper.resolve()
    threading.Thread(target=serve_agent, daemon=True).start()
    server = Server(("127.0.0.1", 0), Connection)
    server.role = "target"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    target_port = port
    jump = Server(("127.0.0.1", 0), Connection)
    jump.role = "jump"
    threading.Thread(target=jump.serve_forever, daemon=True).start()
    jump_port = jump.server_address[1]
    known = RUN / "known_hosts"
    known.write_text(
        "".join(
            f"[127.0.0.1]:{value} {host_key.get_name()} {host_key.get_base64()}\n"
            for value in [port, jump_port]
        ),
        encoding="utf-8",
    )
    config = RUN / "ssh_config"
    external_directory = RUN / "外部 SSH"
    external_directory.mkdir()
    for name in ["ssh.exe", "libcrypto.dll"]:
        shutil.copy2(
            ROOT / "vendor" / "openssh-byte-input" / name, external_directory / name
        )
    external_client = external_directory / "ssh.exe"
    included = RUN / "included.conf"
    included.write_text("Host included\n ProxyJump jump\n", encoding="utf-8")
    config.write_text(
        f'Include "{included.as_posix()}"\n'
        "Host agent\n User synthetic-agent\n"
        " IdentityAgent SSH_AUTH_SOCK\n IdentitiesOnly no\n"
        "Host key\n User synthetic-key\n"
        "Host jump\n User synthetic-jump\n"
        f' Port {jump_port}\n IdentityFile "{jump_identity.as_posix()}"\n'
        " IdentitiesOnly yes\n"
        "Host password-jump\n User synthetic\n"
        f" Port {jump_port}\n PubkeyAuthentication no\n PreferredAuthentications password\n"
        "Host external-proxy\n"
        f' ProxyCommand "{external_client.as_posix()}" -F "{config.as_posix()}" -W %h:%p password-jump\n'
        "Host through-jump\n ProxyJump jump\n"
        "Host mode\n RemoteCommand forbidden-command\n SessionType none\n"
        " ForkAfterAuthentication yes\n LocalForward 127.0.0.1:1 127.0.0.1:2\n"
        "Host kbdint\n User synthetic-kbdint\n PubkeyAuthentication no\n"
        " PreferredAuthentications keyboard-interactive,password\n"
        "Host kbdint-zh\n User synthetic-kbdint-zh\n PubkeyAuthentication no\n"
        " PreferredAuthentications keyboard-interactive\n"
        "Host kbdint-bsd\n User synthetic-kbdint-bsd\n PubkeyAuthentication no\n"
        " PreferredAuthentications keyboard-interactive\n"
        "Host kbdint-neg\n User synthetic-kbdint-neg\n PubkeyAuthentication no\n"
        " PreferredAuthentications keyboard-interactive\n"
        "Host kbdint-partial\n User synthetic-kbdint-neg\n PubkeyAuthentication yes\n"
        " IdentitiesOnly yes\n PreferredAuthentications publickey,keyboard-interactive\n"
        "Host *\n HostName 127.0.0.1\n"
        f" Port {port}\n User synthetic\n GlobalKnownHostsFile NUL\n"
        " IdentityAgent none\n IdentityFile none\n ConnectTimeout 5\n"
        f' UserKnownHostsFile "{known.as_posix()}"\n'
        "Host password trust\n PubkeyAuthentication no\n PreferredAuthentications password\n"
        "Host kbdint-partial\n"
        f' IdentityFile "{plain_key.as_posix()}"\n'
        "Host key\n User synthetic-key\n PasswordAuthentication no\n IdentitiesOnly yes\n"
        f' IdentityFile "{encrypted_key.as_posix()}"\n'
        "Host trust\n"
        f' UserKnownHostsFile "{(RUN / "new_known_hosts").as_posix()}"\n',
        encoding="utf-8",
    )
    # Place most-specific trust rules first because OpenSSH uses first values.
    text = config.read_text(encoding="utf-8")
    trust = (
        f'Host trust\n UserKnownHostsFile "{(RUN / "new_known_hosts").as_posix()}"\n'
    )
    limit = "Host *\n NumberOfPasswordPrompts 1\n" if args.saved_passwords else ""
    config.write_text(limit + trust + text, encoding="utf-8")
    identity = subprocess.run(
        ["whoami"], capture_output=True, text=True, check=True
    ).stdout.strip()
    for path in [config, included, encrypted_key, plain_key, jump_identity]:
        subprocess.run(
            ["icacls", str(path), "/inheritance:r", "/grant:r", f"{identity}:(F)"],
            capture_output=True,
            check=True,
        )
    try:
        if args.saved_passwords:
            plan = RUN / "saved-passwords.json"
            plan.write_text(json.dumps({
                "config": str(config),
                "known_hosts": str(known),
                "port": port,
                "password": PASSWORD,
                "otp": KBDINT_OTP,
                "host": case("saved-passwords")["host"],
                "kbdint_host": case("saved-kbdint", "kbdint")["host"],
                "kbdint_zh_host": case("saved-kbdint-zh", "kbdint-zh")["host"],
                "kbdint_bsd_host": case("saved-kbdint-bsd", "kbdint-bsd")["host"],
                "kbdint_neg_host": case("saved-kbdint-neg", "kbdint-neg")["host"],
                "kbdint_partial_host": case("saved-kbdint-partial", "kbdint-partial")["host"],
            }), encoding="utf-8")
            subprocess.run(
                ["cargo", "test", "--manifest-path", "src-tauri/Cargo.toml", "--lib",
                 "shared_native_saved_passwords", "--", "--ignored", "--nocapture"],
                cwd=ROOT,
                env=os.environ | {"SUTERM_SAVED_PASSWORD_FIXTURE": str(plan),
                                  "SUTERM_NATIVE_HELPER": str(helper_path)},
                check=True,
            )
            authentications = [event["accepted"] for event in records if event["event"] == "password"]
            assert authentications == [False, True, True, True, False, True, True], authentications
            kbdint_events = [event["accepted"] for event in records if event["event"] == "kbdint"]
            assert kbdint_events == [False, True, True, True, False, True, False, True], kbdint_events
            kbdint_zh_events = [event["accepted"] for event in records if event["event"] == "kbdint-zh"]
            assert kbdint_zh_events == [True, True], kbdint_zh_events
            kbdint_bsd_events = [event["accepted"] for event in records if event["event"] == "kbdint-bsd"]
            assert kbdint_bsd_events == [True, True], kbdint_bsd_events
            neg_events = [event for event in records if event["event"] == "kbdint-neg"]
            assert not KBDINT_NEG_MODES, KBDINT_NEG_MODES
            assert len(neg_events) == 17 and all(event["accepted"] for event in neg_events), neg_events
            return
        probe = run_group(
            "authentication",
            [
                case("password"),
                case("kbdint", "kbdint"),
                case("encrypted", "key", answers=[PASSPHRASE]),
                case("trust", "trust", answers=["yes", PASSWORD]),
            ],
            config,
        )
        for name in ["password", "kbdint", "encrypted", "trust"]:
            own = [item["event"] for item in probe if item["jobId"] == name]
            assert own[-1]["reason"] == "completed" and own[-1]["exitCode"] == 0, own
            expected = {
                "password": [True],
                "kbdint": [True],
                "encrypted": [False],
                "trust": [False, True],
            }
            assert [event["canRememberPassword"] for event in own if event["type"] == "prompt"] == expected[name], own
            assert any(
                event["type"] == "output" and event["stream"] == "stdout"
                for event in own
            )
        if not args.probe:
            direct_host = {
                "address": "127.0.0.1",
                "port": port,
                "user": "synthetic-key",
                "auth": "dedicated",
                "keyPath": str(plain_key),
            }
            actual = run_group(
                "execution",
                [
                    case("binary", command="binary"),
                    case("nonzero", command="7"),
                    case("255", command="255"),
                    case("network", command="network"),
                    case("flood", command="flood", ackDelayMs=1),
                    case("stream", command="stream", cancelAfterStdoutBytes=27),
                    case("mode", "mode"),
                    case("jump", "through-jump"),
                    case("included", "included"),
                    case(
                        "external-proxy", "external-proxy", answers=[PASSWORD, PASSWORD]
                    ),
                    case("agent", "agent", answers=[]),
                    case(
                        "dedicated", host=direct_host, knownHosts=str(known), answers=[]
                    ),
                    case(
                        "common",
                        host=direct_host | {"auth": "common"},
                        commonKeyPath=str(plain_key),
                        knownHosts=str(known),
                        answers=[],
                    ),
                ],
                config,
            )

            def own(name):
                return [item["event"] for item in actual if item["jobId"] == name]

            assert own("nonzero")[-1]["exitCode"] == 7
            assert (
                own("255")[-1]["exitCode"] == 255
                and own("255")[-1]["reason"] == "completed"
            )
            assert own("network")[-1]["exitCode"] != 0
            assert own("stream")[-1]["reason"] == "cancelled"
            samples = b"".join(
                bytes(event["data"])
                for event in own("stream")
                if event["type"] == "output" and event["stream"] == "stdout"
            )
            assert b"SAMPLE-0\n" in samples and b"SAMPLE-2\n" in samples
            assert (
                len([event for event in own("stream") if event["type"] == "prompt"])
                == 1
            )
            for name in [
                "mode",
                "jump",
                "included",
                "external-proxy",
                "agent",
                "dedicated",
                "common",
            ]:
                assert own(name)[-1]["exitCode"] == 0, own(name)
            external_snapshot = next(
                event["effectiveConfig"]
                for event in own("external-proxy")
                if event["type"] == "transport"
            )
            assert external_snapshot.get("suterm-proxy-source-scope")
            assert (
                len(
                    [
                        event
                        for event in own("external-proxy")
                        if event["type"] == "prompt"
                    ]
                )
                == 2
            )
            assert not (external_directory / "suterm-askpass.exe").exists()
            binary = own("binary")
            assert (
                b"".join(
                    bytes(event["data"])
                    for event in binary
                    if event["type"] == "output" and event["stream"] == "stdout"
                )
                == bytes(range(256)) * 100
            )
            assert (
                b"".join(
                    bytes(event["data"])
                    for event in binary
                    if event["type"] == "output" and event["stream"] == "stderr"
                )
                == b"ERROR-\xff\x00\xe4\xb8\xad"
            )
            for stream, byte in [("stdout", b"O"), ("stderr", b"E")]:
                assert (
                    b"".join(
                        bytes(event["data"])
                        for event in own("flood")
                        if event["type"] == "output" and event["stream"] == stream
                    )
                    == byte * 1048576
                )
            congested = run_group(
                "cancel-backpressure",
                [
                    case(
                        "cancel-backpressure",
                        command="flood",
                        cancelWhenBackpressured=True,
                    )
                ],
                config,
            )
            assert congested[-1]["event"]["reason"] == "cancelled"
            observations = [
                item["event"]
                for item in congested
                if item["event"]["type"] == "testBackpressure"
            ]
            assert len(observations) == 1
            blocked = observations[0]
            assert blocked["pendingBytes"] > 0
            assert (
                blocked["pendingBytes"] + blocked["nextBytes"] > blocked["windowBytes"]
            )
            assert blocked["ackCount"] == 0 and not blocked["draining"]
            assert blocked["blockedMs"] >= 250 and blocked["processRunning"]
            cancellation = run_group(
                "cancellation",
                [
                    case("cancel-prompt", cancelOnPrompt=True),
                    case("timeout-prompt", timeoutMs=300, answers=[]),
                    case("cancel-start", cancelImmediately=True),
                ],
                config,
            )
            for item in cancellation:
                if item["event"]["type"] == "finished":
                    assert item["event"]["reason"] == (
                        "timedOut" if item["jobId"] == "timeout-prompt" else "cancelled"
                    )
            assert any(
                item["event"]["type"] == "prompt"
                for item in cancellation
                if item["jobId"] == "timeout-prompt"
            )
            run_group("refresh", [case("refresh", resetOnPrompt=True)], config)
            shutdown = run_group(
                "shutdown", [case("shutdown", shutdownOnPrompt=True)], config
            )
            assert shutdown[-1]["event"]["reason"] == "cancelled"
            failed = run_group(
                "failed-after-spawn",
                [case("failed-after-spawn", failAfterSpawn=True)],
                config,
            )
            assert failed[-1]["event"]["reason"] == "failed"
            assert any(item["event"]["type"] == "started" for item in failed)
            rejected = run_group(
                "reject-trust",
                [
                    case(
                        "reject",
                        "trust",
                        knownHosts=str(RUN / "reject_known_hosts"),
                        answers=["no"],
                    ),
                    case(
                        "identity-isolated",
                        host=direct_host | {"user": "synthetic-agent"},
                        knownHosts=str(known),
                        answers=[],
                    ),
                ],
                config,
            )
            for item in rejected:
                if item["event"]["type"] == "finished":
                    assert item["event"]["exitCode"] != 0
            assert not any(
                item["event"]["type"] == "prompt"
                for item in rejected
                if item["jobId"] == "identity-isolated"
            )
            assert any(event["event"] == "agent-sign" for event in records)
            assert any(event["event"] == "proxyjump" for event in records)
            assert not (RUN / "reject_known_hosts").exists()
            wrong_known = RUN / "changed_known_hosts"
            wrong_key = paramiko.RSAKey.generate(2048)
            wrong_known.write_text(
                f"[127.0.0.1]:{port} {wrong_key.get_name()} {wrong_key.get_base64()}\n",
                encoding="utf-8",
            )
            changed = run_group(
                "changed-host",
                [case("changed-host", knownHosts=str(wrong_known), answers=[])],
                config,
            )
            assert changed[-1]["event"]["reason"] == "failed"
            assert changed[-1]["event"]["exitCode"] is None
            assert "Host key verification failed" in changed[-1]["event"]["message"]
            assert not any(item["event"]["type"] == "transport" for item in changed)
            assert not any(item["event"]["type"] == "prompt" for item in changed)
        assert not any(event["event"] == "pty" for event in records)
        (RUN / "server-events.json").write_text(
            json.dumps(records, indent=2), encoding="utf-8"
        )
        print(json.dumps({"passed": True, "output": str(RUN), "ptyRequests": 0}))
    finally:
        agent_stop.set()
        (RUN / "server-events.json").write_text(
            json.dumps(records, indent=2), encoding="utf-8"
        )
        server.shutdown()
        server.server_close()
        jump.shutdown()
        jump.server_close()


if __name__ == "__main__":
    main()
