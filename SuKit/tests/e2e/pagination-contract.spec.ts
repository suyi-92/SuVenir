import {expect,test} from '@playwright/test';
import {fixture as behaviorFixture} from './behavior-helpers';

const fixture=(query='')=>behaviorFixture(`case=pagination${query}`);

test('controlled pagination traverses pages and shows a partial last page without extra edge callbacks',async({page})=>{
 await page.goto(fixture());
 const nav=page.getByRole('navigation',{name:'分页',exact:true}),previous=nav.getByRole('button',{name:'上一页'}),next=nav.getByRole('button',{name:'下一页'});
 await expect(nav).toContainText('第 1–10 条，共 23 条');await expect(nav).toContainText('第 1 / 3 页');await expect(previous).toBeDisabled();
 await next.click();await expect(nav).toContainText('第 11–20 条，共 23 条');await expect(previous).toBeEnabled();
 await next.click();await expect(nav).toContainText('第 21–23 条，共 23 条');await expect(nav).toContainText('第 3 / 3 页');await expect(next).toBeDisabled();
 await previous.click();await expect(nav).toContainText('第 2 / 3 页');await expect(next).toBeEnabled();
 await expect(page.getByLabel('分页回调')).toHaveText('[2,3,2]');
});

test('parent rejection leaves page and size controlled; later parent changes never cause correction callbacks',async({page})=>{
 await page.goto(fixture('&locked'));
 const nav=page.getByRole('navigation',{name:'分页',exact:true}),next=nav.getByRole('button',{name:'下一页'}),size=nav.getByRole('combobox',{name:'每页数量'});
 await next.click();await next.click();await expect(nav).toContainText('第 1 / 3 页');await expect(page.getByLabel('分页回调')).toHaveText('[2,2]');
 await size.click();await page.getByRole('option',{name:'5 条 / 页',exact:true}).click();
 await expect(size).toHaveText('10 条 / 页');await expect(page.getByLabel('数量受控值')).toHaveText('10');await expect(page.getByLabel('数量回调')).toHaveText('[5]');
 await page.getByRole('button',{name:'父组件设置第 3 页'}).click();await expect(nav).toContainText('第 3 / 3 页');
 await page.getByRole('button',{name:'父组件减少总数为 6'}).click();await expect(nav).toContainText('第 1–6 条，共 6 条');await expect(nav).toContainText('第 1 / 1 页');
 await expect(nav.getByRole('button',{name:'上一页'})).toBeDisabled();await expect(next).toBeDisabled();
 await expect(page.getByLabel('分页受控值')).toHaveText('3');await expect(page.getByLabel('分页回调')).toHaveText('[2,2]');await expect(page.getByLabel('数量回调')).toHaveText('[5]');
});

test('size requests do not implicitly reset the parent page and selecting the current size emits nothing',async({page})=>{
 await page.goto(fixture('&page=3'));
 const nav=page.getByRole('navigation',{name:'分页',exact:true}),size=nav.getByRole('combobox',{name:'每页数量'});
 await size.click();await page.getByRole('option',{name:'10 条 / 页',exact:true}).click();await expect(page.getByLabel('数量回调')).toHaveText('[]');
 await size.click();await page.getByRole('option',{name:'5 条 / 页',exact:true}).click();
 await expect(page.getByLabel('分页受控值')).toHaveText('3');await expect(nav).toContainText('第 11–15 条，共 23 条');await expect(nav).toContainText('第 3 / 5 页');
 await expect(page.getByLabel('分页回调')).toHaveText('[]');await expect(page.getByLabel('数量回调')).toHaveText('[5]');
 await expect(page.getByLabel('数量输入选项')).toHaveText('[5,10,20]');
});

for(const total of [0,1,10]){
 test(`zero and single-page edge ${total} has no ineffective navigation`,async({page})=>{
  await page.goto(fixture(`&total=${total}`));const nav=page.getByRole('navigation',{name:'分页',exact:true});
  await expect(nav.getByRole('button',{name:'上一页'})).toBeDisabled();await expect(nav.getByRole('button',{name:'下一页'})).toBeDisabled();
  await expect(nav).toContainText(total===0?'共 0 条':`第 1–${total} 条，共 ${total} 条`);await expect(nav).toContainText(total===0?'暂无数据':'第 1 / 1 页');
  await expect(nav).not.toContainText('第 1 / 0 页');await expect(page.getByLabel('分页回调')).toHaveText('[]');await expect(page.getByLabel('数量回调')).toHaveText('[]');
 });
}

for(const scenario of [
 {query:'&total=-1&size=0&page=-3',range:'共 0 条',info:'暂无数据',size:'10 条 / 页'},
 {query:'&total=NaN&size=Infinity&page=NaN',range:'共 0 条',info:'暂无数据',size:'10 条 / 页'},
 {query:'&total=Infinity&size=-2&page=Infinity',range:'共 0 条',info:'暂无数据',size:'10 条 / 页'},
 {query:'&total=23.9&size=5.8&page=2.7',range:'第 6–10 条，共 23 条',info:'第 2 / 5 页',size:'5 条 / 页'},
 {query:'&total=23&size=NaN&page=100',range:'第 21–23 条，共 23 条',info:'第 3 / 3 页',size:'10 条 / 页'},
 {query:'&total=1e30&size=1e30&page=1e30',range:'第 1–9007199254740991 条，共 9007199254740991 条',info:'第 1 / 1 页',size:'9007199254740991 条 / 页'},
 {query:'&total=23&size=0.5&page=-Infinity',range:'第 1–10 条，共 23 条',info:'第 1 / 3 页',size:'10 条 / 页'},
]){
 test(`invalid numeric inputs normalize only their display: ${scenario.query}`,async({page})=>{
  await page.goto(fixture(scenario.query));const nav=page.getByRole('navigation',{name:'分页',exact:true});
  await expect(nav).toContainText(scenario.range);await expect(nav).toContainText(scenario.info);await expect(nav.getByRole('combobox',{name:'每页数量'})).toHaveText(scenario.size);
  await expect(page.getByLabel('分页回调')).toHaveText('[]');await expect(page.getByLabel('数量回调')).toHaveText('[]');
 });
}

test('size options ignore invalid and duplicate entries, preserve input, and include current size',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture('&invalid-options&size=7'));
 await page.getByRole('combobox',{name:'每页数量'}).click();await expect(page.getByRole('option')).toHaveText(['5 条 / 页','20 条 / 页','7 条 / 页']);
 await page.getByRole('option',{name:'20 条 / 页',exact:true}).click();await expect(page.getByLabel('数量回调')).toHaveText('[20]');
 await expect(page.getByLabel('数量输入选项')).toHaveText('[0,null,5,5,2.5,-2,null,9007199254740992,20]');expect(errors).toEqual([]);
});

for(const missing of ['without-options','without-size-callback']){
 test(`size selector is optional and requires both props: ${missing}`,async({page})=>{
  await page.goto(fixture(`&${missing}`));await expect(page.getByRole('combobox')).toHaveCount(0);
  await page.getByRole('button',{name:'下一页'}).click();await expect(page.getByRole('navigation',{name:'分页',exact:true})).toContainText('第 2 / 3 页');
 });
}

test('shared buttons and select support keyboard, visible focus, named navigation, status and form non-submit',async({page})=>{
 await page.goto(fixture('&label=项目分页'));
 const nav=page.getByRole('navigation',{name:'项目分页',exact:true}),size=nav.getByRole('combobox',{name:'每页数量'}),next=nav.getByRole('button',{name:'下一页'});
 await expect(nav.getByRole('status')).toHaveAttribute('aria-live','polite');await expect(nav.getByRole('status')).toHaveAttribute('aria-atomic','true');
 await page.keyboard.press('Tab');await expect(size).toBeFocused();await page.keyboard.press('Tab');await expect(next).toBeFocused();
 await expect(next).toHaveClass('ui-button');await expect(next).toHaveAttribute('type','button');
 await expect.poll(()=>next.evaluate(element=>element.matches(':focus-visible')&&getComputedStyle(element).boxShadow!=='none')).toBe(true);
 await page.keyboard.press('Enter');await expect(nav).toContainText('第 2 / 3 页');await expect(next).toBeFocused();
 await page.keyboard.press('Space');await expect(nav).toContainText('第 3 / 3 页');
 const previous=nav.getByRole('button',{name:'上一页'});await previous.focus();await page.keyboard.press('Space');await expect(nav).toContainText('第 2 / 3 页');
 await size.focus();await page.keyboard.press('Enter');await expect(page.getByRole('option',{name:'10 条 / 页',exact:true})).toBeFocused();
 await page.keyboard.press('Home');await expect(page.getByRole('option',{name:'5 条 / 页',exact:true})).toBeFocused();await page.keyboard.press('Enter');
 await expect(size).toHaveText('5 条 / 页');await expect(size).toBeFocused();await expect(page.getByLabel('分页提交次数')).toHaveText('0');
});

for(const theme of ['light','dark']){
 test(`pagination wraps within narrow containers and retains controls in ${theme} theme`,async({page})=>{
  await page.setViewportSize({width:380,height:780});await page.addInitScript(theme=>localStorage.setItem('mono-theme',theme),theme);await page.goto(fixture());
  const nav=page.getByRole('navigation',{name:'分页',exact:true});await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await expect(nav.getByText('第 1–10 条，共 23 条',{exact:true})).toBeVisible();await expect(nav.getByText('第 1 / 3 页',{exact:true})).toBeVisible();
  for(const control of [nav.getByRole('combobox'),nav.getByRole('button',{name:'上一页'}),nav.getByRole('button',{name:'下一页'})]){
   await expect(control).toBeVisible();const rect=await control.boundingBox();expect(rect).not.toBeNull();expect(rect!.x).toBeGreaterThanOrEqual(0);expect(rect!.x+rect!.width).toBeLessThanOrEqual(380);
  }
  expect(await nav.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await nav.getByRole('button',{name:'下一页'}).click();await expect(nav).toContainText('第 2 / 3 页');
 });
}
