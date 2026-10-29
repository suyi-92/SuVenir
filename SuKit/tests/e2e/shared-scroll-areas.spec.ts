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
async function trackPoint(area:Locator,fraction=0.8){
 return area.evaluate((element,fraction)=>{
  const port=element as HTMLElement,rect=port.getBoundingClientRect(),css=getComputedStyle(port);
  const left=parseFloat(css.borderLeftWidth),right=parseFloat(css.borderRightWidth),scaleX=rect.width/port.offsetWidth,scaleY=rect.height/port.offsetHeight;
  const gutter=port.offsetWidth-port.clientWidth-left-right,leftGutter=port.clientLeft-left,rightGutter=gutter-leftGutter;
  return {x:rect.left+(leftGutter>0?left+leftGutter/2:port.clientLeft+port.clientWidth+rightGutter/2)*scaleX,
   y:rect.top+(port.clientTop+port.clientHeight*fraction)*scaleY,gutter,
   oppositeX:rect.left+(port.clientLeft+port.clientWidth+rightGutter/2)*scaleX,borderX:rect.left+1};
 },fraction);
}

for(const theme of ['light','dark'] as const)test(`only the native track reveals a nested shared scrollbar, while content hover stays hidden / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('case=shared-scroll'));
 const outer=page.getByRole('region',{name:'应用外层滚动区',exact:true}),inner=page.getByRole('region',{name:'应用内层滚动区',exact:true});
 const before=await outer.evaluate(node=>({width:node.clientWidth,height:node.clientHeight,scrollTop:node.scrollTop}));
 await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await outer.hover({position:{x:6,y:170}});
 await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const outerTrack=await trackPoint(outer);expect(outerTrack.gutter).toBeGreaterThan(0);await page.mouse.move(outerTrack.x,outerTrack.y);
 await expect(outer).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(outer).not.toHaveAttribute('data-scrolling');
 await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await inner.hover();
 await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const innerTrack=await trackPoint(inner);expect(innerTrack.gutter).toBeGreaterThan(0);await page.mouse.move(innerTrack.x,innerTrack.y);
 await expect(inner).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(inner).not.toHaveAttribute('data-scrolling');
 await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(page.locator('html')).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 expect(await outer.evaluate(node=>({width:node.clientWidth,height:node.clientHeight,scrollTop:node.scrollTop}))).toEqual(before);
 await page.mouse.move(0,0);
 await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(outer).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
});

test('only hovering the LogView native track reveals its thumb without activating the document scrollbar',async({page})=>{
 await page.goto(file('log-view','paused'));const log=page.getByRole('region',{name:'契约日志',exact:true});
 await expect(log).not.toHaveAttribute('data-scrolling');const before=await log.evaluate(node=>node.scrollTop);
 await log.hover();await expect(log).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const track=await trackPoint(log);await page.mouse.move(track.x,track.y);await expect(log).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await expect(page.locator('html')).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(log).not.toHaveAttribute('data-scrolling');
 expect(await log.evaluate(node=>node.scrollTop)).toBe(before);
 await page.mouse.move(0,0);await expect(log).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
});

test('document track hover reveals the native scrollbar while page content remains quiet',async({page})=>{
 await page.goto(fixture('case=scroll'));const documentPort=page.locator('html');
 await page.mouse.move(600,300);await expect(documentPort).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const point=await page.evaluate(()=>({x:innerWidth-(innerWidth-document.documentElement.clientWidth)/2,y:innerHeight*0.8,gutter:innerWidth-document.documentElement.clientWidth}));
 expect(point.gutter).toBeGreaterThan(0);await page.mouse.move(point.x,point.y);
 await expect(documentPort).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');await expect(documentPort).not.toHaveAttribute('data-scrolling');
 await page.mouse.move(600,300);await expect(documentPort).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
});

test('bordered scaled RTL scrollports hit only their actual left track, not the opposite reserved gutter',async({page})=>{
 await page.goto(fixture('case=shared-scroll&scroll-edges'));const area=page.getByRole('region',{name:'边框缩放 RTL 滚动区',exact:true});
 await area.hover();await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const track=await trackPoint(area);expect(track.gutter).toBeGreaterThan(0);await page.mouse.move(track.x,track.y);
 await expect(area).not.toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await page.mouse.move(track.oppositeX,track.y);await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await page.mouse.move(track.borderX,track.y);await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 expect(await area.evaluate(node=>node.scrollTop)).toBe(0);
});

test('a reserved gutter without overflow never reveals a nonexistent scrollbar',async({page})=>{
 await page.goto(fixture('case=shared-scroll&scroll-edges'));const area=page.getByRole('region',{name:'无溢出保留槽位',exact:true});
 expect(await area.evaluate(node=>node.scrollHeight<=node.clientHeight)).toBe(true);
 await area.hover();await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 const track=await trackPoint(area);expect(track.gutter).toBeGreaterThan(0);await page.mouse.move(track.x,track.y);
 await expect(area).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
 await expect(area).not.toHaveAttribute('data-scrolling');
});

test('removing a hovered native track clears its ownership before a fresh scrollport mounts',async({page})=>{
 await page.goto(fixture('case=shared-scroll'));const inner=page.getByRole('region',{name:'应用内层滚动区',exact:true});
 const track=await trackPoint(inner);await page.mouse.move(track.x,track.y);await expect(inner).toHaveAttribute('data-scrollbar-hover','true');
 const retained=await inner.elementHandle();
 // Simulate an async parent unmount without moving the pointer off the track first.
 await page.getByRole('button',{name:'切换共享滚动区',exact:true}).evaluate(node=>(node as HTMLButtonElement).click());
 await expect.poll(()=>retained!.evaluate(node=>node.hasAttribute('data-scrollbar-hover'))).toBe(false);
 await page.getByRole('button',{name:'切换共享滚动区',exact:true}).click();
 await expect(inner).not.toHaveAttribute('data-scrollbar-hover');await expect(inner).toHaveCSS('--ui-scrollbar-ink','rgba(0, 0, 0, 0)');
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
