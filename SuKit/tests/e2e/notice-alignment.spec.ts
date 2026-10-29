import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,test} from '@playwright/test';

const fixture=`/@fs/${path.resolve('tests/visual-fixtures/notice-alignment.html').replaceAll('\\','/')}`;
const output=path.resolve('.local/notice-alignment-20261029/output');

for(const theme of ['light','dark'] as const){
 test(`Notice vertically centers icons, text and dismiss across content shapes / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  await page.goto(fixture);
  for(const name of ['single','multiline','titled','persistent']){
   const notice=page.getByTestId(name).locator('.ui-notice');
   const geometry=await notice.evaluate(node=>{
    const rect=node.getBoundingClientRect();
    return {center:rect.y+rect.height/2,children:Array.from(node.children).map(child=>{const box=child.getBoundingClientRect();return {center:box.y+box.height/2,height:box.height};}),align:getComputedStyle(node.querySelector('.ui-notice-content')!).textAlign};
   });
   for(const child of geometry.children)expect(Math.abs(child.center-geometry.center),`${name}: child shares the notice centerline`).toBeLessThanOrEqual(.6);
   expect(geometry.align).toBe('start');
   if(name==='multiline'||name==='titled')expect(geometry.children[1]!.height).toBeGreaterThan(36);
  }
  const close=page.getByRole('button',{name:'关闭单行提示',exact:true});
  await close.focus();await close.press('Enter');
  await expect(page.getByLabel('关闭请求次数',{exact:true})).toHaveText('1');
  await expect(close).toBeFocused();
  await expect(page.getByTestId('single').locator('.ui-notice')).toBeVisible();
  await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`notice-settings-${theme}.png`)});
 });
 test(`settings gear stays centered and unclipped at every public size / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);
  for(const size of [14,16,18,20,24,32]){
   const icon=page.locator(`[data-icon-size="${size}"] svg`);
   await expect(icon).toHaveAttribute('width',String(size));
   await expect(icon).toHaveAttribute('aria-hidden','true');
   const geometry=await icon.evaluate(svg=>{
    const shape=svg.querySelector('path')!,box=shape.getBBox(),circle=svg.querySelector('circle')!,length=shape.getTotalLength();
    const mirrored=Array.from({length:24},(_,index)=>{const first=shape.getPointAtLength(index*length/48),opposite=shape.getPointAtLength((index+24)*length/48);return Math.hypot(first.x+opposite.x-24,first.y+opposite.y-24);});
    return {x:box.x,y:box.y,width:box.width,height:box.height,stroke:parseFloat(getComputedStyle(svg).strokeWidth),cx:Number(circle.getAttribute('cx')),cy:Number(circle.getAttribute('cy')),mirrorError:Math.max(...mirrored)};
   });
   expect(Math.abs(geometry.x+geometry.width/2-12)).toBeLessThan(.01);
   expect(Math.abs(geometry.y+geometry.height/2-12)).toBeLessThan(.01);
   expect(geometry.mirrorError).toBeLessThan(.02);
   expect(geometry.x-geometry.stroke/2).toBeGreaterThan(0);
   expect(geometry.y-geometry.stroke/2).toBeGreaterThan(0);
   expect(geometry.x+geometry.width+geometry.stroke/2).toBeLessThan(24);
   expect(geometry.y+geometry.height+geometry.stroke/2).toBeLessThan(24);
   expect([geometry.cx,geometry.cy]).toEqual([12,12]);
  }
  await expect(page.getByRole('button',{name:'页面设置',exact:true}).locator('svg')).toHaveAttribute('width','16');
  await page.getByRole('button',{name:'页面设置',exact:true}).focus();
  await expect(page.getByRole('button',{name:'页面设置',exact:true})).toBeFocused();
 });
}
