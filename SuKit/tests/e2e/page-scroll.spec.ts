import {test,expect,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

function scrollTop(page:Page,shell:boolean){
 return page.evaluate(shell=>shell?document.querySelector('.ui-main')!.scrollTop:window.scrollY,shell);
}

for(const shell of [false,true]){
 for(const viewport of [{width:1280,height:880},{width:960,height:680}]){
  test(`${shell?'AppShell':'standalone'} long Page and Dialog scroll at ${viewport.width}x${viewport.height}`,async({page})=>{
   await page.setViewportSize(viewport);
   await page.goto(fixture(`case=scroll${shell?'&shell':''}`));
   const opener=page.getByRole('button',{name:'打开滚动弹窗',exact:true});
   await expect(opener).toBeVisible();
   const owners=()=>page.evaluate(()=>[...document.querySelectorAll<HTMLElement>('body *')]
    .filter(element=>['auto','scroll'].includes(getComputedStyle(element).overflowY)&&element.scrollHeight>element.clientHeight)
    .map(element=>Array.from(element.classList).filter(name=>name!=='ui-scroll-area').join(' ')));
   expect(await owners()).toEqual(shell?['ui-main']:[]);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth)).toBe(true);
   if(shell){
    expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
    await expect(page.locator('.ui-shell')).toHaveCSS('overflow','hidden');
   }
   await page.mouse.move(shell?viewport.width-100:viewport.width/2,viewport.height/2);
   await page.mouse.wheel(0,700);
   await expect.poll(()=>scrollTop(page,shell)).toBeGreaterThan(100);
   if(shell)expect(await page.evaluate(()=>window.scrollY)).toBe(0);
   await page.getByText('页面末尾',{exact:true}).scrollIntoViewIfNeeded();
   await expect(page.getByText('页面末尾',{exact:true})).toBeInViewport();
   await page.evaluate(shell=>{if(shell)document.querySelector('.ui-main')!.scrollTop=0;else window.scrollTo(0,0);},shell);

   for(const closeWithEscape of [true,false]){
    await opener.click();
    const dialog=page.getByRole('dialog',{name:'长内容滚动弹窗',exact:true});
    await expect(page.getByLabel('弹窗初始字段')).toBeFocused();
    await expect(page.locator('body')).toHaveAttribute('data-scroll-locked','1');
    await expect(page.locator('body')).toHaveCSS('overflow','hidden');
    const before=await scrollTop(page,shell);
    await page.mouse.move(10,10);
    await page.mouse.wheel(0,500);
    // Exercise actual wheel events while the background is locked.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    expect(await scrollTop(page,shell)).toBe(before);
    const body=dialog.locator('.ui-dialog-body');
    await expect(body).toHaveCSS('overflow-y','auto');
    await body.hover();
    await page.mouse.wheel(0,600);
    await expect.poll(()=>body.evaluate(element=>element.scrollTop)).toBeGreaterThan(100);
    await dialog.getByText('弹窗末尾',{exact:true}).scrollIntoViewIfNeeded();
    await expect(dialog.getByText('弹窗末尾',{exact:true})).toBeInViewport();
    await expect(dialog.getByRole('heading',{name:'长内容滚动弹窗',exact:true})).toBeInViewport();
    await expect(dialog.getByRole('button',{name:'取消',exact:true})).toBeInViewport();
    await page.mouse.wheel(0,1000);
    expect(await scrollTop(page,shell)).toBe(before);
    if(closeWithEscape)await page.keyboard.press('Escape');
    else await dialog.getByRole('button',{name:'关闭弹窗',exact:true}).click();
    await expect(page.locator('.ui-dialog')).toHaveCount(0);
    await expect(page.locator('body')).not.toHaveAttribute('data-scroll-locked');
    await expect(page.locator('body')).not.toHaveCSS('overflow','hidden');
    await expect(opener).toBeFocused();
   }
   await page.mouse.move(shell?viewport.width-100:viewport.width/2,viewport.height/2);
   await page.mouse.wheel(0,500);
   await expect.poll(()=>scrollTop(page,shell)).toBeGreaterThan(100);
   expect(await owners()).toEqual(shell?['ui-main']:[]);
  });
 }
}
