import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { chooseApplicationAction, installSshMock } from "./ssh-fixture";

const passphrase = "full-e2e-backup-passphrase-2026";

async function openFullBackupFromSettings(page: Page, restore = false) {
  await chooseApplicationAction(page, "备份与迁移");
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  await settings.getByRole("button", { name: restore ? "恢复全量备份" : "导出全量备份", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "连接备份与迁移", exact: true });
  await expect(settings).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("tab", { selected: true })).toHaveText(restore ? "全量恢复" : "全量备份");
  return dialog;
}

test("exports full encrypted backup and restores all settings via replace and merge modes", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    const host = {
      id: "full-e2e-host-1",
      name: "全量测试主机",
      address: "198.51.100.77",
      port: 2222,
      user: "alice",
      group: "迁移验证",
      tags: ["核心"],
      note: "跨机复现验证",
      auth: "dedicated",
      keyPath: "C:\\Users\\olduser\\.ssh\\id_e2e",
    };
    localStorage.setItem("suterm.hosts.v1", JSON.stringify([host]));
    localStorage.setItem("suterm.ssh.common-key.v1", "C:\\Users\\olduser\\.ssh\\id_common");
    localStorage.setItem("suterm.commands.v1", JSON.stringify({
      version: 1,
      commands: [{
        id: "cmd-e2e-1",
        name: "检查服务",
        group: "迁移",
        description: "检查运行状态",
        template: "systemctl status nginx",
        pinned: true,
        hostIds: ["full-e2e-host-1"],
        hostGroups: ["迁移验证"],
        parameters: [],
      }],
    }));
    localStorage.setItem("suterm.port-forwards.v1", JSON.stringify({
      version: 2,
      rules: [{
        id: "fwd-e2e-1",
        name: "管理端口",
        hostId: "full-e2e-host-1",
        kind: "local",
        localPort: 18080,
        target: "127.0.0.1",
        targetPort: 8080,
        autoStart: false,
        autoReconnect: true,
      }],
    }));
    localStorage.setItem("suterm.encoding.full-e2e-host-1", "gbk");
    localStorage.setItem("suterm.host-sort.v1", "name-desc");
    localStorage.setItem("suterm-theme-v2", JSON.stringify({ preset: "botanical", mode: "light" }));
    localStorage.setItem("mono-theme", "light");
  });
  await page.reload();

  let dialog = await openFullBackupFromSettings(page);
  await dialog.getByLabel("全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByLabel("确认全量备份口令", { exact: true }).fill(passphrase);
  const pending = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "加密并导出全量备份", exact: true }).click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/^suterm-full-\d{4}-\d{2}-\d{2}\.suterm-full-backup$/u);
  const encrypted = await readFile(await download.path());
  const encryptedText = encrypted.toString("utf8");
  expect(encryptedText).not.toContain("198.51.100.77");
  expect(encryptedText).not.toContain("systemctl status nginx");
  expect(encryptedText).not.toContain(passphrase);

  // Wipe localStorage as if on a brand new computer
  await page.evaluate(() => localStorage.clear());
  await page.reload();

  dialog = await openFullBackupFromSettings(page, true);
  await dialog.getByLabel("全量备份文件", { exact: true }).setInputFiles({
    name: download.suggestedFilename(),
    mimeType: "application/json",
    buffer: encrypted,
  });
  await dialog.getByLabel("全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "解密并预览全量备份", exact: true }).click();

  const stats = dialog.getByRole("region", { name: "应用配置预览" });
  await expect(stats).toContainText(/主机资料\s*恢复 1 台/u);
  await expect(stats).toContainText(/常用指令\s*恢复 1 条/u);
  await expect(stats).toContainText(/端口转发\s*恢复 1 条/u);
  await expect(dialog.getByText("按备份完整覆盖")).toBeVisible();

  await dialog.getByRole("button", { name: "确认执行整机还原", exact: true }).click();
  await expect(dialog.getByText("整机还原已完成，所有设置已生效。", { exact: true })).toBeVisible();

  const state = await page.evaluate(() => ({
    hosts: JSON.parse(localStorage.getItem("suterm.hosts.v1") || "[]"),
    forwards: JSON.parse(localStorage.getItem("suterm.port-forwards.v1") || '{"rules":[]}').rules,
    encoding: localStorage.getItem("suterm.encoding.full-e2e-host-1"),
    hostSort: localStorage.getItem("suterm.host-sort.v1"),
    theme: JSON.parse(localStorage.getItem("suterm-theme-v2") || "{}"),
    legacyMode: localStorage.getItem("mono-theme"),
  }));
  expect(state.hosts).toHaveLength(1);
  expect(state.hosts[0].id).toBe("full-e2e-host-1");
  expect(state.forwards[0].hostId).toBe("full-e2e-host-1");
  expect(state.encoding).toBe("gbk");
  expect(state.hostSort).toBe("name-desc");
  expect(state.theme).toEqual({ preset: "botanical", mode: "light" });
  expect(state.legacyMode).toBe("light");

  // Re-import in merge mode against an already populated environment -> skips existing host without losing local theme
  await page.setViewportSize({ width: 920, height: 620 });
  await page.evaluate(() => {
    localStorage.setItem("suterm-theme-v2", JSON.stringify({ preset: "pure", mode: "dark" }));
    localStorage.setItem("mono-theme", "dark");
  });
  await dialog.getByLabel("全量备份文件", { exact: true }).setInputFiles({
    name: download.suggestedFilename(),
    mimeType: "application/json",
    buffer: encrypted,
  });
  await dialog.getByLabel("全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "解密并预览全量备份", exact: true }).click();
  await dialog.getByRole("radio", { name: /安全合并/u }).click();
  await expect(stats).toContainText(/主机资料\s*新增 0 台\s*跳过 1 台/u);
  await expect(stats.getByText(/保留本机偏好/u)).toBeVisible();
  await dialog.getByRole("button", { name: "确认执行安全合并", exact: true }).click();
  await expect(dialog.getByText("安全合并已完成，所有设置已生效。", { exact: true })).toBeVisible();
  const themeAfterMerge = await page.evaluate(() => JSON.parse(localStorage.getItem("suterm-theme-v2") || "{}"));
  expect(themeAfterMerge).toEqual({ preset: "pure", mode: "dark" });
});

test("desktop full backup invokes Rust SSH collect, preview with missing-key check, and apply with rollback", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");

  await page.evaluate(() => {
    const globals = window as typeof window & {
      __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
      __savedBackupText?: string;
      __fullBackupCalls: string[];
    };
    const origInvoke = globals.__TAURI_INTERNALS__.invoke;
    globals.__fullBackupCalls = [];
    let previewAttempts = 0;
    globals.__TAURI_INTERNALS__.invoke = async (command, args) => {
      if (command === "full_backup_collect_ssh") {
        globals.__fullBackupCalls.push(command);
        return {
          sourceHomePath: "C:\\Users\\olduser",
          customConfigPath: false,
          customKnownHostsPath: false,
          configFiles: [{
            relativePath: "config",
            isRoot: true,
            content: "Host prod\n  HostName 10.0.0.1\n  IdentityFile C:\\Users\\olduser\\.ssh\\id_prod\n",
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          }],
          knownHostsFiles: [{
            name: "known_hosts",
            content: "10.0.0.1 ssh-ed25519 AAAATest\n",
            sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          }],
          externalReferences: [{ kind: "identity-file", path: "C:\\Users\\olduser\\.ssh\\id_prod", source: "SSH config (config)" }],
          warnings: [],
        };
      }
      if (command === "full_backup_save_file") {
        globals.__fullBackupCalls.push(command);
        globals.__savedBackupText = String(args?.content ?? "");
        return "D:\\Backups\\suterm-full.suterm-full-backup";
      }
      if (command === "full_backup_preview_ssh") {
        globals.__fullBackupCalls.push(command);
        if (++previewAttempts === 2) throw new Error("核对失败，请重试。");
        const mode = args?.mode === "merge" ? "merge" : "replace";
        return {
          targetHomePath: "C:\\Users\\newuser",
          expectedTargetDigest: "digest-123",
          files: [
            {
              kind: "config",
              relativePath: "config",
              targetPath: "C:\\Users\\newuser\\.ssh\\config",
              action: mode === "replace" ? "overwrite" : "merge",
              addedHosts: ["prod"],
              skippedHosts: [],
              skippedWildcards: 0,
              addedKnownHosts: 0,
              skippedKnownHosts: 0,
              remappedPaths: 1,
            },
            {
              kind: "known-hosts",
              relativePath: "known_hosts",
              targetPath: "C:\\Users\\newuser\\.ssh\\known_hosts",
              action: "create",
              addedHosts: [],
              skippedHosts: [],
              skippedWildcards: 0,
              addedKnownHosts: 1,
              skippedKnownHosts: 0,
              remappedPaths: 0,
            },
          ],
          externalChecks: [{
            kind: "identity-file",
            path: "C:\\Users\\olduser\\.ssh\\id_prod",
            remappedPath: "C:\\Users\\newuser\\.ssh\\id_prod",
            source: "SSH config (config)",
            exists: false,
            checkable: true,
          }, ...(previewAttempts > 1 ? [
            { kind: "proxy-program", path: "proxy.exe", remappedPath: "proxy.exe", source: "config", exists: true, checkable: true },
            { kind: "external-include", path: "conf/*.inc", remappedPath: "conf/*.inc", source: "config", exists: false, checkable: false },
          ] : [])],
          warnings: [],
          remappedPathCount: 1,
        };
      }
      if (command === "full_backup_apply_ssh") {
        globals.__fullBackupCalls.push(command);
        return {
          rollbackDir: "C:\\Users\\newuser\\AppData\\Roaming\\com.suvenir.suterm\\full-backup-rollback\\rollback-test",
          filesWritten: 2,
          addedHosts: 1,
          skippedHosts: 0,
          addedKnownHosts: 1,
          remappedPathCount: 1,
        };
      }
      if (command === "terminal_recording_settings") {
        return {
          status: "ready",
          raw: null,
          settings: { fileBytes: 268435456, totalBytes: 1073741824, rotate: false, autoPrune: false, retentionDays: 30, retentionCount: 1000 },
          message: "",
        };
      }
      if (command === "terminal_recording_settings_save") {
        return { status: "ready", raw: null, settings: args?.settings, message: "" };
      }
      return origInvoke(command, args);
    };
  });

  const dialog = await openFullBackupFromSettings(page);
  await dialog.getByLabel("全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByLabel("确认全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "加密并导出全量备份", exact: true }).click();
  await expect(dialog.getByText("全量加密备份已生成。在新电脑恢复时需要本次口令。", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/保存位置：D:\\Backups\\suterm-full\.suterm-full-backup/u)).toBeVisible();

  const savedText = await page.evaluate(() => (window as typeof window & { __savedBackupText?: string }).__savedBackupText ?? "");
  expect(savedText.length).toBeGreaterThan(100);

  await dialog.getByRole("tab", { name: "全量恢复", exact: true }).click();
  await dialog.getByLabel("全量备份文件", { exact: true }).setInputFiles({
    name: `suterm-full-${"很长的备份文件名".repeat(10)}.suterm-full-backup`,
    mimeType: "application/json",
    buffer: Buffer.from(savedText, "utf8"),
  });
  await dialog.getByLabel("全量备份口令", { exact: true }).fill(passphrase);
  await dialog.getByRole("button", { name: "解密并预览全量备份", exact: true }).click();

  await expect(dialog.getByText(/已自动重映射 1 处旧用户主目录路径/u)).toBeVisible();
  await expect(dialog.getByText(/新电脑尚缺少 1 项外部文件或程序/u)).toBeVisible();
  const files = dialog.getByRole("list", { name: "OpenSSH 文件" });
  await expect(files.getByRole("listitem")).toHaveText([/覆盖.*config/u, /新建.*known_hosts/u]);
  const panel = dialog.getByRole("tabpanel");
  await expect(panel).not.toBeFocused();
  const footer = dialog.getByRole("group", { name: "备份与迁移操作" });
  await expect(footer.getByRole("button")).toHaveText(["返回", "重新核对", "关闭", "确认执行整机还原"]);
  const before = await footer.boundingBox();
  const missing = dialog.getByText("C:\\Users\\newuser\\.ssh\\id_prod", { exact: true });
  const references = dialog.getByRole("button", { name: /外部引用核对/u });
  await expect(references).toHaveCount(0);
  await missing.scrollIntoViewIfNeeded();
  await expect(missing).toBeInViewport();
  expect(await panel.evaluate(node => node.scrollTop > 0 && node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await footer.boundingBox()).toEqual(before);
  expect(await footer.getByRole("button").evaluateAll(nodes => {
    const buttons = nodes.map(button => button.getBoundingClientRect());
    return buttons.slice(1).every((button, index) => button.left - buttons[index].right >= 8);
  })).toBe(true);

  const retry = footer.getByRole("button", { name: "重新核对" });
  await retry.click();
  await expect(dialog.getByRole("alert")).toHaveText("核对失败，请重试。");
  await expect(dialog.getByRole("alert")).toBeInViewport();
  await expect(missing).toBeInViewport();
  await retry.click();
  await references.click();
  await expect(references).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.getByText("proxy.exe", { exact: true })).toBeVisible();
  await expect(dialog.getByText("conf/*.inc", { exact: true })).toBeVisible();
  await expect(missing).toHaveCount(1);
  await expect(panel).not.toBeFocused();
  await expect(footer).toBeInViewport({ ratio: 1 });

  await dialog.getByRole("button", { name: "确认执行整机还原", exact: true }).click();
  await expect(dialog.getByText("整机还原已完成，所有设置已生效。", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/恢复前回滚快照：C:\\Users\\newuser\\AppData\\Roaming\\com\.suvenir\.suterm\\full-backup-rollback\\rollback-test/u)).toBeVisible();

  const calls = await page.evaluate(() => (window as typeof window & { __fullBackupCalls: string[] }).__fullBackupCalls);
  expect(calls).toEqual([
    "full_backup_collect_ssh",
    "full_backup_save_file",
    "full_backup_preview_ssh",
    "full_backup_preview_ssh",
    "full_backup_preview_ssh",
    "full_backup_apply_ssh",
  ]);
});
