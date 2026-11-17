"""Pinned-client readiness regression against an explicitly supplied loopback fixture.

The fixture plan provides a dedicated synthetic key, a loopback sshd and its
task-owned remote-command API. No application window or existing job is changed.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import queue
import secrets
import shlex
import socket
import socketserver
import subprocess
import threading
import time
import urllib.request


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        try:
            while data := self.request.recv(65536):
                self.request.sendall(data)
        except OSError:
            pass


class EchoServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = False


def receive_exact(connection, count):
    received = bytearray()
    while len(received) < count:
        data = connection.recv(count - len(received))
        if not data:
            raise RuntimeError("Connection ended before its protocol reply")
        received.extend(data)
    return bytes(received)


def unused_local_port():
    with socket.socket() as connection:
        connection.bind(("127.0.0.1", 0))
        return connection.getsockname()[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--fixture-plan", type=Path, required=True)
    parser.add_argument("--binary", type=Path, default=Path(__file__).resolve().parents[2] / "vendor/openssh-byte-input/ssh.exe")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    plan = json.loads(args.fixture_plan.read_text("utf8"))
    assert plan["host"]["address"] == "127.0.0.1" and plan["host"]["auth"] == "dedicated"
    assert plan["control"].startswith("http://127.0.0.1:")
    records = []
    evidence = {"binary": str(args.binary.resolve()), "sha256": hashlib.sha256(args.binary.read_bytes()).hexdigest(), "cases": records}

    def remote(command):
        request = urllib.request.Request(plan["control"] + "/remote-command?token=" + plan["token"],
            data=json.dumps({"command": command}).encode(), headers={"Content-Type": "application/json"}, method="POST")
        with urllib.request.urlopen(request, timeout=20) as response:
            result = json.load(response)
        if result["code"]:
            raise RuntimeError(result["stderr"] or result["stdout"])
        return result["stdout"]

    def python_remote(source):
        return remote("python3 -c " + shlex.quote(source))

    def read_ssh_banner(port, socks=False):
        with socket.create_connection(("127.0.0.1", port), timeout=10) as connection:
            if socks:
                connection.sendall(b"\x05\x01\x00")
                assert receive_exact(connection, 2) == b"\x05\x00"
                name = b"localhost"
                connection.sendall(b"\x05\x01\x00\x03" + bytes([len(name)]) + name + int(plan["host"]["port"]).to_bytes(2, "big"))
                header = receive_exact(connection, 4)
                assert header[:2] == b"\x05\x00"
                address_size = {1: 4, 4: 16}.get(header[3])
                if address_size is None:
                    assert header[3] == 3
                    address_size = receive_exact(connection, 1)[0]
                receive_exact(connection, address_size + 2)
            banner = bytearray()
            while not banner.endswith(b"\n"):
                banner.extend(receive_exact(connection, 1))
            assert banner.startswith(b"SSH-2.0-")
            connection.sendall(b"SSH-2.0-SuTermForwardProbe\r\n")
            binary = connection.recv(32768)
            assert binary and any(byte < 9 for byte in binary)
            return {"banner": banner.decode("ascii").strip(), "binaryResponseBytes": len(binary)}

    with EchoServer(("127.0.0.1", 0), Echo) as echo:
        threading.Thread(target=echo.serve_forever, daemon=True).start()
        echo_port = echo.server_address[1]
        fixed_remote = int(python_remote("import socket;s=socket.socket();s.bind(('127.0.0.1',0));print(s.getsockname()[1]);s.close()").strip())
        for name, kind, requested in [("remote-allocated", "remote", 0), ("remote-fixed", "remote", fixed_remote), ("local", "local", unused_local_port()), ("dynamic", "dynamic", unused_local_port())]:
            nonce = secrets.token_hex(32)
            target_port = echo_port if kind == "remote" else int(plan["host"]["port"])
            argument = f"127.0.0.1:{requested}" if kind == "dynamic" else f"127.0.0.1:{requested}:[127.0.0.1]:{target_port}"
            known = str(Path(plan["environment"]["USERPROFILE"]) / ".ssh/known_hosts")
            command = [str(args.binary.resolve()), "-T", "-F", "none", "-i", plan["identity"],
                "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "IdentityAgent=none",
                "-o", "StrictHostKeyChecking=yes", "-o", "UserKnownHostsFile=" + known, "-o", "GlobalKnownHostsFile=NUL",
                "-o", "ExitOnForwardFailure=yes", "-o", "ClearAllForwardings=yes", "-N", {"remote": "-R", "local": "-L", "dynamic": "-D"}[kind], argument,
                "-p", str(plan["host"]["port"]), "-l", plan["host"]["user"], "--", "127.0.0.1"]
            environment = {key: value for key, value in os.environ.items() if not key.upper().startswith("SUTERM_")}
            environment["SUTERM_FORWARD_NONCE"] = nonce
            process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=environment)
            pending = queue.Queue()
            diagnostics = []
            stdout_reader = threading.Thread(target=lambda: pending.put(process.stdout.readline()), daemon=True)
            stderr_reader = threading.Thread(target=lambda: diagnostics.append(process.stderr.read().decode("utf8", errors="replace")), daemon=True)
            stdout_reader.start()
            stderr_reader.start()
            result = {"name": name, "kind": kind, "requestedPort": requested, "pid": process.pid}
            records.append(result)
            try:
                line = pending.get(timeout=10).decode("ascii").strip()
                fields = line.split("\t")
                assert len(fields) == 8 and fields[:5] == ["SUTERM_FORWARD_READY", "2", nonce, kind, "127.0.0.1"], line
                accepted = int(fields[5])
                assert accepted > 0 and (requested == 0 or accepted == requested)
                assert fields[6:] == (["-", "0"] if kind == "dynamic" else ["127.0.0.1", str(target_port)])
                result.update({"ready": line, "acceptedPort": accepted})
                if kind == "remote":
                    rounds = 3 if requested == 0 else 1
                    result["transfers"] = []
                    started = time.monotonic()
                    for index in range(rounds):
                        source = f"""import socket,threading,hashlib,json
data=bytes(range(256))*4096+bytes([{index}])*17
with socket.create_connection(('127.0.0.1',{accepted}),timeout=10) as connection:
 def send():
  connection.sendall(data)
  connection.shutdown(socket.SHUT_WR)
 writer=threading.Thread(target=send);writer.start();received=bytearray()
 while True:
  part=connection.recv(65536)
  if not part:break
  received.extend(part)
 writer.join();assert bytes(received)==data
 print(json.dumps({{'bytes':len(received),'sha256':hashlib.sha256(received).hexdigest(),'halfClose':True}}))
"""
                        result["transfers"].append(json.loads(python_remote(source)))
                        assert process.poll() is None
                        if index + 1 < rounds:
                            time.sleep(1)
                    result["sustainedSeconds"] = round(time.monotonic() - started, 3)
                else:
                    result["access"] = read_ssh_banner(accepted, kind == "dynamic")
                    assert process.poll() is None
                result["passed"] = True
            finally:
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=5)
                stdout_reader.join(timeout=2)
                stderr_reader.join(timeout=2)
                result["diagnostics"] = "".join(diagnostics)
                result["probeCleaned"] = process.poll() is not None
                args.output.parent.mkdir(parents=True, exist_ok=True)
                args.output.write_text(json.dumps(evidence, indent=2), "utf8")
            print(json.dumps({key: value for key, value in result.items() if key not in ("ready", "diagnostics")}), flush=True)
        echo.shutdown()


if __name__ == "__main__":
    main()
