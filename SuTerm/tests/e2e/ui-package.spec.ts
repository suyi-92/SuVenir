import { expect, test, type Locator, type Page } from "@playwright/test";
import { chooseApplicationAction } from "./ssh-fixture";

const host = {
  id: "ui-package-host",
  name: "ui-package-host",
  address: "192.0.2.73",
  port: 22,
  user: "tester",
  group: "开发环境",
  note: "Isolated fixed-package acceptance fixture",
};

async function seed(page: Page) {
  await page.goto("/");
  await page.evaluate((host) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("mono-theme", "dark");
  }, host);
  await page.reload();
}

async function movePointerToWorkspace(page: Page) {
  const viewport = page.viewportSize()!;
  await page.mouse.move(viewport.width / 2 - 30, viewport.height - 18);
  await page.mouse.move(viewport.width / 2, viewport.height - 12, { steps: 5 });
}

async function focusStyle(target: Locator) {
  return target.evaluate((element) => {
    const style = getComputedStyle(element);
    return { outline: style.outlineStyle, shadow: style.boxShadow };
  });
}

async function expectInViewport(target: Locator, page: Page) {
  await expect(target).toBeVisible();
  const box = await target.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
}

async function expectReleased(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  await expect(page.locator("body")).not.toHaveAttribute("data-scroll-locked");
}

for (const closeAction of ["关闭弹窗", "知道了"]) {
  test(`pointer closing help with ${closeAction} restores focus without a stale tooltip`, async ({ page }) => {
    await seed(page);
    const help = page.getByRole("button", { name: "应用设置", exact: true });
    const ordinary = await focusStyle(help);
    await help.hover();
    await expect(page.getByRole("tooltip", { name: "应用设置" })).toBeVisible();
    await help.click();
    const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
    await settings.getByRole("button", { name: "帮助", exact: true }).click();
    await settings.getByRole("button", { name: "使用帮助", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "SuTerm 使用帮助", exact: true });
    await expect(dialog).toBeFocused();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await dialog.getByRole("button", { name: closeAction, exact: true }).click();
    await movePointerToWorkspace(page);
    await expect(settings.getByRole("button", { name: "使用帮助", exact: true })).toBeFocused();
    await settings.getByRole("button", { name: "关闭", exact: true }).click();
    await expectReleased(page);
    await expect(help).toBeFocused();
    await expect.poll(() => focusStyle(help)).toEqual(ordinary);
    // Wait beyond the former shared TooltipProvider delay.
    await page.waitForTimeout(650);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await help.hover();
    await expect(page.getByRole("tooltip", { name: "应用设置" })).toBeVisible();
    await movePointerToWorkspace(page);
    await expect(page.getByRole("tooltip")).toHaveCount(0);
  });
}

test("keyboard help dismissal restores a visible focus indicator without a hover explanation", async ({ page }) => {
  await seed(page);
  const help = page.getByRole("button", { name: "应用设置", exact: true });
  await movePointerToWorkspace(page);
  await help.focus();
  // Enter the control through an actual keyboard focus transition.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(help).toBeFocused();
  await expect(page.getByRole("tooltip", { name: "应用设置" })).toBeVisible();
  await page.keyboard.press("Enter");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: "帮助", exact: true }).press("Enter");
  const helpItem = settings.getByRole("button", { name: "使用帮助", exact: true });
  await helpItem.focus();
  await helpItem.press("Enter");
  const dialog = page.getByRole("dialog", { name: "SuTerm 使用帮助", exact: true });
  await expect(dialog).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(helpItem).toBeFocused();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expectReleased(page);
  await expect(help).toBeFocused();
  expect((await focusStyle(help)).shadow).not.toBe("none");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(help).toBeFocused();
  await expect(page.getByRole("tooltip", { name: "应用设置" })).toBeVisible();
});

for (const theme of ["dark", "light"]) {
  test(`fixed-package forms and help remain usable at the minimum window in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 920, height: 620 });
    await seed(page);
    if (theme === "light") {
      await page.getByRole("button", { name: "切换浅色模式", exact: true }).click();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    await page.getByRole("button", { name: "新建连接", exact: true }).click();
    const createDialog = page.getByRole("dialog", { name: "新建连接", exact: true });
    const createName = createDialog.getByLabel("连接名称", { exact: true });
    const createClose = createDialog.getByRole("button", { name: "关闭弹窗", exact: true });
    await expect(createDialog).toBeFocused();
    await expect(createName).not.toBeFocused();
    await expect(createName).toHaveJSProperty("autofocus", false);
    await createDialog.press("Tab");
    await expect(createClose).toBeFocused();
    await createClose.press("Tab");
    await expect(createName).toBeFocused();
    await page.keyboard.insertText("Keyboard connection draft");
    await expect(createName).toHaveValue("Keyboard connection draft");
    await createDialog.getByRole("button", { name: "取消", exact: true }).click();
    await expectReleased(page);

    const edit = page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true });
    await expectInViewport(edit, page);
    await edit.press("Shift+F10");
    await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
    await expectInViewport(dialog, page);
    const name = dialog.getByLabel("连接名称", { exact: true });
    const close = dialog.getByRole("button", { name: "关闭弹窗", exact: true });
    await expect(dialog).toBeFocused();
    await expect(name).not.toBeFocused();
    await expect(name).toHaveJSProperty("autofocus", false);
    await dialog.press("Tab");
    await expect(close).toBeFocused();
    await close.press("Tab");
    await expect(name).toBeFocused();
    const group = dialog.getByRole("combobox", { name: "分组", exact: true });
    const groups = page.getByRole("listbox", { name: "分组候选" });
    await group.click();
    await expect(groups.getByRole("option")).toHaveCount(1);
    await groups.getByRole("option", { name: host.group, exact: true }).click();
    await expect(group).toHaveValue(host.group);
    await expect(group).toBeFocused();
    await group.press("ArrowDown");
    await expect(groups).toBeVisible();
    await group.press("Escape");
    await expect(groups).toBeHidden();
    await expect(dialog).toBeVisible();
    const cancel = dialog.getByRole("button", { name: "取消", exact: true });
    await expectInViewport(cancel, page);
    await cancel.click();
    await movePointerToWorkspace(page);
    await expectReleased(page);
    await expect(edit).toBeFocused();
    await page.waitForTimeout(650);
    await expect(page.getByRole("tooltip")).toHaveCount(0);

    await edit.press("Shift+F10");
    await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
    await expect(group).toHaveValue(host.group);
    await group.fill("部署项目");
    await group.press("Tab");
    await expect(group).toHaveValue("部署项目");
    const save = dialog.getByRole("button", { name: "保存连接", exact: true });
    await expectInViewport(save, page);
    await save.click();
    await expectReleased(page);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem("suterm.hosts.v1")!)[0].group)).toBe("部署项目");
    await page.reload();
    await edit.press("Shift+F10");
    await page.getByRole("menuitem", { name: "编辑主机", exact: true }).click();
    await expect(group).toHaveValue("部署项目");
    await group.click();
    await expect(groups.getByRole("option", { name: "部署项目", exact: true })).toBeVisible();
    await group.press("Escape");
    await cancel.click();

    await chooseApplicationAction(page, "使用帮助");
    const help = page.getByRole("dialog", { name: "SuTerm 使用帮助", exact: true });
    await expectInViewport(help, page);
    const confirm = help.getByRole("button", { name: "知道了", exact: true });
    await expectInViewport(confirm, page);
    await expectInViewport(help.getByRole("button", { name: "关闭弹窗", exact: true }), page);
    await confirm.click();
    const center = page.getByRole("dialog", { name: "应用设置" });
    await expect(center.getByRole("button", { name: "使用帮助", exact: true })).toBeFocused();
    await center.getByRole("button", { name: "关闭", exact: true }).click();
    await expectReleased(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
