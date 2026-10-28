import {chromium} from 'playwright';
import {expect} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeAuditReport} from './ui-audit-report.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const output=path.resolve(root,process.env.MONO_AUDIT_OUTPUT??'.local/ui-capture/output');
const origin=process.env.MONO_AUDIT_ORIGIN??'http://127.0.0.1:5173';
await fs.mkdir(output,{recursive:true});
const browser=await chromium.launch();
const report={origin,capturedAt:new Date().toISOString(),browser:browser.version(),rendering:'Full Workbench with installed React and Radix; real browser localStorage',nativeScreenshots:false,visualStatus:'draft',screenshots:[],themes:{},consoleErrors:[],pageErrors:[]};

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
  const navigate=async(name)=>{await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'}).click();await page.locator('.ui-main').evaluate(el=>{el.scrollTop=0;});};
  const primaryMetrics=async(name,button)=>{
   const measurement=await button.evaluate(el=>{const style=getComputedStyle(el),rect=el.getBoundingClientRect();return {color:style.color,background:style.backgroundColor,opacity:style.opacity,width:rect.width,height:rect.height};});
   metrics.primary[name]={...measurement,contrast:contrast(measurement.color,measurement.background)};
  };
  await page.goto(origin);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await capture('projects');
  await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await capture('projects-select');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await capture('detail');
  const detail=page.locator('.ui-dialog[data-placement=side]');
  await detail.getByRole('button',{name:'删除项目',exact:true}).click();await capture('delete-confirmation');
  await page.keyboard.press('Escape');await expect(detail.getByRole('button',{name:'删除项目',exact:true})).toBeFocused();
  await detail.getByRole('button',{name:'关闭',exact:true}).click();await navigate('设置');await capture('settings');
  const workspace=page.getByRole('textbox',{name:'工作区名称',exact:true}),save=page.getByRole('button',{name:'保存更改',exact:true});
  await expect(save).toBeDisabled();await workspace.fill(' ');await save.click();await expect(workspace).toBeFocused();await capture('settings-invalid');
  await workspace.fill('SuKit 工作区');await capture('settings-dirty');
  await page.evaluate(()=>{sessionStorage.setItem('test-fail-preferences','1');const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='mono-preferences'&&sessionStorage.getItem('test-fail-preferences'))throw new DOMException('Storage quota exceeded','QuotaExceededError');return original.call(this,key,value);};});
  await save.click();await expect(save).toBeEnabled();await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');await capture('settings-save-failed');
  await page.evaluate(()=>sessionStorage.removeItem('test-fail-preferences'));await save.click();await expect(save).toBeDisabled();await capture('settings-saved');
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
  await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'输入与搜索',exact:true}).click();
  const normalField=page.getByRole('textbox',{name:'名称',exact:true});await normalField.click();await capture('fields-mouse-focus',fields);
  await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await capture('fields-keyboard-focus',fields);
  await page.getByRole('textbox',{name:'错误名称',exact:true}).click();await capture('fields-invalid-focus',fields);
  await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
  await page.getByRole('combobox',{name:'默认类型',exact:true}).click();await page.getByRole('option',{name:'次要操作',exact:true}).hover();await capture('fields-select');await page.keyboard.press('Escape');
  await navigate('所有项目');await page.getByRole('button',{name:'新建项目',exact:true}).click();
  let dialog=page.getByRole('dialog');await expect(dialog.getByRole('textbox',{name:'项目名称',exact:true})).toBeFocused();await capture('create-dialog');
  await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await dialog.getByRole('textbox',{name:'项目名称',exact:true}).click();await capture('create-dialog-invalid');
  await dialog.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:'效率工具',exact:true}).hover();await capture('create-dialog-select');
  await page.getByRole('option',{name:'效率工具',exact:true}).click();await expect(dialog.getByRole('combobox',{name:'项目类型',exact:true})).toBeFocused();await capture('create-dialog-selected');await page.keyboard.press('Escape');
  await page.setViewportSize({width:960,height:680});await page.locator('.ui-main').evaluate(el=>{el.scrollTop=0;});await capture('projects-minimum');
  metrics.windows.minimum={documentOverflow:await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth||document.documentElement.scrollHeight>innerHeight),mainScrolls:await page.locator('.ui-main').evaluate(el=>el.scrollHeight>el.clientHeight)};
  await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await capture('detail-minimum');
  await detail.getByRole('button',{name:'删除项目',exact:true}).click();await capture('delete-confirmation-minimum');await page.keyboard.press('Escape');await detail.getByRole('button',{name:'关闭',exact:true}).click();
  await navigate('设置');await capture('settings-minimum');await save.scrollIntoViewIfNeeded();await capture('settings-minimum-actions');
  await navigate('所有项目');await page.getByRole('button',{name:'新建项目',exact:true}).click();await capture('create-dialog-minimum');await page.keyboard.press('Escape');
  await navigate('组件实验室');await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'提示与浮层',exact:true}).click();await page.getByRole('button',{name:'打开长表单',exact:true}).click();await capture('long-dialog-minimum');
  dialog=page.getByRole('dialog');await dialog.locator('.ui-dialog-body').evaluate(el=>{el.scrollTop=el.scrollHeight;});await dialog.getByRole('combobox',{name:'底部类型',exact:true}).click();await capture('long-dialog-menu-minimum');
  metrics.windows.longDialogMenu=await page.getByRole('listbox').boundingBox();await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await context.close();
 }
 await writeAuditReport(output, report, {
  verify: process.env.MONO_AUDIT_VERIFY_LOG,
  e2e: process.env.MONO_AUDIT_E2E_LOG,
  desktop: process.env.MONO_AUDIT_DESKTOP_LOG,
 });
 console.log(JSON.stringify({origin,screenshots:report.screenshots.length,consoleErrors:report.consoleErrors,pageErrors:report.pageErrors,primary:Object.fromEntries(Object.entries(report.themes).map(([theme,value])=>[theme,value.primary]))},null,2));
 if(report.pageErrors.length||report.consoleErrors.length)process.exitCode=1;
} finally {await browser.close();}
