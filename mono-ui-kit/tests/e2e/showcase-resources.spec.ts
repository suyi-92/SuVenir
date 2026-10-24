import {expect,test,type Page} from '@playwright/test';

const scene=(page:Page)=>page.getByTestId('showcase-resources');
const action=(page:Page,name:string)=>scene(page).getByRole('button',{name,exact:true});
const preview=(page:Page)=>scene(page).getByLabel('展厅预览资源名称',{exact:true});
const path=(page:Page)=>scene(page).getByRole('textbox',{name:'导入路径（模拟选择）',exact:true});
async function enter(page:Page){
 await page.goto('/');await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'界面模板',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'资源浏览',exact:true}).click();
 await expect(preview(page)).toHaveText('品牌视觉规范 · 设计说明.txt');
}
async function settings(page:Page){await action(page,'演示设置').click();}

test('showcase resource focus differs from accepted selection, with empty and long-path recovery',async({page})=>{
 await enter(page);const tree=scene(page).getByRole('tree',{name:'展厅合成资源树',exact:true});
 const brief=tree.locator('[data-tree-id="brief"]'),palette=tree.locator('[data-tree-id="palette"]');
 await brief.focus();await page.keyboard.press('ArrowDown');await expect(palette).toBeFocused();await expect(preview(page)).toHaveText('品牌视觉规范 · 设计说明.txt');
 await page.keyboard.press('Enter');await expect(preview(page)).toHaveText('主题与颜色清单.txt');
 await expect(scene(page).getByRole('textbox',{name:'所选资源路径',exact:true})).toHaveAttribute('readonly','');
 await action(page,'空资源').click();await expect(scene(page).getByRole('group',{name:'展厅合成资源树'})).toBeVisible();await expect(scene(page).getByRole('heading',{name:'尚未选择资源'})).toBeVisible();
 await scene(page).getByRole('button',{name:'恢复正常资源',exact:true}).first().click();await expect(preview(page)).toHaveText('品牌视觉规范 · 设计说明.txt');
 await action(page,'长路径').click();await expect(preview(page)).toHaveText('ContinuousEnglishResourceNameWithoutBreaksAndWithMoreCharacters.txt');
 await expect(scene(page).getByRole('textbox',{name:'所选资源路径',exact:true})).toHaveValue('E:\\SyntheticResources\\'+'ContinuousEnglishDirectoryWithoutBreaks\\'.repeat(5)+'Preview.txt');
});

test('showcase resources preserve DOM and local draft while dragging and keyboard resizing',async({page})=>{
 await enter(page);const tree=scene(page).getByRole('tree',{name:'展厅合成资源树',exact:true});
 const draft=scene(page).getByRole('textbox',{name:'预览备注',exact:true});await draft.fill('拖动后保留');await tree.evaluate(node=>node.setAttribute('data-stable','yes'));
 const separator=scene(page).getByRole('separator',{name:'展厅资源目录',exact:true});await separator.focus();await page.keyboard.press('ArrowRight');await expect(separator).toHaveAttribute('aria-valuenow','41');
 await expect(tree).toHaveAttribute('data-stable','yes');await expect(draft).toHaveValue('拖动后保留');
 const box=await separator.boundingBox();expect(box).not.toBeNull();await page.mouse.move(box!.x+box!.width/2,box!.y+18);await page.mouse.down();await page.mouse.move(box!.x+box!.width/2+25,box!.y+18,{steps:4});await page.mouse.up();
 expect(Number(await separator.getAttribute('aria-valuenow'))).toBeGreaterThan(41);await expect(tree).toHaveAttribute('data-stable','yes');await expect(draft).toHaveValue('拖动后保留');
});

test('showcase path cancellation preserves text, failure persists, and retry accepts the current result mode',async({page})=>{
 await enter(page);await path(page).fill('  E:\\手动输入\\保留.txt  ');await settings(page);
 await scene(page).getByRole('radio',{name:'取消：保留当前路径',exact:true}).click();await action(page,'选择导入路径（模拟选择）').click();
 await expect(path(page)).toHaveAttribute('readonly','');await expect(scene(page).getByLabel('展厅路径选择结果')).toHaveText('已取消模拟选择，保留当前路径。');await expect(path(page)).toHaveValue('  E:\\手动输入\\保留.txt  ');
 await scene(page).getByRole('radio',{name:'失败：保留错误与重试入口',exact:true}).click();await action(page,'选择导入路径（模拟选择）').click();await expect(scene(page).getByRole('alert')).toContainText('模拟选择失败');
 await scene(page).getByRole('radio',{name:'成功：返回合成路径',exact:true}).click();await expect(scene(page).getByRole('alert')).toBeVisible();await action(page,'重试模拟选择').click();
 await expect(path(page)).toHaveValue('\\\\demo-server\\合成共享\\资源 B\\预览 "副本".txt');await expect(scene(page).getByRole('alert')).toHaveCount(0);
 await action(page,'清除导入路径（模拟选择）').click();await expect(path(page)).toHaveValue('');
 await scene(page).getByRole('checkbox',{name:'导入路径只读',exact:true}).check();await expect(action(page,'选择导入路径（模拟选择）')).toBeDisabled();
});

test('showcase resource reset and leaving invalidate the pending picker without changing stored workbench data',async({page})=>{
 await enter(page);const stored=await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}));
 await path(page).fill('临时导入路径');await action(page,'选择导入路径（模拟选择）').click();await page.getByRole('button',{name:'重置此场景',exact:true}).click();
 await expect(path(page)).toHaveValue("E:\\合成资源\\设计文档\\品牌视觉规范 '初稿'.txt");
 await action(page,'选择导入路径（模拟选择）').click();await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'任务与日志',exact:true}).click();
 await page.getByRole('navigation',{name:'组件展厅页面'}).getByRole('button',{name:'资源浏览',exact:true}).click();await page.waitForTimeout(800);
 await expect(path(page)).toHaveValue("E:\\合成资源\\设计文档\\品牌视觉规范 '初稿'.txt");await expect(scene(page).getByRole('alert')).toHaveCount(0);
 expect(await page.evaluate(()=>({records:localStorage.getItem('mono-records-v1'),preferences:localStorage.getItem('mono-preferences')}))).toEqual(stored);
});
