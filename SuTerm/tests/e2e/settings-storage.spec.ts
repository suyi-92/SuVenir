import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, installSshMock, outputSsh, activeBackendId } from "./ssh-fixture";

const workspaceKey = "suterm.workspace.v1";
const commonKey = "suterm.ssh.common-key.v1";
const terminalSettings = (page: Page) => page.getByRole("dialog", { name: "应用设置", exact: true });
const sshSettings = (page: Page) => page.getByRole("dialog", { name: "应用设置", exact: true });

async function start(page: Page, terminal = false) {
  await installSshMock(page);
  if (terminal) {
    await page.route("**/src/session-runtime.ts*", async route => {
      const response = await route.fetch();
      const source = await response.text();
      const opened = "terminal.open(element);";
      expect(source).toContain(opened);
      await route.fulfill({ response, body: source.replace(opened, `${opened}\nwindow.__settingsTerminal = terminal;`) });
    });
  }
  await page.goto("/");
  await expect(page.getByRole("region", { name: "主机首页", exact: true })).toBeVisible();
  if (terminal) {
    await page.evaluate(() => localStorage.setItem("suterm.hosts.v1", JSON.stringify([{
      id: "settings-test", name: "Settings test", address: "192.0.2.197", user: "tester", port: 22, group: "设置验证", note: "",
    }])));
    await page.reload();
    await page.getByRole("button", { name: "打开 Settings test 终端", exact: true }).click();
    await expect(page.locator('.session-tab-trigger[aria-pressed="true"]')).toHaveAttribute("aria-description", /^已连接/u);
  }
}

async function holdLock(page: Page, name: string) {
  await page.evaluate(async name => {
    const control: any = {};
    (window as any).__settingsLock = control;
    await new Promise<void>(entered => {
      control.task = navigator.locks.request(name, async () => {
        entered();
        await new Promise<void>(release => { control.release = release; });
      });
    });
  }, name);
}

async function releaseLock(page: Page) {
  await page.evaluate(async () => {
    const control = (window as any).__settingsLock;
    control.release();
    await control.task;
  });
}

test("the initial autosave settles before a settings draft and successful save remains persisted", async ({ page }) => {
  await start(page);
  await chooseApplicationAction(page, "终端设置");
  const dialog = terminalSettings(page);
  await dialog.getByLabel("默认字号", { exact: true }).fill("17");
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).terminalSettings.fontSize, workspaceKey)).toBe(17);
  await chooseApplicationAction(page, "终端设置");
  await expect(dialog.getByLabel("默认字号", { exact: true })).toHaveValue("17");
});

test("an external layout-only change keeps its exact archive and the unsaved terminal draft", async ({ page }) => {
  await start(page);
  await chooseApplicationAction(page, "终端设置");
  const dialog = terminalSettings(page);
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await chooseApplicationAction(page, "终端设置");
  await expect(dialog).toBeVisible();
  const external = await page.evaluate(key => {
    const document = JSON.parse(localStorage.getItem(key)!);
    document.preferences.commandsOpen = true;
    const raw = JSON.stringify(document);
    localStorage.setItem(key, raw);
    return raw;
  }, workspaceKey);
  await dialog.getByLabel("默认字号", { exact: true }).fill("18");
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect(dialog).toContainText("工作区已在其他窗口修改");
  await expect(dialog.getByLabel("默认字号", { exact: true })).toHaveValue("18");
  expect(await page.evaluate(key => localStorage.getItem(key), workspaceKey)).toBe(external);
});

test("failed terminal persistence preserves runtime options, scrollback and draft until an explicit retry", async ({ page }) => {
  await start(page, true);
  const backend = await activeBackendId(page);
  await outputSsh(page, backend, Array.from({ length: 350 }, (_, index) => `settings-line-${index}\r\n`).join("") + "SETTINGS-END\r\n");
  await page.waitForFunction(() => {
    const buffer = (window as any).__settingsTerminal.buffer.active;
    return Array.from({ length: buffer.length }, (_, index) => buffer.getLine(index)?.translateToString()).some(line => line?.includes("SETTINGS-END"));
  });
  await chooseApplicationAction(page, "终端设置");
  const before = await page.evaluate(key => {
    const terminal = (window as any).__settingsTerminal;
    const original = Storage.prototype.setItem;
    (window as any).__restoreSettingsWrite = () => { Storage.prototype.setItem = original; };
    Storage.prototype.setItem = function(name, value) {
      if (name === key) throw new DOMException("Synthetic quota failure", "QuotaExceededError");
      return original.call(this, name, value);
    };
    return { raw: localStorage.getItem(key), fontSize: terminal.options.fontSize,
      scrollback: terminal.options.scrollback, bufferLength: terminal.buffer.active.length };
  }, workspaceKey);
  expect(before.bufferLength).toBeGreaterThan(300);
  const dialog = terminalSettings(page);
  await dialog.getByLabel("默认字号", { exact: true }).fill("19");
  await dialog.getByLabel("回滚行数", { exact: true }).fill("100");
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await expect(dialog).toContainText("工作区保存失败");
  await expect(dialog.getByLabel("默认字号", { exact: true })).toHaveValue("19");
  expect(await page.evaluate(key => {
    const terminal = (window as any).__settingsTerminal;
    return { raw: localStorage.getItem(key), fontSize: terminal.options.fontSize,
      scrollback: terminal.options.scrollback, bufferLength: terminal.buffer.active.length };
  }, workspaceKey)).toEqual(before);
  await page.evaluate(() => (window as any).__restoreSettingsWrite());
  await dialog.getByRole("button", { name: "保存终端设置", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).terminalSettings, workspaceKey))
    .toMatchObject({ fontSize: 19, scrollback: 100 });
  expect(await page.evaluate(() => ({ fontSize: (window as any).__settingsTerminal.options.fontSize,
    scrollback: (window as any).__settingsTerminal.options.scrollback }))).toEqual({ fontSize: 19, scrollback: 100 });
});

test("SSH preferences stay available while workspace autosave is pending", async ({ page }) => {
  await start(page, true);
  await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key)!).sessions.length, workspaceKey)).toBe(1);
  await holdLock(page, workspaceKey);
  await page.getByRole("button", { name: "主机", exact: true }).click();
  await page.waitForFunction(async key => (await navigator.locks.query()).pending?.some(lock => lock.name === key), workspaceKey);
  await chooseApplicationAction(page, "SSH 设置");
  const center = sshSettings(page);
  await expect(center.getByLabel("通用私钥路径", { exact: true })).toBeEnabled();
  await releaseLock(page);
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "终端外观" }).click();
  await expect(center.getByLabel("默认字号", { exact: true })).toBeEnabled();
});

test("a held SSH lock protects busy close and compares the original value before saving", async ({ page }) => {
  await start(page);
  await page.evaluate(key => localStorage.setItem(key, "original-key"), commonKey);
  await chooseApplicationAction(page, "SSH 设置");
  const dialog = sshSettings(page);
  const path = dialog.getByLabel("通用私钥路径", { exact: true });
  await path.fill("draft-key");
  await holdLock(page, `${commonKey}:write`);
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await page.waitForFunction(async key => (await navigator.locks.query()).pending?.some(lock => lock.name === key), `${commonKey}:write`);
  await expect(path).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "关闭", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await page.evaluate(key => localStorage.setItem(key, "external-key"), commonKey);
  await releaseLock(page);
  await expect(dialog).toContainText("SSH 设置已在其他窗口更新");
  await expect(path).toHaveValue("draft-key");
  await expect(path).toBeEnabled();
  expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("external-key");
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toBeHidden();
  await chooseApplicationAction(page, "SSH 设置");
  await expect(path).toHaveValue("external-key");
  await path.fill(" accepted-key ");
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("accepted-key");
});

for (const failure of ["write", "lock"] as const) {
  test(`SSH ${failure} failure preserves its draft and original value for retry`, async ({ page }) => {
    await start(page);
    await page.evaluate(key => localStorage.setItem(key, "original-key"), commonKey);
    await chooseApplicationAction(page, "SSH 设置");
    const dialog = sshSettings(page);
    await dialog.getByLabel("通用私钥路径", { exact: true }).fill("retry-key");
    await page.evaluate(({ key, failure }) => {
      if (failure === "write") {
        const original = Storage.prototype.setItem;
        (window as any).__restoreSshWrite = () => { Storage.prototype.setItem = original; };
        Storage.prototype.setItem = function(name, value) {
          if (name === key) throw new DOMException("Synthetic write failure", "QuotaExceededError");
          return original.call(this, name, value);
        };
      } else {
        const original = navigator.locks.request;
        (window as any).__restoreSshWrite = () => Object.defineProperty(navigator.locks, "request", { configurable: true, value: original });
        Object.defineProperty(navigator.locks, "request", { configurable: true, value(name: string, ...args: unknown[]) {
          if (name === `${key}:write`) return Promise.reject(new DOMException("Synthetic lock failure", "SecurityError"));
          return Reflect.apply(original, navigator.locks, [name, ...args]);
        } });
      }
    }, { key: commonKey, failure });
    await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
    await expect(dialog).toContainText("通用密钥设置保存失败");
    await expect(dialog.getByLabel("通用私钥路径", { exact: true })).toHaveValue("retry-key");
    expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("original-key");
    await page.evaluate(() => (window as any).__restoreSshWrite());
    await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
    await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(dialog).toHaveCount(0);
    expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("retry-key");
  });
}

test("SSH saving without Web Locks preserves the original setting and editable draft", async ({ page }) => {
  await start(page);
  await page.evaluate(key => localStorage.setItem(key, "original-key"), commonKey);
  await chooseApplicationAction(page, "SSH 设置");
  const dialog = sshSettings(page);
  await dialog.getByLabel("通用私钥路径", { exact: true }).fill("draft-key");
  await page.evaluate(() => Object.defineProperty(navigator, "locks", { configurable: true, value: undefined }));
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(dialog).toContainText("当前环境不支持 SSH 设置安全保存");
  await expect(dialog.getByLabel("通用私钥路径", { exact: true })).toHaveValue("draft-key");
  expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("original-key");
});

test("a failed SSH settings read invalidates the earlier baseline and refuses saving a new draft", async ({ page }) => {
  await start(page);
  await page.evaluate(key => localStorage.setItem(key, "original-key"), commonKey);
  await chooseApplicationAction(page, "SSH 设置");
  await sshSettings(page).getByRole("button", { name: "关闭", exact: true }).click();
  await expect(sshSettings(page)).toBeHidden();
  await page.evaluate(key => {
    const original = Storage.prototype.getItem;
    (window as any).__restoreSshRead = () => { Storage.prototype.getItem = original; };
    Storage.prototype.getItem = function(name) {
      if (name === key) throw new DOMException("Synthetic read failure", "SecurityError");
      return original.call(this, name);
    };
  }, commonKey);
  await chooseApplicationAction(page, "SSH 设置");
  const dialog = sshSettings(page);
  await expect(dialog).toContainText("无法读取通用密钥设置");
  await expect(dialog.getByLabel("通用私钥路径", { exact: true })).toHaveValue("");
  await page.evaluate(() => (window as any).__restoreSshRead());
  await dialog.getByLabel("通用私钥路径", { exact: true }).fill("draft-key");
  await dialog.getByRole("button", { name: "保存设置", exact: true }).click();
  await expect(dialog).toContainText("尚未读取到通用密钥原始设置");
  await expect(dialog.getByLabel("通用私钥路径", { exact: true })).toHaveValue("draft-key");
  expect(await page.evaluate(key => localStorage.getItem(key), commonKey)).toBe("original-key");
});
