import { expect, test } from "@playwright/test";
import { installSshMock, sshCalls } from "./ssh-fixture";

const hosts = ["left", "right"].map((id, index) => ({
  id, name: "dev-api", address: `192.0.2.${10 + index}`, port: 22, user: "demo", group: "开发", note: "",
}));

test("recording settings can be saved offline, compare the read revision and keep a conflicting draft", async ({ page }) => {
  await installSshMock(page);
  await page.goto("/");
  await page.evaluate(() => {
    const runtime = (window as any).__TAURI_INTERNALS__;
    const previous = runtime.invoke;
    const policy = { status: "ready", raw: "before", message: "", settings: { fileBytes: 64 * 1024 ** 2,
      totalBytes: 256 * 1024 ** 2, retentionDays: 30, retentionCount: 100, rotate: false, autoPrune: false } };
    (window as any).__settingsPolicy = policy;
    runtime.invoke = async (command: string, args: any) => {
      if (command === "terminal_recording_settings") return structuredClone(policy);
      if (command === "terminal_recording_list") return [];
      if (command === "terminal_recording_settings_save") {
        if (args.sourceRaw !== policy.raw) throw new Error("录制策略已在其他窗口修改");
        policy.settings = args.settings; policy.raw = JSON.stringify(args.settings);
        return structuredClone(policy);
      }
      return previous(command, args);
    };
  });
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const center = page.getByRole("dialog", { name: "应用设置" });
  await center.getByRole("navigation", { name: "设置分类" }).getByRole("button", { name: "终端录制" }).click();
  const days = center.getByRole("spinbutton", { name: "保留天数" });
  await expect(center.getByRole("spinbutton", { name: "单条录制限额，MiB" })).toHaveValue("64");
  await days.fill("22");
  await page.evaluate(() => { (window as any).__settingsPolicy.raw = "external-change"; });
  await center.getByRole("button", { name: "保存录制策略" }).click();
  await expect(center.getByText(/录制策略已在其他窗口修改/)).toBeVisible();
  await expect(days).toHaveValue("22");
  await center.getByRole("button", { name: "重新读取策略" }).click();
  await expect(days).toHaveValue("30");
  await days.fill("24"); await center.getByRole("button", { name: "保存录制策略" }).click();
  await expect(center.getByText("录制策略已保存")).toBeVisible();
  expect(await page.evaluate(() => (window as any).__settingsPolicy.settings.retentionDays)).toBe(24);
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(0);
});

test("settings search reaches an offline host without changing other hosts or unsaved global preferences", async ({ page }) => {
  await installSshMock(page);
  await page.addInitScript(hosts => {
    localStorage.setItem("suterm.hosts.v1", JSON.stringify(hosts));
  }, hosts);
  await page.goto("/");
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const center = page.getByRole("dialog", { name: "应用设置" });
  const search = center.getByRole("textbox", { name: "搜索设置" });
  const nav = center.getByRole("navigation", { name: "设置分类" });
  await center.getByLabel("默认字号", { exact: true }).fill("17");
  await search.fill("GBK");
  await search.press("Enter");
  const picker = center.getByRole("combobox", { name: "选择主机" });
  const encoding = center.getByRole("combobox", { name: "主机默认编码" });
  await expect(encoding).toBeDisabled();
  await picker.click();
  await page.getByRole("option", { name: /192\.0\.2\.11/ }).click();
  await encoding.click();
  await page.getByRole("option", { name: "GBK", exact: true }).click();
  await center.getByRole("button", { name: "保存主机默认编码" }).click();
  await expect(center.getByRole("status", { name: "" }).filter({ hasText: "主机默认编码已保存" })).toBeVisible();
  expect(await page.evaluate(() => [localStorage.getItem("suterm.encoding.left"), localStorage.getItem("suterm.encoding.right")])).toEqual([null, "gbk"]);
  await search.fill("录制");
  await search.press("ArrowDown"); await search.press("Enter");
  await expect(center.getByRole("spinbutton", { name: "全局录制限额，MiB" })).toBeFocused();
  await search.fill("重连");
  await center.getByRole("button", { name: /转发规则自动重连.*工具与恢复/ }).click();
  await expect(center.getByRole("button", { name: "转发规则自动重连", exact: true })).toBeFocused();
  await nav.getByRole("button", { name: "工具与恢复" }).focus(); await page.keyboard.press("Home");
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("17");
  expect((await sshCalls(page, "ssh_connect")).length).toBe(0);
  await nav.getByRole("button", { name: "帮助", exact: true }).click();
  await center.getByRole("button", { name: "使用帮助" }).click();
  const help = page.getByRole("dialog", { name: "SuTerm 使用帮助" });
  await expect(help).toBeVisible(); await help.press("Escape");
  await expect(help).toBeHidden();
  await expect(center.getByRole("button", { name: "使用帮助" })).toBeFocused();
  await nav.getByRole("button", { name: "终端外观", exact: true }).click();
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("17");
  await center.getByRole("button", { name: "关闭", exact: true }).click();
  await expect(center).toBeHidden();
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await expect(center.getByLabel("默认字号", { exact: true })).toHaveValue("14");
});
