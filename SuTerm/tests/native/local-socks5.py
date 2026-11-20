"""Run shared SSH/SFTP direct and SOCKS5 routes with ephemeral loopback listeners."""

import concurrent.futures
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import threading

import paramiko


ROOT = Path(__file__).resolve().parents[2]
RUN = ROOT / ".local" / "host-local-proxy" / "shared-fixture"


def listener():
    server = socket.socket()
    server.bind(("127.0.0.1", 0))
    server.listen()
    return server


def read_exact(stream, length):
    data = bytearray()
    while len(data) < length:
        chunk = stream.recv(length - len(data))
        if not chunk:
            raise EOFError("fixture socket closed")
        data.extend(chunk)
    return data


def relay(source, destination):
    try:
        while data := source.recv(65536):
            destination.sendall(data)
    except OSError:
        pass
    finally:
        try:
            destination.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def serve_proxy(client, target):
    with client:
        assert read_exact(client, 3) == b"\x05\x01\x00"
        client.sendall(b"\x05\x00")
        assert read_exact(client, 10) == b"\x05\x01\x00\x01\x7f\x00\x00\x01" + struct.pack(
            "!H", target[1]
        )
        with socket.create_connection(target) as upstream:
            client.sendall(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
            with concurrent.futures.ThreadPoolExecutor(max_workers=1) as forwarding:
                outbound = forwarding.submit(relay, client, upstream)
                relay(upstream, client)
                outbound.result()


class FixtureServer(paramiko.ServerInterface):
    def check_auth_none(self, username):
        assert username == "proxy-fixture"
        return paramiko.AUTH_SUCCESSFUL

    def check_channel_request(self, kind, channel_id):
        assert kind == "session"
        return paramiko.OPEN_SUCCEEDED

    def check_channel_pty_request(self, channel, *size):
        return True

    def check_channel_shell_request(self, channel):
        channel.sendall(b"proxy-terminal")
        return True


def serve_ssh(client, key, stop):
    with client, paramiko.Transport(client) as transport:
        transport.add_server_key(key)
        transport.set_subsystem_handler("sftp", paramiko.SFTPServer)
        transport.start_server(server=FixtureServer())
        channels = []
        while not stop.is_set() and transport.is_active():
            channel = transport.accept(timeout=0.2)
            if channel is not None:
                channels.append(channel)


def helper_for(port):
    # The release helper always uses 7890. Compile its same code with a fixture
    # entry point so the test can use an ephemeral SOCKS5 port without touching 7890.
    source = RUN / "helper.rs"
    proxy_source = ROOT / "src-tauri" / "src" / "ssh_local_proxy.rs"
    source.write_text(
        f'''#![windows_subsystem = "windows"]
mod tool_jobs {{
    pub mod process {{
        pub struct PinnedExecutable;
        impl PinnedExecutable {{
            pub fn open(_: &std::path::Path) -> std::io::Result<Self> {{ Ok(Self) }}
        }}
    }}
}}
mod proxy {{
    include!(r#"{proxy_source}"#);
    pub fn run() -> i32 {{ helper_mode_at(SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), {port})).unwrap_or(2) }}
}}
fn main() {{ std::process::exit(proxy::run()); }}
''',
        encoding="utf-8",
    )
    helper = RUN / "SuTerm %h # 中文" / "Su Term.exe"
    helper.parent.mkdir(exist_ok=True)
    subprocess.run(
        ["rustc", "--edition", "2021", "-A", "dead_code", source, "-o", helper],
        check=True,
    )
    return helper


def main():
    RUN.mkdir(parents=True, exist_ok=True)
    with listener() as ssh, listener() as proxy:
        helper = helper_for(proxy.getsockname()[1])
        target = ssh.getsockname()
        key = paramiko.RSAKey.generate(2048)
        config = RUN / "ssh-config"
        known_hosts = RUN / "known-hosts"
        plan = RUN / "plan.json"
        config.write_text(
            "Host proxy-fixture\n ProxyCommand suterm-missing-fixture-proxy %h %p\n"
            "Host jump-fixture\n ProxyJump fixture-bastion\n"
            f"Host proxy-fixture jump-fixture\n HostName {target[0]}\n Port {target[1]}\n"
            " User proxy-fixture\n IdentityFile none\n"
            "Host fixture-bastion\n HostName 127.0.0.1\n Port 1\n",
            encoding="utf-8",
        )
        known_hosts.write_text(
            f"[{target[0]}]:{target[1]} {key.get_name()} {key.get_base64()}\n",
            encoding="utf-8",
        )
        plan.write_text(
            json.dumps({
                "host": {
                    "id": "proxy-fixture", "sshAlias": "proxy-fixture", "address": "127.0.0.2",
                    "port": 1, "user": "not-the-config-user", "useLocalProxy": True,
                },
                "config": str(config),
                "knownHosts": str(known_hosts),
            }),
            encoding="utf-8",
        )
        stop = threading.Event()
        ssh.settimeout(0.2)
        proxy.settimeout(0.2)

        def accept(server):
            while not stop.is_set():
                try:
                    return server.accept()[0]
                except TimeoutError:
                    pass
            raise RuntimeError("expected fixture connection never arrived")

        with concurrent.futures.ThreadPoolExecutor(max_workers=4) as executor:
            ssh_work = [executor.submit(lambda: serve_ssh(accept(ssh), key, stop)) for _ in range(3)]
            proxy_work = executor.submit(lambda: serve_proxy(accept(proxy), target))
            try:
                subprocess.run(
                    ["cargo", "test", "--manifest-path", "src-tauri/Cargo.toml", "--lib",
                     "shared_ssh_routes_keep_alias_resolution_and_isolate_transports", "--", "--ignored", "--nocapture"],
                    cwd=ROOT, timeout=210, check=True,
                    env=os.environ | {
                        "SUTERM_LOCAL_PROXY_FIXTURE": str(plan), "SUTERM_NATIVE_HELPER": str(helper),
                        "SUTERM_SSH_CONFIG": str(config),
                    },
                )
                proxy_work.result(timeout=5)
                for work in ssh_work:
                    work.result(timeout=5)
            finally:
                stop.set()


if __name__ == "__main__":
    main()
