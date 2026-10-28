import {test,expect,type Locator,type Page} from '@playwright/test';

const fixture=(duration=10000)=>`/@fs/${process.cwd().replaceAll('\\','/')}/tests/visual-fixtures/behavior.html?case=feedback&duration=${duration}`;

async function prepare(page:Page,duration=10000){
 await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});
 await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));
 await page.goto(fixture(duration));
 // Pause only the animation timeline so intermediate styles can be inspected
 // deterministically without changing the shipped keyframes or duration.
 await page.addStyleTag({content:'.ui-toast { animation-play-state: paused !important; }'});
}

async function finishMotion(page:Page,toast:Locator){
 await toast.evaluate(element=>element.getAnimations().forEach(animation=>animation.finish()));
 await page.clock.runFor(20);
}

async function halfway(toast:Locator){
 return toast.evaluate(element=>{
  const animations=element.getAnimations();
  for(const animation of animations){
   const duration=Number(animation.effect?.getComputedTiming().duration);
   animation.currentTime=duration/2;
  }
  const style=getComputedStyle(element);
  return {count:animations.length,opacity:Number(style.opacity),transform:style.transform,
   durations:animations.map(animation=>Number(animation.effect?.getComputedTiming().duration))};
 });
}

test('Toast enters and exits through visible intermediate frames, retaining the closing element until exit finishes',async({page})=>{
 await prepare(page);const source=page.getByRole('button',{name:'发送通知',exact:true});await source.click();
 const toast=page.locator('.ui-toast');await expect(toast).toHaveAttribute('data-state','open');await expect(source).toBeFocused();
 const entering=await halfway(toast);expect(entering.count).toBe(1);expect(entering.durations[0]).toBeGreaterThan(0);expect(entering.durations[0]).toBeLessThanOrEqual(250);
 expect(entering.opacity).toBeGreaterThan(0);expect(entering.opacity).toBeLessThan(1);expect(entering.transform).not.toBe('none');
 await finishMotion(page,toast);await expect(toast).toHaveCSS('opacity','1');
 await toast.getByRole('button',{name:'关闭通知：测试短消息',exact:true}).click();
 await expect(toast).toHaveAttribute('data-state','closed');
 await expect(toast).toHaveAttribute('inert','');await expect(toast).toHaveAttribute('aria-hidden','true');await expect(toast).toHaveAttribute('tabindex','-1');
 await expect(page.getByRole('button',{name:'关闭通知：测试短消息',exact:true})).toHaveCount(0);
 const leaving=await halfway(toast);expect(leaving.count).toBe(1);expect(leaving.durations[0]).toBeGreaterThan(0);expect(leaving.durations[0]).toBeLessThanOrEqual(250);
 expect(leaving.opacity).toBeGreaterThan(0);expect(leaving.opacity).toBeLessThan(1);await expect(toast).toHaveCSS('pointer-events','none');
 await finishMotion(page,toast);await expect(toast).toHaveCount(0);await expect(page.getByRole('alert')).toContainText('持久错误');
});

test('automatic expiry and API dismissal both keep an exit frame before removing the notification',async({page})=>{
 await prepare(page,1000);await page.getByRole('button',{name:'发送通知',exact:true}).click();
 const toast=page.locator('.ui-toast');await finishMotion(page,toast);await page.clock.runFor(981);
 await expect(toast).toHaveAttribute('data-state','closed');expect((await halfway(toast)).opacity).toBeGreaterThan(0);
 await finishMotion(page,toast);await expect(toast).toHaveCount(0);
 await page.getByRole('button',{name:'发送通知',exact:true}).click();await finishMotion(page,toast);
 const dismiss=page.getByRole('button',{name:'通过接口关闭',exact:true});await dismiss.click();await expect(toast).toHaveAttribute('data-state','closed');
 expect((await halfway(toast)).opacity).toBeGreaterThan(0);await expect(dismiss).toBeFocused();
 await finishMotion(page,toast);await expect(toast).toHaveCount(0);await expect(dismiss).toBeFocused();
});

test('resending identical text while its previous Toast exits creates a new active notification',async({page})=>{
 await prepare(page);await page.getByRole('button',{name:'发送通知',exact:true}).click();
 const first=page.locator('.ui-toast');await finishMotion(page,first);const firstId=await first.getAttribute('data-toast-id');
 await page.getByRole('button',{name:'关闭并重发',exact:true}).click();
 const leaving=page.locator('.ui-toast[data-state="closed"]'),active=page.locator('.ui-toast[data-state="open"]');
 await expect(leaving).toHaveCount(1);await expect(active).toHaveCount(1);await expect(active.locator('.ui-toast-message')).toHaveText('测试短消息');
 expect(await active.getAttribute('data-toast-id')).not.toBe(firstId);
 await finishMotion(page,leaving);await expect(page.locator('.ui-toast')).toHaveCount(1);await expect(active).toHaveAttribute('data-state','open');
 await page.getByRole('button',{name:'重复发送',exact:true}).click();await expect(active).toHaveCount(1);
 await finishMotion(page,active);await page.clock.runFor(10001);await expect(active).toHaveCount(0);
 await finishMotion(page,page.locator('.ui-toast[data-state="closed"]'));await expect(page.locator('.ui-toast')).toHaveCount(0);
});

test('a closing middle Toast yields its capacity before an older active notification is evicted',async({page})=>{
 await prepare(page);const field=page.getByRole('textbox',{name:'通知内容',exact:true}),send=page.getByRole('button',{name:'发送通知',exact:true});
 for(const message of ['容量消息 A','容量消息 B','容量消息 C']){
  await field.fill(message);await send.click();await finishMotion(page,page.locator('.ui-toast').filter({hasText:message}));
 }
 await page.getByRole('button',{name:'关闭通知：容量消息 B',exact:true}).click();
 await expect(page.locator('.ui-toast[data-state="closed"] .ui-toast-message')).toHaveText('容量消息 B');await expect(page.locator('.ui-toast')).toHaveCount(3);
 await field.fill('容量消息 D');await send.click();
 await expect(page.locator('.ui-toast[data-state="open"] .ui-toast-message')).toHaveText(['容量消息 A','容量消息 C','容量消息 D']);
 await expect(page.locator('.ui-toast')).toHaveCount(3);await expect(page.locator('.ui-toast[data-state="closed"]')).toHaveCount(0);
});

test('repeated dismissals and delayed exit completion restore focus only once',async({page})=>{
 await prepare(page);const source=page.getByRole('button',{name:'发送通知',exact:true});await source.click();
 const toast=page.locator('.ui-toast');await finishMotion(page,toast);await page.keyboard.press('F8');await page.keyboard.press('Tab');await expect(toast).toBeFocused();
 await source.evaluate(element=>{element.setAttribute('data-return-count','0');element.addEventListener('focus',()=>element.setAttribute('data-return-count',String(Number(element.getAttribute('data-return-count'))+1)));});
 const dismiss=page.getByRole('button',{name:'通过接口关闭',exact:true});await dismiss.dispatchEvent('click');await expect(toast).toHaveAttribute('data-state','closed');await expect(source).toBeFocused();
 await dismiss.dispatchEvent('click');await dismiss.dispatchEvent('click');await expect(source).toHaveAttribute('data-return-count','1');
 const field=page.getByRole('textbox',{name:'通知内容',exact:true});await field.focus();await finishMotion(page,toast);
 await expect(toast).toHaveCount(0);await expect(field).toBeFocused();await expect(source).toHaveAttribute('data-return-count','1');
});

test('opening a Dialog while a Toast exits preserves Dialog focus and cleans up the notification',async({page})=>{
 await prepare(page);await page.getByRole('button',{name:'发送通知',exact:true}).click();const toast=page.locator('.ui-toast');await finishMotion(page,toast);
 await page.getByRole('button',{name:'通过接口关闭',exact:true}).click();await expect(toast).toHaveAttribute('data-state','closed');
 await page.getByRole('button',{name:'打开通知弹窗',exact:true}).click();const dialog=page.getByRole('dialog',{name:'通知共存弹窗',exact:true});
 await expect(dialog.getByRole('textbox')).toBeFocused();await expect(dialog.locator('.ui-toast[data-state="open"]')).toHaveCount(0);
 // Relocating the host can cancel a closing CSS animation; Presence may already
 // have cleaned it up. Finish any remaining animation and verify both paths.
 await toast.evaluateAll(elements=>elements.forEach(element=>element.getAnimations().forEach(animation=>animation.finish())));await page.clock.runFor(20);
 await expect(toast).toHaveCount(0);await expect(dialog.getByRole('textbox')).toBeFocused();
 await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();await expect(dialog).toHaveCount(0);await page.clock.runFor(20);
 await expect(page.getByRole('button',{name:'打开通知弹窗',exact:true})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
});

test('an exiting Toast does not consume a second Escape intended for its Dialog',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error'||message.type()==='warning'&&/flushSync/.test(message.text()))errors.push(message.text());});
 await prepare(page);await page.getByRole('button',{name:'打开通知弹窗',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'通知共存弹窗',exact:true}),source=dialog.getByRole('button',{name:'发送弹窗通知',exact:true});
 await source.click();const toast=dialog.locator('.ui-toast');await finishMotion(page,toast);
 await page.keyboard.press('F8');await page.keyboard.press('Tab');await expect(toast).toBeFocused();
 await page.keyboard.press('Escape');await expect(toast).toHaveAttribute('data-state','closed');await expect(dialog).toBeVisible();await expect(source).toBeFocused();
 await expect(toast).toHaveCSS('pointer-events','none');
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.clock.runFor(20);
 await expect(page.getByRole('button',{name:'打开通知弹窗',exact:true})).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');expect(errors).toEqual([]);
});

test('sending and dismissing within one event leaves no invisible entry that absorbs the next message',async({page})=>{
 await prepare(page);const cancel=page.getByRole('button',{name:'发送后立即关闭',exact:true});await cancel.click();
 await expect(page.locator('.ui-toast')).toHaveCount(0);await expect(cancel).toBeFocused();
 await page.getByRole('button',{name:'发送通知',exact:true}).click();const toast=page.locator('.ui-toast');
 await expect(toast).toHaveCount(1);await expect(toast).toHaveAttribute('data-state','open');await expect(toast.locator('.ui-toast-message')).toHaveText('测试短消息');
 await finishMotion(page,toast);await page.getByRole('button',{name:'通过接口关闭',exact:true}).click();await finishMotion(page,toast);await expect(toast).toHaveCount(0);
});

test('reduced motion removes Toast animation and closes without waiting for an exit duration',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await prepare(page);
 await page.getByRole('button',{name:'发送通知',exact:true}).click();const toast=page.locator('.ui-toast');
 await expect(toast).toHaveCSS('animation-name','none');await expect(toast).toHaveCSS('opacity','1');
 expect(await toast.evaluate(element=>element.getAnimations().length)).toBe(0);
 await toast.getByRole('button',{name:'关闭通知：测试短消息',exact:true}).click();
 // The application clock is still paused: no exit timeout can complete here.
 await expect(toast).toHaveCount(0);
 await page.getByRole('button',{name:'发送通知',exact:true}).click();await page.getByRole('button',{name:'通过接口关闭',exact:true}).click();await expect(toast).toHaveCount(0);
});
