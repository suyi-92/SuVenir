"""Production config editor + real loopback jump authentication and strict CLI parity.

All keys, trust files, servers and backups are synthetic and isolated under .local.
The existing release EXE is used only in its pre-Tauri ASKPASS helper mode.
"""
import argparse
import json
import logging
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
HIDDEN = 0x08000000 if os.name == "nt" else 0
logging.getLogger("paramiko").setLevel(logging.CRITICAL)
EVENTS = []
PORTS = set()


def command(args, **kwargs):
    return subprocess.run([str(v) for v in args], check=True, capture_output=True,
                          timeout=40, creationflags=HIDDEN, **kwargs)


class Policy(paramiko.ServerInterface):
    def __init__(self, server):
        self.server = server
        self.destinations = {}

    def check_auth_publickey(self, username, key):
        valid = username == self.server.role and key == self.server.identity
        EVENTS.append({"kind": "authentication", "role": self.server.role, "accepted": valid})
        return paramiko.AUTH_SUCCESSFUL if valid else paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return "publickey"

    def check_channel_request(self, kind, channel_id):
        return paramiko.OPEN_SUCCEEDED if kind == "session" and self.server.role == "target" else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
        if self.server.role == "target" or destination[0] != "127.0.0.1" or destination[1] not in PORTS:
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.destinations[channel_id] = destination
        EVENTS.append({"kind": "direct-tcpip", "role": self.server.role, "port": destination[1]})
        return paramiko.OPEN_SUCCEEDED

    def check_channel_pty_request(self, *args):
        EVENTS.append({"kind": "pty"})
        return True

    def check_channel_exec_request(self, channel, requested):
        def finish():
            time.sleep(0.05)
            channel.sendall(b"127.0.0.1 45000 127.0.0.1 2222\n")
            channel.send_exit_status(0)
            channel.close()
        threading.Thread(target=finish, daemon=True).start()
        return True


class Handler(socketserver.BaseRequestHandler):
    def handle(self):
        transport = paramiko.Transport(self.request)
        transport.add_server_key(self.server.host_key)
        policy = Policy(self.server)
        try:
            transport.start_server(server=policy)
            while transport.is_active():
                channel = transport.accept(1)
                if channel is None:
                    continue
                destination = policy.destinations.get(channel.get_id())
                if destination:
                    def relay(channel=channel, destination=destination):
                        upstream = socket.create_connection(destination, timeout=5)
                        try:
                            while True:
                                ready, _, _ = select.select([channel, upstream], [], [], 1)
                                for source in ready:
                                    data = source.recv(65536)
                                    if not data:
                                        return
                                    (upstream if source is channel else channel).sendall(data)
                        except (OSError, EOFError):
                            pass
                        finally:
                            upstream.close()
                            try:
                                channel.close()
                            except (OSError, EOFError):
                                pass
                    threading.Thread(target=relay, daemon=True).start()
        except (EOFError, OSError, paramiko.SSHException):
            pass
        finally:
            transport.close()


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runner", type=Path, required=True)
    parser.add_argument("--helper", type=Path, default=ROOT / "src-tauri/target/release/suterm.exe")
    args = parser.parse_args()
    run = ROOT / ".local/jump-hosts" / ("native-" + time.strftime("%Y%m%d-%H%M%S"))
    home = run / "home"
    (home / ".ssh").mkdir(parents=True)
    config, known = home / ".ssh/config", home / ".ssh/known_hosts"
    known.write_text("", encoding="utf-8")
    servers = []
    keys = {}
    account = command(["whoami"], text=True).stdout.strip()
    command(["icacls", home / ".ssh", "/inheritance:r", "/grant:r", account + ":(OI)(CI)F", "SYSTEM:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F"])
    for role in ["jump-us", "jump-jp", "target", "replacement"]:
        identity = paramiko.RSAKey.generate(2048)
        path = home / ".ssh" / (role + " key")
        identity.write_private_key_file(str(path))
        command(["icacls", path, "/inheritance:r", "/grant:r", account + ":(F)"])
        keys[role] = path
        server = Server(("127.0.0.1", 0), Handler)
        server.role, server.identity, server.host_key = role if role != "replacement" else "jump-us", identity, paramiko.RSAKey.generate(2048)
        if role == "replacement":
            server.identity = servers[0].identity
        PORTS.add(server.server_address[1])
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
    defaults = ('# Keep defaults and unknown fields unchanged\nHost *\n ServerAliveInterval 15\n'
                f' UserKnownHostsFile "{known.as_posix()}"\n GlobalKnownHostsFile NUL\n'
                ' IdentitiesOnly yes\n IdentityAgent none\n HashKnownHosts no\n UpdateHostKeys no\n')
    config.write_text('# Existing comments\nHost github.com-test\n HostName github.com\n User git\n\n' + defaults, encoding="utf-8")

    def sync(changes, name):
        plan, result = run / (name + ".json"), run / (name + "-result.json")
        plan.write_text(json.dumps({"home": str(home), "config": str(config), "output": str(result), "changes": changes}), encoding="utf-8")
        command([args.runner, "native_jump_sync_fixture", "--ignored", "--nocapture"],
                env=os.environ | {"SUTERM_JUMP_SYNC_PLAN": str(plan)})
        text = config.read_text(encoding="utf-8")
        assert text.endswith(defaults)
        assert "# SuTerm profile:" not in text and "ProxyCommand none" not in text
        return json.loads(result.read_text(encoding="utf-8"))

    def edit(alias, index, route, original=None):
        role = "target" if alias == "vps" else "jump-us" if alias == "transport-us" else alias
        return {"originalAlias": original, "remove": False, "alias": alias, "address": "127.0.0.1",
                "port": servers[index].server_address[1], "user": servers[index].role,
                "identity": str(keys[role]).replace("\\", "/") if original is None else None, "identityIndex": None, "route": route}

    askpass = socket.socket()
    askpass.bind(("127.0.0.1", 0))
    askpass.listen()
    token = "synthetic-jump-trust"
    def trust():
        while True:
            try:
                stream, _ = askpass.accept()
            except OSError:
                return
            with stream:
                request = json.loads(stream.makefile("rb").readline())
                assert request["token"] == token and "authenticity" in request["prompt"].lower()
                EVENTS.append({"kind": "confirmed-trust"})
                stream.sendall(b'{"response":"yes"}\n')
    threading.Thread(target=trust, daemon=True).start()
    environment = os.environ | {"SSH_ASKPASS": str(args.helper), "SSH_ASKPASS_REQUIRE": "force",
        "SUTERM_ASKPASS_MODE": "1", "SUTERM_ASKPASS_ENDPOINT": "127.0.0.1:" + str(askpass.getsockname()[1]), "SUTERM_ASKPASS_TOKEN": token}
    builtin = ROOT / "vendor/openssh-byte-input/ssh.exe"
    system = Path(os.environ["SystemRoot"]) / "System32/OpenSSH/ssh.exe"
    def connect(client, strict=True, pty=False):
        return command([client, "-F", config, "-tt" if pty else "-T", "-o", "BatchMode=yes",
                        "-o", "StrictHostKeyChecking=yes" if strict else "StrictHostKeyChecking=ask", "-o", "UpdateHostKeys=no",
                        "vps", "echo $SSH_CONNECTION"], env=environment, stdin=subprocess.DEVNULL).stdout.strip()
    try:
        sync([edit("jump-us", 0, {"mode": "direct"}), edit("jump-jp", 1, {"mode": "direct"}),
              edit("vps", 2, {"mode": "jump", "chain": ["jump-us"]})], "create")
        # Interactive trust is required before strict noninteractive clients may connect.
        # BatchMode is absent during this explicit synthetic yes-confirmation step.
        command([builtin, "-F", config, "-T", "-o", "StrictHostKeyChecking=ask", "vps", "echo $SSH_CONNECTION"], env=environment, stdin=subprocess.DEVNULL)
        assert sum(e["kind"] == "confirmed-trust" for e in EVENTS) == 2
        assert connect(builtin) == connect(system)
        records = known.read_text(encoding="utf-8")
        for server in [servers[0], servers[2]]:
            assert f'[127.0.0.1]:{server.server_address[1]}' in records
        sync([edit("vps", 2, {"mode": "jump", "chain": ["jump-us", "jump-jp"]}, "vps")], "multihop")
        command([builtin, "-F", config, "-T", "vps", "echo $SSH_CONNECTION"], env=environment, stdin=subprocess.DEVNULL)
        assert connect(builtin, pty=True) == connect(system)
        target_before = config.read_text(encoding="utf-8").split("Host vps\n", 1)[1].split("Host ", 1)[0]
        sync([edit("jump-us", 3, {"mode": "direct"}, "jump-us")], "replace")
        target_after = config.read_text(encoding="utf-8").split("Host vps\n", 1)[1].split("Host ", 1)[0]
        assert target_after == target_before
        command([builtin, "-F", config, "-T", "vps", "echo $SSH_CONNECTION"], env=environment, stdin=subprocess.DEVNULL)
        assert connect(builtin) == connect(system)
        sync([edit("transport-us", 3, {"mode": "direct"}) | {"user": "jump-us", "identity": str(keys["jump-us"]).replace("\\", "/")},
              edit("jump-us", 3, {"mode": "proxy", "command": f'"{system.as_posix()}" -F "{config.as_posix()}" -W %h:%p transport-us'}, "jump-us")], "jump-own-proxy")
        assert connect(builtin) == connect(system)
        assert any(e["kind"] == "pty" for e in EVENTS)
        assert all(e["accepted"] for e in EVENTS if e["kind"] == "authentication")
        print(json.dumps({"passed": True, "singleHop": True, "multiHop": True, "trustBothEndpoints": True, "strictCliParity": True, "replacementKeepsTargetBytes": True, "jumpOwnProxyCommand": True, "evidence": str(run)}))
    finally:
        askpass.close()
        for server in servers:
            server.shutdown()
            server.server_close()
        (run / "events.json").write_text(json.dumps(EVENTS, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
