import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,test,type Locator} from '@playwright/test';

const fixture=`/@fs/${path.resolve('tests/visual-fixtures/panel-fill.html').replaceAll('\\','/')}`;
const output=path.resolve('.local/panel-fill-20261029/output');
async function geometry(panels:Locator){
 return panels.evaluateAll(nodes=>nodes.map(node=>{const panel=node.getBoundingClientRect(),body=node.querySelector('.ui-panel-body')!,footer=node.querySelector('footer')!.getBoundingClientRect();return {top:panel.top,bottom:panel.bottom,height:panel.height,footerTop:footer.top,footerBottom:footer.bottom,bodyBottom:body.getBoundingClientRect().bottom,scrollHeight:body.scrollHeight,clientHeight:body.clientHeight};}));
}

for(const theme of ['light','dark'] as const){
 test(`filled Panels stretch through an application wrapper and align footers / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);
  const panels=page.getByTestId('fill-grid').locator('.ui-panel'),boxes=await geometry(panels);
  expect(boxes).toHaveLength(2);expect(Math.abs(boxes[0]!.height-boxes[1]!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(boxes[0]!.footerTop-boxes[1]!.footerTop)).toBeLessThanOrEqual(1);
  for(const box of boxes)expect(Math.abs(box.bottom-box.footerBottom)).toBeLessThanOrEqual(1);
  await expect(panels.first()).toHaveAttribute('data-fill','true');await expect(panels.last()).toHaveCSS('display','flex');
  await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`panel-fill-${theme}.png`),fullPage:true});
 });
 test(`filled Panels grow with long content without clipping or covering the footer / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);
  const panels=page.getByTestId('fill-grid').locator('.ui-panel'),before=await geometry(panels);
  await page.getByRole('button',{name:'切换长内容',exact:true}).click();const after=await geometry(panels);
  expect(after[0]!.height).toBeGreaterThan(before[0]!.height+400);
  expect(Math.abs(after[0]!.height-after[1]!.height)).toBeLessThanOrEqual(1);
  expect(Math.abs(after[0]!.footerTop-after[1]!.footerTop)).toBeLessThanOrEqual(1);
  const text=await page.getByText('全部说明已完整显示。',{exact:true}).boundingBox();expect(text!.y+text!.height).toBeLessThan(after[0]!.footerTop);
  for(const box of after)expect(box.scrollHeight).toBeLessThanOrEqual(box.clientHeight+1);
  await expect(panels.first().locator('.ui-panel-body')).toHaveCSS('overflow-y','visible');
 });
 test(`default Panels keep their layout and filled Panels stack naturally on narrow screens / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture);
  const defaults=page.getByTestId('default-grid').locator('.ui-panel');
  for(const panel of await defaults.all()){await expect(panel).not.toHaveAttribute('data-fill');await expect(panel).toHaveCSS('display','block');}
  const old=await geometry(defaults);expect(old[0]!.bottom-old[0]!.footerBottom).toBeGreaterThan(50);
  await page.setViewportSize({width:640,height:880});const boxes=await geometry(page.getByTestId('fill-grid').locator('.ui-panel'));
  expect(boxes[1]!.top).toBeGreaterThanOrEqual(boxes[0]!.bottom+19);
  expect(boxes[0]!.height-boxes[1]!.height).toBeGreaterThan(30);
  for(const box of boxes)expect(Math.abs(box.bottom-box.footerBottom)).toBeLessThanOrEqual(1);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
 });
}
