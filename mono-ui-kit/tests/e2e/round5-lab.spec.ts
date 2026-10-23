import {expect,test,type Page} from '@playwright/test';

const advancedTitle='高级参数：包含项目说明、份数与本地配置选择';
const trigger=(page:Page)=>page.getByRole('button',{name:advancedTitle,exact:true});
const advanced=(page:Page)=>page.getByTestId('folding-examples');
const configuration=(page:Page)=>page.getByRole('combobox',{name:'高级配置',exact:true});
const copies=(page:Page)=>page.getByRole('spinbutton',{name:'高级份数',exact:true});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
const content=(page:Page)=>page.getByTestId('simulated-content');
const region=(page:Page)=>content(page).getByRole('region',{name:'模拟内容区域',exact:true});
async function enter(page:Page,name='排列与分组'){
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();await category(page,name).click();
}
async function freeze(page:Page){await page.clock.install({time:new Date('2026-10-23T12:00:00Z')});await page.clock.pauseAt(new Date('2026-10-23T12:00:01Z'));}
async function outcome(page:Page,name:string){await content(page).getByRole('radio',{name,exact:true}).click();}
async function start(page:Page){await content(page).getByRole('button',{name:/^(开始模拟内容加载|重新加载模拟内容)$/}).click();}

test('advanced form really changes FormData and required participation when unmounted',async({page})=>{
 await enter(page);await page.getByRole('button',{name:'提交高级选项示例',exact:true}).click();
 await expect(page.getByLabel('高级表单 FormData',{exact:true})).toHaveText('[["title","本地折叠示例"],["includeDescription","yes"],["copies","3"],["configuration","compact"]]');
 await page.getByRole('button',{name:'清除高级配置选择',exact:true}).click();
 await page.getByRole('button',{name:'通过 requestSubmit 提交高级表单',exact:true}).click();
 await expect(configuration(page)).toBeFocused();await expect(page.getByLabel('高级表单提交次数',{exact:true})).toHaveText('1');
 await page.getByRole('button',{name:'外部收起高级选项',exact:true}).click();await expect(configuration(page)).toHaveCount(0);
 await page.getByRole('button',{name:'通过 requestSubmit 提交高级表单',exact:true}).click();
 await expect(page.getByLabel('高级表单提交次数',{exact:true})).toHaveText('2');await expect(page.getByLabel('高级表单 FormData',{exact:true})).toHaveText('[["title","本地折叠示例"]]');
 await page.getByRole('button',{name:'外部展开高级选项',exact:true}).click();await expect(configuration(page)).toHaveValue('');
 await configuration(page).click();await page.getByRole('option',{name:'简洁说明',exact:true}).click();
 await page.getByRole('form',{name:'高级选项示例表单'}).evaluate(form=>(form as HTMLFormElement).requestSubmit());await expect(page.getByLabel('高级表单提交次数',{exact:true})).toHaveText('3');
});

test('natural blur commits NumberField while direct program collapse discards draft and returns focus after unmount',async({page})=>{
 await freeze(page);await enter(page);await copies(page).fill('7');await trigger(page).click();
 await expect(trigger(page)).toBeFocused();await expect(page.getByLabel('高级参数已接受值',{exact:true})).toContainText('"copies":7');
 await trigger(page).click();await expect(copies(page)).toHaveValue('7');
 await page.getByRole('button',{name:'1 秒后程序收起高级选项',exact:true}).click();await copies(page).fill('12');await page.clock.runFor(1100);
 await expect(copies(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();await expect(page.getByLabel('高级参数已接受值',{exact:true})).toContainText('"copies":7');
 await trigger(page).click();await expect(copies(page)).toHaveValue('7');
});

test('controlled rejection keeps content mounted and disabled trigger preserves externally controlled state',async({page})=>{
 await enter(page);await page.getByRole('checkbox',{name:'拒绝高级选项切换请求',exact:true}).click();await trigger(page).click();
 await expect(trigger(page)).toHaveAttribute('aria-expanded','true');await expect(copies(page)).toHaveValue('3');await expect(page.getByLabel('高级选项切换请求',{exact:true})).toHaveText('已拒绝：收起');
 await page.getByRole('checkbox',{name:'禁用高级选项触发器',exact:true}).click();await expect(trigger(page)).toBeDisabled();await expect(configuration(page)).toBeVisible();
 const external=page.getByRole('button',{name:'外部收起高级选项',exact:true});await external.click();await expect(trigger(page)).toHaveAttribute('aria-expanded','false');await expect(external).toBeFocused();
 await page.getByRole('button',{name:'外部展开高级选项',exact:true}).click();await expect(trigger(page)).toBeDisabled();await expect(copies(page)).toHaveValue('3');
});

test('program collapse cleans real Combobox portal and query without stealing focus already outside',async({page})=>{
 await freeze(page);await enter(page);
 await page.getByRole('button',{name:'1 秒后程序收起高级选项',exact:true}).click();await configuration(page).fill('完整');await expect(page.getByRole('listbox')).toBeVisible();await page.clock.runFor(1100);
 await expect(page.getByRole('listbox')).toHaveCount(0);await expect(configuration(page)).toHaveCount(0);await expect(trigger(page)).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
 await trigger(page).click();await expect(configuration(page)).toHaveValue('简洁说明');await expect(configuration(page)).toHaveAttribute('aria-expanded','false');
 await page.getByRole('button',{name:'1 秒后程序收起高级选项',exact:true}).click();const outside=page.getByRole('textbox',{name:'基础标题',exact:true});await outside.focus();await page.clock.runFor(1100);await expect(outside).toBeFocused();
 await page.getByRole('button',{name:'外部展开高级选项',exact:true}).click();const delayed=page.getByRole('button',{name:'1 秒后程序收起高级选项',exact:true});await delayed.click();await expect(delayed).toBeFocused();await page.clock.runFor(1100);await expect(trigger(page)).toHaveAttribute('aria-expanded','false');await expect(delayed).toBeFocused();
});

test('Accordion headings navigate without switching and remain single-open or fully closed',async({page})=>{
 await enter(page);const accordion=page.getByTestId('accordion-examples'),first=accordion.getByRole('button',{name:'参数提交规则：区分父级已接受值、未提交草稿与当前参与表单的字段',exact:true}),second=accordion.getByRole('button',{name:'加载状态规则',exact:true});
 await expect(accordion.getByRole('heading',{level:3})).toHaveCount(3);await expect(first).toHaveAttribute('aria-expanded','true');await first.focus();await first.press('ArrowDown');await expect(second).toBeFocused();await expect(first).toHaveAttribute('aria-expanded','true');
 await second.press('Space');await expect(second).toBeFocused();await expect(second).toHaveAttribute('aria-expanded','true');await expect(first).toHaveAttribute('aria-expanded','false');
 await second.press('Space');await expect(page.getByLabel('分组说明当前 ID',{exact:true})).toHaveText('null（全部收起）');await second.press('Home');await expect(first).toBeFocused();await first.press('End');await expect(second).toBeFocused();
});

test('new Lab combinations preserve accepted values across categories and never alter real storage keys',async({page})=>{
 const preferences=JSON.stringify({workspace:'第五轮真实偏好保护',compact:true,showVersion:false});
 const records=JSON.stringify([{id:'round5',name:'第五轮保留记录',description:'验证原串不变',kind:'桌面应用',status:'active',updated:'2026-10-23',version:'0.1.0'}]);
 await page.addInitScript(({preferences,records})=>{localStorage.setItem('mono-preferences',preferences);localStorage.setItem('mono-records-v1',records);},{preferences,records});await enter(page);
 const before=await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1')}));expect(before).toEqual({preferences,records});
 await copies(page).fill('8');await copies(page).press('Enter');await configuration(page).click();await page.getByRole('option',{name:'包含完整参数与较长中文说明的本地配置',exact:true}).click();await page.getByRole('button',{name:'提交高级选项示例',exact:true}).click();await configuration(page).fill('未提交查询');
 await category(page,'状态与反馈').click();await expect(advanced(page)).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);await outcome(page,'空结果：没有匹配内容');await start(page);await expect(region(page)).toHaveAttribute('aria-busy','false');
 await category(page,'排列与分组').click();await expect(copies(page)).toHaveValue('8');await expect(configuration(page)).toHaveValue('包含完整参数与较长中文说明的本地配置');await expect(configuration(page)).toHaveAttribute('aria-expanded','false');await expect(page.getByLabel('高级表单 FormData',{exact:true})).toContainText('["copies","8"]');
 expect(await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1')}))).toEqual(before);
});

test('simulated content has one external loading status and real success, empty, persistent failure and current-condition retry',async({page})=>{
 await freeze(page);await enter(page,'状态与反馈');await start(page);await expect(region(page)).toHaveAttribute('aria-busy','true');await expect(content(page).locator('.ui-skeleton')).toHaveCount(3);
 await expect(content(page).getByRole('status')).toHaveCount(1);await expect(content(page).getByRole('alert')).toHaveCount(0);await expect(region(page).getByRole('status')).toHaveCount(0);await expect(content(page).getByRole('status')).toContainText('第 1 次：正在加载');
 await page.clock.runFor(1300);await expect(region(page)).toHaveAttribute('aria-busy','false');await expect(content(page).locator('.ui-skeleton')).toHaveCount(0);await expect(region(page).getByRole('listitem')).toHaveCount(3);
 await outcome(page,'空结果：没有匹配内容');await start(page);await page.clock.runFor(1300);await expect(region(page)).toHaveAttribute('aria-busy','false');await expect(region(page).getByRole('heading',{name:'没有匹配的示例内容'})).toBeVisible();
 await outcome(page,'失败：保持错误直到重试');await start(page);await page.clock.runFor(1300);await expect(region(page)).toHaveAttribute('aria-busy','false');await expect(region(page)).toContainText('模拟内容加载失败');await expect(content(page).locator('.ui-skeleton')).toHaveCount(0);await page.clock.runFor(15000);await expect(region(page)).toContainText('模拟内容加载失败');
 await content(page).getByRole('button',{name:'重试模拟内容加载',exact:true}).click();await page.clock.runFor(1300);await expect(region(page)).toContainText('模拟内容加载失败');await expect(content(page).getByLabel('内容加载次数',{exact:true})).toHaveText('4');
 await outcome(page,'成功：显示 3 条本地记录');await content(page).getByRole('button',{name:'重试模拟内容加载',exact:true}).click();await page.clock.runFor(1300);await expect(region(page).getByRole('listitem')).toHaveCount(3);await expect(content(page).getByRole('status')).toContainText('第 5 次：加载完成');await expect(content(page).getByRole('status')).toHaveCount(1);
});

test('rapid reload and category or main-page unmount invalidate old content timers and delayed collapses',async({page})=>{
 await freeze(page);await enter(page,'状态与反馈');await outcome(page,'失败：保持错误直到重试');await start(page);await page.clock.runFor(900);await outcome(page,'成功：显示 3 条本地记录');await start(page);await page.clock.runFor(400);await expect(region(page)).toHaveAttribute('aria-busy','true');await expect(content(page).getByRole('status')).toContainText('第 2 次：正在加载');await page.clock.runFor(900);await expect(region(page).getByRole('listitem')).toHaveCount(3);
 await start(page);await category(page,'排列与分组').click();await page.clock.runFor(2000);await category(page,'状态与反馈').click();await expect(content(page).getByRole('status')).toHaveText('等待开始模拟内容加载。');await expect(content(page).getByLabel('内容加载次数',{exact:true})).toHaveText('0');await expect(content(page).getByRole('radio',{name:'成功：显示 3 条本地记录',exact:true})).toHaveAttribute('aria-checked','true');
 await start(page);await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:/^所有项目/}).click();await page.clock.runFor(2000);await expect(content(page)).toHaveCount(0);
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室',exact:true}).click();await category(page,'排列与分组').click();await page.getByRole('button',{name:'1 秒后程序收起高级选项',exact:true}).click();await category(page,'按钮').click();await page.clock.runFor(2000);await category(page,'排列与分组').click();await expect(trigger(page)).toHaveAttribute('aria-expanded','true');
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`folding and loading keep long content within the page / ${theme} / ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width===960?680:880});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);
 await expect(trigger(page)).toHaveAttribute('aria-expanded','true');await trigger(page).focus();await expect(trigger(page)).toBeFocused();await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 await page.getByTestId('accordion-examples').getByRole('button',{name:'加载状态规则',exact:true}).click();expect(await advanced(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(await page.getByTestId('accordion-examples').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await category(page,'状态与反馈').click();await start(page);await expect(content(page).locator('.ui-skeleton')).toHaveCount(3);await page.emulateMedia({reducedMotion:'reduce'});for(const skeleton of await content(page).locator('.ui-skeleton').all())await expect(skeleton).toHaveCSS('animation-name','none');
 await expect(region(page)).toHaveAttribute('aria-busy','false');await expect(region(page).getByRole('listitem')).toHaveCount(3);expect(await content(page).evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(await page.locator('.ui-main').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);expect(await page.locator('html').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
});
