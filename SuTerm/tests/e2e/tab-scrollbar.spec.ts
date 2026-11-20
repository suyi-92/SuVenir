import { expect, test, type Page } from "@playwright/test";
import { chooseTerminalAction, expectTabInsideStrip, installSshMock, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

const host = {
  id: "scrollbar-host", name: "scrollbar-host", address: "192.0.2.150",
  port: 22, user: "tester", group: "fixture", note: "Isolated classic scrollbar fixture",
};

async function seed(page: Page) {
  await installSshMock(page);
  await page.addInitScript(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.goto("/");
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
}

test.use({
  launchOptions: {
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar,OverlayScrollbars,FluentOverlayScrollbar"],
  },
});

async function expectClassicScrollbar(page: Page) {
  const width = await page.evaluate(() => {
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:-1000px;top:-1000px;width:100px;height:100px;overflow:scroll";
    document.body.append(probe);
    const width = probe.offsetWidth - probe.clientWidth;
    probe.remove();
    return width;
  });
  expect(width).toBeGreaterThan(0);
}

for (const width of [920, 1280]) {
  test(`two tabs retain their full height without scrollbar tracks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 620 });
    await seed(page);
    await chooseTerminalAction(page, "打开新的 SSH 会话");
    await expectClassicScrollbar(page);
    const tabs = page.locator(".session-tabs");
    expect(await tabs.evaluate(element => ({
      verticalOverflow: element.scrollHeight - element.clientHeight,
      horizontalTrack: element.offsetHeight - element.clientHeight,
      verticalTrack: element.offsetWidth - element.clientWidth,
    }))).toEqual({ verticalOverflow: 0, horizontalTrack: 0, verticalTrack: 0 });
    const last = page.getByRole("button", { name: `切换到 ${host.name} 会话 2`, exact: true });
    await expectTabInsideStrip(page, last);
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
  });
}

test("overflowing tabs use the session menu and retain keyboard access without scrollbar tracks", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 620 });
  await seed(page);
  await setConnectionPanelOpen(page, false);
  for (let index = 0; index < 10; index++) {
    await chooseTerminalAction(page, "打开新的 SSH 会话");
  }
  await expectClassicScrollbar(page);
  const tabs = page.locator(".session-tabs");
  expect(await tabs.evaluate(element => ({
    horizontalOverflow: element.scrollWidth > element.clientWidth,
    verticalOverflow: element.scrollHeight - element.clientHeight,
    horizontalTrack: element.offsetHeight - element.clientHeight,
    verticalTrack: element.offsetWidth - element.clientWidth,
  }))).toEqual({ horizontalOverflow: false, verticalOverflow: 0, horizontalTrack: 0, verticalTrack: 0 });
  const overflow = page.getByRole("button", { name: "更多会话", exact: true });
  await overflow.press("ArrowDown");
  const menu = page.getByRole("menu", { name: "更多会话", exact: true });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(overflow).toBeFocused();
  const first = page.getByRole("button", { name: `切换到 ${host.name} 会话 1`, exact: true });
  const last = page.getByRole("button", { name: `切换到 ${host.name} 会话 11`, exact: true });
  await expectTabInsideStrip(page, last);
  await last.focus();
  await last.press("Home");
  await expect(first).toBeFocused();
  await expectTabInsideStrip(page, first);
  await first.press("End");
  await expect(last).toBeFocused();
  await expectTabInsideStrip(page, last);
  await last.press("Tab");
  const close = page.getByRole("button", { name: `关闭 ${host.name} 会话 11`, exact: true });
  await expect(close).toBeFocused();
  await close.press("Enter");
  await expect(page.locator(".session-tab")).toHaveCount(10);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(11);
  expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)).size).toBe(1);
});
