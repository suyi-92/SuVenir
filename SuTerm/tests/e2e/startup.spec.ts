import { expect, test } from "@playwright/test";

const appModule = /\/src\/App\.tsx(?:\?.*)?$/;

test("normal startup replaces its placeholder with the host workspace", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "主机", exact: true })).toBeVisible();
  await expect(page.locator(".startup-placeholder")).toHaveCount(0);
  await expect(page.locator(".startup-failure")).toHaveCount(0);
});

test("a pending application module keeps a visible dark startup screen", async ({ page }) => {
  let requested = false;
  let releaseImport!: () => void;
  const importGate = new Promise<void>((resolve) => { releaseImport = resolve; });
  await page.route(appModule, async (route) => {
    requested = true;
    await importGate;
    await route.continue();
  });

  try {
    await page.goto("/", { waitUntil: "commit" });
    await expect.poll(() => requested).toBe(true);
    await expect(page.getByRole("status")).toHaveText("正在启动 SuTerm…");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(24, 23, 21)");
  } finally {
    releaseImport();
  }

  await expect(page.getByRole("heading", { name: "主机", exact: true })).toBeVisible();
  await expect(page.locator(".startup-placeholder")).toHaveCount(0);
});

test("a saved system preference paints the startup screen in the current system palette", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.addInitScript(() => {
    localStorage.setItem("suterm.design.v3", "1");
    localStorage.setItem("mono-theme", "system");
  });
  let releaseImport!: () => void;
  const importGate = new Promise<void>(resolve => { releaseImport = resolve; });
  await page.route(appModule, async route => {
    await importGate;
    await route.continue();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    await expect(page.locator(".startup-placeholder")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(250, 249, 245)");
  } finally {
    releaseImport();
  }
  await expect(page.locator(".workbench")).toHaveCSS("background-color", "rgb(250, 249, 245)");
  await expect(page.locator("html")).not.toHaveAttribute("data-suterm-theme-transition");
});

const failures = [
  {
    name: "import",
    message: "Synthetic startup import failure",
    body: 'throw new Error("Synthetic startup import failure");',
  },
  {
    name: "render",
    message: "Synthetic startup render failure",
    body: 'export function App() { throw new Error("Synthetic startup render failure"); }',
  },
  {
    name: "render-null",
    message: "null",
    body: "export function App() { throw null; }",
  },
];

for (const failure of failures) {
  test(`an application ${failure.name} failure shows its cause and can reload the workspace`, async ({ page }) => {
    await page.route(appModule, (route) => route.fulfill({
      contentType: "text/javascript",
      body: failure.body,
    }));

    await page.goto("/");
    const failureScreen = page.getByRole("alert");
    await expect(failureScreen.getByRole("heading", { name: "SuTerm 界面加载失败", exact: true })).toBeVisible();
    await expect(failureScreen.locator("pre")).toHaveText(failure.message);
    const reload = failureScreen.getByRole("button", { name: "重新加载窗口", exact: true });
    await expect(reload).toBeEnabled();

    await page.unroute(appModule);
    await reload.click();
    await expect(page.getByRole("heading", { name: "主机", exact: true })).toBeVisible();
    await expect(page.locator(".startup-failure")).toHaveCount(0);
  });
}
