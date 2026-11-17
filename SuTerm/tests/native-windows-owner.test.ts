import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { createElement } from "react";
import { Button, TextField } from "@mono-ui/core";
import { nativeSftpChunks } from "../src/native-sftp-transport.ts";
import { decodeNativeWindowPayload } from "../src/native-window-payload.ts";

const project=resolve(dirname(fileURLToPath(import.meta.url)),"..");
const outputRoot=join(project,".local","native-windows-owner-tests");
await mkdir(outputRoot,{recursive:true});
const output=await mkdtemp(join(outputRoot,"run-"));
const bundle=await build({stdin:{resolveDir:project,sourcefile:"native-owner-test-entry.tsx",loader:"tsx",contents:"export {NativeWindowsOwner} from './src/native-windows'; export {NativeSftpMaintenanceCancel,NativeSftpMaintenanceAction,nativeViewComponents} from './src/native-view-protocol';"},bundle:true,platform:"node",format:"esm",write:false,loader:{".css":"empty"},external:["react","react-dom","react-dom/*","@mono-ui/core","@tauri-apps/api","@tauri-apps/api/*"]});
const modulePath=join(output,"owner.mjs");await writeFile(modulePath,bundle.outputFiles[0].text);
const clientBundle=await build({entryPoints:[join(project,"src","native-window-client.tsx")],bundle:true,platform:"node",format:"esm",write:false,loader:{".css":"empty"},external:["react","react-dom","react-dom/*","@mono-ui/core","@tauri-apps/api","@tauri-apps/api/*"]});
const clientModulePath=join(output,"client.mjs");await writeFile(clientModulePath,clientBundle.outputFiles[0].text);

// This is an owner-controller contract environment, not native IPC or a DOM
// renderer. Actual React/SuKit/Tauri modules remain external and unchanged;
// their invoke/transformCallback boundary reaches this closed command model.
const oldWindow=(globalThis as any).window,oldDocument=(globalThis as any).document,oldHTMLElement=(globalThis as any).HTMLElement;
let activeModel: NativeCommands;
class FocusTarget {
  isConnected=true;focuses=0;
  readonly name:string;
  constructor(name:string){this.name=name;}
  focus(){this.focuses++;(globalThis as any).document.activeElement=this;}
}
(globalThis as any).HTMLElement=FocusTarget;
(globalThis as any).document={activeElement:null};
let callbackSerial=0;
const callbacks=new Map<number,(event:unknown)=>void>();
(globalThis as any).window={
  dispatchEvent:()=>true,
  __TAURI_INTERNALS__:{
    invoke:(command:string,args:Record<string,any>)=>activeModel.invoke(command,args),
    transformCallback:(handler:(event:unknown)=>void)=>{const id=++callbackSerial;callbacks.set(id,handler);return id;},
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__:{unregisterListener:()=>undefined},
};
const {NativeWindowsOwner,NativeSftpMaintenanceCancel,NativeSftpMaintenanceAction,nativeViewComponents}=await import(pathToFileURL(modulePath).href);
const {NativeWindowBridge}=await import(pathToFileURL(clientModulePath).href);
after(()=>{(globalThis as any).window=oldWindow;(globalThis as any).document=oldDocument;(globalThis as any).HTMLElement=oldHTMLElement;});

function deferred<T=void>(){let resolve!:(value:T)=>void,reject!:(error:unknown)=>void;const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
interface Call {command:string;args:Record<string,any>;started:number;finished?:number;error?:string}
interface NativeWindow {lease:string;title:string;ownerKind:string|null;visible:boolean;minimized:boolean;focuses:number}
class NativeCommands {
  autoDisplayAck = true;
  readonly calls:Call[]=[];
  readonly windows=new Map<string,NativeWindow>();
  readonly publications:{kind:string;lease:string;title:string;clientEpoch:number;at:number}[]=[];
  readonly failures:string[]=[];
  readonly staleRejections:Call[]=[];
  readonly subscriptions=new Map<number,{event:string;handler:number}>();
  readonly packets:any[]=[];
  private clientEpochs=new Map<string,number>();
  private sequences=new Map<string,number>();
  private clientListeners=new Map<string,Set<(event:{payload:unknown})=>void>>();
  private gates: {
    command: string;
    kind: string;
    matches: (args: Record<string, any>) => boolean;
    entered: ReturnType<typeof deferred<Call>>;
    release: ReturnType<typeof deferred>;
  }[] = [];
  private listenerSerial=0;
  private requestSerial=0;
  private pending=new Map<number,{session:any;command:any;reply:ReturnType<typeof deferred<any>>}>();
  hold(command: string, kind: string, matches: (args: Record<string, any>) => boolean = () => true) {
    const gate = { command, kind, matches, entered: deferred<Call>(), release: deferred() };
    this.gates.push(gate);
    return gate;
  }
  releaseAll(){for(const gate of this.gates)gate.release.resolve();this.gates=[];}
  announceClient(kind: string) {
    for(const [id,subscription] of this.subscriptions)if(subscription.event==="native-window-client")callbacks.get(subscription.handler)?.({event:subscription.event,id,payload:kind});
  }
  displayed(notice: { session: any; lease: string; revision: number }) {
    for(const [id,subscription] of this.subscriptions)if(subscription.event==="native-window-displayed")callbacks.get(subscription.handler)?.({event:subscription.event,id,payload:structuredClone(notice)});
  }
  flushed(notice: { session: any; lease: string; nonce: string }) {
    for(const [id,subscription] of this.subscriptions)if(subscription.event==="native-window-flushed")callbacks.get(subscription.handler)?.({event:subscription.event,id,payload:structuredClone(notice)});
  }
  nativeClose(kind: string, lease: string) {
    for(const [id,subscription] of this.subscriptions)if(subscription.event==="native-window-close")callbacks.get(subscription.handler)?.({event:subscription.event,id,payload:{kind,lease}});
  }
  attachClient(kind:string){
    const epoch=(this.clientEpochs.get(kind)??1)+1;this.clientEpochs.set(kind,epoch);
    this.sequences.set(kind,0);
    this.announceClient(kind);
    return epoch;
  }
  clientTransport(kind:string){
    return{
      invoke:async(command:string,args:Record<string,unknown>={})=>this.invoke(command,{...args,kind}),
      listen:async(event:string,handler:(event:{payload:unknown})=>void)=>{const key=`${kind}:${event}`,listeners=this.clientListeners.get(key)??new Set();listeners.add(handler);this.clientListeners.set(key,listeners);return()=>listeners.delete(handler);},
    };
  }
  deliverFrame(kind:string,frame:unknown){
    const sequence=(this.sequences.get(kind)??0)+1;this.sequences.set(kind,sequence);
    const packet={session:{ownerEpoch:7,clientEpoch:this.clientEpochs.get(kind)??1,windowId:`app-${kind}`},sequence,frame:structuredClone(frame)};this.packets.push(packet);
    for(const handler of this.clientListeners.get(`${kind}:native-window-snapshot`)??[])handler({payload:packet});
  }
  async invoke(command:string,args:Record<string,any>={}){
    const call:Call={command,args:structuredClone(args),started:this.calls.length};this.calls.push(call);
    try{
      const kind=args.kind??String(args.expected?.windowId??"").replace(/^app-/,"");
      const gateIndex=this.gates.findIndex(gate=>gate.command===command&&gate.kind===kind&&gate.matches(args));
      if(gateIndex>=0){const [gate]=this.gates.splice(gateIndex,1);gate.entered.resolve(call);await gate.release.promise;}
      if(command==="native_windows_owner_register")return 7;
      if(command==="plugin:event|listen"){const id=++this.listenerSerial;this.subscriptions.set(id,{event:args.event,handler:args.handler});return id;}
      if(command==="plugin:event|unlisten"){this.subscriptions.delete(args.eventId);return;}
      if(command==="plugin:event|emit_to")return;
      if(command==="native_window_attach"){assert.ok(this.windows.has(kind),"client attach requires a registered native window");return{ownerEpoch:7,clientEpoch:this.attachClient(kind),windowId:`app-${kind}`};}
      if(command==="native_window_client_ready"){
        assert.equal(args.expected.ownerEpoch,7);assert.equal(args.expected.clientEpoch,this.clientEpochs.get(kind)??1);assert.equal(args.expected.windowId,`app-${kind}`);assert.equal(args.lease,this.windows.get(kind)?.lease);
        if(args.revision!==undefined)this.displayed({session:args.expected,lease:args.lease,revision:args.revision});
        return;
      }
      if(command==="native_window_request"){
        assert.equal(args.expected.ownerEpoch,7);assert.equal(args.expected.clientEpoch,this.clientEpochs.get(kind)??1);
        const id=++this.requestSerial,reply=deferred<any>();this.pending.set(id,{session:args.expected,command:args.command,reply});
        for(const [eventId,subscription]of this.subscriptions)if(subscription.event==="native-window-request")callbacks.get(subscription.handler)?.({event:subscription.event,id:eventId,payload:{windowId:args.expected.windowId,id}});
        return await reply.promise;
      }
      if(command==="native_windows_owner_claim"){assert.equal(args.ownerEpoch,7);const request=this.pending.get(args.id);return request?{session:request.session,command:request.command}:null;}
      if(command==="native_windows_owner_respond"){const request=this.pending.get(args.id);assert.ok(request);this.pending.delete(args.id);request.reply.resolve(args.error!=null?{ok:false,error:args.error}:{ok:true,value:args.value});return;}
      if(command==="native_windows_picker_owner"){assert.equal(args.ownerEpoch,7);return;}
      if(command==="native_windows_owner_status"){assert.equal(args.ownerEpoch,7);return{ownerEpoch:7,clientEpoch:this.clientEpochs.get(args.kind)??1,windowId:`app-${args.kind}`};}
      if(command==="native_windows_show"){
        assert.equal(args.ownerEpoch,7);assert.equal(typeof args.lease,"string");
        const old=this.windows.get(args.kind);
        this.windows.set(args.kind,{lease:args.lease,title:args.title,ownerKind:args.ownerKind??null,visible:true,minimized:false,focuses:(old?.focuses??0)+1});return;
      }
      if(command==="native_windows_update"){
        assert.equal(args.ownerEpoch,7);const old=this.windows.get(args.kind);assert.ok(old,"metadata update requires an existing native window");
        this.windows.set(args.kind,{...old,lease:args.lease,title:args.title,ownerKind:args.ownerKind??null});return;
      }
      if(command==="native_windows_hide"){
        assert.equal(args.ownerEpoch,7);const current=this.windows.get(args.kind);assert.ok(current);assert.equal(args.lease,current.lease,"a stale hide must never hide a newer native lease");current.visible=false;return;
      }
      if(command==="native_windows_owner_publish"){
        const kind=String(args.expected.windowId).replace(/^app-/,"");assert.equal(args.expected.ownerEpoch,7);
        if(args.expected.clientEpoch!==(this.clientEpochs.get(kind)??1))throw new Error("NATIVE_WINDOW_STALE_SESSION");
        if(args.frame.type==="view"){
          const current=this.windows.get(kind);assert.ok(current,"view publication requires native metadata");assert.equal(args.frame.view.lease,current.lease,"new content must not publish before its native lease is registered");
          this.publications.push({kind,lease:args.frame.view.lease,title:args.frame.view.title,clientEpoch:args.expected.clientEpoch,at:this.calls.length});
        }
        this.deliverFrame(kind,args.frame);
        if(this.autoDisplayAck&&["view","commit"].includes(args.frame.type))this.displayed({session:args.expected,lease:args.frame.view?.lease??this.windows.get(kind)!.lease,revision:args.frame.revision});
        return;
      }
      throw new Error(`Unexpected owner-contract command: ${command}`);
    }catch(error){call.error=String(error);if(call.error==="Error: NATIVE_WINDOW_STALE_SESSION")this.staleRejections.push(call);else this.failures.push(String(error));throw error;}
    finally{call.finished=this.calls.length;}
  }
}
const tick=()=>new Promise<void>(resolve=>setImmediate(resolve));
async function until(predicate:()=>boolean,message:string){const start=Date.now();while(!predicate()){if(Date.now()-start>3000)throw Error(message);await tick();}}
function descriptor(kind:string,mountToken:string,sourceKey:string,onOpenChange:(open:boolean)=>void=()=>undefined,extra:Record<string,unknown>={}){
  return{kind,mountToken,sourceKey,title:`${kind}:${sourceKey}`,children:sourceKey,open:true,modal:kind!=="sftp",onOpenChange,...extra};
}
function capability(view:any,label:string):string|undefined{
  let found:string|undefined;
  const walk=(value:any)=>{
    if(Array.isArray(value)){for(const child of value)walk(child);}
    else if(value&&typeof value==="object"){
      if(value.$native==="element"&&value.props.children===label)found=value.props.onClick?.id;
      for(const child of Object.values(value))if(child&&typeof child==="object")walk(child);
    }
  };
  walk(view.tree);return found;
}
async function withOwner(name:string,action:(owner:any,model:NativeCommands)=>Promise<void>,expectedFailures:string[]=[],options:{compression?:boolean}={}){
  const model=new NativeCommands();activeModel=model;(globalThis as any).document.activeElement=null;
  // The existing multipart cases exercise the supported plain fallback path.
  // Compression is opted into explicitly by its owner-to-client contracts.
  const originalCompressionStream=globalThis.CompressionStream;
  if(!options.compression)(globalThis as any).CompressionStream=undefined;
  const owner=new NativeWindowsOwner();let failure:string|undefined;
  try{await owner.start();await action(owner,model);assert.deepEqual(model.failures,expectedFailures);}
  catch(error){failure=String((error as Error).stack??error);throw error;}
  finally{model.releaseAll();owner.dispose();(globalThis as any).CompressionStream=originalCompressionStream;await tick();await writeFile(join(output,`${name}.json`),JSON.stringify({scope:"Actual main owner class and optional actual client bridge with native-command model; not native IPC, Windows focus or minimization evidence",failure,calls:model.calls,publications:model.publications,packets:model.packets,windows:Object.fromEntries(model.windows),modelFailures:model.failures},null,2));}
}

test("editor flush accepts reordered session fields and rejects stale identities", async () => {
  await withOwner("editor-flush-session-fields", async (owner, model) => {
    owner.update(descriptor("sftp-editor", "editor-mount", "doc-a", () => {}, { modal: false }));
    await until(() => model.publications.some(item => item.kind === "sftp-editor"), "editor view was not published");
    let completed = false;
    const flushing = owner.flushInputs().then(() => { completed = true; });
    await until(() => model.calls.some(call => call.command === "plugin:event|emit_to" && call.args.event === "native-window-flush"), "editor flush request was not emitted");
    const request = model.calls.find(call => call.command === "plugin:event|emit_to" && call.args.event === "native-window-flush")!.args.payload;
    for (const change of [{ ownerEpoch: 6 }, { clientEpoch: 0 }, { windowId: "app-sftp" }]) {
      model.flushed({ ...request, session: { ...request.session, ...change } });
      await tick();
      assert.equal(completed, false);
    }
    model.flushed({ ...request, lease: "old-lease" });
    model.flushed({ ...request, nonce: "old-nonce" });
    await tick();
    assert.equal(completed, false);
    const { clientEpoch, ownerEpoch, windowId } = request.session;
    model.flushed({ ...request, session: { clientEpoch, ownerEpoch, windowId } });
    await flushing;
    assert.equal(completed, true);
  });
});

test("old auth close cannot hide a synchronously replaced prompt or restore its old focus",async()=>{
  await withOwner("auth-close-replaced",async(owner,model)=>{
    const oldFocus=new FocusTarget("old-trigger"),newFocus=new FocusTarget("new-trigger");(globalThis as any).document.activeElement=oldFocus;
    owner.update(descriptor("auth","old-mount","old-prompt",()=>{
      owner.remove("auth","old-mount");(globalThis as any).document.activeElement=newFocus;
      owner.update(descriptor("auth","new-mount","new-prompt",()=>undefined,{authOwner:"forward"}));
    },{authOwner:"check"}));
    await until(()=>model.publications.some(item=>item.title==="auth:old-prompt"),"old auth prompt never published");
    const oldLease=owner.records.get("auth").lease,start=model.calls.length;
    await owner.close("auth");
    await until(()=>model.publications.some(item=>item.title==="auth:new-prompt"),"new auth prompt never published");
    const current=owner.records.get("auth");assert.equal(current.descriptor.mountToken,"new-mount");assert.notEqual(current.lease,oldLease);
    assert.equal(model.windows.get("auth")?.lease,current.lease);assert.equal(model.windows.get("auth")?.visible,true);
    assert.equal(model.calls.slice(start).filter(call=>call.command==="native_windows_hide").length,0);
    assert.equal(oldFocus.focuses,0);assert.equal(newFocus.focuses,0);assert.equal((globalThis as any).document.activeElement,newFocus);
    const clears=model.calls.filter(call=>call.command==="plugin:event|emit_to"&&call.args.event==="native-window-auth-clear");
    assert.ok(clears.length>0);assert.ok(clears.every(call=>call.args.payload.lease===oldLease));
    const shows=model.calls.filter(call=>call.command==="native_windows_show");assert.equal(shows[0].args.ownerKind,"check");assert.equal(shows.at(-1)?.args.ownerKind,"forward");
  });
});

test("native title-bar close preserves busy protection and closes the current modal after it becomes idle",async()=>{
  await withOwner("native-close-busy-protection",async(owner,model)=>{
    const changes:boolean[]=[];
    const returnFocus=new FocusTarget("host-trigger");
    (globalThis as any).document.activeElement=returnFocus;
    let busy=true;
    const update=(open=true)=>owner.update(descriptor("host","host-mount","host-source",next=>{changes.push(next);update(next);},{open,busy}));
    update();
    await until(()=>model.publications.some(item=>item.kind==="host"),"busy host view never published");
    const lease=owner.records.get("host").lease;
    model.nativeClose("host",lease);
    await tick();
    assert.deepEqual(changes,[]);
    assert.equal(returnFocus.focuses,0);
    assert.equal(model.windows.get("host")?.visible,true);
    assert.equal(model.calls.some(call=>call.command==="native_windows_hide"),false);
    busy=false;update();
    model.nativeClose("host",lease);
    // onOpenChange can enqueue an initial hide. The close handler restores the
    // trigger only after its own commit and final hide have both completed.
    await until(()=>returnFocus.focuses===1,"idle native title-bar close did not finish restoring its trigger");
    assert.equal(model.windows.get("host")?.visible,false);
    assert.deepEqual(changes,[false]);
    assert.equal(owner.records.get("host").descriptor.open,false);
  });
});

test("background SFTP source updates register metadata before publication without activating or restoring",async()=>{
  await withOwner("sftp-background-metadata",async(owner,model)=>{
    owner.update(descriptor("sftp","root-mount","source-a"));await until(()=>model.publications.some(item=>item.title==="sftp:source-a"),"initial SFTP never published");
    const native=model.windows.get("sftp")!;native.minimized=true;const focuses=native.focuses,start=model.calls.length;
    const gate=model.hold("native_windows_update","sftp");owner.update(descriptor("sftp","root-mount","source-b"));
    const metadata=await gate.entered.promise;const currentLease=owner.records.get("sftp").lease;
    assert.equal(metadata.args.lease,currentLease);assert.equal(metadata.args.ownerEpoch,7);
    await tick();assert.equal(model.publications.some(item=>item.lease===currentLease),false);
    assert.equal(model.calls.slice(start).some(call=>call.command==="native_windows_show"),false);
    assert.equal(model.windows.get("sftp")?.minimized,true);assert.equal(model.windows.get("sftp")?.focuses,focuses);
    gate.release.resolve();await until(()=>model.publications.some(item=>item.lease===currentLease),"updated SFTP never published after metadata completed");
    assert.equal(model.windows.get("sftp")?.lease,currentLease);assert.equal(model.windows.get("sftp")?.minimized,true);assert.equal(model.windows.get("sftp")?.focuses,focuses);
    assert.equal(model.calls.slice(start).some(call=>call.command==="native_windows_show"),false);
  });
});

test("a delayed old show cannot publish or install the old generation over a newer source",async()=>{
  await withOwner("delayed-show-new-generation",async(owner,model)=>{
    const gate=model.hold("native_windows_show","auth");owner.update(descriptor("auth","old-mount","old-source",()=>undefined,{authOwner:"check"}));
    const oldShow=await gate.entered.promise,oldLease=oldShow.args.lease;
    owner.update(descriptor("auth","new-mount","new-source",()=>undefined,{authOwner:"monitor"}));const newLease=owner.records.get("auth").lease;assert.notEqual(newLease,oldLease);
    await tick();assert.equal(model.publications.length,0);
    gate.release.resolve();await until(()=>model.publications.some(item=>item.lease===newLease),"latest source did not publish after the old show settled");
    const current=owner.records.get("auth");assert.equal(current.lease,newLease);assert.equal(current.descriptor.sourceKey,"new-source");assert.equal(current.descriptor.mountToken,"new-mount");assert.equal(current.error,"");
    assert.equal(model.windows.get("auth")?.lease,newLease);assert.equal(model.windows.get("auth")?.ownerKind,"monitor");
    assert.equal(model.publications.some(item=>item.lease===oldLease),false);
  });
});

test("removing an old mount token cannot delete or hide its replacement record",async()=>{
  await withOwner("remove-old-mount",async(owner,model)=>{
    owner.update(descriptor("auth","old-mount","source-a",()=>undefined,{authOwner:"sftp"}));await until(()=>model.publications.some(item=>item.title==="auth:source-a"),"initial mount never published");
    owner.update(descriptor("auth","new-mount","source-b",()=>undefined,{authOwner:"sftp"}));const newLease=owner.records.get("auth").lease;await until(()=>model.publications.some(item=>item.lease===newLease),"replacement mount never published");const start=model.calls.length;
    owner.remove("auth","old-mount");await tick();
    assert.equal(owner.records.get("auth").descriptor.mountToken,"new-mount");assert.equal(owner.records.get("auth").lease,newLease);assert.equal(model.windows.get("auth")?.visible,true);
    assert.equal(model.calls.slice(start).some(call=>call.command==="native_windows_hide"),false);
    assert.equal(model.calls.slice(start).some(call=>call.command==="plugin:event|emit_to"&&call.args.event==="native-window-auth-clear"),false);
    owner.remove("auth","new-mount");await until(()=>model.calls.slice(start).some(call=>call.command==="native_windows_hide"),"current mount removal did not close its own view");assert.equal(owner.records.has("auth"),false);
  });
});

test("a client attach during an old publication automatically receives a complete first frame after STALE",async()=>{
  await withOwner("attach-during-stale-publication",async(owner,model)=>{
    owner.update(descriptor("sftp","root-mount","retained-source"));
    await until(()=>model.publications.length>0&&!owner.records.get("sftp").publishing,"initial retained SFTP publication did not settle");
    const gate=model.hold("native_windows_owner_publish","sftp"),start=model.calls.length;
    owner.setTheme("light");
    const oldPublish=await gate.entered.promise;
    assert.equal(oldPublish.args.expected.clientEpoch,1);assert.equal(oldPublish.args.frame.type,"view");
    const oldFrame=structuredClone(oldPublish.args.frame),record=owner.records.get("sftp");
    assert.equal(record.publishing,true);assert.equal(record.dirty,false);
    const clientEpoch=model.attachClient("sftp");
    assert.equal(record.dirty,true,"the public native-window-client listener must retain a pending publication while the old publish is in flight");
    gate.release.resolve();
    // No descriptor update, theme update or other business render follows attach.
    await until(()=>model.publications.some(item=>item.clientEpoch===clientEpoch),"new client received no automatic first frame after the old publication became STALE");
    const successful=model.calls.slice(start).filter(call=>call.command==="native_windows_owner_publish"&&!call.error);
    assert.equal(model.staleRejections.length,1);assert.equal(model.staleRejections[0],oldPublish);
    assert.equal(successful.length,1);assert.equal(successful[0].args.expected.clientEpoch,clientEpoch);
    assert.deepEqual(successful[0].args.frame,oldFrame,"the new session must receive the complete retained view, not a partial continuation");
    await until(()=>!record.publishing,"new session publication did not settle");
    assert.equal(record.dirty,false);assert.equal(record.error,"");assert.equal(owner.records.get("sftp"),record);
  });
});

test("an auth record recreated in the same client session advances revision and rejects a late old prompt",async()=>{
  await withOwner("auth-remove-recreate-same-session",async(owner,model)=>{
    owner.update(descriptor("auth","old-mount","old-prompt",()=>undefined,{authOwner:"check"}));
    await until(()=>model.publications.length>0&&!owner.records.get("auth").publishing,"old auth window did not settle");
    const bridge=new NativeWindowBridge(model.clientTransport("auth"));
    try{
      await bridge.connect();await until(()=>bridge.getSnapshot().view?.title==="auth:old-prompt","initial old prompt did not reach the actual client bridge");
      owner.setTheme("light");
      await until(()=>bridge.getSnapshot().revision>=2&&!owner.records.get("auth").publishing,"old prompt did not reach revision 2");
      const oldFrame=structuredClone(model.packets.at(-1).frame),oldRevision=bridge.getSnapshot().revision;
      const expectedSession=structuredClone(model.packets.at(-1).session),oldLease=bridge.getSnapshot().view.lease;
      await bridge.ackDisplayed(oldLease,oldRevision);assert.equal(bridge.getSnapshot().ready,true);
      owner.remove("auth","old-mount");
      await until(()=>model.windows.get("auth")?.visible===false,"old prompt was not hidden before recreating its record");
      owner.update(descriptor("auth","new-mount","new-prompt",()=>undefined,{authOwner:"forward"}));
      await until(()=>model.publications.some(item=>item.title==="auth:new-prompt")&&!owner.records.get("auth").publishing,"new auth record did not publish its first frame");
      await tick();
      const newPacket=model.packets.at(-1);assert.deepEqual(newPacket.session,expectedSession,"remove/recreate must not depend on a client reattach");
      assert.equal(bridge.getSnapshot().view.title,"auth:new-prompt","the actual client must display the recreated prompt's first frame in the retained session");
      assert.ok(bridge.getSnapshot().revision>oldRevision);assert.notEqual(bridge.getSnapshot().view.lease,oldLease);
      const newView=bridge.getSnapshot().view,newRevision=bridge.getSnapshot().revision;
      assert.equal(bridge.getSnapshot().ready,false);await bridge.ackDisplayed(newView.lease,newRevision);assert.equal(bridge.getSnapshot().ready,true);
      // A previously accepted old publication arrives late with an in-order
      // broker packet sequence, so the real client's revision guard decides.
      model.deliverFrame("auth",oldFrame);await tick();
      assert.equal(bridge.getSnapshot().view,newView);assert.equal(bridge.getSnapshot().revision,newRevision);assert.equal(bridge.getSnapshot().ready,true);
      assert.equal(model.calls.filter(call=>call.command==="native_window_attach").length,1);
    }finally{bridge.dispose();}
  });
});

test("a retired same-lease capability rejects before invocation and cancels queued saves while the actual client recovers",async()=>{
  await withOwner("retired-capability-client-recovery",async(owner,model)=>{
    let saves=0,closes=0,more=0;
    const render=(disabled:boolean)=>descriptor("sftp","root-mount","same-directory",()=>{closes++;},{children:createElement("div",null,createElement(Button,{disabled,onClick:()=>{more++;}},"加载更多条目"),createElement(Button,{onClick:()=>{saves++;}},"保存"))});
    owner.update(render(false));await until(()=>model.publications.length>0&&!owner.records.get("sftp").publishing,"initial SFTP controls did not settle");
    const bridge=new NativeWindowBridge(model.clientTransport("sftp"));
    try{
      await bridge.connect();await until(()=>!!bridge.getSnapshot().view,"initial controls did not reach the actual client");
      await bridge.ackDisplayed(bridge.getSnapshot().view.lease,bridge.getSnapshot().revision);
      const oldView=bridge.getSnapshot().view,oldRevision=bridge.getSnapshot().revision,oldMore=capability(oldView,"加载更多条目"),oldSave=capability(oldView,"保存");assert.ok(oldMore);assert.ok(oldSave);
      await until(()=>!owner.records.get("sftp").publishing,"attach publication did not settle");
      const gate=model.hold("native_windows_owner_publish","sftp");owner.update(render(true));await gate.entered.promise;
      const rejected=bridge.event(oldMore,[]).catch((error:unknown)=>String(error));
      const queuedSave=bridge.event(oldSave,[]).catch((error:unknown)=>String(error));
      const queuedClose=bridge.close().catch((error:unknown)=>String(error));
      assert.match(await rejected,/刚才的操作未执行/);
      assert.match(await queuedSave,/排队/);assert.match(await queuedClose,/排队/);
      const response=model.calls.find(call=>call.command==="native_windows_owner_respond"&&call.args.error?.notAccepted);
      assert.ok(response,"only the actual owner's before-handler branch may declare an action unaccepted");
      assert.equal(response.args.error.notAccepted.code,"staleCapability");assert.equal(response.args.error.notAccepted.lease,oldView.lease);
      assert.ok(response.args.error.notAccepted.revision>1);assert.equal(more,0);assert.equal(saves,0);assert.equal(closes,0);
      assert.equal(model.calls.filter(call=>call.command==="native_window_request").length,1,"queued save and close must not cross IPC after an unaccepted callback");
      assert.equal(bridge.getSnapshot().error,"");assert.match(bridge.getSnapshot().bridgeError,/后续排队输入或保存已取消/);
      assert.equal(bridge.getSnapshot().ready,false);assert.equal(bridge.getSnapshot().updating,true);
      await bridge.ackDisplayed(oldView.lease,oldRevision);
      assert.equal(bridge.getSnapshot().ready,false,"acknowledging the old DOM must not unlock a retired same-lease capability");
      gate.release.resolve();await until(()=>bridge.getSnapshot().revision>=response.args.error.notAccepted.revision,"authoritative owner frame did not reach the retained session");
      assert.equal(bridge.getSnapshot().ready,false);await bridge.ackDisplayed(oldView.lease,bridge.getSnapshot().revision);assert.equal(bridge.getSnapshot().ready,true);
      assert.equal(model.calls.filter(call=>call.command==="native_window_attach").length,1);
      const explicitSave=bridge.event(capability(bridge.getSnapshot().view,"保存")!,[]);
      await until(()=>saves===1&&model.calls.filter(call=>call.command==="native_windows_owner_respond").length===2,"a new explicit save could not reach the current handler");
      await tick();await bridge.ackDisplayed(oldView.lease,bridge.getSnapshot().revision);await explicitSave;
      assert.equal(saves,1);assert.equal(more,0);assert.equal(closes,0);assert.equal(model.calls.filter(call=>call.command==="native_window_request").length,2);
    }finally{bridge.dispose();}
  });
});

test("a handler that already began and then fails remains an unknown outcome rather than an unaccepted gesture",async()=>{
  await withOwner("accepted-handler-failure-is-not-unaccepted",async(owner,model)=>{
    let started=0,saves=0,closes=0;
    const entered=deferred(),finish=deferred();
    owner.update(descriptor("sftp","root-mount","same-directory",()=>{closes++;},{children:createElement("div",null,
      createElement(Button,{onClick:async()=>{started++;entered.resolve();await finish.promise;throw new Error("SYNTHETIC_ACCEPTED_OUTCOME_UNKNOWN");}},"执行"),
      createElement(Button,{onClick:()=>{saves++;}},"保存"))}));
    await until(()=>model.publications.length>0&&!owner.records.get("sftp").publishing,"initial executable controls did not settle");
    const bridge=new NativeWindowBridge(model.clientTransport("sftp"));
    try{
      await bridge.connect();await until(()=>!!bridge.getSnapshot().view,"executable view did not reach the actual client");
      await bridge.ackDisplayed(bridge.getSnapshot().view.lease,bridge.getSnapshot().revision);
      const view=bridge.getSnapshot().view,runId=capability(view,"执行"),saveId=capability(view,"保存");assert.ok(runId);assert.ok(saveId);
      const accepted=bridge.event(runId,[]).catch((error:unknown)=>String(error));
      const queuedSave=bridge.event(saveId,[]).catch((error:unknown)=>String(error));
      const queuedClose=bridge.close().catch((error:unknown)=>String(error));
      await entered.promise;assert.equal(started,1);finish.resolve();
      assert.match(await accepted,/SYNTHETIC_ACCEPTED_OUTCOME_UNKNOWN/);await queuedSave;await queuedClose;
      const responses=model.calls.filter(call=>call.command==="native_windows_owner_respond");assert.equal(responses.length,1);
      assert.equal(typeof responses[0].args.error,"string");assert.match(responses[0].args.error,/SYNTHETIC_ACCEPTED_OUTCOME_UNKNOWN/);
      assert.equal(responses[0].args.error?.notAccepted,undefined,"an entered handler cannot be declared unexecuted");
      assert.match(bridge.getSnapshot().error,/SYNTHETIC_ACCEPTED_OUTCOME_UNKNOWN/);assert.equal(bridge.getSnapshot().ready,false);
      assert.equal(bridge.getSnapshot().updating,false);assert.equal(started,1);assert.equal(saves,0);assert.equal(closes,0);
      assert.equal(model.calls.filter(call=>call.command==="native_window_request").length,1,"a fault must not replay the accepted operation or its queued followers");
      assert.equal(model.calls.filter(call=>call.command==="native_window_attach").length,1);
    }finally{finish.resolve();bridge.dispose();}
  });
});

test("a late unaccepted reply for a retired source does not cancel explicit actions queued for the new source",async()=>{
  await withOwner("late-unaccepted-reply-keeps-new-source-batch",async(owner,model)=>{
    let oldMore=0,newSaves=0,newCloses=0;
    const render=(source:string,disabled=false)=>descriptor("sftp","root-mount",source,()=>{if(source==="source-b")newCloses++;},{children:createElement("div",null,
      createElement(Button,{disabled,onClick:()=>{oldMore++;}},"加载更多条目"),
      createElement(Button,{onClick:()=>{if(source==="source-b")newSaves++;}},"保存"))});
    owner.update(render("source-a"));await until(()=>model.publications.length>0&&!owner.records.get("sftp").publishing,"source A did not settle");
    const bridge=new NativeWindowBridge(model.clientTransport("sftp"));
    try{
      await bridge.connect();await until(()=>!!bridge.getSnapshot().view,"source A did not reach the actual client");
      await bridge.ackDisplayed(bridge.getSnapshot().view.lease,bridge.getSnapshot().revision);
      const oldView=bridge.getSnapshot().view,oldRevision=bridge.getSnapshot().revision,oldId=capability(oldView,"加载更多条目");assert.ok(oldId);
      const requestGate=model.hold("native_window_request","sftp");
      const oldGesture=bridge.event(oldId,[]).catch((error:unknown)=>String(error));await requestGate.entered.promise;
      owner.update(render("source-a",true));
      await until(()=>bridge.getSnapshot().revision>oldRevision&&!owner.records.get("sftp").publishing,"retired source A controls did not publish");
      await bridge.ackDisplayed(oldView.lease,bridge.getSnapshot().revision);
      const responseGate=model.hold("native_windows_owner_respond","sftp");requestGate.release.resolve();
      const oldResponse=await responseGate.entered.promise;
      assert.equal(oldResponse.args.error?.notAccepted?.code,"staleCapability");assert.equal(oldResponse.args.error.notAccepted.lease,oldView.lease);
      owner.update(render("source-b"));
      await until(()=>bridge.getSnapshot().view?.title==="sftp:source-b"&&!owner.records.get("sftp").publishing,"new source B did not reach the retained client");
      const newLease=bridge.getSnapshot().view.lease;assert.notEqual(newLease,oldView.lease);
      await bridge.ackDisplayed(newLease,bridge.getSnapshot().revision);assert.equal(bridge.getSnapshot().ready,true);
      const newSaveId=capability(bridge.getSnapshot().view,"保存");assert.ok(newSaveId);
      const newSave=bridge.event(newSaveId,[]).then(()=>null,(error:unknown)=>String(error));
      const newClose=bridge.close().then(()=>null,(error:unknown)=>String(error));
      responseGate.release.resolve();assert.match(await oldGesture,/刚才的操作未执行/);
      await until(()=>newSaves===1&&model.calls.filter(call=>call.command==="native_windows_owner_respond").length>=2,"late source A rejection cancelled source B's queued save");
      await tick();await bridge.ackDisplayed(newLease,bridge.getSnapshot().revision);assert.equal(await newSave,null);assert.equal(await newClose,null);
      assert.equal(oldMore,0);assert.equal(newSaves,1);assert.equal(newCloses,1);
      assert.equal(bridge.getSnapshot().view.lease,newLease);assert.equal(bridge.getSnapshot().error,"");assert.equal(bridge.getSnapshot().ready,true);
      assert.equal(bridge.getSnapshot().bridgeError,"");assert.equal(model.calls.filter(call=>call.command==="native_window_attach").length,1);
      const requests=model.calls.filter(call=>call.command==="native_window_request");assert.equal(requests.length,3);
      assert.deepEqual(requests.map(call=>call.args.command.args.lease),[oldView.lease,newLease,newLease]);
    }finally{bridge.dispose();}
  });
});

test("unchanged views publish once per session while a changed revision still reaches the client", async () => {
  await withOwner("unchanged-view-publication", async (owner, model) => {
    const render = (children = "directory contents") => descriptor("sftp", "root-mount", "same-directory", undefined, { children });
    owner.update(render());
    const record = owner.records.get("sftp");
    await until(() => model.publications.length > 0 && !record.publishing, "initial view did not settle");
    assert.equal(model.publications.length, 1);
    const initialRevision = record.revision;

    for (let pass = 0; pass < 4; pass++) {
      owner.update(render());
      await until(() => !record.publishing, "unchanged view inspection did not settle");
    }
    assert.equal(record.revision, initialRevision);
    assert.equal(model.publications.length, 1, "ordinary owner renders must not resend an already published revision");

    owner.update(render("directory contents with one new entry"));
    await until(() => model.publications.length === 2 && !record.publishing, "changed contents did not publish");
    assert.ok(record.revision > initialRevision);
    assert.equal(record.lastPublished.revision, record.revision);
  });
});

test("a new client session receives an unchanged retained revision as its complete first view", async () => {
  await withOwner("unchanged-revision-new-session", async (owner, model) => {
    owner.update(descriptor("sftp", "root-mount", "retained-directory"));
    const record = owner.records.get("sftp");
    await until(() => model.publications.length > 0 && !record.publishing, "retained view did not settle");
    const original = model.calls.find(call => call.command === "native_windows_owner_publish")!;
    const initialRevision = record.revision;
    const clientEpoch = model.attachClient("sftp");

    await until(() => record.lastPublished?.session.clientEpoch === clientEpoch && !record.publishing, "new client did not receive its retained first view");
    const publications = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error);
    assert.equal(publications.length, 2);
    assert.deepEqual(publications[1].args.frame, original.args.frame);
    assert.equal(publications[1].args.expected.clientEpoch, clientEpoch);
    assert.equal(record.revision, initialRevision);
  });
});

test("an unchanged multipart view is remembered only after its successful commit", async () => {
  await withOwner("multipart-publication-complete-marker", async (owner, model) => {
    const render = () => descriptor("sftp", "root-mount", "large-directory", undefined, { children: "x".repeat(2 * 1024 * 1024 + 1) });
    const commitGate = model.hold("native_windows_owner_publish", "sftp", args => args.frame.type === "commit");
    try {
      owner.update(render());
      await commitGate.entered.promise;
      const record = owner.records.get("sftp");
      assert.equal(record.lastPublished, null, "data frames alone must not record a successful publication");
      for (let pass = 0; pass < 4; pass++) owner.update(render());
      assert.equal(record.dirty, true);

      commitGate.release.resolve();
      await until(() => !record.publishing, "multipart publication did not settle");
      const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error).map(call => call.args.frame);
      const data = frames.filter(frame => frame.type === "data");
      assert.ok(data.length > 1);
      assert.equal(data[0].data.length, 1024 * 1024, "the generic owner uses its larger bounded chunk size");
      assert.ok(data.every(frame => frame.data.length <= 1024 * 1024));
      assert.ok(data.every(frame => Buffer.byteLength(JSON.stringify(frame)) < 16 * 1024 * 1024));
      assert.equal(data.length, data[0].total);
      assert.deepEqual(data.map(frame => frame.part), Array.from({ length: data.length }, (_, part) => part));
      assert.equal(frames.filter(frame => frame.type === "commit").length, 1);
      assert.equal(record.lastPublished.revision, record.revision);
      assert.equal(record.dirty, false);
    } finally {
      commitGate.release.resolve();
    }
  });
});

test("generic window chunks preserve boundary Unicode and keep serialized frames below the broker limit", () => {
  const chunkLimit = 1024 * 1024;
  const text = "x".repeat(chunkLimit - 2) + "😀" + "中文".repeat(chunkLimit / 2)
    + '"\\\n\t\0\ud800'.repeat(10_000);
  const serialized = JSON.stringify(text);
  const chunks = nativeSftpChunks(serialized, chunkLimit);
  assert.ok(chunks.length > 2);
  assert.equal(chunks[0].length, chunkLimit - 1, "the emoji must stay intact across the requested 1 Mi boundary");
  for (const [part, data] of chunks.entries()) {
    assert.ok(data.length <= chunkLimit);
    assert.ok(!/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u.test(data));
    const frame = { type: "data", revision: Number.MAX_SAFE_INTEGER, part, total: chunks.length, data };
    const packet = {
      session: { ownerEpoch: 7, clientEpoch: 2, windowId: "app-sftp" },
      sequence: Number.MAX_SAFE_INTEGER,
      frame,
    };
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) <= 6 * chunkLimit + 256);
    assert.ok(Buffer.byteLength(JSON.stringify(packet)) < 16 * 1024 * 1024);
    assert.equal(JSON.parse(JSON.stringify(frame)).data, data);
  }
  assert.equal(JSON.parse(chunks.join("")), text);
  const legacyChunks = nativeSftpChunks(serialized);
  assert.equal(legacyChunks[0].length, 64 * 1024, "legacy callers retain the original default budget");
  for (const [part, data] of legacyChunks.entries()) {
    assert.ok(Buffer.byteLength(JSON.stringify({ type: "data", revision: 1, part, total: legacyChunks.length, data })) < 512 * 1024);
  }
});

test("an explicitly retried failed multipart publication restarts the full unchanged revision", async () => {
  const expectedFailure = "Error: SYNTHETIC_PUBLICATION_REJECTED_BEFORE_EMISSION";
  await withOwner("multipart-failure-full-retry", async (owner, model) => {
    const render = (children = "x".repeat(2 * 1024 * 1024 + 1)) => descriptor("sftp", "root-mount", "large-directory", undefined, { children });
    owner.update(render("initial directory contents"));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial view did not settle before failure injection");
    const previousPublication = structuredClone(record.lastPublished);
    const failureGate = model.hold("native_windows_owner_publish", "sftp", args => args.frame.type === "data" && args.frame.part === 1);
    try {
      const failureStart = model.calls.length;
      owner.update(render());
      await failureGate.entered.promise;
      const failedRevision = record.revision;
      assert.ok(failedRevision > previousPublication.revision);
      failureGate.release.reject(new Error("SYNTHETIC_PUBLICATION_REJECTED_BEFORE_EMISSION"));
      await until(() => record.error.includes("SYNTHETIC_PUBLICATION_REJECTED") && !record.publishing, "failed publication did not settle");
      assert.equal(record.pendingDisplay, null, "an incomplete failed publication must release its display wait for retry");
      assert.deepEqual(record.lastPublished, previousPublication, "failed revision must not replace the last complete publication");
      assert.equal(model.calls.slice(failureStart).some(call => call.command === "native_windows_owner_publish" && call.args.frame.type === "commit"), false);

      const retryStart = model.calls.length;
      owner.update(render());
      await until(() => record.lastPublished?.revision === failedRevision && !record.publishing, "explicit retry did not publish the unchanged revision");
      const retried = model.calls.slice(retryStart).filter(call => call.command === "native_windows_owner_publish" && !call.error);
      assert.equal(retried[0].args.frame.type, "data");
      assert.equal(retried[0].args.frame.part, 0);
      assert.equal(retried.at(-1)?.args.frame.type, "commit");
      assert.equal(retried.length, retried[0].args.frame.total + 1);
      assert.equal(record.error, "");
      assert.equal(record.revision, failedRevision);

      const afterRetry = model.calls.length;
      owner.update(render());
      await until(() => !record.publishing, "post-retry inspection did not settle");
      assert.equal(model.calls.slice(afterRetry).some(call => call.command === "native_windows_owner_publish"), false);
    } finally {
      failureGate.release.resolve();
    }
  }, [expectedFailure]);
});

test("attaching during multipart publication retries from part zero for the new session after STALE", async () => {
  await withOwner("multipart-attach-stale-first-view", async (owner, model) => {
    const publicationGate = model.hold("native_windows_owner_publish", "sftp", args => args.frame.type === "data" && args.frame.part === 1);
    try {
      owner.update(descriptor("sftp", "root-mount", "large-directory", undefined, { children: "x".repeat(2 * 1024 * 1024 + 1) }));
      const oldCall = await publicationGate.entered.promise;
      const record = owner.records.get("sftp");
      assert.equal(record.lastPublished, null);
      const clientEpoch = model.attachClient("sftp");
      publicationGate.release.resolve();

      await until(() => record.lastPublished?.session.clientEpoch === clientEpoch && !record.publishing, "new session did not receive a full multipart view after STALE");
      assert.equal(model.staleRejections.length, 1);
      assert.equal(model.staleRejections[0], oldCall);
      const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && call.args.expected.clientEpoch === clientEpoch && !call.error).map(call => call.args.frame);
      assert.equal(frames[0].type, "data");
      assert.equal(frames[0].part, 0);
      assert.equal(frames.at(-1)?.type, "commit");
      assert.equal(frames.length, frames[0].total + 1);
      assert.ok(frames.every(frame => frame.revision === oldCall.args.frame.revision));
      assert.equal(record.error, "");
    } finally {
      publicationGate.release.resolve();
    }
  });
});

test("a changed view queued during publication is sent after the completed older revision", async () => {
  await withOwner("changed-view-during-publication", async (owner, model) => {
    const render = (children: string) => descriptor("sftp", "root-mount", "same-directory", undefined, { children });
    const publicationGate = model.hold("native_windows_owner_publish", "sftp");
    try {
      owner.update(render("older contents"));
      const oldCall = await publicationGate.entered.promise;
      const record = owner.records.get("sftp");
      owner.update(render("newer contents"));
      publicationGate.release.resolve();

      await until(() => model.publications.length === 2 && !record.publishing, "queued changed view did not publish");
      const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error).map(call => call.args.frame);
      assert.equal(frames[0].view.tree, "older contents");
      assert.equal(frames[1].view.tree, "newer contents");
      assert.ok(frames[1].revision > oldCall.args.frame.revision);
      assert.equal(record.lastPublished.revision, frames[1].revision);
      assert.equal(record.dirty, false);
    } finally {
      publicationGate.release.resolve();
    }
  });
});

test("a removed record awaiting owner status cannot publish over or mark its replacement", async () => {
  await withOwner("replaced-record-pending-status", async (owner, model) => {
    const statusGate = model.hold("native_windows_owner_status", "sftp");
    try {
      owner.update(descriptor("sftp", "old-mount", "old-directory"));
      await statusGate.entered.promise;
      const retired = owner.records.get("sftp");
      owner.remove("sftp", "old-mount");
      owner.update(descriptor("sftp", "new-mount", "new-directory"));
      const replacement = owner.records.get("sftp");
      assert.notEqual(replacement, retired);
      await until(() => replacement.lastPublished !== null && !replacement.publishing, "replacement record did not publish");
      const complete = structuredClone(replacement.lastPublished);

      statusGate.release.resolve();
      await until(() => !retired.publishing, "retired publication did not settle");
      assert.equal(model.publications.some(item => item.lease === retired.lease), false);
      assert.deepEqual(replacement.lastPublished, complete);
      assert.equal(replacement.error, "");
      assert.equal(retired.lastPublished, null);
    } finally {
      statusGate.release.resolve();
    }
  });
});

test("a compressed full snapshot reaches the actual client and retains explicit capability dispatch", async () => {
  await withOwner("compressed-owner-client-roundtrip", async (owner, model) => {
    model.autoDisplayAck = false;
    const text = "真实目录 😀 ".repeat(160_000);
    let submitted = 0;
    owner.update(descriptor("sftp", "root-mount", "compressed-directory", undefined, {
      children: createElement("div", null, createElement("pre", null, text), createElement(Button, { onClick: () => { submitted++; } }, "明确操作")),
    }));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "compressed owner publication did not settle");
    const bridge = new NativeWindowBridge(model.clientTransport("sftp"));
    try {
      await bridge.connect();
      await until(() => bridge.getSnapshot().view?.title === "sftp:compressed-directory", "compressed snapshot did not reach the actual client bridge");
      const view = bridge.getSnapshot().view;
      assert.equal(view.tree.props.children[0].props.children, text);
      const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error).map(call => call.args.frame);
      assert.ok(frames.length > 0);
      assert.ok(frames.every(frame => frame.encoding === "gzip-base64"));
      assert.ok(frames.filter(frame => frame.type === "data").every(frame => frame.part === 0 && frame.total === 1));
      await bridge.ackDisplayed(view.lease, bridge.getSnapshot().revision);
      const handler = capability(view, "明确操作");
      assert.ok(handler);
      await bridge.event(handler, []);
      assert.equal(submitted, 1);
      assert.equal(bridge.getSnapshot().ready, true);
      assert.equal(bridge.getSnapshot().error, "");
      assert.equal(model.calls.filter(call => call.command === "native_window_attach").length, 1);
    } finally {
      bridge.dispose();
    }
  }, [], { compression: true });
});

test("compression rechecks a changed source and a newly attached session before publishing", async () => {
  const OriginalCompressionStream = globalThis.CompressionStream;
  for (const changeSource of [false, true]) {
    const entered = deferred();
    const release = deferred();
    class HeldCompressionStream {
      readonly readable: ReadableStream<Uint8Array>;
      readonly writable: WritableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const compression = new OriginalCompressionStream(format);
        this.writable = compression.writable;
        this.readable = compression.readable.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
          async transform(chunk, controller) {
            entered.resolve();
            await release.promise;
            controller.enqueue(chunk);
          },
        }));
      }
    }
    (globalThis as any).CompressionStream = HeldCompressionStream;
    try {
      await withOwner(`compression-await-${changeSource ? "source" : "session"}`, async (owner, model) => {
        const render = (source: string) => descriptor("sftp", "root-mount", source, undefined, { children: "x".repeat(2 * 1024 * 1024 + 1) });
        owner.update(render("old-source"));
        await entered.promise;
        const record = owner.records.get("sftp"), oldLease = record.lease;
        const clientEpoch = model.attachClient("sftp");
        if (changeSource) owner.update(render("new-source"));
        release.resolve();
        await until(() => record.lastPublished?.session.clientEpoch === clientEpoch && !record.publishing, "compressed publication did not recheck its current source/session");
        const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error);
        assert.ok(frames.length > 0);
        assert.ok(frames.every(call => call.args.expected.clientEpoch === clientEpoch));
        assert.equal(frames[0].args.frame.part, 0);
        assert.equal(frames.at(-1)?.args.frame.type, "commit");
        assert.equal(record.lastPublished.lease, record.lease);
        const serialized = await decodeNativeWindowPayload(frames.filter(call => call.args.frame.type === "data").map(call => call.args.frame.data).join(""), "gzip-base64");
        const delivered = JSON.parse(serialized);
        assert.equal(delivered.lease, record.lease);
        assert.equal(delivered.title, record.descriptor.title);
        if (changeSource) {
          assert.notEqual(record.lease, oldLease);
          assert.equal(record.descriptor.sourceKey, "new-source");
        }
        assert.equal(record.error, "");
      }, [], { compression: true });
    } finally {
      release.resolve();
      (globalThis as any).CompressionStream = OriginalCompressionStream;
    }
  }
});

test("one pending display coalesces updates until its exact acknowledgement grants credit", async () => {
  await withOwner("display-credit-coalesces-latest", async (owner, model) => {
    model.autoDisplayAck = false;
    const render = (children: string) => descriptor("sftp", "root-mount", "same-directory", undefined, { children });
    owner.update(render("initial contents"));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial publication did not settle");
    const pending = record.pendingDisplay;
    assert.ok(pending);
    for (let update = 1; update <= 20; update++) owner.update(render(`latest contents ${update}`));
    await tick();
    assert.equal(model.publications.length, 1);
    assert.equal(record.pendingDisplay, pending);
    assert.equal(record.dirty, true);
    const wrong = [
      { ...pending, revision: pending.revision + 1 },
      { ...pending, lease: "stale-lease" },
      { ...pending, session: { ...pending.session, ownerEpoch: pending.session.ownerEpoch + 1 } },
      { ...pending, session: { ...pending.session, clientEpoch: pending.session.clientEpoch + 1 } },
      { ...pending, session: { ...pending.session, windowId: "app-help" } },
    ];
    for (const notice of wrong) model.displayed(notice);
    await model.invoke("native_window_client_ready", { expected: pending.session, lease: pending.lease });
    await tick();
    assert.equal(record.pendingDisplay, pending, "wrong keys and legacy ACKs cannot grant new snapshot credit");
    assert.equal(model.publications.length, 1);

    model.displayed(pending);
    await until(() => model.publications.length === 2 && !record.publishing, "display credit did not publish the coalesced latest view");
    const frames = model.calls.filter(call => call.command === "native_windows_owner_publish" && !call.error);
    assert.equal(frames[1].args.frame.view.tree, "latest contents 20");
    const latest = record.pendingDisplay;
    assert.ok(latest);
    assert.ok(latest.revision > pending.revision);
    model.displayed(pending);
    await tick();
    assert.equal(record.pendingDisplay, latest, "an old display ACK cannot release the newer snapshot");
    assert.equal(model.publications.length, 2);
  });
});

test("attach source changes and closing revoke old display waits without waiting for their ACK", async () => {
  await withOwner("display-credit-revoked-context", async (owner, model) => {
    model.autoDisplayAck = false;
    const render = (source: string, open = true) => descriptor("sftp", "root-mount", source, undefined, { open });
    owner.update(render("source-a"));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "source A did not publish");
    const oldClient = record.pendingDisplay;
    const clientEpoch = model.attachClient("sftp");
    await until(() => record.pendingDisplay?.session.clientEpoch === clientEpoch && !record.publishing, "new client waited for the old client's ACK");
    const attached = record.pendingDisplay;
    assert.equal(attached.revision, oldClient.revision);
    model.displayed(oldClient);
    assert.equal(record.pendingDisplay, attached);

    owner.update(render("source-b"));
    assert.equal(record.pendingDisplay, null, "a new lease revokes the old waiting snapshot synchronously");
    await until(() => record.pendingDisplay?.lease === record.lease && !record.publishing, "source B waited for source A's ACK");
    const sourceB = record.pendingDisplay;
    assert.notEqual(sourceB.lease, attached.lease);
    model.displayed(attached);
    assert.equal(record.pendingDisplay, sourceB);
    const beforeLateAttach = model.publications.length;
    model.announceClient("sftp");
    await tick();
    assert.equal(record.pendingDisplay, sourceB, "a late attach notice for the current session must not erase its new display wait");
    assert.equal(model.publications.length, beforeLateAttach);

    owner.update(render("source-b", false));
    assert.equal(record.pendingDisplay, null);
    owner.update(render("source-b"));
    await until(() => record.pendingDisplay !== null && !record.publishing, "reopened source waited for a hidden snapshot's ACK");
    const reopened = record.pendingDisplay;
    assert.notEqual(reopened.lease, sourceB.lease);
    owner.remove("sftp", "root-mount");
    assert.equal(record.pendingDisplay, null);
    assert.equal(owner.records.has("sftp"), false);
    model.displayed(reopened);
    assert.equal(owner.records.has("sftp"), false);
  });
});

test("an early display ACK cannot mark an unfinished publication complete or release the next snapshot", async () => {
  await withOwner("display-credit-early-ack", async (owner, model) => {
    model.autoDisplayAck = false;
    const render = (children: string) => descriptor("sftp", "root-mount", "same-directory", undefined, { children });
    const gate = model.hold("native_windows_owner_publish", "sftp");
    try {
      owner.update(render("initial contents"));
      await gate.entered.promise;
      const record = owner.records.get("sftp"), pending = record.pendingDisplay;
      assert.ok(pending, "pending identity must exist before the first frame invokes native IPC");
      model.displayed(pending);
      assert.equal(pending.acknowledged, true);
      assert.equal(record.pendingDisplay, pending);
      assert.equal(record.lastPublished, null);
      owner.update(render("latest contents"));
      gate.release.resolve();
      await until(() => model.publications.length === 2 && !record.publishing, "early ACK credit was lost after the first publication completed");
      assert.ok(record.lastPublished.revision > pending.revision);
      assert.equal(record.pendingDisplay.revision, record.lastPublished.revision);
      assert.equal(record.pendingDisplay.acknowledged, false);
    } finally {
      gate.release.resolve();
    }
  });
});

test("startup waits for display listener registration before publishing and consuming its first ACK", async () => {
  for (const trigger of ["update", "theme"]) {
    const model = new NativeCommands();
    activeModel = model;
    (globalThis as any).document.activeElement = null;
    const owner = new NativeWindowsOwner();
    const registration = model.hold("plugin:event|listen", "", args => args.event === "native-window-displayed");
    try {
      if (trigger === "theme") {
        owner.update(descriptor("sftp", "startup-mount", "startup-directory"));
        const record = owner.records.get("sftp");
        // A retained native window may already exist while main re-registers.
        model.windows.set("sftp", { lease: record.lease, title: record.descriptor.title, ownerKind: null, visible: true, minimized: false, focuses: 0 });
      }
      const starting = owner.start();
      await registration.entered.promise;
      if (trigger === "update") owner.update(descriptor("sftp", "startup-mount", "startup-directory"));
      else owner.setTheme("light");
      await tick();
      assert.equal(model.calls.some(call => call.command === "native_windows_owner_publish"), false, `${trigger} must not publish before the displayed listener is registered`);
      registration.release.resolve();
      await starting;
      const record = owner.records.get("sftp");
      await until(() => record.lastPublished !== null && record.pendingDisplay === null && !record.publishing, "first display ACK was lost during startup registration");
      assert.equal(model.publications.length, 1);
      assert.equal(record.error, "");
      assert.deepEqual(model.failures, []);
    } finally {
      registration.release.resolve();
      owner.dispose();
      await tick();
    }
  }
});

test("an unclaimed old field event stays unexecuted after a coalesced authentication interruption", async () => {
  await withOwner("coalesced-modal-unclaimed-field", async (owner, model) => {
    let edits = 0;
    let draft = "original";
    const render = () => descriptor("sftp", "root-mount", "same-directory", undefined, {
      children: createElement(TextField, { label: "路径草稿", value: draft, onChange: (event: { target: { value: string } }) => { edits++; draft = event.target.value; owner.update(render()); } }),
    });
    owner.update(render());
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial field did not publish");
    const first = model.calls.find(call => call.command === "native_windows_owner_publish" && call.args.frame.type === "view")!;
    const oldHandler = first.args.frame.view.tree.props.onChange.id;
    const lease = record.lease;
    const claimGate = model.hold("native_windows_owner_claim", "", args => args.windowId === "app-sftp");
    try {
      const interrupted = model.invoke("native_window_request", {
        expected: first.args.expected, requestId: 1,
        command: { operation: "event", args: { lease, revision: first.args.frame.revision, handlerId: oldHandler, values: [{ $native: "event", target: { value: "interrupted draft" } }] } },
      });
      await claimGate.entered.promise;
      model.autoDisplayAck = false;
      owner.setTheme("light");
      await until(() => record.pendingDisplay !== null && !record.publishing, "display credit was not held before auth");
      const pending = record.pendingDisplay;
      const beforeAuthFrames = model.calls.filter(call => call.command === "native_windows_owner_publish" && call.args.expected.windowId === "app-sftp").length;
      const auth = descriptor("auth", "auth-mount", "prompt", undefined, { authOwner: "check" });
      owner.update(auth);
      await until(() => owner.records.get("auth")?.lastPublished !== null && model.windows.get("auth")?.visible === true && !owner.records.get("auth").publishing, "auth did not open");
      owner.update({ ...auth, open: false });
      await until(() => model.windows.get("auth")?.visible === false, "auth did not close");
      assert.equal(record.pendingDisplay, pending);
      assert.equal(record.lease, lease);
      assert.equal(model.calls.filter(call => call.command === "native_windows_owner_publish" && call.args.expected.windowId === "app-sftp").length, beforeAuthFrames, "the interrupted blocked view must remain genuinely coalesced");
      claimGate.release.resolve();
      const result = await interrupted;
      assert.equal(edits, 0, "an event not yet invoked when auth interrupted it must not execute after auth closes");
      assert.equal(draft, "original");
      assert.equal(result.ok, false);
      assert.equal(result.error?.notAccepted?.code, "staleCapability");
      assert.equal(record.pendingDisplay, pending);

      model.displayed(pending);
      await until(() => record.lastPublished.revision >= result.error.notAccepted.revision && !record.publishing, "authoritative post-auth controls did not publish");
      const published = model.calls.filter(call => call.command === "native_windows_owner_publish" && call.args.expected.windowId === "app-sftp" && call.args.frame.type === "view").at(-1)!;
      const nextHandler = published.args.frame.view.tree.props.onChange.id;
      assert.notEqual(nextHandler, oldHandler);
      const explicit = await model.invoke("native_window_request", {
        expected: published.args.expected, requestId: 2,
        command: { operation: "event", args: { lease, revision: published.args.frame.revision, handlerId: nextHandler, values: [{ $native: "event", target: { value: "fresh explicit draft" } }] } },
      });
      assert.equal(explicit.ok, true);
      assert.equal(edits, 1);
      assert.equal(draft, "fresh explicit draft");
    } finally {
      claimGate.release.resolve();
    }
  });
});

test("maintenance cancellation reaches a held native operation without releasing its picker owner", { timeout: 20_000 }, async () => {
  for (const kind of ["sftp", "sftp-maintenance"]) {
    await withOwner(`maintenance-cancel-held-${kind}`, async (owner, model) => {
      let busy = false, jobId = "job-a", finished = false, ordinaryCalls = 0;
      const entered = deferred(), release = deferred();
      const cancelled: string[] = [];
      const render = () => descriptor(kind, "maintenance-mount", jobId, undefined, {
        busy, modal: kind !== "sftp",
        children: createElement("div", null,
          createElement(Button, { onClick: async () => {
            busy = true;
            owner.update(render());
            entered.resolve();
            await release.promise;
            finished = true;
            busy = false;
            owner.update(render());
          } }, "执行镜像"),
          createElement(Button, { onClick: () => { ordinaryCalls++; } }, "普通操作"),
          busy && createElement(NativeSftpMaintenanceCancel, { key: jobId, onCancel: ((target: string) => () => { cancelled.push(target); })(jobId) })),
      });
      owner.update(render());
      const record = owner.records.get(kind);
      await until(() => record.lastPublished !== null && !record.publishing, "maintenance view did not settle");
      const bridge = new NativeWindowBridge(model.clientTransport(kind));
      const cancelId = (view: any): string | undefined => {
        const children = view?.tree?.props.children;
        return Array.isArray(children) ? children.find(item => item?.type === "NativeSftpMaintenanceCancel")?.props.onCancel?.id : undefined;
      };
      try {
        await bridge.connect();
        await until(() => bridge.getSnapshot().view !== null, "maintenance client did not attach");
        await bridge.ackDisplayed(bridge.getSnapshot().view.lease, bridge.getSnapshot().revision);
        const operation = bridge.event(capability(bridge.getSnapshot().view, "执行镜像")!, []);
        await entered.promise;
        await until(() => !!cancelId(bridge.getSnapshot().view), "busy cancellation was not published");
        await bridge.ackDisplayed(bridge.getSnapshot().view.lease, bridge.getSnapshot().revision);
        const current = bridge.getSnapshot(), oldLease = current.view.lease, oldCancelId = cancelId(current.view)!;
        const ordinary = await model.invoke("native_window_request", {
          expected: record.lastPublished.session, requestId: 20,
          command: { operation: "event", args: { lease: oldLease, revision: current.revision, handlerId: capability(current.view, "普通操作"), values: [] } },
        });
        assert.match(ordinary.error, /原操作正在执行/);
        await bridge.event(oldCancelId, [], { urgent: true, lease: oldLease });
        assert.deepEqual(cancelled, ["job-a"]);
        assert.equal(finished, false);
        assert.equal(ordinaryCalls, 0);
        const heldPickers = model.calls.filter(call => call.command === "native_windows_picker_owner");
        assert.deepEqual(heldPickers.map(call => call.args.kind), [kind]);
        release.resolve();
        await until(() => bridge.getSnapshot().view?.busy === false, "completed operation view did not arrive");
        await bridge.ackDisplayed(bridge.getSnapshot().view.lease, bridge.getSnapshot().revision);
        await operation;
        assert.equal(finished, true);
        assert.deepEqual(model.calls.filter(call => call.command === "native_windows_picker_owner").map(call => call.args.kind), [kind, null]);
        jobId = "job-b";
        busy = true;
        owner.update(render());
        await until(() => record.lastPublished?.lease !== oldLease && !!cancelId(record.view), "next job cancellation did not publish");
        const latest = record.lastPublished;
        const staleLease = await model.invoke("native_window_request", {
          expected: latest.session, requestId: 21,
          command: { operation: "event", args: { lease: oldLease, revision: latest.revision, handlerId: cancelId(record.view), values: [] } },
        });
        assert.match(staleLease.error, /目标已变化/);
        const staleJob = await model.invoke("native_window_request", {
          expected: latest.session, requestId: 22,
          command: { operation: "event", args: { lease: latest.lease, revision: latest.revision, handlerId: oldCancelId, values: [] } },
        });
        assert.equal(staleJob.error.notAccepted.code, "staleCapability");
        assert.deepEqual(cancelled, ["job-a"]);
      } finally {
        release.resolve();
        bridge.dispose();
      }
    });
  }
});

test("typed maintenance acknowledges acceptance while holding its picker until completion", { timeout: 20_000 }, async () => {
  await withOwner("maintenance-early-acceptance", async (owner, model) => {
    let busy = false, jobId = "job-a", phase = "等待", fail = false, ordinaryCalls = 0;
    let release = deferred();
    const cancelled: string[] = [];
    const render = () => descriptor("sftp-maintenance", "maintenance-mount", jobId, undefined, {
      busy, children: createElement("div", null,
        createElement(NativeSftpMaintenanceAction, { key: jobId, action: "execute", jobId, planId: "plan-a", disabled: busy, onExecute: async () => {
          busy = true; phase = "执行中"; owner.update(render());
          try { await release.promise; if (fail) throw new Error("SYNTHETIC_MAINTENANCE_FAILURE" + "x".repeat(3000)); phase = "已完成"; }
          finally { busy = false; owner.update(render()); }
        } }),
        createElement(Button, { onClick: () => { ordinaryCalls++; } }, "普通操作"),
        createElement("span", null, phase),
        busy && createElement(NativeSftpMaintenanceCancel, { key: jobId, onCancel: ((target: string) => () => { cancelled.push(target); })(jobId) })),
    });
    const marker = (view: any, type: string) => view.tree.props.children.find(item => item?.type === type);
    owner.update(render());
    const record = owner.records.get("sftp-maintenance");
    await until(() => record.lastPublished !== null && !record.publishing, "maintenance view did not settle");
    const bridge = new NativeWindowBridge(model.clientTransport("sftp-maintenance"));
    const start = async () => {
      await until(() => !!bridge.getSnapshot().view && !bridge.getSnapshot().view.busy, "idle maintenance view did not arrive");
      let state = bridge.getSnapshot();
      await bridge.ackDisplayed(state.view.lease, state.revision);
      const accepted = bridge.event(marker(state.view, "NativeSftpMaintenanceAction").props.onExecute.id, []);
      await until(() => bridge.getSnapshot().view?.busy === true, "accepted busy view did not arrive");
      state = bridge.getSnapshot();
      await bridge.ackDisplayed(state.view.lease, state.revision);
      assert.equal((await accepted).accepted, true);
      assert.equal(record.lastPublished.lease, state.view.lease);
      assert.ok(record.lastPublished.revision >= state.revision);
      return state;
    };
    try {
      await bridge.connect();
      const active = await start();
      assert.equal(phase, "执行中");
      assert.deepEqual(model.calls.filter(call => call.command === "native_windows_picker_owner").map(call => call.args.kind), ["sftp-maintenance"]);
      const ordinary = await model.invoke("native_window_request", {
        expected: record.lastPublished.session, requestId: 30,
        command: { operation: "event", args: { lease: active.view.lease, revision: active.revision, handlerId: capability(active.view, "普通操作"), values: [] } },
      });
      assert.match(ordinary.error, /原操作正在执行/);
      await bridge.event(marker(active.view, "NativeSftpMaintenanceCancel").props.onCancel.id, [], { urgent: true, lease: active.view.lease });
      assert.deepEqual(cancelled, ["job-a"]);
      assert.equal(ordinaryCalls, 0);
      assert.equal(phase, "执行中");
      assert.equal(model.calls.filter(call => call.command === "native_windows_picker_owner").length, 1);
      release.resolve();
      await until(() => bridge.getSnapshot().view?.busy === false && marker(bridge.getSnapshot().view, "NativeSftpMaintenanceAction").props.disabled === false, "terminal maintenance view did not arrive");
      await bridge.ackDisplayed(bridge.getSnapshot().view.lease, bridge.getSnapshot().revision);
      assert.equal(phase, "已完成");
      assert.deepEqual(model.calls.filter(call => call.command === "native_windows_picker_owner").map(call => call.args.kind), ["sftp-maintenance", null]);
      jobId = "job-b"; phase = "等待"; fail = true; release = deferred();
      owner.update(render());
      await until(() => bridge.getSnapshot().view?.lease !== active.view.lease, "next maintenance source did not arrive");
      await start();
      release.resolve();
      await until(() => bridge.getSnapshot().view?.error?.startsWith("SYNTHETIC_MAINTENANCE_FAILURE"), "asynchronous maintenance failure was not published");
      const failure = bridge.getSnapshot();
      assert.ok(failure.view.error.length <= 2048);
      assert.equal(failure.view.busy, false);
      await bridge.ackDisplayed(failure.view.lease, failure.revision);
      assert.equal(owner.maintenanceActions.size, 0);
    } finally { release.resolve(); bridge.dispose(); }
  });
});

test("a stale maintenance completion cannot publish to a replacement source or release a new owner picker", async () => {
  for (const replaceOwner of [false, true]) {
    await withOwner(`maintenance-stale-completion-${replaceOwner}`, async (owner, model) => {
      const release = deferred();
      owner.update(descriptor("sftp", "maintenance-mount", "job-a", undefined, {
        children: createElement(NativeSftpMaintenanceAction, { key: "job-a", action: "planMirror", jobId: "job-a", disabled: false, onExecute: async () => { await release.promise; throw new Error("OLD_SOURCE_FAILURE"); } }),
      }));
      const record = owner.records.get("sftp");
      await until(() => record.lastPublished !== null && !record.publishing, "initial maintenance action did not publish");
      const first = record.lastPublished;
      const result = await model.invoke("native_window_request", {
        expected: first.session, requestId: 31,
        command: { operation: "event", args: { lease: first.lease, revision: first.revision, handlerId: record.view.tree.props.onExecute.id, values: [] } },
      });
      assert.equal(result.value.accepted, true);
      const action = owner.maintenanceActions.get("sftp");
      if (replaceOwner) owner.dispose();
      else {
        owner.update(descriptor("sftp", "maintenance-mount", "job-b", undefined, { children: "NEW_SOURCE" }));
        await until(() => record.lastPublished?.lease !== first.lease, "replacement source did not publish");
      }
      const publications = model.publications.length;
      release.resolve();
      await action.completion;
      assert.equal(model.publications.length, publications);
      assert.equal(record.maintenanceError, "");
      assert.equal(model.calls.filter(call => call.command === "native_windows_picker_owner" && call.args.kind === null).length, replaceOwner ? 0 : 1);
    });
  }
});

test("editor save continues to await its full handler acknowledgement", async () => {
  await withOwner("editor-save-terminal-ack", async (owner, model) => {
    const release = deferred();
    let entered = false, acknowledged = false;
    owner.update(descriptor("sftp-editor", "editor-mount", "doc-a", undefined, { modal: false,
      children: createElement(nativeViewComponents.SftpTextEditor, { docId: "doc-a", version: 0, metadata: {}, disabled: false,
        onRequestDocument() {}, onPatch() {}, onClose() {}, onSave: async () => { entered = true; await release.promise; } }),
    }));
    const record = owner.records.get("sftp-editor");
    await until(() => record.lastPublished !== null && !record.publishing, "editor view did not publish");
    const first = record.lastPublished;
    const pending = model.invoke("native_window_request", {
      expected: first.session, requestId: 32,
      command: { operation: "event", args: { lease: first.lease, revision: first.revision, handlerId: record.view.tree.props.onSave.id, values: ["doc-a", 0] } },
    }).then(value => { acknowledged = true; return value; });
    await until(() => entered, "editor save did not start");
    await tick();
    assert.equal(acknowledged, false);
    release.resolve();
    assert.equal((await pending).ok, true);
    assert.equal(acknowledged, true);
  });
});

test("a handler already entered before authentication continues once without being relabelled unaccepted", async () => {
  await withOwner("coalesced-modal-started-handler", async (owner, model) => {
    let started = 0, finished = 0;
    const entered = deferred(), finish = deferred();
    owner.update(descriptor("sftp", "root-mount", "same-directory", undefined, {
      children: createElement(Button, { onClick: async () => { started++; entered.resolve(); await finish.promise; finished++; } }, "执行一次"),
    }));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial action did not publish");
    const first = model.calls.find(call => call.command === "native_windows_owner_publish" && call.args.frame.type === "view")!;
    const handlerId = capability(first.args.frame.view, "执行一次");
    assert.ok(handlerId);
    const lease = record.lease;
    const request = model.invoke("native_window_request", {
      expected: first.args.expected, requestId: 1,
      command: { operation: "event", args: { lease, revision: first.args.frame.revision, handlerId, values: [] } },
    });
    await entered.promise;
    const auth = descriptor("auth", "auth-mount", "prompt", undefined, { authOwner: "check" });
    owner.update(auth);
    assert.equal(record.handlers.has(handlerId), false);
    owner.update({ ...auth, open: false });
    assert.equal(record.lease, lease);
    finish.resolve();
    const result = await request;
    assert.equal(result.ok, true);
    assert.equal(result.error?.notAccepted, undefined);
    assert.equal(started, 1);
    assert.equal(finished, 1);
  });
});

test("the real client grants lower displayed revision credit without unlocking a higher required display", async () => {
  await withOwner("real-client-lower-display-credit", async (owner, model) => {
    model.autoDisplayAck = false;
    let edits = 0, draft = "original";
    const render = () => descriptor("sftp", "root-mount", "same-directory", undefined, {
      children: createElement(TextField, { label: "路径草稿", value: draft, onChange: (event: { target: { value: string } }) => { edits++; draft = event.target.value; owner.update(render()); } }),
    });
    owner.update(render());
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial owner view did not settle");
    const bridge = new NativeWindowBridge(model.clientTransport("sftp"));
    const claimGate = model.hold("native_windows_owner_claim", "", args => args.windowId === "app-sftp");
    try {
      await bridge.connect();
      await until(() => bridge.getSnapshot().view !== null && !record.publishing, "initial client view did not arrive");
      const lease = bridge.getSnapshot().view.lease;
      await bridge.ackDisplayed(lease, bridge.getSnapshot().revision);
      await until(() => !record.publishing, "initial ACK did not settle");
      const oldHandler = bridge.getSnapshot().view.tree.props.onChange.id;
      const interrupted = bridge.event(oldHandler, [{ target: { value: "interrupted" }, preventDefault() {} }]).catch((error: unknown) => String(error));
      await claimGate.entered.promise;
      owner.setTheme("light");
      await until(() => record.pendingDisplay !== null && !record.publishing && bridge.getSnapshot().revision === record.pendingDisplay.revision, "lower pending view did not reach the client");
      const lower = record.pendingDisplay;
      const auth = descriptor("auth", "auth-mount", "prompt", undefined, { authOwner: "check" });
      owner.update(auth);
      await until(() => model.windows.get("auth")?.visible === true && !owner.records.get("auth").publishing, "auth did not open");
      owner.update({ ...auth, open: false });
      await until(() => model.windows.get("auth")?.visible === false, "auth did not close");
      claimGate.release.resolve();
      assert.match(await interrupted, /操作未执行/);
      const response = model.calls.find(call => call.command === "native_windows_owner_respond" && call.args.error?.notAccepted)!;
      const floor = response.args.error.notAccepted.revision;
      assert.ok(floor > lower.revision);
      assert.equal(bridge.getSnapshot().ready, false);
      assert.equal(bridge.getSnapshot().error, "");
      const beforeCredit = model.calls.length;
      await bridge.ackDisplayed(lease, lower.revision);
      assert.ok(model.calls.slice(beforeCredit).some(call => call.command === "native_window_client_ready" && call.args.revision === lower.revision), "a legitimate complete DOM below the input floor must still grant owner publication credit");
      assert.equal(bridge.getSnapshot().ready, false, "lower publication credit must not unlock the newer required controls");
      await until(() => bridge.getSnapshot().revision >= floor && !record.publishing, "required view remained blocked behind its lower display credit");
      assert.equal(edits, 0);
      assert.equal(model.calls.filter(call => call.command === "native_window_request").length, 1);
      await bridge.ackDisplayed(lease, bridge.getSnapshot().revision);
      assert.equal(bridge.getSnapshot().ready, true);
      const currentHandler = bridge.getSnapshot().view.tree.props.onChange.id;
      const explicit = bridge.event(currentHandler, [{ target: { value: "fresh explicit" }, preventDefault() {} }]);
      await until(() => edits === 1 && bridge.getSnapshot().revision > floor, "fresh explicit input did not publish its result");
      await bridge.ackDisplayed(lease, bridge.getSnapshot().revision);
      await explicit;
      assert.equal(draft, "fresh explicit");
      assert.equal(edits, 1);
      assert.equal(model.calls.filter(call => call.command === "native_window_attach").length, 1);
    } finally {
      claimGate.release.resolve();
      bridge.dispose();
    }
  });
});

test("the real client keeps an interrupted retired capability healthy while authentication is still blocking", async () => {
  await withOwner("real-client-retired-cap-during-auth", async (owner, model) => {
    model.autoDisplayAck = false;
    let edits = 0;
    owner.update(descriptor("sftp", "root-mount", "same-directory", undefined, {
      children: createElement(TextField, { label: "路径草稿", value: "original", onChange: () => { edits++; } }),
    }));
    const record = owner.records.get("sftp");
    await until(() => record.lastPublished !== null && !record.publishing, "initial owner view did not settle");
    const bridge = new NativeWindowBridge(model.clientTransport("sftp"));
    const claimGate = model.hold("native_windows_owner_claim", "", args => args.windowId === "app-sftp");
    try {
      await bridge.connect();
      await until(() => bridge.getSnapshot().view !== null && !record.publishing, "initial client view did not arrive");
      const lease = bridge.getSnapshot().view.lease;
      await bridge.ackDisplayed(lease, bridge.getSnapshot().revision);
      await until(() => !record.publishing, "initial ACK did not settle");
      const oldHandler = bridge.getSnapshot().view.tree.props.onChange.id;
      const interrupted = bridge.event(oldHandler, [{ target: { value: "interrupted" }, preventDefault() {} }]).catch((error: unknown) => String(error));
      await claimGate.entered.promise;
      const auth = descriptor("auth", "auth-mount", "prompt", undefined, { authOwner: "check" });
      owner.update(auth);
      await until(() => model.windows.get("auth")?.visible === true && !record.publishing, "auth did not block the SFTP view");
      claimGate.release.resolve();
      assert.match(await interrupted, /操作未执行/);
      assert.equal(bridge.getSnapshot().error, "", "a retired pre-handler action must not revoke the whole client session");
      assert.equal(edits, 0);
      const response = model.calls.find(call => call.command === "native_windows_owner_respond")!;
      assert.equal(response.args.error?.notAccepted?.code, "staleCapability");
      owner.update({ ...auth, open: false });
    } finally {
      claimGate.release.resolve();
      bridge.dispose();
    }
  });
});
