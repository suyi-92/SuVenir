import { expect, test } from "@playwright/test";
import { installSshMock, sshCalls } from "./ssh-fixture";

test("quick SSH filters ordinary text, reuses a config alias and only launches parsed temporary targets", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "through_jump", address: "192.0.2.1", user: "known", port: 2200 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "快速连接 SSH", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await expect(search).toBeFocused();
  for (const value of ["through", "ssh -p 2200 known@192.0.2.1 whoami"]) {
    await search.fill(value);
    await search.press("Enter");
    await expect(page.locator(".session-tab")).toHaveCount(0);
  }
  await search.fill("through_jump");
  await search.press("Enter");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)?.args.host)
    .toMatchObject({ id: "ssh-config:through_jump", sshAlias: "through_jump" });
  await search.fill("ssh -p 2222 dev@[2001:db8::a]");
  const quickButton = page.getByRole("button", { name: "临时连接 dev@[2001:db8::a]:2222", exact: true });
  await expect(quickButton).toBeVisible();
  await quickButton.click();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)?.args.host)
    .toMatchObject({ user: "dev", address: "2001:db8::a", port: 2222 });
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  const persistent = await page.evaluate(() => [localStorage.getItem("suterm.workspace.v1"), localStorage.getItem("suterm.hosts.v1")].join(" "));
  expect(persistent).not.toContain("2001:db8::a");
});

test("host search reveals collapsed descendants and direct edit keeps the current group", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(() => {
    const host = { address: "192.0.2.4", port: 22, user: "test", note: "" };
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([
      { ...host, id: "one", name: "compute-east", group: "团队 / 计算" },
      { ...host, id: "two", name: "personal-shell", group: "未分组" },
      { ...host, id: "three", name: "related-shell", group: "团队管理" },
    ]));
  });
  await page.reload();
  const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
  const search = panel.getByRole("searchbox", { name: "搜索主机", exact: true });
  const group = panel.getByRole("button", { name: "团队", exact: true });
  const child = panel.getByRole("button", { name: "计算", exact: true });
  const edit = panel.getByRole("button", { name: "编辑 compute-east", exact: true });
  await expect(search).toBeVisible();
  await expect(panel.getByRole("button", { name: "未分组", exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "可连接主机" })).toBeVisible();
  await expect(child).toHaveAttribute("aria-expanded", "true");
  const countStyle = () => group.locator("small").evaluate(element => {
    const { backgroundColor, color, outlineStyle } = getComputedStyle(element);
    return { backgroundColor, color, outlineStyle };
  });
  for (const forcedColors of ["none", "active"] as const) {
    await page.emulateMedia({ forcedColors });
    await search.hover();
    const countAtRest = await countStyle();
    const groupAtRest = await group.evaluate(element => getComputedStyle(element).backgroundColor);
    await group.hover();
    await expect(group).toHaveCSS("background-color", groupAtRest);
    expect(await countStyle()).toEqual(countAtRest);
  }
  await page.emulateMedia({ forcedColors: "none" });

  await group.press("Enter");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(child).toHaveCount(0);
  await search.fill("compute");
  await expect(edit).toBeVisible();
  await edit.press("Enter");
  const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
  await expect(dialog.getByRole("combobox", { name: "分组", exact: true })).toHaveValue("团队 / 计算");
  await dialog.getByRole("button", { name: "取消", exact: true }).click();
  await expect(edit).toBeFocused();
  await search.fill("");
  await expect(group).toHaveAttribute("aria-expanded", "false");
  await expect(edit).toHaveCount(0);

  await panel.getByRole("button", { name: "筛选主机", exact: true }).click();
  await page.getByRole("combobox", { name: "主机分组", exact: true }).click();
  await page.getByRole("option", { name: "团队", exact: true }).click();
  await expect(edit).toBeVisible();
  await expect(panel.getByRole("article")).toHaveCount(1);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("host discovery distinguishes scanning from an empty result", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
  await expect(panel.getByText("添加第一台主机", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    runtime.invoke = async (command: string, args: unknown) => {
      if (command === "ssh_environment") await new Promise<void>(resolve => { (window as any).__releaseScan = resolve; });
      return invoke(command, args);
    };
  });
  await panel.getByText("SSH config 主机", { exact: true }).click();
  await panel.getByRole("button", { name: "重新检测 config" }).click();
  await expect(panel.getByText("正在检测 SSH 主机", { exact: true })).toBeVisible();
  await expect(panel.getByText("添加第一台主机", { exact: true })).toHaveCount(0);
  await page.evaluate(() => (window as any).__releaseScan());
  await expect(panel.getByText("添加第一台主机", { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 920, height: 620 });
  await page.getByRole("button", { name: "新建连接", exact: true }).click();
  const form = page.getByRole("dialog", { name: "新建连接", exact: true });
  const group = form.getByRole("combobox", { name: "分组", exact: true });
  await expect(group).toHaveValue("");
  await expect(group).not.toHaveAttribute("aria-required");
  await group.click();
  const choices = page.getByRole("listbox", { name: "分组候选", exact: true });
  await expect(choices).toBeVisible();
  await expect(choices.getByRole("option")).toHaveCount(0);
  await group.press("Escape");
  const port = form.getByRole("textbox", { name: "端口", exact: true });
  await expect(port).toHaveAttribute("placeholder", "沿用配置");
  expect(await port.evaluate((input: HTMLInputElement) => {
    const style = getComputedStyle(input);
    const measure = document.createElement("canvas").getContext("2d")!;
    const placeholder = getComputedStyle(input, "::placeholder");
    measure.font = `${placeholder.fontWeight} ${placeholder.fontSize} ${placeholder.fontFamily}`;
    return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
      - measure.measureText(input.placeholder).width;
  })).toBeGreaterThanOrEqual(0);
  await form.getByRole("textbox", { name: "连接名称", exact: true }).fill("no-group");
  await form.getByRole("textbox", { name: "主机地址", exact: true }).fill("192.0.2.10");
  await form.getByRole("button", { name: "保存连接", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(panel.getByRole("button", { name: "未分组", exact: true })).toBeVisible();
  await expect(panel.getByRole("article", { name: "no-group", exact: true })).toBeVisible();
});
