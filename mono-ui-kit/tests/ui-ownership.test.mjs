import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {inspectOwnership} from '../scripts/ui-ownership.mjs';
const scan=(tsx,css='')=>inspectOwnership([{file:'src/page.tsx',text:tsx},{file:'src/page.css',text:css}]);
test('ownership rules locate disclosures, aliased overrides and private DOM writes without inspecting example strings',()=>{
 const result=scan(`import {Button as SharedButton} from '@mono-ui/core';
 const sample='<details><summary>code</summary></details>';
 const target=document.querySelector('.ui-log-region');
 const alias=target;alias.tabIndex=-1;
 const read=target?.getBoundingClientRect();
 const page=<><details><summary>Open</summary></details><SharedButton style={{color:'red'}}>Save</SharedButton></>;`);
 assert.equal(result.length,4);assert.equal(result.filter(item=>item.message.includes('mutates private')).length,1);
 assert.ok(result.every(item=>item.file==='src/page.tsx'&&item.line>0));
});
test('CSS private selectors and literal unmarked overflow owners are actionable, public markers and owned layouts are allowed',()=>{
 const result=scan(`<><div className="preview"/><div className="preview ui-scroll-area"/></>`,`.page .ui-toolbar-start{gap:4px}.preview{max-height:80px;overflow:auto}`);
 assert.equal(result.length,2);assert.ok(result.some(item=>item.file.endsWith('.css')));assert.ok(result.some(item=>item.message.includes('missing')));
 assert.deepEqual(scan(`<div id="own" tabIndex={-1} className="preview ui-scroll-area"/>;document.getElementById('own')?.focus();`,`.preview.ui-scroll-area{max-height:80px;overflow:auto}`),[]);
 assert.deepEqual(scan(`const privateObservation=document.querySelector('.ui-log-region')?.tabIndex;`),[]);
});
test('template checks use the same executable ownership rules',async()=>{
 for(const name of ['check-ui.mjs','ui-ownership.mjs'])assert.equal(await fs.readFile(new URL(`../scripts/${name}`,import.meta.url),'utf8'),await fs.readFile(new URL(`../templates/desktop/scripts/${name}`,import.meta.url),'utf8'));
});
