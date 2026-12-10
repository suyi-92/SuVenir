import {resolve} from "node:path";
import {expect,test} from "@playwright/test";
import {chooseApplicationAction,chooseHostRowAction,installSshMock,sshCalls} from "./ssh-fixture";

const target={alias:"vps",address:"192.0.2.10",port:2222,user:"admin",editable:true,route:{mode:"direct" as const}};
const relay={alias:"jump-us",address:"192.0.2.20",port:2200,user:"relay",editable:true,route:{mode:"direct" as const},referencedBy:["vps"]};

test("imports a jump chain and protects a referenced relay from disabling",async({page})=>{
  await installSshMock(page,true,[{...target,route:{mode:"jump",chain:["jump-us"]}},relay]);
  await page.addInitScript(()=>localStorage.setItem("suterm.hosts.v1",JSON.stringify([{id:"relay",name:"jump-us",address:"192.0.2.20",port:2200,user:"relay",group:"SSH config",note:"",sshAlias:"jump-us",auth:"default",isJumpHost:true}])));
  await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await expect(editor.getByRole("combobox",{name:"连接路由",exact:true})).toContainText("跳板机");
  await expect(editor.getByRole("list",{name:"已选跳板（按连接顺序）"})).toContainText("1. jump-us");
  await page.screenshot({animations:"disabled",path:resolve(test.info().config.rootDir,"../../.local/jump-hosts/route-editor.png")});
  await editor.getByRole("button",{name:"取消",exact:true}).click();await chooseHostRowAction(page,"jump-us","编辑主机");
  await expect(editor).toContainText("被 1 台主机引用");await expect(editor.getByRole("checkbox",{name:"停用此跳板机"})).toBeDisabled();
  await expect(editor.getByRole("checkbox",{name:"加入跳板机池"})).toBeDisabled();
});

test("inline sync preview keeps fields editable, expires on edits, and generates a clean direct candidate",async({page})=>{
  await installSshMock(page,true,[target]);await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await page.setViewportSize({width:760,height:520});
  expect(await page.evaluate(()=>document.documentElement.scrollHeight<=window.innerHeight)).toBe(true);
  const preview=editor.getByRole("button",{name:"预览同步 Diff",exact:true});
  await preview.click();const card=editor.getByRole("region",{name:"同步 Diff 预览",exact:true});await expect(card).toBeVisible();
  for(const name of ["主机地址","端口","用户名","IdentityFile 路径"])await expect(editor.getByRole("textbox",{name,exact:true})).toBeEnabled();
  await expect(editor.getByRole("combobox",{name:"连接路由",exact:true})).toBeEnabled();
  await expect(card).not.toContainText("# SuTerm profile:");await expect(card).not.toContainText("ProxyCommand none");await expect(card.getByRole("button",{name:"继续修改"})).toHaveCount(0);
  const buttonBox=(await preview.boundingBox())!,cardBox=(await card.boundingBox())!;
  expect(cardBox.y).toBeGreaterThanOrEqual(buttonBox.y+buttonBox.height);expect(cardBox.y-buttonBox.y-buttonBox.height).toBeLessThan(24);
  const edit=(await sshCalls(page,"ssh_config_prepare")).at(-1)!.args.edit;expect(edit.profileId).toBeUndefined();expect(edit.identityOnly).toBeUndefined();
  await editor.getByRole("textbox",{name:"主机地址",exact:true}).fill("changed.test");await expect(card).toBeHidden();
  await preview.click();await expect(card).toBeVisible();await card.getByRole("button",{name:"收起预览",exact:true}).click();await expect(card).toBeHidden();
  await expect(editor.getByRole("textbox",{name:"主机地址",exact:true})).toHaveValue("changed.test");
});

test("preview validation errors do not become external configuration conflicts",async({page})=>{
  await installSshMock(page,true,[target]);await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");
  await page.evaluate(()=>{const r=(window as any).__TAURI_INTERNALS__,original=r.invoke;r.invoke=(command:string,args:any)=>command==="ssh_config_prepare"?Promise.reject(new Error("请填写有效跳板")):original(command,args);});
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});await editor.getByRole("button",{name:"预览同步 Diff",exact:true}).click();
  await expect(editor).toContainText("请填写有效跳板");await expect(editor.getByRole("button",{name:"重新载入合并",exact:true})).toHaveCount(0);
  await expect(editor.getByRole("textbox",{name:"主机地址",exact:true})).toBeEnabled();
});

test("active sessions permit immediate config sync without closing the connection",async({page})=>{
  await installSshMock(page,true,[target,relay]);await page.goto("/");
  await page.getByRole("button",{name:"打开 vps 终端",exact:true}).click();await expect.poll(async()=>(await sshCalls(page,"ssh_connect")).length).toBe(1);
  await chooseHostRowAction(page,"vps","编辑主机");const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await editor.getByRole("combobox",{name:"连接路由",exact:true}).click();await page.getByRole("option",{name:"跳板机（ProxyJump）",exact:true}).click();
  await editor.getByRole("combobox",{name:"添加跳板机",exact:true}).click();await page.getByRole("option",{name:/jump-us ·/u}).click();
  await editor.getByRole("button",{name:"保存连接",exact:true}).click();await expect(editor).toBeHidden();
  expect(await sshCalls(page,"ssh_config_write")).toHaveLength(1);expect(await sshCalls(page,"ssh_disconnect")).toHaveLength(0);
  expect((await sshCalls(page,"ssh_config_write"))[0].args.edit.route).toEqual({mode:"jump",chain:["jump-us"]});
  await expect(page.getByText("配置已同步，对新建立的连接生效",{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>localStorage.getItem("suterm.ssh.config-drafts.v1"))).toBeNull();
});

test("cyclic jump references are rejected before config or metadata writes",async({page})=>{
  await installSshMock(page,true,[target,{...relay,route:{mode:"jump",chain:["vps"]}}]);await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});await editor.getByRole("combobox",{name:"连接路由",exact:true}).click();await page.getByRole("option",{name:"跳板机（ProxyJump）",exact:true}).click();
  await editor.getByRole("combobox",{name:"添加跳板机",exact:true}).click();await page.getByRole("option",{name:/jump-us ·/u}).click();await editor.getByRole("button",{name:"保存连接",exact:true}).click();
  await expect(editor).toContainText("循环依赖");expect(await sshCalls(page,"ssh_config_write")).toHaveLength(0);
});

test("external edits merge unrelated fields and require an explicit choice for same-field conflicts",async({page})=>{
  await installSshMock(page,true,[target]);await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});await editor.getByRole("textbox",{name:"主机地址",exact:true}).fill("mine.test");
  await page.evaluate(()=>{const c=(window as any).__sshTest.controls;c.configHosts=c.configHosts.map((h:any)=>({...h,address:"external.test",port:2223}));});
  await editor.getByRole("button",{name:"保存连接",exact:true}).click();await expect(editor).toContainText("外部");
  await editor.getByRole("button",{name:"重新载入合并",exact:true}).click();await expect(editor).toContainText("相同字段已被双方修改");
  await editor.getByRole("button",{name:"覆盖本次字段",exact:true}).click();await expect(editor.getByRole("textbox",{name:"端口",exact:true})).toHaveValue("2223");
  await editor.getByRole("button",{name:"保存连接",exact:true}).click();await expect(editor).toBeHidden();
  expect((await sshCalls(page,"ssh_config_write")).at(-1)?.args.edit).toMatchObject({address:"mine.test",port:2223});
});

test("egress verification presents actual addresses and copyable UFW guidance",async({page})=>{
  await installSshMock(page,true,[target]);await page.goto("/");
  await page.evaluate(()=>{const runtime=(window as any).__TAURI_INTERNALS__,invoke=runtime.invoke;runtime.invoke=async(command:string,args:any)=>command==="ssh_egress_check"?{builtin:{ip:"203.0.113.9",elapsedMs:20,error:null},system:{ip:"203.0.113.9",elapsedMs:25,error:null},matches:true,command:"ufw allow from 203.0.113.9/32 to any port 2222 proto tcp"}:invoke(command,args);});
  await chooseHostRowAction(page,"vps","编辑主机");const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});await editor.getByRole("button",{name:"核验双端出口 IP",exact:true}).click();
  await expect(editor).toContainText("本次双端出口 IP 100% 一致");await expect(editor).toContainText("ufw allow from 203.0.113.9/32");await expect(editor).toContainText("新开窗口验活");
  await expect(editor).not.toContainText("请先保存并同步修改后再核验");
  const a=(await editor.getByRole("button",{name:"预览同步 Diff",exact:true}).boundingBox())!;
  const b=(await editor.getByRole("button",{name:"核验双端出口 IP",exact:true}).boundingBox())!;
  expect(a.y).toBe(b.y);expect(a.height).toBe(b.height);expect(b.width).toBeLessThan(220);
  await editor.getByRole("textbox",{name:"IdentityFile 路径",exact:true}).fill("changed-key");
  await expect(editor.getByRole("button",{name:"核验双端出口 IP",exact:true})).toBeDisabled();await expect(editor).toContainText("请先保存并同步修改后再核验");
  await expect(editor).not.toContainText("100% 一致");
  await editor.getByRole("button", {name:"取消", exact:true}).click();
  await chooseHostRowAction(page, "vps", "编辑主机");
  await expect(editor).not.toContainText("100% 一致");
  await expect(editor.getByRole("button", {name:"核验双端出口 IP", exact:true})).toBeEnabled();
});

test("adopting a legacy dedicated-key profile writes its literal key path and removes private runtime overrides",async({page})=>{
  await installSshMock(page);
  await page.addInitScript(()=>localStorage.setItem("suterm.hosts.v1",JSON.stringify([{id:"legacy-key",name:"legacy",address:"192.0.2.9",port:22,user:"deploy",group:"old",note:"",auth:"dedicated",keyPath:"C:/SSH %h keys/server",sshRoute:"direct"}])));
  await page.goto("/");await chooseHostRowAction(page,"legacy","编辑主机");const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await expect(editor.getByRole("combobox",{name:"认证方式",exact:true})).toContainText("专用密钥");
  expect(await sshCalls(page,"ssh_config_write")).toHaveLength(0);
  await editor.getByRole("button",{name:"写入 SSH 配置",exact:true}).click();
  await expect(editor.getByRole("textbox",{name:"IdentityFile 路径",exact:true})).toHaveValue("C:/SSH %%h keys/server");
  await editor.getByRole("button",{name:"保存连接",exact:true}).click();await expect(editor).toBeHidden();
  expect((await sshCalls(page,"ssh_config_write")).at(-1)?.args.edit).toMatchObject({identity:"C:/SSH %%h keys/server",route:{mode:"direct"}});
  const stored=await page.evaluate(()=>JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0]);
  expect(stored).toMatchObject({auth:"default",sshAlias:"legacy",routeManaged:true,useLocalProxy:false});expect(stored.sshRoute).toBeUndefined();expect(stored.keyPath).toBeUndefined();
});

test("pendingHost recovery retries metadata without rewriting the config",async({page})=>{
  await installSshMock(page);
  await page.addInitScript(()=>localStorage.setItem("suterm.hosts.v1",JSON.stringify([{id:"legacy-key",name:"legacy",address:"192.0.2.9",port:22,user:"deploy",group:"old",note:"",auth:"dedicated",keyPath:"C:/SSH keys/server",sshRoute:"direct"}])));
  await page.goto("/");await chooseHostRowAction(page,"legacy","编辑主机");
  await page.evaluate(()=>{const original=Storage.prototype.setItem;(window as any).__workingHostWriter=original;Storage.prototype.setItem=function(key,value){if(key==="suterm.hosts.v1")throw new Error("synthetic association failure");return original.call(this,key,value);};});
  const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});await editor.getByRole("button",{name:"写入 SSH 配置",exact:true}).click();await editor.getByRole("button",{name:"保存连接",exact:true}).click();
  await expect(editor).toContainText("SSH 配置已写入");await editor.getByRole("button",{name:"取消",exact:true}).click();
  await expect(page.getByText("SSH 配置保存待核对",{exact:true})).toBeVisible();
  await page.evaluate(()=>{Storage.prototype.setItem=(window as any).__workingHostWriter;});
  await page.getByRole("button",{name:"继续补全本机关联",exact:true}).click();
  await editor.getByRole("button",{name:"重试本机关联",exact:true}).click();await expect(editor).toBeHidden();
  expect(await sshCalls(page,"ssh_config_write")).toHaveLength(1);
  await page.getByRole("button",{name:"打开 legacy 终端",exact:true}).click();
  await expect.poll(async()=>(await sshCalls(page,"ssh_connect"))[0]?.args.host).toMatchObject({sshAlias:"legacy",auth:"default"});
  expect((await sshCalls(page,"ssh_connect"))[0]?.args.host.keyPath).toBeUndefined();
  expect((await sshCalls(page,"ssh_connect"))[0]?.args.host.sshRoute).toBeUndefined();
});

test("jump chips retain selection order, allow proxy hosts, and filter Git entries",async({page})=>{
  await installSshMock(page,true,[target,relay,{...relay,alias:"proxy-jump",route:{mode:"proxy",command:"connect %h %p"}}, {...relay,alias:"github.com-work",user:"git"}]);
  await page.addInitScript(()=>localStorage.setItem("suterm.hosts.v1",JSON.stringify([{id:"pool",name:"jump-us",address:"192.0.2.20",port:2200,user:"relay",group:"g",note:"",sshAlias:"jump-us",isJumpHost:true}])));
  await page.goto("/");await chooseHostRowAction(page,"vps","编辑主机");const editor=page.getByRole("dialog",{name:"编辑主机",exact:true});
  await editor.getByRole("combobox",{name:"连接路由",exact:true}).click();await page.getByRole("option",{name:"跳板机（ProxyJump）",exact:true}).click();
  const add=editor.getByRole("combobox",{name:"添加跳板机",exact:true});await add.click();
  const labels=await page.getByRole("option").allTextContents();expect(labels.indexOf("跳板机池")).toBeLessThan(labels.indexOf("其他主机"));expect(labels.join(" ")).not.toContain("github.com-work");
  await page.getByRole("option",{name:/proxy-jump ·/u}).click();await add.click();await page.getByRole("option",{name:/jump-us ·/u}).click();
  const chips=editor.getByRole("list",{name:"已选跳板（按连接顺序）"});await expect(chips).toContainText("1. proxy-jump");await expect(chips).toContainText("2. jump-us");
  await chips.getByRole("button",{name:"移除跳板 proxy-jump",exact:true}).click();await expect(chips).toContainText("1. jump-us");await expect(chips).not.toContainText("proxy-jump");
  await expect(editor).not.toContainText("被 0 台主机引用");await expect(editor.locator("textarea")).toHaveCount(0);
});


for (const editable of [true, false]) test(`jump pool flags stay local for ${editable ? "editable" : "read-only"} config hosts`, async ({page}) => {
  await installSshMock(page, true, [{...target, editable}]);
  await page.goto("/");
  const editor = page.getByRole("dialog", {name:"编辑主机", exact:true});
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!).find((h:any) => h.sshAlias === "vps"));
  for (const [label, checked] of [["加入跳板机池", true], ["停用此跳板机", true], ["停用此跳板机", false], ["加入跳板机池", false]] as const) {
    await chooseHostRowAction(page, "vps", "编辑主机");
    if (!editable) await expect(editor.getByRole("combobox", {name:"连接路由", exact:true})).toBeDisabled();
    const field = editor.getByRole("checkbox", {name:label, exact:true});
    await expect(field).toBeEnabled();
    await field.setChecked(checked);
    await editor.getByRole("button", {name:"保存连接", exact:true}).click();
    await expect(editor).toBeHidden();
    const host = await stored();
    expect(label === "加入跳板机池" ? !!host.isJumpHost : !!host.jumpDisabled).toBe(checked);
    expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
    expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
  }
});

test("app-host egress click executes in main through the native event capability", async ({page, context}) => {
  await installSshMock(page, true, [target]);
  await page.addInitScript(() => {
    const w = window as any;
    w.ipc = {};
    const listeners = new Map<string, number>(), pending = new Map<number, any>();
    const session = {ownerEpoch:1, clientEpoch:1, windowId:"app-host"};
    const state = {frame:null as any, calls:[] as any[], next:0};
    const emit = (event:string, payload:any) => w.__sshTest.dispatchEvent(listeners.get(event), payload);
    const original = w.__TAURI_INTERNALS__.invoke;
    w.__TAURI_INTERNALS__.invoke = async (command:string, args:any = {}) => {
      if (command === "plugin:event|listen") {listeners.set(args.event, args.handler); return args.handler;}
      if (command === "native_windows_owner_register") return 1;
      if (command === "native_windows_owner_status") return session;
      if (command === "native_windows_show" || command === "native_windows_hide") return;
      if (command === "native_windows_owner_publish" && args.frame.type === "view") {
        if (args.frame.view.kind === "host") state.frame = args.frame;
        emit("native-window-displayed", {session:args.expected,lease:args.frame.view.lease,revision:args.frame.revision});
        return;
      }
      if (command === "native_windows_owner_claim") return pending.get(args.id)?.claim ?? null;
      if (command === "native_windows_owner_respond") {pending.get(args.id)?.resolve(args.error);pending.delete(args.id);return;}
      if (command === "ssh_egress_check") {
        state.calls.push({window:w.__TAURI_INTERNALS__.metadata.currentWindow.label, args});
        return {builtin:{ip:"203.0.113.9",elapsedMs:20,error:null},system:{ip:"203.0.113.9",elapsedMs:25,error:null},matches:true,command:null};
      }
      return original(command, args);
    };
    w.__nativeEgress = {state, send(args:any) {
      const id = ++state.next;
      return new Promise(resolve => {
        pending.set(id, {resolve,claim:{session,command:{operation:"event",args}}});
        emit("native-window-request", {windowId:"app-host",id});
      });
    }};
  });
  await page.goto("/");
  await page.getByRole("button", {name:"编辑 vps", exact:true}).click();
  await expect.poll(() => page.evaluate(() => !!(window as any).__nativeEgress.state.frame)).toBe(true);
  const child = await context.newPage();
  await child.exposeFunction("sendHostEvent", (args:unknown) => page.evaluate(value => (window as any).__nativeEgress.send(value), args));
  await child.route("**/native-egress-fixture", route => route.fulfill({contentType:"text/html",body:'<!doctype html><html><body><div id="root"></div></body></html>'}));
  await child.goto("/native-egress-fixture");
  await child.evaluate(async () => {
    const w = window as any;
    w.__childCommands = [];
    w.__TAURI_INTERNALS__ = {metadata:{currentWindow:{label:"app-host"},currentWebview:{label:"app-host"}},invoke:async(command:string) => {
      w.__childCommands.push(command);
      throw new Error("此窗口不能直接访问主窗口运行时。");
    }};
    const refreshPath = "/@react-refresh";
    const refresh = await import(refreshPath); refresh.default.injectIntoGlobalHook(window);
    w.$RefreshReg$=()=>{}; w.$RefreshSig$=()=> (type:unknown)=>type; w.__vite_plugin_react_preamble_installed__=true;
  });
  async function displayLatest() {
    const frame = await page.evaluate(() => (window as any).__nativeEgress.state.frame);
    expect(JSON.stringify(frame)).not.toContain('"type":"SshEgressCheck"');
    await child.evaluate(async frame => {
      const harnessPath = "/tests/e2e/native-host-harness.tsx", protocolPath = "/src/native-view-protocol.tsx";
      const {mountNativeHost} = await import(harnessPath), {encodeNativeEventArgs} = await import(protocolPath);
      mountNativeHost(frame.view, {revision:frame.revision,send:(handlerId:string, values:unknown[]) =>
        (window as any).sendHostEvent({lease:frame.view.lease,revision:frame.revision,handlerId,values:encodeNativeEventArgs(values)})});
    }, frame);
  }
  await displayLatest();
  await child.getByRole("button", {name:"核验双端出口 IP", exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeEgress.state.calls.length)).toBe(1);
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as any).__nativeEgress.state.frame).includes("100% 一致"))).toBe(true);
  await displayLatest();
  await expect(child.getByText("本次双端出口 IP 100% 一致", {exact:true})).toBeVisible();
  expect(await page.evaluate(() => (window as any).__nativeEgress.state.calls[0])).toMatchObject({window:"main",args:{alias:"vps"}});
  expect(await child.evaluate(() => (window as any).__childCommands)).toEqual([]);
  await child.close();
});
