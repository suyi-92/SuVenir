import { expect, test, type Page } from "@playwright/test";
import { installSshMock, sshCalls } from "./ssh-fixture";

type TransitionSample = { surface: string | undefined; titlebar: string; root: string; duration?: number | string };
type ThemePage = Window & { themeTransitions: TransitionSample[] };
type CaptionPage = Window & {
  __TAURI_INTERNALS__: { invoke(command: string, args?: { theme?: string }): Promise<unknown> };
  releaseCaption?: () => void;
};

async function openWorkbench(page: Page, options: { noTransitionApi?: boolean } = {}) {
  await installSshMock(page);
  await page.addInitScript(({ noTransitionApi }) => {
    if (!localStorage.getItem("suterm.design.v3")) {
      localStorage.setItem("suterm.design.v3", "1");
      localStorage.setItem("mono-theme", "dark");
    }
    const samples = (window as ThemePage).themeTransitions = [];
    const start = document.startViewTransition;
    document.startViewTransition = noTransitionApi ? undefined! : function (update) {
      const surface = document.querySelector("[data-suterm-theme-surface]");
      const record: TransitionSample = {
        surface: surface?.className,
        titlebar: getComputedStyle(document.querySelector(".workbench-titlebar")!).viewTransitionName,
        root: getComputedStyle(document.documentElement).viewTransitionName,
      };
      samples.push(record);
      const transition = start.call(document, update);
      void transition.ready.then(() => {
        record.duration = document.getAnimations().find(animation =>
          (animation as CSSAnimation).animationName === "suterm-theme-fade")?.effect?.getTiming().duration;
      }, () => {});
      return transition;
    };
  }, options);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "主机", exact: true })).toBeVisible();
}

const samples = (page: Page) => page.evaluate(() => (window as ThemePage).themeTransitions);
const themeButton = (page: Page) => page.getByRole("button", { name: /^切换[浅深]色模式$/u });

test("the sidebar fades only the workbench surface and updates its native caption colors together", async ({ page }) => {
  await openWorkbench(page);
  expect(await samples(page)).toEqual([]);
  await expect.poll(() => sshCalls(page, "workbench_caption")).toContainEqual({ command: "workbench_caption", args: {
    theme: "dark", background: 0x181715, foreground: 0xf3efe8,
  } });
  const button = themeButton(page);
  const workbench = page.locator(".workbench-body");
  const before = await workbench.boundingBox();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => samples(page)).toEqual([{ surface: "workbench-body", titlebar: "none", root: "none", duration: 140 }]);
  await expect.poll(() => sshCalls(page, "workbench_caption")).toContainEqual({ command: "workbench_caption", args: {
    theme: "light", background: 0xfaf9f5, foreground: 0x1c1917,
  } });
  expect(await sshCalls(page, "plugin:window|set_theme")).toEqual([]);
  await expect(button).toBeFocused();
  await expect(page.locator("html")).not.toHaveAttribute("data-suterm-theme-transition");
  expect(await workbench.boundingBox()).toEqual(before);
});

test("settings keeps the selected system preference and changes an open dialog in place", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await openWorkbench(page);
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "应用设置", exact: true });
  const select = settings.getByRole("combobox", { name: "界面主题", exact: true });
  const font = settings.getByRole("spinbutton", { name: "默认字号", exact: true });
  await font.fill("17");
  await select.click();
  await page.getByRole("option", { name: "跟随系统", exact: true }).click();
  await expect(select).toHaveText("跟随系统");
  await expect(select).toBeFocused();
  await expect(font).toHaveValue("17");
  await expect.poll(() => samples(page)).toEqual([{ surface: "sk-dialog-content", titlebar: "none", root: "none", duration: 140 }]);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => sshCalls(page, "workbench_caption")).toContainEqual({ command: "workbench_caption", args: {
    theme: null, background: 0xfaf9f5, foreground: 0x1c1917,
  } });
  await expect(page.locator("html")).not.toHaveAttribute("data-suterm-theme-transition");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => sshCalls(page, "workbench_caption")).toContainEqual({ command: "workbench_caption", args: {
    theme: null, background: 0x181715, foreground: 0xf3efe8,
  } });
  await expect(select).toHaveText("跟随系统");
  expect(await samples(page)).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem("mono-theme"))).toBe("system");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await expect(select).toHaveText("跟随系统");
});

test("rapid switches keep the final intent and release the snapshot", async ({ page }) => {
  await openWorkbench(page);
  const button = themeButton(page);
  await button.evaluate((element: HTMLButtonElement) => {
    element.focus();
    element.click();
    element.click();
    element.click();
  });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("html")).not.toHaveAttribute("data-suterm-theme-transition");
  await expect(button).toBeFocused();
  await page.getByRole("button", { name: "应用设置", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "应用设置", exact: true })).toBeVisible();
});

test("a delayed native caption update cannot overtake the last switch", async ({ page }) => {
  await openWorkbench(page);
  await expect.poll(() => sshCalls(page, "workbench_caption")).toHaveLength(1);
  await page.evaluate(() => {
    const windowWithCaption = window as CaptionPage;
    const runtime = windowWithCaption.__TAURI_INTERNALS__;
    const invoke = runtime.invoke.bind(runtime);
    runtime.invoke = async (command, args) => {
      if (command === "workbench_caption" && args?.theme === "light") {
        await new Promise<void>(resolve => { windowWithCaption.releaseCaption = resolve; });
      }
      return invoke(command, args);
    };
  });

  const button = themeButton(page);
  await button.click();
  await expect.poll(() => page.evaluate(() => !!(window as CaptionPage).releaseCaption)).toBe(true);
  await button.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  expect(await sshCalls(page, "workbench_caption")).toHaveLength(1);
  await page.evaluate(() => (window as CaptionPage).releaseCaption?.());
  await expect.poll(async () => (await sshCalls(page, "workbench_caption")).map(call => call.args.theme))
    .toEqual(["dark", "light", "dark"]);
});

for (const mode of ["reduced motion", "forced colors", "missing API"] as const) {
  test(`theme updates immediately with ${mode}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: mode === "reduced motion" ? "reduce" : "no-preference",
      forcedColors: mode === "forced colors" ? "active" : "none" });
    await openWorkbench(page, { noTransitionApi: mode === "missing API" });
    const button = themeButton(page);
    await button.click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await samples(page)).toEqual([]);
    await expect(page.locator("html")).not.toHaveAttribute("data-suterm-theme-transition");
  });
}
