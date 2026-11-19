import {test} from "node:test";
import assert from "node:assert/strict";
import {discoveredForwardAddress,PortForwardManager} from "../src/port-forwarding.ts";
import {listenerDiscoveryTarget} from "../src/linux-listeners.ts";
const host={id:"host",name:"Test",address:"127.0.0.1",port:22,user:"tester",group:"test",note:""};
const rule={id:"one",name:"one",hostId:host.id,kind:"local" as const,localPort:1080,target:"localhost",targetPort:80,autoStart:false,autoReconnect:true};
class Tools {
  jobs:any[]=[];starts:any[]=[];cancels:string[]=[];listeners=new Set<()=>void>();
  getSnapshot=()=>this.jobs;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>this.listeners.delete(listener);};
  startForward=(target:typeof host,key:string|null,options:any)=>{this.starts.push(options);this.jobs.push({id:options.id,owner:"forward",host:target,status:"starting",output:[],prompts:[],result:null,error:""});this.publish();};
  cancel=(id:string)=>{this.cancels.push(id);this.update(id,{status:"cancelling"});};
  update(id:string,patch:any){this.jobs=this.jobs.map(job=>job.id===id?{...job,...patch}:job);this.publish();}
  publish(){for(const listener of this.listeners)listener();}
}
test("automatic starts are opt-in and startup waits until the first enabled configuration",context=>{
  context.mock.timers.enable({apis:["setTimeout","Date"]});
  const tools=new Tools(),manager=new PortForwardManager(tools);
  const configuration={rules:[{...rule,autoStart:true}],hosts:[host],commonKeyPath:null,hostMessage:()=>"",enabled:false};
  manager.configure(configuration);context.mock.timers.tick(1);assert.equal(tools.starts.length,0);
  manager.configure({...configuration,enabled:true});context.mock.timers.tick(1);assert.equal(tools.starts.length,1);
  manager.stopAll();tools.update(tools.starts[0].id,{status:"finished",result:{reason:"cancelled"}});
  manager.configure({...configuration,enabled:true});context.mock.timers.tick(60000);assert.equal(tools.starts.length,1);manager.dispose();
});
test("retry waits for finished cleanup and manual stop invalidates the timer",context=>{
  context.mock.timers.enable({apis:["setTimeout","Date"]});
  const tools=new Tools(),manager=new PortForwardManager(tools);manager.start(rule,host,null);
  const first=tools.starts[0].id;tools.update(first,{status:"cancelling"});context.mock.timers.tick(60000);assert.equal(tools.starts.length,1);
  tools.update(first,{status:"finished",result:{reason:"failed"}});assert.ok(manager.getSnapshot()[0].retryAt);
  context.mock.timers.tick(999);assert.equal(tools.starts.length,1);manager.stop(rule.id);context.mock.timers.tick(60000);assert.equal(tools.starts.length,1);
  manager.start(rule,host,null);const second=tools.starts[1].id;assert.notEqual(second,first);
  tools.update(first,{status:"finished",result:{reason:"failed"}});assert.equal(manager.getSnapshot()[0].jobId,second);
  tools.update(second,{status:"finished",result:{reason:"cancelled"}});context.mock.timers.tick(60000);assert.equal(tools.starts.length,2);manager.dispose();
});
test("configuration and target changes cancel the old intent without delayed replay",context=>{
  context.mock.timers.enable({apis:["setTimeout","Date"]});
  const tools=new Tools(),manager=new PortForwardManager(tools),configuration={rules:[rule],hosts:[host],commonKeyPath:null,hostMessage:()=>"",enabled:true};
  manager.configure(configuration);manager.start(rule,host,null);const first=tools.starts[0].id;
  manager.configure({...configuration,hosts:[{...host,user:"changed"}]});assert.deepEqual(tools.cancels,[]);
  assert.equal(manager.getSnapshot()[0].host.user,"tester");
  tools.update(first,{status:"finished",result:{reason:"failed"}});context.mock.timers.tick(60000);assert.equal(tools.starts.length,1);manager.dispose();
});
test("automatic scheduler bounds simultaneous authentication starts",context=>{
  context.mock.timers.enable({apis:["setTimeout","Date"]});
  const tools=new Tools(),manager=new PortForwardManager(tools);
  manager.configure({rules:[1,2,3].map(number=>({...rule,id:String(number),localPort:1080+number,autoStart:true})),hosts:[host],commonKeyPath:null,hostMessage:()=>"",enabled:true});
  context.mock.timers.tick(1);assert.equal(tools.starts.length,2);
  tools.update(tools.starts[0].id,{status:"running"});context.mock.timers.tick(1);assert.equal(tools.starts.length,3);manager.dispose();
});
test("config revision rejection ends automatic intent without retrying the changed alias",context=>{
  context.mock.timers.enable({apis:["setTimeout","Date"]});
  const tools=new Tools(),manager=new PortForwardManager(tools),aliasHost={...host,sshAlias:"prod"};
  manager.configure({rules:[rule],hosts:[aliasHost],commonKeyPath:null,hostMessage:()=>"",enabled:true,configRevision:"original"});
  manager.start(rule,aliasHost,null);assert.equal(tools.starts[0].expectedConfigRevision,"original");
  tools.update(tools.starts[0].id,{status:"finished",result:{reason:"failed",message:"[SUTERM_CONFIG_CHANGED] configuration revision changed"}});
  const snapshot=manager.getSnapshot()[0];assert.equal(snapshot.retryAt,undefined);assert.equal(snapshot.reconnectEnabled,false);assert.match(snapshot.error,/自动重连已停止/u);
  context.mock.timers.tick(120000);assert.equal(tools.starts.length,1);manager.dispose();
});
test("temporary forwarding uses the inspected target and exposes the exclusively bound port only after confirmation", context => {
  context.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const tools = new Tools(), manager = new PortForwardManager(tools);
  manager.syncRules([]);
  const target = listenerDiscoveryTarget(host, null, "test revision");
  const listener = { endpoint: "[::]:8080", target: "::1", port: 8080, processes: [] };
  manager.startDiscovered(listener, target, "test security context");
  manager.startDiscovered(listener, target, "test security context");
  const first = tools.starts[0];
  assert.equal(tools.starts.length, 1);
  assert.equal(first.expectedSecurityContext, "test security context");
  assert.equal(first.expectedConfigRevision, "test revision");
  assert.deepEqual(first.forward, { kind: "local", localPort: first.forward.localPort, target: "::1", targetPort: 8080 });
  assert.equal(discoveredForwardAddress(manager.getSnapshot()[0]), undefined);

  tools.update(first.id, { status: "finished", result: { reason: "failed", message: "此本地端口已有启动中、监听中或停止中的转发" } });
  context.mock.timers.tick(1);
  const second = tools.starts[1];
  assert.notEqual(first.forward.localPort, second.forward.localPort);
  const ready = { kind: "local", listenHost: "127.0.0.1", listenPort: second.forward.localPort, target: "::1", targetPort: 8080 };
  tools.update(second.id, { status: "running", forwardReady: { ...ready, listenHost: "0.0.0.0" } });
  assert.equal(discoveredForwardAddress(manager.getSnapshot()[0]), undefined);
  tools.update(second.id, { status: "running", forwardReady: ready });
  assert.equal(discoveredForwardAddress(manager.getSnapshot()[0]), `127.0.0.1:${ready.listenPort}`);
  manager.stop(manager.getSnapshot()[0].rule.id);
  assert.equal(discoveredForwardAddress(manager.getSnapshot()[0]), undefined);
  tools.update(second.id, { status: "finished", result: { reason: "cancelled" } });
  assert.equal(manager.getSnapshot().length, 0);
  manager.dispose();
});
