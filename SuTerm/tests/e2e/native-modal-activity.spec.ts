import { expect, test, type Page } from "@playwright/test";
import { installSshMock, sshCalls } from "./ssh-fixture";

async function installNativeModalFixture(page: Page) {
  await page.addInitScript(() => {
    const runtime = window as any;
    runtime.ipc = {};
    runtime.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    const events = new Map<string, number>();
    const views = new Map<string, { revision: number; view: any }>();
    const shown: string[] = [];
    const hides: string[] = [];
    let settingsHide: Promise<void> | undefined;
    let releaseSettingsHide: (() => void) | undefined;
    const pending = new Map<number, { claim: unknown; complete(value: unknown): void }>();
    let requestId = 0;
    const session = (kind: string) => ({ ownerEpoch: 1, clientEpoch: 1, windowId: `app-${kind}` });
    const emit = (event: string, payload: unknown) => runtime.__sshTest.dispatchEvent(events.get(event), payload);
    const originalInvoke = runtime.__TAURI_INTERNALS__.invoke;
    runtime.__TAURI_INTERNALS__.invoke = async (command: string, args: any = {}) => {
      if (command === "plugin:event|listen") {
        events.set(args.event, args.handler);
        return args.handler;
      }
      if (command === "native_windows_owner_register") return 1;
      if (command === "native_windows_owner_status") return session(args.kind);
      if (command === "native_windows_show") { shown.push(args.kind); return; }
      if (command === "native_windows_hide") {
        hides.push(args.kind);
        if (args.kind === "terminal-settings") await settingsHide;
        return;
      }
      if (command === "native_windows_owner_publish" && args.frame.type === "view") {
        views.set(args.frame.view.kind, args.frame);
        emit("native-window-displayed", { session: args.expected, lease: args.frame.view.lease, revision: args.frame.revision });
        return;
      }
      if (command === "native_windows_owner_claim") return pending.get(args.id)?.claim ?? null;
      if (command === "native_windows_owner_respond") {
        pending.get(args.id)?.complete(args.error);
        pending.delete(args.id);
        return;
      }
      return originalInvoke(command, args);
    };

    function buttonCapability(node: any, label: string): string | undefined {
      if (Array.isArray(node)) return node.map(child => buttonCapability(child, label)).find(Boolean);
      if (node?.$native !== "element") return;
      if (node.type === "Button" && node.props.children === label) return node.props.onClick?.id;
      return buttonCapability(node.props.children, label);
    }
    runtime.__nativeModalTest = {
      hasView: (kind: string) => views.has(kind),
      hostFrame: () => views.get("host"),
      hostFormAutocomplete() {
        const form = views.get("host")?.view.tree;
        return form?.type === "form" && form.props.id === "host-form" ? form.props.autoComplete : null;
      },
      hostSupportIsOpen: () => views.get("host")?.view.blockedByHostSupport === true,
      shown,
      hides,
      pauseSettingsHide() { settingsHide = new Promise(resolve => { releaseSettingsHide = resolve; }); },
      releaseSettingsHide: () => releaseSettingsHide?.(),
      press(kind: string, label: string) {
        const frame = views.get(kind);
        const handlerId = buttonCapability(frame?.view.tree, label);
        if (!frame || !handlerId) throw new Error(`No native action ${kind}/${label}`);
        const id = ++requestId;
        const target = session(kind);
        return new Promise(resolve => {
          pending.set(id, { complete: resolve, claim: { session: target, command: { operation: "event", args: {
            lease: frame.view.lease, revision: frame.revision, handlerId, values: [],
          } } } });
          emit("native-window-request", { windowId: target.windowId, id });
        });
      },
      close(kind: string) {
        emit("native-window-close", { kind, lease: views.get(kind)?.view.lease });
      },
    };
  });
}

test("overflowing native host form has only the body scrollbar, with no root document overflow", async ({page, context}) => {
  await installSshMock(page, true, [{alias:"native-layout", address:"192.0.2.10", port:22, user:"root"}]);
  await installNativeModalFixture(page); await page.goto("/");
  await page.getByRole("button", {name:"编辑 native-layout", exact:true}).click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hasView("host"))).toBe(true);
  const frame = await page.evaluate(() => (window as any).__nativeModalTest.hostFrame());
  const child = await context.newPage();
  await child.setViewportSize({width:640, height:460});
  await child.route("**/native-host-fixture", route => route.fulfill({contentType:"text/html", body:'<!doctype html><html><head></head><body><div id="root"></div></body></html>'}));
  await child.goto("/native-host-fixture");
  await child.evaluate(async view => {
    const refreshPath="/@react-refresh";
    const refresh=await import(refreshPath); refresh.default.injectIntoGlobalHook(window);
    (window as any).$RefreshReg$=()=>{}; (window as any).$RefreshSig$=()=> (type: unknown)=>type;
    (window as any).__vite_plugin_react_preamble_installed__=true;
    const modulePath="/tests/e2e/native-host-harness.tsx";
    const {mountNativeHost}=await import(modulePath); mountNativeHost(view);
  }, frame.view);
  await expect(child.locator(".native-window-body #host-form")).toBeVisible();
  await expect(child.locator(".native-window-client")).toHaveCSS("position", "relative");
  await expect(child.locator(".native-window-body")).toHaveCSS("position", "relative");
  expect(await child.locator(".native-window-body").evaluate(e => e.scrollHeight > e.clientHeight)).toBe(true);
  expect(await child.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  await child.locator(".native-window-body").evaluate(e => {e.scrollTop=e.scrollHeight;});
  expect(await child.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight && window.scrollY===0)).toBe(true);
  expect(await page.evaluate(() => (window as any).__nativeModalTest.press("host", "预览同步 Diff"))).toBeNull();
  await expect.poll(() => page.evaluate(() => JSON.stringify((window as any).__nativeModalTest.hostFrame()).includes("同步 Diff 预览"))).toBe(true);
  const previewFrame=await page.evaluate(() => (window as any).__nativeModalTest.hostFrame());
  await child.evaluate(async view => {
    const modulePath="/tests/e2e/native-host-harness.tsx";
    const {mountNativeHost}=await import(modulePath);mountNativeHost(view);
  }, previewFrame.view);
  const preview=child.getByRole("region",{name:"同步 Diff 预览",exact:true});await expect(preview).toBeVisible();
  await expect(child.getByRole("textbox",{name:"主机地址",exact:true})).toBeEnabled();
  await expect(child.getByRole("combobox",{name:"连接路由",exact:true})).toBeEnabled();
  await preview.scrollIntoViewIfNeeded();
  const buttonBox=(await child.getByRole("button",{name:"预览同步 Diff",exact:true}).boundingBox())!,previewBox=(await preview.boundingBox())!;
  expect(previewBox.y-buttonBox.y-buttonBox.height).toBeGreaterThanOrEqual(0);
  expect(previewBox.y-buttonBox.y-buttonBox.height).toBeLessThan(24);
  expect(await child.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  await child.screenshot({path:".local/jump-hosts/native-editor-refactor.png", animations:"disabled"});
  await child.close();
});

test("backup opens on the main page only after the native settings window hides", async ({ page }) => {
  await installSshMock(page);
  await installNativeModalFixture(page);
  await page.goto("/");
  const settings = page.getByRole("button", { name: "应用设置", exact: true });
  const backup = page.getByRole("dialog", { name: "连接备份与迁移", exact: true });
  await settings.click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hasView("terminal-settings"))).toBe(true);
  await page.evaluate(() => (window as any).__nativeModalTest.pauseSettingsHide());
  const selecting = page.evaluate(() => (window as any).__nativeModalTest.press("terminal-settings", "连接备份与迁移"));
  await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hides)).toEqual(["terminal-settings"]);
  await expect(backup).toHaveCount(0);
  await page.evaluate(() => (window as any).__nativeModalTest.releaseSettingsHide());
  expect(await selecting).toBeNull();
  await expect(backup).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(backup).toHaveCount(0);
  await expect(settings).toBeFocused();
});

for (const theme of ["light", "dark"]) {
  test(`native host modals keep background activity buttons stable in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const host = { alias: "modal-fixture", address: "192.0.2.53", port: 22, user: "fixture" };
    await installSshMock(page, true, [host]);
    await installNativeModalFixture(page);
    await page.addInitScript(theme => {
      localStorage.setItem("suterm.design.v3", "1");
      localStorage.setItem("mono-theme", theme);
    }, theme);
    await page.goto("/");
    const edit = page.getByRole("button", { name: `编辑 ${host.alias}`, exact: true });
    const shell = page.locator(".workbench");
    if (theme === "dark") {
      await page.getByRole("button", { name: `打开 ${host.alias} 终端`, exact: true }).click();
      await expect(shell.locator(".terminal-emulator")).toContainText("fixture-remote");
    }
    const workbenchButtons = shell.locator(".activity-bar button, .workbench-titlebar button, .workspace-terminal-actions button, .workspace-navigation [aria-label='新建终端']");
    const measureButtons = () => workbenchButtons.evaluateAll(buttons => buttons.map(button => {
      const box = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      return {
        label: button.getAttribute("aria-label"),
        box: [box.x, box.y, box.width, box.height],
        background: style.backgroundColor, border: style.border, color: style.color, opacity: style.opacity,
        pressed: button.getAttribute("aria-pressed"), expanded: button.getAttribute("aria-expanded"),
      };
    }));
    const waitForView = async (kind: string) => expect.poll(() => page.evaluate(kind =>
      (window as any).__nativeModalTest.hasView(kind), kind)).toBe(true);

    await expect(edit).toBeVisible();
    const baseline = await measureButtons();
    expect(baseline.length).toBeGreaterThanOrEqual(6);
    await edit.click();
    await waitForView("host");
    expect(await page.evaluate(() => (window as any).__nativeModalTest.hostFormAutocomplete())).toBe("off");
    await expect(shell).not.toHaveAttribute("inert", "");
    expect(await measureButtons()).toEqual(baseline);

    // Main workbench remains interactive while the host editor is open.
    const files = shell.locator('button[aria-controls="sftp-panel"]');
    await files.click();
    await expect(shell).toHaveAttribute("data-sidebar", "sftp");
    await shell.locator('button[aria-controls="connection-panel"]').click();
    await expect(shell).toHaveAttribute("data-sidebar", "hosts");
    await page.mouse.move(0, 0);

    const actionError = await page.evaluate(() => (window as any).__nativeModalTest.press("host", "SSH 配置来源"));
    expect(actionError).toBeNull();
    await waitForView("host-support");
    await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hostSupportIsOpen())).toBe(true);
    await expect(shell).not.toHaveAttribute("inert", "");
    await expect.poll(measureButtons).toEqual(baseline);
    await page.evaluate(() => (window as any).__nativeModalTest.close("host-support"));
    await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hostSupportIsOpen())).toBe(false);
    await expect(shell).not.toHaveAttribute("inert", "");
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await page.evaluate(() => (window as any).__nativeModalTest.close("host"));
    await expect(shell).not.toHaveAttribute("inert", "");
    await expect(edit).toBeFocused();
    await expect.poll(measureButtons).toEqual(baseline);
  });
}

test("global workspace reload modal still blocks the workbench and recalls cleanly", async ({ page }) => {
  await installSshMock(page);
  await installNativeModalFixture(page);
  await page.addInitScript(() => {
    localStorage.setItem("suterm.workspace.v1", "{corrupted-workspace-json");
  });
  await page.goto("/");
  const shell = page.locator(".workbench");
  await page.getByRole("button", { name: "重新读取工作区", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.hasView("reload-workspace"))).toBe(true);
  await expect(shell).toHaveAttribute("inert", "");

  const files = shell.locator('button[aria-controls="sftp-panel"]');
  await files.evaluate(element => (element as HTMLElement).focus());
  await expect(files).not.toBeFocused();
  await page.keyboard.press("Alt+F10");
  await page.keyboard.press("F5");
  await expect(page.getByRole("dialog", { name: /^(工作台|终端)命令$/u })).toHaveCount(0);
  expect(await sshCalls(page, "lifecycle_request")).toHaveLength(0);

  const recall = page.getByRole("button", { name: "找回当前窗口", exact: true });
  await expect(recall).toBeVisible();
  await recall.click();
  await expect.poll(() => page.evaluate(() => (window as any).__nativeModalTest.shown.filter((kind: string) => kind === "reload-workspace").length)).toBe(2);

  await page.evaluate(() => (window as any).__nativeModalTest.close("reload-workspace"));
  await expect(shell).not.toHaveAttribute("inert", "");
});
