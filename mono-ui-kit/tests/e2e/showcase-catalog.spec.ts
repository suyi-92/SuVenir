import {test,expect,type Page} from '@playwright/test';
import {showcaseRegistry,labExampleDomId} from '../../apps/ui-lab/src/showcase-registry.js';

const scenes=(page:Page)=>page.getByRole('navigation',{name:'组件展厅页面'});
async function enter(page:Page){
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();
 await scenes(page).getByRole('button',{name:'全组件图鉴',exact:true}).click();
}
async function expectLabHeadingClear(page:Page){
 await expect.poll(()=>page.evaluate(()=>{
  const target=document.activeElement,nav=document.querySelector('.lab-component-index');
  if(!target||!nav)return false;
  const rect=target.getBoundingClientRect();
  return rect.top>=nav.getBoundingClientRect().bottom+4&&rect.top<innerHeight;
 })).toBe(true);
}

test('showcase entry, five scenes, bilingual catalog search and repeat jump retain search',async({page})=>{
 await enter(page);await expect(scenes(page).getByRole('button')).toHaveCount(5);
 await expect(page.locator('[data-catalog-component]')).toHaveCount(showcaseRegistry.length);
 const search=page.getByRole('searchbox',{name:'搜索全部组件'});
 await search.fill('路径');await expect(page.locator('[data-catalog-component="PathField"]')).toBeVisible();
 await search.fill('NotAComponent');await expect(page.getByText('没有匹配的组件',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'清空图鉴搜索'}).click();await expect(search).toHaveValue('');
 await search.fill('Slider');await expect(page.locator('[data-catalog-component]')).toHaveCount(1);
 for(let visit=0;visit<2;visit++){
  await page.getByRole('button',{name:'查看 Slider 示例',exact:true}).click();
  await expect(page.locator('.lab-section')).toHaveCount(1);await expect(page.locator('.lab-section')).toHaveAttribute('id','lab-fields');
  await expect(page.getByRole('heading',{name:'数值参数设置 / NumberField + Slider',exact:true})).toBeFocused();await expectLabHeadingClear(page);
  await page.getByRole('button',{name:'返回全组件图鉴'}).click();await expect(search).toHaveValue('Slider');
 }
 await search.fill('');
 for(const title of ['项目工作台','参数与设置','资源浏览','任务与日志','全组件图鉴']){
  await scenes(page).getByRole('button',{name:title,exact:true}).click();await expect(scenes(page).getByRole('button',{name:title,exact:true})).toHaveAttribute('aria-pressed','true');
 }
 await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'所有项目'}).click();await expect(page.getByRole('heading',{name:'所有项目',exact:true})).toBeVisible();
});

test('each of the 58 registered entries reaches its real target and focuses the target after mount',async({page})=>{
 test.setTimeout(120000);await enter(page);
 for(const entry of showcaseRegistry){
  await test.step(entry.name,async()=>{
   await page.getByRole('searchbox',{name:'搜索全部组件'}).fill(entry.name);
   await page.getByRole('button',{name:`查看 ${entry.name} 示例`,exact:true}).click();
   if(entry.target.kind==='lab'){
    const target=entry.target.exampleId==='accordion'?page.getByTestId('accordion-examples'):entry.target.exampleId==='logs'?page.locator('[data-testid="task-log-examples"] .ui-log-region'):page.locator(`#${labExampleDomId(entry.target.exampleId)}`);
    await expect(target).toBeVisible();await expectLabHeadingClear(page);
    expect(await target.evaluate(el=>el===document.activeElement||el.contains(document.activeElement))).toBe(true);
    await page.getByRole('button',{name:'返回全组件图鉴'}).click();
   }else if(entry.target.exampleId==='shell'){
    await expect(page.getByRole('navigation',{name:'主导航'})).toBeFocused();
   }else{
    const sample=page.locator(`#catalog-example-${entry.target.exampleId}`);await expect(sample).toBeVisible();
    expect(await sample.evaluate(el=>el===document.activeElement||el.contains(document.activeElement))).toBe(true);
   }
  });
 }
});

for(const theme of ['light','dark'] as const){
 test(`catalog precise targets avoid sticky categories and open actual overlays / ${theme} / desktop minimum`,async({page})=>{
  await page.setViewportSize({width:960,height:680});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await enter(page);
  for(const [name,trigger,role,title] of [
   ['Dialog','打开弹窗','dialog','操作弹窗'],['ConfirmDialog','打开普通确认示例','alertdialog','应用模拟方案？'],['Popover','打开 Popover 示例','dialog','显示设置示例'],
  ] as const){
   await page.getByRole('searchbox',{name:'搜索全部组件'}).fill(name);
   await page.getByRole('button',{name:`查看 ${name} 示例`,exact:true}).click();await expectLabHeadingClear(page);
   const button=page.getByRole('button',{name:trigger,exact:true});await button.click();await expect(page.getByRole(role,{name:title,exact:true})).toBeVisible();
   await page.keyboard.press('Escape');await expect(button).toBeFocused();await page.getByRole('button',{name:'返回全组件图鉴'}).click();
  }
  expect(await page.locator('.ui-main').evaluate(el=>el.scrollWidth>el.clientWidth)).toBe(false);
  await page.getByRole('searchbox',{name:'搜索全部组件'}).fill('Toast');await page.getByRole('button',{name:'查看 Toast 示例',exact:true}).click();
  await page.getByRole('button',{name:'发送示例通知',exact:true}).click();await expect(page.locator('.ui-toast')).toContainText('这是共享 Toast 的短消息。');
  await page.getByRole('button',{name:'返回全组件图鉴'}).click();await expect(page.locator('.ui-toast')).toHaveCount(0);
 });
}
