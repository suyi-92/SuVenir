import path from 'node:path';
import {expect,type Locator,type Page} from '@playwright/test';

// Vite serves this maintained fixture through its allowed workspace; no product test route.
export const fixture=(query:string)=>`/@fs/${path.resolve('tests/visual-fixtures/behavior.html').replaceAll('\\','/')}?${query}`;
export async function clickCenter(page:Page,target:Locator){
 const rect=await target.boundingBox();expect(rect).not.toBeNull();
 await page.mouse.click(rect!.x+rect!.width/2,rect!.y+rect!.height/2);
}
export async function expectScopesReleased(page:Page){
 await expect(page.locator('.ui-select-menu')).toHaveCount(0);
 await expect(page.locator('[data-ui-select-pointer-scope]')).toHaveCount(0);
 await expect(page.locator('body')).not.toHaveCSS('pointer-events','none');
}
