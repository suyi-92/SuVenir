import {expect,test} from '@playwright/test';
const fixture=`/@fs/${process.cwd().replaceAll('\\','/')}/tests/visual-fixtures/skeleton.html`;

test('Skeleton clamps text and list counts, provides three finite sizes and one block',async({page})=>{
 await page.goto(fixture);
 for(const [id,count] of [['defaults',3],['lower',1],['upper',6],['fraction',2],['nan',3],['infinity',3]] as const){
  await expect(page.locator(`[data-skeleton-case="${id}"] .ui-skeleton-line`)).toHaveCount(count);
 }
 await expect(page.locator('[data-skeleton-case="list"] .ui-skeleton-row')).toHaveCount(2);
 await expect(page.locator('[data-skeleton-case="block"] .ui-skeleton-bar')).toHaveCount(1);
 const heights:number[]=[];
 for(const size of ['sm','md','lg']){
  const skeleton=page.locator(`[data-skeleton-case="${size}"] .ui-skeleton`);await expect(skeleton).toHaveAttribute('data-size',size);
  heights.push((await skeleton.boundingBox())!.height);
 }
 expect(heights[0]).toBeLessThan(heights[1]);expect(heights[1]).toBeLessThan(heights[2]);
});

test('decorative placeholders have no interaction or announcements and Tab skips all rows',async({page})=>{
 await page.goto(fixture);const skeletons=page.locator('.ui-skeleton');await expect(skeletons).toHaveCount(11);
 for(const skeleton of await skeletons.all()){
  await expect(skeleton).toHaveAttribute('aria-hidden','true');await expect(skeleton).not.toHaveAttribute('role');
  await expect(skeleton.locator('button,a[href],input,select,textarea,[tabindex],[contenteditable=true]')).toHaveCount(0);
  expect((await skeleton.boundingBox())!.height).toBeGreaterThan(0);
 }
 await expect(page.getByRole('status')).toHaveCount(0);await expect(page.getByRole('alert')).toHaveCount(0);
 await page.getByRole('button',{name:'占位前的按钮'}).focus();await page.keyboard.press('Tab');await expect(page.getByRole('button',{name:'占位后的按钮'})).toBeFocused();
});

test('reduced motion explicitly stops animation while keeping placeholders visible',async({page})=>{
 await page.emulateMedia({reducedMotion:'no-preference'});await page.goto(fixture);
 await expect(page.locator('.ui-skeleton').first()).not.toHaveCSS('animation-name','none');
 await page.emulateMedia({reducedMotion:'reduce'});
 for(const skeleton of await page.locator('.ui-skeleton').all()){
  await expect(skeleton).toHaveCSS('animation-name','none');expect((await skeleton.boundingBox())!.height).toBeGreaterThan(0);
 }
});
