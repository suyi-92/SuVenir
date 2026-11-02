import path from 'node:path';
import {expect,test} from '@playwright/test';
const fixture=`/@fs/${path.resolve('tests/visual-fixtures/panel-fill.html').replaceAll('\\','/')}?pagefill`;
test('opt-in Page fill follows parent height and still grows naturally for long content',async({page})=>{
 await page.goto(fixture);const filled=page.getByTestId('page-fill-host').locator('.ui-page');
 await expect(filled).toHaveAttribute('data-fill','true');await expect(filled).toHaveCSS('display','flex');
 await expect.poll(async()=>(await filled.boundingBox())!.height).toBe(500);
 await page.getByRole('button',{name:'增高页面容器',exact:true}).click();
 await expect.poll(async()=>(await filled.boundingBox())!.height).toBe(780);
 const natural=page.getByTestId('page-default-host').locator('.ui-page');await expect(natural).not.toHaveAttribute('data-fill');expect((await natural.boundingBox())!.height).toBeLessThan(500);
 await page.getByRole('button',{name:'显示长页面内容',exact:true}).click();
 await expect.poll(async()=>(await filled.boundingBox())!.height).toBeGreaterThan(1000);
 await expect(filled).toHaveCSS('overflow-y','visible');
 await page.getByText('完整内容第 90 行',{exact:true}).scrollIntoViewIfNeeded();await expect(page.getByText('完整内容第 90 行',{exact:true})).toBeInViewport();
});
