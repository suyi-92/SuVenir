import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/treeview.html').replaceAll('\\','/')}?${query}`;
const tree=(page:Page)=>page.getByRole('tree',{name:'契约资源树',exact:true});
const item=(page:Page,id:string)=>tree(page).locator(`[role="treeitem"][data-tree-id="${id}"]`);
const row=(page:Page,id:string)=>item(page,id).locator('.ui-tree-row').first();
const output=(page:Page,name:string)=>page.getByLabel(name,{exact:true});
const button=(page:Page,name:string)=>page.getByRole('button',{name,exact:true});
const exp=(page:Page)=>output(page,'展开请求');
const sel=(page:Page)=>output(page,'选择请求');
async function retainedAction(page:Page,name:string){await button(page,name).evaluate(element=>(element as HTMLButtonElement).click());}
async function clickRow(page:Page,id:string){
 const target=row(page,id);await target.scrollIntoViewIfNeeded();const box=await target.boundingBox();expect(box).not.toBeNull();
 await page.mouse.click(box!.x+Math.min(box!.width-5,80),box!.y+box!.height/2);
}
async function freeze(page:Page){const now=new Date('2026-10-24T05:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);}
async function oneEntry(page:Page){await expect(tree(page).locator('[role="treeitem"][tabindex="0"]')).toHaveCount(1);await expect(tree(page)).not.toHaveAttribute('tabindex','0');}

test('nested semantics name only each label, leaves and groups expose their exact states and one Tab entry',async({page})=>{
 await page.goto(fixture());await expect(tree(page)).toHaveAccessibleName('契约资源树');
 await expect(item(page,'project')).toHaveAccessibleName('Alpha 项目');await expect(item(page,'project')).toHaveAttribute('aria-expanded','true');
 await expect(item(page,'alpha')).toHaveAccessibleName('Alpha document');await expect(item(page,'alpha')).not.toHaveAttribute('aria-expanded');
 await expect(item(page,'empty-leaf')).not.toHaveAttribute('aria-expanded');await expect(item(page,'group')).not.toHaveAttribute('aria-selected');
 await expect(item(page,'unselectable')).not.toHaveAttribute('aria-selected');await expect(item(page,'project').getByRole('group')).toHaveCount(2);
 await expect(tree(page).getByRole('treeitem',{name:'同名资源',exact:true})).toHaveCount(2);await oneEntry(page);
 await output(page,'树前字段').focus();await page.keyboard.press('Tab');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('Tab');await expect(output(page,'树后只读路径')).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(output(page,'树前字段')).toBeFocused();
 await expect(exp(page)).toHaveText('[]');await expect(sel(page)).toHaveText('[]');
});

test('keyboard browses visible nodes and hierarchy without selecting or wrapping',async({page})=>{
 await page.goto(fixture());await item(page,'project').focus();await page.keyboard.press('ArrowRight');await expect(item(page,'alpha')).toBeFocused();
 await page.keyboard.press('ArrowDown');await expect(item(page,'group')).toBeFocused();await page.keyboard.press('ArrowRight');await expect(item(page,'nested')).toBeFocused();
 await page.keyboard.press('ArrowLeft');await expect(item(page,'group')).toBeFocused();await page.keyboard.press('ArrowLeft');await expect(item(page,'group')).toHaveAttribute('aria-expanded','false');await expect(item(page,'group')).toBeFocused();
 await page.keyboard.press('ArrowLeft');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('ArrowUp');await expect(item(page,'project')).toBeFocused();
 await page.keyboard.press('End');await expect(item(page,' spaced ')).toBeFocused();await page.keyboard.press('ArrowDown');await expect(item(page,' spaced ')).toBeFocused();
 await page.keyboard.press('ArrowRight');await expect(item(page,' spaced ')).toBeFocused();await page.keyboard.press('Home');await expect(item(page,'project')).toBeFocused();
 await expect(sel(page)).toHaveText('[]');await oneEntry(page);
});

test('row and disclosure hits have independent single actions; repeated selection and nested bubbling do nothing extra',async({page})=>{
 await page.goto(fixture('collapsed'));await clickRow(page,'project');await expect(sel(page)).toHaveText('["project"]');await expect(item(page,'project')).toHaveAttribute('aria-expanded','false');
 await clickRow(page,'project');await expect(sel(page)).toHaveText('["project"]');
 await item(page,'project').locator('[data-tree-toggle]').click();await expect(exp(page)).toHaveText('[["project"]]');await expect(sel(page)).toHaveText('["project"]');await expect(item(page,'project')).toBeFocused();
 await clickRow(page,'alpha');await expect(sel(page)).toHaveText('["project","alpha"]');await expect(exp(page)).toHaveText('[["project"]]');
 await clickRow(page,'group');await expect(item(page,'group')).toHaveAttribute('aria-expanded','true');await expect(sel(page)).toHaveText('["project","alpha"]');
 await clickRow(page,'nested');await expect(sel(page)).toHaveText('["project","alpha","nested"]');
 await clickRow(page,'unselectable');await expect(item(page,'unselectable')).toBeFocused();await expect(sel(page)).toHaveText('["project","alpha","nested"]');await expect(output(page,'表单提交次数')).toHaveText('0');
});

test('Enter and Space activate once while held, suppress submit and preserve Space scrolling',async({page})=>{
 await page.goto(fixture('collapsed'));await item(page,'project').focus();await page.keyboard.down('Enter');await page.keyboard.down('Enter');await page.keyboard.up('Enter');await expect(sel(page)).toHaveText('["project"]');
 await item(page,'project').locator('[data-tree-toggle]').click();await item(page,'group').focus();
 const scroll=await page.evaluate(()=>scrollY);await page.keyboard.down('Space');await page.keyboard.down('Space');await page.keyboard.down('Space');await page.keyboard.up('Space');
 await expect(item(page,'group')).toHaveAttribute('aria-expanded','true');await expect(exp(page)).toHaveText('[["project"],["project","group"]]');expect(await page.evaluate(()=>scrollY)).toBe(scroll);
 await page.keyboard.press('Space');await expect(item(page,'group')).toHaveAttribute('aria-expanded','false');await expect(output(page,'表单提交次数')).toHaveText('0');
});

test('rejected controlled expansion and selection never optimistically change visible or ARIA state',async({page})=>{
 await page.goto(fixture('collapsed&reject-expand&reject-select'));await item(page,'project').focus();await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');
 await expect(item(page,'project')).toHaveAttribute('aria-expanded','false');await expect(item(page,'alpha')).toHaveCount(0);await expect(item(page,'project')).toBeFocused();
 await page.keyboard.press('Enter');await expect(item(page,'project')).toHaveAttribute('aria-selected','false');await expect(output(page,'父级选择')).toHaveText('null');await expect(sel(page)).toHaveText('["project"]');
 await expect(exp(page)).toHaveText('[["project"],["project"]]');
});

test('delayed controlled acceptance first stays on the branch then permits child navigation and selection',async({page})=>{
 await freeze(page);await page.goto(fixture('collapsed&delay-expand&delay-select'));await item(page,'project').focus();await page.keyboard.press('ArrowRight');
 await expect(item(page,'project')).toHaveAttribute('aria-expanded','false');await expect(item(page,'project')).toBeFocused();await page.clock.runFor(120);
 await expect(item(page,'project')).toHaveAttribute('aria-expanded','true');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('ArrowRight');await expect(item(page,'alpha')).toBeFocused();
 await page.keyboard.press('Enter');await expect(item(page,'alpha')).toHaveAttribute('aria-selected','false');await page.clock.runFor(120);await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');await expect(item(page,'alpha')).toBeFocused();
});

test('expansion requests deduplicate valid branches and preserve descendant expansion memory',async({page})=>{
 await page.goto(fixture('expanded=project,project,group,alpha,unknown'));await expect(exp(page)).toHaveText('[]');
 await item(page,'project').focus();await page.keyboard.press('ArrowLeft');await expect(exp(page)).toHaveText('[["group"]]');await expect(item(page,'group')).toHaveCount(0);
 await page.keyboard.press('ArrowRight');await expect(item(page,'group')).toHaveAttribute('aria-expanded','true');await expect(item(page,'nested')).toBeVisible();
 expect(JSON.parse((await output(page,'父级展开').textContent())!).sort()).toEqual(['group','project']);
});

test('disabled inheritance is discoverable but cannot mutate; external values still project',async({page})=>{
 await page.goto(fixture());await expect(item(page,'locked')).toHaveAttribute('aria-disabled','true');await expect(item(page,'locked-child')).toHaveAttribute('aria-disabled','true');await expect(item(page,'locked-leaf')).toHaveAttribute('aria-disabled','true');
 await item(page,'locked').focus();await page.keyboard.press('ArrowRight');await expect(item(page,'locked-child')).toBeFocused();await page.keyboard.press('ArrowRight');await expect(item(page,'locked-leaf')).toBeFocused();
 await page.keyboard.press('Enter');await page.keyboard.press('Space');await clickRow(page,'locked-child');await page.keyboard.press('ArrowLeft');await expect(item(page,'locked-child')).toHaveAttribute('aria-expanded','true');
 await expect(exp(page)).toHaveText('[]');await expect(sel(page)).toHaveText('[]');
 await button(page,'外部选择禁用后代').click();await expect(item(page,'locked-child')).toHaveAttribute('aria-selected','true');await button(page,'外部收起全部').click();
 await item(page,'locked').focus();await page.keyboard.press('ArrowRight');await expect(item(page,'locked')).toHaveAttribute('aria-expanded','false');await expect(exp(page)).toHaveText('[]');
});

test('all-disabled data retains one content entry and allows sequential navigation',async({page})=>{
 await page.goto(fixture('all-disabled'));await expect(tree(page)).toBeVisible();await oneEntry(page);await item(page,'project').focus();await page.keyboard.press('ArrowDown');await expect(item(page,'alpha')).toBeFocused();
 await page.keyboard.press('Enter');await page.keyboard.press('ArrowLeft');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('ArrowLeft');await expect(exp(page)).toHaveText('[]');await expect(sel(page)).toHaveText('[]');
});

test('external selected updates, hidden selections and unavailable values never trigger business callbacks or expand ancestors',async({page})=>{
 await page.goto(fixture());await button(page,'外部选择子项').click();await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');await expect(item(page,'alpha')).toHaveAttribute('tabindex','0');
 await item(page,'beta').focus();await retainedAction(page,'外部清除选择');await expect(item(page,'beta')).toBeFocused();await retainedAction(page,'外部选择子项');await expect(item(page,'beta')).toBeFocused();await oneEntry(page);
 await button(page,'外部收起全部').click();await expect(output(page,'父级选择')).toHaveText('"alpha"');await expect(item(page,'alpha')).toHaveCount(0);await expect(item(page,'project')).toHaveAttribute('tabindex','0');
 await button(page,'外部选择子项').click();await expect(item(page,'project')).toHaveAttribute('aria-expanded','false');await button(page,'外部展开全部').click();await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');
 await button(page,'不可选择子项').click();await expect(item(page,'alpha')).not.toHaveAttribute('aria-selected');await expect(tree(page).locator('[aria-selected="true"]')).toHaveCount(0);
 await button(page,'外部选择无效').click();await expect(tree(page).locator('[aria-selected="true"]')).toHaveCount(0);await button(page,'外部清除选择').click();await expect(output(page,'父级选择')).toHaveText('null');
 await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
});

test('an accepted selection becoming disabled stays selected and does not clear the parent value',async({page})=>{
 await page.goto(fixture('selected=alpha'));await button(page,'禁用子项').click();await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');await expect(item(page,'alpha')).toHaveAttribute('aria-disabled','true');
 await clickRow(page,'alpha');await expect(item(page,'alpha')).toBeFocused();await page.keyboard.press('Enter');await expect(output(page,'父级选择')).toHaveText('"alpha"');await expect(sel(page)).toHaveText('[]');
});

test('focus falls back to nearest visible ancestor only when the tree owns focus during collapse',async({page})=>{
 await page.goto(fixture());await item(page,'nested').focus();await retainedAction(page,'外部收起全部');await expect(item(page,'project')).toBeFocused();
 await button(page,'外部展开全部').click();await item(page,'nested').focus();await button(page,'外部收起全部').click();await expect(button(page,'外部收起全部')).toBeFocused();await expect(item(page,'project')).toHaveAttribute('tabindex','0');
});

test('deletion uses ancestor then next surviving original node while reordering and reparenting preserve stable focused ID',async({page})=>{
 await page.goto(fixture());await item(page,'alpha').focus();await retainedAction(page,'重排数据');await expect(item(page,'alpha')).toBeFocused();
 await retainedAction(page,'移动子项');await expect(item(page,'alpha')).toBeFocused();await expect(item(page,'alpha')).toHaveAttribute('aria-disabled','true');
 await retainedAction(page,'删除子项');await expect(item(page,'locked')).toBeFocused();
 await button(page,'恢复数据').click();await item(page,'nested').focus();await retainedAction(page,'删除首根');await expect(item(page,'locked')).toBeFocused();
 await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
});

test('a node moved under a closed parent returns focus to its current visible ancestor',async({page})=>{
 await page.goto(fixture('expanded=project,group'));await item(page,'alpha').focus();await retainedAction(page,'移动子项');
 await expect(item(page,'alpha')).toHaveCount(0);await expect(item(page,'locked')).toBeFocused();await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
});

test('the previous surviving item is used when a deleted last node has no visible ancestor or successor',async({page})=>{
 await page.goto(fixture());await item(page,' spaced ').focus();
 await retainedAction(page,'删除末项');await expect(item(page,'long')).toBeFocused();await retainedAction(page,'仅保留一项');
 // No previous ID survives, so the replacement's first entry is used.
 await expect(item(page,'only')).toBeFocused();await retainedAction(page,'清空数据');await expect(page.getByRole('group',{name:'契约资源树',exact:true})).toBeFocused();
});

test('empty trees have a named described entry; in-tree clearing and restoration transfer focus',async({page})=>{
 await page.goto(fixture('empty'));const empty=page.getByRole('group',{name:'契约资源树',exact:true});await expect(empty).toHaveAttribute('tabindex','0');await expect(empty).toHaveAccessibleDescription('暂无测试资源');await expect(page.getByRole('treeitem')).toHaveCount(0);
 await empty.focus();await retainedAction(page,'恢复数据');await expect(item(page,'project')).toBeFocused();await retainedAction(page,'清空数据');await expect(empty).toBeFocused();await retainedAction(page,'恢复数据');await expect(item(page,'project')).toBeFocused();
 await button(page,'清空数据').click();await expect(button(page,'清空数据')).toBeFocused();await button(page,'恢复数据').click();await expect(button(page,'恢复数据')).toBeFocused();await oneEntry(page);
});

test('external fields or Dialog that receive focus before a delayed removal are never pulled back',async({page})=>{
 await freeze(page);await page.goto(fixture());await item(page,'nested').focus();await retainedAction(page,'延迟清空数据');await output(page,'树外字段').focus();await page.clock.runFor(150);
 await expect(output(page,'树外字段')).toBeFocused();await expect(page.getByRole('group',{name:'契约资源树',exact:true})).not.toBeFocused();
 await button(page,'恢复数据').click();await item(page,'nested').focus();await retainedAction(page,'延迟外部收起');await output(page,'树后只读路径').focus();await page.clock.runFor(150);await expect(output(page,'树后只读路径')).toBeFocused();
 await button(page,'外部展开全部').click();await item(page,'nested').focus();await retainedAction(page,'延迟清空数据');await button(page,'打开独立外层弹窗').click();const externalDialog=page.getByRole('dialog',{name:'独立外层弹窗',exact:true});await expect(externalDialog).toBeFocused();await page.clock.runFor(150);await expect(externalDialog).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog',{name:'独立外层弹窗',exact:true})).toHaveCount(0);await page.clock.runFor(1500);await expect(button(page,'打开独立外层弹窗')).toBeFocused();
});

test('invalid IDs including collapsed descendants show a recoverable named state and bounded diagnostics',async({page})=>{
 const messages:string[]=[],errors:string[]=[];page.on('console',message=>{if(['warning','error'].includes(message.type())&&message.text().includes('TreeView'))messages.push(message.text());});page.on('pageerror',error=>errors.push(error.message));
 await page.goto(fixture());await button(page,'设置隐藏重复 ID').click();const invalid=page.getByRole('group',{name:'契约资源树',exact:true});await expect(invalid).toBeVisible();await expect(invalid).toHaveAccessibleDescription(/树数据无效/);await expect(page.getByRole('treeitem')).toHaveCount(0);
 const count=messages.length;expect(count).toBeGreaterThan(0);await button(page,'普通重渲染 0').click();await expect(button(page,'普通重渲染 1')).toBeVisible();expect(messages).toHaveLength(count);
 await invalid.focus();await page.keyboard.press('Enter');await page.keyboard.press('ArrowRight');await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
 await button(page,'设置空 ID').click();await expect(invalid).toHaveAccessibleDescription(/树数据无效/);await button(page,'恢复数据').click();await expect(tree(page)).toBeVisible();expect(errors).toEqual([]);
});

test('frozen input stays unchanged and two instances isolate DOM ID and label references',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture('second'));
 const before=await output(page,'不可变输入').textContent();await item(page,'project').focus();await page.keyboard.press('ArrowLeft');await page.keyboard.press('ArrowRight');await clickRow(page,'alpha');await button(page,'普通重渲染 0').click();
 await expect(output(page,'不可变输入')).toHaveText(before!);const ids=await page.locator('[id]').evaluateAll(nodes=>nodes.map(node=>node.id));expect(new Set(ids).size).toBe(ids.length);
 for(const name of ['契约资源树','第二资源树']){const target=page.getByRole('tree',{name,exact:true});await expect(target.getByRole('treeitem',{name:'Alpha 项目',exact:true})).toHaveCount(1);}
 expect(errors).toEqual([]);await clickRow(page,' spaced ');await expect(output(page,'父级选择')).toHaveText('" spaced "');
});

test('visible label prefix uses a short case-insensitive buffer and repeated letters cycle without selection',async({page})=>{
 await freeze(page);await page.goto(fixture());await item(page,'project').focus();await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();
 await page.keyboard.press('b');await expect(item(page,'beta')).toBeFocused();await page.keyboard.press('b');await expect(item(page,'bravo')).toBeFocused();
 await page.clock.runFor(1100);await page.keyboard.press('A');await expect(item(page,'project')).toBeFocused();await page.clock.runFor(1100);await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();await page.keyboard.press('r');await expect(item(page,'bravo')).toBeFocused();
 await page.keyboard.press('z');await expect(item(page,'bravo')).toBeFocused();await page.clock.runFor(1100);await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();
 await page.clock.runFor(1100);await item(page,'project').focus();await item(page,'project').dispatchEvent('keydown',{key:'😀'});await expect(item(page,'emoji-a')).toBeFocused();await item(page,'emoji-a').dispatchEvent('keydown',{key:'😀'});await expect(item(page,'emoji-b')).toBeFocused();
 await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
});

test('prefix lookup ignores composing, IME markers, dead keys and modifiers and clears on blur, replacement and unmount',async({page})=>{
 await freeze(page);await page.goto(fixture());await item(page,'project').focus();
 await item(page,'project').dispatchEvent('compositionstart',{data:''});await item(page,'project').dispatchEvent('keydown',{key:'b'});await expect(item(page,'project')).toBeFocused();await item(page,'project').dispatchEvent('compositionend',{data:'中'});
 for(const init of [{key:'b',isComposing:true},{key:'b',keyCode:229},{key:'Dead'},{key:'Process'},{key:'b',ctrlKey:true},{key:'b',metaKey:true},{key:'b',altKey:true},{key:'ArrowDown',ctrlKey:true}])await item(page,'project').dispatchEvent('keydown',init);
 await expect(item(page,'project')).toBeFocused();await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();await output(page,'树外字段').focus();await item(page,'project').focus();await page.keyboard.press('r');await expect(item(page,'project')).toBeFocused();
 await page.clock.runFor(1100);await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();await retainedAction(page,'替换相同数据');await page.keyboard.press('r');await expect(item(page,'nested')).toBeFocused();
 await retainedAction(page,'切换树挂载');await expect(tree(page)).toHaveCount(0);await retainedAction(page,'切换树挂载');await item(page,'project').focus();await page.keyboard.press('r');await expect(item(page,'project')).toBeFocused();
 await expect(sel(page)).toHaveText('[]');await expect(exp(page)).toHaveText('[]');
});

test('Dialog receives Escape from the tree and returns focus without delayed tree stealing',async({page})=>{
 await freeze(page);await page.goto(fixture('dialog'));const trigger=button(page,'打开树弹窗');await trigger.click();const dialog=page.getByRole('dialog',{name:'树外围弹窗',exact:true});
 await item(page,'project').focus();await page.keyboard.press('Tab');await expect(output(page,'树后只读路径')).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(item(page,'project')).toBeFocused();await page.keyboard.press('b');await expect(item(page,'nested')).toBeFocused();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.clock.runFor(1500);await expect(trigger).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

for(const theme of ['light','dark'])test(`visible tree rows keep one 2px gap across nested and sibling boundaries / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('selected=alpha'));
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 const expectRowGaps=async()=>{
  const gaps=await tree(page).locator('.ui-tree-row').evaluateAll(rows=>rows.slice(1).map((row,index)=>({
   pair:[rows[index].parentElement!.getAttribute('data-tree-id'),row.parentElement!.getAttribute('data-tree-id')],
   gap:row.getBoundingClientRect().top-rows[index].getBoundingClientRect().bottom,
  })));
  expect(gaps.length).toBeGreaterThan(10);
  for(const {pair,gap} of gaps)expect(gap,`${pair.join(' → ')} must have exactly one visible row gap`).toBeCloseTo(2,5);
  return gaps;
 };
 const expanded=await expectRowGaps();
 expect(expanded.map(({pair})=>pair)).toEqual(expect.arrayContaining([
  ['project','alpha'],['alpha','group'],['group','nested'],['nested','locked'],['locked-child','locked-leaf'],['locked-leaf','beta'],
 ]));
 await row(page,'group').hover();
 const adjacent=await tree(page).evaluate(element=>{
  const selected=element.querySelector('[data-tree-id="alpha"]>.ui-tree-row')!,hovered=element.querySelector('[data-tree-id="group"]>.ui-tree-row')!;
  const before=selected.getBoundingClientRect(),after=hovered.getBoundingClientRect();
  return {selected:getComputedStyle(selected).backgroundColor,hovered:getComputedStyle(hovered).backgroundColor,
   gapHitsRow:Boolean(document.elementFromPoint(Math.max(before.left,after.left)+80,(before.bottom+after.top)/2)?.closest('.ui-tree-row'))};
 });
 expect(adjacent.selected).not.toBe('rgba(0, 0, 0, 0)');expect(adjacent.hovered).not.toBe('rgba(0, 0, 0, 0)');expect(adjacent.gapHitsRow).toBe(false);
 await item(page,'group').focus();await page.keyboard.press('ArrowLeft');await expect(item(page,'nested')).toHaveCount(0);await expectRowGaps();
 await page.keyboard.press('ArrowRight');await expect(item(page,'nested')).toBeVisible();await expectRowGaps();
 await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');await expect(sel(page)).toHaveText('[]');await oneEntry(page);
});

for(const theme of ['light','dark'])test(`narrow ${theme} tree contains long labels and separates focus from selection`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.setViewportSize({width:960,height:680});await page.goto(fixture('narrow&selected=alpha'));
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await item(page,'beta').focus();await expect(item(page,'alpha')).toHaveAttribute('aria-selected','true');await expect(item(page,'beta')).toHaveAttribute('aria-selected','false');
 const styles=await tree(page).evaluate(element=>{
  const selected=element.querySelector('[data-tree-id="alpha"] .ui-tree-row')!,focused=element.querySelector('[data-tree-id="beta"] .ui-tree-row')!;
  return {selected:getComputedStyle(selected).backgroundColor,focused:getComputedStyle(focused).backgroundColor,outline:getComputedStyle(focused).outlineStyle};
 });expect(styles.selected).not.toBe(styles.focused);expect(styles.outline).not.toBe('none');
 await item(page,'long').focus();await expect(item(page,'long')).toBeFocused();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await oneEntry(page);
});
