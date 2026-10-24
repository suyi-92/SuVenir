import assert from 'node:assert/strict';

// This suite is unconditional for a current-source tgz. Missing exports/types/CSS
// fail its physical install/build or these checks rather than skipping a fixture.
export async function checkRound8Consumer(page) {
  const sample = page.getByTestId('package-round8');
  const tree = sample.getByRole('tree', {name: '包内合成资源树', exact: true});
  const item = name => tree.getByRole('treeitem', {name, exact: true});
  const workspace = item('包内工作区');
  const selected = sample.getByLabel('包内树预览选择', {exact: true});
  const expands = sample.getByLabel('包内树展开请求', {exact: true});
  const selects = sample.getByLabel('包内树选择请求', {exact: true});
  const focused = async locator => {
    await page.waitForFunction(element => document.activeElement === element, await locator.elementHandle());
  };
  const oneEntry = async () => assert.equal(await tree.locator('[role="treeitem"][tabindex="0"]').count(), 1);
  await sample.getByRole('button', {name: '重置包内树', exact: true}).click();
  assert.equal(await expands.innerText(), '[]'); assert.equal(await selects.innerText(), '[]');
  assert.equal(await tree.getAttribute('aria-activedescendant'), null);
  assert.ok(await tree.evaluate(element => getComputedStyle(element).getPropertyValue('--ui-control').trim()));
  // A physically shipped stylesheet must lay out the tree's own row and give
  // accepted selection a different surface from the default row.
  assert.equal(await workspace.locator(':scope > .ui-tree-row').evaluate(element => getComputedStyle(element).display), 'flex');
  assert.equal(await workspace.getAttribute('aria-expanded'), 'false');
  assert.equal(await workspace.getAttribute('aria-selected'), 'false');
  assert.equal(await item('包内同名资源').count(), 2);
  await oneEntry();

  await sample.getByRole('button', {name: '包内树前入口', exact: true}).focus();
  await page.keyboard.press('Tab'); await focused(workspace);
  await page.keyboard.press('ArrowDown'); await focused(item('包内禁用分支'));
  assert.equal(await selects.innerText(), '[]'); assert.equal(await selected.innerText(), '未选择');
  await page.keyboard.press('Home'); await focused(workspace);
  await sample.getByRole('checkbox', {name: '拒绝包内树展开', exact: true}).click();
  await workspace.focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await workspace.getAttribute('aria-expanded'), 'false');
  assert.equal(await item('包内资源 A').count(), 0); await focused(workspace);
  assert.deepEqual(JSON.parse(await expands.innerText()), [['locked', 'workspace']]);
  await sample.getByRole('checkbox', {name: '拒绝包内树展开', exact: true}).click();
  await workspace.focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await workspace.getAttribute('aria-expanded'), 'true'); await focused(workspace);
  await page.keyboard.press('ArrowRight'); await focused(item('包内资源 A'));
  assert.equal(await item('包内空 children 叶节点').getAttribute('aria-expanded'), null);
  assert.equal(await item('包内不可选分组').getAttribute('aria-selected'), null);
  assert.equal(await selects.innerText(), '[]');

  await sample.getByRole('checkbox', {name: '拒绝包内树选择', exact: true}).click();
  await item('包内资源 A').getByText('包内资源 A', {exact: true}).click();
  assert.equal(await item('包内资源 A').getAttribute('aria-selected'), 'false');
  assert.equal(await selected.innerText(), '未选择'); assert.deepEqual(JSON.parse(await selects.innerText()), ['alpha']);
  await sample.getByRole('checkbox', {name: '拒绝包内树选择', exact: true}).click();
  await item('包内资源 A').focus(); await page.keyboard.press('Enter');
  assert.equal(await item('包内资源 A').getAttribute('aria-selected'), 'true');
  assert.notEqual(await item('包内资源 A').locator(':scope > .ui-tree-row').evaluate(element => getComputedStyle(element).backgroundColor),
    await workspace.locator(':scope > .ui-tree-row').evaluate(element => getComputedStyle(element).backgroundColor));
  assert.equal(await selected.innerText(), 'alpha');
  const raw = String.raw` \\合成服务器\共享 目录\O'Brien "资源 A".txt `;
  const path = sample.getByRole('textbox', {name: '包内树只读路径', exact: true});
  assert.equal(await path.inputValue(), raw); assert.equal(await path.getAttribute('readonly'), '');
  const beforeRepeat = await selects.innerText();
  await item('包内资源 A').getByText('包内资源 A', {exact: true}).click();
  assert.equal(await selects.innerText(), beforeRepeat, 'Selecting the accepted item again is not a request');
  await page.keyboard.press('ArrowDown'); await focused(item('包内不可选分组'));
  assert.equal(await selected.innerText(), 'alpha', 'Focus navigation does not change preview');
  await page.keyboard.press('Space');
  assert.equal(await item('包内不可选分组').getAttribute('aria-expanded'), 'true');
  assert.equal(await selects.innerText(), beforeRepeat);
  await page.keyboard.press('ArrowRight'); await focused(item('包内资源 B'));
  await page.keyboard.press('Space'); assert.equal(await selected.innerText(), 'beta');
  const beforeDisabled = {expand: await expands.innerText(), select: await selects.innerText()};
  const locked = item('包内禁用分支'), child = item('包内继承禁用后代');
  assert.equal(await locked.getAttribute('aria-disabled'), 'true');
  assert.equal(await child.getAttribute('aria-disabled'), 'true');
  await locked.focus(); await page.keyboard.press('ArrowRight'); await focused(child);
  await page.keyboard.press('Enter'); await page.keyboard.press('Space'); await page.keyboard.press('ArrowLeft');
  await focused(locked); await page.keyboard.press('ArrowLeft');
  assert.equal(await locked.getAttribute('aria-expanded'), 'true');
  assert.equal(await expands.innerText(), beforeDisabled.expand); assert.equal(await selects.innerText(), beforeDisabled.select);
  await oneEntry();

  await sample.getByRole('button', {name: '外部选择包内树 B', exact: true}).click();
  assert.equal(await selected.innerText(), 'beta');
  await sample.getByRole('button', {name: '外部收起包内树', exact: true}).click();
  assert.equal(await item('包内资源 B').count(), 0); assert.equal(await selected.innerText(), 'beta');
  assert.equal(await expands.innerText(), beforeDisabled.expand); assert.equal(await selects.innerText(), beforeDisabled.select);
  // The hidden accepted selection chooses its visible ancestor for the next Tab entry.
  await sample.getByRole('button', {name: '包内树前入口', exact: true}).focus();
  await page.keyboard.press('Tab'); await focused(workspace);
  await page.keyboard.press('Tab');
  await focused(sample.getByRole('separator', {name: '包内树主栏', exact: true}));
  await page.keyboard.press('Tab'); await focused(path);
  assert.equal(await path.inputValue(), String.raw`C:\合成资源\连续EnglishPathWithoutBreak0123456789.txt`);

  await sample.getByRole('button', {name: '外部选择包内树 B', exact: true}).click();
  const mountedTree = await tree.elementHandle(), mountedPath = await path.elementHandle();
  const separator = sample.getByRole('separator', {name: '包内树主栏', exact: true});
  await separator.focus(); await page.keyboard.press('ArrowRight');
  assert.equal(await separator.getAttribute('aria-valuenow'), '49');
  await sample.getByRole('checkbox', {name: '包内树窄容器', exact: true}).click();
  assert.equal(await mountedTree.evaluate(element => element.isConnected), true);
  assert.equal(await mountedPath.evaluate(element => element.isConnected), true);
  assert.equal(await item('包内资源 B').getAttribute('aria-selected'), 'true');
  assert.equal(await selected.innerText(), 'beta'); await oneEntry();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth), true);
  await sample.getByRole('button', {name: '重置包内树', exact: true}).click();
  return {checks: 'TreeView/TreeViewProps/TreeViewNode required public tgz imports, immutable nodes and actual CSS; controlled expansion/selection acceptance and rejection; single Tab entry/arrow hierarchy/manual selection/default group action; inherited disabled discovery without activation; same-name IDs/empty children/own accessible labels; accepted-only readOnly literal-path preview/hidden selected descendant; ResizablePanels keyboard resize and narrow persistent slots; light and dark themes'};
}
