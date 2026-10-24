import {test,expect,type Locator} from '@playwright/test';
import {fixture} from './behavior-helpers';

// Keep the real native thumb available for the pointer regression.
test.use({launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}});

const transparent='rgba(0, 0, 0, 0) rgba(0, 0, 0, 0)';
const geometry=(main:Locator)=>main.evaluate(element=>({width:element.clientWidth,height:element.clientHeight,scrollWidth:element.scrollWidth}));
async function scrollBy(main:Locator,amount:number){
 await main.evaluate((element,amount)=>new Promise<void>(resolve=>{
  element.addEventListener('scroll',()=>resolve(),{once:true});
  element.scrollTop+=amount;
 }),amount);
}

for(const theme of ['light','dark'] as const){
 test(`AppShell hides idle scrollbar and renews the 500ms delay without shifting content / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=scroll&shell'));
  const main=page.locator('.ui-main');
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).toHaveCSS('scrollbar-color',transparent);
  const before=await geometry(main);
  await main.hover();
  await expect(main).not.toHaveAttribute('data-scrolling');
  await page.clock.install({time:new Date('2026-10-24T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-10-24T00:00:01Z'));
  await scrollBy(main,160);
  await expect(main).toHaveAttribute('data-scrolling','true');
  await expect(main).not.toHaveCSS('scrollbar-color',transparent);
  expect(await geometry(main)).toEqual(before);
  await page.clock.runFor(350);
  await scrollBy(main,160);
  await page.clock.runFor(499);
  await expect(main).toHaveAttribute('data-scrolling','true');
  await page.clock.runFor(1);
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).toHaveCSS('scrollbar-color',transparent);
  expect(await geometry(main)).toEqual(before);
  expect(await main.evaluate(element=>element.scrollTop)).toBe(320);
 });
}

test('wheel, keyboard and native thumb remain usable after the thumb becomes transparent',async({page})=>{
 await page.setViewportSize({width:960,height:680});
 await page.goto(fixture('case=scroll&shell'));
 const main=page.locator('.ui-main');
 await main.hover();await page.mouse.wheel(0,280);
 await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).not.toHaveAttribute('data-scrolling');
 // Native PageDown continues to scroll the ancestor of its focused button.
 await main.evaluate(element=>{element.scrollTop=0;});
 await page.getByRole('button',{name:'打开滚动弹窗',exact:true}).focus();
 await page.keyboard.press('PageDown');
 await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).not.toHaveAttribute('data-scrolling');
 const thumb=await main.evaluate(element=>{
  const port=element as HTMLElement,rect=port.getBoundingClientRect(),gutter=port.offsetWidth-port.clientWidth;
  return {x:rect.right-gutter/2,y:rect.top+(element.scrollTop+element.clientHeight/2)*element.clientHeight/element.scrollHeight,gutter};
 });
 expect(thumb.gutter).toBeGreaterThan(0);
 const initial=await main.evaluate(element=>element.scrollTop);
 await page.mouse.move(thumb.x,thumb.y);await page.mouse.down();await page.mouse.move(thumb.x,thumb.y+45,{steps:5});
 await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(initial+30);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).not.toHaveAttribute('data-scrolling');
 const held=await main.evaluate(element=>element.scrollTop);
 await page.mouse.move(thumb.x,thumb.y+85,{steps:5});
 await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(held+30);
 await page.mouse.up();
 await expect(main).not.toHaveAttribute('data-scrolling');
 expect(await page.evaluate(()=>window.scrollY)).toBe(0);
});

test('scrolling a Dialog does not reveal the background AppShell scrollbar',async({page})=>{
 await page.goto(fixture('case=scroll&shell'));
 const main=page.locator('.ui-main');
 await page.getByRole('button',{name:'打开滚动弹窗',exact:true}).click();
 const body=page.getByRole('dialog',{name:'长内容滚动弹窗',exact:true}).locator('.ui-dialog-body');
 await body.hover();await page.mouse.wheel(0,500);
 await expect.poll(()=>body.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
 await expect(main).not.toHaveAttribute('data-scrolling');
 expect(await main.evaluate(element=>element.scrollTop)).toBe(0);
});

test('component lab uses the shared behavior and high contrast keeps a system scrollbar',async({page})=>{
 await page.goto('/');
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
 const main=page.locator('.ui-main');
 await expect(main).not.toHaveAttribute('data-scrolling');
 await main.hover();await page.mouse.wheel(0,450);
 await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).not.toHaveAttribute('data-scrolling');
 await page.emulateMedia({forcedColors:'active'});
 await expect(main).toHaveCSS('scrollbar-color','auto');
 await main.hover();await page.mouse.wheel(0,200);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).toHaveCSS('scrollbar-color','auto');
});
