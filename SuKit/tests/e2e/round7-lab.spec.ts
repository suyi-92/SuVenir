import {expect,test,type Locator,type Page} from '@playwright/test';

const initialPath="E:\\合成资源\\项目 A\\说明 '初稿'.txt";
const targetB='\\\\demo-server\\合成共享\\资源 B\\预览 "副本".txt';
const rawPath='  \\\\server\\合成 路径\\中文与空格 \'副本\' "原串".txt  ';
const nav=(page:Page,name:string)=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:name==='所有项目'?/^所有项目/:name,exact:name!=='所有项目'});
const category=(page:Page,name:string)=>page.getByRole('navigation',{name:'组件分类'}).getByRole('button',{name,exact:true});
const pathExamples=(page:Page)=>page.getByTestId('path-examples');
const panels=(page:Page)=>page.getByTestId('resizable-examples');
const field=(page:Page)=>page.getByRole('textbox',{name:'资源路径',exact:true});
const browse=(page:Page)=>page.getByRole('button',{name:'选择资源路径',exact:true});
const output=(page:Page,name:string)=>page.getByLabel(name,{exact:true});
const separator=(page:Page)=>page.getByRole('separator',{name:'资源设置主栏',exact:true});
async function enter(page:Page,name='输入与搜索'){
 await page.goto('/');await nav(page,'组件实验室').click();await category(page,name).click();await expect(field(page)).toHaveValue(initialPath);
}
async function freeze(page:Page){const now=new Date('2026-10-24T04:00:00Z');await page.clock.install({time:now});await page.clock.pauseAt(now);}
async function openPickerControls(page:Page){
 const dialog=page.getByRole('dialog',{name:'资源预览组合弹窗',exact:true});
 const controls=(await dialog.count()?dialog:page).getByTestId('resource-picker-controls');
 if(await controls.count()){const trigger=controls.getByRole('button',{name:'模拟结果与外部状态',exact:true});if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click();}
}
async function outcome(page:Page,name:'success'|'cancel'|'failure'){
 await openPickerControls(page);
 await page.getByRole('radio',{name:{success:'成功：返回当前目标的合成路径',cancel:'用户取消：保留当前路径',failure:'失败：保持错误直到重试'}[name],exact:true}).click();
}
async function duration(page:Page,name:'1.2 秒'|'2.4 秒'){
 await openPickerControls(page);
 await page.getByRole('combobox',{name:'模拟选择耗时',exact:true}).click();await page.getByRole('option',{name,exact:true}).click();
}
async function dragStart(page:Page,control:Locator){
 await control.scrollIntoViewIfNeeded();const box=await control.boundingBox();expect(box).not.toBeNull();
 const point={x:box!.x+box!.width/2,y:box!.y+Math.min(24,box!.height/2)};
 expect(await control.evaluate((node,point)=>{const hit=document.elementFromPoint(point.x,point.y);return hit===node||!!hit&&node.contains(hit);},point)).toBe(true);
 await page.mouse.move(point.x,point.y);await page.mouse.down();await page.mouse.move(point.x+40,point.y,{steps:5});return point;
}

test('Path Lab keeps literal strings through real FormData, controlled rejection and clear focus',async({page})=>{
 await enter(page);await field(page).fill(rawPath);await expect(output(page,'已接受路径')).toHaveText(JSON.stringify(rawPath));
 await page.getByRole('button',{name:'提交路径表单',exact:true}).click();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify([['resourcePath',rawPath]]));
 await page.getByRole('button',{name:'通过 requestSubmit 提交路径',exact:true}).click();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify([['resourcePath',rawPath]]));
 await page.getByRole('checkbox',{name:'拒绝路径修改请求',exact:true}).click();await field(page).fill('父级拒绝的草稿');await expect(field(page)).toHaveValue(rawPath);
 await page.getByRole('button',{name:'清除资源路径',exact:true}).click();await expect(field(page)).toHaveValue(rawPath);await expect(field(page)).toBeFocused();
 await page.getByRole('checkbox',{name:'拒绝路径修改请求',exact:true}).click();await page.getByRole('button',{name:'清除资源路径',exact:true}).click();await expect(field(page)).toHaveValue('');await expect(field(page)).toBeFocused();
 await page.getByRole('button',{name:'提交路径表单',exact:true}).click();await expect(field(page)).toBeFocused();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify([['resourcePath',rawPath]]));
});

test('simulated selection synchronously claims a real double click and Enter; busy stays in the form',async({page})=>{
 await freeze(page);await enter(page);await field(page).fill(rawPath);await browse(page).dblclick();
 await expect(output(page,'路径选择次数')).toHaveText('1');await expect(field(page)).toHaveAttribute('readonly','');await expect(field(page)).toHaveAttribute('aria-busy','true');
 await expect(page.getByRole('button',{name:'清除资源路径',exact:true})).toBeDisabled();await page.keyboard.press('Enter');await expect(output(page,'路径选择次数')).toHaveText('1');
 await page.getByRole('button',{name:'通过 requestSubmit 提交路径',exact:true}).click();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify([['resourcePath',rawPath]]));
 await page.clock.runFor(1250);await expect(field(page)).toHaveValue(initialPath);await expect(browse(page)).toBeEnabled();await expect(field(page)).not.toHaveAttribute('aria-busy','true');
 await expect(output(page,'路径选择结果')).toHaveText('已接受目标 A 的合成路径。');await expect(output(page,'路径选择次数')).toHaveText('1');
 await expect(page.getByRole('button',{name:'通过 requestSubmit 提交路径',exact:true})).toBeFocused();
});

test('user cancellation leaves the accepted path unchanged and failure persists until an explicit retry',async({page})=>{
 await freeze(page);await enter(page);await field(page).fill(rawPath);const changes=await output(page,'路径值请求次数').textContent();
 await outcome(page,'cancel');await browse(page).click();await page.clock.runFor(1250);await expect(field(page)).toHaveValue(rawPath);await expect(output(page,'路径值请求次数')).toHaveText(changes!);
 await expect(output(page,'路径选择结果')).toHaveText('用户取消模拟选择；保留调用方当前路径。');await expect(field(page)).not.toHaveAttribute('aria-invalid','true');await expect(pathExamples(page).getByRole('alert')).toHaveCount(0);
 await outcome(page,'failure');await browse(page).click();await page.clock.runFor(1250);await expect(field(page)).toHaveValue(rawPath);await expect(field(page)).toHaveAttribute('aria-invalid','true');
 await expect(field(page)).toHaveAccessibleDescription(/模拟路径选择失败；原路径保留，请重试。/);await page.clock.runFor(15000);await expect(field(page)).toHaveAttribute('aria-invalid','true');
 await expect(output(page,'路径值请求次数')).toHaveText(changes!);await outcome(page,'success');await page.getByRole('button',{name:'重试模拟路径选择',exact:true}).click();
 await expect(field(page)).not.toHaveAttribute('aria-invalid','true');await expect(field(page)).toHaveAttribute('aria-busy','true');await expect(field(page)).toBeFocused();await page.clock.runFor(1250);
 await expect(field(page)).toHaveValue(initialPath);await expect(page.getByRole('button',{name:'重试模拟路径选择',exact:true})).toHaveCount(0);await expect(output(page,'路径选择次数')).toHaveText('3');
 await expect(field(page)).toBeFocused();
});

test('rejected successful selection leaves caller state and real FormData unchanged',async({page})=>{
 await freeze(page);await enter(page);await field(page).fill(rawPath);await page.getByRole('checkbox',{name:'拒绝路径修改请求',exact:true}).click();await browse(page).click();await page.clock.runFor(1250);
 await expect(field(page)).toHaveValue(rawPath);await expect(output(page,'路径选择结果')).toHaveText('父级拒绝模拟选择结果；保留原路径。');
 await page.getByRole('button',{name:'提交路径表单',exact:true}).click();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify([['resourcePath',rawPath]]));
});

test('unhandled simulated failure survives category changes and Dialog closure until an explicit new request',async({page})=>{
 await freeze(page);await enter(page);await field(page).fill(rawPath);await outcome(page,'failure');await browse(page).click();await page.clock.runFor(1250);await expect(field(page)).toHaveAttribute('aria-invalid','true');
 await category(page,'按钮').click();await category(page,'排列与分组').click();await expect(field(page)).toHaveAttribute('aria-invalid','true');await expect(field(page)).toHaveValue(rawPath);await expect(page.getByRole('button',{name:'重试模拟路径选择',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'打开资源预览组合弹窗',exact:true}).click();const dialog=page.getByRole('dialog',{name:'资源预览组合弹窗',exact:true}),dialogField=dialog.getByRole('textbox',{name:'弹窗资源路径',exact:true});
 await expect(dialogField).toHaveAttribute('aria-invalid','true');
 await dialog.getByRole('button',{name:'弹窗重试模拟路径选择',exact:true}).click();await expect(dialogField).not.toHaveAttribute('aria-invalid','true');await expect(dialogField).toBeFocused();await page.clock.runFor(1250);await expect(dialogField).toHaveAttribute('aria-invalid','true');await expect(dialogField).toBeFocused();
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.clock.runFor(50);await expect(field(page)).toHaveAttribute('aria-invalid','true');await expect(page.getByRole('button',{name:'重试模拟路径选择',exact:true})).toBeVisible();
 await outcome(page,'success');await page.getByRole('button',{name:'重试模拟路径选择',exact:true}).click();await expect(field(page)).not.toHaveAttribute('aria-invalid','true');await expect(field(page)).toBeFocused();await page.clock.runFor(1250);await expect(field(page)).toHaveValue(initialPath);await expect(field(page)).toBeFocused();await expect(page.getByRole('button',{name:'重试模拟路径选择',exact:true})).toHaveCount(0);
});

for(const transition of ['外部重置为当前路径','切换模拟目标','禁用路径字段','只读路径字段'])test(`external ${transition} invalidates the operation even when the accepted string is unchanged`,async({page})=>{
 await freeze(page);await enter(page);await browse(page).click();await expect(field(page)).toHaveAttribute('aria-busy','true');
 const external=transition.endsWith('字段')?page.getByRole('checkbox',{name:transition,exact:true}):page.getByRole('button',{name:transition,exact:true});
 await external.click();await expect(field(page)).not.toHaveAttribute('aria-busy','true');await expect(output(page,'路径选择结果')).not.toContainText('正在模拟');const accepted=transition==='切换模拟目标'?targetB:initialPath;
 await expect(field(page)).toHaveValue(accepted);await page.clock.runFor(3000);await expect(field(page)).toHaveValue(accepted);await expect(output(page,'路径值请求次数')).toHaveText('0');await expect(output(page,'路径选择次数')).toHaveText('1');
 await expect(field(page)).not.toHaveAttribute('aria-invalid','true');await expect(external).toBeFocused();
 if(transition==='禁用路径字段')await expect(field(page)).toBeDisabled();
 if(transition==='只读路径字段')await expect(field(page)).toHaveAttribute('readonly','');
 if(transition.endsWith('字段')){
  await expect(browse(page)).toBeDisabled();await expect(page.getByRole('button',{name:'清除资源路径',exact:true})).toBeDisabled();
  await page.getByRole('button',{name:'通过 requestSubmit 提交路径',exact:true}).click();await expect(output(page,'路径 FormData')).toHaveText(JSON.stringify(transition==='禁用路径字段'?[]:[['resourcePath',accepted]]));
 }
});

test('an obsolete finally cannot clear the busy ownership or error of a newer request',async({page})=>{
 await freeze(page);await enter(page);await duration(page,'2.4 秒');await outcome(page,'success');await browse(page).click();
 await outcome(page,'failure');await page.getByRole('button',{name:'作废并重新选择',exact:true}).click();await expect(output(page,'路径选择次数')).toHaveText('2');
 await expect(field(page)).toHaveAttribute('aria-busy','true');await page.clock.runFor(1250);await expect(field(page)).toHaveAttribute('aria-busy','true');await expect(output(page,'路径值请求次数')).toHaveText('0');
 await page.clock.runFor(1250);await expect(field(page)).not.toHaveAttribute('aria-busy','true');await expect(field(page)).toHaveAttribute('aria-invalid','true');
 await expect(field(page)).toHaveAccessibleDescription(/模拟路径选择失败/);await page.clock.runFor(3000);await expect(field(page)).toHaveAttribute('aria-invalid','true');await expect(output(page,'路径值请求次数')).toHaveText('0');
});

test('category unmount cancels old selection, keeps shared accepted state and permits a fresh operation',async({page})=>{
 await freeze(page);await enter(page);await field(page).fill(rawPath);await outcome(page,'failure');await browse(page).click();await category(page,'按钮').click();await expect(pathExamples(page)).toHaveCount(0);
 await category(page,'排列与分组').click();await expect(field(page)).toHaveValue(rawPath);await expect(field(page)).not.toHaveAttribute('aria-busy','true');await expect(output(page,'路径选择结果')).not.toContainText('正在模拟');await expect(output(page,'资源预览路径')).toHaveText(rawPath);
 await outcome(page,'success');await browse(page).click();await page.clock.runFor(1250);await expect(field(page)).toHaveValue(initialPath);await expect(field(page)).not.toHaveAttribute('aria-invalid','true');await expect(output(page,'路径选择次数')).toHaveText('2');
 await category(page,'输入与搜索').click();await expect(field(page)).toHaveValue(initialPath);await expect(output(page,'路径选择次数')).toHaveText('2');
 await nav(page,'所有项目').click();await nav(page,'组件实验室').click();await category(page,'输入与搜索').click();await expect(output(page,'路径选择次数')).toHaveText('0');await expect(field(page)).toHaveValue(initialPath);
});

test('resource panels really share the accepted path and retain local draft and scroll during resize and narrowing',async({page})=>{
 await enter(page,'排列与分组');await field(page).fill(rawPath);await expect(output(page,'资源预览路径')).toHaveText(rawPath);
 const draft=page.getByRole('textbox',{name:'预览局部草稿',exact:true}),scroll=page.getByLabel('合成资源说明滚动区',{exact:true});await draft.fill('拖动和缩窄仍保留的局部草稿');
 await scroll.evaluate(node=>{node.scrollTop=70;node.setAttribute('data-retained-scroll','round7');});const previousScroll=await scroll.evaluate(node=>node.scrollTop);expect(previousScroll).toBeGreaterThan(0);
 await separator(page).focus();await page.keyboard.press('ArrowRight');await expect(separator(page)).toHaveAttribute('aria-valuenow','46');await expect(output(page,'资源尺寸完成值')).toHaveText('46.00%');
 await expect(draft).toHaveValue('拖动和缩窄仍保留的局部草稿');expect(await scroll.evaluate(node=>node.scrollTop)).toBe(previousScroll);
 await page.getByRole('checkbox',{name:'拒绝双栏尺寸请求',exact:true}).click();await separator(page).focus();await page.keyboard.press('End');await expect(separator(page)).toHaveAttribute('aria-valuenow','46');await expect(output(page,'资源尺寸完成值')).toHaveText('46.00%');
 await page.getByRole('button',{name:'外部重置主栏为 40%',exact:true}).click();await expect(separator(page)).toHaveAttribute('aria-valuenow','40');
 await page.getByRole('checkbox',{name:'使用 360px 窄容器',exact:true}).click();await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await expect(draft).toHaveValue('拖动和缩窄仍保留的局部草稿');
 // Reflow may move the browser's scroll anchor; narrowing must retain the
 // existing node and its scrolled content rather than remount/reset it.
 await expect(scroll).toHaveAttribute('data-retained-scroll','round7');expect(await scroll.evaluate(node=>node.scrollTop)).toBeGreaterThan(0);
 await category(page,'输入与搜索').click();await expect(field(page)).toHaveValue(rawPath);await category(page,'排列与分组').click();await expect(separator(page)).toHaveAttribute('aria-valuenow','40');await expect(output(page,'资源预览路径')).toHaveText(rawPath);
});

test('Dialog drag Escape cancels before the parent closes; unmount clears capture and pending selection',async({page})=>{
 await freeze(page);await enter(page,'排列与分组');const trigger=page.getByRole('button',{name:'打开资源预览组合弹窗',exact:true});await trigger.click();
 const dialog=page.getByRole('dialog',{name:'资源预览组合弹窗',exact:true}),control=dialog.getByRole('separator',{name:'弹窗资源设置主栏',exact:true});
 const originalStyles=await page.locator('body').evaluate(node=>({select:node.style.userSelect,cursor:node.style.cursor}));await dragStart(page,control);const accepted=await control.getAttribute('aria-valuenow');expect(Number(accepted)).toBeGreaterThan(45);
 await page.keyboard.press('Escape');await expect(dialog).toHaveAttribute('data-state','open');await expect(control).toHaveAttribute('aria-valuenow',accepted!);await expect(output(page,'资源尺寸完成值')).toHaveText('尚未完成调整。');
 await page.mouse.move(0,0);await expect(control).toHaveAttribute('aria-valuenow',accepted!);await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);await page.mouse.up();await page.clock.runFor(50);await expect(trigger).toBeFocused();
 await expect(page.locator('[data-resizing]')).toHaveCount(0);await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');expect(await page.locator('body').evaluate(node=>({select:node.style.userSelect,cursor:node.style.cursor}))).toEqual(originalStyles);
 await trigger.click();await dialog.getByRole('button',{name:'选择弹窗资源路径',exact:true}).click();await expect(dialog.getByRole('textbox',{name:'弹窗资源路径',exact:true})).toHaveAttribute('aria-busy','true');await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await page.clock.runFor(3000);await expect(field(page)).toHaveValue(initialPath);await expect(field(page)).not.toHaveAttribute('aria-busy','true');await expect(output(page,'路径值请求次数')).toHaveText('0');
});

test('new combinations do not write valid nonempty preference and record archives',async({page})=>{
 await freeze(page);const preferences=JSON.stringify({workspace:'第七轮原文保护工作区',compact:true,showVersion:false}),records=JSON.stringify([{id:'round7-protected',name:'真实存档原文',description:'不要写入实验室状态',kind:'桌面应用',status:'active',updated:'2026-10-24',version:'0.2.0'}]);
 await page.addInitScript(({preferences,records})=>{localStorage.setItem('mono-preferences',preferences);localStorage.setItem('mono-records-v1',records);(window as any).round7Writes=[];const original=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='mono-preferences'||key==='mono-records-v1')(window as any).round7Writes.push(key);return original.call(this,key,value);};},{preferences,records});
 await enter(page);await field(page).fill(rawPath);await page.getByRole('button',{name:'提交路径表单',exact:true}).click();await browse(page).click();await page.clock.runFor(1250);await category(page,'排列与分组').click();
 await separator(page).focus();await page.keyboard.press('ArrowRight');await page.getByRole('checkbox',{name:'使用 360px 窄容器',exact:true}).click();await page.getByRole('button',{name:'打开资源预览组合弹窗',exact:true}).click();await page.keyboard.press('Escape');
 expect(await page.evaluate(()=>({preferences:localStorage.getItem('mono-preferences'),records:localStorage.getItem('mono-records-v1'),writes:(window as any).round7Writes}))).toEqual({preferences,records,writes:[]});
});

for(const theme of ['light','dark'])for(const width of [1280,960])test(`round7 examples, local narrow container and representative pages fit / ${theme} / ${width}`,async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.setViewportSize({width,height:width===960?680:880});await page.emulateMedia({reducedMotion:'reduce'});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto('/');
 const fit=async(name:string)=>{expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(await page.locator('.ui-main').evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);if(process.env.MONO_ROUND07_VISUAL&&((theme==='light'&&width===1280)||(theme==='dark'&&width===960)))await page.screenshot({path:`${process.env.MONO_ROUND07_VISUAL}/${theme}-${width}-${name}.png`});};
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);await fit('projects');await page.getByRole('button',{name:'Desktop Studio',exact:true}).click();await expect(page.getByRole('dialog',{name:'Desktop Studio',exact:true})).toBeVisible();await fit('details');await page.keyboard.press('Escape');
 await nav(page,'设置').click();await fit('settings');await nav(page,'所有项目').click();await page.getByRole('button',{name:'新建项目',exact:true}).click();await expect(page.getByRole('dialog',{name:'新建项目',exact:true})).toBeVisible();await fit('create');await page.keyboard.press('Escape');
 await nav(page,'组件实验室').click();await category(page,'输入与搜索').click();await page.getByRole('button',{name:'外部设置长中文路径',exact:true}).click();await field(page).scrollIntoViewIfNeeded();await expect(field(page)).toHaveValue(/^  E:/);await fit('path-chinese');
 await page.getByRole('button',{name:'外部设置连续英文路径',exact:true}).click();await fit('path-english');await category(page,'排列与分组').click();await panels(page).scrollIntoViewIfNeeded();await fit('resources');
 await page.getByRole('checkbox',{name:'使用 360px 窄容器',exact:true}).click();await expect(panels(page).locator('.lab-resource-container')).toHaveCSS('width','360px');await fit('resources-narrow');await separator(page).focus();await page.keyboard.press('ArrowLeft');await expect(separator(page)).toHaveAttribute('aria-valuenow','44');
 await page.getByRole('button',{name:'打开资源预览组合弹窗',exact:true}).click();const dialog=page.getByRole('dialog',{name:'资源预览组合弹窗',exact:true});await expect(dialog).toBeVisible();await fit('resource-dialog');expect(await dialog.evaluate(node=>parseFloat(getComputedStyle(node).animationDuration))).toBeLessThan(.01);await page.keyboard.press('Escape');
 await nav(page,'版本与交接').click();await fit('versions');expect(errors).toEqual([]);
});
