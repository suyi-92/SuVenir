import { expect, test, type Locator, type Page } from "@playwright/test";
import { activeBackendId, installSshMock, outputSsh, setConnectionPanelOpen, sshCalls } from "./ssh-fixture";

const host = {
  id: "binary-input-host", name: "binary-host", address: "192.0.2.72",
  port: 22, user: "tester", group: "开发环境", note: "Synthetic binary input fixture",
};

async function openTerminal(page: Page) {
  await page.setViewportSize({ width: 1700, height: 900 });
  await installSshMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\nterminal.onBinary(data => (globalThis.__binaryReports ??= []).push(Array.from(data, value => value.charCodeAt(0))));`) });
  });
  await page.goto("/");
  await page.evaluate(host => localStorage.setItem("suterm.hosts.v1", JSON.stringify([host])), host);
  await page.reload();
  await page.getByRole("button", { name: `打开 ${host.name} 终端`, exact: true }).click();
  await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  await setConnectionPanelOpen(page, false);
  const pane = page.locator(".session-pane[data-primary=true] .terminal-emulator");
  await expect(pane.locator("textarea")).toBeVisible();
  await expect.poll(() => pane.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const screen = element.querySelector(".xterm-screen")!.getBoundingClientRect();
    return Math.abs(bounds.width - screen.width) < 20 && Math.abs(bounds.height - screen.height) < 30;
  })).toBe(true);
  return pane;
}

async function clickRemoteCell(pane: Locator) {
  const screen = pane.locator(".xterm-screen");
  const bounds = await screen.boundingBox();
  expect(bounds).not.toBeNull();
  await screen.click({ position: { x: bounds!.width * 0.85, y: 80 } });
}

async function reports(page: Page): Promise<number[][]> {
  return page.evaluate(() => (window as any).__binaryReports ?? []);
}

async function writes(page: Page, sessionId: string) {
  return (await sshCalls(page, "ssh_write"))
    .filter(call => call.args.sessionId === sessionId).map(call => call.args.data);
}

async function releaseWrite(page: Page, sessionId: string) {
  await page.evaluate(sessionId => {
    (window as any).__sshTest.controls.holdWrite = false;
    (window as any).__sshTest.releaseWrite(sessionId);
  }, sessionId);
}

test("legacy mouse reports retain high bytes and share text input ordering", async ({ page }) => {
  const pane = await openTerminal(page);
  const sessionId = await activeBackendId(page);
  await outputSsh(page, sessionId, "\u001b[?1000h");
  await expect(pane.locator(".xterm")).toHaveClass(/enable-mouse-events/u);
  await page.evaluate(() => { (window as any).__sshTest.controls.holdWrite = true; });
  await pane.locator("textarea").focus();
  await page.keyboard.insertText("before");
  await expect.poll(() => writes(page, sessionId)).toEqual(["before"]);
  await clickRemoteCell(pane);
  await expect.poll(async () => (await reports(page)).length).toBe(2);
  const binary = await reports(page);
  expect(binary.every(report => report.length === 6)).toBe(true);
  expect(binary[0].slice(0, 4)).toEqual([27, 91, 77, 32]);
  expect(binary[1].slice(0, 4)).toEqual([27, 91, 77, 35]);
  expect(binary[0].some(byte => byte > 127)).toBe(true);
  await page.keyboard.insertText("中文-after");
  expect(await writes(page, sessionId)).toEqual(["before"]);
  await releaseWrite(page, sessionId);
  await expect.poll(() => writes(page, sessionId)).toEqual(["before", ...binary, "中文-after"]);

  await outputSsh(page, sessionId, "\u001b[?1006h");
  await expect.poll(async () => (await sshCalls(page, "ssh_ack")).length).toBeGreaterThanOrEqual(5);
  await clickRemoteCell(pane);
  await expect.poll(async () => (await writes(page, sessionId)).length).toBe(6);
  const sgr = (await writes(page, sessionId)).slice(-2);
  expect(sgr[0]).toMatch(/^\u001b\[<0;\d+;\d+M$/u);
  expect(sgr[1]).toMatch(/^\u001b\[<0;\d+;\d+m$/u);
  expect(await reports(page)).toEqual(binary);
});

test("right-button mouse reports reach the terminal while Shift keeps the local context path", async ({ page }) => {
  const pane = await openTerminal(page);
  const sessionId = await activeBackendId(page);
  await outputSsh(page, sessionId, "\u001b[?1000h\u001b[?1006h");
  await expect(pane.locator(".xterm")).toHaveClass(/enable-mouse-events/u);
  const screen = pane.locator(".xterm-screen");
  const bounds = (await screen.boundingBox())!;
  const point = { clientX: bounds.x + 90, clientY: bounds.y + 40, button: 2, bubbles: true };
  await screen.dispatchEvent("mousedown", { ...point, buttons: 2 });
  await screen.dispatchEvent("mouseup", { ...point, buttons: 0 });
  await expect.poll(async () => (await writes(page, sessionId)).length).toBe(2);
  const remote = await writes(page, sessionId);
  expect(remote[0]).toMatch(/^\u001b\[<2;\d+;\d+M$/u);
  expect(remote[1]).toMatch(/^\u001b\[<2;\d+;\d+m$/u);

  await screen.dispatchEvent("mousedown", { ...point, buttons: 2, shiftKey: true });
  await screen.dispatchEvent("mouseup", { ...point, buttons: 0, shiftKey: true });
  expect(await writes(page, sessionId)).toEqual(remote);
});

for (const action of ["close", "reconnect"] as const) {
  test(`${action} cancels binary reports queued behind a pending text write`, async ({ page }) => {
    const pane = await openTerminal(page);
    const sessionId = await activeBackendId(page);
    await outputSsh(page, sessionId, "\u001b[?1000h");
    await expect(pane.locator(".xterm")).toHaveClass(/enable-mouse-events/u);
    await page.evaluate(() => { (window as any).__sshTest.controls.holdWrite = true; });
    await pane.locator("textarea").focus();
    await page.keyboard.insertText("pending");
    await expect.poll(() => writes(page, sessionId)).toEqual(["pending"]);
    await clickRemoteCell(pane);
    await expect.poll(async () => (await reports(page)).length).toBe(2);
    if (action === "close") {
      await page.getByRole("button", { name: `关闭 ${host.name} 会话 1`, exact: true }).click();
      await expect(page.locator(".terminal-emulator")).toHaveCount(0);
    } else {
      await pane.locator("textarea").press("Control+Shift+r");
      await expect.poll(() => activeBackendId(page)).not.toBe(sessionId);
      await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    }
    await releaseWrite(page, sessionId);
    if (action === "reconnect") {
      const replacementId = await activeBackendId(page);
      await pane.locator("textarea").focus();
      await page.keyboard.insertText("replacement");
      await expect.poll(() => writes(page, replacementId)).toEqual(["replacement"]);
    }
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    });
    expect(await writes(page, sessionId)).toEqual(["pending"]);
  });
}
