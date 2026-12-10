//! Explicitly invoked read-only acceptance against a supplied isolated config.
use super::*;

#[test]
#[ignore]
fn jump_readonly_native_fixture() {
    use std::io::{Read,Write};
    let plan:serde_json::Value=serde_json::from_slice(&std::fs::read(std::env::var_os("SUTERM_JUMP_READONLY_PLAN").expect("explicit test plan")).unwrap()).unwrap();
    let alias=plan["alias"].as_str().unwrap();
    let host:SshHost=serde_json::from_value(serde_json::json!({"id":format!("jump-readonly:{alias}"),"address":alias,"port":22,"user":"root","sshAlias":alias})).unwrap();
    let files=crate::tool_jobs::ConnectionFiles{config:PathBuf::from(plan["config"].as_str().unwrap()),known_hosts:None,fail_after_spawn:false};
    let open=|kind,command:&str| {
        let start=std::time::Instant::now();
        crate::ssh_shared::open_checked(&host,None,None,Some(&files),"跳板只读验收",None,kind,command,kind,if kind==1 {(100<<16)|30}else{0},None,||start.elapsed()>Duration::from_secs(25)).unwrap()
    };
    let protect=|channel:std::sync::Arc<crate::ssh_shared::SharedChannel>| {
        let (sender,receiver)=std::sync::mpsc::channel::<()>();
        std::thread::spawn(move||{if receiver.recv_timeout(Duration::from_secs(20)).is_err(){channel.close();}});
        sender
    };
    let exec=open(2,"echo $SSH_CONNECTION");let exec_done=protect(exec.channel.clone());
    let mut output=String::new();exec.output.unwrap().take(16384).read_to_string(&mut output).unwrap();
    let (ip,port)=egress::connection(&output).unwrap();let _=exec_done.send(());
    let sftp=open(3,"sftp");assert_eq!(exec.channel.transport_id(),sftp.channel.transport_id());
    let sftp_done=protect(sftp.channel.clone());let mut input=sftp.input.unwrap();let mut output=sftp.output.unwrap();
    fn packet(input:&mut std::fs::File,bytes:&[u8]) {input.write_all(&(bytes.len() as u32).to_be_bytes()).unwrap();input.write_all(bytes).unwrap();input.flush().unwrap();}
    fn response(output:&mut std::fs::File)->Vec<u8>{let mut length=[0;4];output.read_exact(&mut length).unwrap();let n=u32::from_be_bytes(length) as usize;assert!(n>0&&n<=256*1024);let mut bytes=vec![0;n];output.read_exact(&mut bytes).unwrap();bytes}
    fn request(kind:u8,id:u32,value:&[u8])->Vec<u8>{let mut bytes=vec![kind];bytes.extend_from_slice(&id.to_be_bytes());bytes.extend_from_slice(&(value.len() as u32).to_be_bytes());bytes.extend_from_slice(value);bytes}
    packet(&mut input,&[1,0,0,0,3]);assert_eq!(response(&mut output)[0],2);
    packet(&mut input,&request(16,1,b"."));let realpath=response(&mut output);assert_eq!(realpath[0],104);
    packet(&mut input,&request(11,2,b"."));let handle=response(&mut output);assert_eq!(handle[0],102);let n=u32::from_be_bytes(handle[5..9].try_into().unwrap()) as usize;let handle=&handle[9..9+n];
    packet(&mut input,&request(12,3,handle));let entries=response(&mut output);assert_eq!(entries[0],104);
    let entry_count=u32::from_be_bytes(entries[5..9].try_into().unwrap());
    packet(&mut input,&request(4,4,handle));let status=response(&mut output);assert_eq!(status[0],101);assert_eq!(&status[5..9],&[0,0,0,0]);let _=sftp_done.send(());
    let terminal=open(1,"");assert_eq!(terminal.channel.transport_id(),exec.channel.transport_id());let terminal_done=protect(terminal.channel.clone());
    terminal.input.unwrap().write_all(b"printf '__SUTERM_JUMP_RO__%s\\n' \"$SSH_CONNECTION\"; exit\n").unwrap();
    let mut text=String::new();terminal.output.unwrap().take(32768).read_to_string(&mut text).unwrap();
    let marker=text.lines().filter_map(|line|line.split_once("__SUTERM_JUMP_RO__").and_then(|(_,rest)|egress::connection(rest).ok())).next().expect("remote PTY shell marker");assert_eq!(marker.0,ip);let _=terminal_done.send(());
    terminal.channel.close();sftp.channel.close();exec.channel.close();
    std::fs::write(plan["output"].as_str().unwrap(),serde_json::to_vec(&serde_json::json!({"sourceIp":ip.to_string(),"targetPort":port,"sftpReadDirectory":true,"directoryEntryCount":entry_count,"terminalPty":true,"sharedTransport":true})).unwrap()).unwrap();
}
