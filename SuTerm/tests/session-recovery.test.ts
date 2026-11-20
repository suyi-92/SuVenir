import {test} from "node:test";
import assert from "node:assert/strict";
import {createRecoveryRecord,managedSessionFor,quoteRemoteArgument,targetMatchesRecord,parseRecoveryStorage,parseTmuxSessions,endTmuxCommand,saveRecoveryRecords,readRecoveryStorage,validTmuxIdentity,listTmuxCommand} from "../src/session-recovery.ts";
const host={id:"host",name:"Test",address:"127.0.0.1",port:22,user:"tester",group:"test",note:""};
const tmux={sessionId:"工作台 'shell'",identity:"123:456:$7",attached:0,windows:1};
function store(raw:string|null=null){let value=raw,writes=0;return {access:{storage:{getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;writes++;}},withLock:async<T>(action:()=>T)=>action()},get value(){return value;},get writes(){return writes;}};}
test("recoverable records bind target/account, preserve generation and quote exact names",()=>{
  const record=createRecoveryRecord(host,"test",tmux);
  const proxied={...host,useLocalProxy:true};
  const proxyRecord=createRecoveryRecord(proxied,"proxied",tmux);
  const direct={...host,sshRoute:"direct" as const};
  const directRecord=createRecoveryRecord(direct,"direct",tmux);
  const archive=parseRecoveryStorage(JSON.stringify({version:2,records:[directRecord]}));
  assert.equal(archive.status,"ready");
  assert.equal(targetMatchesRecord(archive.records[0],direct),true);
  assert.equal(targetMatchesRecord(directRecord,host),false);
  assert.equal(targetMatchesRecord(directRecord,proxied),false);
  assert.equal(targetMatchesRecord(record,direct),false);
  assert.equal(targetMatchesRecord(proxyRecord,proxied),true);
  assert.equal(targetMatchesRecord(proxyRecord,host),false);
  assert.equal(targetMatchesRecord(record,host),true);
  for(const changed of [{...host,user:"other"},{...host,address:"elsewhere"},{...host,port:23},{...host,sshAlias:"other"},{...host,useLocalProxy:true}])assert.equal(targetMatchesRecord(record,changed),false);
  assert.deepEqual(managedSessionFor(record),{action:"attach",sessionId:tmux.sessionId,identity:"123:456:$7"});
  assert.equal(quoteRemoteArgument("a'b"),"'a'\\''b'");
  const command=endTmuxCommand(record);assert.ok(command.includes("kill-session -t '$7'"));assert.ok(command.includes("123:456:$7"));assert.ok(command.includes("#{session_id}"));
  assert.throws(()=>managedSessionFor({...record,state:"ended"}));
});
test("list parser requires complete bounded rows and returns server identity",()=>{
  assert.deepEqual(parseTmuxSessions(`SUTERM_TMUX_LIST_V3\n${tmux.sessionId}|123:456:$7|0|1\nSUTERM_TMUX_LIST_END\n`),[tmux]);
  assert.ok(listTmuxCommand.includes("#{session_name}|#{session_created}:#{pid}:#{session_id}|#{session_attached}|#{session_windows}"));
  assert.ok(listTmuxCommand.includes("LC_ALL=C tmux -u list-sessions"));
  assert.equal(listTmuxCommand.includes("\t"),false);
  for(const output of ["", "SUTERM_TMUX_LIST_V3\n", "SUTERM_TMUX_LIST_V3\nx|old|0|1\nSUTERM_TMUX_LIST_END\n", "SUTERM_TMUX_LIST_V3\nx|1:2:$1|0|1\nx|1:2:$1|0|1\nSUTERM_TMUX_LIST_END\n", "SUTERM_TMUX_LIST_V2\nx\t1:2:$1\t0\t1\nSUTERM_TMUX_LIST_END\n", "SUTERM_TMUX_LIST_V3\nsuterm-name_123:456:$0_1_1\nSUTERM_TMUX_LIST_END\n"])assert.throws(()=>parseTmuxSessions(output));
});
test("printable list framing preserves delimiters inside session names by reading metadata from the right",()=>{
  for(const sessionId of ["editor|", "|editor", "||", "工作台| 'shell' |123-456-$7|0|1"]){
    const expected={...tmux,sessionId};
    assert.deepEqual(parseTmuxSessions(`SUTERM_TMUX_LIST_V3\n${sessionId}|123:456:$7|0|1\nSUTERM_TMUX_LIST_END\n`),[expected]);
  }
});
test("independent archive protects invalid/future data and detects stale writers",async()=>{
  const record=createRecoveryRecord(host,"test",tmux),fresh=store();
  assert.equal(readRecoveryStorage(fresh.access).records.length,0);assert.ok((await saveRecoveryRecords([record],null,fresh.access)).ok);assert.equal(parseRecoveryStorage(fresh.value).records[0].tmuxIdentity,"123:456:$7");assert.equal(JSON.parse(fresh.value!).version,2);
  assert.equal((await saveRecoveryRecords([],null,fresh.access)).ok,false);assert.equal(fresh.writes,1);
  for(const raw of ["bad",JSON.stringify({version:3,records:[record]}),JSON.stringify({version:1,records:[{...record,layout:{workspace:{},sessions:[]}}]})]){
    const bad=store(raw);assert.equal(parseRecoveryStorage(raw).raw,raw);assert.equal((await saveRecoveryRecords([record],raw,bad.access)).ok,false);assert.equal(bad.value,raw);assert.equal(bad.writes,0);
  }
});
test("legacy identity remains preserved and blocks recovery until explicit verification",async()=>{
  const record={...createRecoveryRecord(host,"old",tmux),tmuxIdentity:"123:456"};
  const original=JSON.stringify({version:1,records:[record]}),legacy=store(original),loaded=readRecoveryStorage(legacy.access);
  assert.equal(loaded.status,"ready");assert.equal(loaded.raw,original);assert.equal(legacy.writes,0);
  assert.equal(loaded.records[0].state,"unverified");assert.equal(loaded.records[0].requiresVerification,true);assert.equal(loaded.records[0].tmuxIdentity,"123:456");
  assert.throws(()=>managedSessionFor(loaded.records[0]));assert.throws(()=>endTmuxCommand(loaded.records[0]));
  assert.ok((await saveRecoveryRecords(loaded.records,original,legacy.access)).ok);
  assert.equal(JSON.parse(legacy.value!).version,2);assert.throws(()=>managedSessionFor(readRecoveryStorage(legacy.access).records[0]));
});
test("same-name same-second recreation has a different immutable session identity",()=>{
  const before={sessionId:"editor",identity:"123:456:$7",attached:0,windows:1},after={...before,identity:"123:456:$8"};
  assert.ok(validTmuxIdentity(before.identity));assert.ok(validTmuxIdentity(after.identity));assert.notEqual(before.identity,after.identity);
  const command=endTmuxCommand(createRecoveryRecord(host,"editor",before));
  assert.ok(command.includes("kill-session -t '$7'"));assert.equal(command.includes("kill-session -t '=editor'"),false);assert.equal(command.includes("'$8'"),false);
});

test("default authentication recovery binds configuration revision for concrete hosts and aliases",()=>{
  for (const target of [host,{...host,sshAlias:"worker-17"}]) {
    const record=createRecoveryRecord(target,"reviewed",tmux,null,"revision-a");
    assert.equal(record.target.configRevision,"revision-a");
    assert.equal(targetMatchesRecord(record,target,"revision-a"),true);
    assert.equal(targetMatchesRecord(record,target,"revision-b"),false);
  }
  const isolated=createRecoveryRecord({...host,auth:"dedicated",keyPath:"key"},"isolated",tmux,null,"revision-a");
  assert.equal(isolated.target.configRevision,undefined);
});
