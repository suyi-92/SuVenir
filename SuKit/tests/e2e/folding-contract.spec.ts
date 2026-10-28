import path from 'node:path';
import {expect,test,type Page} from '@playwright/test';

const fixture=(query='')=>`/@fs/${path.resolve('tests/visual-fixtures/folding.html').replaceAll('\\','/')}?${query}`;
const output=(page:Page,label:string)=>page.locator(`output[aria-label="${label}"]`);
const title=(page:Page)=>page.locator('.ui-collapsible [data-ui-folding-trigger]');
const number=(page:Page)=>page.getByRole('spinbutton',{name:'高级份数',exact:true});
const combo=(page:Page)=>page.getByRole('combobox',{name:'高级项目',exact:true});
const first=(page:Page)=>page.getByRole('button',{name:'第一组参数提交规则',exact:true});
const second=(page:Page)=>page.getByRole('button',{name:'第二组加载状态规则',exact:true});
const parent=(page:Page,label:string)=>page.getByRole('button',{name:label,exact:true}).evaluate(button=>(button as HTMLButtonElement).click());
const data=(page:Page)=>page.locator('#folding-form').evaluate(form=>Object.fromEntries(new FormData(form as HTMLFormElement)));
const submit=(page:Page)=>page.locator('#folding-form').evaluate(form=>(form as HTMLFormElement).requestSubmit());

test('Collapsible uses shared named type=button with controlled state, relation and keyboard without form submission',async({page})=>{
 await page.goto(fixture('closed'));const trigger=title(page),id=await trigger.getAttribute('aria-controls');
 await expect(trigger).toHaveAccessibleName('高级选项');await expect(trigger).toHaveAttribute('type','button');await expect(trigger).toHaveClass('ui-button');
 await expect(page.locator(`[id="${id}"]`)).toBeHidden();await expect(number(page)).toHaveCount(0);
 await trigger.focus();await trigger.press('Enter');await expect(trigger).toHaveAttribute('aria-expanded','true');await expect(number(page)).toBeVisible();await expect(trigger).toBeFocused();
 await trigger.press('Space');await expect(trigger).toHaveAttribute('aria-expanded','false');await expect(number(page)).toHaveCount(0);await expect(trigger).toBeFocused();
 await expect(output(page,'折叠请求')).toHaveText('[true,false]');await expect(output(page,'折叠表单次数')).toHaveText('0');
});

test('rejected close keeps content mounted and actual expanded state without programmatic focus return',async({page})=>{
 await page.goto(fixture('reject'));await combo(page).fill('Beta');await expect(page.getByRole('listbox')).toBeVisible();
 // Enter/Space on the title produces a request; normal click may naturally move focus.
 await title(page).evaluate(button=>(button as HTMLButtonElement).click());
 await expect(output(page,'折叠请求')).toHaveText('[false]');await expect(title(page)).toHaveAttribute('aria-expanded','true');
 await expect(combo(page)).toBeFocused();await expect(combo(page)).toHaveValue('Beta');await expect(page.getByRole('listbox')).toBeVisible();
 await title(page).click();await expect(title(page)).toBeFocused();await expect(number(page)).toBeVisible();
});

test('disabled disclosure preserves parent-open fields and parent can still close with a local fallback',async({page})=>{
 await page.goto(fixture('disabled'));await expect(title(page)).toBeDisabled();await expect(number(page)).toBeVisible();
 await title(page).evaluate(button=>(button as HTMLButtonElement).click());await expect(output(page,'折叠请求')).toHaveText('[]');
 await number(page).focus();await parent(page,'父级直接收起');await expect(number(page)).toHaveCount(0);await expect(page.locator('.ui-collapsible')).toBeFocused();
 await parent(page,'父级展开');await expect(number(page)).toHaveValue('3');await expect(title(page)).toBeDisabled();
});

test('programmatic close discards NumberField draft before returning focus, while real prior blur keeps its established commit',async({page})=>{
 await page.goto(fixture());await number(page).fill('9');await parent(page,'父级直接收起');
 await expect(output(page,'数值请求')).toHaveText('[]');await expect(title(page)).toBeFocused();await expect(number(page)).toHaveCount(0);
 await page.getByRole('button',{name:'父级展开',exact:true}).click();await expect(number(page)).toHaveValue('3');
 await number(page).fill('8');await page.getByRole('button',{name:'正常点击外部收起',exact:true}).click();
 await expect(output(page,'数值请求')).toHaveText('[8]');await expect(page.getByRole('button',{name:'正常点击外部收起',exact:true})).toBeFocused();
 await parent(page,'父级展开');await expect(number(page)).toHaveValue('8');
});

test('closing owns only its focused content and retains an external field already focused',async({page})=>{
 await page.goto(fixture());const outside=page.getByRole('textbox',{name:'外部焦点目标',exact:true});await outside.focus();await parent(page,'父级直接收起');
 await expect(outside).toBeFocused();await expect(number(page)).toHaveCount(0);
});

test('FormData and real required validation track mounted fields, accepted values restore on reopen',async({page})=>{
 await page.goto(fixture('required'));expect(await data(page)).toEqual({include:'yes',copies:'3',project:'',outside:'outside-value'});
 await submit(page);await expect(output(page,'折叠表单次数')).toHaveText('0');await expect(combo(page)).toBeFocused();
 await parent(page,'父级直接收起');expect(await data(page)).toEqual({outside:'outside-value'});await submit(page);await expect(output(page,'折叠表单次数')).toHaveText('1');
 await parent(page,'父级展开');await expect(page.getByRole('checkbox',{name:'附加说明',exact:true})).toBeChecked();await expect(number(page)).toHaveValue('3');
 await submit(page);await expect(output(page,'折叠表单次数')).toHaveText('1');await combo(page).click();await page.getByRole('option',{name:'Beta 项目',exact:true}).click();
 await page.getByRole('button',{name:'提交折叠表单',exact:true}).click();await expect(output(page,'折叠表单次数')).toHaveText('2');expect(await data(page)).toEqual({include:'yes',copies:'3',project:'beta',outside:'outside-value'});
 await parent(page,'父级直接收起');await parent(page,'父级展开');await expect(combo(page)).toHaveValue('Beta 项目');
});

test('accepted parent close cleans actual Combobox portal and query without a residual pointer lock or old list',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture());
 await combo(page).fill('Beta');await expect(page.getByRole('listbox')).toBeVisible();const controls=await combo(page).getAttribute('aria-controls');
 await parent(page,'父级直接收起');await expect(page.locator(`[id="${controls}"]`)).toHaveCount(0);await expect(combo(page)).toHaveCount(0);await expect(title(page)).toBeFocused();
 expect(await page.locator('body').evaluate(body=>getComputedStyle(body).pointerEvents)).not.toBe('none');
 await page.getByRole('button',{name:'父级展开',exact:true}).click();await expect(combo(page)).toHaveValue('Alpha 项目');await expect(page.getByRole('listbox')).toHaveCount(0);
 await combo(page).click();await expect(page.getByRole('option')).toHaveCount(2);await page.keyboard.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(title(page)).toHaveAttribute('aria-expanded','true');expect(errors).toEqual([]);
});

test('actual related Combobox portal focus is recognized before its owner unmounts',async({page})=>{
 await page.goto(fixture());await combo(page).click();await page.getByRole('listbox').focus();await expect(page.getByRole('listbox')).toBeFocused();
 await parent(page,'父级直接收起');await expect(title(page)).toBeFocused();await expect(page.getByRole('listbox')).toHaveCount(0);
});

test('Accordion uses requested heading level, single-open/null requests, and title-only navigation skips disabled items',async({page})=>{
 await page.goto(fixture());await expect(page.getByRole('heading',{name:'第一组参数提交规则',level:4})).toBeVisible();
 expect(await page.locator('.ui-accordion .ui-folding-heading').evaluateAll(nodes=>nodes.every(node=>node.children.length===1&&node.firstElementChild?.tagName==='BUTTON'))).toBe(true);
 await first(page).focus();await first(page).press('ArrowDown');await expect(second(page)).toBeFocused();await expect(first(page)).toHaveAttribute('aria-expanded','true');await expect(output(page,'分组请求')).toHaveText('[]');
 await second(page).press('End');await expect(second(page)).toBeFocused();await second(page).press('ArrowDown');await expect(first(page)).toBeFocused();await first(page).press('End');await second(page).press('Home');await expect(first(page)).toBeFocused();
 await first(page).press('ArrowUp');await expect(second(page)).toBeFocused();await second(page).press('Enter');await expect(second(page)).toHaveAttribute('aria-expanded','true');await expect(first(page)).toHaveAttribute('aria-expanded','false');await expect(page.getByRole('textbox',{name:'分组内字段',exact:true})).toHaveCount(0);
 await second(page).press('Space');await expect(second(page)).toHaveAttribute('aria-expanded','false');await expect(output(page,'分组受控值')).toHaveText('null');await expect(output(page,'分组请求')).toHaveText('["loading",null]');
 await first(page).focus();await first(page).press('Tab');await expect(second(page)).toBeFocused();
});

test('Accordion rejection retains original subtree and new title focus, without submitting or resetting accepted field state',async({page})=>{
 await page.goto(fixture('reject'));await page.getByRole('spinbutton',{name:'分组份数',exact:true}).fill('7');await page.keyboard.press('Enter');
 await second(page).click();await expect(second(page)).toBeFocused();await expect(first(page)).toHaveAttribute('aria-expanded','true');await expect(page.getByRole('spinbutton',{name:'分组份数',exact:true})).toHaveValue('7');await expect(output(page,'分组请求')).toHaveText('["loading"]');
});

test('Accordion closing within content returns old available title, but a new title or outside field keeps focus',async({page})=>{
 await page.goto(fixture());const field=page.getByRole('textbox',{name:'分组内字段',exact:true});await field.focus();await parent(page,'父级切到第二组');await expect(first(page)).toBeFocused();
 await parent(page,'父级恢复第一组');await field.focus();await second(page).click();await expect(second(page)).toBeFocused();
 await parent(page,'父级恢复第一组');const outside=page.getByRole('textbox',{name:'外部焦点目标',exact:true});await outside.focus();await parent(page,'父级收起分组');await expect(outside).toBeFocused();
});

test('Accordion disabled-open and removal fallback retain parent authority and discard programmatic numeric draft',async({page})=>{
 await page.goto(fixture());const field=page.getByRole('spinbutton',{name:'分组份数',exact:true});await field.fill('9');await parent(page,'切换当前分组禁用');
 await expect(first(page)).toBeDisabled();await expect(field).toBeVisible();await parent(page,'父级收起分组');await expect(page.locator('.ui-accordion .ui-folding-item').first()).toBeFocused();await expect(output(page,'分组份数值')).toHaveText('5');
 await parent(page,'切换当前分组禁用');await parent(page,'父级恢复第一组');await field.focus();await parent(page,'移除第一组');await expect(page.locator('.ui-accordion')).toBeFocused();await expect(output(page,'分组受控值')).toHaveText('form');await expect(output(page,'分组请求')).toHaveText('[]');
 await parent(page,'父级展开禁用分组');await expect(page.getByText('父级仍可以展开此禁用分组。',{exact:true})).toBeVisible();
});

test('stable IDs survive reordering; unknown parent values and ambiguous identities neither auto-select nor emit requests',async({page})=>{
 await page.goto(fixture());await parent(page,'重排分组');await expect(first(page)).toHaveAttribute('aria-expanded','true');
 await page.getByRole('textbox',{name:'分组内字段',exact:true}).focus();await parent(page,'父级未知分组');await expect(first(page)).toBeFocused();await expect(page.locator('.ui-accordion [aria-expanded=true]')).toHaveCount(0);
 await parent(page,'注入异常身份');await expect(page.getByText('分组 ID 必须是唯一的非空字符串，异常分组已排除。',{exact:true})).toBeVisible();await expect(page.getByRole('button',{name:/空身份|歧义/})).toHaveCount(0);await expect(output(page,'分组请求')).toHaveText('[]');
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`folding long content wraps with usable shared focus and no horizontal overflow: ${theme}/${width}`,async({page})=>{
 await page.setViewportSize({width,height:680});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture('long&narrow'));
 await title(page).focus();await expect(title(page)).toBeFocused();await expect(title(page)).toHaveAttribute('aria-expanded','true');
 expect(await page.locator('[data-testid="folding-contract"]').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(await title(page).evaluate(el=>getComputedStyle(el).outlineStyle!=='none'||getComputedStyle(el).boxShadow!=='none')).toBe(true);
 await page.emulateMedia({reducedMotion:'reduce'});await title(page).press('Enter');await expect(number(page)).toHaveCount(0);await title(page).press('Enter');await expect(number(page)).toBeVisible();
});
