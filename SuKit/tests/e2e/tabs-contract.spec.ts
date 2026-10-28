import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/tabs.html').replaceAll('\\','/')}?${query}`;
const output=(page:Page,label:string)=>page.locator(`output[aria-label="${label}"]`);
const tab=(page:Page,label:string)=>page.getByRole('tab',{name:label,exact:true});
const number=(page:Page)=>page.getByRole('spinbutton',{name:'标签份数',exact:true});
const combo=(page:Page)=>page.getByRole('combobox',{name:'标签项目',exact:true});
const parent=(page:Page,label:string)=>page.getByRole('button',{name:label,exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
const data=(page:Page)=>page.locator('#tabs-form').evaluate(form=>Object.fromEntries(new FormData(form as HTMLFormElement)));

test('Tabs has named linked semantics and shared non-submit buttons; manual keyboard roves and only activates on Enter/Space',async({page})=>{
 await page.goto(fixture());await expect(page.getByRole('tablist',{name:'内容参数示例'})).toHaveAttribute('aria-orientation','horizontal');
 for(const label of ['参数','预览','说明','禁用入口']){
  const trigger=tab(page,label);await expect(trigger).toHaveClass('ui-button');await expect(trigger).toHaveAttribute('type','button');
  const id=await trigger.getAttribute('id'),controls=await trigger.getAttribute('aria-controls');expect(controls?.includes(' ')).toBe(false);
  await expect(page.locator(`[id="${controls}"]`)).toHaveAttribute('aria-labelledby',id!);
 }
 await tab(page,'参数').focus();await page.keyboard.press('ArrowRight');await expect(tab(page,'预览')).toBeFocused();
 await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await expect(number(page)).toBeVisible();await expect(output(page,'Tabs请求')).toHaveText('[]');
 await page.keyboard.press('End');await expect(tab(page,'说明')).toBeFocused();await page.keyboard.press('ArrowRight');await expect(tab(page,'参数')).toBeFocused();
 await page.keyboard.press('ArrowLeft');await expect(tab(page,'说明')).toBeFocused();await page.keyboard.press('Home');await expect(tab(page,'参数')).toBeFocused();
 await page.keyboard.press('ArrowDown');await expect(tab(page,'参数')).toBeFocused();await page.keyboard.press('ArrowUp');await expect(tab(page,'参数')).toBeFocused();
 await page.keyboard.press('ArrowRight');await expect(tab(page,'预览')).toBeFocused();await page.keyboard.press('Enter');await expect(tab(page,'预览')).toHaveAttribute('aria-selected','true');await expect(tab(page,'预览')).toBeFocused();
 await page.keyboard.press('ArrowRight');await expect(tab(page,'说明')).toBeFocused();await page.keyboard.press('Space');await expect(tab(page,'说明')).toHaveAttribute('aria-selected','true');await expect(tab(page,'说明')).toBeFocused();
 await expect(output(page,'Tabs请求')).toHaveText('["preview","description with space"]');await expect(output(page,'Tabs提交次数')).toHaveText('0');
 await page.keyboard.press('Enter');await expect(output(page,'Tabs请求')).toHaveText('["preview","description with space"]');
});

test('focus, hover, rerender and cancelled mouse-down do not request selection; completed click requests once',async({page})=>{
 await page.goto(fixture());await tab(page,'预览').hover();await tab(page,'预览').focus();await parent(page,'重排标签');await expect(output(page,'Tabs请求')).toHaveText('[]');
 const trigger=tab(page,'预览'),bounds=await trigger.boundingBox();await page.mouse.move(bounds!.x+10,bounds!.y+10);await page.mouse.down();
 await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await expect(output(page,'Tabs请求')).toHaveText('[]');
 await page.mouse.move(1,1);await page.mouse.up();await expect(output(page,'Tabs请求')).toHaveText('[]');
 await trigger.click();await expect(output(page,'Tabs请求')).toHaveText('["preview"]');await expect(trigger).toBeFocused();await expect(number(page)).toHaveCount(0);
});

test('one Tab stop enters labels; active controls and pure-text panel have natural forward/backward exits',async({page})=>{
 await page.goto(fixture());await page.getByRole('button',{name:'标签组之前',exact:true}).focus();await page.keyboard.press('Tab');await expect(tab(page,'参数')).toBeFocused();
 await page.keyboard.press('Tab');await expect(number(page)).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(tab(page,'参数')).toBeFocused();
 await tab(page,'预览').click();const panel=page.getByRole('tabpanel',{name:'预览',exact:true});await expect(panel).toHaveAttribute('tabindex','0');
 await page.keyboard.press('Tab');await expect(panel).toBeFocused();await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'外部表单字段',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(panel).toBeFocused();await page.keyboard.press('Shift+Tab');await expect(tab(page,'预览')).toBeFocused();
});

test('controlled rejection keeps old subtree, validation state, query and draft, while requested label may keep normal focus',async({page})=>{
 await page.goto(fixture('reject'));await number(page).fill('9');await tab(page,'预览').evaluate(button=>(button as HTMLButtonElement).click());
 await expect(number(page)).toBeFocused();await expect(number(page)).toHaveValue('9');await expect(output(page,'Tabs数值请求')).toHaveText('[]');
 await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await expect(output(page,'Tabs请求')).toHaveText('["preview"]');
 await combo(page).fill('Beta');await tab(page,'说明').evaluate(button=>(button as HTMLButtonElement).click());
 await expect(combo(page)).toBeFocused();await expect(combo(page)).toHaveValue('Beta');await expect(page.getByRole('listbox')).toBeVisible();
 await page.keyboard.press('Escape');await tab(page,'预览').click();await expect(tab(page,'预览')).toBeFocused();await expect(number(page)).toBeVisible();
});

test('programmatic switch unmounts numeric draft before restoring new tab focus; real prior blur still submits normally',async({page})=>{
 await page.goto(fixture());await number(page).fill('9');await parent(page,'父级预览');await expect(number(page)).toHaveCount(0);await expect(tab(page,'预览')).toBeFocused();
 await expect(output(page,'Tabs数值请求')).toHaveText('[]');await parent(page,'父级参数');await expect(number(page)).toHaveValue('3');
 await number(page).fill('8');await tab(page,'预览').click();await expect(output(page,'Tabs数值请求')).toHaveText('[8]');await expect(tab(page,'预览')).toBeFocused();
 await parent(page,'父级参数');await expect(number(page)).toHaveValue('8');
 await number(page).fill('7');await page.getByRole('button',{name:'自然失焦切换',exact:true}).click();await expect(output(page,'Tabs数值请求')).toHaveText('[8,7]');
 await expect(page.getByRole('button',{name:'自然失焦切换',exact:true})).toBeFocused();
});

test('programmatic switch cleans actual Combobox Portal/query/pointers and accepted selection restores',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture());
 await combo(page).fill('Beta');await expect(page.getByRole('listbox')).toBeVisible();const controls=await combo(page).getAttribute('aria-controls');
 await page.getByRole('listbox').focus();await parent(page,'父级预览');await expect(page.locator(`[id="${controls}"]`)).toHaveCount(0);await expect(tab(page,'预览')).toBeFocused();
 expect(await page.locator('body').evaluate(body=>getComputedStyle(body).pointerEvents)).not.toBe('none');
 await parent(page,'父级参数');await expect(combo(page)).toHaveValue('Alpha 项目');await combo(page).click();await expect(page.getByRole('option')).toHaveCount(2);
 await page.getByRole('option',{name:'Beta 项目',exact:true}).click();await parent(page,'父级预览');await parent(page,'父级参数');await expect(combo(page)).toHaveValue('Beta 项目');expect(errors).toEqual([]);
});

test('parent switches preserve outside focus and newly mounted autofocus target',async({page})=>{
 await page.goto(fixture());const outside=page.getByRole('textbox',{name:'标签外部焦点',exact:true});await outside.focus();await parent(page,'父级预览');await expect(outside).toBeFocused();
 await parent(page,'父级参数');await number(page).fill('9');await parent(page,'父级自动焦点说明');await expect(page.getByRole('textbox',{name:'新面板自动焦点',exact:true})).toBeFocused();
 await expect(output(page,'Tabs数值请求')).toHaveText('[]');
});

test('native FormData and requestSubmit only include mounted fields and required constraints',async({page})=>{
 await page.goto(fixture('required'));expect(await data(page)).toEqual({copies:'3',project:'',outside:'outside-value'});
 await page.locator('#tabs-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());await expect(output(page,'Tabs提交次数')).toHaveText('0');await expect(combo(page)).toBeFocused();
 await parent(page,'父级预览');expect(await data(page)).toEqual({outside:'outside-value'});await page.locator('#tabs-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());await expect(output(page,'Tabs提交次数')).toHaveText('1');
 await parent(page,'父级参数');await combo(page).click();await page.getByRole('option',{name:'Beta 项目',exact:true}).click();
 await page.locator('#tabs-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());await expect(output(page,'Tabs提交次数')).toHaveText('2');expect(await data(page)).toEqual({copies:'3',project:'beta',outside:'outside-value'});
 await parent(page,'父级空值');expect(await data(page)).toEqual({outside:'outside-value'});await parent(page,'父级参数');await expect(combo(page)).toHaveValue('Beta 项目');await expect(number(page)).toHaveValue('3');
});

test('null, invalid, removed and empty active identities show no arbitrary panel or corrective callback, retaining usable entrance',async({page})=>{
 await page.goto(fixture('null'));await expect(page.getByRole('tabpanel')).toHaveCount(0);await expect(output(page,'Tabs请求')).toHaveText('[]');
 await page.getByRole('button',{name:'标签组之前',exact:true}).focus();await page.keyboard.press('Tab');await expect(tab(page,'参数')).toBeFocused();
 await parent(page,'父级参数');await number(page).fill('9');await parent(page,'移除参数');await expect(number(page)).toHaveCount(0);await expect(tab(page,'预览')).toBeFocused();
 await expect(output(page,'Tabs父值')).toHaveText('parameters');await expect(output(page,'Tabs数值请求')).toHaveText('[]');await expect(page.getByRole('tabpanel')).toHaveCount(0);
 await parent(page,'父级未知');await expect(page.getByRole('tabpanel')).toHaveCount(0);await parent(page,'清空标签');await expect(page.getByRole('tab')).toHaveCount(0);
 await expect(page.locator('.ui-content-tabs')).toBeFocused();await expect(output(page,'Tabs请求')).toHaveText('[]');
});

test('duplicate and empty identities are diagnosed and all ambiguous entries excluded; order follows stable identity',async({page})=>{
 await page.goto(fixture());await number(page).fill('7');await page.keyboard.press('Enter');await parent(page,'重排标签');
 await expect(number(page)).toHaveValue('7');await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await parent(page,'注入异常身份');
 await expect(page.getByText('标签 value 必须是唯一的非空字符串，异常标签已排除。')).toBeVisible();await expect(page.getByRole('tab')).toHaveCount(4);
 await expect(page.getByText('排除歧义一',{exact:true})).toHaveCount(0);await expect(page.getByText('排除空身份',{exact:true})).toHaveCount(0);await expect(output(page,'Tabs请求')).toHaveText('[]');
});

test('panel entrance updates when a child independently adds/removes or disables its last control',async({page})=>{
 await page.goto(fixture('dynamic'));await tab(page,'预览').click();const panel=page.getByRole('tabpanel',{name:'预览',exact:true});
 await expect(panel).toHaveAttribute('tabindex','-1');await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'动态面板字段',exact:true})).toBeFocused();
 await page.keyboard.press('F2');await expect(panel).toHaveAttribute('tabindex','0');await tab(page,'预览').focus();await page.keyboard.press('Tab');await expect(panel).toBeFocused();
 await page.keyboard.press('F2');await expect(page.getByRole('textbox',{name:'动态禁用字段',exact:true})).toBeDisabled();await expect(panel).toHaveAttribute('tabindex','0');
 await page.keyboard.press('F2');await expect(panel).toHaveAttribute('tabindex','-1');await tab(page,'预览').focus();await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'动态面板字段',exact:true})).toBeFocused();
});

test('repeated labels retain independent stable identities and nested tab focus survives outer rerender',async({page})=>{
 await page.goto(fixture('duplicate-label'));await expect(page.getByRole('tab',{name:'参数',exact:true})).toHaveCount(2);
 const preview=page.locator('[data-ui-tabs-trigger="preview"]');await preview.click();await expect(output(page,'Tabs父值')).toHaveText('preview');await parent(page,'重排标签');await expect(preview).toHaveAttribute('aria-selected','true');
 await page.goto(fixture('nested'));await tab(page,'说明').click();const inner=tab(page,'内部二');await inner.focus();await parent(page,'切换拒绝');await expect(inner).toBeFocused();
 await inner.press('Enter');await expect(inner).toBeFocused();await expect(inner).toHaveAttribute('aria-selected','true');await expect(tab(page,'说明')).toHaveAttribute('aria-selected','true');
});

test('disabled initial/external/current values still display live fields and never request a replacement',async({page})=>{
 await page.goto(fixture('disabled'));await expect(tab(page,'禁用入口')).toBeDisabled();await expect(tab(page,'禁用入口')).toHaveAttribute('aria-selected','true');await expect(page.getByRole('textbox',{name:'禁用项可用字段',exact:true})).toBeEnabled();
 expect(await data(page)).toEqual({'disabled-panel':'parent-authority',outside:'outside-value'});await parent(page,'父级参数');await parent(page,'切换参数禁用');
 await expect(tab(page,'参数')).toBeDisabled();await expect(number(page)).toBeEnabled();await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');
 await parent(page,'切换全部禁用');await expect(page.getByRole('tab')).toHaveCount(4);await expect(number(page)).toBeVisible();await parent(page,'父级禁用项');await expect(page.getByRole('textbox',{name:'禁用项可用字段',exact:true})).toBeEnabled();
 await expect(output(page,'Tabs请求')).toHaveText('[]');
});

test('disabling/removing focused label restores an available tab or named local fallback without activating it',async({page})=>{
 await page.goto(fixture());await tab(page,'参数').focus();await parent(page,'切换参数禁用');await expect(tab(page,'预览')).toBeFocused();await expect(number(page)).toBeVisible();
 await expect(tab(page,'参数')).toHaveAttribute('aria-selected','true');await parent(page,'切换全部禁用');await expect(page.locator('.ui-content-tabs')).toBeFocused();
 await expect(page.locator('.ui-content-tabs')).toHaveAccessibleName('内容参数示例');await expect(number(page)).toBeVisible();await expect(output(page,'Tabs请求')).toHaveText('[]');
 await parent(page,'父级预览');await expect(page.getByRole('tabpanel',{name:'预览',exact:true})).toBeVisible();await expect(output(page,'Tabs请求')).toHaveText('[]');
 await parent(page,'切换全部禁用');await parent(page,'切换参数禁用');await parent(page,'父级参数');await tab(page,'参数').focus();await parent(page,'移除参数');
 await expect(tab(page,'预览')).toBeFocused();await expect(page.getByRole('tabpanel')).toHaveCount(0);await expect(output(page,'Tabs父值')).toHaveText('parameters');await expect(output(page,'Tabs请求')).toHaveText('[]');
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`long labels and panels stay within a narrow local scroller with visible keyboard focus, ${theme} ${width}`,async({page})=>{
 await page.setViewportSize({width,height:680});await page.emulateMedia({reducedMotion:'reduce'});await page.goto(fixture('long&narrow'));
 await page.locator('html').evaluate((node,theme)=>node.setAttribute('data-theme',theme),theme);
 const list=page.getByRole('tablist',{name:'内容参数示例'});await page.getByRole('tab').first().focus();await page.keyboard.press('End');await expect(tab(page,'说明')).toBeFocused();
 expect(await list.evaluate(node=>node.scrollWidth>node.clientWidth)).toBe(true);
 const visible=await tab(page,'说明').evaluate(node=>{const tab=node.getBoundingClientRect(),list=node.closest('[role="tablist"]')!.getBoundingClientRect();return tab.left>=list.left-1&&tab.right<=list.right+1;});expect(visible).toBe(true);
 await page.keyboard.press('Enter');await expect(page.getByRole('tabpanel',{name:'说明',exact:true})).toBeVisible();
 expect(await page.locator('html').evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
 const colors=await tab(page,'说明').evaluate(node=>({color:getComputedStyle(node).color,background:getComputedStyle(node).backgroundColor}));expect(colors.color).not.toBe(colors.background);
});
