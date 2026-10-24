import {test,expect,type Page} from '@playwright/test';
import {fixture,clickCenter,expectScopesReleased} from './behavior-helpers';

const current=(page:Page)=>page.locator('.ui-select-menu[data-state="open"]');
const closing=(page:Page)=>page.locator('.ui-select-menu[data-state="closed"]');
const finishExits=async(page:Page)=>{
 const count=await closing(page).evaluateAll(nodes=>{
  const exits=nodes.flatMap(node=>node.getAnimations().filter(animation=>animation instanceof CSSAnimation&&animation.animationName==='ui-select-out'));
  for(const animation of exits)animation.finish();
  return exits.length;
 });
 expect(count).toBeGreaterThan(0);
};
test.beforeEach(async({page})=>{
 await page.goto(fixture('case=lifecycle'));
 // Hold the real exit animation only in this fixture. finish() below delivers
 // its normal animationend after the overlap and native hit checks complete.
 await page.addStyleTag({content:'.ui-select-menu[data-state="closed"] { animation-play-state:paused !important; }'});
});
test('A → B → C switches before exits finish, then keyboard selection and repeated cleanup still work',async({page})=>{
 const a=page.getByRole('combobox',{name:'页面A',includeHidden:true}),b=page.getByRole('combobox',{name:'页面B',includeHidden:true}),c=page.getByRole('combobox',{name:'页面C',includeHidden:true});
 await a.click();await clickCenter(page,b);await expect(current(page)).toHaveCount(1);await expect(closing(page)).toHaveCount(1);
 await clickCenter(page,c);await expect(current(page)).toHaveCount(1);await expect(closing(page)).toHaveCount(2);
 await page.keyboard.press('ArrowDown');await expect(current(page).getByRole('option',{name:'Beta',exact:true,includeHidden:true})).toBeFocused();await page.keyboard.press('Enter');await expect(page.getByLabel('选择结果')).toHaveText('beta');
 await finishExits(page);
 await expectScopesReleased(page);
 for(let index=0;index<3;index++){await a.click();await page.keyboard.press('Escape');await finishExits(page);await expectScopesReleased(page);}
 await a.focus();await page.keyboard.press('Space');await page.keyboard.press('Home');await expect(current(page).getByRole('option',{name:'Alpha',exact:true,includeHidden:true})).toBeFocused();await page.keyboard.press('Enter');
 await expect(page.getByLabel('选择结果')).toHaveText('alpha');await finishExits(page);await expectScopesReleased(page);await expect(a).toBeFocused();
 await page.getByRole('button',{name:'背景动作'}).click();await expect(page.getByLabel('背景次数')).toHaveText('1');
});
test('navigation unmounts an exiting menu without returning focus to the removed trigger',async({page})=>{
 const trigger=page.getByRole('combobox',{name:'页面A',includeHidden:true});await trigger.click();await page.keyboard.press('Escape');await expect(closing(page)).toHaveCount(1);
 await clickCenter(page,page.getByRole('button',{name:'切换页面夹具',includeHidden:true}));await expect(trigger).toHaveCount(0);await expectScopesReleased(page);
 await expect(page.getByRole('button',{name:'切换页面夹具'})).toBeFocused();await page.getByRole('button',{name:'背景动作'}).click();await expect(page.getByLabel('背景次数')).toHaveText('1');
});
test('closing a parent Dialog during menu exit releases both scopes and restores the connected opener',async({page})=>{
 const opener=page.getByRole('button',{name:'打开生命周期弹窗'});await opener.click();
 await page.getByRole('combobox',{name:'弹窗A'}).click();await page.keyboard.press('Escape');await expect(closing(page)).toHaveCount(1);
 await clickCenter(page,page.getByRole('button',{name:'关闭父弹窗',includeHidden:true}));await expect(page.locator('.ui-dialog')).toHaveCount(0);await expectScopesReleased(page);await expect(opener).toBeFocused();
 await page.getByRole('button',{name:'背景动作'}).click();await expect(page.getByLabel('背景次数')).toHaveText('1');
});
test('a Dialog opened during a page menu exit keeps the background modal even while body scope is retained',async({page})=>{
 await page.getByRole('combobox',{name:'页面A'}).click();await page.keyboard.press('Escape');await expect(closing(page)).toHaveCount(1);
 await clickCenter(page,page.getByRole('button',{name:'打开生命周期弹窗',includeHidden:true}));const dialog=page.locator('.ui-dialog[data-state="open"]');await expect(dialog).toBeVisible();
 await expect(closing(page)).toHaveCount(1);
 // Actual hit-testing must land on the modal overlay, never execute the background button.
 await clickCenter(page,page.getByRole('button',{name:'背景动作',includeHidden:true}));await expect(page.getByLabel('背景次数')).toHaveText('0');
 await finishExits(page);
 await expect(page.locator('.ui-dialog')).toHaveCount(0);await expectScopesReleased(page);
 await page.getByRole('button',{name:'背景动作'}).click();await expect(page.getByLabel('背景次数')).toHaveText('1');
});
test('an exiting page scope and an active Dialog menu release independently',async({page})=>{
 await page.getByRole('combobox',{name:'页面A'}).click();await page.keyboard.press('Escape');
 await clickCenter(page,page.getByRole('button',{name:'打开生命周期弹窗',includeHidden:true}));await page.getByRole('combobox',{name:'弹窗A'}).click();
 await expect(page.locator('.ui-dialog[data-ui-select-pointer-scope]')).toHaveCount(1);
 await finishExits(page);
 await expect(page.locator('body[data-ui-select-pointer-scope]')).toHaveCount(0);
 await expect(current(page)).toHaveCount(1);await page.keyboard.press('Escape');await finishExits(page);await expect(page.locator('.ui-select-menu')).toHaveCount(0);
 await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);await expect(page.locator('body')).toHaveCSS('pointer-events','none');
 await page.keyboard.press('Escape');await expect(page.locator('.ui-dialog')).toHaveCount(0);await expectScopesReleased(page);
});
