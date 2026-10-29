import path from 'node:path';
import {test,expect,type Locator,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

test.use({launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}});
const file=(name:string,query='')=>`/@fs/${path.resolve(`tests/visual-fixtures/${name}.html`).replaceAll('\\','/')}?${query}`;
async function freeze(page:Page){
 const now=new Date('2026-10-24T12:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);
}
async function scrollBy(area:Locator,amount:number){
 await area.evaluate((element,amount)=>new Promise<void>(resolve=>{
  element.addEventListener('scroll',()=>resolve(),{once:true});element.scrollTop+=amount;
 }),amount);
}
async function enterResources(page:Page){
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'资源浏览',exact:true}).click();
}

for(const theme of ['light','dark'] as const)test(`hover reveals only the innermost shared scroll area and leaving hides it / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('case=shared-scroll'));
 const outer=page.getByRole('region',{name:'应用外层滚动区',exact:true}),inner=page.getByRole('region',{name:'应用内层滚动区',exact:true});
 const before=await outer.evaluate(node=>({width:node.clientWidth,height:node.clientHeight,scrollTop:node.scrollTop}));
 await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await outer.hover({position:{x:6,y:170}});
 await expect(outer).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(outer).not.toHaveAttribute('data-scrolling');
 await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await inner.hover();
 await expect(inner).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(inner).not.toHaveAttribute('data-scrolling');
 await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(page.locator('html')).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 expect(await outer.evaluate(node=>({width:node.clientWidth,height:node.clientHeight,scrollTop:node.scrollTop}))).toEqual(before);
 await page.mouse.move(0,0);
 await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
});

test('hovering LogView reveals its native thumb without activating the document scrollbar',async({page})=>{
 await page.goto(file('log-view','paused'));const log=page.getByRole('region',{name:'契约日志',exact:true});
 await expect(log).not.toHaveAttribute('data-scrolling');const before=await log.evaluate(node=>node.scrollTop);
 await log.hover();await expect(log).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await expect(page.locator('html')).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(log).not.toHaveAttribute('data-scrolling');
 expect(await log.evaluate(node=>node.scrollTop)).toBe(before);
 await page.mouse.move(0,0);await expect(log).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
});

for(const theme of ['light','dark'] as const)test(`TreeView uses the shared scrollbar without revealing its pane or AppShell / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enterResources(page);
 const tree=page.getByRole('tree',{name:'展厅合成资源树',exact:true}),main=page.locator('.ui-main'),pane=tree.locator('xpath=ancestor::*[@data-panel="primary"]');
 await expect(tree).toHaveClass(/ui-scroll-area/);await expect(pane).toHaveClass(/ui-scroll-area/);
 await expect(main).not.toHaveAttribute('data-scrolling');await expect(tree).not.toHaveAttribute('data-scrolling');
 expect(await tree.evaluate(node=>node.scrollHeight-node.clientHeight)).toBeGreaterThan(30);
 const geometry=await tree.evaluate(node=>({width:node.clientWidth,height:node.clientHeight}));await freeze(page);
 await scrollBy(tree,12);await expect(tree).toHaveAttribute('data-scrolling','true');
 await expect(main).not.toHaveAttribute('data-scrolling');await expect(pane).not.toHaveAttribute('data-scrolling');
 await page.clock.runFor(350);await scrollBy(tree,12);await page.clock.runFor(499);await expect(tree).toHaveAttribute('data-scrolling','true');
 await page.clock.runFor(1);await expect(tree).not.toHaveAttribute('data-scrolling');
 await expect(tree).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 expect(await tree.evaluate(node=>({width:node.clientWidth,height:node.clientHeight}))).toEqual(geometry);
});

test('document scrolling uses the same controller without adding an AppShell document gutter',async({page})=>{
 await page.goto(fixture('case=scroll'));
 await expect(page.locator('html')).toHaveClass(/ui-scroll-area/);await expect(page.locator('html')).not.toHaveAttribute('data-scrolling');
 await freeze(page);await page.evaluate(()=>new Promise<void>(resolve=>{document.addEventListener('scroll',()=>resolve(),{once:true});window.scrollTo(0,120);}));
 await expect(page.locator('html')).toHaveAttribute('data-scrolling','true');await page.clock.runFor(500);await expect(page.locator('html')).not.toHaveAttribute('data-scrolling');
 await page.goto(fixture('case=scroll&shell'));
 expect(await page.evaluate(()=>document.documentElement.clientWidth)).toBe(await page.evaluate(()=>innerWidth));
 expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
});

test('explicit application scroll areas keep independent timers, native editing and unmount cleanup',async({page})=>{
 await page.goto(fixture('case=shared-scroll'));const outer=page.getByRole('region',{name:'应用外层滚动区',exact:true}),inner=page.getByRole('region',{name:'应用内层滚动区',exact:true});
 await freeze(page);await page.getByRole('textbox',{name:'滚动区原生字段'}).fill('应用仍持有原生字段');
 await scrollBy(inner,20);await expect(inner).toHaveAttribute('data-scrolling','true');await expect(outer).not.toHaveAttribute('data-scrolling');
 await page.clock.runFor(200);await scrollBy(outer,30);await expect(outer).toHaveAttribute('data-scrolling','true');
 await page.getByRole('button',{name:'重渲染共享滚动区',exact:true}).click();await expect(inner).toHaveAttribute('data-scrolling','true');
 await page.clock.runFor(300);await expect(inner).not.toHaveAttribute('data-scrolling');await expect(outer).toHaveAttribute('data-scrolling','true');
 const retained=await outer.elementHandle();await page.getByRole('button',{name:'切换共享滚动区',exact:true}).click();
 expect(await retained!.evaluate(node=>node.isConnected)).toBe(false);expect(await retained!.evaluate(node=>node.hasAttribute('data-scrolling'))).toBe(false);
 await page.clock.runFor(1000);await page.getByRole('button',{name:'切换共享滚动区',exact:true}).click();await expect(outer).not.toHaveAttribute('data-scrolling');
 await expect(page.getByRole('textbox',{name:'滚动区原生字段'})).toHaveValue('保留输入值');
});

test('LogView keeps its reading position and shared scroll timer through class rerenders and removal',async({page})=>{
 await page.goto(file('log-view','paused'));const log=page.getByRole('region',{name:'契约日志',exact:true});
 await expect(log).toHaveClass(/ui-scroll-area/);await freeze(page);await scrollBy(log,80);await expect(log).toHaveAttribute('data-scrolling','true');
 const top=await log.evaluate(node=>node.scrollTop);await page.getByRole('button',{name:'普通重渲染 0',exact:true}).click();
 await expect(log).toHaveAttribute('data-scrolling','true');expect(await log.evaluate(node=>node.scrollTop)).toBe(top);
 const retained=await log.elementHandle();await page.getByRole('button',{name:'切换挂载',exact:true}).click();
 expect(await retained!.evaluate(node=>node.isConnected)).toBe(false);expect(await retained!.evaluate(node=>node.hasAttribute('data-scrolling'))).toBe(false);
 await page.clock.runFor(1000);await page.getByRole('button',{name:'切换挂载',exact:true}).click();await expect(log).not.toHaveAttribute('data-scrolling');
});
