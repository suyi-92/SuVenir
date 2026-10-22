import {expect,test} from '@playwright/test';
import {fixture as behaviorFixture} from './behavior-helpers';

const fixture=(query='')=>behaviorFixture(`case=table-sorting${query}`);

test('controlled headers cycle none/asc/desc/none and changing columns begins ascending',async({page})=>{
 await page.goto(fixture());
 const name=page.getByRole('columnheader').filter({has:page.getByRole('button',{name:/^名称，/})});
 const date=page.getByRole('columnheader').filter({has:page.getByRole('button',{name:/^更新日期，/})});
 await expect(page.locator('th[aria-sort]')).toHaveCount(0);
 await page.getByRole('button',{name:'名称，升序排序',exact:true}).click();await expect(name).toHaveAttribute('aria-sort','ascending');
 await page.getByRole('button',{name:'名称，降序排序',exact:true}).click();await expect(name).toHaveAttribute('aria-sort','descending');
 await page.getByRole('button',{name:'名称，清除排序',exact:true}).click();await expect(page.locator('th[aria-sort]')).toHaveCount(0);
 await page.getByRole('button',{name:'名称，升序排序',exact:true}).click();
 await page.getByRole('button',{name:'更新日期，升序排序',exact:true}).click();
 await expect(date).toHaveAttribute('aria-sort','ascending');await expect(name).not.toHaveAttribute('aria-sort');await expect(page.locator('th[aria-sort]')).toHaveCount(1);
 await expect(page.getByLabel('排序回调')).toHaveText(JSON.stringify([
  {columnKey:'name',direction:'asc'},{columnKey:'name',direction:'desc'},null,{columnKey:'name',direction:'asc'},{columnKey:'updated',direction:'asc'},
 ]));
});

test('rejected sort changes do not advance internal state; later parent updates take effect',async({page})=>{
 await page.goto(fixture('&locked'));
 const header=page.getByRole('button',{name:'名称，升序排序',exact:true});
 await header.click();await header.click();
 await expect(page.getByLabel('排序受控值')).toHaveText('null');await expect(page.locator('th[aria-sort]')).toHaveCount(0);
 await expect(page.getByLabel('排序回调')).toHaveText('[{"columnKey":"name","direction":"asc"},{"columnKey":"name","direction":"asc"}]');
 await page.getByRole('button',{name:'父组件设置名称升序'}).click();
 await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','ascending');
 await page.getByRole('button',{name:'名称，降序排序',exact:true}).click();
 await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','ascending');
 await page.getByRole('button',{name:'切换父组件接受排序'}).click();
 await page.getByRole('button',{name:'名称，降序排序',exact:true}).click();await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','descending');
});

test('shared native buttons support Enter and Space with focus, table semantics, and ARIA only on the active th',async({page})=>{
 await page.goto(fixture());
 await page.keyboard.press('Tab');await expect(page.getByRole('checkbox',{name:'全选当前可选行'})).toBeFocused();
 await page.keyboard.press('Tab');const header=page.getByRole('button',{name:/^名称，/});await expect(header).toBeFocused();
 await expect(header).toHaveClass('ui-button');await expect(header).toHaveAttribute('type','button');
 // Shared ghost Button transitions its focus border over 120ms; wait for the
 // visible style instead of sampling the transparent first animation frame.
 await expect.poll(()=>header.evaluate(element=>{
  const style=getComputedStyle(element);
  return element.matches(':focus-visible')&&style.borderTopColor!=='rgba(0, 0, 0, 0)'&&style.borderTopWidth==='1px';
 })).toBe(true);
 await page.keyboard.press('Enter');await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','ascending');await expect(header).toBeFocused();
 await page.keyboard.press('Space');await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','descending');await expect(header).toBeFocused();
 await page.keyboard.press('Enter');await expect(page.locator('[aria-sort]')).toHaveCount(0);
 await expect(page.getByRole('table',{name:'排序契约表格'})).toHaveCount(1);await expect(page.locator('table>thead>tr>th')).toHaveCount(4);
 await expect(page.locator('table>tbody>tr')).toHaveCount(3);await expect(page.locator('table>tbody>tr>td')).toHaveCount(12);
 await expect(page.getByLabel('排序提交次数')).toHaveText('0');
});

test('core preserves supplied order, immutable inputs, checked keys and selected row while emitting sorting',async({page})=>{
 const errors:string[]=[];page.on('pageerror',error=>errors.push(error.message));await page.goto(fixture());
 const input=await page.getByLabel('排序输入记录').textContent();const cells=page.locator('tbody tr td:nth-child(2)');
 await expect(cells).toHaveText(['项目 10','项目 2','项目 1']);
 for(const action of ['名称，升序排序','名称，降序排序','更新日期，升序排序']){
  await page.getByRole('button',{name:action,exact:true}).click();await expect(cells).toHaveText(['项目 10','项目 2','项目 1']);
  await expect(page.getByLabel('排序输入记录')).toHaveText(input!);await expect(page.getByLabel('排序勾选集合')).toHaveText('["b"]');
  await expect(page.getByLabel('排序勾选回调次数')).toHaveText('0');await expect(page.getByRole('checkbox',{name:'勾选项目 10'})).toBeChecked();
  await expect(page.locator('tbody tr[aria-current=true]')).toContainText('项目 2');
 }
 expect(errors).toEqual([]);
});

test('sortable columns without a sorting configuration keep legacy noninteractive headings',async({page})=>{
 await page.goto(fixture('&legacy'));
 await expect(page.locator('thead button[data-ui-table-sort]')).toHaveCount(0);await expect(page.locator('th[aria-sort]')).toHaveCount(0);
 await expect(page.getByRole('columnheader',{name:'名称',exact:true})).toHaveText('名称');
 await expect(page.getByRole('columnheader',{name:'更新日期',exact:true})).toHaveText('更新日期');
 await page.getByRole('columnheader',{name:'名称',exact:true}).click();await expect(page.getByLabel('排序回调')).toHaveText('[]');
});

for(const columnKey of ['missing','note']){
 test(`an unmatched or nonsortable sort key (${columnKey}) marks no unrelated column`,async({page})=>{
  await page.goto(fixture(`&invalid=${columnKey}`));await expect(page.locator('th[aria-sort]')).toHaveCount(0);
  await expect(page.getByRole('columnheader',{name:'说明',exact:true}).getByRole('button')).toHaveCount(0);
  await page.getByRole('button',{name:'名称，升序排序',exact:true}).click();await expect(page.locator('th[aria-sort]')).toHaveAttribute('aria-sort','ascending');
  await expect(page.getByLabel('排序回调')).toHaveText('[{"columnKey":"name","direction":"asc"}]');
 });
}
