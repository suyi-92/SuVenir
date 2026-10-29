import fs from 'node:fs/promises';
import path from 'node:path';
import {expect,test} from '@playwright/test';

const file=(name:string,query='')=>`/@fs/${path.resolve(`tests/visual-fixtures/${name}.html`).replaceAll('\\','/')}?${query}`;
const output=path.resolve('.local/notice-log-polish/output');
const channels=(color:string)=>color.match(/[\d.]+/g)!.slice(0,3).map(Number);
const luminance=(color:string)=>channels(color).map(value=>{const n=value/255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index]!,0);
const contrast=(a:string,b:string)=>{const values=[luminance(a),luminance(b)].sort((a,b)=>b-a);return (values[0]!+.05)/(values[1]!+.05);};

for(const theme of ['light','dark'] as const)test(`Notice dismiss stays in its semantic tone at rest, hover and press / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(file('notice-tones'));
 for(const tone of ['neutral','info','positive','warning','danger']){
  const notice=page.locator(`.ui-notice[data-tone=${tone}]`),close=notice.getByRole('button',{name:`关闭${tone}提示`,exact:true});
  const colors=await close.evaluate(button=>{const parent=button.parentElement!,style=getComputedStyle(button),base=getComputedStyle(parent);return {icon:style.color,text:base.color,background:base.backgroundColor};});
  await expect(close).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  expect(contrast(colors.icon,colors.background)).toBeGreaterThanOrEqual(4.5);
  expect(theme==='light'?luminance(colors.icon)<luminance(colors.text):luminance(colors.icon)>luminance(colors.text)).toBe(true);
  const strongest=(color:string)=>channels(color).indexOf(Math.max(...channels(color)));
  if(tone!=='neutral')expect(strongest(colors.icon)).toBe(strongest(colors.text));
  await close.hover();await expect(close).toHaveCSS('color',colors.icon);await expect(close).not.toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  const hover=await close.evaluate(button=>getComputedStyle(button).backgroundColor);
  await page.mouse.down();await expect(close).toHaveCSS('color',colors.icon);await expect(close).not.toHaveCSS('background-color',hover);await page.mouse.up();
  await page.mouse.move(0,0);await expect(close).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
 }
 await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`notice-tones-${theme}.png`)});
});

for(const theme of ['light','dark'] as const)test(`compact logs align metadata with monospace messages without row dividers / ${theme}`,async({page})=>{
 await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(file('log-view','compact&paused'));
 const log=page.getByRole('region',{name:'契约日志',exact:true}),view=log.locator('..');
 await expect(view).toHaveAttribute('data-log-density','compact');await expect(log).toHaveCSS('height','320px');
 const row=log.locator('[data-log-id]').nth(1),meta=row.locator('.ui-log-metadata'),message=row.locator('.ui-log-message');
 await expect(row).toHaveCSS('border-bottom-width','0px');expect(await row.evaluate(node=>parseFloat(getComputedStyle(node).paddingTop))).toBeLessThanOrEqual(3);
 const bounds=await Promise.all([meta.boundingBox(),message.boundingBox()]);expect(Math.abs(bounds[0]!.y-bounds[1]!.y)).toBeLessThanOrEqual(3);
 expect(bounds[1]!.x).toBeGreaterThan(bounds[0]!.x+bounds[0]!.width);
 expect(await message.evaluate(node=>getComputedStyle(node).fontFamily)).toMatch(/Cascadia|Consolas|monospace/);
 await expect(view.locator('.ui-log-summary')).toHaveText('已暂停跟随显示 80 条');
 await fs.mkdir(output,{recursive:true});await page.screenshot({path:path.join(output,`compact-log-${theme}.png`)});
 await page.getByRole('button',{name:'切换宽度',exact:true}).click();await expect(log).toHaveCSS('width','240px');
 expect(await log.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
});

test('Notice dismiss keeps visible keyboard focus and system colors in forced colors',async({page})=>{
 await page.emulateMedia({forcedColors:'active'});await page.goto(file('notice-tones'));
 const close=page.getByRole('button',{name:'关闭danger提示',exact:true});await close.focus();
 await expect(close).toBeFocused();expect(await close.evaluate(button=>getComputedStyle(button).outlineStyle)).not.toBe('none');
 await close.hover();expect(await close.evaluate(button=>getComputedStyle(button).color)).not.toBe(await close.evaluate(button=>getComputedStyle(button).backgroundColor));
});

test('compact logs keep the reading anchor through append and width changes, then resume the same stream',async({page})=>{
 await page.goto(file('log-view','compact'));
 const log=page.getByRole('region',{name:'契约日志',exact:true});
 const distance=()=>log.evaluate(node=>node.scrollHeight-node.clientHeight-node.scrollTop);
 await expect.poll(distance).toBeLessThanOrEqual(4);
 await log.focus();await log.press('Home');await log.press('PageDown');
 await expect(page.getByLabel('父级跟随',{exact:true})).toHaveText('false');
 const anchor=()=>log.evaluate(node=>{const top=node.getBoundingClientRect().top+node.clientTop;const row=Array.from(node.querySelectorAll<HTMLElement>('[data-log-id]')).find(row=>row.getBoundingClientRect().bottom>top);return row?{id:row.dataset.logId,offset:row.getBoundingClientRect().top-top}:null;});
 const before=await anchor();expect(before).not.toBeNull();
 await page.getByRole('button',{name:'追加二十条',exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
 await expect.poll(async()=>(await anchor())?.id).toBe(before!.id);expect(Math.abs((await anchor())!.offset-before!.offset)).toBeLessThanOrEqual(1.5);
 await page.getByRole('button',{name:'切换宽度',exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
 await expect.poll(async()=>(await anchor())?.id).toBe(before!.id);
 expect(await log.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
 await page.getByRole('button',{name:'回到最新',exact:true}).press('Enter');await expect.poll(distance).toBeLessThanOrEqual(4);
 await page.getByRole('button',{name:'切换日志流',exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
 await expect(log.locator('[data-log-id]').last()).toHaveAttribute('data-log-id','line-79');await expect.poll(distance).toBeLessThanOrEqual(4);
});
