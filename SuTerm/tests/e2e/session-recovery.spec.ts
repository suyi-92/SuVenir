import {expect,test,type Page} from "@playwright/test";
import {emitSsh,installSshMock,sshCalls} from "./ssh-fixture";
const host={id:"tmux-host",name:"Tmux",address:"192.0.2.14",port:22,user:"tester",group:"test",note:""};
async function seed(page:Page){
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(host=>localStorage.setItem("suterm.hosts.v1",JSON.stringify([host])),host);
  await page.reload();
  await page.getByRole("button",{name:"后台",exact:true}).click();
  await page.getByRole("button",{name:"终端现场恢复",exact:true}).click();
}
async function selectHost(page:Page){await page.getByRole("combobox",{name:"恢复主机",exact:true}).click();await page.getByRole("option",{name:host.name,exact:true}).click();}
test("create saves an independent record, duplicate clicks reuse it, reconnect and startup use attach",async({page})=>{
  await seed(page);await selectHost(page);const dialog=page.getByRole("dialog",{name:"终端现场恢复",exact:true});
  await dialog.getByRole("textbox",{name:"可恢复终端名称",exact:true}).fill("Long task");await dialog.getByRole("button",{name:"新建可恢复终端",exact:true}).click();
  await expect.poll(async()=>(await sshCalls(page,"ssh_connect")).length).toBe(1);
  const first=(await sshCalls(page,"ssh_connect"))[0];expect(first.args.managedSession.action).toBe("create");expect(first.args.managedSession.sessionId).toMatch(/^suterm-/u);
  const row=dialog.getByRole("region",{name:"Long task 恢复记录",exact:true});await expect(row.getByRole("button",{name:"附着恢复",exact:true})).toBeDisabled();
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem("suterm.session-recovery.v1")!).records[0].layout?.managed?.length??0)).toBe(1);
  await emitSsh(page,first.args.sessionId,{type:"status",status:"disconnected",message:"synthetic disconnect"});
  await row.getByRole("button",{name:"附着恢复",exact:true}).click();
  await expect.poll(async()=>(await sshCalls(page,"ssh_connect")).length).toBe(2);expect((await sshCalls(page,"ssh_connect")).at(-1)!.args.managedSession).toEqual({...first.args.managedSession,action:"attach"});
  await page.reload();await expect(page.getByRole("region",{name:"主机首页",exact:true})).toBeVisible();expect(await sshCalls(page,"ssh_connect")).toHaveLength(0);
  await page.getByRole("button",{name:"终端恢复",exact:true}).click();await page.getByRole("region",{name:"Long task 恢复记录",exact:true}).getByRole("button",{name:"附着恢复",exact:true}).click();
  await expect.poll(async()=>(await sshCalls(page,"ssh_connect")).length).toBe(1);expect((await sshCalls(page,"ssh_connect"))[0].args.managedSession.action).toBe("attach");
});
test("tmux absence reports the actual failure and binding preserves verified server identity",async({page})=>{
  await seed(page);await selectHost(page);const dialog=page.getByRole("dialog",{name:"终端现场恢复",exact:true});
  await dialog.getByRole("button",{name:"读取远端 tmux 会话",exact:true}).click();let job=(await sshCalls(page,"tool_start")).at(-1)!.args.request;
  await emitSsh(page,job.jobId,{type:"output",stream:"stderr",sequence:1,data:Array.from(new TextEncoder().encode("tmux is required. Install tmux on this host."))});
  await emitSsh(page,job.jobId,{type:"finished",reason:"completed",exitCode:127,message:"remote command ended"});await expect(dialog).toContainText("Install tmux on this host");
  await dialog.getByRole("button",{name:"读取远端 tmux 会话",exact:true}).click();job=(await sshCalls(page,"tool_start")).at(-1)!.args.request;
  await emitSsh(page,job.jobId,{type:"output",stream:"stdout",sequence:1,data:Array.from(new TextEncoder().encode("SUTERM_TMUX_LIST_V3\neditor|123:456:$7|0|1\nSUTERM_TMUX_LIST_END\n"))});
  await emitSsh(page,job.jobId,{type:"finished",reason:"completed",exitCode:0,message:"remote command ended"});
  await dialog.getByRole("button",{name:"绑定并附着 editor",exact:true}).click();
  await expect.poll(async()=>(await sshCalls(page,"ssh_connect")).length).toBe(1);expect((await sshCalls(page,"ssh_connect"))[0].args.managedSession).toEqual({action:"attach",sessionId:"editor",identity:"123:456:$7",controlMode:true});
  const row=dialog.getByRole("region",{name:"editor 恢复记录",exact:true});await row.getByRole("button",{name:"结束远端会话",exact:true}).click();
  await expect(row.getByRole("button",{name:"确认结束远端会话",exact:true})).toBeDisabled();await row.getByRole("textbox",{name:"确认结束的 tmux 会话名称",exact:true}).fill("editor");
  await row.getByRole("button",{name:"确认结束远端会话",exact:true}).click();job=(await sshCalls(page,"tool_start")).at(-1)!.args.request;expect(job.command).toContain("kill-session -t '$7'");expect(job.command).toContain("123:456:$7");
  await emitSsh(page,job.jobId,{type:"output",stream:"stdout",sequence:1,data:Array.from(new TextEncoder().encode("SUTERM_TMUX_ENDED_V1\n"))});await emitSsh(page,job.jobId,{type:"finished",reason:"completed",exitCode:0,message:"ended"});await expect(row).toContainText("已明确结束");
});
