use super::{config, home_directory, ssh_binary};
use serde::Serialize;
use std::net::IpAddr;
use std::time::{Duration, Instant};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Measurement {
    ip: Option<String>,
    port: Option<u16>,
    elapsed_ms: u128,
    error: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    builtin: Measurement,
    system: Measurement,
    matches: bool,
    command: Option<String>,
}

pub(super) fn connection(text: &str) -> Result<(IpAddr, u16), String> {
    let records: Vec<_> = text
        .lines()
        .filter_map(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            if fields.len() != 4 {
                return None;
            }
            Some((
                fields[0].parse::<IpAddr>().ok()?,
                fields[1].parse::<u16>().ok()?,
                fields[2].parse::<IpAddr>().ok()?,
                fields[3].parse::<u16>().ok()?,
            ))
        })
        .collect();
    if records.len() != 1 || records[0].1 == 0 || records[0].3 == 0 {
        return Err("未取得唯一有效的 SSH_CONNECTION，无法核验出口。".into());
    }
    Ok((records[0].0, records[0].3))
}

fn measurement_arguments(alias: &str) -> Vec<std::ffi::OsString> {
    [
        "-T",
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=yes",
        "-o",
        "UpdateHostKeys=no",
        "-o",
        "ClearAllForwardings=yes",
        "-o",
        "PermitLocalCommand=no",
        "-o",
        "ForkAfterAuthentication=no",
        alias,
        "echo $SSH_CONNECTION",
    ]
    .into_iter()
    .map(Into::into)
    .collect()
}

fn measure(binary: &std::path::Path, alias: &str) -> Measurement {
    let started = Instant::now();
    let args = measurement_arguments(alias);
    match config::validate::run(binary, &args, Duration::from_secs(25))
        .and_then(|text| connection(&text))
    {
        Ok((ip, port)) => Measurement {
            ip: Some(ip.to_string()),
            port: Some(port),
            elapsed_ms: started.elapsed().as_millis(),
            error: None,
        },
        Err(error) => Measurement {
            ip: None,
            port: None,
            elapsed_ms: started.elapsed().as_millis(),
            error: Some(if error.contains("administratively prohibited") {
                format!("{error}\n跳板拒绝 TCP 转发，请核对 AllowTcpForwarding、PermitOpen 和认证密钥限制。")
            } else {
                error
            }),
        },
    }
}

#[cfg(windows)]
fn measure_builtin(alias: &str) -> Measurement {
    let started = Instant::now();
    let result = (|| -> Result<(IpAddr, u16), String> {
        let host:super::SshHost=serde_json::from_value(serde_json::json!({"address":alias,"port":22,"user":"root","sshAlias":alias,
            "batchProbe":true,"connectionGeneration":format!("egress-{}",crate::tool_jobs::process::capability().map_err(|e|e.to_string())?)})).map_err(|e|e.to_string())?;
        let opened = crate::ssh_shared::open_checked(
            &host,
            None,
            None,
            None,
            "双端出口只读核验",
            None,
            2,
            "echo $SSH_CONNECTION",
            2,
            0,
            None,
            || started.elapsed() > Duration::from_secs(25),
        )?;
        let channel = opened.channel;
        let (done, wait) = std::sync::mpsc::channel::<()>();
        let watcher = channel.clone();
        std::thread::spawn(move || {
            if wait.recv_timeout(Duration::from_secs(25)).is_err() {
                watcher.close();
            }
        });
        let outcome = (|| {
            let mut output = String::new();
            use std::io::Read;
            let errors = opened.error.map(|file| {
                std::thread::spawn(move || {
                    let mut text = String::new();
                    let _ = file.take(16384).read_to_string(&mut text);
                    text
                })
            });
            opened
                .output
                .ok_or("缺少 SSH 输出")?
                .take(16384)
                .read_to_string(&mut output)
                .map_err(|e| e.to_string())?;
            let mut code = None;
            loop {
                if started.elapsed() > Duration::from_secs(25) {
                    return Err("内置连接核验超时".into());
                }
                if let Some(event) = channel.event()? {
                    if event.op == 104 {
                        code = Some(event.value);
                    }
                    if event.op == 103 {
                        if event.value != u32::MAX {
                            code = Some(event.value);
                        }
                        break;
                    }
                    if event.op == 105 {
                        return Err("远端拒绝核验命令".into());
                    }
                } else {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            let diagnostics = errors.and_then(|t| t.join().ok()).unwrap_or_default();
            if code != Some(0) {
                return Err(format!("内置 SSH 未成功完成核验：{}", diagnostics.trim()));
            }
            connection(&output)
        })();
        channel.close();
        let _ = done.send(());
        outcome
    })();
    match result {
        Ok((ip, port)) => Measurement {
            ip: Some(ip.to_string()),
            port: Some(port),
            elapsed_ms: started.elapsed().as_millis(),
            error: None,
        },
        Err(error) => Measurement {
            ip: None,
            port: None,
            elapsed_ms: started.elapsed().as_millis(),
            error: Some(if error.contains("administratively prohibited") {
                format!("{error}\n跳板拒绝 TCP 转发，请核对 AllowTcpForwarding、PermitOpen 和认证密钥限制。")
            } else {
                error
            }),
        },
    }
}

#[cfg(not(windows))]
fn measure_builtin(_alias: &str) -> Measurement {
    Measurement {
        ip: None,
        port: None,
        elapsed_ms: 0,
        error: Some("内置连接核验需要 Windows 桌面应用".into()),
    }
}

fn measure_both(
    builtin: impl FnOnce() -> Measurement + Send,
    system: impl FnOnce() -> Measurement,
) -> Result<(Measurement, Measurement), String> {
    std::thread::scope(|scope| {
        let builtin = scope.spawn(builtin);
        let system = system();
        builtin
            .join()
            .map(|result| (result, system))
            .map_err(|_| "内置出口核验线程异常".into())
    })
}

#[tauri::command]
pub async fn ssh_egress_check(alias: String, expected_revision: String) -> Result<Report, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if alias.is_empty() || alias.starts_with(['-','!']) || alias.chars().any(|c|c.is_control()||c.is_whitespace()) {return Err("无效 SSH 别名".into());}
        if super::selected_config_file()?.is_some() {return Err("当前使用自选 SSH 配置。此工具核验标准 config 与裸 ssh 命令，请在标准配置模式下使用。".into());}
        let home=home_directory().ok_or("无法确定 SSH 用户目录")?;
        let before=config::discover(Some(&home));
        if before.revision!=expected_revision {return Err("SSH 配置已变化，请刷新后重新核验。".into());}
        if !before.writable || !before.hosts.iter().any(|h|h.alias==alias) {return Err("配置包含未能安全解析的条件，或别名尚未同步。请先核对 SSH 配置。".into());}
        let system=ssh_binary().ok_or("找不到系统 OpenSSH")?;
        let (first,second)=measure_both(||measure_builtin(&alias),||measure(&system,&alias))?;
        if config::discover(Some(&home)).revision!=before.revision {return Err("核验期间 SSH 配置发生变化，本次结果已作废。".into());}
        let matches=first.ip.is_some() && first.ip==second.ip && first.port==second.port;
        let configured_port=before.hosts.iter().find(|h|h.alias==alias).ok_or("目标别名已失效")?.port;
        let command=if matches {
            let ip=first.ip.as_ref().unwrap(); let prefix=if ip.parse::<IpAddr>().unwrap().is_ipv4(){32}else{128};
            Some(format!("ufw allow from {ip}/{prefix} to any port {} proto tcp",configured_port))
        }else{None};
        Ok(Report {builtin:first,system:second,matches,command})
    }).await.map_err(|e|e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn readonly_arguments_disable_configured_forwarding_and_local_commands() {
        let args = measurement_arguments("target");
        for value in [
            "ClearAllForwardings=yes",
            "PermitLocalCommand=no",
            "BatchMode=yes",
            "StrictHostKeyChecking=yes",
            "UpdateHostKeys=no",
            "ForkAfterAuthentication=no",
        ] {
            assert!(args.iter().any(|v| v == value));
        }
        assert_eq!(args.last().unwrap(), "echo $SSH_CONNECTION");
    }
    #[test]
    fn builtin_and_system_measurements_start_concurrently() {
        let (ready_tx, ready_rx) = std::sync::mpsc::channel();
        let (go_tx, go_rx) = std::sync::mpsc::channel();
        let value = || Measurement {
            ip: Some("192.0.2.1".into()),
            port: Some(22),
            elapsed_ms: 0,
            error: None,
        };
        let pair = measure_both(
            move || {
                ready_tx.send(()).unwrap();
                go_rx.recv_timeout(Duration::from_secs(2)).unwrap();
                value()
            },
            || {
                ready_rx.recv_timeout(Duration::from_secs(2)).unwrap();
                go_tx.send(()).unwrap();
                value()
            },
        )
        .unwrap();
        assert_eq!(pair.0.ip, pair.1.ip);
    }
    #[test]
    fn parses_real_ip_families_and_rejects_ambiguous_output() {
        assert_eq!(
            connection("banner\n203.0.113.9 45001 192.0.2.1 2222\n").unwrap(),
            ("203.0.113.9".parse().unwrap(), 2222)
        );
        assert_eq!(
            connection("2001:db8::2 45001 2001:db8::1 22").unwrap().1,
            22
        );
        assert!(connection("ip 1 ip 22").is_err());
        assert!(connection("192.0.2.1 2 192.0.2.2 22\n192.0.2.1 2 192.0.2.2 22").is_err());
    }
}
