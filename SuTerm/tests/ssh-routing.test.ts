import assert from "node:assert/strict";
import test from "node:test";
import {affectedAliases, mergeConfigFields, routeError, jumpAlias, type ConnectionRoute} from "../src/ssh-routing.ts";
import {mergeConfigHosts, type Host} from "../src/hosts.ts";

const direct: ConnectionRoute = {mode:"direct"};
const jump = (...chain:string[]):ConnectionRoute=>({mode:"jump",chain});

test("route validation rejects self, indirect and multihop cycles and missing or duplicate aliases",()=>{
  assert.match(routeError(jump("A"),"a",new Map())!,/循环/u);
  const graph=new Map<string,ConnectionRoute>([["a",direct],["b",jump("a")],["c",direct]]);
  assert.match(routeError(jump("c","b"),"a",graph)!,/循环/u);
  assert.match(routeError(jump("absent"),"a",graph)!,/没有对应/u);
  assert.match(routeError(jump("b","root@B:22"),"a",graph)!,/不同/u);
  assert.equal(routeError(jump("c"),"a",graph),null);
  assert.equal(jumpAlias("root@[2001:db8::1]:2222"),"2001:db8::1");
});

test("jump replacement invalidates transitive consumers",()=>{
  const graph=new Map<string,ConnectionRoute>([["jump-us",direct],["a",jump("jump-us")],["b",jump("a")],["other",direct]]);
  assert.deepEqual([...affectedAliases("JUMP-US",graph)].sort(),["a","b","jump-us"]);
});

test("three-way merge preserves unrelated external fields and requires explicit field conflict resolution",()=>{
  const base={address:"old",port:22,note:"old"},draft={...base,address:"mine",note:"my note"},disk={...base,port:2222};
  assert.deepEqual(mergeConfigFields(base,draft,disk,["address","port"]),{value:{address:"mine",port:2222,note:"my note"},conflicts:[]});
  const conflict={...disk,address:"theirs"};
  assert.deepEqual(mergeConfigFields(base,draft,conflict,["address","port"]).conflicts,["address"]);
  assert.deepEqual(mergeConfigFields(base,draft,conflict,["address","port"],true),{value:{address:"mine",port:2222,note:"my note"},conflicts:[]});
});

test("config remains authoritative for managed connections after external route changes",()=>{
  const saved:Host={id:"a",name:"a",address:"old",user:"user",port:22,group:"g",note:"",auth:"default",sshAlias:"a",configLinked:true,routeManaged:true,sshRoute:"direct",useLocalProxy:true,isJumpHost:true};
  const [merged]=mergeConfigHosts([saved],[{alias:"a",address:"new",port:2222,user:"other",route:jump("jump-us")}]);
  assert.equal(merged.address,"new");assert.equal(merged.sshRoute,undefined);assert.equal(merged.useLocalProxy,false);assert.deepEqual(merged.configRoute,jump("jump-us"));assert.equal(merged.isJumpHost,true);
});
