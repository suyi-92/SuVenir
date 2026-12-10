import { expect, test, type Locator, type Page } from "@playwright/test";

async function openFixture(page: Page) {
  await page.route("**/sftp-directory-table-fixture", async route => {
    const response = await route.fetch();
    const html = await response.text();
    expect(html).toContain("/src/main.tsx");
    await route.fulfill({ response, body: html.replace("/src/main.tsx", "/tests/e2e/fixtures/sftp-directory-table.tsx") });
  });
  await page.goto("/sftp-directory-table-fixture");
  await expect(page.getByRole("region", { name: "远端目录", exact: true })).toBeVisible();
}

test("the full 20k listing keeps focused DOM, scroll, selection and draft while appending and updating progress", async ({ page }) => {
  test.setTimeout(60_000);
  await openFixture(page);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.load(19_872));
  const rows = page.locator(".sftp-table tbody tr");
  await expect(rows).toHaveCount(19_872);
  const checkbox = rows.nth(100).getByRole("checkbox");
  await checkbox.check();
  await checkbox.focus();
  const before = await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.focused = document.activeElement;
    control.firstRow = document.querySelector(".sftp-table tbody tr");
    return { scrollTop: document.querySelector(".sftp-directory")!.scrollTop, formats: control.dateFormats() };
  });
  await page.evaluate(() => (window as any).__sftpDirectoryTable.append(128));
  await expect(rows).toHaveCount(20_000);
  const appended = await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    const rows = [...document.querySelectorAll<HTMLTableRowElement>(".sftp-table tbody tr")];
    return {
      allNamesPresent: rows.every((row, index) => row.cells.length === 6 && row.cells[1].textContent === control.entries[index].name),
      sameFocusedNode: control.focused === document.activeElement,
      sameFirstRow: control.firstRow === rows[0],
      scrollTop: document.querySelector(".sftp-directory")!.scrollTop,
      formats: control.dateFormats(),
    };
  });
  expect(appended.allNamesPresent).toBe(true);
  expect(appended.sameFocusedNode).toBe(true);
  expect(appended.sameFirstRow).toBe(true);
  expect(appended.scrollTop).toBe(before.scrollTop);
  expect(appended.formats - before.formats).toBe(128);
  await expect(checkbox).toBeChecked();
  await page.evaluate(() => (window as any).__sftpDirectoryTable.progress());
  await expect(page.getByRole("status", { name: "传输进度", exact: true })).toHaveText("进度 1");
  await expect(checkbox).toBeFocused();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(appended.formats);
  const draft = page.getByTestId("directory-path-draft").getByRole("textbox", { name: "路径草稿", exact: true });
  await draft.fill("/未提交路径 中文-最后尾字");
  await expect(draft).toHaveValue("/未提交路径 中文-最后尾字");
  await expect(rows).toHaveCount(20_000);
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(appended.formats);
});

test("More listing disabled transitions commit real controls through the 11799 page and final 20k page", async ({ page }, info) => {
  test.setTimeout(60_000);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openFixture(page);
  const rows = page.locator(".sftp-table tbody tr");
  const draft = page.getByTestId("directory-path-draft").getByRole("textbox", { name: "路径草稿", exact: true });
  await page.evaluate(() => (window as any).__sftpDirectoryTable.load(11_799));
  await expect(rows).toHaveCount(11_799);
  await rows.nth(100).getByRole("checkbox").check();
  await draft.fill("/真实More期间 中文-最后尾字");
  await draft.focus();
  await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.focusedBeforeListing = document.activeElement;
    control.rowBeforeListing = document.querySelector(".sftp-table tbody tr");
    control.directoryMotionEvents = [];
    for (const type of ["transitionrun", "transitionstart", "transitionend", "transitioncancel"]) {
      document.querySelector(".sftp-directory-controls")!.addEventListener(type, event => control.directoryMotionEvents.push(event.type));
    }
    document.querySelector(".sftp-directory")!.scrollTop = 5000;
  });
  async function waitForMeasurement(label: string) {
    await page.waitForFunction(label => (window as any).__sftpDirectoryTable.measurements.some((value: any) => value.label === label && value.painted), label);
  }
  async function checkControls(count: number, disabled: boolean) {
    const state = await page.evaluate(() => {
      const control = (window as any).__sftpDirectoryTable;
      const rows = [...document.querySelectorAll<HTMLTableRowElement>(".sftp-table tbody tr")];
      const isDisabled = (element: Element) => element.matches(":disabled") || element.getAttribute("aria-disabled") === "true";
      return { count: rows.length, disabled: rows.filter(row => {
        const checkbox = row.querySelector('input[type="checkbox"], [role="checkbox"]');
        return !!checkbox && isDisabled(checkbox);
      }).length, allNamesPresent: rows.every((row, index) => row.cells.length === 6 && row.cells[1].textContent === control.entries[index].name),
      scrollTop: document.querySelector(".sftp-directory")!.scrollTop,
      sameFirstRow: rows[0] === control.rowBeforeListing,
      sameFocus: document.activeElement === control.focusedBeforeListing };
    });
    expect(state.count).toBe(count);
    expect(state.disabled).toBe(disabled ? count : 0);
    expect(state.allNamesPresent).toBe(true);
    expect(state.scrollTop).toBe(5000);
    expect(state.sameFirstRow).toBe(true);
    expect(state.sameFocus).toBe(true);
    await expect(draft).toHaveValue("/真实More期间 中文-最后尾字");
    await expect(rows.nth(100).getByRole("checkbox")).toBeChecked();
  }
  const firstFormats = await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats());
  await page.evaluate(() => (window as any).__sftpDirectoryTable.beginListing("11799-disabled"));
  await waitForMeasurement("11799-disabled");
  await checkControls(11_799, true);
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(firstFormats);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.completeListing("12006-append-enabled", 207));
  await waitForMeasurement("12006-append-enabled");
  await checkControls(12_006, false);
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(firstFormats + 207);

  await page.evaluate(() => (window as any).__sftpDirectoryTable.load(19_872));
  await expect(rows).toHaveCount(19_872);
  const finalFormats = await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats());
  await page.evaluate(() => (window as any).__sftpDirectoryTable.beginListing("19872-disabled"));
  await waitForMeasurement("19872-disabled");
  await checkControls(19_872, true);
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(finalFormats);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.completeListing("20000-append-enabled", 128));
  await waitForMeasurement("20000-append-enabled");
  await checkControls(20_000, false);
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(finalFormats + 128);
  const measurements = await page.evaluate(() => (window as any).__sftpDirectoryTable.measurements);
  const transitionEvents = await page.evaluate(() => (window as any).__sftpDirectoryTable.directoryMotionEvents);
  expect(transitionEvents).toEqual([]);
  console.log("Directory More React/layout/frame measurements", JSON.stringify(measurements));
  console.log("Directory More scoped transition events", JSON.stringify(transitionEvents));
  await info.attach("directory-more-measurements", { body: JSON.stringify(measurements, null, 2), contentType: "application/json" });
});

test("directory motion follows the 999/1000 threshold while sibling and theme transitions retain their defaults", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openFixture(page);
  expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(false);
  const group = page.getByRole("group", { name: "远端目录条目", exact: true });
  const rows = group.locator("tbody tr");
  const checkbox = rows.first().getByRole("checkbox");
  const sibling = page.getByRole("button", { name: "更新进度", exact: true });
  // Compare with the current shared controls while preserving the table-only cutoff.
  await page.evaluate(() => (window as any).__sftpDirectoryTable.reference(true));
  const reference = page.getByTestId("direct-disabled-controls");
  const duration = (control: Locator) => control.evaluate(element => getComputedStyle(element).transitionDuration);
  const defaultCheckbox = await duration(reference.getByRole("checkbox"));
  const defaultButton = await duration(reference.getByRole("button"));
  expect(defaultCheckbox.split(",").every(value => parseFloat(value) > 0)).toBe(true);
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate(theme => (window as any).__sftpDirectoryTable.theme(theme), theme);
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect(page.locator("html")).not.toHaveAttribute("data-theme-changing");
    for (const count of [999, 1000, 999, 1000, 999]) {
      await page.evaluate(count => (window as any).__sftpDirectoryTable.load(count), count);
      await expect(rows).toHaveCount(count);
      if (count >= 1000) await expect(group).toHaveClass(/\bui-reduced-motion\b/);
      else await expect(group).not.toHaveClass(/\bui-reduced-motion\b/);
      await expect(checkbox).toHaveCSS("transition-duration", count >= 1000 ? "0s" : defaultCheckbox);
      await expect(sibling).toHaveCSS("transition-duration", defaultButton);
      await page.evaluate(() => document.documentElement.setAttribute("data-theme-changing", "true"));
      await expect(checkbox).toHaveCSS("transition-duration", "0s");
      await expect(sibling).toHaveCSS("transition-duration", "0s");
      await page.evaluate(() => document.documentElement.removeAttribute("data-theme-changing"));
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(checkbox).toHaveCSS("transition-duration", "0s");
  await expect(sibling).toHaveCSS("transition-duration", "0s");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(checkbox).toHaveCSS("transition-duration", defaultCheckbox);
});

test("large-directory reduced motion preserves the live controls, keyboard, mouse and inherited disabled behavior", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await openFixture(page);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.load(999));
  const group = page.getByRole("group", { name: "远端目录条目", exact: true });
  const rows = group.locator("tbody tr");
  await expect(rows).toHaveCount(999);
  const checkbox = rows.first().getByRole("checkbox");
  await checkbox.check();
  await checkbox.focus();
  await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.focusedBeforeThreshold = document.activeElement;
    control.rowBeforeThreshold = document.querySelector(".sftp-table tbody tr");
    control.append(1);
  });
  await expect(rows).toHaveCount(1000);
  await expect(group).toHaveClass(/\bui-reduced-motion\b/);
  await expect(checkbox).toBeChecked();
  await expect(checkbox).toBeFocused();
  expect(await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    return control.focusedBeforeThreshold === document.activeElement && control.rowBeforeThreshold === document.querySelector(".sftp-table tbody tr");
  })).toBe(true);
  await checkbox.press("Space");
  await expect(checkbox).not.toBeChecked();
  await checkbox.check();
  await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.patch(control.entries[1].name, { kind: "directory" });
  });
  const folder = rows.nth(1).getByRole("button");
  await folder.click();
  const enabledEvents = await page.evaluate(() => (window as any).__sftpDirectoryTable.events);
  expect(enabledEvents.map((event: any) => event.type)).toEqual(["toggle", "toggle", "toggle", "enter"]);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(true));
  await expect(checkbox).toBeDisabled();
  await expect(folder).toBeDisabled();
  await checkbox.evaluate(element => (element as HTMLElement).click());
  await folder.dispatchEvent("click");
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events)).toEqual(enabledEvents);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(false));
  await expect(checkbox).toBeEnabled();
  await expect(folder).toBeEnabled();
  await folder.focus();
  await folder.press("Enter");
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events.length)).toBe(enabledEvents.length + 1);
});

test("same-count updates of every entry primitive reach the existing table", async ({ page }) => {
  await openFixture(page);
  const row = page.locator(".sftp-table tbody tr").first();
  const originalCount = await page.locator(".sftp-table tbody tr").count();
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { size: 4096 }));
  await expect(row.locator("td").nth(3)).toHaveText("4 KiB");
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { permissions: 0o100600 }));
  await expect(row.locator("td").nth(5)).toHaveText("0600");
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { modified: 0 }));
  const date = await page.evaluate(() => new Date(0).toLocaleString("zh-CN", { hour12: false }));
  await expect(row.locator("td").nth(4)).toHaveText(date);
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { kind: "constructor" }));
  await expect(row.locator("td").nth(2)).toHaveText("未知");
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { kind: "directory" }));
  await expect(row.getByRole("button", { name: "report.dat/", exact: true })).toBeEnabled();
  await expect(row.locator("td").nth(2)).toHaveText("目录");
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("report.dat", { name: "更新\n目录" }));
  await expect(row.getByRole("button", { name: "更新\\n目录/", exact: true })).toBeEnabled();
  await expect(row.getByRole("checkbox", { name: "选择 更新\\n目录", exact: true })).toBeEnabled();
  await page.evaluate(() => (window as any).__sftpDirectoryTable.patch("更新\n目录", { size: null, modified: null, permissions: null }));
  for (const column of [3, 4, 5]) await expect(row.locator("td").nth(column)).toHaveText("未知");
  await expect(page.locator(".sftp-table tbody tr")).toHaveCount(originalCount);
});

test("unchanged row data uses the latest callbacks and keeps keyboard selection and disabled behavior", async ({ page }) => {
  await openFixture(page);
  const folder = page.getByRole("button", { name: "folder/", exact: true });
  const file = page.getByRole("checkbox", { name: "选择 report.dat", exact: true });
  await page.evaluate(() => (window as any).__sftpDirectoryTable.callbacks(2));
  await expect.poll(() => page.evaluate(() => (window as any).__sftpDirectoryTable.callbackGeneration)).toBe(2);
  await folder.focus();
  await folder.press("Enter");
  await file.focus();
  await file.press("Space");
  await expect(file).toBeChecked();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events)).toEqual([
    { type: "enter", name: "folder", generation: 2 },
    { type: "toggle", name: "report.dat", checked: true, generation: 2 },
  ]);
  await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.callbacks(3);
    control.selected(["report.dat", "report.dat"]);
  });
  await expect.poll(() => page.evaluate(() => (window as any).__sftpDirectoryTable.callbackGeneration)).toBe(3);
  await file.press("Space");
  await expect(file).not.toBeChecked();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events.at(-1))).toEqual({
    type: "toggle", name: "report.dat", checked: false, generation: 3,
  });
  await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(true));
  await expect(file).toBeDisabled();
  await expect(folder).toBeDisabled();
  const formatted = await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats());
  await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(false));
  await expect(folder).toBeEnabled();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.dateFormats())).toBe(formatted);
  await page.getByRole("button", { name: "link\\n中文 ↗", exact: true }).click();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events.at(-1))).toEqual({
    type: "enter", name: "link\n中文", generation: 3,
  });
});

test("inherited fieldset disabling matches shared controls and preserves AX, keyboard, label and pointer behavior", async ({ page }) => {
  await openFixture(page);
  const group = page.getByRole("group", { name: "远端目录条目", exact: true });
  const checkbox = group.getByRole("checkbox", { name: "选择 report.dat", exact: true });
  const folder = group.getByRole("button", { name: "folder/", exact: true });
  const directory = page.getByRole("region", { name: "远端目录", exact: true });
  const progress = page.getByRole("button", { name: "更新进度", exact: true });
  const after = page.getByRole("button", { name: "目录后操作", exact: true });
  await checkbox.check();
  await page.evaluate(() => {
    const control = (window as any).__sftpDirectoryTable;
    control.reference(true);
    control.events = [];
  });
  for (const width of [920, 480]) {
    await page.setViewportSize({ width, height: 780 });
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate(theme => (window as any).__sftpDirectoryTable.theme(theme), theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const targetTextColor = await group.evaluate(element => {
        const probe = document.createElement("span");
        probe.style.color = "var(--ui-text)";
        element.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
      await expect(group.locator(".sftp-name").first()).toHaveCSS("color", targetTextColor);
      const geometry = await group.evaluate(element => ({
        table: (() => { const box = element.querySelector("table")!.getBoundingClientRect(); return { x: box.x, y: box.y, width: box.width, height: box.height }; })(),
        columns: [...element.querySelectorAll("thead th")].map(cell => cell.getBoundingClientRect().width),
        textColor: getComputedStyle(element.querySelector(".sftp-name")!).color,
      }));
      await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(true));
      await expect(checkbox).toBeDisabled();
      await expect(folder).toBeDisabled();
      expect(await checkbox.getAttribute("disabled")).toBeNull();
      expect(await folder.getAttribute("disabled")).toBeNull();
      await expect.poll(() => page.evaluate(() => {
        const inherited = document.querySelector(".sftp-directory-controls")!;
        const direct = document.querySelector('[data-testid="direct-disabled-controls"]')!;
        const colors = (element: Element) => {
          const style = getComputedStyle(element);
          return [style.backgroundColor, style.color, style.borderColor];
        };
        return JSON.stringify(colors(inherited.querySelector('[role="checkbox"]')!)) === JSON.stringify(colors(direct.querySelector('[role="checkbox"]')!))
          && JSON.stringify(colors(inherited.querySelector(".sftp-name button")!)) === JSON.stringify(colors(direct.querySelector(".sk-btn")!));
      })).toBe(true);
      const styles = await page.evaluate(() => {
        const inherited = document.querySelector(".sftp-directory-controls")!;
        const direct = document.querySelector('[data-testid="direct-disabled-controls"]')!;
        const style = (element: Element) => {
          const value = getComputedStyle(element);
          return { background: value.backgroundColor, color: value.color, border: value.borderColor,
            shadow: value.boxShadow, cursor: value.cursor, opacity: value.opacity, padding: value.padding };
        };
        const table = inherited.querySelector("table")!.getBoundingClientRect();
        return {
          inheritedCheckbox: style(inherited.querySelector('[role="checkbox"]')!), directCheckbox: style(direct.querySelector('[role="checkbox"]')!),
          inheritedButton: style(inherited.querySelector(".sftp-name button")!), directButton: style(direct.querySelector(".sk-btn")!),
          table: { x: table.x, y: table.y, width: table.width, height: table.height },
          columns: [...inherited.querySelectorAll("thead th")].map(cell => cell.getBoundingClientRect().width),
          textColor: getComputedStyle(inherited.querySelector(".sftp-name")!).color,
        };
      });
      expect(styles.inheritedCheckbox).toEqual(styles.directCheckbox);
      expect(styles.inheritedButton).toEqual(styles.directButton);
      expect(styles.table).toEqual(geometry.table);
      expect(styles.columns).toEqual(geometry.columns);
      expect(styles.textColor).toBe(geometry.textColor);
      const ax = await group.ariaSnapshot();
      expect(ax.split("\n").find(line => line.includes('checkbox "选择 report.dat"'))).toContain("[disabled]");
      expect(ax.split("\n").find(line => line.includes('button "folder/"'))).toContain("[disabled]");

      await progress.focus();
      await progress.press("Tab");
      await expect(directory).toBeFocused();
      await directory.press("Tab");
      await expect(after).toBeFocused();
      await checkbox.evaluate(element => (element as HTMLElement).focus());
      await expect(after).toBeFocused();
      await page.keyboard.press("Space");
      for (const control of [checkbox, folder]) {
        const box = (await control.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      }
      await group.locator("tbody tr").first().locator("label").evaluate(element => (element as HTMLLabelElement).click());
      await checkbox.dispatchEvent("click");
      await folder.dispatchEvent("click");
      await expect(checkbox).toBeChecked();
      expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events)).toEqual([]);
      await page.evaluate(() => (window as any).__sftpDirectoryTable.disabled(false));
      await expect(checkbox).toBeEnabled();
      await expect(folder).toBeEnabled();
    }
  }
  await group.locator("tbody tr").first().locator("label").evaluate(element => (element as HTMLLabelElement).click());
  await expect(checkbox).not.toBeChecked();
  await progress.focus();
  await progress.press("Tab");
  await expect(directory).toBeFocused();
  await directory.press("Tab");
  await expect(checkbox).toBeFocused();
  await page.keyboard.press("Space");
  await expect(checkbox).toBeChecked();
  expect(await page.evaluate(() => (window as any).__sftpDirectoryTable.events)).toEqual([
    { type: "toggle", name: "report.dat", checked: false, generation: 1 },
    { type: "toggle", name: "report.dat", checked: true, generation: 1 },
  ]);
});

test("the existing six-column styles preserve escaping, long-name wrapping and the scrolling region", async ({ page }) => {
  await page.setViewportSize({ width: 920, height: 700 });
  await openFixture(page);
  await expect(page.locator(".sftp-table thead th")).toHaveText(["选择", "名称", "类型", "大小", "修改时间", "权限"]);
  await expect(page.locator(".sftp-table col")).toHaveCount(6);
  await expect(page.locator(".sftp-table")).toHaveCSS("table-layout", "fixed");
  await expect(page.locator(".sftp-name").last()).toHaveCSS("white-space", "pre-wrap");
  await expect(page.locator(".sftp-name").last()).toHaveCSS("overflow-wrap", "anywhere");
  await expect(page.locator(".sftp-table th").first()).toHaveCSS("padding", "8px 10px");
  const layout = await page.evaluate(() => {
    const region = document.querySelector(".sftp-directory")!;
    const lastName = document.querySelector(".sftp-table tbody tr:last-child .sftp-name")!;
    const frame = getComputedStyle(region);
    return { regionScrollable: region.scrollHeight > region.clientHeight,
      longNameHeight: lastName.getBoundingClientRect().height,
      tableFits: document.querySelector(".sftp-table")!.getBoundingClientRect().width <= region.clientWidth + 1,
      borderStyle: frame.borderTopStyle, borderWidth: frame.borderTopWidth,
      borderRadius: frame.borderRadius, themeRadius: frame.getPropertyValue("--sk-radius-lg").trim() };
  });
  expect(layout.regionScrollable).toBe(true);
  expect(layout.longNameHeight).toBeGreaterThan(50);
  expect(layout.tableFits).toBe(true);
  expect(layout.borderStyle).toBe("solid");
  expect(layout.borderWidth).toBe("1px");
  expect(layout.themeRadius).not.toBe("");
  expect(layout.borderRadius).toBe(layout.themeRadius);
  await expect(page.getByRole("checkbox", { name: "选择 link\\n中文", exact: true })).toBeVisible();
});
