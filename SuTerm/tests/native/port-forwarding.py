"""Real -N forwarding through the production Rust ToolJobs and embedded client.

Uses only temporary config/keys and loopback SSH/TCP services. No user SSH config.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import ctypes
import hashlib
import json
import os
from pathlib import Path
import select
import socket
import socketserver
import subprocess
import threading
import time

import paramiko

ROOT = Path(__file__).resolve().parents[2]
RUN = ROOT / ".local" / "port-forwarding" / ("native-" + time.strftime("%Y%m%d-%H%M%S"))
RUN.mkdir(parents=True)
HOST_KEY = paramiko.RSAKey.generate(2048)
KEY = paramiko.RSAKey.generate(2048)
RECORDS = []


def record(kind, **values):
    RECORDS.append({"kind": kind, **values})


def bridge(channel, destination):
    try:
        with socket.create_connection(destination, timeout=5) as target:
            target.settimeout(None)
            sources = [channel, target]
            while sources:
                for source in select.select(sources, [], [], 0.1)[0]:
                    data = source.recv(32768)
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
        try:
            channel.close()
        except (OSError, EOFError):
            pass


class Auth(paramiko.ServerInterface):
    def __init__(self):
        self.destinations = {}

    def check_auth_publickey(self, username, key):
        return paramiko.AUTH_SUCCESSFUL if key == KEY else paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return "password" if username == "wait" else "publickey"

    def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
        if destination[1] not in ALLOWED:
            record("rejected", destination=destination)
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.destinations[channel_id] = destination
        record("direct", destination=destination)
        return paramiko.OPEN_SUCCEEDED

    def check_channel_request(self, kind, channel_id):
        record("unexpected-session", channel=kind)
        return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_port_forward_request(self, address, port):
        record("unexpected-remote-forward", address=address, port=port)
        return False


class SSH(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.add_server_key(HOST_KEY)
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


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            while data := self.request.recv(32768):
                self.request.sendall(data)
            self.request.sendall(b"HALF-CLOSE-OK")
        except OSError:
            pass


class Server(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = False


class Server6(Server):
    address_family = socket.AF_INET6


def server(handler):
    result = Server(("127.0.0.1", 0), handler)
    threading.Thread(target=result.serve_forever, daemon=True).start()
    return result


def unused_port():
    with socket.socket() as current:
        current.bind(("127.0.0.1", 0))
        return current.getsockname()[1]


def exchange(port, salt=0):
    payload = bytes(range(256)) * 4096 + bytes([salt]) * 17
    with socket.create_connection(("127.0.0.1", port), timeout=10) as current:
        def send():
            current.sendall(payload)
            current.shutdown(socket.SHUT_WR)
        writer = threading.Thread(target=send)
        writer.start()
        received = bytearray()
        while data := current.recv(65536):
            received.extend(data)
        writer.join()
        assert received == payload + b"HALF-CLOSE-OK", (len(received), len(payload))
    return len(payload)


def events(path):
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def main():
    global ALLOWED
    parser = argparse.ArgumentParser()
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    args = parser.parse_args()
    assert args.helper.is_file(), "Build desktop EXE once to supply the existing ASKPASS helper"
    record("environment", administrator=bool(ctypes.windll.shell32.IsUserAnAdmin()),
        clientSha256=hashlib.sha256((ROOT / "vendor/openssh-byte-input/ssh.exe").read_bytes()).hexdigest())
    echo, ssh = server(Echo), server(SSH)
    echo6, ssh6 = Server6(("::1", 0), Echo), Server6(("::1", 0), SSH)
    for current in [echo6, ssh6]:
        threading.Thread(target=current.serve_forever, daemon=True).start()
    echo_port, ssh_port = echo.server_address[1], ssh.server_address[1]
    ALLOWED = {echo_port, ssh_port, echo6.server_address[1], ssh6.server_address[1]}
    identity, known, config = RUN / "private key", RUN / "known_hosts", RUN / "config"
    KEY.write_private_key_file(str(identity))
    account = subprocess.check_output(["whoami"], text=True).strip()
    subprocess.run(["icacls", str(identity), "/inheritance:r", "/grant:r", f"{account}:(F)"], check=True, capture_output=True)
    known.write_text("".join(f"[{address}]:{port} {HOST_KEY.get_name()} {HOST_KEY.get_base64()}\n" for address, port in [("127.0.0.1", ssh_port), ("::1", ssh6.server_address[1])]), encoding="utf-8")
    nonce_probe, nonce_results = RUN / "probe-environment.cmd", RUN / "environment-probes.txt"
    nonce_probe.write_text(
        "@echo off\nif defined SUTERM_FORWARD_NONCE (\n"
        f' echo leaked>>"{nonce_results}"\n) else (\n echo clean>>"{nonce_results}"\n)\nexit /b 0\n',
        encoding="utf-8",
    )
    implicit = unused_port()
    config.write_text(
        "Host twohop\n ProxyJump jump1,jump2\n"
        f"Host ipv6\n HostName ::1\n Port {ssh6.server_address[1]}\n AddressFamily inet6\n"
        "Host wait\n User wait\n IdentityFile none\n PreferredAuthentications password\n"
        "Host *\n HostName 127.0.0.1\n User synthetic\n"
        f" Port {ssh_port}\n IdentityFile \"{identity.as_posix()}\"\n"
        f" UserKnownHostsFile \"{known.as_posix()}\"\n GlobalKnownHostsFile NUL\n IdentityAgent none\n IdentitiesOnly yes\n"
        f" ClearAllForwardings no\n LocalForward 127.0.0.1:{implicit} 127.0.0.1:{echo_port}\n RemoteForward 11111 127.0.0.1:{echo_port}\n"
        " RemoteCommand forbidden\n PermitLocalCommand yes\n LocalCommand echo forbidden\n ForkAfterAuthentication yes\n SessionType subsystem\n",
        encoding="utf-8",
    )
    # Match exec inspects inheritance in an actual Windows cmd child.
    with config.open("a", encoding="utf-8") as stream:
        stream.write(f'Match exec "{nonce_probe.as_posix()}"\n')
    ports = {name: unused_port() for name in ["sustain", "twohop", "restart", "reject", "wait", "ipv6"]}
    blockers = []
    for mode, address, family in [("normal", "127.0.0.1", socket.AF_INET), ("reuse", "127.0.0.1", socket.AF_INET), ("wildcard", "0.0.0.0", socket.AF_INET), ("dualstack", "::", socket.AF_INET6)]:
        blocker = socket.socket(family)
        if family == socket.AF_INET6: blocker.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        if mode != "normal": blocker.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        blocker.bind((address, 0)); blocker.listen(1)
        blockers.append(blocker); ports[mode] = blocker.getsockname()[1]
    cases = []
    for name, local in ports.items():
        cases.append({"jobId": name, "host": {"address": "127.0.0.1", "port": ssh_port, "user": "synthetic", "sshAlias": name, "auth": "default"},
            "commonKeyPath": None, "command": "", "timeoutMs": None, "outputBudget": 65536,
            "forward": {"localPort": local, "target": "::1" if name == "ipv6" else "127.0.0.1", "targetPort": 1 if name == "reject" else echo6.server_address[1] if name == "ipv6" else echo_port},
            "cancelAfterReadyMs": 62500 if name == "sustain" else 9000,
            "restartOnFinish": name == "restart", "answers": []})
    output, plan = RUN / "events.jsonl", RUN / "plan.json"
    plan.write_text(json.dumps({"config": str(config), "output": str(output), "cases": cases}), encoding="utf-8")
    environment = os.environ | {"SUTERM_NATIVE_PLAN": str(plan), "SUTERM_NATIVE_HELPER": str(args.helper.resolve())}
    log = open(RUN / "cargo.log", "w", encoding="utf-8")
    process = subprocess.Popen(["cargo", "test", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"), "tool_jobs::tests::native_fixture", "--", "--ignored", "--exact", "--nocapture"], cwd=ROOT, env=environment, stdout=log, stderr=subprocess.STDOUT)
    tested, reverse_checked, long_checked = set(), False, False
    ready_at = {}
    try:
        deadline = time.monotonic() + 240
        while process.poll() is None and time.monotonic() < deadline:
            current = events(output)
            for item in current:
                if item["event"]["type"] == "ready": ready_at.setdefault(item["jobId"], time.monotonic())
            for name in ["sustain", "twohop", "restart", "ipv6"]:
                if name in ready_at and name not in tested:
                    with ThreadPoolExecutor(max_workers=3) as pool:
                        sizes = list(pool.map(lambda salt: exchange(ports[name], salt), range(3)))
                    record("data-verified", job=name, sizes=sizes, concurrent=3, halfClose=True)
                    tested.add(name)
            if "sustain" in ready_at and not long_checked and time.monotonic() - ready_at["sustain"] >= 60.5:
                exchange(ports["sustain"]); record("after-60-seconds"); long_checked = True
            if "reject" in ready_at and "reject" not in tested:
                with socket.create_connection(("127.0.0.1", ports["reject"]), timeout=5) as current_socket:
                    assert current_socket.recv(1) == b""
                tested.add("reject")
            if "sustain" in ready_at and not reverse_checked:
                for address, family in [("127.0.0.1", socket.AF_INET), ("0.0.0.0", socket.AF_INET), ("::", socket.AF_INET6)]:
                    with socket.socket(family) as competitor:
                        competitor.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
                        if family == socket.AF_INET6: competitor.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
                        try: competitor.bind((address, ports["sustain"]))
                        except OSError as error: record("reverse-bind-blocked", address=address, error=error.winerror)
                        else: raise AssertionError(f"Another process can steal the active listener via {address}")
                reverse_checked = True
            time.sleep(0.025)
        assert process.poll() is not None, "Native fixture timed out"
        assert process.returncode == 0, (RUN / "cargo.log").read_text(encoding="utf-8")
        current = events(output)
        for name in ["normal", "reuse", "wildcard", "dualstack", "wait"]:
            own = [item["event"] for item in current if item["jobId"] == name]
            assert not any(event["type"] == "ready" for event in own), name
            assert own[-1]["reason"] == ("timedOut" if name == "wait" else "failed"), (name, own)
        assert tested == {"sustain", "twohop", "restart", "reject", "ipv6"} and long_checked and reverse_checked, (tested, long_checked, reverse_checked)
        probes = nonce_results.read_text(encoding="utf-8").splitlines()
        assert len(probes) >= 3 and set(probes) == {"clean"}, probes
        record("match-exec-no-nonce", childProbes=len(probes))
        assert len([item for item in current if item["jobId"] == "restart" and item["event"]["type"] == "ready"]) == 2
        assert not any(record["kind"].startswith("unexpected") for record in RECORDS)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", implicit))
        for name in ["sustain", "twohop", "restart", "reject", "ipv6"]:
            with socket.socket() as probe: probe.bind(("127.0.0.1", ports[name]))
        # All 16 slots are shared by exec and forward launches. Prompt handling
        # starts only after registration, keeping each accepted job alive here.
        quota_cases = []
        for index in range(16):
            value = dict(cases[4], jobId=f"quota-{index}", cancelOnPrompt=True, restartOnFinish=False)
            value["host"] = dict(value["host"], sshAlias="wait")
            value["forward"] = dict(value["forward"], localPort=unused_port())
            if index % 2:
                value.pop("forward"); value["command"] = "echo synthetic"; value["timeoutMs"] = 10000
            quota_cases.append(value)
        duplicate = dict(quota_cases[0], jobId="duplicate-port", expectedStartError=True)
        quota_cases.insert(1, duplicate)
        quota_cases.append(dict(quota_cases[-1], jobId="quota-overflow", expectedStartError=True))
        quota_output = RUN / "quota-events.jsonl"
        plan.write_text(json.dumps({"config": str(config), "output": str(quota_output), "cases": quota_cases}), encoding="utf-8")
        with open(RUN / "quota-cargo.log", "w", encoding="utf-8") as quota_log:
            completed = subprocess.run(["cargo", "test", "--manifest-path", str(ROOT / "src-tauri/Cargo.toml"), "tool_jobs::tests::native_fixture", "--", "--ignored", "--exact", "--nocapture"], cwd=ROOT, env=environment, stdout=quota_log, stderr=subprocess.STDOUT, timeout=120)
        assert completed.returncode == 0, (RUN / "quota-cargo.log").read_text(encoding="utf-8")
        quota_events = events(quota_output)
        assert "端口" in next(item["event"]["message"] for item in quota_events if item["jobId"] == "duplicate-port")
        assert "上限" in next(item["event"]["message"] for item in quota_events if item["jobId"] == "quota-overflow")
        assert len({item["jobId"] for item in quota_events if item["event"]["type"] == "prompt"}) == 16
        print(json.dumps({"passed": True, "output": str(RUN), "tested": sorted(tested), "continuedAfter60s": long_checked, "reverseBindBlocked": reverse_checked}))
    finally:
        if process.poll() is None: process.kill(); process.wait()
        log.close()
        for blocker in blockers: blocker.close()
        for current in [echo, ssh, echo6, ssh6]:
            current.shutdown(); current.server_close()
        (RUN / "server.json").write_text(json.dumps(RECORDS, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
