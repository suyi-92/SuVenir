import {test,expect,type Page} from '@playwright/test';

async function enter(page:Page){
 await page.goto('/');
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'参数与设置',exact:true}).click();
 return page.getByTestId('showcase-settings');
}

for(const theme of ['light','dark'] as const){
 test(`showcase parameters share accepted numbers, validate empty values and preserve values across manual Tabs / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);
  const scene=await enter(page),number=scene.getByRole('spinbutton',{name:'并发数',exact:true}),slider=scene.getByRole('slider',{name:'调整并发数',exact:true});
  await number.fill('7');
  await expect(scene.getByLabel('批处理已接受并发数',{exact:true})).toHaveText('4');
  await number.press('Enter');
  await expect(slider).toHaveValue('7');
  await slider.focus();await page.keyboard.press('ArrowRight');
  await expect(number).toHaveValue('8');
  const basic=scene.getByRole('tab',{name:'基础参数',exact:true}),output=scene.getByRole('tab',{name:'输出选项',exact:true});
  await basic.focus();await page.keyboard.press('ArrowRight');
  await expect(output).toBeFocused();await expect(basic).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Enter');await expect(scene.getByRole('textbox',{name:'输出前缀',exact:true})).toBeVisible();
  await basic.click();await expect(number).toHaveValue('8');
  await number.fill('');await number.press('Enter');
  await expect(scene.getByLabel('批处理已接受并发数',{exact:true})).toHaveText('未设置');await expect(slider).toBeDisabled();
  await scene.getByRole('button',{name:'保存演示参数',exact:true}).click();
  await expect(number).toHaveAttribute('aria-invalid','true');await expect(number).toBeFocused();
  await number.fill('5');await number.press('Enter');
  await scene.getByRole('button',{name:'高级参数',exact:true}).click();
  const retry=scene.getByRole('spinbutton',{name:'最大重试次数',exact:true});await retry.fill('3');await retry.press('Enter');
  await expect(scene.getByRole('textbox',{name:'演示配置 ID',exact:true})).toHaveAttribute('readonly','');await expect(scene.getByRole('textbox',{name:'远端队列',exact:true})).toBeDisabled();
  await scene.getByRole('button',{name:'高级参数',exact:true}).click();await scene.getByRole('button',{name:'高级参数',exact:true}).click();await expect(retry).toHaveValue('3');
  await scene.getByRole('button',{name:'保存演示参数',exact:true}).click();
  await expect(scene.getByRole('button',{name:'保存演示参数',exact:true})).toHaveAttribute('aria-busy','true');
  await expect(scene.getByText('已保存到本次内存',{exact:true})).toBeVisible();
  await expect(scene.locator('.ui-detail-list')).toContainText('5');
 });

 test(`showcase save error survives edits and ordinary feedback; retry saves current values without preferences / ${theme}`,async({page})=>{
  await page.addInitScript(theme=>{
   localStorage.setItem('mono-theme',theme);
   localStorage.setItem('mono-preferences','{"workspace":"隔离存档","compact":true,"showVersion":false}');
   localStorage.setItem('mono-records-v1','[]');
  },theme);
  const scene=await enter(page),storage=await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}));
  await scene.getByRole('button',{name:'演示设置',exact:true}).click();
  await scene.getByRole('checkbox',{name:'下次演示保存失败',exact:true}).check();
  await scene.getByRole('button',{name:'保存演示参数',exact:true}).click();
  const failure=scene.getByRole('alert').filter({hasText:'演示保存失败'});await expect(failure).toBeVisible();
  await scene.getByRole('textbox',{name:'配置名称',exact:true}).fill('重试保存当前参数');
  await scene.getByRole('tab',{name:'输出选项',exact:true}).click();await scene.getByRole('textbox',{name:'输出前缀',exact:true}).fill('latest-output');
  await scene.getByRole('button',{name:'发送普通演示提示',exact:true}).click();await expect(failure).toBeVisible();
  await scene.getByRole('button',{name:'按当前值重试保存',exact:true}).click();
  await expect(failure).toHaveCount(0);await expect(scene.locator('.ui-detail-list')).toContainText('重试保存当前参数');await expect(scene.locator('.ui-detail-list')).toContainText('latest-output');
  expect(await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}))).toEqual(storage);
 });
}

test('reset or leaving parameter scene invalidates a pending save and its future feedback',async({page})=>{
 await page.clock.install();
 let scene=await enter(page);
 await scene.getByRole('button',{name:'演示设置',exact:true}).click();await scene.getByRole('checkbox',{name:'下次演示保存失败',exact:true}).check();
 await scene.getByRole('button',{name:'保存演示参数',exact:true}).click();await page.getByRole('button',{name:'重置此场景',exact:true}).click();
 await page.clock.runFor(1200);scene=page.getByTestId('showcase-settings');await expect(scene.getByRole('alert')).toHaveCount(0);await expect(scene.getByText('尚未保存',{exact:true})).toBeVisible();
 await scene.getByRole('button',{name:'保存演示参数',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'资源浏览',exact:true}).click();await page.clock.runFor(1200);
 await expect(page.locator('.ui-toast-message').filter({hasText:'参数展厅：演示参数已保存'})).toHaveCount(0);
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'参数与设置',exact:true}).click();await expect(page.getByTestId('showcase-settings').getByText('尚未保存',{exact:true})).toBeVisible();
});
