import {test,expect,type Page,type Locator} from '@playwright/test';

const navigate=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'}).click();
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true}).click();
const size=(control:Locator)=>control.evaluate(el=>({width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height}));
const heights=(controls:Locator[])=>Promise.all(controls.map(async control=>(await size(control)).height));
const track=(control:Locator)=>control.evaluate(el=>{const track=el.nextElementSibling!,style=getComputedStyle(track),thumb=getComputedStyle(track,'::after');return {background:style.backgroundColor,thumb:thumb.backgroundColor,transform:thumb.transform,opacity:Number(style.opacity),shadow:style.boxShadow};});

for(const theme of ['light','dark'] as const){
 test.describe(`polish finish / ${theme}`,()=>{
  test.beforeEach(async({page})=>{await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');});

  test('compact preference changes rows, preserves control sizes and survives reload',async({page})=>{
   const listControls=[page.getByRole('button',{name:'新建项目',exact:true}),page.getByRole('searchbox'),page.getByRole('combobox',{name:'项目类型',exact:true}),page.locator('tbody .ui-button[data-icon-only]').first()];
   const originalHeights=await heights(listControls),rowHeight=(await size(page.locator('tbody tr').first())).height;
   await listControls[0].click();
   const dialog=page.getByRole('dialog');
   await dialog.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
   const dialogHeights=await heights([dialog.getByRole('textbox',{name:'项目名称',exact:true}),dialog.getByRole('combobox'),dialog.getByRole('button',{name:'新建项目',exact:true})]);
   await page.keyboard.press('Escape');await navigate(page,'设置');
   const settingsControls=[page.getByRole('textbox',{name:'工作区名称',exact:true}),page.getByRole('button',{name:'保存更改',exact:true}),page.getByRole('button',{name:'明亮',exact:true})];
   const settingsHeights=await heights(settingsControls);
   await page.getByRole('switch',{name:'紧凑列表',exact:true}).check();await settingsControls[1].click();
   expect(await heights(settingsControls)).toEqual(settingsHeights);
   await navigate(page,'所有项目');expect(await heights(listControls)).toEqual(originalHeights);
   expect((await size(page.locator('tbody tr').first())).height).toBeLessThan(rowHeight);
   for(const cell of await page.locator('tbody tr').first().locator('td:visible').all()){
    expect(await cell.evaluate(el=>Array.from(el.children).every(child=>{const a=child.getBoundingClientRect(),b=el.getBoundingClientRect();return a.top>=b.top&&a.bottom<=b.bottom;}))).toBe(true);
   }
   const action=await size(listControls[3]);expect(action.width).toBe(action.height);
   await listControls[0].click();await dialog.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});expect(await heights([dialog.getByRole('textbox',{name:'项目名称',exact:true}),dialog.getByRole('combobox'),dialog.getByRole('button',{name:'新建项目',exact:true})])).toEqual(dialogHeights);
   await page.keyboard.press('Escape');await page.reload();
   await expect(page.locator('[data-list-density]')).toHaveAttribute('data-list-density','compact');
   expect((await size(page.locator('tbody tr').first())).height).toBeLessThan(rowHeight);expect(await heights(listControls)).toEqual(originalHeights);
  });

  test('failed settings stay pending across navigation and feedback; retry writes the latest draft',async({page})=>{
   await navigate(page,'设置');const field=page.getByRole('textbox',{name:'工作区名称',exact:true}),save=page.getByRole('button',{name:'保存更改',exact:true});
   await field.fill('已持久化的工作区');await save.click();await expect(save).toBeDisabled();
   await expect(page.getByRole('status')).toHaveText('设置已保存，所有页面已应用。');
   await page.evaluate(()=>{
    sessionStorage.setItem('fail-preferences','1');const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='mono-preferences'&&sessionStorage.getItem('fail-preferences'))throw new DOMException('Injected test failure','QuotaExceededError');return original.call(this,key,value);};
   });
   await field.fill('已应用但未保存');await save.click();await expect(save).toBeEnabled();
   await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');await expect(page.locator('.ui-workspace')).toContainText('已应用但未保存');
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!).workspace)).toBe('已持久化的工作区');
   // Replace ordinary feedback as well as clearing it by navigation.
   await navigate(page,'组件实验室');await page.getByTestId('preview-text').click();await expect(page.getByRole('status').filter({hasText:'预览按钮已触发；调用方负责业务逻辑。'})).toBeVisible();
   await navigate(page,'设置');await expect(page.getByRole('alert')).toHaveText('设置已应用，但本地保存失败。');await expect(page.getByRole('status')).toHaveCount(0);
   await expect(field).toHaveValue('已应用但未保存');await expect(save).toBeEnabled();await expect(page.locator('.lab-settings-actions')).toContainText('本地保存失败');
   await field.fill('最新希望保存的工作区');await page.getByRole('switch',{name:'紧凑列表',exact:true}).check();await page.getByRole('switch',{name:'显示 UI 版本',exact:true}).uncheck();
   // Another failure must also keep the newest applied values when the page remounts.
   await save.click();await expect(save).toBeEnabled();await navigate(page,'所有项目');await navigate(page,'设置');await expect(field).toHaveValue('最新希望保存的工作区');
   await page.evaluate(()=>sessionStorage.removeItem('fail-preferences'));await save.click();await expect(save).toBeDisabled();
   await expect(page.getByRole('status')).toHaveText('设置已保存，所有页面已应用。');await expect(page.locator('.lab-settings-actions')).toContainText('没有未保存的更改');
   expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('mono-preferences')!))).toEqual({workspace:'最新希望保存的工作区',compact:true,showVersion:false});
   await page.reload();await expect(page.locator('.ui-workspace')).toContainText('最新希望保存的工作区');await expect(page.locator('[data-list-density]')).toHaveAttribute('data-list-density','compact');await expect(page.getByRole('columnheader',{name:'UI 版本'})).toHaveCount(0);
   await navigate(page,'设置');await expect(save).toBeDisabled();
  });

  test('retry remains available when the latest draft equals the last durable value',async({page})=>{
   await navigate(page,'设置');const field=page.getByRole('textbox',{name:'工作区名称',exact:true}),save=page.getByRole('button',{name:'保存更改',exact:true});
   await field.fill('持久化基线');await save.click();
   await page.evaluate(()=>{const original=Storage.prototype.setItem;let fail=true;Storage.prototype.setItem=function(key,value){if(this===localStorage&&key==='mono-preferences'&&fail){fail=false;throw new DOMException('Injected once','QuotaExceededError');}return original.call(this,key,value);};});
   await field.fill('失败的旧快照');await save.click();await field.fill('持久化基线');await expect(save).toBeEnabled();await save.click();await expect(save).toBeDisabled();
   await expect(page.locator('.ui-workspace')).toContainText('持久化基线');await page.reload();await expect(page.locator('.ui-workspace')).toContainText('持久化基线');
  });

  test('constrained buttons truncate labels, retain icons, accessible names, focus and loading dimensions',async({page})=>{
   await navigate(page,'组件实验室');const short=page.getByTestId('preview-text');
   expect(await short.locator('.ui-button-label').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   const ids=['boundary-chinese','boundary-icon','boundary-mixed','boundary-text','boundary-full'];
   const buttons=ids.map(id=>page.getByTestId(id)),before=await Promise.all(buttons.map(size));
   for(const button of buttons.slice(0,4)){
    const label=button.locator('.ui-button-label');await expect(label).toHaveCSS('text-overflow','ellipsis');
    expect(await label.evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(true);
    await expect(button).toHaveAccessibleName(await button.getAttribute('title')??'');
    expect((await size(button)).width).toBeLessThanOrEqual(220);
    expect(await button.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   }
   await expect(page.getByTestId('boundary-mixed').locator('strong')).toHaveText('导出');
   expect((await size(page.getByTestId('boundary-icon').locator('svg'))).width).toBe(16);
   expect((await size(page.getByTestId('boundary-full'))).width).toBe(220);
   const focused=page.getByTestId('boundary-icon');await focused.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(focused).toBeFocused();
   expect(await focused.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');await expect(focused).toHaveCSS('overflow','visible');
   await page.getByRole('switch',{name:'按钮加载中'}).check();
   expect(await Promise.all(buttons.map(size))).toEqual(before);
   for(const button of buttons){await expect(button).toHaveAttribute('aria-busy','true');await expect(button).toBeDisabled();}
   await expect(page.getByTestId('boundary-icon')).toHaveAccessibleName('SaveAllWorkspacePreferencesAndContinueWithoutInterruption');
   for(const id of ['preview-icon','preview-icon-small']){const icon=await size(page.getByTestId(id));expect(icon.width).toBe(icon.height);}
   await navigate(page,'所有项目');
   const count=page.getByRole('navigation',{name:'主导航'}).locator('small');await expect(count).toHaveText('7');
   expect(await count.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.closest('button')!.getBoundingClientRect();return a.left>=b.left&&a.right<=b.right&&el.scrollWidth<=el.clientWidth;})).toBe(true);
   await expect(page.getByRole('navigation',{name:'项目状态'}).locator('.ui-tab-count').first()).toHaveText('7');
  });

  test('Select differentiates selection and pointer or keyboard activity, including disabled items and dialogs',async({page})=>{
   await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog'),trigger=dialog.getByRole('combobox');await trigger.click();
   const selected=page.getByRole('option',{name:'桌面应用',exact:true}),other=page.getByRole('option',{name:'效率工具',exact:true});
   await other.hover();await expect(selected).not.toHaveAttribute('data-highlighted','');await expect(selected.locator('.ui-select-indicator')).toBeVisible();
   await expect(selected).toHaveCSS('background-color','rgba(0, 0, 0, 0)');await expect(other).toHaveAttribute('data-highlighted','');
   expect(await other.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
   await selected.hover();await expect(selected).toHaveAttribute('data-highlighted','');expect(await selected.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
   await page.keyboard.press('ArrowDown');await expect(other).toHaveAttribute('data-highlighted','');await expect(selected).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
   await page.keyboard.press('Enter');await expect(trigger).toContainText('效率工具');await expect(trigger).toBeFocused();await trigger.click();await page.keyboard.press('Escape');await expect(dialog).toBeVisible();await expect(trigger).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await expect(page.getByRole('button',{name:'新建项目',exact:true})).toBeFocused();
   await navigate(page,'组件实验室');await category(page,'提示与浮层');await page.getByRole('button',{name:'打开长表单',exact:true}).click();const form=page.getByRole('dialog');
   // Establish a settled pointer target before mixing hover and keyboard input.
   // A moving Dialog/Select can emit pointer-leave after hover has returned.
   await form.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
   await form.getByRole('combobox',{name:'表单类型',exact:true}).click();
   await page.getByRole('listbox').evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
   const disabled=page.getByRole('option',{name:'项目类型 3',exact:true});await expect(disabled).toHaveAttribute('data-disabled','');await disabled.hover();await expect(disabled).not.toHaveAttribute('data-highlighted','');await expect(disabled).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
   const second=page.getByRole('option',{name:'项目类型 2',exact:true});await second.hover();await expect(second).toBeFocused();await expect(second).toHaveAttribute('data-highlighted','');
   await page.keyboard.press('ArrowDown');await expect(page.getByRole('option',{name:'项目类型 4',exact:true})).toHaveAttribute('data-highlighted','');
   await page.keyboard.press('Escape');await expect(form).toBeVisible();await expect(form.getByRole('combobox',{name:'表单类型',exact:true})).toBeFocused();await page.keyboard.press('Escape');await expect(page.getByRole('button',{name:'打开长表单',exact:true})).toBeFocused();
  });

  test('Toggle thumb remains distinct in both states; keyboard and disabled feedback stay intact',async({page})=>{
   await navigate(page,'设置');const toggle=page.getByRole('switch',{name:'紧凑列表',exact:true});const before=await size(toggle),off=await track(toggle);
   expect(off.thumb).not.toBe(off.background);
   if(theme==='dark')expect(off.thumb).not.toBe(await page.evaluate(()=>{const probe=document.createElement('span');probe.style.color='var(--ui-surface)';document.body.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;}));
   await toggle.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');expect((await track(toggle)).shadow).not.toBe('none');
   await page.keyboard.press('Space');await expect(toggle).toBeChecked();await page.waitForTimeout(150);const on=await track(toggle);
   expect(on.background).not.toBe(off.background);expect(on.transform).not.toBe(off.transform);expect(await size(toggle)).toEqual(before);
   await page.keyboard.press('Space');await expect(toggle).not.toBeChecked();
   await navigate(page,'组件实验室');
   await category(page,'选择与切换');
   const disabledOff=page.getByRole('switch',{name:'禁用关闭',exact:true}),disabledOn=page.getByRole('switch',{name:'禁用开启',exact:true});
   for(const control of [disabledOff,disabledOn]){await expect(control).toBeDisabled();expect((await track(control)).opacity).toBeLessThan(off.opacity);expect(await size(control)).toEqual(before);}
   await expect(disabledOff).not.toBeChecked();await expect(disabledOn).toBeChecked();
  });

  test('long project names and descriptions retain two readable lines in both densities',async({page})=>{
   const samples=[{name:'W'.repeat(40),description:'LongProjectDescriptionWithoutBreaks'.repeat(5)},{name:'用于检查项目名称边界的长中文名称以及完整可访问文案',description:'用于验证说明的阅读层级与列表边界。'.repeat(8)}];
   for(const sample of samples){await page.getByRole('button',{name:'新建项目',exact:true}).click();const dialog=page.getByRole('dialog');await dialog.getByLabel('项目名称',{exact:true}).fill(sample.name);await dialog.getByLabel('描述（可选）').fill(sample.description);await dialog.getByRole('button',{name:'新建项目',exact:true}).click();await page.getByRole('button',{name:'返回所有项目',exact:true}).click();}
   for(const compact of [false,true]){
    if(compact){await navigate(page,'设置');await page.getByRole('switch',{name:'紧凑列表',exact:true}).check();await page.getByRole('button',{name:'保存更改',exact:true}).click();await navigate(page,'所有项目');}
    for(const width of [1280,960]){
     await page.setViewportSize({width,height:880});
     for(const sample of samples){const name=page.getByRole('button',{name:sample.name,exact:true});await expect(name).toHaveAccessibleName(sample.name);
      const identity=name.locator('..'),description=identity.locator('small');await expect(description).toHaveText(sample.description);
      expect(await identity.evaluate(el=>{const title=el.querySelector('button')!,description=el.querySelector('small')!,a=title.getBoundingClientRect(),b=description.getBoundingClientRect(),cell=el.closest('td')!.getBoundingClientRect();return parseFloat(getComputedStyle(title).fontSize)>parseFloat(getComputedStyle(description).fontSize)&&a.bottom<b.top&&a.top>=cell.top&&b.bottom<=cell.bottom;})).toBe(true);
     }
     expect(await page.locator('.ui-table-scroll').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    }
   }
  });
 });
}
