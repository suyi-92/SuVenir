import {chromium} from 'playwright';
import {expect} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.join(root,'preview/ui-audit-20261020');
const origin=process.env.MONO_AUDIT_ORIGIN??'http://127.0.0.1:5173';
await fs.mkdir(output,{recursive:true});
const browser=await chromium.launch();
const report={origin,capturedAt:new Date().toISOString(),browser:browser.version(),visualStatus:'draft',screenshots:[],themes:{},consoleErrors:[],pageErrors:[]};

function contrast(foreground,background) {
 const luminance=color=>color.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
 const a=luminance(foreground),b=luminance(background);
 return Number(((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2));
}
try {
 for(const theme of ['light','dark']) {
  const context=await browser.newContext({viewport:{width:1280,height:880},deviceScaleFactor:1});
  await context.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  const page=await context.newPage();
  page.on('pageerror',error=>report.pageErrors.push({theme,message:error.message}));
  page.on('console',message=>{if(message.type()==='error')report.consoleErrors.push({theme,message:message.text()});});
  const metrics=report.themes[theme]={primary:{},buttonSizes:{},windows:{}};
  const capture=async(name,target)=>{
   await page.waitForTimeout(180);
   const filename=`${name}-${theme}.png`;
   if(target)await target.screenshot({path:path.join(output,filename)});
   else await page.screenshot({path:path.join(output,filename)});
   report.screenshots.push({file:filename,theme,viewport:page.viewportSize(),target:target?'control panel':'page'});
  };
  const navigate=async(name)=>{await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'}).click();await page.evaluate(()=>window.scrollTo(0,0));};
  const primaryMetrics=async(name,button)=>{
   const measurement=await button.evaluate(el=>{const style=getComputedStyle(el),rect=el.getBoundingClientRect();return {color:style.color,background:style.backgroundColor,opacity:style.opacity,width:rect.width,height:rect.height};});
   metrics.primary[name]={...measurement,contrast:contrast(measurement.color,measurement.background)};
  };
  await page.goto(origin);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await capture('projects');
  await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await capture('projects-select');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await capture('detail');
  await page.getByRole('button',{name:'关闭详情',exact:true}).click();await navigate('设置');await capture('settings');
  await navigate('组件实验室');await capture('components');
  const primary=page.getByTestId('state-primary'),buttons=page.getByTestId('button-states'),fields=page.getByTestId('field-states');
  await buttons.scrollIntoViewIfNeeded();await page.mouse.move(2,2);await page.waitForTimeout(180);await primaryMetrics('default',primary);
  const secondary=page.getByTestId('state-secondary');await secondary.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');
  await primary.hover();await page.waitForTimeout(180);await primaryMetrics('hover',primary);await capture('button-states',buttons);
  await primary.hover();await page.mouse.down();await page.waitForTimeout(180);await primaryMetrics('pressed',primary);await capture('button-pressed',buttons);await page.mouse.up();
  const previews=['preview-text','preview-icon-text','preview-small','preview-icon','preview-icon-small'];
  for(const id of previews)metrics.buttonSizes[id]={normal:await page.getByTestId(id).boundingBox()};
  await page.getByRole('switch',{name:'按钮加载中'}).check();
  for(const id of previews)metrics.buttonSizes[id].loading=await page.getByTestId(id).boundingBox();
  await page.getByRole('switch',{name:'按钮加载中'}).uncheck();
  const normalField=page.getByRole('textbox',{name:'名称',exact:true});await normalField.click();await capture('fields-mouse-focus',fields);
  await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await capture('fields-keyboard-focus',fields);
  await page.getByRole('textbox',{name:'错误名称',exact:true}).click();await capture('fields-invalid-focus',fields);
  await page.getByRole('combobox',{name:'默认类型',exact:true}).click();await page.getByRole('option',{name:'次要操作',exact:true}).hover();await capture('fields-select');await page.keyboard.press('Escape');
  await navigate('所有项目');await page.getByRole('button',{name:'新建项目',exact:true}).click();
  let dialog=page.getByRole('dialog');await expect(dialog.getByRole('textbox',{name:'项目名称',exact:true})).toBeFocused();await capture('create-dialog');
  await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await dialog.getByRole('textbox',{name:'项目名称',exact:true}).click();await capture('create-dialog-invalid');
  await dialog.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:'效率工具',exact:true}).hover();await capture('create-dialog-select');await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await page.setViewportSize({width:960,height:680});await page.evaluate(()=>window.scrollTo(0,0));await capture('projects-minimum');
  metrics.windows.minimum={documentOverflow:await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)};
  await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await capture('detail-minimum');await page.getByRole('button',{name:'关闭详情',exact:true}).click();
  await navigate('设置');await page.evaluate(()=>window.scrollTo(0,0));await capture('settings-minimum');
  await navigate('所有项目');await page.getByRole('button',{name:'新建项目',exact:true}).click();await capture('create-dialog-minimum');await page.keyboard.press('Escape');
  await navigate('组件实验室');await page.getByRole('button',{name:'打开长表单',exact:true}).click();await capture('long-dialog-minimum');
  dialog=page.getByRole('dialog');await dialog.locator('.ui-dialog-body').evaluate(el=>{el.scrollTop=el.scrollHeight;});await dialog.getByRole('combobox',{name:'底部类型',exact:true}).click();await capture('long-dialog-menu-minimum');
  metrics.windows.longDialogMenu=await page.getByRole('listbox').boundingBox();await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await context.close();
 }
 await fs.writeFile(path.join(output,'measurements.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({origin,screenshots:report.screenshots.length,consoleErrors:report.consoleErrors,pageErrors:report.pageErrors,primary:Object.fromEntries(Object.entries(report.themes).map(([theme,value])=>[theme,value.primary]))},null,2));
 if(report.pageErrors.length||report.consoleErrors.length)process.exitCode=1;
} finally {await browser.close();}
