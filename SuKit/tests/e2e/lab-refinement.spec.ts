import {test,expect,type Page,type Locator} from '@playwright/test';

const navigate=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click();
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true}).click();
const box=async(control:Locator)=>(await control.boundingBox())!;
const fieldOf=(control:Locator)=>control.locator('xpath=ancestor::div[contains(@class,"ui-field")][1]');
async function clickLabelSpace(page:Page,control:Locator){
 const field=fieldOf(control),label=field.locator('label'),bounds=await box(field),labelBounds=await box(label);
 expect(labelBounds.width).toBeLessThan(bounds.width-20);
 await page.mouse.click(bounds.x+bounds.width-8,labelBounds.y+labelBounds.height/2);
}

for(const theme of ['light','dark'] as const){
 test.describe(`lab refinement / ${theme}`,()=>{
  test.beforeEach(async({page})=>{
   await page.addInitScript(theme=>{if(!localStorage.getItem('mono-theme'))localStorage.setItem('mono-theme',theme);},theme);
   await page.goto('/');await navigate(page,'组件实验室');
  });

  test('labels focus fields; blank label space and outside space blur text inputs without losing values',async({page})=>{
   await category(page,'输入与搜索');
   for(const name of ['名称','错误名称','只读名称','项目说明','错误说明','只读说明']){
    const input=page.getByRole('textbox',{name,exact:true});await input.scrollIntoViewIfNeeded();
    await fieldOf(input).locator('label').click();await expect(input).toBeFocused();
    const value=await input.inputValue();await clickLabelSpace(page,input);await expect(input).not.toBeFocused();
    await expect(input).toHaveCSS('box-shadow','none');await expect(input).toHaveValue(value);
    await input.click();await expect(input).toBeFocused();
    const heading=fieldOf(input).locator('xpath=ancestor::section[1]').locator('h2');
    await heading.click();await expect(input).not.toBeFocused();
   }
   // Real settings use the same field, including a hidden label.
   await navigate(page,'设置');const workspace=page.getByRole('textbox',{name:'工作区名称',exact:true});
   await workspace.fill('会话草稿');await workspace.click();await expect(workspace).toBeFocused();
   await page.getByRole('heading',{name:'设置',exact:true}).click();await expect(workspace).not.toBeFocused();await expect(workspace).toHaveValue('会话草稿');
  });

  test('SearchField clears back to the input and blurs on outside space in lab and projects',async({page})=>{
   await category(page,'输入与搜索');
   const search=page.getByRole('searchbox',{name:'搜索示例',exact:true});
   await search.fill('Mono 搜索');await page.getByRole('button',{name:'清除搜索',exact:true}).click();
   await expect(search).toHaveValue('');await expect(search).toBeFocused();
   await page.getByRole('heading',{name:'SearchField / 搜索',exact:true}).click();await expect(search).not.toBeFocused();await expect(search).toHaveCSS('box-shadow','none');
   await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:/^所有项目/}).click();
   const projectSearch=page.getByRole('searchbox');await projectSearch.fill('Mono');await projectSearch.click();
   await page.getByRole('heading',{name:'所有项目',exact:true}).click();await expect(projectSearch).not.toBeFocused();await expect(projectSearch).toHaveValue('Mono');
  });

  test('Select outside dismissal removes trigger focus while Escape and selection restore it',async({page})=>{
   await category(page,'选择与切换');
   const trigger=page.getByRole('combobox',{name:'空值类型',exact:true});await trigger.scrollIntoViewIfNeeded();
   const heading=page.getByRole('heading',{name:'SelectField / 下拉选择',exact:true}),bounds=await box(heading);await trigger.click();
   await page.mouse.click(bounds.x+5,bounds.y+5);await expect(page.getByRole('listbox')).not.toBeVisible();
   await expect(trigger).not.toBeFocused();await expect(trigger).toHaveCSS('box-shadow','none');await expect(trigger).toHaveText('全部类型');
   await trigger.click();await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).not.toBeVisible();await expect(trigger).toBeFocused();
   await page.keyboard.press('Space');await expect(page.getByRole('option',{name:'全部类型',exact:true})).toBeFocused();
   await page.keyboard.press('ArrowDown');await expect(page.getByRole('option',{name:'桌面应用',exact:true})).toBeFocused();await page.keyboard.press('Enter');
   await expect(trigger).toHaveText('桌面应用');await expect(trigger).toBeFocused();
   await category(page,'提示与浮层');
   await page.getByRole('button',{name:'打开弹窗',exact:true}).click();
   const dialog=page.getByRole('dialog'),inner=dialog.getByRole('combobox');
   const title=await box(dialog.getByRole('heading'));await inner.click();await page.mouse.click(title.x+4,title.y+4);
   await expect(page.getByRole('listbox')).not.toBeVisible();await expect(inner).not.toBeFocused();await expect(dialog).toBeVisible();
   await inner.click();await page.keyboard.press('Escape');await expect(inner).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();
  });

  test('Select, centered Dialog and side Dialog play both entering and leaving animations',async({page})=>{
   await category(page,'选择与切换');
   await page.emulateMedia({reducedMotion:'no-preference'});
   await page.evaluate(()=>{
    const names:string[]=[];(window as typeof window & {labMotion:string[]}).labMotion=names;
    document.addEventListener('animationstart',event=>names.push(event.animationName));
   });
   const trigger=page.getByRole('combobox',{name:'空值类型',exact:true});await trigger.click();await expect(page.getByRole('listbox')).toBeVisible();
   await page.getByRole('listbox').evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
   await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).not.toBeVisible();
   await category(page,'提示与浮层');
   for(const name of ['打开弹窗','打开侧层']){
    const open=page.getByRole('button',{name,exact:true});await open.click();const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
    await dialog.evaluate(async el=>{await Promise.all(el.getAnimations().map(animation=>animation.finished));});
    await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(open).toBeFocused();
   }
   const names=await page.evaluate(()=>(window as typeof window & {labMotion:string[]}).labMotion);
   expect(names).toEqual(expect.arrayContaining(['ui-select-in','ui-select-out','ui-dialog-in','ui-dialog-out','ui-drawer-in','ui-drawer-out','ui-overlay-in','ui-overlay-out']));
   await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
  });

  test('Notice has five readable semantic tones and emphasized titles; static examples do not announce',async({page})=>{
   await category(page,'状态与反馈');
   const notices=page.locator('#lab-feedback .ui-notice');await expect(notices).toHaveCount(5);
   const colors:string[]=[];
   for(const notice of await notices.all()){
    await expect(notice).not.toHaveAttribute('role');await expect(notice.locator('.ui-notice-title')).toBeVisible();await expect(notice.locator('.ui-notice-title')).toHaveCSS('font-weight','600');
    colors.push(await notice.evaluate(el=>getComputedStyle(el).backgroundColor));
    const contrast=await notice.evaluate(el=>{
     const luminance=(color:string)=>color.match(/[\d.]+/g)!.slice(0,3).map(Number).map(value=>{value/=255;return value<=.04045?value/12.92:((value+.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[.2126,.7152,.0722][index]!,0);
     const style=getComputedStyle(el),a=luminance(style.color),b=luminance(style.backgroundColor);
     return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
    });
    expect(contrast).toBeGreaterThanOrEqual(4.5);
    expect(await notice.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   }
   expect(new Set(colors).size).toBe(5);
   await category(page,'按钮');
   await page.getByTestId('preview-text').click();await expect(page.locator('.ui-notice[role="status"]')).toHaveText('预览按钮已触发；调用方负责业务逻辑。');
  });

  test('component navigation covers existing controls and layout; aligned rows fit normal and narrow windows',async({page})=>{
   await expect(page.getByRole('navigation',{name:'组件分类'}).getByRole('button')).toHaveCount(8);
   await expect(page.locator('.ui-pattern-card')).toHaveCount(0);
   await category(page,'文字与图标');await expect(page.locator('#lab-display .lab-icon-grid svg')).toHaveCount(31);
   for(const name of ['columns','rows','grip'])await expect(page.locator('#lab-display .lab-icon-grid').getByText(name,{exact:true})).toBeVisible();
   await category(page,'输入与搜索');await expect(page.getByRole('searchbox',{name:'搜索示例'})).toHaveCount(1);await expect(page.locator('#lab-display')).toHaveCount(0);
   await category(page,'选择与切换');await expect(page.getByRole('navigation',{name:'页签示例'})).toHaveCount(1);await expect(page.getByRole('searchbox',{name:'搜索示例'})).toHaveCount(0);
   await category(page,'数据展示');
   await expect(page.getByRole('table',{name:'组件实验室表格示例'})).toHaveCount(1);
   await category(page,'按钮');
   const text=await box(page.getByRole('textbox',{name:'文字',exact:true})),select=await box(page.getByRole('combobox',{name:'外观',exact:true}));
   const slots=await page.locator('.lab-control-toggle>div').all();
   expect(Math.abs(text.y-select.y)).toBeLessThan(1);
   for(const slot of slots){const rect=await box(slot);expect(Math.abs(rect.y+rect.height/2-(text.y+text.height/2))).toBeLessThan(1);}
   for(const width of [1280,960]){
    await page.setViewportSize({width,height:width===960?680:880});
    await category(page,'按钮');
    const centerDelta=await page.getByTestId('button-size-comparison').evaluate(el=>{
     const primary=el.querySelector('[data-testid="preview-text"]')!.getBoundingClientRect(),icon=el.querySelector('[data-testid="preview-icon-text"]')!.getBoundingClientRect();
     return Math.abs(primary.y+primary.height/2-icon.y-icon.height/2);
    });
    expect(centerDelta).toBeLessThan(1);
    await page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name:'数据展示',exact:true}).click();
    await expect.poll(async()=>{
     const section=await box(page.locator('#lab-data')),nav=await box(page.getByRole('navigation',{name:'组件分类'}));
     return section.y>=nav.y+nav.height-1&&section.y<680;
    }).toBe(true);
    await expect(page.locator('.ui-topbar')).toBeInViewport();await expect(page.getByRole('navigation',{name:'组件分类'})).toBeInViewport();
    expect(await page.evaluate(()=>document.documentElement.scrollTop)).toBe(0);
    expect(await page.locator('main').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
   }
  });

  test('theme changes interpolate colors and preserve the current example state',async({page})=>{
   await page.emulateMedia({reducedMotion:'no-preference'});
   await page.getByRole('textbox',{name:'文字',exact:true}).fill('仍保留的文字');
   await page.evaluate(()=>{
    const changes:{theme:string|undefined;transition:string}[]=[];
    (window as typeof window & {labThemeChanges:typeof changes}).labThemeChanges=changes;
    new MutationObserver(()=>{if(document.documentElement.dataset.themeChanging)changes.push({theme:document.documentElement.dataset.theme,transition:getComputedStyle(document.body).transitionProperty});}).observe(document.documentElement,{attributes:true});
   });
   const next=theme==='light'?'dark':'light';await page.locator('.ui-topbar').getByRole('button',{name:theme==='light'?'切换深色模式':'切换浅色模式',exact:true}).click();
   await expect(page.locator('html')).toHaveAttribute('data-theme',next);await expect(page.getByTestId('preview-text')).toHaveText('仍保留的文字');
   const changes=await page.evaluate(()=>(window as typeof window & {labThemeChanges:{theme:string;transition:string}[]}).labThemeChanges);
   expect(changes.some(change=>change.theme===next&&change.transition.includes('background-color'))).toBe(true);
   await expect(page.locator('html')).not.toHaveAttribute('data-theme-changing');
   await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme',next);await expect(page.locator('html')).not.toHaveAttribute('data-theme-changing');
  });
 });
}

test('reduced motion avoids theme fades and reduces overlay animation while retaining focus behavior',async({page})=>{
 await page.emulateMedia({reducedMotion:'reduce'});await page.goto('/');await navigate(page,'组件实验室');
 await page.locator('.ui-topbar').getByRole('button',{name:'切换深色模式',exact:true}).click();await expect(page.locator('html')).toHaveAttribute('data-theme','dark');await expect(page.locator('html')).not.toHaveAttribute('data-theme-changing');
 await expect(page.locator('body')).toHaveCSS('transition-duration','0s');
 await category(page,'选择与切换');
 const trigger=page.getByRole('combobox',{name:'空值类型',exact:true});await trigger.click();
 expect(await page.getByRole('listbox').evaluate(el=>parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(.01);
 await page.keyboard.press('Escape');await expect(trigger).toBeFocused();
 await category(page,'提示与浮层');
 const open=page.getByRole('button',{name:'打开弹窗',exact:true});await open.click();
 const dialog=page.getByRole('dialog');expect(await dialog.evaluate(el=>parseFloat(getComputedStyle(el).animationDuration))).toBeLessThan(.01);
 await page.keyboard.press('Escape');await expect(dialog).not.toBeVisible();await expect(open).toBeFocused();
});
