import { expect, test, type Locator, type Page } from "@playwright/test";
import type { Terminal } from "@xterm/xterm";
import { terminalThemes } from "../../src/terminal-theme";
import { activeBackendId, chooseTerminalAction, hostRowConnect, installSshMock, outputSsh, sshCalls } from "./ssh-fixture";

const longHostName = `Polish host ${"nested-name-".repeat(8)}fixture`;
const hosts = Array.from({ length: 43 }, (_, index) => ({
  id: `polish-host-${index}`, name: index === 1 ? longHostName : `Polish host ${String(index + 1).padStart(2, "0")}`,
  address: `192.0.2.${index + 10}`, port: 22, user: "fixture", group: index === 1 ? "fixture/nested/deeper" : "fixture",
  note: "Synthetic scrollbar and pane focus fixture",
}));
type PolishWindow = Window & { __polishTerminals: Record<string, Terminal> };

test.use({
  launchOptions: {
    ignoreDefaultArgs: ["--hide-scrollbars"],
    args: ["--disable-features=OverlayScrollbar,OverlayScrollbars,FluentOverlayScrollbar"],
  },
});

async function seed(page: Page, theme: string) {
  await installSshMock(page);
  await page.route("**/src/session-runtime.ts*", async route => {
    const response = await route.fetch();
    const source = await response.text();
    const open = "terminal.open(element);";
    expect(source).toContain(open);
    await route.fulfill({ response, body: source.replace(open,
      `${open}\n(globalThis.__polishTerminals ??= {})[element.dataset.sessionId] = terminal; (globalThis.__polishRuntimes ??= {})[element.dataset.sessionId] = this;`) });
  });
  await page.addInitScript(({ hosts, theme }) => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
    localStorage.setItem("mono-theme", theme);
    localStorage.setItem("suterm.design.v3", "1");
  }, { hosts, theme });
  await page.goto("/");
}

test("host rows and their list frame have equal side spacing with and without overflow", async ({ page }) => {
  await seed(page, "dark");
  const panel = page.getByRole("complementary", { name: "连接面板", exact: true });
  const frame = panel.locator(".connection-list-frame[data-framed]");
  const list = frame.locator(".connection-browser-list");
  const rows = list.getByRole("article");
  const frameInsets = () => frame.evaluate(element => {
    const frameBounds = element.getBoundingClientRect();
    const browser = element.closest(".connection-browser")!;
    const panelBounds = browser.getBoundingClientRect();
    const divider = parseFloat(getComputedStyle(browser).borderRightWidth);
    return [frameBounds.left - panelBounds.left, panelBounds.right - divider - frameBounds.right];
  });
  const rowInsets = () => rows.evaluateAll(elements => elements.map(element => {
    const frame = element.closest(".connection-list-frame")!.getBoundingClientRect();
    const row = element.getBoundingClientRect();
    return [row.left - frame.left, frame.right - row.right];
  }));
  await expect(rows).toHaveCount(hosts.length);
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true);
  const overflowingFrame = await frameInsets();
  const overflowingRows = await rowInsets();
  expect(overflowingFrame[0]).toBeGreaterThan(0);
  expect(overflowingFrame[0]).toBeCloseTo(overflowingFrame[1]);
  for (const [start, end] of overflowingRows) {
    expect(start).toBeGreaterThan(0);
    expect(start).toBeCloseTo(end);
    expect(start).toBeCloseTo(overflowingRows[0][0]);
  }

  await panel.getByRole("searchbox").fill(longHostName);
  await expect(rows).toHaveCount(1);
  expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(false);
  expect(await frameInsets()).toEqual(overflowingFrame);
  expect(await rowInsets()).toEqual([overflowingRows[0]]);
  const name = rows.locator(".host-row-name");
  await expect(name).toHaveCSS("text-overflow", "ellipsis");
  expect(await name.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await expect(hostRowConnect(rows)).toHaveAccessibleName(`打开 ${longHostName} 终端`);
});

for (const theme of ["light", "dark"] as const) {
  test(`a host row uses one highlight and retains separate actions in ${theme} mode`, async ({ page }) => {
    await seed(page, theme);
    const row = page.getByRole("complementary", { name: "连接面板", exact: true })
      .getByRole("article", { name: hosts[0].name, exact: true });
    const open = hostRowConnect(row);
    const edit = row.getByRole("button", { name: `编辑 ${hosts[0].name}`, exact: true });
    const rowBackground = () => row.evaluate(element => getComputedStyle(element).backgroundColor);
    const idle = await rowBackground();
    const expectClearActions = async () => {
      await expect(open).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      await expect(edit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    };

    await open.hover();
    const highlighted = await rowBackground();
    expect(highlighted).not.toBe(idle);
    await expectClearActions();
    await edit.hover();
    await expect(row).toHaveCSS("background-color", highlighted);
    await page.mouse.down();
    await expectClearActions();
    await page.mouse.up();
    const dialog = page.getByRole("dialog", { name: "编辑主机", exact: true });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(edit).toBeFocused();

    await page.mouse.move(0, 0);
    await page.keyboard.press("Shift+Tab");
    await expect(open).toBeFocused();
    await expect(open).not.toHaveCSS("box-shadow", "none");
    await expect(row).toHaveCSS("background-color", highlighted);
    for (const openMenu of [() => open.press("Shift+F10"), () => open.click({ button: "right" })]) {
      await openMenu();
      await expect(page.getByRole("menuitem", { name: "编辑主机", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(open).toBeFocused();
    }
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);

    await open.press("Enter");
    await expect(row).toHaveAttribute("aria-current", "true");
    const selected = await rowBackground();
    expect(selected).not.toBe(highlighted);
    await edit.hover();
    await expect(row).toHaveCSS("background-color", selected);
    await expectClearActions();
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(1);

    await page.emulateMedia({ forcedColors: "active" });
    await expect(row).toHaveCSS("outline-style", "solid");
    expect(await row.evaluate(element => {
      const style = getComputedStyle(element);
      return style.borderInlineStartColor === style.outlineColor;
    })).toBe(true);
    await page.keyboard.press("Tab");
    await open.focus();
    await expect(open).toHaveCSS("outline-style", "solid");
  });
}

test("remote desktop passes the selected protocol and endpoint to Windows", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(() => {
    const bindings = (window as any).__TAURI_INTERNALS__;
    const invoke = bindings.invoke;
    bindings.invoke = (command: string, args: unknown) => command === "pick_vnc_viewer"
      ? Promise.resolve("C:\\Fixture\\vncviewer.exe")
      : invoke(command, args);
  });
  await page.goto("/");
  await page.getByRole("region", { name: "主机首页" }).getByRole("button", { name: "远程桌面", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "远程桌面", exact: true });
  await dialog.getByRole("textbox", { name: "远程桌面主机" }).fill("127.0.0.1");
  const port = dialog.getByRole("textbox", { name: "端口" });
  await expect(port).toHaveValue("3389");
  await port.fill("13389");
  await dialog.getByRole("button", { name: "打开远程桌面", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("已打开本机客户端");
  await dialog.getByRole("combobox", { name: "桌面协议" }).click();
  await page.getByRole("option", { name: "VNC · 本机查看器", exact: true }).click();
  await expect(port).toHaveValue("5900");
  const launch = dialog.getByRole("button", { name: "打开远程桌面", exact: true });
  await expect(launch).toBeDisabled();
  await dialog.getByRole("button", { name: "选择 VNC 查看器" }).click();
  await launch.click();
  expect((await sshCalls(page, "launch_remote_desktop")).map(call => call.args)).toEqual([
    { protocol: "rdp", host: "127.0.0.1", port: 13389 },
    { protocol: "vnc", host: "127.0.0.1", port: 5900 },
  ]);
});

async function bufferViewport(page: Page) {
  return page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)[0].buffer.active.viewportY);
}

async function paneLayout(pane: Locator) {
  return pane.evaluate(element => {
    const heading = element.querySelector<HTMLElement>(".pane-heading")!;
    const emulator = element.querySelector<HTMLElement>(".terminal-emulator")!;
    const row = element.querySelector<HTMLElement>(".xterm-rows > div")!;
    const headingBounds = heading.getBoundingClientRect();
    const emulatorBounds = emulator.getBoundingClientRect();
    const rowBounds = row.getBoundingClientRect();
    const paneBounds = element.getBoundingClientRect();
    const paddingTop = Number.parseFloat(getComputedStyle(element).paddingTop);
    const terminal = (window as PolishWindow).__polishTerminals[emulator.dataset.sessionId!];
    return {
      headingHeight: headingBounds.height,
      controlHeight: Number.parseFloat(getComputedStyle(heading).getPropertyValue("--ui-control-sm")),
      headingMarginBottom: getComputedStyle(heading).marginBottom,
      paddingTop,
      headingTopOffset: headingBounds.top - paneBounds.top,
      headingContained: headingBounds.top >= paneBounds.top && headingBounds.bottom <= paneBounds.bottom,
      controlsContained: Array.from(heading.querySelectorAll("button, .terminal-connection-status strong, .connection-dot"))
        .every(control => {
          const bounds = control.getBoundingClientRect();
          return bounds.top >= headingBounds.top - 0.5 && bounds.bottom <= headingBounds.bottom + 0.5
            && bounds.left >= paneBounds.left && bounds.right <= paneBounds.right;
        }),
      firstRowOffset: rowBounds.top - paneBounds.top,
      terminalGap: emulatorBounds.top - headingBounds.bottom,
      terminalBottomGap: element.getBoundingClientRect().bottom - emulatorBounds.bottom,
      controlsClear: Array.from(heading.querySelectorAll("button"))
        .every(button => button.getBoundingClientRect().bottom <= rowBounds.top + 0.5),
      terminalBounds: { x: emulatorBounds.x, y: emulatorBounds.y, width: emulatorBounds.width, height: emulatorBounds.height },
      rows: terminal.rows,
      cols: terminal.cols,
    };
  });
}

async function paneHandleAppearance(pane: Locator) {
  return pane.locator(".pane-drag-handle button").evaluate(async button => {
    await Promise.all(button.getAnimations().map(animation => animation.finished.catch(() => undefined)));
    const heading = button.closest(".pane-heading")!;
    const bounds = button.getBoundingClientRect();
    const headingBounds = heading.getBoundingClientRect();
    const svg = button.querySelector("svg")!;
    const svgBounds = svg.getBoundingClientRect();
    const drawing = svg.getBBox();
    const center = new DOMPoint(drawing.x + drawing.width / 2, drawing.y + drawing.height / 2)
      .matrixTransform(svg.getScreenCTM()!);
    const style = getComputedStyle(button);
    return {
      width: bounds.width,
      height: bounds.height,
      headingHeight: headingBounds.height,
      headingCenterX: bounds.x + bounds.width / 2 - headingBounds.x - headingBounds.width / 2,
      headingCenterY: bounds.y + bounds.height / 2 - headingBounds.y - headingBounds.height / 2,
      svgCenterX: svgBounds.x + svgBounds.width / 2 - bounds.x - bounds.width / 2,
      svgCenterY: svgBounds.y + svgBounds.height / 2 - bounds.y - bounds.height / 2,
      drawingCenterX: center.x - bounds.x - bounds.width / 2,
      drawingCenterY: center.y - bounds.y - bounds.height / 2,
      background: style.backgroundColor,
      color: style.color,
      border: style.borderColor,
      outline: style.outlineStyle,
      shadow: style.boxShadow,
    };
  });
}

for (const theme of ["dark", "light"] as const) {
  test(`upper and lower pane handles have matching geometry and interaction feedback in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await seed(page, theme);
    await page.getByRole("button", { name: `打开 ${hosts[0].name} 终端`, exact: true }).click();
    await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    await chooseTerminalAction(page, "上下分屏");
    const panes = page.locator(".session-pane:visible");
    await expect(panes).toHaveCount(2);
    const source = [panes.first(), panes.last()];
    const handles = source.map(pane => pane.locator(".pane-drag-handle button"));
    const grips = source.map(pane => pane.locator(".pane-drag-handle"));
    await expect.poll(async () => {
      const toolbar = (await page.locator(".workspace-topbar").boundingBox())!;
      const separator = (await page.getByRole("separator", { name: "上下分屏比例", exact: true }).boundingBox())!;
      const upper = (await handles[0].boundingBox())!;
      const lower = (await handles[1].boundingBox())!;
      return {
        upper: upper.y - toolbar.y - toolbar.height,
        lower: lower.y - separator.y - separator.height / 2,
      };
    }).toEqual({ upper: 3, lower: 3 });
    for (const [index, pane] of source.entries()) {
      const layout = await paneLayout(pane);
      expect(layout.paddingTop).toBe(index === 0 ? 3 : 0);
      expect(layout.headingTopOffset).toBe(layout.paddingTop);
      expect(layout.headingContained).toBe(true);
      expect(layout.controlsContained).toBe(true);
      expect(layout.headingMarginBottom).toBe("0px");
      expect(layout.terminalGap).toBe(0);
      expect(layout.firstRowOffset).toBe(layout.controlHeight + layout.paddingTop);
    }
    const reference: Record<string, Awaited<ReturnType<typeof paneHandleAppearance>>> = {};
    for (const index of [0, 1]) {
      const pane = source[index];
      const handle = handles[index];
      const grip = grips[index];
      await pane.locator("textarea").focus();
      await pane.locator(".pane-heading").hover();
      await expect(grip).toHaveCSS("opacity", "1");
      await handle.hover();
      await expect(grips[1 - index]).toHaveCSS("opacity", "0");
      const hover = await paneHandleAppearance(pane);
      expect(hover.height).toBe(hover.headingHeight);
      expect(hover.width).toBe(hover.height);
      for (const coordinate of ["headingCenterX", "headingCenterY", "svgCenterX", "svgCenterY", "drawingCenterX", "drawingCenterY"] as const) {
        expect(Math.abs(hover[coordinate])).toBeLessThan(0.5);
      }
      if (index === 0) reference.hover = hover;
      else expect(hover).toEqual(reference.hover);

      await page.mouse.move(20, 200, { steps: 8 });
      await pane.getByRole("button", { name: /^关闭 .* 面板 / }).focus();
      await page.keyboard.press("Shift+Tab");
      await expect(handle).toBeFocused();
      await expect(grip).toHaveCSS("opacity", "1");
      await expect(grips[1 - index]).toHaveCSS("opacity", "0");
      const focus = await paneHandleAppearance(pane);
      if (index === 0) reference.focus = focus;
      else expect(focus).toEqual(reference.focus);

      await handle.press("Enter");
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(grip).toHaveAttribute("data-open", "true");
      await expect(grips[1 - index]).toHaveCSS("opacity", "0");
      const open = await paneHandleAppearance(pane);
      if (index === 0) reference.open = open;
      else expect(open).toEqual(reference.open);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(handle).toBeFocused();
      await handle.click();
      await expect(page.getByRole("menu")).toBeVisible();
      await expect(grip).toHaveAttribute("data-open", "true");
      await expect(grips[1 - index]).toHaveCSS("opacity", "0");
      const pointerOpen = await paneHandleAppearance(pane);
      if (index === 0) reference.pointerOpen = pointerOpen;
      else expect(pointerOpen).toEqual(reference.pointerOpen);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await pane.locator("textarea").focus();
      await page.mouse.move(20, 200, { steps: 8 });
      await expect(grip).toHaveCSS("opacity", "0");
    }
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);
    expect(await sshCalls(page, "ssh_write")).toHaveLength(0);
  });

  test(`refined scrollbars retain dragging and pane activation stays clear in ${theme} mode`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 880 });
    await seed(page, theme);
    const home = page.getByRole("region", { name: "主机首页", exact: true });
    await expect(home).toHaveClass(/sk-scroll/);
    await page.getByRole("button", { name: `打开 ${hosts[0].name} 终端`, exact: true }).click();
    await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
    await expect(page.locator(".session-pane:visible")).toHaveCSS("box-shadow", "none");
    const backendId = await activeBackendId(page);
    const single = page.locator(".session-pane:visible");
    await expect(single.locator(".terminal-connection-status")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)[0]
      .buffer.active.getLine(0)?.translateToString(true))).toBe(`[正在连接 ${hosts[0].user}@${hosts[0].address}:22]`);
    const singleLayout = await paneLayout(single);
    expect(singleLayout.headingHeight).toBe(singleLayout.controlHeight);
    expect(singleLayout.headingMarginBottom).toBe("0px");
    expect(singleLayout.firstRowOffset).toBeLessThanOrEqual(singleLayout.controlHeight + 4);
    expect(singleLayout.terminalGap).toBe(0);
    expect(singleLayout.terminalBottomGap).toBe(8);
    expect(singleLayout.controlsClear).toBe(true);
    const list = page.locator(".connection-browser-list");
    await expect(list).toHaveClass(/sk-scroll/);
    expect(await list.evaluate(element => ({
      oppositeGutter: element.clientLeft,
      track: element.offsetWidth - element.clientWidth - element.clientLeft,
      arrow: getComputedStyle(element, "::-webkit-scrollbar-button").display,
      radius: getComputedStyle(element, "::-webkit-scrollbar-thumb").borderRadius,
    }))).toEqual({ oppositeGutter: 10, track: 10, arrow: "none", radius: "6px" });
    await list.hover();
    await page.mouse.wheel(0, 460);
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0);

    const native = await list.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const thumbHeight = element.clientHeight * element.clientHeight / element.scrollHeight;
      const thumbTop = element.scrollTop * element.clientHeight / element.scrollHeight;
      return { x: bounds.right - 5, oppositeX: bounds.left + 5, y: bounds.top + thumbTop + thumbHeight / 2, before: element.scrollTop };
    });
    await page.mouse.move(native.oppositeX, native.y);
    await expect(list).not.toHaveAttribute("data-scrollbar-hover");
    await page.mouse.move(native.x, native.y);
    await expect(list).toHaveAttribute("data-scrollbar-hover", "true");
    await page.mouse.down();
    await expect(list).toHaveAttribute("data-scrollbar-dragging", "true");
    await page.mouse.move(native.x, native.y + 150, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(native.before);

    await outputSsh(page, backendId, Array.from({ length: 400 }, (_, index) => `\r\nPOLISH_LINE_${index} fixture output`).join(""));
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)[0].buffer.active.baseY)).toBeGreaterThan(200);
    expect(await page.locator(".xterm-viewport").evaluate(element => ({
      gutter: element.offsetWidth - element.clientWidth,
      overflow: getComputedStyle(element).overflowY,
    }))).toEqual({ gutter: 0, overflow: "hidden" });
    const terminal = page.locator(".terminal-emulator").first();
    const scrollbar = terminal.locator(".xterm-scrollable-element > .scrollbar.vertical");
    await terminal.hover();
    await expect(scrollbar).toHaveCSS("opacity", "0");
    const beforeWheel = await bufferViewport(page);
    await page.mouse.wheel(0, -500);
    await expect.poll(() => bufferViewport(page)).toBeLessThan(beforeWheel);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    const slider = scrollbar.locator(".slider");
    await slider.hover();
    const sliderStyle = await slider.evaluate(element => {
      const style = getComputedStyle(element);
      return { width: element.getBoundingClientRect().width, border: style.borderLeftWidth,
        radius: style.borderRadius, clip: style.backgroundClip, hover: style.backgroundColor };
    });
    expect(sliderStyle).toMatchObject({ width: 14, border: "4px", radius: "8px", clip: "padding-box" });
    const stageViewportBox = (await page.locator(".terminal-stage-viewport").boundingBox())!;
    const sliderBox = (await slider.boundingBox())!;
    expect(Math.abs((stageViewportBox.x + stageViewportBox.width) - (sliderBox.x + sliderBox.width))).toBeLessThanOrEqual(0.5);
    const beforeDrag = await bufferViewport(page);
    await page.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2);
    await page.mouse.down();
    await expect(slider).toHaveClass(/active/);
    expect(await slider.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(sliderStyle.hover);
    await page.mouse.move(sliderBox.x + sliderBox.width / 2, sliderBox.y + sliderBox.height / 2 - 150, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => bufferViewport(page)).toBeLessThan(beforeDrag);
    await terminal.hover();
    await expect(terminal).not.toHaveAttribute("data-terminal-scrolling");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await slider.hover();
    await expect(scrollbar).toHaveCSS("opacity", "1");
    const interruptedSliderBox = (await slider.boundingBox())!;
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(terminal).toHaveAttribute("data-scrollbar-suspended", "");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(terminal).not.toHaveAttribute("data-scrollbar-suspended");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    await page.mouse.move(interruptedSliderBox.x + interruptedSliderBox.width / 2, interruptedSliderBox.y + interruptedSliderBox.height / 2 + 1);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await page.mouse.down();
    await expect(slider).toHaveClass(/active/);
    await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await expect(slider).not.toHaveClass(/active/);
    await expect(scrollbar).toHaveCSS("opacity", "0");
    const interruptedPosition = await bufferViewport(page);
    await page.mouse.move(interruptedSliderBox.x + interruptedSliderBox.width / 2, interruptedSliderBox.y + interruptedSliderBox.height / 2 - 100);
    await page.mouse.up();
    expect(await bufferViewport(page)).toBe(interruptedPosition);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await list.hover();
    await expect(terminal).not.toHaveAttribute("data-scrollbar-pointer");
    await expect(scrollbar).toHaveCSS("opacity", "0");

    await chooseTerminalAction(page, "左右分屏");
    const panes = page.locator(".session-pane:visible");
    await expect(panes).toHaveCount(2);
    const first = panes.first();
    const second = panes.last();
    const activeTab = page.locator(".session-tab[data-active]");
    expect(await activeTab.evaluate(element => getComputedStyle(element, "::after").content)).toBe("none");
    await expect(activeTab).toHaveCSS("border-top-width", "0px");
    await expect(activeTab).toHaveCSS("border-right-width", "0px");
    await expect(activeTab).toHaveCSS("border-bottom-width", "0px");
    await expect(activeTab).toHaveCSS("border-left-width", "0px");
    const firstHandle = first.getByRole("button", { name: `拖动 ${hosts[0].name} 会话 1`, exact: true });
    const firstGrip = first.locator(".pane-drag-handle");
    await list.hover();
    await expect(firstGrip).toHaveCSS("opacity", "0");
    await expect(firstGrip).toHaveCSS("pointer-events", "none");
    await expect(second.locator(".pane-drag-handle")).toHaveCSS("opacity", "0");
    await expect.poll(() => first.evaluate(element => {
      const id = element.getAttribute("data-pane-id") ?? element.querySelector(".terminal-emulator")!.getAttribute("data-session-id")!;
      const runtime = (window as any).__polishRuntimes[id];
      return runtime.fitAddon.proposeDimensions()?.cols === runtime.terminal.cols;
    })).toBe(true);
    const beforeHover = await paneLayout(first);
    await first.locator(".pane-heading").hover({ position: { x: 12, y: 16 } });
    await expect(firstGrip).toHaveCSS("opacity", "1");
    await expect(firstGrip).toHaveCSS("pointer-events", "auto");
    expect(await paneLayout(first)).toEqual(beforeHover);
    await terminal.hover();
    await expect(firstGrip).toHaveCSS("opacity", "0");
    await firstHandle.focus();
    await expect(firstGrip).toHaveCSS("opacity", "1");
    await firstHandle.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.mouse.move(0, 100);
    await expect(firstGrip).toHaveAttribute("data-open", "true");
    await expect(firstGrip).toHaveCSS("opacity", "1");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(firstHandle).toBeFocused();
    await expect(firstGrip).toHaveCSS("opacity", "1");
    for (const pane of [first, second]) {
      await expect(pane).toHaveCSS("box-shadow", "none");
      await expect(pane).toHaveCSS("border-width", "0px");
      const heading = pane.locator(".pane-heading");
      const compact = await paneLayout(pane);
      expect(compact.headingHeight).toBe(compact.controlHeight);
      expect(compact.paddingTop).toBe(3);
      expect(compact.headingTopOffset).toBe(compact.paddingTop);
      expect(compact.headingContained).toBe(true);
      expect(compact.controlsContained).toBe(true);
      expect(compact.headingMarginBottom).toBe("0px");
      expect(compact.firstRowOffset).toBeLessThanOrEqual(compact.controlHeight + compact.paddingTop);
      expect(compact.terminalGap).toBe(0);
      expect(compact.controlsClear).toBe(true);
      await expect(heading.locator(".terminal-connection-status strong")).toHaveText("已连接");
      await expect(pane.locator(":scope > .terminal-connection-status")).toHaveCount(0);
      expect(await heading.evaluate(element => getComputedStyle(element, "::before").content)).toBe("none");
    }
    await expect(page.locator(".split-divider-controls")).toHaveCount(0);
    await expect(page.locator(".pane-focus, .pane-name")).toHaveCount(0);
    expect(await page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.cursorInactiveStyle))).toEqual(["none", "none"]);
    const firstClose = first.getByRole("button", { name: `关闭 ${hosts[0].name} 面板 1`, exact: true });
    await firstClose.focus();
    await firstClose.press("Tab");
    await expect(first).toHaveAttribute("data-primary", "true");
    await expect(first.locator("textarea.xterm-helper-textarea")).toBeFocused();
    await expect(first.locator(".terminal-emulator")).toHaveCSS("opacity", "1");
    await expect(second.locator(".terminal-emulator")).toHaveCSS("opacity", "0.68");
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.theme))).toEqual([
      terminalThemes[theme],
      terminalThemes[theme],
    ]);
    const activeBackground = await first.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(await second.evaluate(element => getComputedStyle(element).backgroundColor)).toBe(activeBackground);
    await expect(first).toHaveCSS("box-shadow", "none");
    await expect(second).toHaveCSS("box-shadow", "none");
    await second.locator(".terminal-emulator").click({ position: { x: 40, y: 40 } });
    await expect(second).toHaveAttribute("data-primary", "true");
    await expect(first).toHaveAttribute("data-primary", "false");
    await expect(second.locator("textarea.xterm-helper-textarea")).toBeFocused();
    await expect(second).toHaveCSS("box-shadow", "none");
    await expect(first).toHaveCSS("box-shadow", "none");
    await expect(second.locator(".terminal-emulator")).toHaveCSS("opacity", "1");
    await expect(first.locator(".terminal-emulator")).toHaveCSS("opacity", "0.68");
    await expect.poll(() => page.evaluate(() => Object.values((window as PolishWindow).__polishTerminals)
      .map(terminal => terminal.options.theme))).toEqual([
      terminalThemes[theme],
      terminalThemes[theme],
    ]);
    await page.emulateMedia({ forcedColors: "active" });
    await expect(first.locator(".terminal-emulator")).toHaveCSS("opacity", "1");
    await expect(second.locator(".terminal-emulator")).toHaveCSS("opacity", "1");
    await expect(second).toHaveCSS("outline-style", "solid");
    await page.emulateMedia({ forcedColors: "none" });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(first.locator(".terminal-emulator")).toHaveCSS("transition-duration", "0s");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await terminal.hover();
    await page.mouse.wheel(0, -100);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await second.locator(".terminal-emulator").hover();
    await expect(terminal).not.toHaveAttribute("data-terminal-scrolling");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
    expect(await sshCalls(page, "ssh_disconnect")).toHaveLength(0);

    const originalElement = await terminal.elementHandle();
    await chooseTerminalAction(page, "打开新的 SSH 会话");
    const extraBackendId = await activeBackendId(page);
    await expect(terminal).not.toBeVisible();
    await expect(terminal).toHaveAttribute("data-scrollbar-suspended", "");
    await page.getByRole("button", { name: `切换到 ${hosts[0].name} 会话 1`, exact: true }).click();
    await expect(terminal).toBeVisible();
    await expect(terminal).not.toHaveAttribute("data-scrollbar-suspended");
    await expect(scrollbar).toHaveCSS("opacity", "0");
    expect(await terminal.evaluate((element, original) => element === original, originalElement)).toBe(true);
    await terminal.hover();
    const beforeReturnWheel = await bufferViewport(page);
    await page.mouse.wheel(0, 100);
    await expect.poll(() => bufferViewport(page)).toBeGreaterThan(beforeReturnWheel);
    await expect(scrollbar).toHaveCSS("opacity", "1");
    await page.getByRole("button", { name: `切换到 ${hosts[0].name} 会话 3`, exact: true }).hover();
    await page.getByRole("button", { name: `关闭 ${hosts[0].name} 会话 3`, exact: true }).click();
    expect(await sshCalls(page, "ssh_connect")).toHaveLength(3);
    expect(new Set((await sshCalls(page, "ssh_disconnect")).map(call => call.args.sessionId)))
      .toEqual(new Set([extraBackendId]));
  });
}
