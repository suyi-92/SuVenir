import {test,expect,type Locator,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

// Keep the real native thumb available for the pointer regression.
test.use({launchOptions:{ignoreDefaultArgs:['--hide-scrollbars']}});

const transparent='rgba(0, 0, 0, 0)';
const geometry=(main:Locator)=>main.evaluate(element=>({width:element.clientWidth,height:element.clientHeight,scrollWidth:element.scrollWidth}));
type FadePort=HTMLElement&{observedScrollbarFade?:CSSTransition};
async function observeFade(main:Locator){
 await main.evaluate(element=>{
  const port=element as FadePort;delete port.observedScrollbarFade;
  // Capture the genuine native-color transition at its midpoint, before a
  // loaded test host can run past it; no product CSS or timing is replaced.
  const observer=new MutationObserver(()=>{
   const fade=port.getAnimations().find(animation=>animation instanceof CSSTransition&&animation.transitionProperty==='--ui-scrollbar-ink') as CSSTransition|undefined;
   if(!fade)return;
   fade.pause();fade.currentTime=Number(fade.effect!.getTiming().duration)/2;
   port.observedScrollbarFade=fade;observer.disconnect();
  });
  observer.observe(port,{attributes:true,attributeFilter:['data-scrolling']});
 });
}
const ink=(main:Locator)=>main.evaluate(element=>{
 const [red,green,blue,alpha=1]=getComputedStyle(element).getPropertyValue('--ui-scrollbar-ink').match(/^rgba?\(([^)]+)\)/)![1]!.split(',').map(Number);
 return {red,green,blue,alpha};
});
async function finishFade(main:Locator){
 await main.evaluate(element=>{const fade=(element as FadePort).observedScrollbarFade;if(!fade)throw new Error('Missing native scrollbar transition');fade.finish();});
}
async function scrollBy(main:Locator,amount:number){
 await main.evaluate((element,amount)=>new Promise<void>(resolve=>{
  element.addEventListener('scroll',()=>resolve(),{once:true});
  element.scrollTop+=amount;
 }),amount);
}
async function thumbCenter(main:Locator){
 return main.evaluate(element=>{
  const port=element as HTMLElement,rect=port.getBoundingClientRect(),gutter=port.offsetWidth-port.clientWidth;
  return {x:rect.right-gutter/2,y:rect.top+(port.scrollTop+port.clientHeight/2)*port.clientHeight/port.scrollHeight};
 });
}
async function trackPoint(main:Locator,fraction=0.8){
 return main.evaluate((element,fraction)=>{
  const port=element as HTMLElement,rect=port.getBoundingClientRect(),css=getComputedStyle(port);
  const scaleX=rect.width/port.offsetWidth,scaleY=rect.height/port.offsetHeight;
  const left=parseFloat(css.borderLeftWidth),right=parseFloat(css.borderRightWidth);
  const gutter=port.offsetWidth-port.clientWidth-left-right;
  const leftGutter=port.clientLeft-left;
  return {x:rect.left+(leftGutter>0?left+leftGutter/2:port.clientLeft+port.clientWidth+gutter/2)*scaleX,
   y:rect.top+(port.clientTop+port.clientHeight*fraction)*scaleY,gutter};
 },fraction);
}
async function thumbPixel(page:Page,main:Locator){
 const point=await thumbCenter(main),png=(await page.screenshot()).toString('base64');
 return page.evaluate(async({png,point})=>{
  const image=new Image();image.src='data:image/png;base64,'+png;await image.decode();
  const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
  const context=canvas.getContext('2d')!;context.drawImage(image,0,0);
  return Array.from(context.getImageData(Math.floor(point.x),Math.floor(point.y),1,1).data);
 },{png,point});
}

for(const theme of ['light','dark'] as const){
 test(`AppShell reveals its scrollbar only over the native track and renews the 500ms scroll delay without shifting content / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=scroll&shell'));
  const main=page.locator('.ui-main');
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
  const before=await geometry(main);
  await main.hover();
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
  const track=await trackPoint(main);expect(track.gutter).toBeGreaterThan(0);
  await page.mouse.move(track.x,track.y);
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).not.toHaveCSS('--ui-scrollbar-ink',transparent);
  await main.hover();await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
  await page.mouse.move(track.x,track.y);
  await page.clock.install({time:new Date('2026-10-24T00:00:00Z')});
  await page.clock.pauseAt(new Date('2026-10-24T00:00:01Z'));
  await scrollBy(main,160);
  await expect(main).toHaveAttribute('data-scrolling','true');
  await expect(main).not.toHaveCSS('--ui-scrollbar-ink',transparent);
  expect(await geometry(main)).toEqual(before);
  await page.clock.runFor(350);
  await scrollBy(main,160);
  await page.clock.runFor(499);
  await expect(main).toHaveAttribute('data-scrolling','true');
  await page.clock.runFor(1);
  await expect(main).not.toHaveAttribute('data-scrolling');
  await expect(main).not.toHaveCSS('--ui-scrollbar-ink',transparent);
  await main.hover();
  await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
  expect(await geometry(main)).toEqual(before);
  expect(await main.evaluate(element=>element.scrollTop)).toBe(320);
 });

 test(`native scrollbar fades grey, starts fading out after 500ms and reverses on new scrolling / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=scroll&shell'));const main=page.locator('.ui-main'),before=await geometry(main);
  await page.clock.install({time:new Date('2026-10-24T00:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T00:00:01Z'));
  await observeFade(main);await scrollBy(main,160);
  await expect.poll(async()=>(await ink(main)).alpha).toBeGreaterThan(0);
  const appearing=await ink(main);expect(appearing.alpha).toBeLessThan(1);
  expect(appearing.red).toBe(appearing.green);expect(appearing.green).toBe(appearing.blue);expect(appearing.red).toBeGreaterThan(theme==='light'?180:145);expect(appearing.red).toBeLessThan(225);
  await finishFade(main);const visible=await ink(main);expect(visible.alpha).toBe(1);
  await page.clock.runFor(499);await expect(main).toHaveAttribute('data-scrolling','true');expect((await ink(main)).alpha).toBe(1);
  await observeFade(main);await page.clock.runFor(1);await expect(main).not.toHaveAttribute('data-scrolling');
  await expect.poll(async()=>(await ink(main)).alpha).toBeLessThan(1);const disappearing=await ink(main);expect(disappearing.alpha).toBeGreaterThan(0);
  await observeFade(main);await scrollBy(main,160);await expect(main).toHaveAttribute('data-scrolling','true');
  await expect.poll(async()=>(await ink(main)).alpha).toBeGreaterThan(disappearing.alpha);await finishFade(main);expect((await ink(main)).alpha).toBe(1);
  await observeFade(main);await page.clock.runFor(500);await expect(main).not.toHaveAttribute('data-scrolling');
  await expect.poll(async()=>(await ink(main)).alpha).toBeLessThan(1);await finishFade(main);await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
  expect(await geometry(main)).toEqual(before);
 });
 test(`native scrollbar keeps its light gray pixels while hovered and dragged / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture('case=scroll&shell'));const main=page.locator('.ui-main');
  await page.clock.install({time:new Date('2026-10-24T00:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T00:00:01Z'));
  await scrollBy(main,160);await expect(main).toHaveAttribute('data-scrolling','true');
  await main.evaluate(element=>element.getAnimations().forEach(animation=>animation.finish()));
  await page.mouse.move(20,20);const normal=await thumbPixel(page,main);
  expect(normal[0]).toBeGreaterThan(theme==='light'?180:145);expect(normal[0]).toBeLessThan(225);
  expect(normal[0]).toBe(normal[1]);expect(normal[1]).toBe(normal[2]);
  const point=await thumbCenter(main);await page.mouse.move(point.x,point.y);expect(await thumbPixel(page,main)).toEqual(normal);
  await page.mouse.down();expect(await thumbPixel(page,main)).toEqual(normal);
  const initial=await main.evaluate(element=>element.scrollTop);await page.mouse.move(point.x,point.y+25,{steps:3});
  await expect.poll(()=>main.evaluate(element=>element.scrollTop)).toBeGreaterThan(initial);
  expect(await thumbPixel(page,main)).toEqual(normal);await page.mouse.up();
 });
}

test('reduced motion changes native scrollbar visibility without a fade',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto(fixture('case=scroll&shell'));const main=page.locator('.ui-main');
 await page.clock.install({time:new Date('2026-10-24T00:00:00Z')});await page.clock.pauseAt(new Date('2026-10-24T00:00:01Z'));
 await scrollBy(main,160);await expect(main).toHaveAttribute('data-scrolling','true');expect((await ink(main)).alpha).toBe(1);
 expect(await main.evaluate(element=>element.getAnimations().length)).toBe(0);
 await page.clock.runFor(500);await expect(main).not.toHaveAttribute('data-scrolling');expect((await ink(main)).alpha).toBe(0);
});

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
 // Drag ownership keeps the thumb visible after moving away from its gutter.
 const contentBox=(await main.boundingBox())!;
 await page.mouse.move(contentBox.x+contentBox.width/2,thumb.y+85,{steps:5});
 await expect(main).not.toHaveAttribute('data-scrolling');
 await expect(main).not.toHaveCSS('--ui-scrollbar-ink',transparent);
 await page.mouse.up();
 await expect(main).not.toHaveAttribute('data-scrolling');
 await expect(main).toHaveCSS('--ui-scrollbar-ink',transparent);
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
 await expect(main).toHaveCSS('scrollbar-width','thin');
 await main.hover();await page.mouse.wheel(0,200);
 await expect(main).toHaveAttribute('data-scrolling','true');
 await expect(main).toHaveCSS('scrollbar-color','auto');
});
