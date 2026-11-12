import { expect, test, type Locator } from "@playwright/test";
import { installSshMock, outputSsh, sshCalls } from "../e2e/ssh-fixture";

type LayoutTestWindow = Window & {
  __productionLayoutNodes: Record<string, { element: Element; pane: Element; xterm: Element }>;
};

async function expectDividerLine(divider: Locator, direction: "horizontal" | "vertical") {
  const bounds = (await divider.boundingBox())!;
  const line = await divider.evaluate(element => {
    const style = getComputedStyle(element, "::before");
    return { width: Number.parseFloat(style.width), height: Number.parseFloat(style.height),
      opacity: Number.parseFloat(style.opacity), background: style.backgroundColor, content: style.content };
  });
  expect(line.content).not.toBe("none");
  expect(line.opacity).toBe(1);
  expect(line.background).not.toBe("transparent");
  expect(line.background).not.toBe("rgba(0, 0, 0, 0)");
  expect(line.width).toBeCloseTo(direction === "horizontal" ? bounds.width : 1, 0);
  expect(line.height).toBeCloseTo(direction === "vertical" ? bounds.height : 1, 0);
}

for (const theme of ["light", "dark"] as const) {
  test(`bundled split styles keep resizing and pane docking aligned in ${theme} mode`, async ({ page }) => {
    await installSshMock(page);
    await page.addInitScript(theme => {
      localStorage.setItem("suterm.design.v3", "1");
      localStorage.setItem("mono-theme", theme);
      localStorage.setItem("suterm.hosts.v1", JSON.stringify([{
        id: "production-layout", name: "Production layout", address: "192.0.2.18", port: 22,
        user: "fixture", group: "fixture", note: "Isolated production layout fixture",
      }]));
    }, theme);
    await page.goto("/");
    await page.getByRole("button", { name: "打开 Production layout 终端", exact: true }).click();
    await page.getByRole("button", { name: "上下分屏", exact: true }).click();
    const panes = page.locator(".session-pane:visible");
    await expect(panes).toHaveCount(2);
    const identities = await panes.locator(".terminal-emulator").evaluateAll(elements => {
      (window as LayoutTestWindow).__productionLayoutNodes = Object.fromEntries(elements.map(element => [
        element.getAttribute("data-session-id")!,
        { element, pane: element.closest(".session-pane")!, xterm: element.querySelector(".xterm")! },
      ]));
      return elements.map(element => element.getAttribute("data-session-id"));
    });
    const connections = await sshCalls(page, "ssh_connect");
    for (const call of connections) await outputSsh(page, call.args.sessionId, "\r\nPRODUCTION_LAYOUT_HISTORY\r\nfixture$ ");
    const shell = page.locator(".split-divider-shell");
    await expect(shell).toHaveCSS("position", "absolute");
    await expect(shell).toHaveCSS("z-index", "2");
    const divider = page.getByRole("separator", { name: "上下分屏比例", exact: true });
    await page.mouse.move(10, 10);
    await expectDividerLine(divider, "horizontal");
    const tab = page.getByRole("button", { name: "切换到 Production layout 会话 1", exact: true });
    await tab.hover();
    await expect(tab).toHaveCSS("cursor", "default");
    const first = page.locator('.session-pane[data-pane-number="1"]');
    const second = page.locator('.session-pane[data-pane-number="2"]');
    for (const offset of [100, -80]) {
      const bounds = (await divider.boundingBox())!;
      const center = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
      await page.mouse.move(center.x, center.y);
      await page.mouse.down();
      await expect(page.locator("html")).toHaveAttribute("data-split-resizing", "vertical");
      await expect(page.getByRole("button", { name: "应用设置", exact: true })).toHaveCSS("cursor", "row-resize");
      const previous = Number(await divider.getAttribute("aria-valuenow"));
      await page.mouse.move(center.x, center.y + offset, { steps: 12 });
      await page.mouse.up();
      await page.mouse.move(10, 10);
      await expect.poll(async () => Number(await divider.getAttribute("aria-valuenow"))).not.toBe(previous);
      const firstBox = (await first.boundingBox())!;
      const secondBox = (await second.boundingBox())!;
      const movedDivider = (await divider.boundingBox())!;
      const centerY = movedDivider.y + movedDivider.height / 2;
      expect(centerY).toBeGreaterThan(firstBox.y + firstBox.height);
      expect(centerY).toBeLessThan(secondBox.y);
      expect(Math.abs(movedDivider.x - firstBox.x)).toBeLessThanOrEqual(1);
      await expectDividerLine(divider, "horizontal");
    }
    const firstBounds = (await first.boundingBox())!;
    const secondBounds = (await second.boundingBox())!;
    expect(firstBounds.y + firstBounds.height).toBeLessThan(secondBounds.y);
    await second.locator(".pane-heading").hover();
    const handle = second.getByRole("button", { name: "拖动 Production layout 会话 2", exact: true });
    const dragBounds = (await handle.boundingBox())!;
    await page.mouse.move(dragBounds.x + dragBounds.width / 2, dragBounds.y + dragBounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(firstBounds.x + firstBounds.width / 2, firstBounds.y + firstBounds.height - 80, { steps: 12 });
    await expect(page.locator(".pane-drop-preview")).toHaveCount(0);
    await page.mouse.move(firstBounds.x + 14, firstBounds.y + firstBounds.height / 2, { steps: 12 });
    const preview = page.locator(".pane-drop-preview");
    await expect(preview).toHaveAttribute("data-side", "left");
    await expect(preview).toHaveCSS("position", "fixed");
    await expect(first.locator(".xterm-screen")).toHaveCSS("cursor", "default");
    expect(await page.evaluate(() => document.documentElement.style.cursor)).toBe("");
    await expect(preview).toHaveAttribute("data-target-session-id", identities[0]!);
    await expect(preview.locator("span")).toHaveCount(0);
    await expect(preview).toHaveCSS("border-top-width", "0px");
    const marker = (await preview.boundingBox())!;
    expect(marker.width).toBe(3);
    expect(marker.height).toBeLessThanOrEqual(112);
    expect(marker.x - firstBounds.x).toBeCloseTo(4, 0);
    expect(marker.y).toBeGreaterThanOrEqual(firstBounds.y);
    expect(marker.y + marker.height).toBeLessThanOrEqual(firstBounds.y + firstBounds.height);
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    const moved = (await second.boundingBox())!;
    const targetAfterDrop = (await first.boundingBox())!;
    expect(moved.x + moved.width).toBeLessThanOrEqual(targetAfterDrop.x);
    const horizontalDivider = page.getByRole("separator", { name: "左右分屏比例", exact: true });
    await page.mouse.move(10, 10);
    await expectDividerLine(horizontalDivider, "vertical");
    const horizontalBounds = (await horizontalDivider.boundingBox())!;
    const horizontalCenter = { x: horizontalBounds.x + horizontalBounds.width / 2, y: horizontalBounds.y + horizontalBounds.height / 2 };
    await page.mouse.move(horizontalCenter.x, horizontalCenter.y);
    await page.mouse.down();
    await expect(page.locator("html")).toHaveAttribute("data-split-resizing", "horizontal");
    await expect(page.getByRole("button", { name: "应用设置", exact: true })).toHaveCSS("cursor", "col-resize");
    await page.mouse.move(horizontalCenter.x + 40, horizontalCenter.y, { steps: 8 });
    await page.mouse.up();
    const leftBounds = (await second.boundingBox())!;
    const rightBounds = (await first.boundingBox())!;
    const finalDivider = (await horizontalDivider.boundingBox())!;
    expect(finalDivider.x + finalDivider.width / 2).toBeGreaterThan(leftBounds.x + leftBounds.width);
    expect(finalDivider.x + finalDivider.width / 2).toBeLessThan(rightBounds.x);
    await expect(page.locator("html")).not.toHaveAttribute("data-split-resizing");
    expect(await panes.locator(".terminal-emulator").evaluateAll(elements => elements.every(element => {
      const saved = (window as LayoutTestWindow).__productionLayoutNodes[element.getAttribute("data-session-id")!];
      return element === saved.element && element.closest(".session-pane") === saved.pane && element.querySelector(".xterm") === saved.xterm;
    }))).toBe(true);
    expect(new Set(await panes.locator(".terminal-emulator").evaluateAll(elements => elements.map(element => element.getAttribute("data-session-id"))))).toEqual(new Set(identities));
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  });
}
