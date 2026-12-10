import { expect, test } from "@playwright/test";
import { hostRowConnect, installSshMock, sshCalls } from "./ssh-fixture";

const host = { alias: "command-fixture", address: "192.0.2.35", port: 22, user: "tester" };

for (const width of [1280, 920]) test(`commands stay centered above homepage, terminal and file views at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 920 ? 620 : 880 });
  await installSshMock(page, true, [host]);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "工作台命令", exact: true });
  const workbench = page.locator(".workbench");
  const geometry = () => workbench.evaluate(root => {
    const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect().toJSON();
    return { body: rect(".workbench-body"), row: rect(".workbench-titlebar"),
      launcher: rect(".workbench-command-entry"), content: rect(".workbench-command-content") };
  });
  await expect(trigger).toBeVisible();
  await expect(trigger).toHaveText("工作台命令Alt+F10");
  await expect(trigger).toHaveAccessibleName("工作台命令");
  await expect(trigger).toHaveAttribute("aria-keyshortcuts", "Alt+F10");
  const baseline = await geometry();
  expect(baseline.launcher.x + baseline.launcher.width / 2).toBe(width / 2);
  expect(baseline.row.top).toBe(0);
  expect(baseline.launcher.top).toBeGreaterThan(0);
  expect(baseline.launcher.bottom).toBeLessThan(baseline.row.bottom);
  expect(baseline.launcher.top - baseline.row.top).toBe(baseline.row.bottom - baseline.launcher.bottom);
  expect(baseline.content.x + baseline.content.width / 2).toBeCloseTo(width / 2, 1);
  expect(baseline.row.bottom).toBe(baseline.body.top);
  expect(baseline.body.top).toBeLessThanOrEqual(34);

  async function checkOverlay(name: string) {
    await expect(trigger).toHaveCount(1);
    const before = await geometry();
    expect(before).toEqual(baseline);
    await trigger.click();
    const picker = page.getByRole("dialog", { name, exact: true });
    await expect(picker.getByRole("combobox", { name: `搜索${name}` })).toBeFocused();
    const popup = (await picker.boundingBox())!;
    expect(popup.x).toBe(before.launcher.x);
    expect(popup.width).toBe(before.launcher.width);
    expect(popup.y).toBeGreaterThan(before.launcher.bottom);
    expect(await picker.evaluate(element => getComputedStyle(element, "::backdrop").backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    expect(await geometry()).toEqual(before);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }

  await expect(page.getByRole("region", { name: "主机首页" })).toBeVisible();
  await checkOverlay("工作台命令");
  const rail = page.getByRole("navigation", { name: "活动栏" });
  await expect(rail.getByRole("button", { name: "工作台命令", exact: true })).toHaveCount(0);
  await hostRowConnect(page.getByRole("article", { name: host.alias, exact: true })).click();
  const tabs = page.locator(".workspace-topbar");
  await expect(tabs).toHaveCSS("height", "42px");
  await expect(tabs.getByRole("button", { name: "终端命令", exact: true })).toHaveCount(0);
  await checkOverlay("终端命令");
  await rail.getByRole("button", { name: "文件", exact: true }).click();
  const files = page.getByRole("complementary", { name: "文件", exact: true });
  await files.getByRole("button", { name: "打开文件工作台" }).click();
  await expect(files.getByRole("button", { name: "返回终端工作台" })).toBeVisible();
  await expect(tabs).toBeHidden();
  await checkOverlay("终端命令");
});

test.describe("native desktop titlebar", () => {
  test.use({ deviceScaleFactor: 1.5, viewport: { width: 920, height: 620 } });

  test("centers the command frame in the visible caption and clears dragging for the palette", async ({ page }) => {
    await installSshMock(page, true, [host]);
    await page.goto("/");
    const titlebar = page.locator(".workbench-titlebar");
    const trigger = page.getByRole("button", { name: "工作台命令", exact: true });
    await expect(trigger).toBeVisible();
    await page.evaluate(() => {
      const runtime = (window as any).__TAURI_INTERNALS__;
      const invoke = runtime.invoke;
      runtime.invoke = (command: string, args: unknown) => command === "workbench_titlebar_bounds"
        ? Promise.resolve([62, 437, 11])
        : invoke(command, args);
      window.dispatchEvent(new Event("resize"));
    });
    await expect(titlebar).toHaveAttribute("data-drag", "true");
    const frame = titlebar.locator(".workbench-command-entry");
    await expect(frame).toHaveCSS("width", "320px");
    const launcher = (await frame.boundingBox())!;
    const body = (await page.locator(".workbench-body").boundingBox())!;
    const visibleTop = 11 / 1.5;
    expect(body.y).toBeCloseTo(visibleTop + 62 / 1.5, 1);
    expect(launcher.x + launcher.width / 2).toBe(460);
    expect(launcher.y + launcher.height / 2).toBeCloseTo((visibleTop + body.y) / 2, 1);
    const content = (await trigger.locator(".workbench-command-content").boundingBox())!;
    expect(content.x + content.width / 2).toBeCloseTo(460, 1);
    await trigger.click();
    const palette = page.getByRole("dialog", { name: "工作台命令", exact: true });
    await expect(palette).toBeVisible();
    const popup = (await palette.boundingBox())!;
    expect(popup.x).toBe(launcher.x);
    expect(popup.width).toBe(launcher.width);
    expect(popup.y).toBeGreaterThan(launcher.y + launcher.height);
    await expect(titlebar).not.toHaveAttribute("data-drag", "true");
    await page.mouse.click(45, 20);
    await expect(palette).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(titlebar).toHaveAttribute("data-drag", "true");
  });
});

test("the command chooser keeps IME keys and held Enter out of the terminal", async ({ page }) => {
  await installSshMock(page, true, [host]);
  await page.goto("/");
  await hostRowConnect(page.getByRole("article", { name: host.alias, exact: true })).click();
  const terminal = page.locator('.session-pane[data-primary="true"] .xterm-helper-textarea');
  await terminal.press("Alt+F10");
  const picker = page.getByRole("dialog", { name: "终端命令", exact: true });
  const search = picker.getByRole("combobox", { name: "搜索终端命令" });
  await expect(search).toBeFocused();
  const close = picker.getByRole("button", { name: "关闭命令搜索" });
  await page.keyboard.press("Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(search).toBeFocused();
  await search.fill("字号");
  const smaller = picker.getByRole("option", { name: "减小终端字号" });
  await search.press("ArrowDown");
  await expect(smaller).toHaveAttribute("aria-selected", "true");
  await search.dispatchEvent("compositionstart");
  await search.press("ArrowDown");
  await search.press("Enter");
  await search.press("Escape");
  await expect(smaller).toHaveAttribute("aria-selected", "true");
  await expect(search).toBeFocused();
  await search.dispatchEvent("compositionend");
  await page.keyboard.down("Enter");
  await page.keyboard.down("Enter");
  await expect(picker).toBeVisible();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  await page.keyboard.up("Enter");
  await expect(picker).toHaveCount(0);
  await expect(terminal).toBeFocused();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1") ?? "{}").sessions?.[0]?.fontSize)).toBe(13);
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);

  await terminal.press("Alt+F10");
  await search.fill("增大终端字号");
  await page.keyboard.down("Enter");
  await page.keyboard.press("Escape");
  await page.keyboard.down("Enter");
  await expect(search).toBeFocused();
  await page.keyboard.up("Enter");
  await expect(picker).toHaveCount(0);
  await expect(terminal).toBeFocused();
  expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.workspace.v1")!).sessions[0].fontSize)).toBe(13);
});

test("incoming authentication dismisses the palette and blocks its shortcut until the prompt closes", async ({ page }) => {
  await installSshMock(page, true, [host]);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "工作台命令", exact: true });
  await trigger.click();
  const picker = page.getByRole("dialog", { name: "工作台命令", exact: true });
  await expect(picker).toBeVisible();
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const invoke = runtime.invoke;
    let prompting = true;
    runtime.invoke = (command: string, args: unknown) => {
      if (command === "ssh_shared_auth_state") return Promise.resolve(prompting ? [{
        transportId: "auth-transport", epoch: "auth-epoch", promptId: "auth-prompt", text: "Fixture password",
        target: "tester@192.0.2.35", waitingConsumers: [], consumerLabels: {},
      }] : []);
      if (command === "ssh_shared_auth_cancel") { prompting = false; return Promise.resolve(); }
      return invoke(command, args);
    };
  });
  const auth = page.getByRole("dialog", { name: "共享 SSH 认证" });
  await expect(auth).toBeVisible();
  await expect(picker).toHaveCount(0);
  await page.keyboard.press("Alt+F10");
  await expect(auth).toBeVisible();
  await expect(picker).toHaveCount(0);
  await auth.getByRole("button", { name: "关闭弹窗" }).click();
  await expect(auth).toBeHidden();
  await expect(trigger).toBeEnabled();
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  await expect(picker).toBeVisible();
});
