import { expect, type Page } from "@playwright/test";

export function fileTree(page: Page) { return page.getByRole("tree", { name: "远端文件树", exact: true }); }
export function fileRow(page: Page, name: string) { return fileTree(page).getByRole("treeitem", { name, exact: true }); }
export function fileOptionDialog(page: Page, name: "前往路径" | "目录排序" | "连接选项") {
  return page.getByRole("dialog", { name, exact: true });
}
export async function fileMore(page: Page, name: string) {
  await page.getByRole("button", { name: "更多文件操作", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}
export async function fileMenu(page: Page, name: string, scope: "selection" | "directory" = "selection") {
  const tree = fileTree(page);
  const row = tree.locator('[role="treeitem"][aria-selected="true"]').first();
  if (scope === "selection" && await row.count()) await row.click({ button: "right" });
  else await page.locator("[data-sftp-root]").click({ button: "right" });
  return page.getByRole("menuitem", { name, exact: true });
}
export async function fileAction(page: Page, name: string, scope: "selection" | "directory" = "selection") {
  await fileBrowse(page);
  await (await fileMenu(page, name, scope)).click();
}
export async function fileTransfers(page: Page) {
  if (!await page.getByRole("button", { name: "返回文件", exact: true }).isVisible()) await fileMore(page, "传输");
  else { const queue = page.getByRole("button", { name: "传输队列", exact: true }); if(await queue.getAttribute("aria-pressed") !== "true") await queue.click(); }
}
export async function fileBrowse(page: Page) {
  const back = page.getByRole("button", { name: "返回文件", exact: true });
  if (await back.isVisible()) await back.click();
}
export async function fileActionAvailable(page: Page, name: string, available: boolean, scope: "selection" | "directory" = "selection") {
  const inTransfers = await page.getByRole("button",{name:"返回文件",exact:true}).isVisible();
  if(inTransfers) await fileBrowse(page);
  const item = await fileMenu(page, name, scope);
  if (available) await expect(item).toBeVisible(); else await expect(item).toHaveCount(0);
  await page.keyboard.press("Escape");
  if(inTransfers) await fileTransfers(page);
}
