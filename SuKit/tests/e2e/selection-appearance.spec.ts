import {test,expect,type Locator} from '@playwright/test';

async function token(control:Locator,name:string){return control.evaluate((element,name)=>{const probe=document.createElement('span');probe.style.color=`var(${name})`;element.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;},name);}
async function keyboardFocus(control:Locator){await control.focus();await control.page().keyboard.press('Tab');await control.page().keyboard.press('Shift+Tab');await expect(control).toBeFocused();}

for(const theme of ['light','dark'] as const){
 test.describe(`selection appearance / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'选择与切换',exact:true}).click();
  });
  test('shared normal, hover, keyboard focus, mixed, disabled and forced-color states',async({page})=>{
   const normal=page.getByRole('checkbox',{name:'未选示例',exact:true}),mixed=page.getByRole('checkbox',{name:'半选示例',exact:true});
   await normal.scrollIntoViewIfNeeded();const before=await normal.boundingBox();
   await normal.hover();await expect(normal).toHaveCSS('border-color',await token(normal,'--ui-field-hover-border'));
   await keyboardFocus(normal);expect(await normal.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
   const after=await normal.boundingBox();expect(after?.width).toBe(before?.width);expect(after?.height).toBe(before?.height);
   await expect(mixed).toHaveAttribute('aria-checked','mixed');await expect(mixed.locator('.ui-checkbox-dash')).toBeVisible();
   await expect(page.getByRole('checkbox',{name:'禁用半选',exact:true})).toBeDisabled();
   const invalid=page.getByRole('checkbox',{name:'错误复选框',exact:true});await keyboardFocus(invalid);
   await expect(invalid).toHaveCSS('border-color',await token(invalid,'--ui-danger'));await expect(invalid).toHaveAccessibleDescription('示例说明与错误同时关联。 请先确认此项。');
   const radio=page.getByRole('radiogroup',{name:'内容展示（参数示例）',exact:true}).getByRole('radio',{name:'摘要',exact:true});
   await radio.scrollIntoViewIfNeeded();await radio.hover();await expect(radio).toHaveCSS('border-color',await token(radio,'--ui-primary-hover'));
   await keyboardFocus(radio);expect(await radio.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
   await page.emulateMedia({forcedColors:'active'});await keyboardFocus(normal);await expect(normal).toHaveCSS('outline-style','solid');await expect(normal).toHaveCSS('box-shadow','none');
   await keyboardFocus(invalid);await expect(invalid).toHaveCSS('outline-style','solid');await expect(invalid).toHaveCSS('box-shadow','none');
   await keyboardFocus(radio);await expect(radio).toHaveCSS('outline-style','solid');await expect(radio).toHaveCSS('box-shadow','none');
  });
  test('long option labels, inline form errors and shared field/button alignment fit desktop widths',async({page})=>{
   const form=page.getByTestId('selection-form'),group=form.getByRole('radiogroup',{name:'示例展示方式',exact:true});
   await form.getByRole('button',{name:'提交示例',exact:true}).click();await expect(group).toHaveAttribute('aria-invalid','true');
   await expect(group).toHaveAccessibleDescription('先直接提交可查看错误状态，再选择一项。 请选择示例展示方式。');await expect(group.getByRole('radio').first()).toBeFocused();
   await expect(group.getByRole('radio').first()).toHaveCSS('border-color',await token(group,'--ui-danger'));
   for(const width of [1280,960]){
    await page.setViewportSize({width,height:width===960?680:880});
    for(const target of [page.getByTestId('checkbox-examples'),page.getByTestId('radio-examples'),form]){
     await target.scrollIntoViewIfNeeded();expect(await target.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
     expect(await page.evaluate(()=>document.documentElement.scrollHeight<=innerHeight)).toBe(true);
    }
    const field=await form.getByRole('textbox',{name:'示例标题',exact:true}).boundingBox(),submit=await form.getByRole('button',{name:'提交示例',exact:true}).boundingBox(),radio=await group.getByRole('radio').first().boundingBox();
    expect(Math.abs(field!.x-submit!.x)).toBeLessThan(1);expect(Math.abs(field!.x-radio!.x)).toBeLessThan(1);
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
   }
   await group.getByRole('radio',{name:'显示完整名称和详细说明',exact:true}).click();await expect(form.getByRole('alert')).toHaveCount(0);
   await form.getByRole('button',{name:'提交示例'}).click();await expect(form.getByText(/"display":"detail"/)).toBeVisible();
  });
 });
}
