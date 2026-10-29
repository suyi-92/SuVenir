import assert from 'node:assert/strict';

// No export probes or conditional skips: the installed archive must compile the
// typed fixture and ship working public JS, CSS and documentation before this runs.
export async function checkRound9Consumer(page, {compactLogCapabilities = false, logToolbarCapabilities = false} = {}) {
  const sample = page.getByTestId('package-round9');
  await sample.getByRole('button', {name: '重置包内任务日志', exact: true}).click();
  const list = sample.getByRole('list', {name: '包内任务快照', exact: true});
  const row = status => list.getByRole('listitem', {name: `包内任务 ${status}`, exact: true});
  const taskRequests = sample.getByLabel('包内任务请求', {exact: true});
  const followRequests = sample.getByLabel('包内日志跟随请求', {exact: true});
  const focused = async locator => page.waitForFunction(element => document.activeElement === element, await locator.elementHandle());
  assert.equal(await list.getByRole('listitem').count(), 5);
  assert.equal(await list.getAttribute('aria-live'), null); assert.equal(await list.getAttribute('aria-busy'), null);
  assert.equal(await row('running').getByText('进行中', {exact: true}).count(), 1);
  assert.equal(await row('running').getByRole('progressbar').getAttribute('aria-valuenow'), '100');
  assert.equal(await row('queued').getByRole('progressbar').getAttribute('aria-valuenow'), null);
  assert.equal(await row('succeeded').getByRole('progressbar').count(), 0);
  assert.equal(await row('failed').getByRole('progressbar').count(), 0);
  assert.equal(await row('cancelled').getByRole('progressbar').count(), 0);
  for (const status of ['queued', 'running']) {
    assert.equal(await row(status).getByRole('button', {name: '取消', exact: true}).count(), 1);
    assert.equal(await row(status).getByRole('button', {name: '重试', exact: true}).count(), 0);
  }
  for (const status of ['failed', 'cancelled']) {
    assert.equal(await row(status).getByRole('button', {name: '重试', exact: true}).count(), 1);
    assert.equal(await row(status).getByRole('button', {name: '取消', exact: true}).count(), 0);
  }
  assert.equal(await row('succeeded').getByRole('button').count(), 1);
  const retry = row('failed').getByRole('button', {name: '重试', exact: true});
  await retry.click(); await focused(retry);
  assert.deepEqual(JSON.parse(await taskRequests.innerText()), [['failed', 'retry']]);
  assert.match(await row('failed').innerText(), /包内持久任务错误/);
  assert.equal(await retry.isDisabled(), false, 'Rejected request leaves retry available');
  await retry.focus(); await page.keyboard.press('Enter');
  assert.deepEqual(JSON.parse(await taskRequests.innerText()), [['failed', 'retry'], ['failed', 'retry']]);
  await sample.getByRole('checkbox', {name: '拒绝包内任务请求', exact: true}).click();
  const cancel = row('running').getByRole('button', {name: '取消', exact: true});
  await cancel.click(); assert.equal(await cancel.isDisabled(), true); await focused(row('running'));
  const view = row('running').getByRole('button', {name: '查看日志', exact: true});
  assert.equal(await view.isDisabled(), false); await view.click();
  assert.deepEqual(JSON.parse(await taskRequests.innerText()).slice(-2), [['running', 'cancel'], ['running', 'view']]);
  assert.equal(await list.locator('[role="alert"], [aria-live="polite"]').count(), 0);
  assert.equal(await list.evaluate(element => getComputedStyle(element).display), 'flex', 'TaskList layout must come from shipped CSS');

  const log = sample.getByRole('region', {name: '包内日志正文', exact: true});
  await log.scrollIntoViewIfNeeded();
  if (compactLogCapabilities) {
    assert.equal(await sample.locator('.ui-log-view').getAttribute('data-log-density'), 'compact', 'The exact new archive compiles and renders density=compact');
    assert.equal(await log.evaluate(element => getComputedStyle(element).height), '320px');
    const appearance = await log.locator('.ui-log-entry').last().evaluate(element => {
      const style = getComputedStyle(element), metadata = element.querySelector('.ui-log-metadata'), message = element.querySelector('.ui-log-message');
      const rowBox = element.getBoundingClientRect(), metaBox = metadata.getBoundingClientRect(), messageBox = message.getBoundingClientRect(), messageStyle = getComputedStyle(message);
      return {border: style.borderBottomWidth, sameRow: Math.abs(metaBox.top - messageBox.top), extraHeight: rowBox.height - Math.max(metaBox.height, messageBox.height), lineHeight: parseFloat(messageStyle.lineHeight), font: messageStyle.fontFamily, overflow: element.scrollWidth > element.clientWidth || message.scrollWidth > message.clientWidth};
    });
    assert.equal(appearance.border, '0px', 'Compact records have no per-entry separator');
    assert.ok(appearance.sameRow <= 3, 'Compact timestamp/level and message share one row');
    assert.ok(appearance.extraHeight <= 8 && appearance.lineHeight <= 24, 'Compact records keep tight row spacing while allowing multiline messages');
    assert.equal(appearance.overflow, false, 'Compact metadata and messages fit the local reading width');
    assert.equal(await log.evaluate(element => element.scrollWidth > element.clientWidth), false);
    assert.match(appearance.font, /monospace/i);
  }
  const position = () => log.evaluate(element => ({top: element.scrollTop, bottom: element.scrollHeight - element.clientHeight, height: element.clientHeight}));
  const atBottom = async () => {
    await page.waitForFunction(element => Math.abs(element.scrollHeight - element.clientHeight - element.scrollTop) <= 4, await log.elementHandle());
  };
  await atBottom();
  if (logToolbarCapabilities) {
    const action = sample.getByRole('button', {name: '请求包内日志导出', exact: true});
    const pause = sample.getByRole('button', {name: '暂停跟随', exact: true});
    assert.equal(await sample.locator('.ui-log-actions').getByRole('button').count(), 2);
    assert.equal(await pause.getAttribute('data-icon-only'), 'true'); assert.equal(await pause.innerText(), '');
    assert.equal(await action.getAttribute('data-icon-only'), 'true'); await action.click();
    assert.equal(await sample.getByLabel('包内日志动作请求', {exact: true}).innerText(), '1');
    assert.deepEqual(JSON.parse(await followRequests.innerText()), [], 'Caller action must not request a follow change');
  }
  assert.equal(await log.getAttribute('tabindex'), '0'); assert.equal(await log.getAttribute('aria-live'), null);
  assert.equal(await log.locator('script').count(), 0);
  assert.match(await log.innerText(), /<script>window\.__monoLogExecuted = true<\/script>/);
  assert.equal(await page.evaluate(() => window.__monoLogExecuted), undefined);
  assert.equal(await log.evaluate(element => getComputedStyle(element).overflowY), 'auto');
  assert.equal(await log.evaluate(element => getComputedStyle(element).overflowAnchor), 'none');
  assert.deepEqual(JSON.parse(await followRequests.innerText()), []);
  await sample.getByRole('button', {name: '追加包内日志', exact: true}).click(); await atBottom();
  assert.match(await log.innerText(), /追加包内日志 60/);
  await log.focus(); await page.keyboard.press('Home');
  await page.waitForFunction(element => element.scrollTop === 0, await log.elementHandle());
  await page.waitForFunction(element => element.textContent === '[false]', await followRequests.elementHandle());
  assert.deepEqual(JSON.parse(await followRequests.innerText()), [false]);
  const paused = await position();
  await sample.getByRole('button', {name: '追加包内日志', exact: true}).click();
  assert.equal((await position()).top, paused.top, 'Rejected follow=false still protects historical reading');
  assert.deepEqual(JSON.parse(await followRequests.innerText()), [false]);
  const latest = sample.getByRole('button', {name: '回到最新', exact: true});
  assert.equal(await latest.innerText(), logToolbarCapabilities ? '' : '回到最新');
  const latestNode = await latest.elementHandle(); assert.ok(latestNode);
  await latest.click(); await atBottom();
  const resumed = sample.getByRole('button', {name: '暂停跟随', exact: true});
  await focused(resumed);
  assert.equal(await resumed.evaluate((element, original) => element === original, latestNode), true, 'Resume keeps the same button node despite its accessible name changing');
  assert.equal(await latestNode.evaluate(element => element.isConnected && document.activeElement === element), true);
  await latestNode.dispose();
  await sample.getByRole('button', {name: '外部暂停包内日志', exact: true}).click();
  await log.focus(); await page.keyboard.press('Home');
  await page.waitForFunction(element => element.scrollTop === 0, await log.elementHandle());
  await sample.getByRole('button', {name: '回到最新', exact: true}).click();
  assert.equal((await position()).top, 0, 'Rejected follow=true cannot scroll early');
  assert.deepEqual(JSON.parse(await followRequests.innerText()), [false, true]);
  await sample.getByRole('button', {name: '外部恢复包内日志', exact: true}).click(); await atBottom();
  await sample.getByRole('checkbox', {name: '包内任务日志窄容器', exact: true}).click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await sample.getByRole('button', {name: '重置包内任务日志', exact: true}).click();
  return {checks: 'Required public TaskList/LogView and Props/TaskStatus/TaskAction/TaskListItem/LogEntry physical tgz imports and CSS; frozen five-state snapshots, 100% remains running, terminal unknown progress stopped, allowed-action intersection, persistent error and rejected retry, accepted pending cancel with usable view/focus fallback; literal multiline HTML/escape log text without execution, named non-live local reading region, actual appended content, keyboard historical reading, rejected false read hold, same-true return to latest, rejected true recovery and explicit external resume, narrow ResizablePanels and both themes'};
}
