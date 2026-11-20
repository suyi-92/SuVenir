import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, emitSsh, installSshMock, sshCalls } from "./ssh-fixture";

const firstHost = { id: "services-first", name: "服务测试主机 A", address: "192.0.2.50", port: 22,
  user: "tester", group: "测试", note: "" };
const secondHost = { ...firstHost, id: "services-second", name: "服务测试主机 B", address: "192.0.2.51" };
const containerId = "b".repeat(64);

function marker(jobId: string, status: string) {
  return `SUTERM_HOST_SERVICES_V1_${jobId}\t${status}\n`;
}

async function report(page: Page, jobId: string, body: string, securityContext = "fixture-security") {
  await emitSsh(page, jobId, { type: "transport", transportId: "fixture-transport", epoch: "fixture-epoch",
    channelId: 5, pid: 12345, securityContext, effectiveConfig: {} });
  const frame = `${marker(jobId, "begin")}${body}\n${marker(jobId, "end")}`;
  await emitSsh(page, jobId, { type: "output", stream: "stdout", sequence: 1, data: [...new TextEncoder().encode(frame)] });
  await emitSsh(page, jobId, { type: "finished", reason: "completed", exitCode: 0, message: "" });
}

async function request(page: Page, count: number) {
  await expect.poll(async () => (await sshCalls(page, "tool_start")).length).toBe(count);
  return (await sshCalls(page, "tool_start")).at(-1)!.args.request;
}

async function openServices(page: Page) {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(items => localStorage.setItem("suterm.hosts.v1", JSON.stringify(items)), [firstHost, secondHost]);
  await page.reload();
  await chooseApplicationAction(page, "Linux 主机监控");
  const sidebar = page.getByRole("complementary", { name: "Linux 主机监控" });
  await sidebar.getByRole("tab", { name: /服务/u }).click();
  const selectHost = async (name: string) => {
    await sidebar.getByRole("combobox", { name: "监控主机" }).click();
    await page.getByRole("option", { name, exact: true }).click();
  };
  return { sidebar, selectHost };
}

test("service and container logs use an explicit host and clear old results on host change", async ({ page }) => {
  const { sidebar, selectHost } = await openServices(page);
  await expect(sidebar.getByText("请选择当前可连接的 SSH 主机。")).toBeVisible();
  await selectHost(firstHost.name);
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);

  await sidebar.getByRole("button", { name: "刷新 systemd 服务" }).click();
  const unitList = await request(page, 1);
  expect(unitList.host.id).toBe(firstHost.id);
  expect(unitList.command).toContain("systemctl list-units");
  await report(page, unitList.jobId, "ssh.service loaded active running OpenSSH\n");
  await expect(sidebar.getByRole("list", { name: "systemd 服务列表" })).toContainText("active");
  const unitLogButton = sidebar.getByRole("button", { name: "查看 ssh.service 的日志" });
  await unitLogButton.click();
  const unitLog = await request(page, 2);
  expect(unitLog.expectedSecurityContext).toBe("fixture-security");
  expect(unitLog.command).toContain("--unit=ssh.service");
  await report(page, unitLog.jobId, "fixture application log\n");
  await expect(sidebar.getByText("fixture application log")).toBeVisible();
  await sidebar.getByRole("button", { name: "关闭日志" }).click();
  await expect(unitLogButton).toBeFocused();

  const refreshDocker = sidebar.getByRole("button", { name: "刷新 Docker 容器" });
  await refreshDocker.click();
  const denied = await request(page, 3);
  await emitSsh(page, denied.jobId, { type: "output", stream: "stderr", sequence: 1, data: [...new TextEncoder().encode("permission denied: Docker socket")] });
  await emitSsh(page, denied.jobId, { type: "finished", reason: "completed", exitCode: 1, message: "" });
  await expect(sidebar.getByText(/当前 SSH 账户无权读取 Docker 列表/u)).toBeVisible();

  await refreshDocker.click();
  const dockerList = await request(page, 4);
  expect(dockerList.command).toContain("docker container ls --all --no-trunc");
  await report(page, dockerList.jobId, JSON.stringify({ ID: containerId, Names: "backup", Image: "backup:1", State: "exited", Status: "Exited (0)" }));
  await expect(sidebar.getByRole("list", { name: "Docker 容器列表" })).toContainText("Exited (0)");
  await sidebar.getByRole("button", { name: "查看 backup 的日志" }).click();
  const dockerLog = await request(page, 5);
  expect(dockerLog.command).toContain(containerId);
  expect(dockerLog.expectedSecurityContext).toBe("fixture-security");
  await page.evaluate(() => { (window as any).__sshTest.controls.holdToolCancel = true; });
  await selectHost(secondHost.name);
  await expect.poll(async () => (await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === dockerLog.jobId)).toBe(true);
  await report(page, dockerLog.jobId, "old host log must stay hidden");
  await expect(sidebar.getByText("old host log must stay hidden")).toHaveCount(0);
  await expect(sidebar.getByRole("list", { name: /服务列表|容器列表/u })).toHaveCount(0);
  await sidebar.getByRole("button", { name: "刷新 systemd 服务" }).click();
  const secondList = await request(page, 6);
  expect(secondList.host.id).toBe(secondHost.id);
  await report(page, secondList.jobId, "");

  await sidebar.getByRole("button", { name: "测量 SSH 响应" }).click();
  const response = await request(page, 7);
  expect(response.host.id).toBe(secondHost.id);
  expect(response.command).toContain("SUTERM_SSH_RESPONSE");
  await report(page, response.jobId, "SUTERM_SSH_RESPONSE");
  const milliseconds = sidebar.getByText(/^\d+\.\d ms$/u);
  await expect(milliseconds).toBeVisible();
  await selectHost(firstHost.name);
  await expect(milliseconds).toHaveCount(0);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("service controls confirm the exact target and report verified state or unknown results", async ({ page }) => {
  const { sidebar, selectHost } = await openServices(page);
  await selectHost(firstHost.name);
  await sidebar.getByRole("button", { name: "刷新 systemd 服务" }).click();
  const unitList = await request(page, 1);
  await report(page, unitList.jobId, "web.service loaded active running Web application\n");

  const stop = sidebar.getByRole("button", { name: "停止 web.service" });
  await stop.click();
  const unitConfirm = page.getByRole("alertdialog", { name: "确认停止服务" });
  await expect(unitConfirm).toContainText(firstHost.name);
  await expect(unitConfirm).toContainText("tester@192.0.2.50:22");
  await expect(unitConfirm).toContainText("web.service");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  await unitConfirm.getByRole("button", { name: "取消" }).click();
  await expect(unitConfirm).toHaveCount(0);
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);

  await stop.click();
  await unitConfirm.getByRole("button", { name: "确认停止" }).click();
  const unitStop = await request(page, 2);
  expect(unitStop.host.id).toBe(firstHost.id);
  expect(unitStop.expectedSecurityContext).toBe("fixture-security");
  expect(unitStop.command).toContain('stop -- "$unit"');
  const progress = sidebar.getByText("正在停止 web.service 并核对目标状态…");
  await expect(progress).toBeVisible();
  await selectHost(secondHost.name);
  await expect(progress).toHaveCount(0);
  await selectHost(firstHost.name);
  await expect(progress).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "刷新 systemd 服务" })).toBeDisabled();
  await chooseApplicationAction(page, "Linux 主机监控");
  await expect(sidebar).toHaveCount(0);
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === unitStop.jobId)).toBe(false);
  await report(page, unitStop.jobId, "Id=web.service\nLoadState=loaded\nActiveState=inactive\n");
  await chooseApplicationAction(page, "Linux 主机监控");
  await expect(sidebar.getByText("web.service的停止命令已完成，当前状态为 inactive。")).toBeVisible();
  await expect(stop).toHaveCount(0);

  await sidebar.getByRole("button", { name: "刷新 Docker 容器" }).click();
  const dockerList = await request(page, 3);
  await report(page, dockerList.jobId, JSON.stringify({ ID: containerId, Names: "backup", Image: "backup:1", State: "exited", Status: "Exited (0)" }));
  await sidebar.getByRole("button", { name: "启动 backup" }).click();
  const dockerConfirm = page.getByRole("alertdialog", { name: "确认启动容器" });
  await expect(dockerConfirm).toContainText(containerId);
  expect(await sshCalls(page, "tool_start")).toHaveLength(3);
  await dockerConfirm.getByRole("button", { name: "确认启动" }).click();
  const dockerStart = await request(page, 4);
  expect(dockerStart.command).toContain(containerId);
  expect(dockerStart.command).toContain('docker container start -- "$container"');
  expect(dockerStart.expectedSecurityContext).toBe("fixture-security");
  await selectHost(secondHost.name);
  await emitSsh(page, dockerStart.jobId, { type: "finished", exitCode: null, reason: "timedOut", message: "timeout" });
  await expect(sidebar.getByText(/请刷新列表核对当前状态/u)).toHaveCount(0);
  await selectHost(firstHost.name);
  await expect(sidebar.getByText(/请刷新列表核对当前状态/u)).toBeVisible();
  await expect(sidebar.getByRole("button", { name: "启动 backup" })).toHaveCount(0);
  expect(await sshCalls(page, "tool_start")).toHaveLength(4);
  expect((await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === dockerStart.jobId)).toBe(false);
  await sidebar.getByRole("button", { name: "刷新 Docker 容器" }).click();
  const verifiedList = await request(page, 5);
  await report(page, verifiedList.jobId, JSON.stringify({ ID: containerId, Names: "backup", Image: "backup:1", State: "running", Status: "Up 1 minute" }));
  await expect(sidebar.getByRole("button", { name: "停止 backup" })).toBeVisible();
  await expect(sidebar.getByText(/请刷新列表核对当前状态/u)).toHaveCount(0);
});

test("log follow deduplicates snapshots, cancels the bound read, and restart requires confirmation", async ({ page }) => {
  const { sidebar, selectHost } = await openServices(page);
  await selectHost(firstHost.name);
  await sidebar.getByRole("button", { name: "刷新 systemd 服务" }).click();
  const list = await request(page, 1);
  await report(page, list.jobId, "web.service loaded active running Web application\n");
  await sidebar.getByRole("button", { name: "查看 web.service 的日志" }).click();
  await report(page, (await request(page, 2)).jobId, "first line\nshared line\n");
  await sidebar.getByRole("button", { name: "跟随日志", exact: true }).click();
  const follow = await request(page, 3);
  expect(follow.expectedSecurityContext).toBe("fixture-security");
  expect(follow.command).toContain("--unit=web.service");
  await report(page, follow.jobId, "shared line\nnew line\n");
  const log = sidebar.locator('pre[aria-label="日志内容"]');
  expect(await log.textContent()).toBe("first line\nshared line\nnew line");
  const next = await request(page, 4);
  await sidebar.getByRole("button", { name: "停止跟随", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "tool_cancel")).some(call => call.args.jobId === next.jobId)).toBe(true);
  await report(page, next.jobId, "stopped follow must stay hidden");
  await expect(log).not.toContainText("stopped follow must stay hidden");

  await sidebar.getByRole("button", { name: "重启 web.service", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "确认重启服务" });
  await expect(confirmation).toContainText("web.service");
  expect(await sshCalls(page, "tool_start")).toHaveLength(4);
  await confirmation.getByRole("button", { name: "确认重启", exact: true }).click();
  const restart = await request(page, 5);
  expect(restart.expectedSecurityContext).toBe("fixture-security");
  expect(restart.command).toContain('try-restart -- "$unit"');
  await report(page, restart.jobId, "Id=web.service\nLoadState=loaded\nActiveState=active\n");
  await expect(sidebar.getByText("web.service的重启命令已完成，当前状态为 active。")).toBeVisible();
});
