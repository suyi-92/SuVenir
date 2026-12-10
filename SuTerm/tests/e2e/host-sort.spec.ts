import { expect, test, type Page } from "@playwright/test";
import type { Host } from "../../src/hosts";
import { createWorkspace } from "../../src/workspace";
import { createWorkspaceDocument, defaultTerminalSettings } from "../../src/workspace-storage";
import { chooseHostScope, installSshMock, sshCalls } from "./ssh-fixture";

const preferenceKey = "suterm.host-sort.v1";

function savedHost(id: string, name: string, group: string): Host {
  return { id, name, group, address: `${id}.example.test`, port: 22, user: "fixture", note: "" };
}

function sortField(page: Page) {
  return page.getByRole("combobox", { name: "排序方式", exact: true });
}

async function openHostFilters(page: Page) {
  await page.getByRole("button", { name: "筛选主机", exact: true }).click();
}

async function chooseSort(page: Page, name: string) {
  await openHostFilters(page);
  await sortField(page).click();
  await page.getByRole("option", { name, exact: true }).click();
}

test("host sorting keeps group order, sorts saved and discovered hosts together, and remembers the choice", async ({ page }) => {
  const saved = [
    savedHost("gateway", "Zulu gateway", "Production"),
    savedHost("compute-10", "node10", "Production/Compute"),
    savedHost("compute-2", "Node2", "Production/Compute"),
    savedHost("database", "Alpha database", "Database"),
    savedHost("vps-10", "vps10", "SSH config"),
    savedHost("vps-2", "VPs2", "SSH config"),
  ];
  const discovered = [
    { alias: "alpha", address: "192.0.2.43", port: 22, user: "remote" },
    { alias: "vps2", address: "192.0.2.42", port: 2222, user: "remote" },
  ];
  const workspace = createWorkspaceDocument(createWorkspace(), [], ["vps-10", "ssh-config:alpha", "compute-2"],
    defaultTerminalSettings, { connectionsOpen: true, commandsOpen: false });
  await installSshMock(page, true, discovered);
  await page.addInitScript(({ saved, workspace }) => {
    if (!localStorage.getItem("suterm.hosts.v1")) localStorage.setItem("suterm.hosts.v1", JSON.stringify(saved));
    if (!localStorage.getItem("suterm.workspace.v1")) localStorage.setItem("suterm.workspace.v1", JSON.stringify(workspace));
  }, { saved, workspace });
  await page.goto("/");

  const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
  const list = panel.getByRole("list", { name: "主机列表", exact: true });
  const topGroups = list.locator(":scope > .connection-host-group > .connection-group-heading .connection-group-label > span");
  const rows = list.locator(".host-row-name");
  const production = list.getByRole("button", { name: "Production", exact: true });
  await expect(topGroups).toHaveText(["Production", "Database", "SSH config"]);
  await expect(rows).toHaveText(["Zulu gateway", "Node2", "node10", "Alpha database", "alpha", "VPs2", "vps2", "vps10"]);
  await openHostFilters(page);
  const filters = page.getByRole("dialog", { name: "筛选主机", exact: true });
  await expect(filters.getByRole("radiogroup", { name: "主机范围" }).getByRole("radio", { name: "全部", exact: true })).toBeFocused();
  await expect(filters.getByRole("button", { name: /连接备份/u })).toHaveCount(0);
  await expect(filters.getByText(/台本机.*台 config/u)).toHaveCount(0);
  await expect(sortField(page)).toContainText("名称升序");
  await page.getByRole("button", { name: "关闭筛选主机", exact: true }).click();

  await production.click();
  await chooseSort(page, "名称降序");
  await expect(production).toHaveAttribute("aria-expanded", "false");
  await expect(rows).toHaveText(["Alpha database", "vps10", "VPs2", "vps2", "alpha"]);
  await production.click();
  await expect(rows).toHaveText(["Zulu gateway", "node10", "Node2", "Alpha database", "vps10", "VPs2", "vps2", "alpha"]);
  const search = panel.getByRole("searchbox", { name: "搜索主机", exact: true });
  await search.fill("vps");
  await expect(rows).toHaveText(["vps10", "VPs2", "vps2"]);
  await search.clear();
  await openHostFilters(page);
  await page.getByRole("combobox", { name: "主机分组", exact: true }).click();
  await page.getByRole("option", { name: "Production", exact: true }).click();
  await expect(rows).toHaveText(["Zulu gateway", "node10", "Node2"]);
  await panel.getByRole("button", { name: "清除主机筛选", exact: true }).click();

  await chooseHostScope(page, "最近");
  await expect(rows).toHaveText(["vps10", "alpha", "Node2"]);
  await openHostFilters(page);
  await expect(sortField(page)).toHaveCount(0);
  await page.getByRole("button", { name: "关闭筛选主机", exact: true }).click();
  await chooseHostScope(page, "全部");
  await page.reload();
  await expect(topGroups).toHaveText(["Production", "Database", "SSH config"]);
  await expect(rows).toHaveText(["Zulu gateway", "node10", "Node2", "Alpha database", "vps10", "VPs2", "vps2", "alpha"]);

  await chooseSort(page, "原始顺序");
  await expect(rows).toHaveText(["Zulu gateway", "node10", "Node2", "Alpha database", "vps10", "VPs2", "alpha", "vps2"]);
  await page.reload();
  await openHostFilters(page);
  await expect(sortField(page)).toContainText("原始顺序");
  await page.getByRole("button", { name: "关闭筛选主机", exact: true }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!))).toEqual(saved);
  expect(await sshCalls(page, "ssh_config_prepare")).toHaveLength(0);
  expect(await sshCalls(page, "ssh_config_write")).toHaveLength(0);
  await list.getByRole("button", { name: "打开 vps2 终端", exact: true }).click();
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)?.args.host)
    .toMatchObject({ id: "ssh-config:vps2", sshAlias: "vps2", address: "192.0.2.42", port: 2222, user: "remote" });
});

for (const blocked of [false, true]) {
  test(`host sorting falls back to name ascending when its storage is ${blocked ? "unavailable" : "invalid"}`, async ({ page }) => {
    const saved = [savedHost("ten", "Host10", "Production"), savedHost("two", "Host2", "Production")];
    await page.addInitScript(({ saved, preferenceKey, blocked }) => {
      localStorage.setItem("suterm.hosts.v1", JSON.stringify(saved));
      localStorage.setItem(preferenceKey, "future-order");
      if (blocked) {
        const get = Storage.prototype.getItem;
        const set = Storage.prototype.setItem;
        Storage.prototype.getItem = function (key) {
          if (key === preferenceKey) throw new Error("read blocked");
          return get.call(this, key);
        };
        Storage.prototype.setItem = function (key, value) {
          if (key === preferenceKey) throw new Error("write blocked");
          return set.call(this, key, value);
        };
      }
    }, { saved, preferenceKey, blocked });
    await page.goto("/");
    const rows = page.getByRole("list", { name: "主机列表", exact: true }).locator(".host-row-name");
    await expect(rows).toHaveText(["Host2", "Host10"]);
    await chooseSort(page, "名称降序");
    await expect(rows).toHaveText(["Host10", "Host2"]);
  });
}
