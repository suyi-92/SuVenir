import { expect, test, type Page } from "@playwright/test";

const workspaceKey = "suterm.workspace.v1";

async function openFixture(page: Page) {
  await page.route("**/workspace-commit-fixture", async route => {
    const response = await route.fetch();
    const html = await response.text();
    expect(html).toContain("/src/main.tsx");
    await route.fulfill({ response, body: html.replace("/src/main.tsx", "/tests/e2e/fixtures/workspace-commit.tsx") });
  });
  await page.goto("/workspace-commit-fixture");
  await expect(page.getByRole("button", { name: "Save settings", exact: true })).toBeVisible();
  await page.evaluate(() => (window as any).__workspaceCommit.flush());
}

async function holdLock(page: Page) {
  await page.evaluate(async key => {
    const control = (window as any).__workspaceCommit;
    await new Promise<void>(entered => {
      control.heldLock = navigator.locks.request(key, async () => {
        entered();
        await new Promise<void>(release => { control.releaseLock = release; });
      });
    });
  }, workspaceKey);
}

async function releaseLock(page: Page) {
  await page.evaluate(async () => {
    const control = (window as any).__workspaceCommit;
    control.releaseLock();
    await control.heldLock;
  });
}

async function waitForPendingLock(page: Page) {
  await page.waitForFunction(async key => (await navigator.locks.query()).pending?.some(lock => lock.name === key), workspaceKey);
}

async function settled(page: Page) {
  await page.evaluate(() => (window as any).__workspaceCommit.commitTask);
  return page.evaluate(() => {
    const control = (window as any).__workspaceCommit;
    return { commit: control.commit, applies: control.applies, model: control.model,
      persisted: control.persisted(), message: control.message, raw: control.raw };
  });
}

async function delayNextWriteReply(page: Page) {
  // The write still uses an actual browser lock. Only delivery of its successful
  // promise result is delayed, exposing a committed-but-superseded reply.
  await page.evaluate(key => {
    const control = (window as any).__workspaceCommit;
    const original = navigator.locks.request;
    let delayNext = true;
    Object.defineProperty(navigator.locks, "request", { configurable: true, value(name: string, ...args: unknown[]) {
      const task = Reflect.apply(original, navigator.locks, [name, ...args]);
      if (name !== key || !delayNext) return task;
      delayNext = false;
      return task.then(async (result: unknown) => {
        control.writtenBeforeReply = true;
        await new Promise<void>(resolve => { control.releaseReply = resolve; });
        return result;
      });
    } });
  }, workspaceKey);
}

for (const invalidate of ["reset", "unmount"] as const) {
  test(`a settings commit queued behind autosave cannot write or apply after ${invalidate}`, async ({ page }) => {
    await openFixture(page);
    await holdLock(page);
    await page.evaluate(() => (window as any).__workspaceCommit.change("autosave-before-settings"));
    await waitForPendingLock(page);
    await page.getByRole("button", { name: "Save settings", exact: true }).click();
    await page.evaluate(action => (window as any).__workspaceCommit[action](), invalidate);
    await releaseLock(page);
    const result = await settled(page);
    expect(result.commit).toMatchObject({ status: "resolved", result: { ok: false, applied: false, reason: "cancelled" } });
    expect(result.applies).toEqual([]);
    expect(result.persisted.terminalSettings.fontSize).toBe(14);
    expect(result.persisted.recentHostIds).toEqual([]);
  });
}

test("a newer own layout cancels a held-lock settings proposal and future autosaves continue", async ({ page }) => {
  await openFixture(page);
  await holdLock(page);
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await waitForPendingLock(page);
  await page.evaluate(() => (window as any).__workspaceCommit.change("newer-during-settings"));
  await releaseLock(page);
  const result = await settled(page);
  expect(result.commit.result).toMatchObject({ ok: false, applied: false, reason: "cancelled" });
  expect(result.applies).toEqual([]);
  await page.evaluate(() => (window as any).__workspaceCommit.flush());
  await expect.poll(() => page.evaluate(() => (window as any).__workspaceCommit.persisted().recentHostIds)).toEqual(["newer-during-settings"]);
  await page.evaluate(() => (window as any).__workspaceCommit.change("future-autosave"));
  await page.evaluate(() => (window as any).__workspaceCommit.flush());
  const final = await settled(page);
  expect(final.persisted.recentHostIds).toEqual(["future-autosave"]);
  expect(final.persisted.terminalSettings.fontSize).toBe(14);
  expect(final.message).toBe("");
});

test("settings persist before synchronous apply and later layout saves retain the new settings", async ({ page }) => {
  await openFixture(page);
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  const result = await settled(page);
  expect(result.commit.result).toMatchObject({ ok: true, applied: true });
  expect(result.applies).toHaveLength(1);
  expect(result.applies[0].stored.terminalSettings.fontSize).toBe(18);
  expect(result.applies[0].modelBefore.terminalSettings.fontSize).toBe(14);
  await page.evaluate(() => (window as any).__workspaceCommit.change("after-settings"));
  await page.evaluate(() => (window as any).__workspaceCommit.flush());
  const final = await settled(page);
  expect(final.persisted.recentHostIds).toEqual(["after-settings"]);
  expect(final.persisted.terminalSettings).toMatchObject({ fontSize: 18, lineHeight: 1.7, scrollback: 9000 });
});

test("a committed settings reply after a newer layout reports saved and pauses old settings autosave", async ({ page }) => {
  await openFixture(page);
  await delayNextWriteReply(page);
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await page.waitForFunction(() => (window as any).__workspaceCommit.writtenBeforeReply);
  await page.evaluate(() => (window as any).__workspaceCommit.change("changed-after-write"));
  await page.evaluate(() => (window as any).__workspaceCommit.releaseReply());
  const result = await settled(page);
  expect(result.commit.result).toMatchObject({ ok: true, applied: false });
  expect(result.commit.result.message).toContain("终端设置已保存");
  expect(result.applies).toEqual([]);
  expect(result.model.terminalSettings.fontSize).toBe(14);
  expect(result.persisted.terminalSettings.fontSize).toBe(18);
  expect(result.message).toContain("终端设置已保存");
  await page.evaluate(() => (window as any).__workspaceCommit.change("still-paused"));
  expect(await page.evaluate(() => (window as any).__workspaceCommit.flush())).toMatchObject({ ok: false });
  expect((await settled(page)).persisted).toEqual(result.persisted);
});

test("an old successful reply cannot replace a reset snapshot or its future autosave baseline", async ({ page }) => {
  await openFixture(page);
  await delayNextWriteReply(page);
  await page.getByRole("button", { name: "Save settings", exact: true }).click();
  await page.waitForFunction(() => (window as any).__workspaceCommit.writtenBeforeReply);
  const resetRaw = await page.evaluate(key => {
    const control = (window as any).__workspaceCommit;
    const document = control.persisted();
    document.terminalSettings.fontSize = 21;
    document.recentHostIds = ["new-reset-snapshot"];
    const raw = JSON.stringify(document);
    localStorage.setItem(key, raw);
    control.reset();
    return raw;
  }, workspaceKey);
  await page.evaluate(() => (window as any).__workspaceCommit.releaseReply());
  const result = await settled(page);
  expect(result.commit.result).toMatchObject({ ok: true, applied: false });
  expect(result.applies).toEqual([]);
  expect(result.raw).toBe(resetRaw);
  expect(result.message).toBe("");
  await page.evaluate(() => (window as any).__workspaceCommit.change("after-new-reset"));
  await page.evaluate(() => (window as any).__workspaceCommit.flush());
  const final = await settled(page);
  expect(final.persisted.recentHostIds).toEqual(["after-new-reset"]);
  expect(final.persisted.terminalSettings.fontSize).toBe(21);
});
