import {chromium} from 'playwright';
import {expect} from '@playwright/test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {initialRecords} from '../apps/ui-lab/src/model.mjs';

const phase=process.argv[2];
if(!['before','after'].includes(phase))throw new Error('Usage: node scripts/capture-polish-finish.mjs before|after');
const supplement=phase==='after'&&process.argv.includes('--supplement');
const output=path.resolve('preview/finish-20261021',phase);
await fs.mkdir(output,{recursive:true});
if(phase==='before')try{await fs.access(path.join(output,'measurements.json'));throw new Error(`Baseline already exists: ${output}`);}catch(error){if(error.code!=='ENOENT')throw error;}
const browser=await chromium.launch();
const report=supplement?JSON.parse(await fs.readFile(path.join(output,'measurements.json'),'utf8')):{phase,capturedAt:new Date().toISOString(),origin:'http://127.0.0.1:5173',browser:browser.version(),rendering:'Full Workbench, React/Radix, isolated browser profile with real localStorage',encoding:'PNG',visualStatus:'draft',screenshots:[],themes:{},errors:[]};
const longLabel='保存当前工作区的全部设置并继续处理未完成的项目 LongWorkspaceSettingsWithoutBreaks';
try{
 if(!supplement)for(const theme of ['light','dark']){
  const context=await browser.newContext({viewport:{width:1280,height:880},deviceScaleFactor:1});
  await context.addInitScript(({theme,records})=>{
   if(!sessionStorage.getItem('capture-seeded')){
    localStorage.setItem('mono-theme',theme);
    localStorage.setItem('mono-records-v1',JSON.stringify(records));
    localStorage.setItem('mono-preferences',JSON.stringify({workspace:'个人工作区',compact:false,showVersion:true}));
    sessionStorage.setItem('capture-seeded','1');
   }
  },{theme,records:initialRecords});
  const page=await context.newPage();
  page.on('pageerror',error=>report.errors.push({theme,message:error.message}));
  page.on('console',message=>{if(message.type()==='error')report.errors.push({theme,message:message.text()});});
  const metrics=report.themes[theme]={};
  const shot=async name=>{
   await page.waitForTimeout(180);
   const file=`${name}-${theme}.png`;
   await page.screenshot({path:path.join(output,file),type:'png'});
   report.screenshots.push({file,theme,viewport:page.viewportSize(),surface:'full browser application'});
  };
  const nav=async name=>{
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'}).click();
   await page.locator('.ui-main').evaluate(el=>{el.scrollTop=0;});
  };
  const listMetrics=async()=>({
   row:await page.locator('tbody tr').first().boundingBox(),
   controls:await Promise.all([page.getByRole('button',{name:'新建项目',exact:true}),page.getByRole('searchbox'),page.getByRole('combobox',{name:'项目类型',exact:true}),page.locator('tbody .ui-button[data-icon-only]').first()].map(control=>control.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})))),
   type:await page.locator('.ui-item-copy').first().evaluate(el=>Array.from(el.children).map(child=>{const style=getComputedStyle(child);return {font:style.fontSize,line:style.lineHeight,weight:style.fontWeight,color:style.color};})),
  });
  await page.goto(report.origin);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  metrics.comfortable=await listMetrics();await shot('projects');
  await page.setViewportSize({width:960,height:680});await shot('projects-minimum');await page.setViewportSize({width:1280,height:880});
  await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await shot('detail');await page.keyboard.press('Escape');
  await page.getByRole('button',{name:'新建项目',exact:true}).click();
  const dialog=page.getByRole('dialog');
  metrics.dialogControl=await dialog.getByRole('textbox',{name:'项目名称',exact:true}).boundingBox();
  await dialog.getByRole('combobox',{name:'项目类型',exact:true}).click();await page.getByRole('option',{name:'效率工具',exact:true}).hover();
  metrics.select=await page.getByRole('option').evaluateAll(items=>items.map(item=>({label:item.textContent,selected:item.getAttribute('data-state'),highlighted:item.hasAttribute('data-highlighted'),background:getComputedStyle(item).backgroundColor})));
  await shot('create-select');await page.keyboard.press('Escape');await page.keyboard.press('Escape');
  await nav('设置');await shot('settings');
  metrics.toggle=await page.locator('.ui-toggle-track').evaluateAll(tracks=>tracks.map(track=>({checked:track.previousElementSibling.checked,track:getComputedStyle(track).backgroundColor,thumb:getComputedStyle(track,'::after').backgroundColor})));
  const save=page.getByRole('button',{name:'保存更改',exact:true});
  await page.getByRole('switch',{name:'紧凑列表',exact:true}).check();await save.click();await nav('所有项目');
  metrics.compact=await listMetrics();await shot('projects-compact');
  await page.getByRole('button',{name:'新建项目',exact:true}).click();metrics.compactDialogControl=await dialog.getByRole('textbox',{name:'项目名称',exact:true}).boundingBox();await page.keyboard.press('Escape');
  await nav('设置');await page.getByRole('switch',{name:'紧凑列表',exact:true}).uncheck();await save.click();
  await nav('组件实验室');await shot('buttons-short');await page.getByRole('textbox',{name:'文字',exact:true}).fill(longLabel);
  const preview=page.getByTestId('preview-icon-text');await preview.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await shot('buttons-long-focus');
  if(await page.getByTestId('button-boundaries').count()){
   const boundary=page.getByTestId('boundary-icon');await boundary.scrollIntoViewIfNeeded();await boundary.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await shot('buttons-220-focus');
  }
  if(await page.getByRole('switch',{name:'禁用关闭',exact:true}).count()){
   const toggle=page.getByRole('switch',{name:'可用关闭',exact:true});await toggle.scrollIntoViewIfNeeded();await toggle.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await shot('toggle-states-focus');
  }
  await nav('设置');
  // Failure is confined to this disposable browser profile; real user storage is untouched.
  await page.evaluate(()=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='mono-preferences')throw new DOMException('Injected test failure','QuotaExceededError');return original.call(this,key,value);};});
  await page.getByRole('textbox',{name:'工作区名称',exact:true}).fill('保存失败后仍可重试');await save.click();await shot('settings-failed');
  await nav('所有项目');await nav('设置');metrics.retryAfterNavigation=await save.isEnabled();await shot('settings-return');
  await context.close();
 }
 if(phase==='after')for(const theme of ['light','dark']){
  const captures=[{name:'toggle-states-focus',compact:false,components:true},...[false,true].map(compact=>({name:compact?'projects-long-compact':'projects-long',compact,components:false}))];
  for(const capture of captures){
   const file=`${capture.name}-${theme}.png`;if(report.screenshots.some(shot=>shot.file===file))continue;
   const context=await browser.newContext({viewport:{width:1280,height:880},deviceScaleFactor:1});
   const records=[...initialRecords,
    {id:'long-chinese',name:'用于检查项目名称边界的长中文名称以及完整可访问文案',description:'用于验证说明的阅读层级与列表边界。'.repeat(8),kind:'桌面应用',status:'active',updated:'2026-10-21',version:'0.1.1'},
    {id:'long-english',name:'W'.repeat(40),description:'LongProjectDescriptionWithoutBreaks'.repeat(5),kind:'组件库',status:'draft',updated:'2026-10-21',version:'0.1.1'},
   ];
   await context.addInitScript(({theme,compact,records})=>{localStorage.setItem('mono-theme',theme);localStorage.setItem('mono-preferences',JSON.stringify({workspace:'个人工作区',compact,showVersion:true}));localStorage.setItem('mono-records-v1',JSON.stringify(records));},{theme,compact:capture.compact,records});
   const page=await context.newPage();page.on('pageerror',error=>report.errors.push({theme,message:error.message}));page.on('console',message=>{if(message.type()==='error')report.errors.push({theme,message:message.text()});});
   await page.goto(report.origin);
   if(capture.components){await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();const toggle=page.getByRole('switch',{name:'可用关闭',exact:true});await toggle.scrollIntoViewIfNeeded();await toggle.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');}
   await page.waitForTimeout(180);await page.screenshot({path:path.join(output,file),type:'png'});
   report.screenshots.push({file,theme,viewport:page.viewportSize(),surface:'full browser application',sample:capture.components?'component lab toggle states':'default records plus two synthetic long-text probes',capturedAt:new Date().toISOString()});
   await context.close();
  }
 }
 await fs.writeFile(path.join(output,'measurements.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify({phase,screenshots:report.screenshots.length,errors:report.errors,themes:report.themes},null,2));
 if(report.errors.length)process.exitCode=1;
}finally{await browser.close();}
