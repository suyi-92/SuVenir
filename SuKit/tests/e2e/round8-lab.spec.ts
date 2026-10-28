import {expect,test,type Page} from '@playwright/test';

const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
const example=(page:Page)=>page.getByTestId('tree-examples');
const tree=(page:Page)=>example(page).getByRole('tree',{name:'合成资源树',exact:true});
const item=(page:Page,id:string)=>tree(page).locator(`[role="treeitem"][data-tree-id="${id}"]`);
const out=(page:Page,name:string)=>example(page).getByLabel(name,{exact:true});
const field=(page:Page)=>example(page).getByRole('textbox',{name:'树资源原始路径',exact:true});
const action=(page:Page,name:string)=>example(page).getByRole('button',{name,exact:true});
async function enter(page:Page){await page.goto('/');await nav(page,'组件实验室').click();await category(page,'排列与分组').click();await expect(field(page)).toHaveValue("E:\\合成资源\\项目 A\\说明 '初稿'.txt");}
async function controls(page:Page){const control=page.getByTestId('tree-controls');const trigger=control.getByRole('button',{name:'树状态与数据控制',exact:true});if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click();}

test('Tree Lab preview follows only accepted selection; keyboard focus and rejected requests keep the prior resource',async({page})=>{
 await enter(page);await item(page,'resource-a').focus();await page.keyboard.press('ArrowDown');await expect(item(page,'resource-b')).toBeFocused();await expect(out(page,'树资源预览名称')).toHaveText('资源 A');
 await controls(page);await example(page).getByRole('checkbox',{name:'拒绝树选择请求',exact:true}).check();await item(page,'resource-b').locator('.ui-tree-row').first().click();
 await expect(out(page,'树已接受选择')).toHaveText('resource-a');await expect(out(page,'树资源预览名称')).toHaveText('资源 A');await expect(item(page,'resource-b')).toHaveAttribute('aria-selected','false');await expect(out(page,'树选择请求次数')).toHaveText('1');
 await example(page).getByRole('checkbox',{name:'拒绝树选择请求',exact:true}).uncheck();await item(page,'resource-b').locator('.ui-tree-row').first().click();await expect(out(page,'树资源预览名称')).toHaveText('资源 B');
 await expect(field(page)).toHaveValue('\\\\demo-server\\合成共享\\资源 B\\预览 "副本".txt');await expect(field(page)).toHaveAttribute('readonly','');await item(page,'resource-b').locator('.ui-tree-row').first().click();await expect(out(page,'树选择请求次数')).toHaveText('2');
});

test('Tree Lab rejects expansion, preserves hidden selection, and exposes deleted or empty data without replacing selection',async({page})=>{
 await enter(page);await controls(page);await example(page).getByRole('checkbox',{name:'拒绝树展开请求',exact:true}).check();await item(page,'source').locator('.ui-tree-row').first().locator('[data-tree-toggle]').click();
 await expect(item(page,'source')).toHaveAttribute('aria-expanded','true');await expect(item(page,'resource-a')).toBeVisible();await expect(out(page,'树展开请求次数')).toHaveText('1');
 await example(page).getByRole('checkbox',{name:'拒绝树展开请求',exact:true}).uncheck();await action(page,'隐藏已选资源分组').click();await expect(item(page,'resource-a')).toHaveCount(0);await expect(out(page,'树资源预览名称')).toHaveText('资源 A');
 await action(page,'外部选择资源 B').click();await expect(out(page,'树资源预览名称')).toHaveText('资源 B');await expect(item(page,'source')).toHaveAttribute('tabindex','0');
 await action(page,'从树中删除已选资源').click();await expect(example(page).getByRole('heading',{name:'已选资源不可用',exact:true})).toBeVisible();await expect(out(page,'树已接受选择')).toHaveText('resource-b');await expect(field(page)).toHaveCount(0);
 await action(page,'恢复合成树').click();await expect(out(page,'树资源预览名称')).toHaveText('资源 B');await action(page,'替换合成树数据').click();await expect(item(page,'workspace')).toHaveAccessibleName('替换后的合成工作区');
 await action(page,'清空合成树').click();await expect(example(page).getByRole('group',{name:'合成资源树',exact:true})).toHaveAccessibleDescription(/暂无资源/);await expect(action(page,'清空合成树')).toBeFocused();
 await action(page,'恢复合成树').click();await expect(action(page,'恢复合成树')).toBeFocused();await action(page,'外部清空树选择').click();await expect(example(page).getByRole('heading',{name:'尚未选择资源',exact:true})).toBeVisible();await expect(out(page,'树选择请求次数')).toHaveText('0');
});

test('real Tree Lab drag and narrow layout preserve content DOM, draft, scroll and accepted category state',async({page})=>{
 await enter(page);await controls(page);await action(page,'外部选择资源 B').click();const draft=example(page).getByRole('textbox',{name:'树预览局部草稿',exact:true}),scroll=out(page,'树资源说明滚动区');
 await draft.fill('树预览保持的自由草稿');await scroll.evaluate(node=>{node.scrollTop=70;node.setAttribute('data-retained-scroll','round8');});const previous=await scroll.evaluate(node=>node.scrollTop);expect(previous).toBeGreaterThan(0);
 await tree(page).evaluate(node=>node.setAttribute('data-retained-tree','round8'));const handle=example(page).getByRole('separator',{name:'树形资源主栏',exact:true});await handle.scrollIntoViewIfNeeded();const box=await handle.boundingBox();expect(box).not.toBeNull();
 await page.mouse.move(box!.x+box!.width/2,box!.y+20);await page.mouse.down();await page.mouse.move(box!.x+box!.width/2+45,box!.y+20,{steps:5});await page.mouse.up();const ratio=await handle.getAttribute('aria-valuenow');expect(Number(ratio)).toBeGreaterThan(42);
 await expect(tree(page)).toHaveAttribute('data-retained-tree','round8');await expect(draft).toHaveValue('树预览保持的自由草稿');expect(await scroll.evaluate(node=>node.scrollTop)).toBe(previous);
 await example(page).getByRole('checkbox',{name:'树示例使用 360px 窄容器',exact:true}).check();await expect(tree(page)).toHaveAttribute('data-retained-tree','round8');await expect(draft).toHaveValue('树预览保持的自由草稿');await expect(scroll).toHaveAttribute('data-retained-scroll','round8');expect(await scroll.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await item(page,'nested').evaluate(node=>(node as HTMLElement).focus({preventScroll:true}));await page.keyboard.press('ArrowRight');await page.keyboard.press('ArrowRight');await expect(item(page,'resource-chinese')).toBeFocused();
 const outerScroll=()=>tree(page).evaluate(node=>{const offsets=[];for(let parent=node.parentElement;parent;parent=parent.parentElement)offsets.push([parent.scrollLeft,parent.scrollTop]);return offsets;});
 const beforeNavigation=await outerScroll();await page.keyboard.press('ArrowDown');await expect(item(page,'resource-english')).toBeFocused();expect(await outerScroll()).toEqual(beforeNavigation);
 const readable=await item(page,'resource-english').evaluate(node=>{const root=node.closest('.ui-tree') as HTMLElement,row=node.querySelector('.ui-tree-row') as HTMLElement,label=node.querySelector('.ui-tree-label') as HTMLElement,bounds=root.getBoundingClientRect(),rect=row.getBoundingClientRect(),text=label.getBoundingClientRect();return {localOverflow:root.scrollWidth>root.clientWidth,localOffset:root.scrollLeft,rowHeight:rect.height,viewportHeight:root.clientHeight,labelWidth:text.width,fontSize:parseFloat(getComputedStyle(label).fontSize),rowTop:rect.top-root.clientTop-bounds.top,rowBottom:rect.bottom-root.clientTop-bounds.top,labelStart:text.left-bounds.left,labelEnd:bounds.width};});
 expect(readable.localOverflow).toBe(true);expect(readable.localOffset).toBeGreaterThan(0);expect(readable.labelWidth).toBeGreaterThan(readable.fontSize*6);expect(readable.rowHeight).toBeLessThanOrEqual(readable.viewportHeight);expect(readable.rowTop).toBeGreaterThanOrEqual(-1);expect(readable.rowBottom).toBeLessThanOrEqual(readable.viewportHeight+1);expect(readable.labelStart).toBeLessThan(readable.labelEnd);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await expect(out(page,'树已接受选择')).toHaveText('resource-b');
 await category(page,'按钮').click();await category(page,'排列与分组').click();await expect(out(page,'树已接受选择')).toHaveText('resource-b');await expect(field(page)).toHaveValue('\\\\demo-server\\合成共享\\资源 B\\预览 "副本".txt');await expect(handle).toHaveAttribute('aria-valuenow',ratio!);await expect(category(page,'排列与分组')).toBeFocused();
});

for(const theme of ['light','dark'])test(`Tree Lab ${theme} paths retain literal Chinese, whitespace and long English while staying read-only`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);await item(page,'nested').locator('[data-tree-toggle]').click();await item(page,'resource-chinese').locator('.ui-tree-row').first().click();
 const chinese="  E:\\模拟资源\\很长的中文路径与空格\\设计说明和保留的原始字符串\\最终版本 '副本'.txt  ";await expect(field(page)).toHaveValue(chinese);await field(page).focus();await page.keyboard.press('ControlOrMeta+A');
 expect(await field(page).evaluate(node=>{const input=node as HTMLInputElement;return input.value.slice(input.selectionStart!,input.selectionEnd!);})).toBe(chinese);await page.keyboard.type('不会改写只读原串');await expect(field(page)).toHaveValue(chinese);
 await item(page,'resource-english').locator('.ui-tree-row').first().click();await expect(field(page)).toHaveValue('E:\\SyntheticResources\\'+'ContinuousEnglishDirectoryWithoutBreaks\\'.repeat(5)+'Preview.txt');await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 await expect(example(page).getByRole('button',{name:'选择树资源原始路径',exact:true})).toBeDisabled();await expect(example(page).getByRole('button',{name:'清除树资源原始路径',exact:true})).toBeDisabled();
});
