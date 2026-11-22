import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {inspectOwnership,resolveUiCapabilities} from '../scripts/ui-ownership.mjs';
const supported={scrollArea:'supported',identity:'verified current core',reason:'test input'};
const scan=(tsx,css='',capabilities=supported)=>inspectOwnership([{file:'src/page.tsx',text:tsx},{file:'src/page.css',text:css}],capabilities);
test('ownership rules locate disclosures, aliased overrides and private DOM writes without inspecting example strings',()=>{
 const result=scan(`import {Button as SharedButton} from '@sukit/core';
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

async function consumer(t,spec,version,{capable=false,lockVersion,pkgName='@sukit/core'}={}){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'sukit-capability-'));
 t.after(async()=>{assert.ok(path.resolve(root).startsWith(path.join(os.tmpdir(),'sukit-capability-')));await fs.rm(root,{recursive:true,force:true});});
 const write=async(file,value)=>{await fs.mkdir(path.dirname(path.join(root,file)),{recursive:true});await fs.writeFile(path.join(root,file),typeof value==='string'?value:JSON.stringify(value));};
 await write('package.json',{name:'isolated-consumer',dependencies:{[pkgName]:spec}});
 if(version){
  await write(`node_modules/${pkgName}/package.json`,{name:pkgName,version});
  if(capable){
   await write(`node_modules/${pkgName}/docs/API.md`,'Public ui-scroll-area requires ThemeProvider.');
   await write(`node_modules/${pkgName}/dist/styles.css`,'.ui-scroll-area { scrollbar-width:thin; }');
   await write(`node_modules/${pkgName}/dist/components.js`,'export function ThemeProvider(){retainScrollAreas(document);}');
   await write(`node_modules/${pkgName}/dist/scroll-area.js`,"export function bindScrollArea(node){node.classList.add('ui-scroll-area');}");
  }
 }
 if(lockVersion)await write('package-lock.json',{packages:{'':{dependencies:{[pkgName]:spec}},[`node_modules/${pkgName}`]:{version:lockVersion,resolved:spec}}});
 return root;
}
test('verified current source and an actually installed capable package require the marker and accept its correct use',async t=>{
 const source=await resolveUiCapabilities(fileURLToPath(new URL('..',import.meta.url)));
 assert.equal(source.scrollArea,'supported');assert.match(source.identity,/@sukit\/core .*workspace source/);
 const root=await consumer(t,'file:vendor/sukit-core-0.4.29.tgz','0.4.29',{capable:true,lockVersion:'0.4.29'}),cap=await resolveUiCapabilities(root);
 assert.equal(cap.scrollArea,'supported');
 const legacyRoot=await consumer(t,'file:vendor/mono-ui-core-0.4.1.tgz','0.4.1',{capable:true,lockVersion:'0.4.1',pkgName:'@mono-ui/core'}),legacyCap=await resolveUiCapabilities(legacyRoot);
 assert.equal(legacyCap.scrollArea,'supported');
 assert.match(scan('<div className="preview"/>','.preview{overflow:auto}',cap)[0].message,/missing/);
 assert.deepEqual(scan('<div className="preview ui-scroll-area"/>','.preview{overflow:auto}',cap),[]);
});
for(const version of ['0.3.0','0.4.0'])test(`fixed ${version} never accepts an ineffective marker; its normal existing pages still pass`,async t=>{
 for(const installed of [undefined,version]){
  const root=await consumer(t,`file:vendor/mono-ui-core-${version}.tgz`,installed,{pkgName:'@mono-ui/core'}),cap=await resolveUiCapabilities(root);
  assert.equal(cap.scrollArea,'unsupported');assert.match(cap.identity,new RegExp(version.replaceAll('.','\\.')));
  for(const className of ['preview','preview ui-scroll-area']){
   const findings=scan(`<div className="${className}"/>`,'.preview{overflow:auto}',cap);
   assert.equal(findings.length,1);assert.match(findings[0].message,/does not support.*adding the class cannot supply/);assert.match(findings[0].message,/Page\/Dialog/);
  }
  assert.deepEqual(scan('<div className="normal"/>','.normal{display:grid}',cap),[]);
 }
});
test('unknown, mismatched and future identities stay unconfirmed and independent ownership rules still run',async t=>{
 for(const [spec,version,options] of [['^0.4.29',undefined,{}],['0.4.29','0.4.29',{}],['0.4.29','0.4.28',{}],['0.4.29','0.4.29',{capable:true,lockVersion:'0.4.28'}]]){
  const cap=await resolveUiCapabilities(await consumer(t,spec,version,options));assert.equal(cap.scrollArea,'unknown');
  for(const className of ['preview','preview ui-scroll-area'])assert.match(scan(`<div className="${className}"/>`,'.preview{overflow:auto}',cap)[0].message,/unconfirmed/);
  const findings=scan('<button/>;document.querySelector(".ui-input")?.focus();','.ui-input{color:red}',cap);assert.equal(findings.length,3);
 }
 // Nested consumers must not inherit a neighboring repository's current source.
 const cap=await resolveUiCapabilities(fileURLToPath(new URL('../templates/desktop',import.meta.url)));
 assert.equal(cap.scrollArea,'unknown');assert.equal(cap.identity,'@sukit/core');assert.match(cap.reason,/sukit-core-0\.4\.29\.tgz.*no local installed package/);
});

test('a corrupt local installed manifest stays unconfirmed instead of claiming the known archive is not installed',async t=>{
 const root=await consumer(t,'file:vendor/mono-ui-core-0.4.0.tgz','0.4.0',{pkgName:'@mono-ui/core'});
 await fs.writeFile(path.join(root,'node_modules/@mono-ui/core/package.json'),'{invalid');
 const cap=await resolveUiCapabilities(root);
 assert.equal(cap.scrollArea,'unknown');assert.match(cap.reason,/manifest cannot be parsed:.*SyntaxError/);assert.doesNotMatch(cap.identity+' '+cap.reason,/not installed|no local installed package/);
 assert.match(scan('<div className="preview ui-scroll-area"/>','.preview{overflow:auto}',cap)[0].message,/unconfirmed/);
});

test('a local manifest read failure is reported without treating it as an absent installation',async t=>{
 const root=await consumer(t,'file:vendor/sukit-core-0.4.29.tgz','0.4.29'),manifest=path.join(root,'node_modules/@sukit/core/package.json');
 // A directory at the manifest path gives a deterministic read error on Windows
 // and Linux, without relying on user privileges or changing permissions.
 await fs.unlink(manifest);await fs.mkdir(manifest);
 const cap=await resolveUiCapabilities(root);
 assert.equal(cap.scrollArea,'unknown');assert.match(cap.reason,/manifest cannot be read:.*EISDIR/);assert.doesNotMatch(cap.identity+' '+cap.reason,/not installed|no local installed package/);
});
