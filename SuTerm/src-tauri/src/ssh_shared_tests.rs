use super::*;
use std::{io::{Read, Write}, sync::mpsc, time::{Duration, Instant}};

#[test]
fn output_sources_preserve_stream_offsets_and_interleaved_local_tails() {
    let mut sources = OutputSources::default();
    sources.record("0\t6\t1", true).unwrap();
    sources.record("6\t9\t1", true).unwrap();
    assert_eq!(sources.spans.len(), 1);
    assert!(sources.take(10).unwrap().is_none());
    assert_eq!(sources.consumed, 0);
    sources.record("9\t17\t0", true).unwrap();
    sources.record("17\t23\t1", true).unwrap();
    assert_eq!(sources.take(12).unwrap().unwrap(), [(9, "localCommand"), (3, "remote")]);
    assert_eq!(sources.take(11).unwrap().unwrap(), [(5, "remote"), (6, "localCommand")]);
    assert!(sources.spans.is_empty());
    assert_eq!(sources.watermark, sources.consumed);
    for invalid in ["0\t24\t0", "23\t23\t0", "23\t24\t2", "23\t24\t0\textra"] {
        assert!(sources.record(invalid, true).is_err(), "{invalid}");
        assert_eq!(sources.watermark, 23);
    }
}

#[test]
fn output_source_budgets_are_bounded_and_remote_tools_keep_no_queue() {
    let mut sources = OutputSources::default();
    assert!(sources.record("0\t4194305\t0", true).is_err());
    assert_eq!(sources.watermark, 0);
    for offset in 0..1024 {
        sources.record(&format!("{offset}\t{}\t{}", offset + 1, offset % 2), true).unwrap();
    }
    assert!(sources.record("1024\t1025\t0", true).is_err());
    assert_eq!(sources.watermark, 1024);
    assert_eq!(sources.take(1024).unwrap().unwrap().len(), 1024);
    assert!(sources.spans.is_empty());
    let mut tools = OutputSources::default();
    for offset in 0..2000u64 {
        let start = offset * 16384;
        tools.record(&format!("{start}\t{}\t0", start + 16384), false).unwrap();
    }
    assert!(tools.spans.is_empty());
    assert_eq!(tools.watermark, 2000 * 16384);
}

#[test]
fn output_source_failure_precedes_exit_and_normal_eof_keeps_pending_events() {
    let exit = || BrokerEvent { op: 103, value: 0, text: "channel-closed".into() };
    let mut failed = ChannelState {
        output_source_error: Some("SSH 输出来源水位不连续".into()), closed: true,
        events: VecDeque::from([exit()]), ..Default::default()
    };
    assert!(failed.next_event().unwrap_err().contains("水位不连续"));
    assert!(failed.check_output_source().is_err());
    assert_eq!(failed.events.len(), 1);
    let mut sibling = ChannelState { events: VecDeque::from([exit()]), error: Some("transport closed".into()), closed: true, ..Default::default() };
    assert!(sibling.check_output_source().is_ok());
    assert_eq!(sibling.next_event().unwrap().unwrap().op, 103);
    assert_eq!(sibling.next_event().unwrap_err(), "transport closed");
}

#[test]
fn security_context_cache_matches_uncached_digest_and_invalidates_on_every_mutation() {
    let dir = tempfile::tempdir().unwrap();
    let helper = dir.path().join("helper.exe");
    std::fs::write(&helper, b"MZ-test-helper").unwrap();
    let cache_dir = dir.path().join("runtime-cache");
    let runtime_bundle = ssh::engine::prepare_shared_in(Some(&cache_dir), &helper).unwrap();

    let identity_file = dir.path().join("id_ed25519");
    std::fs::write(&identity_file, b"PRIVATE_KEY_V1").unwrap();
    let config_file = dir.path().join("ssh_config");
    std::fs::write(&config_file, b"Host demo\n  HostName 127.0.0.1\n").unwrap();

    let transport = Transport {
        id: "ctx-cache-test".into(),
        epoch: "1".into(),
        capability: "cap".into(),
        source_capability: "src-cap".into(),
        source_state: Mutex::default(),
        target: "tester@127.0.0.1:22".into(),
        endpoint: "tester@127.0.0.1:22".into(),
        process: Mutex::new(None),
        pid: 4242,
        controller: Mutex::new(Controller { writer: None, sequence: 0 }),
        users: Mutex::default(),
        prompt: Mutex::new(None),
        prompt_ready: Condvar::new(),
        password_auth: Mutex::new(PasswordAuth {
            endpoint: None,
            attempt: 0,
            checked_vault: false,
            submission: None,
            accepted: None,
        }),
        alive: AtomicBool::new(true),
        closing: AtomicBool::new(false),
        connected: AtomicBool::new(true),
        authenticated: AtomicBool::new(false),
        suspect_since: Mutex::new(None),
        next_channel: AtomicU32::new(1),
        diagnostics: Mutex::default(),
        security_sources: Mutex::default(),
        scoped_revision: Some("rev-1".into()),
        effective_config: Mutex::default(),
        proxy_configs: Mutex::default(),
        security_context_generation: AtomicU64::new(0),
        cached_security_context: Mutex::new(None),
        local_proxy: None, batch_probe:false,
        direct_route: false,
        runtime_bundle,
    };

    let ctx0 = transport.security_context();
    assert!(!ctx0.is_empty());
    assert_eq!(ctx0, transport.compute_security_context());
    assert_eq!(transport.cached_security_context.lock().unwrap().as_ref().unwrap().0, 0);
    assert_eq!(transport.security_context(), ctx0);

    // 1) apply_source (config + identity) invalidates and matches uncached digest
    let cfg_digest = source_digest(&config_file, true).unwrap();
    transport
        .apply_source(109, 0, &format!("{cfg_digest}\t{}", config_file.display()))
        .unwrap();
    let ctx1 = transport.security_context();
    assert_ne!(ctx1, ctx0);
    assert_eq!(ctx1, transport.compute_security_context());

    transport
        .apply_source(108, 0, &identity_file.display().to_string())
        .unwrap();
    let ctx2 = transport.security_context();
    assert_ne!(ctx2, ctx1);
    assert_eq!(ctx2, transport.compute_security_context());

    // Pre-auth mutable source refresh (op 108, value 1) invalidates cache
    std::fs::write(&identity_file, b"PRIVATE_KEY_V2").unwrap();
    transport
        .apply_source(108, 1, &identity_file.display().to_string())
        .unwrap();
    let ctx3 = transport.security_context();
    assert_ne!(ctx3, ctx2);
    assert_eq!(ctx3, transport.compute_security_context());

    // 2) proxy_scope invalidates cache
    transport.proxy_scope("jump-hop-1");
    let ctx4 = transport.security_context();
    assert_ne!(ctx4, ctx3);
    assert_eq!(ctx4, transport.compute_security_context());

    // 3) effective_config update (op 107) invalidates cache
    transport
        .effective_config
        .lock()
        .unwrap()
        .entry("hostname".into())
        .or_default()
        .push("10.0.0.8".into());
    transport.invalidate_security_context();
    let ctx5 = transport.security_context();
    assert_ne!(ctx5, ctx4);
    assert_eq!(ctx5, transport.compute_security_context());

    // 4) proxy_configs update (op 116) invalidates cache
    transport
        .proxy_configs
        .lock()
        .unwrap()
        .push("hop1\thostname=10.0.0.1".into());
    transport.invalidate_security_context();
    let ctx6 = transport.security_context();
    assert_ne!(ctx6, ctx5);
    assert_eq!(ctx6, transport.compute_security_context());
}

#[test]
fn keepalive_suspect_threshold_ignores_initial_inflight_probe_and_grants_full_grace() {
    let t0 = Instant::now();
    let mut suspect = None;

    // Probe #1 just sent (keep_alive_timeouts == 1) is normal on an idle link.
    update_suspect_since(&mut suspect, 0, t0);
    assert!(suspect.is_none());
    update_suspect_since(&mut suspect, 1, t0 + Duration::from_secs(15));
    assert!(suspect.is_none(), "in-flight probe #1 must not start suspect grace");

    // Probe #1 missed for a full ServerAliveInterval -> probe #2 sent (value == 2).
    let entered = t0 + Duration::from_secs(30);
    update_suspect_since(&mut suspect, 2, entered);
    assert_eq!(suspect, Some(entered));
    assert_eq!(suspect_grace_remaining_ms(suspect, entered), Some(SUSPECT_GRACE_MS));
    assert_eq!(
        suspect_grace_remaining_ms(suspect, entered + Duration::from_secs(30)),
        Some(SUSPECT_GRACE_MS - 30_000)
    );
    assert!(!is_suspect_expired(suspect, entered + Duration::from_secs(59)));

    // Subsequent missed probes preserve the original suspect start timestamp.
    update_suspect_since(&mut suspect, 3, entered + Duration::from_secs(15));
    assert_eq!(suspect, Some(entered));
    assert!(is_suspect_expired(suspect, entered + Duration::from_millis(SUSPECT_GRACE_MS)));

    // Any server traffic resets keep_alive_timeouts to 0 and clears suspect immediately.
    update_suspect_since(&mut suspect, 0, entered + Duration::from_secs(20));
    assert!(suspect.is_none());
    assert!(!is_suspect_expired(suspect, entered + Duration::from_secs(90)));
}

#[test]
fn expire_suspect_transport_rechecks_live_suspect_state_before_stopping() {
    let dir = tempfile::tempdir().unwrap();
    let helper = dir.path().join("helper.exe");
    std::fs::write(&helper, b"MZ-test-helper").unwrap();
    let cache_dir = dir.path().join("runtime-cache");
    let runtime_bundle = ssh::engine::prepare_shared_in(Some(&cache_dir), &helper).unwrap();
    let id = "suspect-recheck-test";
    let epoch = "suspect-recheck-epoch-1";
    let pool_key = format!("test-key-{epoch}");
    let transport = Arc::new(Transport {
        id: id.into(),
        epoch: epoch.into(),
        capability: "cap".into(),
        source_capability: "src-cap".into(),
        source_state: Mutex::default(),
        target: "tester@127.0.0.1:22".into(),
        endpoint: "tester@127.0.0.1:22".into(),
        process: Mutex::new(None),
        pid: 4243,
        controller: Mutex::new(Controller { writer: None, sequence: 0 }),
        users: Mutex::default(),
        prompt: Mutex::new(None),
        prompt_ready: Condvar::new(),
        password_auth: Mutex::new(PasswordAuth::default()),
        alive: AtomicBool::new(true),
        closing: AtomicBool::new(false),
        connected: AtomicBool::new(true),
        authenticated: AtomicBool::new(true),
        suspect_since: Mutex::new(None),
        next_channel: AtomicU32::new(1),
        diagnostics: Mutex::default(),
        security_sources: Mutex::default(),
        scoped_revision: None,
        effective_config: Mutex::default(),
        proxy_configs: Mutex::default(),
        security_context_generation: AtomicU64::new(0),
        cached_security_context: Mutex::new(None),
        local_proxy: None, batch_probe:false,
        direct_route: false,
        runtime_bundle,
    });
    pool().lock().unwrap().insert(pool_key.clone(), Arc::downgrade(&transport));

    // 1) Recovered/healthy transport must never be stopped by a delayed expire call.
    assert!(!expire_suspect_transport(id, epoch));
    assert!(transport.alive.load(Ordering::Acquire));

    // 2) Suspect transport still inside its grace window must remain alive.
    *transport.suspect_since.lock().unwrap() = Some(Instant::now());
    assert!(!expire_suspect_transport(id, epoch));
    assert!(transport.alive.load(Ordering::Acquire));

    // 3) Suspect transport whose grace has genuinely elapsed is stopped.
    *transport.suspect_since.lock().unwrap() =
        Instant::now().checked_sub(Duration::from_millis(SUSPECT_GRACE_MS + 1_000));
    assert!(expire_suspect_transport(id, epoch));
    assert!(!transport.alive.load(Ordering::Acquire));

    pool().lock().unwrap().remove(&pool_key);
}

fn event(channel: &Arc<SharedChannel>, wanted: u32) -> BrokerEvent {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(event) = channel.event().unwrap() {
            assert_ne!(event.op, 105, "channel request rejected: {}", event.text);
            if event.op == wanted { return event; }
        }
        assert!(Instant::now() < deadline, "channel event {wanted} timed out");
        thread::sleep(Duration::from_millis(10));
    }
}
#[track_caller]
fn read_bytes(file: &File, length: usize, channel: &Arc<SharedChannel>) -> Vec<u8> {
    let mut reader = file.try_clone().unwrap();
    let (sender, receiver) = mpsc::channel();
    let worker = thread::spawn(move || {
        let mut bytes = vec![0; length];
        let result = reader.read_exact(&mut bytes);
        if let Err(error) = &result { eprintln!("raw read {length} failed with {error}, initial bytes {:?}", &bytes[..bytes.len().min(64)]); }
        let result = result.map(|_| bytes);
        let _ = sender.send(result);
    });
    let result = receiver.recv_timeout(Duration::from_secs(10));
    if result.is_err() {
        let state = channel.state.lock().unwrap();
        eprintln!("raw timeout channel {}, output watermarks {:?}, events {:?}, source error {:?}", channel.consumer,
            state.output_sources.each_ref().map(|source| source.watermark), state.events, state.output_source_error);
        drop(state);
        channel.close();
    }
    worker.join().unwrap();
    result.expect("raw channel read timed out").unwrap()
}

#[test]
#[ignore = "Requires the task-owned real Windows OpenSSH/sshd fixture and Python"]
fn shared_native_output_sources_cover_local_lookalike_backpressure_and_tmux_header() {
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap()).join("output-source-regression");
    std::fs::create_dir_all(&run).unwrap();
    let script = run.join("local-command.py");
    std::fs::write(&script, r#"import os, subprocess, sys, time
if len(sys.argv) > 1:
    time.sleep(2)
    os.write(1, b'LOCAL_LATE_OUT')
    os.write(2, b'LOCAL_LATE_ERR')
else:
    sys.stdout.buffer.write(b'\x1bP1000p%begin 1 1 1\nLOCAL_LOOKALIKE\x1b\\' + bytes(range(256)) * 4096 + b'LOCAL_PARENT_END')
    sys.stdout.buffer.flush()
    sys.stderr.buffer.write(bytes(reversed(range(256))) * 2048 + b'LOCAL_PARENT_ERR')
    sys.stderr.buffer.flush()
    subprocess.Popen([sys.executable, __file__, 'child'], stdin=sys.stdin, stdout=sys.stdout, stderr=sys.stderr, close_fds=False, creationflags=subprocess.CREATE_NO_WINDOW)
"#).unwrap();
    let config = run.join("config");
    let identity = plan["identity"].as_str().unwrap().replace('\\', "/");
    let local_command = format!("python.exe \"{}\"", script.to_string_lossy().replace('\\', "/"));
    std::fs::write(&config, format!("Host output-source-regression\n HostName 127.0.0.1\n Port {}\n User {}\n IdentityFile \"{identity}\"\n IdentitiesOnly yes\n PermitLocalCommand yes\n LocalCommand {local_command}\n", plan["host"]["port"].as_u64().unwrap(), plan["host"]["user"].as_str().unwrap())).unwrap();
    let mut host = plan["host"].clone();
    host["id"] = "output-source-regression".into();
    host["auth"] = "default".into();
    host["keyPath"] = serde_json::Value::Null;
    host["sshAlias"] = "output-source-regression".into();
    let host: SshHost = serde_json::from_value(host).unwrap();
    let files = crate::tool_jobs::ConnectionFiles {
        config, known_hosts: Some(std::path::PathBuf::from(plan["environment"]["SUTERM_SSH_KNOWN_HOSTS"].as_str().unwrap())), fail_after_spawn: false,
    };
    let sibling = open(&host, None, None, Some(&files), "output-source-sibling", 2,
        "python3 -u -c 'import os;exec(\"while True:\\n d=os.read(0,65536)\\n if not d:break\\n os.write(1,d)\")'", 2, 0, || false).unwrap();
    event(&sibling.channel, 102);
    let socket = format!("suterm-origin-{}", std::process::id());
    let mut terminal = open(&host, None, None, Some(&files), "output-source-terminal", 1,
        &format!("exec tmux -L {socket} -u -CC new-session -s origin 'sleep 30'"), 1, (80 << 16) | 24, || false).unwrap();
    assert_eq!(terminal.channel.pid(), sibling.channel.pid());
    event(&terminal.channel, 114);
    thread::sleep(Duration::from_millis(500));
    let started = Instant::now();
    sibling.input.as_ref().unwrap().write_all(b"sibling-during-backpressure").unwrap();
    assert_eq!(read_bytes(sibling.output.as_ref().unwrap(), 27, &sibling.channel), b"sibling-during-backpressure");
    assert!(started.elapsed() < Duration::from_secs(2));
    let (sender, receiver) = mpsc::channel();
    let mut workers = Vec::new();
    for (stream, file) in [terminal.output.take(), terminal.error.take()].into_iter().enumerate() {
        let mut file = file.unwrap();
        let channel = terminal.channel.clone();
        let sender = sender.clone();
        workers.push(thread::spawn(move || {
            let result = (|| -> Result<(), String> {
                let mut buffer = [0; 16384];
                loop {
                    let length = file.read(&mut buffer).map_err(|error| error.to_string())?;
                    if length == 0 { return Ok(()); }
                    let mut offset = 0;
                    for (length, origin) in channel.output_sources(stream, length)? {
                        sender.send((stream, origin, buffer[offset..offset + length].to_vec())).unwrap();
                        offset += length;
                    }
                }
            })();
            result
        }));
    }
    drop(sender);
    event(&terminal.channel, 102);
    let mut local = [Vec::new(), Vec::new()];
    let mut remote = Vec::new();
    let mut remote_before_late = false;
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        assert!(Instant::now() < deadline, "local/remote source stream timed out");
        let (stream, origin, bytes) = receiver.recv_timeout(Duration::from_secs(5)).unwrap_or_else(|error| {
            let state = terminal.channel.state.lock().unwrap();
            panic!("source stream {error:?}, local lengths {:?}, local stderr {:?}, remote {:?}, watermarks {:?}, consumed {:?}, error {:?}",
                local.each_ref().map(|bytes| bytes.len()), String::from_utf8_lossy(&local[1][..local[1].len().min(512)]),
                String::from_utf8_lossy(&remote[..remote.len().min(512)]), state.output_sources.each_ref().map(|source| source.watermark),
                state.output_sources.each_ref().map(|source| source.consumed), state.error);
        });
        if origin == "localCommand" {
            local[stream].extend_from_slice(&bytes);
            if stream == 0 && local[0].ends_with(b"LOCAL_LATE_OUT") { remote_before_late = !remote.is_empty(); }
        } else {
            assert_eq!(origin, "remote");
            assert_eq!(stream, 0);
            remote.extend_from_slice(&bytes);
        }
        if local[0].ends_with(b"LOCAL_LATE_OUT") && local[1].ends_with(b"LOCAL_LATE_ERR") && remote.windows(7).any(|part| part == b"%begin ") { break; }
    }
    assert!(remote.starts_with(b"\x1bP1000p"), "actual tmux initial DCS header must remain remote");
    assert!(remote_before_late, "inherited LocalCommand tail must physically follow remote output");
    let mut expected = b"\x1bP1000p%begin 1 1 1\nLOCAL_LOOKALIKE\x1b\\".to_vec();
    expected.extend((0..=255).cycle().take(256 * 4096));
    expected.extend_from_slice(b"LOCAL_PARENT_ENDLOCAL_LATE_OUT");
    assert_eq!(local[0], expected);
    let mut expected = (0..=255).rev().cycle().take(256 * 2048).collect::<Vec<u8>>();
    expected.extend_from_slice(b"LOCAL_PARENT_ERRLOCAL_LATE_ERR");
    assert_eq!(local[1], expected);
    terminal.input.as_mut().unwrap().write_all(b"kill-server\n").unwrap();
    event(&terminal.channel, 103);
    for worker in workers { worker.join().unwrap().unwrap(); }
    {
        let state = terminal.channel.state.lock().unwrap();
        for source in &state.output_sources { assert!(source.spans.is_empty()); assert_eq!(source.watermark, source.consumed); }
    }
    terminal.channel.close();
    let cancelled = open(&host, None, None, Some(&files), "output-source-cancelled", 1,
        "sleep 30", 1, (80 << 16) | 24, || false).unwrap();
    event(&cancelled.channel, 114);
    thread::sleep(Duration::from_millis(500));
    cancelled.channel.transport.send(3, cancelled.channel.consumer, 0, 0, "").unwrap();
    // Match SharedChannel::close while retaining the event registration to observe broker cleanup.
    for pipe in [&cancelled.channel.data, &cancelled.channel.output, &cancelled.channel.error].into_iter().flatten() { pipe.close(); }
    event(&cancelled.channel, 103);
    cancelled.channel.close();
    sibling.input.as_ref().unwrap().write_all(b"sibling-after-origin-eof").unwrap();
    assert_eq!(read_bytes(sibling.output.as_ref().unwrap(), 24, &sibling.channel), b"sibling-after-origin-eof");
    println!("trusted output sources preserved LocalCommand DCS lookalike, 1.5 MiB backpressure, late inherited stdout/stderr, actual tmux initial header, EOF, backpressured cancellation and sibling channel");
}

#[test]
#[ignore = "Requires the task-owned real Windows OpenSSH/sshd fixture"]
fn shared_native_local_only_input_preserves_nul_and_expires_before_remote_handoff() {
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap()).join("local-only-input-regression");
    std::fs::create_dir_all(&run).unwrap();
    let response = b"\x1b[12;34R\0\xff";
    let legacy_input = b"RAW\0\xff";
    let local_result = run.join("local-received.bin");
    let script = run.join("local-command.py");
    let source = format!(r#"import os, sys, time
os.write(1, b'\x1b[6nLOCAL_QUERY')
data = b''
while len(data) < {length}:
    data += sys.stdin.buffer.read({length} - len(data))
open({result:?}, 'wb').write(data)
os.write(1, b'LOCAL_RECEIVED' + data)
legacy = b''
while len(legacy) < {legacy_length}:
    legacy += sys.stdin.buffer.read({legacy_length} - len(legacy))
os.write(1, b'LOCAL_RAW_RECEIVED' + legacy)
time.sleep(1)
"#, length = response.len(), legacy_length = legacy_input.len(), result = local_result.to_string_lossy().replace('\\', "/"));
    std::fs::write(&script, source).unwrap();
    let identity = plan["identity"].as_str().unwrap().replace('\\', "/");
    let config = run.join("config");
    std::fs::write(&config, format!("Host local-only-input-regression\n HostName 127.0.0.1\n Port {}\n User {}\n IdentityFile \"{identity}\"\n IdentitiesOnly yes\n PermitLocalCommand yes\n LocalCommand python.exe \"{}\"\n", plan["host"]["port"].as_u64().unwrap(), plan["host"]["user"].as_str().unwrap(), script.to_string_lossy().replace('\\', "/"))).unwrap();
    let mut host = plan["host"].clone();
    host["id"] = "local-only-input-regression".into(); host["auth"] = "default".into();
    host["keyPath"] = serde_json::Value::Null; host["sshAlias"] = "local-only-input-regression".into();
    let host: SshHost = serde_json::from_value(host).unwrap();
    let files = crate::tool_jobs::ConnectionFiles {
        config, known_hosts: Some(std::path::PathBuf::from(plan["environment"]["SUTERM_SSH_KNOWN_HOSTS"].as_str().unwrap())), fail_after_spawn: false,
    };
    let mut sibling = open(&host, None, None, Some(&files), "local-only-sibling", 2,
        "python3 -u -c 'import os;exec(\"while True:\\n d=os.read(0,65536)\\n if not d:break\\n os.write(1,d)\")'", 2, 0, || false).unwrap();
    event(&sibling.channel, 102);
    let gate = format!("{}/local-input-gate-{}", plan["linux"]["files"].as_str().unwrap(), std::process::id());
    let normal = b"list-windows\n";
    let remote = format!("python3 -u -c 'import os,tty,time;tty.setraw(0);exec(\"while not os.path.exists(\\\"{gate}\\\"):\\n time.sleep(.01)\");os.unlink(\"{gate}\");os.write(1,b\"REMOTE_FIRST\");data=b\"\";exec(\"while len(data)<{}:\\n data+=os.read(0,{}-len(data))\");os.write(1,b\"REMOTE_RECEIVED\"+data)'", normal.len(), normal.len());
    let mut terminal = open(&host, None, None, Some(&files), "local-only-terminal", 1, &remote, 1, (80 << 16) | 24, || false).unwrap();
    let mut diagnostics = terminal.error.take().unwrap();
    let diagnostic_worker = thread::spawn(move || {
        let mut bytes = [0; 4096];
        while let Ok(length) = diagnostics.read(&mut bytes) {
            if length == 0 { break; }
            eprintln!("local-only native diagnostic: {}", String::from_utf8_lossy(&bytes[..length]));
        }
    });
    event(&terminal.channel, 114);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 15, &terminal.channel), b"\x1b[6nLOCAL_QUERY");
    terminal.channel.local_command_input(response).unwrap();
    let mut expected_local = b"LOCAL_RECEIVED".to_vec(); expected_local.extend_from_slice(response);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), expected_local.len(), &terminal.channel), expected_local);
    assert_eq!(std::fs::read(local_result).unwrap(), response);
    terminal.input.as_mut().unwrap().write_all(legacy_input).unwrap();
    let mut expected_legacy = b"LOCAL_RAW_RECEIVED".to_vec(); expected_legacy.extend_from_slice(legacy_input);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), expected_legacy.len(), &terminal.channel), expected_legacy);
    let channel = terminal.channel.clone();
    let pending = thread::spawn(move || {
        let started = Instant::now();
        channel.local_command_input(&vec![0; 8192]).unwrap();
        started.elapsed()
    });
    thread::sleep(Duration::from_millis(100));
    let started = Instant::now();
    sibling.input.as_mut().unwrap().write_all(b"sibling-during-local-credit").unwrap();
    assert_eq!(read_bytes(sibling.output.as_ref().unwrap(), 27, &sibling.channel), b"sibling-during-local-credit");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(pending.join().unwrap() >= Duration::from_millis(500), "second local-only chunk must wait for exhausted credit and expire with the parent");
    event(&terminal.channel, 112);
    event(&terminal.channel, 102);
    terminal.channel.local_command_input(b"\x1b[3;4R\0STALE_SILENT").unwrap();
    let gate_channel = open(&host, None, None, Some(&files), "local-only-gate", 2, &format!("touch '{gate}'"), 2, 0, || false).unwrap();
    event(&gate_channel.channel, 103);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 12, &terminal.channel), b"REMOTE_FIRST");
    terminal.channel.local_command_input(b"\x1b_Gi=7;OK\x1b\\\0STALE_REMOTE_FIRST").unwrap();
    terminal.input.as_mut().unwrap().write_all(normal).unwrap();
    let mut expected_remote = b"REMOTE_RECEIVED".to_vec(); expected_remote.extend_from_slice(normal);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), expected_remote.len(), &terminal.channel), expected_remote);
    event(&terminal.channel, 103);
    diagnostic_worker.join().unwrap();
    sibling.input.as_mut().unwrap().write_all(b"sibling-after-local-expiry").unwrap();
    assert_eq!(read_bytes(sibling.output.as_ref().unwrap(), 26, &sibling.channel), b"sibling-after-local-expiry");
    println!("local-only CPR/NUL and legacy raw bytes reached the live LocalCommand, credited queued bytes expired with its parent, stale silent/remote-first replies never entered the exact remote first command and sibling channel remained responsive");
}

#[test]
#[ignore = "Requires a loopback SSH/SOCKS5 fixture and SUTERM_NATIVE_HELPER"]
fn shared_ssh_routes_keep_alias_resolution_and_isolate_transports() {
    let plan = std::env::var_os("SUTERM_LOCAL_PROXY_FIXTURE").expect("SUTERM_LOCAL_PROXY_FIXTURE");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(plan).unwrap()).unwrap();
    let mut host: SshHost = serde_json::from_value(plan["host"].clone()).unwrap();
    assert!(host.use_local_proxy);
    let files = crate::tool_jobs::ConnectionFiles {
        config: plan["config"].as_str().unwrap().into(),
        known_hosts: Some(plan["knownHosts"].as_str().unwrap().into()),
        fail_after_spawn: false,
    };
    let deadline = Instant::now() + Duration::from_secs(20);
    let cancelled = || Instant::now() > deadline;
    let terminal = open(&host, None, None, Some(&files), "proxy-terminal", 1, "", 1, (80 << 16) | 24, cancelled).unwrap();
    event(&terminal.channel, 102);
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 14, &terminal.channel), b"proxy-terminal");
    let context = terminal.channel.security_context();
    assert!(!context.is_empty());

    let mut sftp = open_checked(&host, None, None, Some(&files), "proxy-sftp", None, 3, "sftp", 3, 0, Some(&context), cancelled).unwrap();
    assert_eq!(sftp.channel.pid(), terminal.channel.pid());
    event(&sftp.channel, 102);
    sftp.input.as_mut().unwrap().write_all(&[0, 0, 0, 5, 1, 0, 0, 0, 3]).unwrap();
    let reply = read_bytes(sftp.output.as_ref().unwrap(), 9, &sftp.channel);
    assert_eq!(&reply[4..], &[2, 0, 0, 0, 3]);

    host.use_local_proxy = false;
    host.ssh_route = Some(ssh::SshRoute::Direct);
    for alias in ["proxy-fixture", "jump-fixture"] {
        host.ssh_alias = Some(alias.into());
        let direct = open(&host, None, None, Some(&files), "direct-terminal", 1, "", 1, (80 << 16) | 24, cancelled).unwrap();
        event(&direct.channel, 102);
        assert_eq!(read_bytes(direct.output.as_ref().unwrap(), 14, &direct.channel), b"proxy-terminal");
        assert_ne!(direct.channel.pid(), terminal.channel.pid());
        assert_ne!(direct.channel.security_context(), context);
        let denied = open_checked(&host, None, None, Some(&files), "wrong-route-sftp", None, 3, "sftp", 3, 0, Some(&context), cancelled);
        assert!(matches!(denied, Err(ref error) if error.starts_with("[SUTERM_SECURITY_CONTEXT_CHANGED]")));
    }
}

#[test]
#[ignore = "Requires the task-owned real Windows OpenSSH/sshd fixture"]
fn shared_native_fixture_preserves_raw_bytes_and_one_authentication() {
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    let mut host = plan["host"].clone();
    host["id"] = "shared-native-fixture".into();
    let host: SshHost = serde_json::from_value(host).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap());
    let config = run.join("profile/.ssh/config");
    let known_hosts = run.join("profile/.ssh/known_hosts");
    let files = crate::tool_jobs::ConnectionFiles { config, known_hosts: Some(known_hosts), fail_after_spawn: false };
    let auth_before = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
    let command = "python3 -u -c 'import tty,os;tty.setraw(0);os.write(1,bytes(range(256)));exec(\"while True:\\n d=os.read(0,65536)\\n if not d:break\\n os.write(1,d)\")'";
    let deadline = Instant::now() + Duration::from_secs(20);
    let open_terminal = || open(&host, None, None, Some(&files), "native-terminal", 1, command, 1, (80 << 16) | 24, || Instant::now() > deadline).unwrap();
    let mut first = open_terminal();
    let mut second = open_terminal();
    assert_eq!(first.channel.transport_id(), second.channel.transport_id());
    assert_eq!(first.channel.pid(), second.channel.pid());
    assert_ne!(first.channel.consumer, second.channel.consumer);
    let expected: Vec<u8> = (0..=255).collect();
    for terminal in [&mut first, &mut second] {
        event(&terminal.channel, 102);
        assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 256, &terminal.channel), expected);
        terminal.input.as_mut().unwrap().write_all(&expected).unwrap();
        assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 256, &terminal.channel), expected);
    }
    let mut sftp = open(&host, None, None, Some(&files), "native-sftp", 3, "sftp", 3, 0, || false).unwrap();
    event(&sftp.channel, 102);
    assert_eq!(sftp.channel.pid(), first.channel.pid());
    sftp.input.as_mut().unwrap().write_all(&[0, 0, 0, 5, 1, 0, 0, 0, 3]).unwrap();
    let length = read_bytes(sftp.output.as_ref().unwrap(), 4, &sftp.channel);
    let length = u32::from_be_bytes(length.try_into().unwrap()) as usize;
    assert!(length <= 65536);
    let version = read_bytes(sftp.output.as_ref().unwrap(), length, &sftp.channel);
    assert_eq!(&version[..5], &[2, 0, 0, 0, 3]);
    let exec = open(&host, None, None, Some(&files), "native-exec", 2, "printf shared-exec; printf shared-stderr >&2; exit 37", 2, 0, || false).unwrap();
    event(&exec.channel, 102);
    assert_eq!(exec.channel.pid(), first.channel.pid());
    assert_eq!(read_bytes(exec.output.as_ref().unwrap(), 11, &exec.channel), b"shared-exec");
    assert_eq!(read_bytes(exec.error.as_ref().unwrap(), 13, &exec.channel), b"shared-stderr");
    assert_eq!(event(&exec.channel, 104).value, 37);
    first.channel.close();
    second.input.as_mut().unwrap().write_all(b"after-close\0\xff").unwrap();
    assert_eq!(read_bytes(second.output.as_ref().unwrap(), 13, &second.channel), b"after-close\0\xff");
    let auth_after = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
    assert_eq!(auth_after - auth_before, 1);
    let snapshot = second.channel.effective_config();
    assert_eq!(snapshot.get("hostname").unwrap(), &[host.address.clone()]);
    assert_eq!(snapshot.get("user").unwrap(), &[host.user.clone()]);

    let trust_path = files.known_hosts.as_ref().unwrap();
    let original_trust = std::fs::read(trust_path).unwrap();
    let mut changed_trust = original_trust.clone();
    changed_trust.extend_from_slice(b"\n# shared-native-generation-check\n");
    std::fs::write(trust_path, changed_trust).unwrap();
    let reservation = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = reservation.local_addr().unwrap().port();
    drop(reservation);
    let denied = open_checked(&host, None, None, Some(&files), "native-forward-generation", None, 5, "127.0.0.1\t22", 5, port as u32,
        Some(&second.channel.security_context()), || false);
    std::fs::write(trust_path, original_trust).unwrap();
    assert!(matches!(denied, Err(ref message) if message.contains("[SUTERM_SECURITY_CONTEXT_CHANGED]")));
    let unused = std::net::TcpListener::bind(("127.0.0.1", port)).expect("generation-rejected forward must never bind its listener");
    drop(unused);
    second.input.as_mut().unwrap().write_all(b"old-lease-still-alive").unwrap();
    assert_eq!(read_bytes(second.output.as_ref().unwrap(), 21, &second.channel), b"old-lease-still-alive");
    println!("shared raw Windows fixture passed with one authentication, two PTYs, SFTP v3, exec exit 37 and independent close");
}

#[test]
#[ignore = "Requires the task-owned fixture and SUTERM_NATIVE_HELPER executable"]
fn shared_native_auth_cancel_is_per_consumer_and_ends_user_cancelled_transport() {
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    assert!(std::env::var_os("SUTERM_NATIVE_HELPER").is_some(), "SUTERM_NATIVE_HELPER must be the app executable with ASKPASS entry");
    let mut host = plan["host"].clone();
    host["id"] = "shared-native-password".into();
    host["auth"] = "default".into();
    host["keyPath"] = serde_json::Value::Null;
    let host: SshHost = serde_json::from_value(host).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap());
    let directory = tempfile::Builder::new().prefix("suterm-auth-test-").tempdir().unwrap();
    let config = directory.path().join("ssh_config");
    std::fs::write(&config, "Host *\n  PreferredAuthentications password\n  PubkeyAuthentication no\n  PasswordAuthentication yes\n").unwrap();
    let known = run.join("profile/.ssh/known_hosts");
    let spawn = |label: &'static str| {
        let host = host.clone(); let config = config.clone(); let known = known.clone();
        thread::spawn(move || {
            let files = crate::tool_jobs::ConnectionFiles { config, known_hosts: Some(known), fail_after_spawn: false };
            let deadline = Instant::now() + Duration::from_secs(20);
            open(&host, None, None, Some(&files), label, 2, "sleep 60", 2, 0, || Instant::now() > deadline)
        })
    };
    let first = spawn("auth-first");
    let second = spawn("auth-second");
    let deadline = Instant::now() + Duration::from_secs(15);
    let prompt = loop {
        if let Some(prompt) = auth_state().into_iter().find(|prompt| prompt.consumer_labels.values().any(|label| label == "auth-first") && prompt.waiting_consumers.len() == 2) { break prompt; }
        assert!(Instant::now() < deadline, "shared password prompt did not include both consumers");
        thread::sleep(Duration::from_millis(20));
    };
    let first_id = prompt.consumer_labels.iter().find(|(_, label)| *label == "auth-first").unwrap().0.clone();
    auth_cancel_consumer(&prompt.transport_id, &first_id);
    let cancelled = first.join().unwrap();
    assert!(matches!(cancelled, Err(ref message) if message.contains("[SUTERM_CONSUMER_CANCELLED]")));
    let remaining = auth_state().into_iter().find(|item| item.transport_id == prompt.transport_id).unwrap();
    assert_eq!(remaining.waiting_consumers.len(), 1);
    assert!(remaining.can_remember_password);
    auth_respond(&prompt.transport_id, &prompt.prompt_id, plan["linux"]["password"].as_str().unwrap().into(), false).unwrap();
    let opened = second.join().unwrap().unwrap();
    event(&opened.channel, 102);
    let transport_id = opened.channel.transport_id().to_owned();
    auth_cancel(&transport_id);
    assert!(opened.channel.event().unwrap_err().contains("[SUTERM_CONSUMER_CANCELLED]"));
    drop(opened);
    thread::sleep(Duration::from_millis(1200));
    assert!(auth_state().iter().all(|prompt| prompt.transport_id != transport_id));
    assert!(transport_state().iter().all(|state| state.transport_id != transport_id || state.state == "closed"));
    println!("shared authentication cancelled one waiter independently and user cancellation ended the transport without a new prompt");
}

#[test]
#[ignore = "Run with tests/native/tools-exec.py --saved-passwords"]
fn shared_native_saved_passwords() {
    let plan_path = std::env::var_os("SUTERM_SAVED_PASSWORD_FIXTURE").unwrap();
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(plan_path).unwrap()).unwrap();
    let port = plan["port"].as_u64().unwrap() as u16;
    let password = plan["password"].as_str().unwrap();
    let otp = plan["otp"].as_str().unwrap();
    let host: SshHost = serde_json::from_value(plan["host"].clone()).unwrap();
    let kbdint_host: SshHost = serde_json::from_value(plan["kbdint_host"].clone()).unwrap();
    let kbdint_zh_host: SshHost = serde_json::from_value(plan["kbdint_zh_host"].clone()).unwrap();
    let kbdint_bsd_host: SshHost = serde_json::from_value(plan["kbdint_bsd_host"].clone()).unwrap();
    let kbdint_neg_host: SshHost = serde_json::from_value(plan["kbdint_neg_host"].clone()).unwrap();
    let kbdint_partial_host: SshHost = serde_json::from_value(plan["kbdint_partial_host"].clone()).unwrap();
    let config = std::path::PathBuf::from(plan["config"].as_str().unwrap());
    let known_hosts = std::path::PathBuf::from(plan["known_hosts"].as_str().unwrap());
    let spawn_for = |target: &SshHost, label: &'static str| {
        let mut host = target.clone();
        host.id = Some(format!("password-regression:{label}"));
        let files = crate::tool_jobs::ConnectionFiles {
            config: config.clone(),
            known_hosts: Some(known_hosts.clone()),
            fail_after_spawn: false,
        };
        thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(15);
            open(&host, None, None, Some(&files), label, 2, "cat", 2, 0, || Instant::now() > deadline)
        })
    };
    let spawn = |label: &'static str| spawn_for(&host, label);
    let seen_prompts = std::cell::RefCell::new(std::collections::HashSet::<String>::new());
    let wait_prompt = |label: &str, expected_remember: bool| {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            if let Some(prompt) = auth_state().into_iter().find(|prompt| {
                !seen_prompts.borrow().contains(&prompt.prompt_id)
                    && prompt.consumer_labels.values().any(|value| value == label)
            }) {
                seen_prompts.borrow_mut().insert(prompt.prompt_id.clone());
                assert_eq!(prompt.can_remember_password, expected_remember, "unexpected can_remember_password for {label}: {}", prompt.text);
                return prompt;
            }
            assert!(Instant::now() < deadline, "{label} prompt timed out");
            thread::sleep(Duration::from_millis(20));
        }
    };
    let prompt = |label: &str| wait_prompt(label, true);
    let reply = |prompt: SharedAuthPrompt, text: &str, remember: bool| {
        auth_respond(&prompt.transport_id, &prompt.prompt_id, text.into(), remember).unwrap();
    };
    let entry_for = |account: &str| {
        list_saved_passwords().unwrap().into_iter().find(|entry| {
            (entry.host.as_str(), entry.port, entry.user.as_str()) == ("127.0.0.1", port, account)
        })
    };
    let entry = || entry_for("synthetic");
    struct Cleanup(String);
    impl Drop for Cleanup {
        fn drop(&mut self) { let _ = forget_saved_password(&self.0); }
    }

    let rejected = spawn("remember-wrong");
    reply(prompt("remember-wrong"), "synthetic-incorrect", true);
    assert!(rejected.join().unwrap().is_err());
    assert!(entry().is_none());
    let unchecked = spawn("remember-unchecked");
    reply(prompt("remember-unchecked"), password, false);
    drop(unchecked.join().unwrap().unwrap());
    assert!(entry().is_none());

    let requested = spawn("remember-success");
    reply(prompt("remember-success"), password, true);
    drop(requested.join().unwrap().unwrap());
    let id = entry().unwrap().id;
    let _cleanup = Cleanup(id.clone());
    let reused = spawn("remember-reused").join().unwrap().unwrap();
    event(&reused.channel, 102);

    // Rotate the fixture's vault value to stand in for a server password change.
    {
        let auth = reused.channel.transport.password_auth.lock().unwrap();
        let endpoint = auth.endpoint.as_ref().unwrap();
        let previous = endpoint.revision().unwrap().unwrap();
        endpoint.save(Some(&previous), "synthetic-stale").unwrap();
    }
    drop(reused);
    let stale = spawn("remember-stale");
    let fallback = prompt("remember-stale");
    assert!(entry().is_none(), "the rejected revision must be removed before manual fallback");
    reply(fallback, password, true);
    drop(stale.join().unwrap().unwrap());
    assert!(entry().is_some());
    forget_saved_password(&id).unwrap();
    let forgotten = spawn("remember-forgotten");
    reply(prompt("remember-forgotten"), password, false);
    drop(forgotten.join().unwrap().unwrap());
    assert!(entry().is_none());

    // Scenario A: keyboard-interactive single-prompt non-echo login password lifecycle.
    let kbdint_entry = || entry_for("synthetic-kbdint");
    let kbdint_wrong = spawn_for(&kbdint_host, "kbdint-wrong");
    let first_kbdint = prompt("kbdint-wrong");
    assert_eq!(first_kbdint.text, "(synthetic-kbdint@127.0.0.1) Password: ");
    reply(first_kbdint, "synthetic-incorrect", true);
    assert!(kbdint_wrong.join().unwrap().is_err());
    assert!(kbdint_entry().is_none());

    let kbdint_unchecked = spawn_for(&kbdint_host, "kbdint-unchecked");
    reply(prompt("kbdint-unchecked"), password, false);
    drop(kbdint_unchecked.join().unwrap().unwrap());
    assert!(kbdint_entry().is_none());

    let kbdint_remember = spawn_for(&kbdint_host, "kbdint-remember");
    reply(prompt("kbdint-remember"), password, true);
    drop(kbdint_remember.join().unwrap().unwrap());
    let kbdint_id = kbdint_entry().unwrap().id;
    let _kbdint_cleanup = Cleanup(kbdint_id.clone());

    let kbdint_reused = spawn_for(&kbdint_host, "kbdint-reused").join().unwrap().unwrap();
    event(&kbdint_reused.channel, 102);
    {
        let auth = kbdint_reused.channel.transport.password_auth.lock().unwrap();
        let endpoint = auth.endpoint.as_ref().unwrap();
        let previous = endpoint.revision().unwrap().unwrap();
        endpoint.save(Some(&previous), "synthetic-stale").unwrap();
    }
    drop(kbdint_reused);

    // Rejected automatic keyboard-interactive attempt must preserve manual prompt under NumberOfPasswordPrompts=1.
    let kbdint_stale = spawn_for(&kbdint_host, "kbdint-stale-failure");
    let kbdint_fallback = prompt("kbdint-stale-failure");
    assert!(kbdint_entry().is_none(), "stale keyboard-interactive credential must be discarded on USERAUTH_FAILURE");
    reply(kbdint_fallback, password, true);
    let kbdint_recovered = kbdint_stale.join().unwrap().unwrap();
    event(&kbdint_recovered.channel, 102);
    assert!(kbdint_entry().is_some());
    {
        let auth = kbdint_recovered.channel.transport.password_auth.lock().unwrap();
        let endpoint = auth.endpoint.as_ref().unwrap();
        let previous = endpoint.revision().unwrap().unwrap();
        endpoint.save(Some(&previous), "synthetic-stale-in-conv").unwrap();
    }
    drop(kbdint_recovered);

    // PAM in-conversation password retry (second INFO_REQUEST without USERAUTH_FAILURE) must also discard stale vault entry and prompt manually.
    let kbdint_in_conv = spawn_for(&kbdint_host, "kbdint-stale-in-conv");
    let in_conv_fallback = prompt("kbdint-stale-in-conv");
    assert!(kbdint_entry().is_none(), "stale keyboard-interactive credential must be discarded on repeated password INFO_REQUEST");
    reply(in_conv_fallback, password, true);
    drop(kbdint_in_conv.join().unwrap().unwrap());
    assert!(kbdint_entry().is_some());
    forget_saved_password(&kbdint_id).unwrap();
    assert!(kbdint_entry().is_none());

    // Localized UTF-8 password prompt ("密码：") support.
    let zh_entry = || entry_for("synthetic-kbdint-zh");
    let zh_remember = spawn_for(&kbdint_zh_host, "kbdint-zh-remember");
    let zh_prompt = prompt("kbdint-zh-remember");
    assert_eq!(zh_prompt.text, "(synthetic-kbdint-zh@127.0.0.1) 密码：");
    reply(zh_prompt, password, true);
    drop(zh_remember.join().unwrap().unwrap());
    let zh_id = zh_entry().unwrap().id;
    let _zh_cleanup = Cleanup(zh_id.clone());
    let zh_reused = spawn_for(&kbdint_zh_host, "kbdint-zh-reused").join().unwrap().unwrap();
    event(&zh_reused.channel, 102);
    drop(zh_reused);
    forget_saved_password(&zh_id).unwrap();
    assert!(zh_entry().is_none());

    // FreeBSD-style prompt with embedded user@host ("Password for alpine@coder: ") must not trigger short-word false positives ("pin", "code").
    let bsd_entry = || entry_for("synthetic-kbdint-bsd");
    let bsd_remember = spawn_for(&kbdint_bsd_host, "kbdint-bsd-remember");
    let bsd_prompt = prompt("kbdint-bsd-remember");
    assert_eq!(bsd_prompt.text, "(synthetic-kbdint-bsd@127.0.0.1) Password for alpine@coder: ");
    reply(bsd_prompt, password, true);
    drop(bsd_remember.join().unwrap().unwrap());
    let bsd_id = bsd_entry().unwrap().id;
    let _bsd_cleanup = Cleanup(bsd_id.clone());
    let bsd_reused = spawn_for(&kbdint_bsd_host, "kbdint-bsd-reused").join().unwrap().unwrap();
    event(&bsd_reused.channel, 102);
    drop(bsd_reused);
    forget_saved_password(&bsd_id).unwrap();
    assert!(bsd_entry().is_none());

    // Scenario B: negative security boundaries with an active saved password in Credential Manager.
    let neg_entry = || entry_for("synthetic-kbdint-neg");
    let neg_seed = spawn_for(&kbdint_neg_host, "kbdint-neg-seed");
    reply(prompt("kbdint-neg-seed"), password, true);
    drop(neg_seed.join().unwrap().unwrap());
    let neg_id = neg_entry().unwrap().id;
    let _neg_cleanup = Cleanup(neg_id.clone());

    for label in [
        "kbdint-neg-otp-code",
        "kbdint-neg-otp-password",
        "kbdint-neg-zh-otp",
        "kbdint-neg-zh-tw-otp",
        "kbdint-neg-zh-privkey",
        "kbdint-neg-new-password",
        "kbdint-neg-verify-password",
        "kbdint-neg-privkey-password",
        "kbdint-neg-passphrase-word",
        "kbdint-neg-echo-on",
    ] {
        let worker = spawn_for(&kbdint_neg_host, label);
        let ineligible = wait_prompt(label, false);
        reply(ineligible, otp, false);
        let opened = worker.join().unwrap().unwrap();
        event(&opened.channel, 102);
        drop(opened);
        assert!(neg_entry().is_some(), "{label} must neither auto-send nor discard saved password");
    }

    let multi = spawn_for(&kbdint_neg_host, "kbdint-neg-multi");
    let multi_first = wait_prompt("kbdint-neg-multi", false);
    assert!(multi_first.text.ends_with("Password: "));
    reply(multi_first, password, false);
    let multi_second = wait_prompt("kbdint-neg-multi", false);
    assert!(multi_second.text.ends_with("Verification code: "));
    reply(multi_second, otp, false);
    let multi_opened = multi.join().unwrap().unwrap();
    event(&multi_opened.channel, 102);
    drop(multi_opened);
    assert!(neg_entry().is_some());

    let partial = spawn_for(&kbdint_partial_host, "kbdint-neg-pubkey-partial");
    let partial_prompt = wait_prompt("kbdint-neg-pubkey-partial", false);
    assert_eq!(partial_prompt.text, "(synthetic-kbdint-neg@127.0.0.1) Password: ");
    reply(partial_prompt, password, false);
    let partial_opened = partial.join().unwrap().unwrap();
    event(&partial_opened.channel, 102);
    drop(partial_opened);
    assert!(neg_entry().is_some());

    // Two-step PAM MFA: step 1 auto-fills saved password, step 2 OTP marks partial without deleting saved password.
    let two_step = spawn_for(&kbdint_neg_host, "kbdint-neg-two-step-mfa");
    let second_step = wait_prompt("kbdint-neg-two-step-mfa", false);
    assert_eq!(second_step.text, "(synthetic-kbdint-neg@127.0.0.1) Verification code: ");
    reply(second_step, otp, false);
    let two_step_opened = two_step.join().unwrap().unwrap();
    event(&two_step_opened.channel, 102);
    drop(two_step_opened);
    assert!(neg_entry().is_some());

    // Two-step different "*password*" prompt ("Password: " -> "TACACS password: ") must treat step 1 as partial, keeping the saved password intact.
    let tacacs = spawn_for(&kbdint_neg_host, "kbdint-neg-two-step-tacacs");
    let tacacs_step = wait_prompt("kbdint-neg-two-step-tacacs", false);
    assert_eq!(tacacs_step.text, "(synthetic-kbdint-neg@127.0.0.1) TACACS password: ");
    reply(tacacs_step, otp, false);
    let tacacs_opened = tacacs.join().unwrap().unwrap();
    event(&tacacs_opened.channel, 102);
    drop(tacacs_opened);
    assert!(neg_entry().is_some(), "different second-step password prompt must not discard saved login password");

    forget_saved_password(&neg_id).unwrap();
    assert!(neg_entry().is_none());
}

#[test]
#[ignore = "Requires the task-owned real Windows OpenSSH/sshd fixture"]
fn shared_native_proxyjump_sources_gate_reuse_and_channel_open() {
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap());
    let fixture_key = std::path::PathBuf::from(plan["identity"].as_str().unwrap());
    let mut original_trust = std::fs::read(run.join("profile/.ssh/known_hosts")).unwrap();
    let host_key = String::from_utf8(original_trust.clone()).unwrap().lines().next().unwrap()
        .split_once(' ').unwrap().1.to_owned();
    original_trust.extend_from_slice(format!("127.0.0.1 {host_key}\n").as_bytes());
    let account = std::process::Command::new("whoami.exe").output().unwrap();
    assert!(account.status.success());
    let account = String::from_utf8(account.stdout).unwrap();
    for hops in [1, 2] {
        let directory = tempfile::Builder::new().prefix("suterm-proxy-sources-").tempdir().unwrap();
        let config = directory.path().join("config");
        let root_marker = directory.path().join("root-match");
        let jump_marker = directory.path().join("jump-match");
        let mut config_text = format!(
            "Match originalhost source-target exec \"cmd.exe /c if exist {} (exit /b 0) else (exit /b 1)\"\n  HostName localhost\nMatch originalhost source-jump-1 exec \"cmd.exe /c if exist {} (exit /b 0) else (exit /b 1)\"\n  HostName localhost\n",
            root_marker.display().to_string().replace('\\', "/"), jump_marker.display().to_string().replace('\\', "/"),
        );
        let mut keys = Vec::new();
        let mut trusts = Vec::new();
        for index in 0..=hops {
            let alias = if index == 0 { "source-target".into() } else { format!("source-jump-{index}") };
            let key = directory.path().join(format!("identity-{index}"));
            let trust = directory.path().join(format!("known-hosts-{index}"));
            std::fs::copy(&fixture_key, &key).unwrap();
            let permissions = std::process::Command::new("icacls.exe").arg(&key)
                .args(["/inheritance:r", "/grant:r"]).arg(format!("{}:(F)", account.trim())).output().unwrap();
            assert!(permissions.status.success(), "{}", String::from_utf8_lossy(&permissions.stderr));
            std::fs::write(&trust, &original_trust).unwrap();
            config_text.push_str(&format!(
                "Host {alias}\n  HostName {}\n  AddressFamily inet\n  HostKeyAlias 127.0.0.1\n  Port {}\n  User {}\n  IdentitiesOnly yes\n  BatchMode yes\n  StrictHostKeyChecking yes\n  IdentityFile \"{}\"\n  UserKnownHostsFile \"{}\"\n  GlobalKnownHostsFile NUL\n",
                plan["host"]["address"].as_str().unwrap(), plan["host"]["port"],
                plan["host"]["user"].as_str().unwrap(), key.display().to_string().replace('\\', "/"),
                trust.display().to_string().replace('\\', "/"),
            ));
            if index == 0 {
                let route: Vec<_> = (1..=hops).map(|hop| format!("source-jump-{hop}")).collect();
                config_text.push_str(&format!("  ProxyJump {}\n", route.join(",")));
            }
            keys.push(key);
            trusts.push(trust);
        }
        std::fs::write(&config, config_text).unwrap();
        let files = crate::tool_jobs::ConnectionFiles { config, known_hosts: None, fail_after_spawn: false };
        let mut host = plan["host"].clone();
        host["id"] = format!("shared-source-{hops}").into();
        host["auth"] = "default".into();
        host["keyPath"] = serde_json::Value::Null;
        host["sshAlias"] = "source-target".into();
        let host: SshHost = serde_json::from_value(host).unwrap();
        let auth_before = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
        let open_echo = || {
            let deadline = Instant::now() + Duration::from_secs(25);
            open(&host, None, None, Some(&files), "proxy-source-echo", 2, "cat", 2, 0, || Instant::now() > deadline).unwrap()
        };
        let mut first = open_echo();
        event(&first.channel, 102);
        {
            let state = first.channel.transport.source_state.lock().unwrap();
            assert_eq!(state.expected.len(), hops);
            assert_eq!(state.sealed.len(), hops);
            assert!(state.expected.is_subset(&state.sealed));
            let sources = first.channel.transport.security_sources.lock().unwrap();
            for path in keys.iter().chain(&trusts) {
                assert!(sources.iter().any(|source| source.path == *path), "missing {}", path.display());
            }
        }
        let context = first.channel.security_context();
        assert_eq!(first.channel.transport.proxy_configs.lock().unwrap().len(), hops);
        let original_hostname = first.channel.transport.effective_config.lock().unwrap()
            .insert("hostname".into(), vec!["different-effective-target.invalid".into()]);
        assert_ne!(context, first.channel.security_context(), "effective target must bind the recovery context");
        first.channel.transport.effective_config.lock().unwrap().insert("hostname".into(), original_hostname.unwrap());
        assert_eq!(context, first.channel.security_context());
        let original_proxy = first.channel.transport.proxy_configs.lock().unwrap()[0].clone();
        first.channel.transport.proxy_configs.lock().unwrap()[0].push_str("hostname different-jump.invalid\n");
        assert_ne!(context, first.channel.security_context(), "effective jump target must bind the recovery context");
        first.channel.transport.proxy_configs.lock().unwrap()[0] = original_proxy;
        assert_eq!(context, first.channel.security_context());
        let mut changed_key = std::fs::read(&keys[hops]).unwrap();
        changed_key.extend_from_slice(b"\n");
        std::fs::write(&keys[hops], changed_key).unwrap();
        let second = open_echo();
        event(&second.channel, 102);
        assert_ne!(first.channel.pid(), second.channel.pid());
        assert_ne!(context, second.channel.security_context());
        let reservation = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = reservation.local_addr().unwrap().port();
        drop(reservation);
        let deadline = Instant::now() + Duration::from_secs(25);
        let denied = open_checked(&host, None, None, Some(&files), "proxy-source-old-intent", None, 5,
            "127.0.0.1\t22", 5, port as u32, Some(&context), || Instant::now() > deadline);
        assert!(matches!(denied, Err(ref error) if error.contains("[SUTERM_SECURITY_CONTEXT_CHANGED]")));
        drop(std::net::TcpListener::bind(("127.0.0.1", port)).expect("stale security context must reject before forwarding bind"));
        let mut changed_trust = original_trust.clone();
        changed_trust.extend_from_slice(b"\n# proxy-source-generation\n");
        std::fs::write(&trusts[hops], changed_trust).unwrap();
        let third = open_echo();
        event(&third.channel, 102);
        assert_ne!(second.channel.pid(), third.channel.pid());
        assert_ne!(second.channel.security_context(), third.channel.security_context());
        first.input.as_mut().unwrap().write_all(b"original-transport-alive\n").unwrap();
        assert_eq!(read_bytes(first.output.as_ref().unwrap(), 25, &first.channel), b"original-transport-alive\n");
        let identical = spawn_transport(&host, None, &ConnectionSources::resolve(Some(&files)).unwrap(), None).unwrap();
        let _identical_cleanup = TransportStartup(Some(identical.clone()));
        let deadline = Instant::now() + Duration::from_secs(25);
        while !identical.authenticated.load(Ordering::Acquire) {
            assert!(identical.alive.load(Ordering::Acquire), "{}", identical.failure());
            assert!(Instant::now() < deadline, "identical generation authentication timed out");
            thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(third.channel.security_context(), identical.security_context(), "equivalent generations must survive new process IDs");
        for marker in [&root_marker, &jump_marker] {
            std::fs::write(marker, b"enabled").unwrap();
            let dynamic = spawn_transport(&host, None, &ConnectionSources::resolve(Some(&files)).unwrap(), None).unwrap();
            let _dynamic_cleanup = TransportStartup(Some(dynamic.clone()));
            let deadline = Instant::now() + Duration::from_secs(25);
            while !dynamic.authenticated.load(Ordering::Acquire) {
                assert!(dynamic.alive.load(Ordering::Acquire), "{}", dynamic.failure());
                assert!(Instant::now() < deadline, "dynamic Match authentication timed out");
                thread::sleep(Duration::from_millis(10));
            }
            assert_ne!(third.channel.security_context(), dynamic.security_context(), "dynamic root or jump Match result must change the context while config bytes stay identical");
            if marker == &root_marker {
                assert_eq!(dynamic.effective_config.lock().unwrap().get("hostname").unwrap(), &["localhost"]);
            } else {
                assert!(dynamic.proxy_configs.lock().unwrap().iter().any(|snapshot| snapshot.lines().any(|line| line == "hostname localhost")));
            }
            std::fs::remove_file(marker).unwrap();
        }
        new_generation(host.id.as_deref().unwrap()).unwrap();
        let mut new_generation_terminal = open_echo();
        event(&new_generation_terminal.channel, 102);
        assert_ne!(new_generation_terminal.channel.pid(), third.channel.pid());
        let future_tool = open(&host, None, None, Some(&files), "new-generation-future-tool", 2, "printf new-generation", 2, 0, || false).unwrap();
        event(&future_tool.channel, 102);
        assert_eq!(future_tool.channel.pid(), new_generation_terminal.channel.pid());
        assert_eq!(read_bytes(future_tool.output.as_ref().unwrap(), 14, &future_tool.channel), b"new-generation");
        first.input.as_mut().unwrap().write_all(b"old-generation-still-alive\n").unwrap();
        assert_eq!(read_bytes(first.output.as_ref().unwrap(), 27, &first.channel), b"old-generation-still-alive\n");
        new_generation_terminal.input.as_mut().unwrap().write_all(b"new-generation-alive\n").unwrap();
        assert_eq!(read_bytes(new_generation_terminal.output.as_ref().unwrap(), 21, &new_generation_terminal.channel), b"new-generation-alive\n");
        let auth_after = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
        assert_eq!(auth_after - auth_before, 7 * (hops + 1));
        println!("{hops}-hop ProxyJump collected every source and changed transport for jump identity/trust generations");
    }
}

fn matrix_plan() -> serde_json::Value {
    let path = std::env::var_os("SUTERM_SHARED_MATRIX_READY").expect("SUTERM_SHARED_MATRIX_READY");
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

#[test]
#[ignore = "Requires the task-owned real sshd and process-environment override isolation"]
fn shared_native_environment_paths_share_without_real_home_sources() {
    struct RestoreEnvironment(Vec<(&'static str, Option<std::ffi::OsString>)>);
    impl Drop for RestoreEnvironment {
        fn drop(&mut self) {
            for (name, value) in &self.0 {
                match value { Some(value) => std::env::set_var(name, value), None => std::env::remove_var(name) }
            }
        }
    }
    let ready = std::env::var_os("SUTERM_SHARED_FIXTURE_READY").expect("SUTERM_SHARED_FIXTURE_READY");
    let plan: serde_json::Value = serde_json::from_slice(&std::fs::read(ready).unwrap()).unwrap();
    let run = std::path::PathBuf::from(plan["run"].as_str().unwrap());
    let directory = tempfile::Builder::new().prefix("suterm-env-sources-").tempdir().unwrap();
    let config = directory.path().join("config");
    let known = directory.path().join("known_hosts");
    std::fs::copy(run.join("profile/.ssh/known_hosts"), &known).unwrap();
    std::fs::write(&config, format!(
        "Host *\n  IdentityFile \"{}\"\n  IdentityAgent none\n  IdentitiesOnly yes\n  BatchMode yes\n  UserKnownHostsFile deliberate-unused-known-hosts\n",
        plan["identity"].as_str().unwrap().replace('\\', "/"),
    )).unwrap();
    let _restore = RestoreEnvironment(["SUTERM_SSH_CONFIG", "SUTERM_SSH_KNOWN_HOSTS"].into_iter()
        .map(|name| (name, std::env::var_os(name))).collect());
    std::env::set_var("SUTERM_SSH_CONFIG", &config);
    std::env::set_var("SUTERM_SSH_KNOWN_HOSTS", &known);
    let explicit = crate::tool_jobs::ConnectionFiles { config: directory.path().join("explicit-priority"), known_hosts: None, fail_after_spawn: false };
    let resolved = ConnectionSources::resolve(Some(&explicit)).unwrap();
    assert_eq!(resolved.config, Some(explicit.config.clone()));
    assert_eq!(resolved.known_hosts, None);
    let mut host = plan["host"].clone();
    host["id"] = "shared-native-environment-paths".into();
    host["auth"] = "default".into();
    host["keyPath"] = serde_json::Value::Null;
    let host: SshHost = serde_json::from_value(host).unwrap();
    let before = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
    let deadline = Instant::now() + Duration::from_secs(25);
    let command = "python3 -u -c 'import tty,os;tty.setraw(0);os.write(1,bytes(range(256)));exec(\"while True:\\n d=os.read(0,65536)\\n if not d:break\\n os.write(1,d)\")'";
    let mut first = open(&host, None, None, None, "environment-terminal-1", 1, command, 1, (80 << 16) | 24, || Instant::now() > deadline).unwrap();
    let second = open(&host, None, None, None, "environment-terminal-2", 1, command, 1, (80 << 16) | 24, || Instant::now() > deadline).unwrap();
    for terminal in [&first, &second] {
        event(&terminal.channel, 102);
        assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 256, &terminal.channel), (0..=255).collect::<Vec<u8>>());
    }
    let tool = open(&host, None, None, None, "environment-tool", 2, "printf environment-tool", 2, 0, || Instant::now() > deadline).unwrap();
    event(&tool.channel, 102);
    assert_eq!(read_bytes(tool.output.as_ref().unwrap(), 16, &tool.channel), b"environment-tool");
    assert_eq!(first.channel.pid(), second.channel.pid());
    assert_eq!(first.channel.pid(), tool.channel.pid());
    let sources = first.channel.transport.security_sources.lock().unwrap();
    assert!(sources.iter().any(|source| source.path == config && source.config));
    assert!(sources.iter().any(|source| source.path == known && !source.config));
    for source in sources.iter() {
        assert!(source.path.starts_with(directory.path()) || source.path.starts_with(&run) || source.path == std::path::Path::new("NUL"),
            "unexpected source outside the explicitly isolated paths: {}", source.path.display());
    }
    drop(sources);
    first.input.as_mut().unwrap().write_all(b"isolated-source-alive\n").unwrap();
    assert_eq!(read_bytes(first.output.as_ref().unwrap(), 22, &first.channel), b"isolated-source-alive\n");
    let after = std::fs::read_to_string(run.join("sshd.log")).unwrap().matches("Accepted publickey").count();
    assert_eq!(after - before, 1);
    let mut dedicated_host = plan["host"].clone();
    dedicated_host["id"] = "shared-native-environment-dedicated".into();
    let dedicated_host: SshHost = serde_json::from_value(dedicated_host).unwrap();
    let dedicated = open(&dedicated_host, None, None, None, "environment-dedicated", 2, "printf dedicated", 2, 0, || Instant::now() > deadline).unwrap();
    event(&dedicated.channel, 102);
    assert_eq!(read_bytes(dedicated.output.as_ref().unwrap(), 9, &dedicated.channel), b"dedicated");
    let dedicated_sources = dedicated.channel.transport.security_sources.lock().unwrap();
    assert!(!dedicated_sources.iter().any(|source| source.path == config), "dedicated identity must retain -F none configuration isolation");
    assert!(dedicated_sources.iter().any(|source| source.path == known));
    println!("normal shared open used process-only config/trust overrides for two PTYs and tool exec with one authentication, source reports stayed inside fixture paths, and dedicated -F none isolation was preserved");
}

fn matrix_files(case: &serde_json::Value) -> crate::tool_jobs::ConnectionFiles {
    crate::tool_jobs::ConnectionFiles {
        config: case["config"].as_str().unwrap().into(),
        known_hosts: Some(case["knownHosts"].as_str().unwrap().into()),
        fail_after_spawn: false,
    }
}

#[test]
#[ignore = "Requires isolated shared-matrix.py sshd variants"]
fn shared_matrix_two_factor_and_host_certificate() {
    let plan = matrix_plan();
    let base: serde_json::Value = serde_json::from_slice(&std::fs::read(plan["base"].as_str().unwrap()).unwrap()).unwrap();
    let case = &plan["cases"]["mfa"];
    let host: SshHost = serde_json::from_value(case["host"].clone()).unwrap();
    let files = matrix_files(case);
    let worker = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(25);
        open(&host, None, None, Some(&files), "matrix-mfa", 2, "cat", 2, 0, || Instant::now() > deadline).unwrap()
    });
    let deadline = Instant::now() + Duration::from_secs(20);
    let prompt = loop {
        if let Some(prompt) = auth_state().into_iter().find(|p| p.consumer_labels.values().any(|label| label == "matrix-mfa")) { break prompt; }
        assert!(Instant::now() < deadline, "two-factor password prompt timed out");
        thread::sleep(Duration::from_millis(20));
    };
    assert!(!prompt.can_remember_password, "a password prompt after partial public-key auth is ineligible");
    auth_respond(&prompt.transport_id, &prompt.prompt_id, base["linux"]["password"].as_str().unwrap().into(), false).unwrap();
    let mut mfa = worker.join().unwrap();
    event(&mfa.channel, 102);
    mfa.input.as_mut().unwrap().write_all(b"two-factor-ok\n").unwrap();
    assert_eq!(read_bytes(mfa.output.as_ref().unwrap(), 14, &mfa.channel), b"two-factor-ok\n");
    let case = &plan["cases"]["certificate"];
    let host: SshHost = serde_json::from_value(case["host"].clone()).unwrap();
    let files = matrix_files(case);
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut certificate = open(&host, None, None, Some(&files), "matrix-host-certificate", 2, "cat", 2, 0, || Instant::now() > deadline).unwrap();
    event(&certificate.channel, 102);
    certificate.input.as_mut().unwrap().write_all(b"certificate-ok\n").unwrap();
    assert_eq!(read_bytes(certificate.output.as_ref().unwrap(), 15, &certificate.channel), b"certificate-ok\n");
    assert_eq!(certificate.channel.effective_config().get("hostkeyalgorithms").unwrap(), &["ssh-ed25519-cert-v01@openssh.com"]);
    println!("real sshd publickey/password two-factor authentication and CA host-certificate trust succeeded");
}

#[test]
#[ignore = "Requires isolated shared-matrix.py sshd variants"]
fn shared_matrix_channel_refusals_preserve_siblings() {
    let plan = matrix_plan();
    for name in ["maxsessions", "subsystem"] {
        let case = &plan["cases"][name];
        let host: SshHost = serde_json::from_value(case["host"].clone()).unwrap();
        let files = matrix_files(case);
        let deadline = Instant::now() + Duration::from_secs(20);
        let mut first = open(&host, None, None, Some(&files), "matrix-refusal-sibling", 2, "cat", 2, 0, || Instant::now() > deadline).unwrap();
        event(&first.channel, 102);
        let (kind, command) = if name == "subsystem" { (3, "sftp") } else { (2, "cat") };
        let refused = open(&host, None, None, Some(&files), "matrix-refused", kind, command, kind, 0, || Instant::now() > deadline).unwrap();
        assert_eq!(refused.channel.pid(), first.channel.pid());
        loop {
            if let Some(report) = refused.channel.event().unwrap() {
                assert_ne!(report.op, 102, "refused channel must never become ready");
                if report.op == 105 { break; }
            }
            assert!(Instant::now() < deadline, "server refusal report timed out");
            thread::sleep(Duration::from_millis(10));
        }
        first.input.as_mut().unwrap().write_all(b"sibling-alive\n").unwrap();
        assert_eq!(read_bytes(first.output.as_ref().unwrap(), 14, &first.channel), b"sibling-alive\n");
        let pid = first.channel.pid();
        first.channel.close();
        thread::sleep(Duration::from_millis(100));
        let retry = open(&host, None, None, Some(&files), "matrix-after-refusal", 2, "printf retry-ok", 2, 0, || Instant::now() > deadline).unwrap();
        event(&retry.channel, 102);
        assert_eq!(retry.channel.pid(), pid);
        assert_eq!(read_bytes(retry.output.as_ref().unwrap(), 8, &retry.channel), b"retry-ok");
        println!("{name} refusal stayed on its channel, sibling continued, and a later channel reused the transport");
    }
}

#[test]
#[ignore = "Requires isolated shared-matrix.py agent and X11 endpoints"]
fn shared_matrix_agent_and_x11_data_channels() {
    let plan = matrix_plan();
    let case = &plan["cases"]["features"];
    let host: SshHost = serde_json::from_value(case["host"].clone()).unwrap();
    let files = matrix_files(case);
    let deadline = Instant::now() + Duration::from_secs(25);
    let mut terminal = open(&host, None, None, Some(&files), "matrix-agent-x11", 1, case["command"].as_str().unwrap(), 1,
        (80 << 16) | 24, || Instant::now() > deadline).unwrap();
    event(&terminal.channel, 102);
    let expected = case["expected"].as_str().unwrap().as_bytes();
    let output = terminal.output.as_ref().unwrap().try_clone().unwrap();
    let marker = b"MATRIX-FEATURE-BEGIN\n";
    let mut prefix = Vec::new();
    while !prefix.ends_with(marker) {
        assert!(prefix.len() < 8192, "terminal preamble exceeded fixture budget");
        prefix.extend(read_bytes(&output, 1, &terminal.channel));
    }
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), expected.len(), &terminal.channel), expected);
    let tool = open(&host, None, None, Some(&files), "matrix-feature-tool", 2, "printf tool-independent", 2, 0, || Instant::now() > deadline).unwrap();
    event(&tool.channel, 102);
    assert_eq!(tool.channel.pid(), terminal.channel.pid());
    assert_eq!(read_bytes(tool.output.as_ref().unwrap(), 16, &tool.channel), b"tool-independent");
    terminal.input.as_mut().unwrap().write_all(b"feature-terminal-alive\n").unwrap();
    assert_eq!(read_bytes(terminal.output.as_ref().unwrap(), 23, &terminal.channel), b"feature-terminal-alive\n");
    println!("real sshd Agent identities and authenticated X11 setup traversed independent forwarded channels beside tool exec");
}

#[test]
#[ignore = "Requires isolated shared-matrix.py controllable TCP proxy"]
fn shared_matrix_network_pause_reset_restart_and_master_cleanup() {
    let plan = matrix_plan();
    let case = &plan["cases"]["network"];
    let host: SshHost = serde_json::from_value(case["host"].clone()).unwrap();
    let files = matrix_files(case);
    let control = |action: &str| {
        let mut stream = std::net::TcpStream::connect(plan["proxyControl"].as_str().unwrap()).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(15))).unwrap();
        stream.write_all(format!("{action}\n").as_bytes()).unwrap();
        let mut response = [0; 3]; stream.read_exact(&mut response).unwrap();
        assert_eq!(&response, b"ok\n");
    };
    let open_echo = |expected| {
        let deadline = Instant::now() + Duration::from_secs(25);
        open_checked(&host, None, None, Some(&files), "matrix-network", None, 2, "cat", 2, 0, expected, || Instant::now() > deadline).unwrap()
    };
    let mut first = open_echo(None);
    event(&first.channel, 102);
    let pid = first.channel.pid();
    let context = first.channel.security_context();
    control("pause");
    thread::sleep(Duration::from_secs(32));
    assert!(first.channel.transport.alive.load(Ordering::Acquire));
    assert_eq!(first.channel.pid(), pid);
    assert!(first.channel.transport.suspect_since.lock().unwrap().is_some(), "missed real keepalive should enter suspect grace");
    control("resume");
    first.input.as_mut().unwrap().write_all(b"same-transport-resumed\n").unwrap();
    assert_eq!(read_bytes(first.output.as_ref().unwrap(), 23, &first.channel), b"same-transport-resumed\n");
    control("cut");
    let deadline = Instant::now() + Duration::from_secs(15);
    while first.channel.transport.alive.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline, "hard reset did not invalidate old epoch");
        thread::sleep(Duration::from_millis(20));
    }
    first.channel.transport.wait_for_cleanup();
    let mut second = open_echo(Some(&context));
    event(&second.channel, 102);
    assert_ne!(second.channel.pid(), pid);
    assert_ne!(first.channel.epoch(), second.channel.epoch());
    second.input.as_mut().unwrap().write_all(b"after-reset\n").unwrap();
    assert_eq!(read_bytes(second.output.as_ref().unwrap(), 12, &second.channel), b"after-reset\n");
    control("restart");
    let deadline = Instant::now() + Duration::from_secs(15);
    while second.channel.transport.alive.load(Ordering::Acquire) {
        assert!(Instant::now() < deadline, "server restart did not invalidate epoch");
        thread::sleep(Duration::from_millis(20));
    }
    let third = open_echo(Some(&context));
    event(&third.channel, 102);
    let epoch = third.channel.epoch().to_owned();
    expire_transport(third.channel.transport_id(), &epoch);
    third.channel.transport.wait_for_cleanup();
    assert!(!third.channel.transport.alive.load(Ordering::Acquire));
    let fourth = open_echo(Some(&context));
    event(&fourth.channel, 102);
    assert_ne!(fourth.channel.epoch(), epoch);
    println!("32s packet pause retained the original channel through suspect grace, reset/server restart/master termination each cleaned the old epoch before a matching-context reopen");
}
