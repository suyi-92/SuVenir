import {test,expect,type Page} from '@playwright/test';
import {fixture} from './behavior-helpers';

test.beforeEach(async({page})=>{await page.goto(fixture('case=field'));});
async function selectText(page:Page){
 const input=page.getByRole('textbox',{name:'字段一',exact:true});await input.focus();
 await input.evaluate((element:HTMLInputElement)=>element.setSelectionRange(3,12));return input;
}
test('an external Button can prevent default and preserve input focus and selection',async({page})=>{
 const input=await selectText(page);await page.getByRole('button',{name:'保留输入焦点',exact:true}).click();
 await expect(input).toBeFocused();expect(await input.evaluate((el:HTMLInputElement)=>[el.selectionStart,el.selectionEnd])).toEqual([3,12]);
 await expect(page.getByLabel('动作次数')).toHaveText('1');
});
test('blank and label space blur, while labels, other fields and interactive targets retain native intent',async({page})=>{
 const first=page.getByRole('textbox',{name:'字段一',exact:true}),second=page.getByRole('textbox',{name:'字段二',exact:true});
 await first.focus();await page.getByTestId('blank').click();await expect(first).not.toBeFocused();
 await page.locator('label').filter({hasText:'字段一'}).click();await expect(first).toBeFocused();
 const field=first.locator('xpath=ancestor::div[@class="ui-field"]'),label=field.locator('label');
 const fieldBox=(await field.boundingBox())!,labelBox=(await label.boundingBox())!;
 await page.mouse.click(fieldBox.x+fieldBox.width-6,labelBox.y+labelBox.height/2);await expect(first).not.toBeFocused();
 await first.focus();await second.click();await expect(second).toBeFocused();
 for(const target of [page.getByRole('button',{name:'普通按钮',exact:true}),page.getByRole('link'),page.getByText('可聚焦内容',{exact:true}),page.getByText('可编辑内容',{exact:true})]){
  await first.focus();await target.click();await expect(target).toBeFocused();
 }
 await expect(page.getByLabel('动作次数')).toHaveText('1');
 const textarea=page.getByRole('textbox',{name:'多行说明'});await textarea.focus();await page.getByTestId('blank').click();await expect(textarea).not.toBeFocused();
});
test('right clicks and modified pointer operations do not actively blur; Tab and Shift+Tab work',async({page})=>{
 const input=await selectText(page);
 // Cancel native context-menu/default focus to observe only the shared Field policy.
 await page.getByTestId('blank').evaluate(el=>el.addEventListener('pointerdown',event=>event.preventDefault()));
 await page.getByTestId('blank').click({button:'right'});await expect(input).toBeFocused();
 await page.getByTestId('blank').click({modifiers:['Control']});await expect(input).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.getByRole('textbox',{name:'字段二'})).toBeFocused();
 await page.keyboard.press('Shift+Tab');await expect(input).toBeFocused();
});
test('search clear and Dialog/Select portals keep their focus behavior',async({page})=>{
 const search=page.getByRole('searchbox');await search.focus();await page.getByRole('button',{name:'清除搜索'}).click();await expect(search).toHaveValue('');await expect(search).toBeFocused();
 await page.getByRole('button',{name:'打开字段弹窗'}).click();const input=page.getByRole('textbox',{name:'弹窗字段'});await expect(page.getByRole('dialog')).toBeFocused();
 await page.getByRole('combobox',{name:'弹窗选择'}).click();await page.getByRole('option',{name:'Beta',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'弹窗选择'})).toBeFocused();await input.click();await expect(input).toBeFocused();
 await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).not.toBeVisible();
 await page.getByRole('textbox',{name:'字段一'}).focus();await page.getByTestId('blank').click();await expect(page.getByRole('textbox',{name:'字段一'})).not.toBeFocused();
});
