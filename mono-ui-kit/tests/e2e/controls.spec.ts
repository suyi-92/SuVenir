import {test,expect,type Locator} from '@playwright/test';

function rgb(color:string):number[] {
 if(color.startsWith('#'))return [1,3,5].map(start=>parseInt(color.slice(start,start+2),16));
 return color.match(/[\d.]+/g)!.slice(0,3).map(Number);
}
function contrast(foreground:string,background:string) {
 const luminance=(color:string)=>rgb(color).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
 const a=luminance(foreground),b=luminance(background);
 return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
}
async function colors(control:Locator) {
 return control.evaluate(el=>{const s=getComputedStyle(el);return {foreground:s.color,background:s.backgroundColor==='rgba(0, 0, 0, 0)'?getComputedStyle(document.documentElement).getPropertyValue('--ui-surface').trim():s.backgroundColor};});
}
async function resolvedToken(control:Locator,name:string) {
 return control.evaluate((el,name)=>{const probe=document.createElement('span');probe.style.color=`var(${name})`;el.parentElement!.append(probe);const color=getComputedStyle(probe).color;probe.remove();return color;},name);
}

for(const theme of ['light','dark'] as const) {
 test.describe(`${theme} control states`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
   await page.goto('/');
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();
  });
  test('all button variants remain readable on hover, press and keyboard focus',async({page})=>{
   for(const variant of ['primary','secondary','ghost','danger']) {
    const button=page.getByTestId(`state-${variant}`);
    await button.scrollIntoViewIfNeeded();
    const initial=await button.boundingBox();
    let palette=await colors(button);expect(contrast(palette.foreground,palette.background)).toBeGreaterThanOrEqual(4.5);
    await button.hover();await page.waitForTimeout(180);
    palette=await colors(button);expect(contrast(palette.foreground,palette.background)).toBeGreaterThanOrEqual(4.5);
    const hoverBackground=palette.background;
    await page.mouse.down();await page.waitForTimeout(180);
    palette=await colors(button);expect(contrast(palette.foreground,palette.background)).toBeGreaterThanOrEqual(4.5);
    expect(palette.background).not.toBe(hoverBackground);
    expect((await button.boundingBox())?.width).toBe(initial?.width);
    await page.mouse.up();
    await button.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');
    await expect(button).toBeFocused();
    expect(await button.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid');
   }
  });
  test('short, long, icon and text buttons keep their size while loading',async({page})=>{
   const buttons=['preview-text','preview-icon-text','preview-small','preview-icon','preview-icon-small'].map(id=>page.getByTestId(id));
   for(const label of ['继续','继续并保存当前工作区设置']) {
    await page.getByLabel('文字',{exact:true}).fill(label);
    const before=await Promise.all(buttons.map(button=>button.boundingBox()));
    await page.getByRole('switch',{name:'按钮加载中'}).check();
    for(let i=0;i<buttons.length;i++) {
     const after=await buttons[i].boundingBox();
     expect(after?.width).toBe(before[i]?.width);expect(after?.height).toBe(before[i]?.height);
     await expect(buttons[i]).toBeDisabled();await expect(buttons[i]).toHaveAttribute('aria-busy','true');
     expect(await buttons[i].evaluate(el=>getComputedStyle(el).opacity)).toBe('1');
    }
    await page.getByRole('switch',{name:'按钮加载中'}).uncheck();
   }
   for(const button of buttons.slice(3)) {const box=await button.boundingBox();expect(box?.width).toBe(box?.height);}
  });
  test('fields retain descriptions, distinguish disabled and readonly, and use an attached focus halo',async({page})=>{
   await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'输入与搜索',exact:true}).click();
   const field=page.getByRole('textbox',{name:'名称',exact:true}),invalid=page.getByRole('textbox',{name:'错误名称',exact:true});
   const normalBackground=await field.evaluate(el=>getComputedStyle(el).backgroundColor);
   await field.click();
   expect(await field.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('none');
   await expect(field).toHaveCSS('border-color',await resolvedToken(field,'--ui-field-focus-border'));
   expect(await field.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
   const normalShadow=await field.evaluate(el=>getComputedStyle(el).boxShadow);
   expect(normalShadow).not.toBe('none');
   await invalid.click();await expect(invalid).toHaveAttribute('aria-invalid','true');
   await expect(invalid).toHaveCSS('border-color',await resolvedToken(invalid,'--ui-danger'));
   expect(await invalid.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe(normalShadow);
   await expect(invalid).toHaveAccessibleDescription('名称应保持唯一。 这个名称已存在。');
   await expect(invalid).toHaveAttribute('required','');
   const disabled=page.getByRole('textbox',{name:'禁用名称',exact:true}),readonly=page.getByRole('textbox',{name:'只读名称',exact:true});
   await expect(disabled).toBeDisabled();await expect(readonly).toHaveAttribute('readonly','');
   expect(await disabled.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(normalBackground);
   await expect(disabled).toHaveCSS('background-color',await resolvedToken(disabled,'--ui-disabled-bg'));
   await readonly.click();await expect(readonly).toBeFocused();
   const area=page.getByRole('textbox',{name:'错误说明',exact:true});
   await area.click();await expect(area).toHaveAccessibleDescription('请简要描述用途。 请补充项目用途。');
   const shadow=await area.evaluate(el=>getComputedStyle(el).boxShadow);expect(shadow).not.toBe('none');expect(shadow).not.toBe(normalShadow);
   await page.emulateMedia({forcedColors:'active'});await field.focus();
   expect(await field.evaluate(el=>getComputedStyle(el).outlineStyle)).toBe('solid');
   await invalid.focus();await expect(invalid).toHaveCSS('outline-style','solid');await expect(invalid).toHaveCSS('box-shadow','none');
  });
 });
}
