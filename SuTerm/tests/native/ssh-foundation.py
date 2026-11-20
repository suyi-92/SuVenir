"""Pinned Windows root-event and effective-config regression against isolated loopback SSH.

Run with Python from tests/native/requirements.txt. No user config or hosts are used.
Evidence is written under .local/feature-completion-20261117/ssh-foundation-native.
"""

import ctypes
import ctypes.wintypes as wintypes
import hashlib
import json
import os
import pathlib
import secrets
import select
import socket
import subprocess
import threading
import time
import paramiko

PROJECT_DIRECTORY = pathlib.Path(__file__).resolve().parents[2]
ENGINE_PATH = PROJECT_DIRECTORY / "vendor/openssh-byte-input/ssh.exe"
OUTPUT_DIRECTORY = (
    PROJECT_DIRECTORY / ".local/feature-completion-20261117/ssh-foundation-native"
)
OUTPUT_DIRECTORY.mkdir(parents=True, exist_ok=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
kernel32.CreateNamedPipeW.argtypes = [
    wintypes.LPCWSTR,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    wintypes.DWORD,
    ctypes.c_void_p,
]
kernel32.CreateNamedPipeW.restype = wintypes.HANDLE
kernel32.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
kernel32.ConnectNamedPipe.restype = wintypes.BOOL
kernel32.GetNamedPipeClientProcessId.argtypes = [
    wintypes.HANDLE,
    ctypes.POINTER(wintypes.ULONG),
]
kernel32.GetNamedPipeClientProcessId.restype = wintypes.BOOL
kernel32.ReadFile.argtypes = [
    wintypes.HANDLE,
    ctypes.c_void_p,
    wintypes.DWORD,
    ctypes.POINTER(wintypes.DWORD),
    ctypes.c_void_p,
]
kernel32.ReadFile.restype = wintypes.BOOL
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]


def run_client(arguments, case_name, timeout=8, connect_delay=0):
    capability = secrets.token_hex(32)
    attempt = secrets.token_hex(32)
    endpoint = r"\\.\pipe\suterm-root-" + attempt
    handle = kernel32.CreateNamedPipeW(
        endpoint, 1 | 0x80000, 1 | 8, 1, 0, 65536, 0, None
    )
    assert handle != ctypes.c_void_p(-1).value, ctypes.get_last_error()
    env = os.environ.copy()
    env.update(
        SUTERM_REPORT_PIPE=endpoint,
        SUTERM_REPORT_CAP=capability,
        SUTERM_REPORT_ATTEMPT=attempt,
    )
    child = subprocess.Popen(
        [str(ENGINE_PATH), *arguments],
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        creationflags=0x08000000,
    )
    time.sleep(connect_delay)
    data = bytearray()
    verified = False
    started = time.monotonic()
    stdout = []
    stderr = []
    threads = [
        threading.Thread(
            target=lambda: stdout.append(child.stdout.read()), daemon=True
        ),
        threading.Thread(
            target=lambda: stderr.append(child.stderr.read()), daemon=True
        ),
    ]
    for worker in threads:
        worker.start()
    try:
        while time.monotonic() - started < timeout:
            if not verified:
                connected = kernel32.ConnectNamedPipe(handle, None)
                err = ctypes.get_last_error()
                if connected or err in (535, 232):
                    pid = wintypes.ULONG()
                    assert kernel32.GetNamedPipeClientProcessId(
                        handle, ctypes.byref(pid)
                    )
                    assert pid.value == child.pid
                    verified = True
                elif err not in (536, 232):
                    raise OSError(err, "ConnectNamedPipe")
            if verified:
                buffer = ctypes.create_string_buffer(4096)
                count = wintypes.DWORD()
                for _ in range(32):
                    if kernel32.ReadFile(
                        handle, buffer, 4096, ctypes.byref(count), None
                    ):
                        if not count.value:
                            break
                        data.extend(buffer.raw[: count.value])
                    else:
                        assert ctypes.get_last_error() in (
                            232,
                            109,
                        ), ctypes.get_last_error()
                        break
            if child.poll() is not None:
                time.sleep(0.03)
                if verified:
                    buffer = ctypes.create_string_buffer(65536)
                    count = wintypes.DWORD()
                    if kernel32.ReadFile(
                        handle, buffer, 65536, ctypes.byref(count), None
                    ):
                        data.extend(buffer.raw[: count.value])
                break
            time.sleep(0.01)
        else:
            raise TimeoutError(case_name)
    finally:
        if child.poll() is None:
            child.kill()
        child.wait()
        kernel32.CloseHandle(handle)
        for worker in threads:
            worker.join(2)
    records = []
    for sequence, line in enumerate(data.decode().splitlines(), 1):
        fields = line.split("\t")
        assert len(fields) == 6, fields
        assert fields[:4] == ["1", capability, attempt, str(sequence)], fields[:4]
        records.append({"kind": fields[4], "detail": bytes.fromhex(fields[5]).decode()})
    result = {
        "name": case_name,
        "exit": child.returncode,
        "records": records,
        "stdout": b"".join(stdout).decode("utf-8", "replace"),
        "stderr": b"".join(stderr).decode("utf-8", "replace"),
    }
    (OUTPUT_DIRECTORY / (case_name + ".json")).write_text(
        json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return result


result = run_client(
    ["-G", "-F", "none", "127.0.0.1"],
    "exited-root-report-drain",
    connect_delay=0.25,
)
assert result["exit"] == 0
assert any(event["kind"] == "version" for event in result["records"])
assert any(event["kind"] == "config-end" for event in result["records"])


config = OUTPUT_DIRECTORY / "synthetic-config"
execution_count = OUTPUT_DIRECTORY / "match-exec-count.txt"
environment_report = OUTPUT_DIRECTORY / "match-exec-environment.txt"
match_command = OUTPUT_DIRECTORY / "match-exec.cmd"
execution_count.write_text("", encoding="ascii")
match_command.write_text(
    f'@echo off\necho invoked>>"{execution_count}"\nset SUTERM_REPORT_ >"{environment_report}" 2>&1\necho hostname forged\nexit /b 0\n',
    encoding="ascii",
)
config.write_text(
    f'Host preview\n HostName example.test\n User synthetic\n IdentityFile "C:/中文 path/id one"\n IdentityFile "C:/key two"\nMatch exec "cmd /c {match_command}"\n Port 2202\n',
    encoding="utf-8",
)
result = run_client(["-G", "-F", str(config), "preview"], "effective-config")
assert result["exit"] == 0, result
text = "".join(e["detail"] for e in result["records"] if e["kind"] == "config")
assert (
    "hostname example.test\n" in text
    and "identityfile C:/中文 path/id one\n" in text
    and "hostname forged" not in text
)
assert any(e["kind"] == "source" for e in result["records"]) and any(
    e["kind"] == "config-end" for e in result["records"]
)
print("config stdout isolated", result["stdout"].strip(), "report bytes", len(text))
assert execution_count.read_text().splitlines() == ["invoked"]
assert "SUTERM_REPORT_CAP=" not in environment_report.read_text(errors="replace")
assert "SUTERM_REPORT_PIPE=" not in environment_report.read_text(errors="replace")
assert "SUTERM_REPORT_ATTEMPT=" not in environment_report.read_text(errors="replace")
for event in result["records"]:
    if event["kind"] == "source":
        reported_hash, source_path = event["detail"].split("\t", 1)
        source_bytes = pathlib.Path(source_path).read_bytes().replace(b"\r\n", b"\n")
        assert reported_hash == hashlib.sha256(source_bytes).hexdigest()

result = run_client(
    [
        "-F",
        "none",
        "-o",
        "ControlMaster=auto",
        "-o",
        "ControlPath=synthetic",
        "127.0.0.1",
    ],
    "unsupported-control-master",
)
assert result["exit"] != 0
assert "does not support ControlMaster/ControlPersist" in result["stderr"]
assert not any(event["kind"] in ("auth", "ready") for event in result["records"])

hostkey = paramiko.RSAKey.generate(2048)


class LoopbackServer(paramiko.ServerInterface):
    def __init__(self, accept):
        self.accept = accept
        self.request = threading.Event()
        self.kind = None

    def check_auth_none(self, username):
        return paramiko.AUTH_SUCCESSFUL

    def get_allowed_auths(self, username):
        return "none"

    def check_channel_request(self, kind, id):
        return (
            paramiko.OPEN_SUCCEEDED
            if kind == "session"
            else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        )

    def check_channel_pty_request(self, *arguments):
        return self.accept != "pty-denied"

    def check_channel_exec_request(self, channel, command):
        self.kind = "exec"
        self.request.set()
        return self.accept != "session-denied"

    def check_channel_shell_request(self, channel):
        self.kind = "shell"
        self.request.set()
        return self.accept != "session-denied"

    def check_channel_subsystem_request(self, channel, case_name):
        self.kind = "subsystem"
        self.request.set()
        return self.accept != "session-denied"


def session_case(case_name, extra, accept="yes"):
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)
    port = listener.getsockname()[1]
    server = LoopbackServer(accept)

    def serve():
        client, _ = listener.accept()
        transport = paramiko.Transport(client)
        transport.add_server_key(hostkey)
        try:
            transport.start_server(server=server)
            channel = transport.accept(3)
            if channel and server.request.wait(3):
                time.sleep(0.1)
                if accept == "yes":
                    channel.send(
                        b"SUTERM_FORWARD_READY\t1\tforged\r\nAuthenticated to forged\r\n"
                    )
                    channel.send_exit_status(0)
                    channel.close()
            elif not channel:
                time.sleep(0.1)
        finally:
            transport.close()
            listener.close()

    thread = threading.Thread(target=serve, daemon=True)
    thread.start()
    result = run_client(
        [
            "-F",
            "none",
            "-o",
            "StrictHostKeyChecking=no",
            "-o",
            "UserKnownHostsFile=" + str(OUTPUT_DIRECTORY / "known-hosts"),
            "-p",
            str(port),
            "-l",
            "synthetic",
            *extra,
            "127.0.0.1",
            *(
                ["echo test"]
                if "-s" not in extra
                and "-N" not in extra
                and "-T" in extra
                and not any(value.startswith("RemoteCommand=") for value in extra)
                else ["sftp"] if "-s" in extra else []
            ),
        ],
        case_name,
    )
    thread.join(4)
    kinds = [e["kind"] for e in result["records"]]
    assert "auth" in kinds, result
    if accept == "yes":
        assert "ready" in kinds, result
    else:
        assert "ready" not in kinds and result["exit"] != 0, result
    return result


for case_name, arguments, accept in [
    ("exec-approved", ["-T"], "yes"),
    ("shell-approved", ["-tt"], "yes"),
    ("subsystem-approved", ["-T", "-s"], "yes"),
    ("remote-command-approved", ["-T", "-o", "RemoteCommand=echo remote"], "yes"),
    ("session-rejected", ["-T"], "session-denied"),
    ("pty-rejected", ["-tt"], "pty-denied"),
    ("session-none", ["-N"], "yes"),
]:
    result = session_case(case_name, arguments, accept)
    print(
        case_name,
        result["exit"],
        [(e["kind"], e["detail"]) for e in result["records"] if e["kind"] != "version"],
    )


def proxy_target_auth_failure(external_proxy):
    target_listener = socket.socket()
    target_listener.bind(("127.0.0.1", 0))
    target_listener.listen(1)
    target_port = target_listener.getsockname()[1]
    jump_listener = socket.socket()
    jump_listener.bind(("127.0.0.1", 0))
    jump_listener.listen(1)
    jump_port = jump_listener.getsockname()[1]

    class RejectTarget(LoopbackServer):
        def check_auth_none(self, username):
            return paramiko.AUTH_FAILED

        def get_allowed_auths(self, username):
            return "password"

    class JumpServer(LoopbackServer):
        def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
            assert destination == ("127.0.0.1", target_port)
            return paramiko.OPEN_SUCCEEDED

    def serve_target():
        client, _ = target_listener.accept()
        transport = paramiko.Transport(client)
        transport.add_server_key(hostkey)
        try:
            transport.start_server(server=RejectTarget("yes"))
            while transport.is_active():
                time.sleep(0.01)
        finally:
            transport.close()
            target_listener.close()

    def serve_jump():
        client, _ = jump_listener.accept()
        transport = paramiko.Transport(client)
        transport.add_server_key(hostkey)
        destination = None
        try:
            transport.start_server(server=JumpServer("yes"))
            channel = transport.accept(5)
            assert channel is not None
            destination = socket.create_connection(("127.0.0.1", target_port))
            while transport.is_active():
                readable, _, _ = select.select([channel, destination], [], [], 0.1)
                for source in readable:
                    data = source.recv(16384)
                    if not data:
                        return
                    sink = destination if source is channel else channel
                    sink.sendall(data)
        finally:
            if destination:
                destination.close()
            transport.close()
            jump_listener.close()

    target_worker = threading.Thread(target=serve_target, daemon=True)
    jump_worker = threading.Thread(target=serve_jump, daemon=True)
    target_worker.start()
    jump_worker.start()
    proxy_config = OUTPUT_DIRECTORY / "proxy-config"
    proxy = (
        f"ProxyCommand {ENGINE_PATH} -F {proxy_config} -W %h:%p jump"
        if external_proxy
        else "ProxyJump jump"
    )
    proxy_config.write_text(
        f'Host *\n User synthetic\n StrictHostKeyChecking no\n UserKnownHostsFile "{OUTPUT_DIRECTORY / "known-hosts"}"\n BatchMode yes\n PubkeyAuthentication no\n PasswordAuthentication no\n KbdInteractiveAuthentication no\n'
        f"Host jump\n HostName 127.0.0.1\n Port {jump_port}\n"
        f"Host target\n HostName 127.0.0.1\n Port {target_port}\n {proxy}\n",
        encoding="utf-8",
    )
    result = run_client(
        ["-T", "-F", str(proxy_config), "target"],
        (
            "proxy-command-target-auth-failed"
            if external_proxy
            else "proxy-jump-target-auth-failed"
        ),
    )
    assert result["exit"] != 0
    assert "Invalid SuTerm report authority" not in result["stderr"], result
    assert not any(
        event["kind"] in ("auth", "ready") for event in result["records"]
    ), result
    jump_worker.join(5)
    target_worker.join(5)
    assert not jump_worker.is_alive() and not target_worker.is_alive()


proxy_target_auth_failure(False)
proxy_target_auth_failure(True)
print("PASS", OUTPUT_DIRECTORY)
