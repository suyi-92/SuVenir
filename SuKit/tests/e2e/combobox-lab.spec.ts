import {expect,test,type Locator,type Page} from '@playwright/test';

const field=(page:Page)=>page.getByRole('combobox',{name:'本地项目',exact:true});
const example=(page:Page)=>page.getByTestId('combobox-examples');
const submit=(page:Page)=>page.getByRole('button',{name:'提交本地项目选择',exact:true});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
async function enter(page:Page){
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'组件实验室'}).click();await category(page,'输入与搜索').click();
 await expect(field(page)).toHaveValue('界面组件工作区');
}
async function choose(page:Page,query:string,option:string,index=0){
 await field(page).fill(query);await page.getByRole('option',{name:option,exact:true}).nth(index).click();
}
async function realClick(page:Page,target:Locator){
 await target.scrollIntoViewIfNeeded();const box=await target.boundingBox();expect(box).not.toBeNull();
 const point={x:box!.x+box!.width/2,y:box!.y+box!.height/2};
 expect(await target.evaluate((element,point)=>{const hit=document.elementFromPoint(point.x,point.y);return !!hit&&(hit===element||element.contains(hit));},point)).toBe(true);
 await page.mouse.click(point.x,point.y);
}

test('Lab submits the stable ID for duplicate labels and NumberField through the actual form',async({page})=>{
 await enter(page);await field(page).click();await expect(page.getByRole('option')).toHaveCount(16);
 await field(page).fill('研究报告');await expect(page.getByRole('option')).toHaveCount(2);await page.getByRole('option',{name:'研究报告',exact:true}).nth(1).click();
 await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-report-b');await expect(field(page)).toHaveValue('研究报告');
 const copies=page.getByRole('spinbutton',{name:'本地项目份数',exact:true});await copies.fill('6');await copies.press('Enter');await submit(page).click();
 await expect(page.getByLabel('本地项目FormData',{exact:true})).toHaveText('[["projectId","project-report-b"],["copies","6"]]');
 await expect(page.getByLabel('本地项目提交结果',{exact:true})).toHaveText('ID：project-report-b · 标签：研究报告 · 份数：6');
 await expect(page.getByLabel('本地项目提交次数',{exact:true})).toHaveText('1');
});

test('query, activity and empty results never become a submitted project',async({page})=>{
 await enter(page);await field(page).click();await field(page).press('ArrowDown');
 await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');
 await field(page).fill('找不到的项目 xyz');await expect(page.getByRole('option')).toHaveCount(0);await field(page).press('Enter');
 await expect(page.getByLabel('本地项目提交次数',{exact:true})).toHaveText('0');await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');
 await page.getByRole('form',{name:'本地项目选择表单',exact:true}).evaluate(form=>(form as HTMLFormElement).requestSubmit());
 await expect(page.getByLabel('本地项目FormData',{exact:true})).toHaveText('[["projectId","project-ui"],["copies","3"]]');
 await realClick(page,page.getByRole('spinbutton',{name:'本地项目份数',exact:true}));
 await expect(field(page)).toHaveValue('界面组件工作区');
 await field(page).fill('API');await field(page).fill('');await expect(page.getByRole('option')).toHaveCount(16);await field(page).press('Escape');
 await expect(field(page)).toHaveValue('界面组件工作区');await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');
});

test('controlled rejection keeps display and FormData consistent for selection and explicit clearing',async({page})=>{
 await enter(page);await page.getByRole('checkbox',{name:'拒绝项目选择请求'}).click();await choose(page,'api','API 工具台');
 await expect(field(page)).toHaveValue('界面组件工作区');await expect(page.getByLabel('项目选择请求',{exact:true})).toHaveText('已拒绝：project-api');
 await page.getByRole('button',{name:'清除本地项目选择',exact:true}).click();await expect(field(page)).toHaveValue('界面组件工作区');
 await expect(page.getByLabel('项目选择请求',{exact:true})).toHaveText('已拒绝：null（清除选择）');await submit(page).click();
 await expect(page.getByLabel('本地项目FormData',{exact:true})).toHaveText('[["projectId","project-ui"],["copies","3"]]');
 await page.getByRole('checkbox',{name:'拒绝项目选择请求'}).click();await choose(page,'api','API 工具台');
 await expect(field(page)).toHaveValue('API 工具台');await page.getByRole('button',{name:'外部重置项目选择'}).click();
 await expect(field(page)).toHaveValue('界面组件工作区');await expect(page.getByRole('spinbutton',{name:'本地项目份数',exact:true})).toHaveValue('3');
});

test('explicit clearing and a removed option fail required while label replacement follows the same ID',async({page})=>{
 await enter(page);await submit(page).click();await page.getByRole('button',{name:'替换当前候选标签'}).click();
 await expect(field(page)).toHaveValue('界面组件工作区（标签已更新）');await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');
 await page.getByRole('button',{name:'移除当前候选'}).click();await expect(field(page)).toHaveValue('当前选项不可用');
 await submit(page).click();await expect(page.getByLabel('本地项目提交次数',{exact:true})).toHaveText('1');await expect(field(page)).toBeFocused();
 await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');
 await page.getByRole('button',{name:'恢复全部候选'}).click();await expect(field(page)).toHaveValue('界面组件工作区');
 await page.getByRole('button',{name:'清除本地项目选择',exact:true}).click();await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('null');
 await submit(page).click();await expect(page.getByLabel('本地项目提交次数',{exact:true})).toHaveText('1');await expect(field(page)).toBeFocused();
 await page.getByRole('button',{name:'外部重置项目选择'}).click();await submit(page).click();await expect(page.getByLabel('本地项目提交次数',{exact:true})).toHaveText('2');
});

test('real form reset requests mounted values and rejected reset retains the controlled selection',async({page})=>{
 await enter(page);await choose(page,'api','API 工具台');const copies=page.getByRole('spinbutton',{name:'本地项目份数',exact:true});
 await copies.fill('8');await copies.press('Enter');await page.getByRole('button',{name:'重置本地表单',exact:true}).click();
 await expect(field(page)).toHaveValue('界面组件工作区');await expect(copies).toHaveValue('3');
 await choose(page,'api','API 工具台');await page.getByRole('checkbox',{name:'拒绝项目选择请求'}).click();await page.getByRole('button',{name:'重置本地表单',exact:true}).click();
 await expect(field(page)).toHaveValue('API 工具台');await expect(page.getByLabel('项目选择请求',{exact:true})).toHaveText('已拒绝：project-ui');
});

test('category changes preserve sample values and remove query / list state without writing application storage',async({page})=>{
 const preferences=JSON.stringify({workspace:'Combobox 存档保护工作区',compact:true,showVersion:false});
 await page.addInitScript(preferences=>localStorage.setItem('mono-preferences',preferences),preferences);
 await enter(page);const before=await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}));
 expect(before.preferences).not.toBeNull();expect(before.preferences).toBe(preferences);
 await choose(page,'api','API 工具台');await page.getByRole('spinbutton',{name:'本地项目份数',exact:true}).fill('7');await submit(page).click();
 await field(page).fill('尚未提交');await category(page,'按钮').click();await expect(example(page)).toHaveCount(0);await expect(page.getByRole('listbox')).toHaveCount(0);
 await category(page,'输入与搜索').click();await expect(field(page)).toHaveValue('API 工具台');await expect(field(page)).toHaveAttribute('aria-expanded','false');
 await expect(page.getByRole('spinbutton',{name:'本地项目份数',exact:true})).toHaveValue('7');
 await expect(page.getByLabel('本地项目提交结果',{exact:true})).toContainText('ID：project-api');
 expect(await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}))).toEqual(before);
});

test('Dialog uses its real form, native outside click and one Escape per layer with return focus',async({page})=>{
 await enter(page);const trigger=page.getByRole('button',{name:'打开项目选择组合弹窗',exact:true});await trigger.click();
 const dialog=page.getByRole('dialog',{name:'本地项目选择组合弹窗',exact:true}),input=dialog.getByRole('combobox',{name:'弹窗项目',exact:true});
 await input.fill('API');await page.getByRole('option',{name:'API 工具台',exact:true}).click();await dialog.getByRole('button',{name:'提交弹窗项目选择',exact:true}).click();
 await expect(dialog.getByLabel('弹窗项目FormData',{exact:true})).toHaveText('[["projectId","project-api"],["copies","3"]]');
 await input.fill('项目');const native=dialog.getByRole('textbox',{name:'弹窗原生输入',exact:true});await realClick(page,native);
 await expect(native).toBeFocused();await native.fill('一次点击后输入');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(dialog).toHaveAttribute('data-state','open');
 await input.fill('未提交查询');await input.press('Escape');await expect(input).toHaveValue('API 工具台');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(dialog).toHaveAttribute('data-state','open');
 await input.press('Escape');await expect(dialog).toHaveCount(0);await expect(trigger).toBeFocused();await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
});

test('simulated composition does not select, submit or close Dialog before the final non-composing Escape',async({page})=>{
 await enter(page);await page.getByRole('button',{name:'打开项目选择组合弹窗',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'本地项目选择组合弹窗',exact:true}),input=dialog.getByRole('combobox',{name:'弹窗项目',exact:true});
 await input.focus();await input.dispatchEvent('compositionstart',{data:''});await input.fill('项目');
 for(const key of ['ArrowDown','Enter','Escape'])await input.dispatchEvent('keydown',{key,code:key,isComposing:true,bubbles:true});
 await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-ui');await expect(dialog.getByLabel('弹窗项目提交次数',{exact:true})).toHaveText('0');await expect(dialog).toHaveAttribute('data-state','open');
 await input.dispatchEvent('compositionend',{data:'项目'});await input.press('Escape');await expect(page.getByRole('listbox')).toHaveCount(0);await expect(dialog).toHaveAttribute('data-state','open');
 await input.press('Escape');await expect(dialog).toHaveCount(0);
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`Lab candidate list and long labels stay usable / ${theme} / ${width}`,async({page})=>{
 await page.setViewportSize({width,height:width===960?680:880});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);
 await field(page).scrollIntoViewIfNeeded();await field(page).click();const list=page.getByRole('listbox');await expect(list).toBeVisible();
 const bounds=(await list.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.y).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);expect(bounds.y+bounds.height).toBeLessThanOrEqual(width===960?680:880);
 await field(page).fill('长中文');const long=page.getByRole('option');await expect(long).toHaveCount(1);expect(await long.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 await realClick(page,long);await expect(page.getByLabel('项目受控 ID',{exact:true})).toHaveText('project-long');await field(page).click();
 for(let index=0;index<20;index++)await field(page).press('ArrowDown');
 const active=await field(page).getAttribute('aria-activedescendant');expect(active).toBeTruthy();const option=page.locator(`[id="${active}"]`);await expect(option).toBeVisible();
 const optionBox=(await option.boundingBox())!,listBox=(await page.getByRole('listbox').boundingBox())!;expect(optionBox.y).toBeGreaterThanOrEqual(listBox.y-1);expect(optionBox.y+optionBox.height).toBeLessThanOrEqual(listBox.y+listBox.height+1);
 await field(page).press('Escape');expect(await page.locator('.ui-main').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(false);expect(await page.locator('html').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(false);
});
