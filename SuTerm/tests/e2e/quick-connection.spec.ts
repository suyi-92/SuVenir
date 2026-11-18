import { expect, test } from "@playwright/test";
import { installSshMock, sshCalls } from "./ssh-fixture";

test("quick SSH filters ordinary text, reuses a config alias and only launches parsed temporary targets", async ({ page }) => {
  await installSshMock(page, true, [{ alias: "through_jump", address: "192.0.2.1", user: "known", port: 2200 }]);
  await page.goto("/");
  await page.getByRole("button", { name: "快速连接 SSH", exact: true }).click();
  const search = page.getByRole("searchbox", { name: "搜索主机", exact: true });
  await expect(search).toBeFocused();
  for (const value of ["through", "ssh -p 2200 known@192.0.2.1 whoami"]) {
    await search.fill(value);
    await search.press("Enter");
    await expect(page.locator(".session-tab")).toHaveCount(0);
  }
  await search.fill("through_jump");
  await search.press("Enter");
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)?.args.host)
    .toMatchObject({ id: "ssh-config:through_jump", sshAlias: "through_jump" });
  await search.fill("ssh -p 2222 dev@[2001:db8::a]");
  const quickButton = page.getByRole("button", { name: "临时连接 dev@[2001:db8::a]:2222", exact: true });
  await expect(quickButton).toBeVisible();
  await quickButton.click();
  await expect(page.locator(".session-tab")).toHaveCount(2);
  await expect.poll(async () => (await sshCalls(page, "ssh_connect")).at(-1)?.args.host)
    .toMatchObject({ user: "dev", address: "2001:db8::a", port: 2222 });
  expect(await sshCalls(page, "ssh_connect")).toHaveLength(2);
  const persistent = await page.evaluate(() => [localStorage.getItem("suterm.workspace.v1"), localStorage.getItem("suterm.hosts.v1")].join(" "));
  expect(persistent).not.toContain("2001:db8::a");
});
