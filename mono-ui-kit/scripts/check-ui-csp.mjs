import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {expect} from '@playwright/test';
import fs from 'node:fs/promises';

const root=new URL('../',import.meta.url);
const lab=JSON.parse(await fs.readFile(new URL('apps/ui-lab/src-tauri/tauri.conf.json',root),'utf8'));
const template=JSON.parse(await fs.readFile(new URL('templates/desktop/src-tauri/tauri.conf.json',root),'utf8'));
assert.equal(lab.app.security.csp,template.app.security.csp);
const origin=process.env.MONO_CSP_ORIGIN??'http://127.0.0.1:5174';
const result={origin,csp:lab.app.security.csp,scope:'Built web assets in Chromium with the configured production CSP; not native Tauri/WebView2.',themes:{}};
const browser=await chromium.launch();
try {
 for(const theme of ['light','dark']) {
  const context=await browser.newContext({viewport:{width:1280,height:880}});
  await context.addInitScript(theme=>{
   localStorage.setItem('mono-theme',theme);
   window.monoCspViolations=[];
   document.addEventListener('securitypolicyviolation',event=>window.monoCspViolations.push({directive:event.violatedDirective,blocked:event.blockedURI}));
  },theme);
  const page=await context.newPage(),errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.route(origin+'/',async route=>{
   const response=await route.fetch();
   await route.fulfill({response,headers:{...response.headers(),'content-security-policy':lab.app.security.csp}});
  });
  await page.goto(origin);await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await page.getByRole('combobox',{name:'项目类型',exact:true}).click();await expect(page.getByRole('listbox')).toBeVisible();await page.keyboard.press('Escape');
  const trigger=page.getByRole('button',{name:'新建项目',exact:true});await trigger.click();
  const dialog=page.getByRole('dialog');await expect(dialog.getByRole('textbox',{name:'项目名称',exact:true})).toBeFocused();
  await dialog.getByRole('combobox',{name:'项目类型',exact:true}).click();await expect(page.getByRole('listbox')).toBeVisible();
  const menuBounds=await page.getByRole('listbox').boundingBox();assert.ok(menuBounds.x>0&&menuBounds.y>0);
  await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
  const violations=await page.evaluate(()=>window.monoCspViolations);
  assert.deepEqual(violations,[]);assert.deepEqual(errors,[]);
  result.themes[theme]={violations,errors,menuBounds};await context.close();
 }
 const output=new URL('.local/csp-check/output/',root);
 await fs.mkdir(output,{recursive:true});
 await fs.writeFile(new URL('production-csp.json',output),JSON.stringify(result,null,2)+'\n');
 console.log(JSON.stringify(result,null,2));
} finally {await browser.close();}
