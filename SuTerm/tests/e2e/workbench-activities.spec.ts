import { expect, test } from "@playwright/test";
import { installSshMock, openBackground, outputSsh, sshCalls } from "./ssh-fixture";

test("a host row menu accepts pointer clicks beside a wide tool at minimum size", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installSshMock(page, true, [{ alias: "row-target", address: "192.0.2.49", port: 22, user: "demo" }]);
  await page.goto("/");
  const rail = page.getByRole("navigation", { name: "活动栏" });
  await rail.getByRole("button", { name: "SFTP 文件管理" }).click();
  const files = page.getByRole("dialog", { name: "SFTP 文件管理" });
  await expect(files).toBeVisible();
  await rail.getByRole("button", { name: "主机", exact: true }).click();
  const row = page.getByRole("complementary", { name: "连接面板" }).getByRole("article", { name: "row-target" });
  await row.getByRole("button", { name: "row-target 操作" }).click();
  await page.getByRole("menuitem", { name: "SFTP 文件管理" }).click();
  await expect(files.getByRole("combobox", { name: "文件主机" })).toContainText("row-target");
  expect(await sshCalls(page, "tool_start")).toHaveLength(0);
});

test("forty hosts share a keyboard-accessible sidebar with background jobs and keep their pane identities", async ({ page }) => {
  const aliases = Array.from({ length: 20 }, (_, i) => ({
    alias: `config-${i}`, address: `192.0.2.${i + 1}`, port: 22, user: "demo", identityFile: "C:/demo/key"
  }));
  const saved = Array.from({ length: 20 }, (_, i) => ({
    id: `saved-${i}`, name: i < 2 ? "同名节点" : `local-long-host-${i}`, address: `198.51.100.${i + 1}`,
    port: 22, user: "demo", group: "构建", note: `测试备注 ${i}`,
  }));
  await installSshMock(page, true, aliases);
  await page.goto("/");
  await page.evaluate(hosts => localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts)), saved);
  await page.reload();
  const rail = page.getByRole("navigation", { name: "活动栏" });
  const hosts = page.getByRole("complementary", { name: "连接面板" });
  await rail.getByRole("button", { name: "主机", exact: true }).press("Enter");
  await expect(hosts.getByRole("article")).toHaveCount(40);
  const leftEdges = await hosts.locator(".host-row .session-dot").evaluateAll(dots =>
    dots.map(dot => dot.getBoundingClientRect().left));
  expect(Math.max(...leftEdges) - Math.min(...leftEdges)).toBeLessThan(1);
  const duplicates = hosts.getByRole("article", { name: "同名节点", exact: true });
  await expect(duplicates.first()).toContainText("198.51.100.1");
  await expect(duplicates.last()).toContainText("198.51.100.2");
  await duplicates.last().getByRole("button", { name: "打开 同名节点 终端" }).press("Enter");
  expect((await sshCalls(page, "ssh_connect"))[0].args.host.id).toBe("saved-1");
  await page.getByRole("button", { name: "左右分屏", exact: true }).click();
  const panes = page.locator(".session-pane:visible");
  await expect(panes).toHaveCount(2);
  const paneIds = () => panes.evaluateAll(nodes => nodes.map(node => node.getAttribute("data-pane-session-id")));
  const original = await paneIds();
  const calls = await sshCalls(page, "ssh_connect");
  const currentPane = page.locator('.session-pane[data-primary="true"]');
  const primaryId = await currentPane.getAttribute("data-pane-session-id");
  await duplicates.last().getByRole("button", { name: "切换到 同名节点 终端" }).press("Enter");
  await expect(currentPane).toHaveAttribute("data-pane-session-id", primaryId!);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);

  await openBackground(page);
  await expect(hosts).toBeHidden();
  await outputSsh(page, calls[0].args.sessionId, "\r\nSTILL_RUNNING\r\n");
  await expect(panes.first().locator(".xterm-rows")).toContainText("STILL_RUNNING");
  await rail.getByRole("button", { name: "后台", exact: true }).press("Enter");
  await expect(page.locator("#background-panel")).toBeHidden();
  await rail.getByRole("button", { name: "主机", exact: true }).click();
  expect(await paneIds()).toEqual(original);
  expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

  const config = hosts.getByRole("article", { name: "config-0", exact: true });
  const menu = config.getByRole("button", { name: "config-0 操作", exact: true });
  await menu.press("Enter");
  await page.getByRole("menuitem", { name: "主机详情" }).press("Enter");
  const details = page.getByRole("dialog", { name: "主机详情" });
  await expect(details).toContainText("C:/demo/key");
  await details.press("Escape");
  await expect(menu).toBeFocused();
  await menu.press("Enter");
  await page.getByRole("menuitem", { name: "保存到本机" }).press("Enter");
  const edit = page.getByRole("dialog", { name: "保存 config 主机" });
  await edit.getByLabel("连接名称").fill("保存的节点");
  await edit.getByRole("button", { name: "保存连接" }).click();
  await expect(hosts.getByRole("article")).toHaveCount(40);
  await expect(hosts.getByRole("article", { name: "保存的节点" })).toBeVisible();
  await duplicates.first().getByRole("button", { name: "同名节点 操作" }).press("Enter");
  await page.getByRole("menuitem", { name: "工具连接检查" }).press("Enter");
  const check = page.getByRole("dialog", { name: "工具连接检查", exact: true });
  await check.getByRole("button", { name: "开始检查", exact: true }).click();
  const jobs = await sshCalls(page, "tool_start");
  expect(jobs).toHaveLength(1);
  expect(jobs[0].args.request.host.id).toBe("saved-0");
  const background = await openBackground(page);
  await background.getByRole("button", { name: "打开并管理 工具连接检查 · 同名节点" }).press("Enter");
  expect(await sshCalls(page, "tool_start")).toHaveLength(1);
  expect(await sshCalls(page, "tool_cancel")).toHaveLength(0);
});
