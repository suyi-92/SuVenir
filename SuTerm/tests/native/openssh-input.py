"""Windows native ConPTY regression for the pinned SuTerm OpenSSH engine.

Requires Windows 10 1809+ and Paramiko. All SSH servers, trust, identities,
configuration and the namedpipe agent belong to this test run.
"""

import argparse
import codecs
import ctypes
from ctypes import wintypes
import hashlib
import json
import logging
import os
from pathlib import Path
import re
import select
import socket
import socketserver
import struct
import subprocess
import threading
import time
import sys

if sys.platform != 'win32':
    raise SystemExit('This regression requires Windows with native ConPTY support.')

import paramiko

PROJECT = Path(__file__).resolve().parents[2]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--engine', type=Path, default=PROJECT / 'vendor' / 'openssh-byte-input' / 'ssh.exe')
parser.add_argument('--output-dir', type=Path, default=PROJECT / '.local' / 'native-results')
args = parser.parse_args()
ENGINE = args.engine.resolve(strict=True)
RUN = args.output_dir.resolve() / ('openssh-' + time.strftime('%Y%m%d-%H%M%S') + '-' + str(os.getpid()))
TEST_HOME = RUN / 'home'
OUTPUT = RUN / 'output'
OUTPUT.mkdir(parents=True)
paramiko_log = logging.getLogger('paramiko')
paramiko_log.addHandler(logging.FileHandler(OUTPUT / 'paramiko.log', encoding='utf-8'))
paramiko_log.propagate = False
SSH_DIRECTORY = TEST_HOME / '.ssh'
SSH_DIRECTORY.mkdir(parents=True)
PASSWORD = 'synthetic-password-\ue100-中文-😀'
KEY_PASSPHRASE = 'synthetic-key-\ue100-中文-😀'
host_key = paramiko.RSAKey.generate(2048)
client_key = paramiko.RSAKey.generate(2048)
jump_key = paramiko.RSAKey.generate(2048)
agent_key = paramiko.RSAKey.generate(2048)
encrypted_key = SSH_DIRECTORY / 'encrypted-rsa'
jump_identity = SSH_DIRECTORY / 'jump-rsa'
agent_public = SSH_DIRECTORY / 'agent-public.pub'
client_key.write_private_key_file(str(encrypted_key), password=KEY_PASSPHRASE)
jump_key.write_private_key_file(str(jump_identity))
agent_public.write_text(f'{agent_key.get_name()} {agent_key.get_base64()} synthetic-agent\n', encoding='utf-8')
stop = threading.Event()
fixture_events = []
event_lock = threading.Lock()


def record(event):
    with event_lock:
        fixture_events.append(event)
        temporary = OUTPUT / 'fixture-events.tmp'
        temporary.write_text(json.dumps(fixture_events, indent=2), encoding='utf-8')
        # Windows readers can briefly deny delete-sharing while checking events.
        # Do not terminate the SSH fixture during that read/replace race.
        for attempt in range(100):
            try:
                temporary.replace(OUTPUT / 'fixture-events.json')
                break
            except PermissionError:
                if attempt == 99:
                    raise
                time.sleep(0.01)


class FixtureAuth(paramiko.ServerInterface):
    def __init__(self, number, role):
        self.number = number
        self.role = role
        self.shell_ready = threading.Event()
        self.destinations = {}

    def check_auth_password(self, username, password):
        accepted = self.role == 'password' and username == 'synthetic-user' and password == PASSWORD
        record({'event': 'authentication', 'method': 'password', 'role': self.role, 'number': self.number, 'accepted': accepted,
                'syntheticUsername': username, 'syntheticPasswordHex': password.encode('utf-8').hex()})
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def check_auth_publickey(self, username, key):
        allowed = [jump_key] if self.role == 'jump' else [client_key, agent_key] if self.role == 'key' else []
        users = {'jump': {'synthetic-jump'}, 'key': {'synthetic-key', 'synthetic-agent'}}
        accepted = username in users.get(self.role, set()) and any(key.asbytes() == candidate.asbytes() for candidate in allowed)
        record({'event': 'authentication', 'method': 'publickey', 'role': self.role, 'number': self.number, 'accepted': accepted})
        return paramiko.AUTH_SUCCESSFUL if accepted else paramiko.AUTH_FAILED

    def get_allowed_auths(self, username):
        return 'password' if self.role == 'password' else 'publickey'

    def check_channel_request(self, kind, channel_id):
        return paramiko.OPEN_SUCCEEDED if kind == 'session' and self.role != 'jump' else paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED

    def check_channel_direct_tcpip_request(self, channel_id, origin, destination):
        if self.role != 'jump' or destination[0] != '127.0.0.1' or destination[1] not in [server.server_address[1] for server in servers if server.role != 'jump']:
            return paramiko.OPEN_FAILED_ADMINISTRATIVELY_PROHIBITED
        self.destinations[channel_id] = destination
        record({'event': 'proxyjump', 'number': self.number, 'destination': destination})
        return paramiko.OPEN_SUCCEEDED

    def check_channel_pty_request(self, channel, term, width, height, pixelwidth, pixelheight, modes):
        record({'event': 'pty', 'number': self.number, 'role': self.role, 'width': width, 'height': height})
        return True

    def check_channel_window_change_request(self, channel, width, height, pixelwidth, pixelheight):
        record({'event': 'resize', 'number': self.number, 'role': self.role, 'width': width, 'height': height})
        return True

    def check_channel_shell_request(self, channel):
        self.shell_ready.set()
        return True


def forward_channel(channel, destination):
    try:
        with socket.create_connection(destination, timeout=10) as target:
            while not stop.is_set() and not channel.closed:
                readable, _, _ = select.select([channel, target], [], [], 0.2)
                for source in readable:
                    data = source.recv(32768)
                    if not data:
                        return
                    (target if source is channel else channel).sendall(data)
    finally:
        try:
            channel.close()
        except (EOFError, OSError):
            # The SSH process can close its transport before the forwarding channel.
            pass


class FixtureConnection(socketserver.BaseRequestHandler):
    def handle(self):
        with event_lock:
            number = sum(event['event'] == 'accepted' for event in fixture_events) + 1
        role = self.server.role
        record({'event': 'accepted', 'number': number, 'role': role, 'peer': self.client_address})
        transport = paramiko.Transport(self.request)
        transport.add_server_key(host_key)
        fixture = FixtureAuth(number, role)
        try:
            transport.start_server(server=fixture)
            if role == 'jump':
                while transport.is_active() and not stop.is_set():
                    channel = transport.accept(timeout=0.3)
                    if channel is not None:
                        destination = fixture.destinations.get(channel.get_id())
                        if destination:
                            threading.Thread(target=forward_channel, args=(channel, destination), daemon=True).start()
                return
            channel = transport.accept(timeout=30)
            if channel is None or not fixture.shell_ready.wait(10):
                return
            record({'event': 'shell', 'number': number, 'role': role})
            channel.settimeout(0.2)
            channel.sendall(f'SYNTHETIC-SHELL-{number}\r\nsynthetic{number}$ '.encode())
            command = ''
            silent_input = False
            decoder = codecs.getincrementaldecoder('utf-8')(errors='replace')
            while not stop.is_set() and transport.is_active() and not channel.closed:
                try:
                    chunk = channel.recv(16384)
                    if not chunk:
                        break
                    record({'event': 'input-bytes', 'number': number, 'role': role, 'hex': chunk.hex()})
                    for character in decoder.decode(chunk):
                        if character in '\r\n':
                            channel.sendall(f'\r\nNATIVE-REPLY-{number} {command}\r\nsynthetic{number}$ '.encode())
                            record({'event': 'command', 'number': number, 'role': role, 'command': command})
                            if command == 'exit':
                                channel.send_exit_status(0)
                                channel.close()
                                break
                            if command == 'ENABLE_MOUSE':
                                channel.sendall(b'\x1b[?1000h\r\nMOUSE-READY\r\n')
                            if command == 'QUERY_CURSOR':
                                silent_input = True
                                channel.sendall(b'\x1b[6n')
                            if command == 'SILENT_INPUT':
                                silent_input = True
                            command = ''
                        elif character in '\x7f\x08':
                            command = command[:-1]
                        elif character == '\x03':
                            command = ''
                            silent_input = False
                            decoder.reset()
                            channel.sendall(f'\x1b[?1000l^C\r\nsynthetic{number}$ '.encode())
                        else:
                            command += character
                            if not silent_input:
                                channel.sendall(character.encode())
                except socket.timeout:
                    pass
        except (paramiko.SSHException, OSError, EOFError) as error:
            record({'event': 'transport-ended', 'number': number, 'role': role, 'error': str(error)})
        finally:
            transport.close()
            record({'event': 'closed', 'number': number, 'role': role})


class FixtureServer(socketserver.ThreadingTCPServer):
    daemon_threads = True
    allow_reuse_address = True


servers = []
for role in ['password', 'key', 'jump']:
    instance = FixtureServer(('127.0.0.1', 0), FixtureConnection)
    instance.role = role
    servers.append(instance)
    threading.Thread(target=instance.serve_forever, daemon=True).start()
server, key_server, jump_server = servers

kernel = ctypes.WinDLL('kernel32', use_last_error=True)
kernel.CreateNamedPipeW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p]
kernel.CreateNamedPipeW.restype = wintypes.HANDLE
kernel.ConnectNamedPipe.argtypes = [wintypes.HANDLE, ctypes.c_void_p]
kernel.ReadFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
kernel.WriteFile.argtypes = [wintypes.HANDLE, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD), ctypes.c_void_p]
kernel.DisconnectNamedPipe.argtypes = [wintypes.HANDLE]
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
agent_path = rf'\\.\pipe\suterm-fixture-agent-{os.getpid()}'


def ssh_string(data):
    return struct.pack('>I', len(data)) + data


def agent_read(handle, count):
    result = bytearray()
    while len(result) < count:
        buffer = ctypes.create_string_buffer(count - len(result))
        received = wintypes.DWORD()
        if not kernel.ReadFile(handle, buffer, len(buffer), ctypes.byref(received), None) or not received.value:
            raise EOFError()
        result.extend(buffer.raw[:received.value])
    return bytes(result)


def serve_agent():
    while not stop.is_set():
        handle = kernel.CreateNamedPipeW(agent_path, 3, 0, 255, 65536, 65536, 0, None)
        if handle == ctypes.c_void_p(-1).value:
            record({'event': 'agent-error', 'error': ctypes.get_last_error()})
            return
        connected = kernel.ConnectNamedPipe(handle, None)
        if not connected and ctypes.get_last_error() != 535:
            kernel.CloseHandle(handle)
            continue
        try:
            while not stop.is_set():
                length = struct.unpack('>I', agent_read(handle, 4))[0]
                if length > 262144:
                    raise ValueError('Agent request exceeds fixture budget')
                request = paramiko.Message(agent_read(handle, length))
                kind = request.get_byte()[0]
                if kind == 11:
                    response = bytes([12]) + struct.pack('>I', 1) + ssh_string(agent_key.asbytes()) + ssh_string(b'SuTerm synthetic agent')
                    record({'event': 'agent-identities'})
                elif kind == 13:
                    requested_key = request.get_binary()
                    payload = request.get_binary()
                    flags = request.get_int()
                    if requested_key != agent_key.asbytes():
                        response = bytes([5])
                    else:
                        algorithm = 'rsa-sha2-512' if flags & 4 else 'rsa-sha2-256' if flags & 2 else 'ssh-rsa'
                        signature = agent_key.sign_ssh_data(payload, algorithm=algorithm).asbytes()
                        response = bytes([14]) + ssh_string(signature)
                        record({'event': 'agent-sign', 'algorithm': algorithm})
                else:
                    response = bytes([5])
                    record({'event': 'agent-request', 'kind': kind})
                framed = struct.pack('>I', len(response)) + response
                sent = wintypes.DWORD()
                if not kernel.WriteFile(handle, framed, len(framed), ctypes.byref(sent), None):
                    break
        except (EOFError, OSError, ValueError) as error:
            record({'event': 'agent-disconnected', 'error': str(error)})
        finally:
            kernel.DisconnectNamedPipe(handle)
            kernel.CloseHandle(handle)


threading.Thread(target=serve_agent, daemon=True).start()
config = RUN / 'ssh_config'
known_hosts = RUN / 'known_hosts'
known_hosts.write_text(''.join(f'[127.0.0.1]:{instance.server_address[1]} {host_key.get_name()} {host_key.get_base64()}\n' for instance in servers), encoding='utf-8')
new_trust = RUN / 'new_known_hosts'
new_trust.write_text('', encoding='utf-8')
includes = SSH_DIRECTORY / 'conf.d'
includes.mkdir()
common = (
    f' UserKnownHostsFile "{known_hosts.as_posix()}"\n'
    ' GlobalKnownHostsFile NUL\n'
    ' KbdInteractiveAuthentication no\n'
)
(includes / 'a.conf').write_text(
    'Host 127.0.0.1 native-password\n HostName 127.0.0.1\n'
    f' Port {server.server_address[1]}\n User synthetic-user\n IdentityAgent none\n'
    ' PubkeyAuthentication no\n PasswordAuthentication yes\n PreferredAuthentications password\n' + common +
    'Host native-untrusted\n HostName 127.0.0.1\n'
    f' Port {server.server_address[1]}\n User synthetic-user\n IdentityAgent none\n'
    ' PubkeyAuthentication no\n PasswordAuthentication yes\n PreferredAuthentications password\n'
    f' UserKnownHostsFile "{new_trust.as_posix()}"\n GlobalKnownHostsFile NUL\n' +
    'Host native-key\n HostName 127.0.0.1\n'
    f' Port {key_server.server_address[1]}\n User synthetic-key\n IdentityAgent none\n'
    f' IdentityFile "{encrypted_key.as_posix()}"\n IdentitiesOnly yes\n'
    ' PreferredAuthentications publickey\n PasswordAuthentication no\n' + common +
    'Host native-agent\n HostName 127.0.0.1\n'
    f' Port {key_server.server_address[1]}\n User synthetic-agent\n'
    ' IdentityAgent SSH_AUTH_SOCK\n'
    f' IdentityFile "{agent_public.as_posix()}"\n IdentitiesOnly yes\n'
    ' PreferredAuthentications publickey\n PasswordAuthentication no\n' + common,
    encoding='utf-8')
(includes / 'b.conf').write_text(
    'Host native-jump\n HostName 127.0.0.1\n'
    f' Port {jump_server.server_address[1]}\n User synthetic-jump\n IdentityAgent none\n'
    f' IdentityFile "{jump_identity.as_posix()}"\n IdentitiesOnly yes\n'
    ' PreferredAuthentications publickey\n PasswordAuthentication no\n' + common +
    'Host native-via-jump\n HostName 127.0.0.1\n'
    f' Port {server.server_address[1]}\n User synthetic-user\n IdentityAgent none\n'
    ' ProxyJump native-jump\n PubkeyAuthentication no\n PreferredAuthentications password\n' + common,
    encoding='utf-8')
include_text = f'Include "{includes.as_posix()}/[ab].conf"\n'
config.write_text(include_text, encoding='utf-8')
identity = subprocess.run(['whoami'], capture_output=True, text=True, check=True).stdout.strip()
for protected in [config, encrypted_key, jump_identity, agent_public, includes / 'a.conf', includes / 'b.conf']:
    subprocess.run(['icacls', str(protected), '/inheritance:r', '/grant:r', f'{identity}:(F)'], capture_output=True, check=True)
(OUTPUT / 'fixtures.json').write_text(json.dumps({
    'password': PASSWORD, 'keyPassphrase': KEY_PASSPHRASE, 'agentPath': agent_path,
    'ports': {instance.role: instance.server_address[1] for instance in servers},
}), encoding='utf-8')
environment = os.environ.copy()
environment['SSH_AUTH_SOCK'] = agent_path
environment.pop('SSH_ASKPASS', None)
environment.pop('SSH_ASKPASS_REQUIRE', None)


class Coord(ctypes.Structure):
    _fields_ = [('X', ctypes.c_short), ('Y', ctypes.c_short)]


class StartupInfo(ctypes.Structure):
    _fields_ = [
        ('cb', wintypes.DWORD), ('lpReserved', wintypes.LPWSTR), ('lpDesktop', wintypes.LPWSTR), ('lpTitle', wintypes.LPWSTR),
        ('dwX', wintypes.DWORD), ('dwY', wintypes.DWORD), ('dwXSize', wintypes.DWORD), ('dwYSize', wintypes.DWORD),
        ('dwXCountChars', wintypes.DWORD), ('dwYCountChars', wintypes.DWORD), ('dwFillAttribute', wintypes.DWORD),
        ('dwFlags', wintypes.DWORD), ('wShowWindow', wintypes.WORD), ('cbReserved2', wintypes.WORD), ('lpReserved2', ctypes.c_void_p),
        ('hStdInput', wintypes.HANDLE), ('hStdOutput', wintypes.HANDLE), ('hStdError', wintypes.HANDLE),
    ]


class StartupInfoEx(ctypes.Structure):
    _fields_ = [('StartupInfo', StartupInfo), ('lpAttributeList', ctypes.c_void_p)]


class ProcessInformation(ctypes.Structure):
    _fields_ = [('hProcess', wintypes.HANDLE), ('hThread', wintypes.HANDLE), ('dwProcessId', wintypes.DWORD), ('dwThreadId', wintypes.DWORD)]


class JobLimits(ctypes.Structure):
    _fields_ = [
        ('PerProcessUserTimeLimit', ctypes.c_longlong), ('PerJobUserTimeLimit', ctypes.c_longlong),
        ('LimitFlags', wintypes.DWORD), ('MinimumWorkingSetSize', ctypes.c_size_t), ('MaximumWorkingSetSize', ctypes.c_size_t),
        ('ActiveProcessLimit', wintypes.DWORD), ('Affinity', ctypes.c_size_t),
        ('PriorityClass', wintypes.DWORD), ('SchedulingClass', wintypes.DWORD),
    ]


class IoCounters(ctypes.Structure):
    _fields_ = [(name, ctypes.c_ulonglong) for name in [
        'ReadOperationCount', 'WriteOperationCount', 'OtherOperationCount',
        'ReadTransferCount', 'WriteTransferCount', 'OtherTransferCount',
    ]]


class ExtendedJobLimits(ctypes.Structure):
    _fields_ = [
        ('BasicLimitInformation', JobLimits), ('IoInfo', IoCounters),
        ('ProcessMemoryLimit', ctypes.c_size_t), ('JobMemoryLimit', ctypes.c_size_t),
        ('PeakProcessMemoryUsed', ctypes.c_size_t), ('PeakJobMemoryUsed', ctypes.c_size_t),
    ]


class JobAccounting(ctypes.Structure):
    _fields_ = [
        ('TotalUserTime', ctypes.c_longlong), ('TotalKernelTime', ctypes.c_longlong),
        ('ThisPeriodTotalUserTime', ctypes.c_longlong), ('ThisPeriodTotalKernelTime', ctypes.c_longlong),
        ('TotalPageFaultCount', wintypes.DWORD), ('TotalProcesses', wintypes.DWORD),
        ('ActiveProcesses', wintypes.DWORD), ('TotalTerminatedProcesses', wintypes.DWORD),
    ]


kernel.CreatePipe.argtypes = [ctypes.POINTER(wintypes.HANDLE), ctypes.POINTER(wintypes.HANDLE), ctypes.c_void_p, wintypes.DWORD]
kernel.CreatePseudoConsole.argtypes = [Coord, wintypes.HANDLE, wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE)]
kernel.CreatePseudoConsole.restype = ctypes.c_long
kernel.InitializeProcThreadAttributeList.argtypes = [ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(ctypes.c_size_t)]
kernel.UpdateProcThreadAttribute.argtypes = [ctypes.c_void_p, wintypes.DWORD, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
kernel.DeleteProcThreadAttributeList.argtypes = [ctypes.c_void_p]
kernel.CreateProcessW.argtypes = [wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL, wintypes.DWORD, ctypes.c_void_p, wintypes.LPCWSTR, ctypes.POINTER(StartupInfo), ctypes.POINTER(ProcessInformation)]
kernel.ResizePseudoConsole.argtypes = [wintypes.HANDLE, Coord]
kernel.ResizePseudoConsole.restype = ctypes.c_long
kernel.ClosePseudoConsole.argtypes = [wintypes.HANDLE]
kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
kernel.GetExitCodeProcess.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD)]
kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
kernel.CreateJobObjectW.restype = wintypes.HANDLE
kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
kernel.QueryInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p]
kernel.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
kernel.ResumeThread.argtypes = [wintypes.HANDLE]
kernel.ResumeThread.restype = wintypes.DWORD


def checked(value):
    if not value:
        raise ctypes.WinError(ctypes.get_last_error())
    return value


def create_pipe():
    readable, writable = wintypes.HANDLE(), wintypes.HANDLE()
    checked(kernel.CreatePipe(ctypes.byref(readable), ctypes.byref(writable), None, 0))
    return readable, writable


def await_value(predicate, description, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(0.02)
    raise AssertionError('Timed out waiting for ' + description)


class ConsoleSession:
    def __init__(self, alias, strict_host_key_checking='yes'):
        self.alias = alias
        self.output = bytearray()
        self.cursor_queries = 0
        self.write_lock = threading.Lock()
        input_read, self.input_write = create_pipe()
        self.output_read, output_write = create_pipe()
        self.console = wintypes.HANDLE()
        result = kernel.CreatePseudoConsole(Coord(160, 40), input_read, output_write, 7, ctypes.byref(self.console))
        kernel.CloseHandle(input_read)
        kernel.CloseHandle(output_write)
        assert result == 0, result
        size = ctypes.c_size_t()
        kernel.InitializeProcThreadAttributeList(None, 1, 0, ctypes.byref(size))
        attributes = ctypes.create_string_buffer(size.value)
        checked(kernel.InitializeProcThreadAttributeList(attributes, 1, 0, ctypes.byref(size)))
        checked(kernel.UpdateProcThreadAttribute(attributes, 0, 0x20016, self.console, ctypes.sizeof(wintypes.HANDLE), None, None))
        startup = StartupInfoEx()
        startup.StartupInfo.cb = ctypes.sizeof(startup)
        startup.StartupInfo.dwFlags = 0x100
        startup.StartupInfo.hStdInput = ctypes.c_void_p(-1).value
        startup.StartupInfo.hStdOutput = ctypes.c_void_p(-1).value
        startup.StartupInfo.hStdError = ctypes.c_void_p(-1).value
        startup.lpAttributeList = ctypes.cast(attributes, ctypes.c_void_p)
        self.process = ProcessInformation()
        self.log = OUTPUT / (alias + '-ssh.log')
        args = [str(ENGINE), '-tt', '-F', str(config), '-v', '-E', str(self.log), '-o', 'StrictHostKeyChecking=' + strict_host_key_checking, alias]
        command = ctypes.create_unicode_buffer(subprocess.list2cmdline(args))
        child_environment = environment | {'SUTERM_BYTE_INPUT': '1'}
        block = ctypes.create_unicode_buffer('\0'.join(f'{name}={value}' for name, value in sorted(child_environment.items())) + '\0\0')
        self.job = checked(kernel.CreateJobObjectW(None, None))
        limits = ExtendedJobLimits()
        limits.BasicLimitInformation.LimitFlags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        checked(kernel.SetInformationJobObject(self.job, 9, ctypes.byref(limits), ctypes.sizeof(limits)))
        launched = False
        try:
            checked(kernel.CreateProcessW(str(ENGINE), command, None, None, False, 0x80000 | 0x400 | 0x4,
                block, str(ENGINE.parent), ctypes.byref(startup.StartupInfo), ctypes.byref(self.process)))
            launched = True
            # Assign the suspended process before it can launch a ProxyJump child.
            checked(kernel.AssignProcessToJobObject(self.job, self.process.hProcess))
            if kernel.ResumeThread(self.process.hThread) == 0xffffffff:
                raise ctypes.WinError(ctypes.get_last_error())
        except Exception:
            if launched:
                kernel.TerminateProcess(self.process.hProcess, 1)
                kernel.WaitForSingleObject(self.process.hProcess, 3000)
                kernel.CloseHandle(self.process.hProcess)
                kernel.CloseHandle(self.process.hThread)
            kernel.CloseHandle(self.job)
            kernel.CloseHandle(self.input_write)
            kernel.ClosePseudoConsole(self.console)
            kernel.CloseHandle(self.output_read)
            raise
        finally:
            kernel.DeleteProcThreadAttributeList(attributes)
        kernel.CloseHandle(self.process.hThread)
        self.reader = threading.Thread(target=self.read_output, daemon=True)
        self.reader.start()

    def write(self, data):
        with self.write_lock:
            sent = wintypes.DWORD()
            checked(kernel.WriteFile(self.input_write, data, len(data), ctypes.byref(sent), None))
            assert sent.value == len(data)

    def text(self, text):
        cursor_report = re.fullmatch(r'\x1b\[[0-9]+;[0-9]+R', text)
        text = text.replace('\ue100', '\ue100\ue100')
        if not cursor_report:
            text = text.replace('\x1b', '\ue100\ue01b')
        self.write(text.encode('utf-8'))

    def binary(self, data, fragment=16384):
        encoded = ''.join('\ue100' + chr(0xe000 + value) for value in data).encode('utf-8')
        for offset in range(0, len(encoded), fragment):
            self.write(encoded[offset:offset + fragment])

    def read_output(self):
        buffer = ctypes.create_string_buffer(8192)
        received = wintypes.DWORD()
        answered_queries = 0
        while kernel.ReadFile(self.output_read, buffer, len(buffer), ctypes.byref(received), None) and received.value:
            self.output.extend(buffer.raw[:received.value])
            queries = bytes(self.output).count(b'\x1b[6n')
            self.cursor_queries = queries
            if queries > answered_queries:
                for _ in range(queries - answered_queries):
                    self.text('\x1b[1;1R')
                answered_queries = queries

    def wait_output(self, marker, timeout=20):
        await_value(lambda: marker in self.output, self.alias + ' output ' + repr(marker), timeout)

    def resize(self, cols, rows):
        assert kernel.ResizePseudoConsole(self.console, Coord(cols, rows)) == 0

    def close(self, expected_exit_code=0):
        try:
            self.write(b'\x03')
            self.text('exit\r')
        except OSError:
            pass
        normal = kernel.WaitForSingleObject(self.process.hProcess, 5000) == 0
        if not normal:
            kernel.TerminateJobObject(self.job, 1)
            kernel.WaitForSingleObject(self.process.hProcess, 3000)
        kernel.CloseHandle(self.input_write)
        kernel.ClosePseudoConsole(self.console)
        self.reader.join(2)
        kernel.CloseHandle(self.output_read)
        exit_code = wintypes.DWORD()
        kernel.GetExitCodeProcess(self.process.hProcess, ctypes.byref(exit_code))
        kernel.CloseHandle(self.process.hProcess)
        deadline = time.monotonic() + 5
        accounting = JobAccounting()
        while time.monotonic() < deadline:
            checked(kernel.QueryInformationJobObject(self.job, 1, ctypes.byref(accounting), ctypes.sizeof(accounting), None))
            if accounting.ActiveProcesses == 0:
                break
            time.sleep(0.02)
        kernel.CloseHandle(self.job)
        (OUTPUT / (self.alias + '-console.log')).write_bytes(self.output)
        return {'normalExit': normal, 'exitCode': exit_code.value, 'expectedExitCode': expected_exit_code,
                'activeJobProcessesAfterExit': accounting.ActiveProcesses}


def remote_bytes(number):
    return bytes.fromhex(''.join(event['hex'] for event in fixture_events if event['event'] == 'input-bytes' and event['number'] == number))


def current_shell(role, after):
    return next((event['number'] for event in reversed(fixture_events) if event['event'] == 'shell' and event['role'] == role and event['number'] > after), None)


def query_remote_cursor(session, number, cols, rows):
    before = len(remote_bytes(number))
    frontend_queries = session.cursor_queries
    session.text('QUERY_CURSOR\r')
    reply = await_value(lambda: re.fullmatch(rb'QUERY_CURSOR\r\x1b\[([0-9]+);([0-9]+)R',
                                           remote_bytes(number)[before:]),
                        'remote cursor query receives exactly one complete CPR', timeout=5)
    time.sleep(0.05)
    assert remote_bytes(number)[before:] == reply.group(0)
    assert 1 <= int(reply.group(1)) <= rows and 1 <= int(reply.group(2)) <= cols
    assert session.cursor_queries == frontend_queries
    session.text('\x03')
    await_value(lambda: remote_bytes(number).endswith(b'\x03'), 'cursor query input reset')
    return {'frontendQueriesBefore': frontend_queries, 'frontendQueriesAfter': session.cursor_queries,
            'cols': cols, 'rows': rows, 'remoteReplyHex': reply.group(0).removeprefix(b'QUERY_CURSOR\r').hex()}


result = {'scope': 'Pinned OpenSSH engine through native ConPTY with -F synthetic config, isolated namedpipe agent and loopback-only fixtures', 'cases': [], 'sessions': []}
result['engineSha256'] = hashlib.sha256(ENGINE.read_bytes()).hexdigest()
sessions = []
try:
    first = ConsoleSession('native-password')
    sessions.append(first)
    first.wait_output(b'password:')
    first.text(PASSWORD + '\ue100\b😀\bX\b\r')
    number = await_value(lambda: current_shell('password', 0), 'password authentication containing PUA/Chinese/emoji')
    first.wait_output(f'SYNTHETIC-SHELL-{number}'.encode())
    assert first.cursor_queries == 1
    result['startupCursorQueries'] = first.cursor_queries
    result['cases'].append('Password authentication preserves U+E100, Chinese and emoji and removes whole characters with Backspace')
    text = 'TEXT_中文_😀_\ue000_\ue0ff_\ue100_\ue100\ue100_END'
    first.text(text + '\r')
    await_value(lambda: any(event['event'] == 'command' and event['number'] == number and event['command'] == text for event in fixture_events), 'original Unicode and PUA text')
    result['cases'].append('Chinese/emoji/PUA original text reaches the remote shell unchanged')
    reports = '\x1b[?1;2c\x1b[>0;10;1c\x1b]10;rgb:ffff/ffff/ffff\x1b\\'
    first.text('SILENT_INPUT\r')
    await_value(lambda: remote_bytes(number).endswith(b'SILENT_INPUT\r'), 'silent terminal report capture')
    before_reports = len(remote_bytes(number))
    first.text(reports)
    await_value(lambda: remote_bytes(number)[before_reports:] == reports.encode('utf-8'),
                'text terminal reports retain every escape byte', timeout=5)
    first.text('\x03')
    await_value(lambda: remote_bytes(number).endswith(b'\x03'), 'report test input reset')
    result['cases'].append('DA and OSC text replies reach the remote PTY byte-for-byte without ConPTY key parsing')
    terminal_keys = '\x1b\x1b[A\x1b[D\x1b[200~PASTE_中文_😀\ue100\x1b[201~'
    first.text('SILENT_INPUT\r')
    await_value(lambda: remote_bytes(number).endswith(b'SILENT_INPUT\r'), 'silent terminal key capture')
    before_keys = len(remote_bytes(number))
    first.text(terminal_keys)
    await_value(lambda: remote_bytes(number)[before_keys:] == terminal_keys.encode('utf-8'),
                'arrow keys and bracketed paste retain every escape byte', timeout=5)
    first.text('\x03')
    await_value(lambda: remote_bytes(number).endswith(b'\x03'), 'key test input reset')
    result['remoteCursorReports'] = [query_remote_cursor(first, number, 160, 40)]
    result['cases'].append('Arrow keys, bracketed paste, Unicode and remote DSR/CPR preserve their protocol bytes after startup')
    first.binary(bytes.fromhex('1b5b4d2089241b5b4d238924'), fragment=1)
    await_value(lambda: bytes.fromhex('1b5b4d2089241b5b4d238924') in remote_bytes(number), 'high coordinate legacy mouse bytes')
    first.binary(bytes(range(256)))
    await_value(lambda: bytes(range(256)) in remote_bytes(number), 'all 256 raw byte values')
    first.text('\x03')
    result['cases'].append('High-coordinate legacy mouse reports and every raw byte 0..255 survive ConPTY including one-byte transport fragmentation')
    first.resize(91, 33)
    await_value(lambda: any(event['event'] == 'resize' and event['number'] == number and event['width'] == 91 and event['height'] == 33 for event in fixture_events), 'real remote window_change')
    result['remoteCursorReports'].append(query_remote_cursor(first, number, 91, 33))
    result['cases'].append('Native ConPTY resize produces a real remote window_change with 91x33 dimensions')
    result['sessions'].append(first.close())
    sessions.remove(first)
    reconnect = ConsoleSession('native-password')
    sessions.append(reconnect)
    reconnect.wait_output(b'password:')
    reconnect.text(PASSWORD + '\r')
    second_number = await_value(lambda: current_shell('password', number), 'replacement authenticated shell')
    reconnect.wait_output(f'SYNTHETIC-SHELL-{second_number}'.encode())
    paste = 'PASTE_AFTER_RECONNECT_中文_\ue100'
    reconnect.text(paste)
    reconnect.text('_KEY_AFTER\r')
    await_value(lambda: any(event['event'] == 'command' and event['number'] == second_number and event['command'] == paste + '_KEY_AFTER' for event in fixture_events), 'reconnect paste and later key order')
    result['cases'].append('Replacement authenticated shell accepts an immediate paste and following keyboard text in order')
    encrypted = ConsoleSession('native-key')
    sessions.append(encrypted)
    encrypted.wait_output(b'Enter passphrase for key')
    encrypted.text(KEY_PASSPHRASE + '\ue100\b😀\bX\b\r')
    key_number = await_value(lambda: current_shell('key', 0), 'encrypted private key authentication')
    encrypted.wait_output(f'SYNTHETIC-SHELL-{key_number}'.encode())
    result['cases'].append('Encrypted RSA private-key passphrase preserves U+E100, Chinese and emoji with whole-character Backspace')
    agent = ConsoleSession('native-agent')
    sessions.append(agent)
    agent_number = await_value(lambda: current_shell('key', key_number), 'isolated namedpipe agent authentication')
    agent.wait_output(f'SYNTHETIC-SHELL-{agent_number}'.encode())
    await_value(lambda: any(event['event'] == 'agent-sign' for event in fixture_events), 'synthetic agent signature')
    result['cases'].append('Temporary namedpipe SSH agent supplies an identity and signs a real public-key authentication')
    jump = ConsoleSession('native-via-jump')
    sessions.append(jump)
    jump.wait_output(b'password:')
    jump.text(PASSWORD + '\r')
    jump_number = await_value(lambda: current_shell('password', second_number), 'ProxyJump authenticated target shell')
    jump.wait_output(f'SYNTHETIC-SHELL-{jump_number}'.encode())
    jump.text(text + '\r')
    await_value(lambda: any(event['event'] == 'proxyjump' for event in fixture_events), 'real direct-tcpip forwarding')
    await_value(lambda: any(event['event'] == 'command' and event['number'] == jump_number and event['command'] == text for event in fixture_events), 'ProxyJump original Unicode data')
    result['cases'].append('Bracket Include config aliases and ProxyJump preserve Unicode/PUA across a real forwarding channel')
    cancelled = ConsoleSession('native-password')
    sessions.append(cancelled)
    cancelled.wait_output(b'password:')
    cancelled.text('\x03')
    assert kernel.WaitForSingleObject(cancelled.process.hProcess, 5000) == 0
    result['sessions'].append(cancelled.close(expected_exit_code=255))
    sessions.remove(cancelled)
    result['cases'].append('Ctrl+C at the private authentication prompt exits and releases the owned process')
    trusted = ConsoleSession('native-untrusted', strict_host_key_checking='ask')
    sessions.append(trusted)
    trusted.wait_output(b'Are you sure you want to continue connecting')
    trusted.text('yess\b\r')
    trusted.wait_output(b'password:')
    assert bytes(trusted.output).count(b'yes') >= 2
    result['trustConfirmationOutputHex'] = bytes(trusted.output).hex()
    trusted.text(PASSWORD + '\r')
    trusted_number = await_value(lambda: current_shell('password', jump_number), 'synthetic trust and password authentication')
    trusted.wait_output(f'SYNTHETIC-SHELL-{trusted_number}'.encode())
    assert host_key.get_base64() in new_trust.read_text(encoding='utf-8')
    result['cases'].append('Echo-on trust confirmation supports Backspace, writes only the empty synthetic known_hosts fixture and continues into password authentication')
    result['passed'] = True
except Exception as error:
    result['passed'] = False
    result['error'] = repr(error)
finally:
    for session in sessions:
        try:
            result['sessions'].append(session.close())
        except Exception as error:
            result['sessions'].append({'error': repr(error)})
    if any(not session.get('normalExit') or session.get('exitCode') != session.get('expectedExitCode') or session.get('activeJobProcessesAfterExit') != 0 for session in result['sessions']):
        result['passed'] = False
    stop.set()
    for instance in servers:
        instance.shutdown()
        instance.server_close()
    result['fixtureEvents'] = fixture_events
    (OUTPUT / 'sidecar-results.json').write_text(json.dumps(result, indent=2), encoding='utf-8')
    print(json.dumps({key: result.get(key) for key in ['passed', 'engineSha256', 'cases', 'sessions', 'error']}, ensure_ascii=False), flush=True)
raise SystemExit(0 if result['passed'] else 1)
