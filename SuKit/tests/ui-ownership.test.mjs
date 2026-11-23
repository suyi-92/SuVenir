import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {CHECKER_VERSION,inspectOwnership,inspectUiDependency,resolveUiCapabilities} from '../scripts/ui-ownership.mjs';
import {runCli} from '../scripts/check-ui.mjs';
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
 assert.equal(cap.scrollArea,'unknown');assert.equal(cap.identity,'@sukit/core');assert.match(cap.reason,/sukit-core-0\.4\.30\.tgz.*no local installed package/);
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

async function fullVerifiedConsumer(t,{version='0.4.29',pkgName='@sukit/core'}={}){
 const archiveName=pkgName==='@sukit/core'?`sukit-core-${version}.tgz`:`mono-ui-core-${version}.tgz`;
 const spec=`file:vendor/${archiveName}`;
 const root=await consumer(t,spec,version,{capable:true,lockVersion:version,pkgName});
 const archiveBytes=Buffer.from(`synthetic archive bytes for ${pkgName}@${version}`);
 const sha256=crypto.createHash('sha256').update(archiveBytes).digest('hex');
 const integrity='sha512-'+crypto.createHash('sha512').update(archiveBytes).digest('base64');
 const vendorPath=path.join(root,'vendor',archiveName);
 await fs.mkdir(path.dirname(vendorPath),{recursive:true});
 await fs.writeFile(vendorPath,archiveBytes);
 await fs.writeFile(vendorPath+'.json',JSON.stringify({name:pkgName,version,sha256},null,2));
 await fs.writeFile(path.join(root,'package-lock.json'),JSON.stringify({
  packages:{
   '':{dependencies:{[pkgName]:spec}},
   [`node_modules/${pkgName}`]:{version,resolved:spec,integrity},
  },
 },null,2));
 await fs.writeFile(path.join(root,'ui-system.json'),JSON.stringify({
  schemaVersion:1,
  package:pkgName,
  version,
  archive:`vendor/${archiveName}`,
  sha256,
  visualBaseline:'pending-review',
  history:[{from:'0.4.28',to:version,status:'dependency-edited-pending-install-and-review'}],
 },null,2));
 await fs.mkdir(path.join(root,`node_modules/${pkgName}/docs/components`),{recursive:true});
 await fs.mkdir(path.join(root,`node_modules/${pkgName}/dist/guidelines`),{recursive:true});
 await fs.writeFile(path.join(root,`node_modules/${pkgName}/dist/index.d.ts`),'export declare function Button(): null;\n');
 return {root,sha256,vendorPath};
}

async function execCli(argv){
 const out=[],err=[];
 const res=await runCli(argv,{stdout:line=>out.push(line),stderr:line=>err.push(line)});
 return {...res,stdout:out.join('\n'),stderr:err.join('\n')};
}

test('inspectUiDependency reports source workspace, verified vendor consumer, and uninstalled/mismatched states with accurate paths',async t=>{
 assert.equal(CHECKER_VERSION,'1.1.0');
 const sukitRoot=fileURLToPath(new URL('..',import.meta.url));
 const wsDep=await inspectUiDependency(sukitRoot);
 assert.equal(wsDep.sourceWorkspace,true);
 assert.equal(wsDep.packageName,'@sukit/core');
 assert.equal(wsDep.installedVerified,true);
 assert.equal(wsDep.lockfileStatus,'verified');
 assert.equal(wsDep.scrollArea,'supported');
 assert.equal(wsDep.paths.packageRoot,path.join(sukitRoot,'packages/core'));
 assert.equal(wsDep.paths.apiDoc,path.join(sukitRoot,'packages/core/docs/API.md'));
 assert.equal(wsDep.paths.componentDocsDir,path.join(sukitRoot,'packages/core/docs/components'));

 const {root:verifiedRoot,sha256,vendorPath}=await fullVerifiedConsumer(t);
 const okDep=await inspectUiDependency(verifiedRoot);
 assert.equal(okDep.sourceWorkspace,false);
 assert.equal(okDep.packageName,'@sukit/core');
 assert.equal(okDep.declaredSpec,'file:vendor/sukit-core-0.4.29.tgz');
 assert.equal(okDep.declaredVersion,'0.4.29');
 assert.equal(okDep.installedVersion,'0.4.29');
 assert.equal(okDep.installedSymbolicLink,false);
 assert.equal(okDep.installedVerified,true);
 assert.equal(okDep.lockfileStatus,'verified');
 assert.equal(okDep.archive.verified,true);
 assert.equal(okDep.archive.sha256,sha256);
 assert.equal(okDep.uiSystem.present,true);
 assert.equal(okDep.uiSystem.visualBaseline,'pending-review');
 assert.equal(okDep.uiSystem.lastHistoryStatus,'dependency-edited-pending-install-and-review');
 assert.equal(okDep.uiSystem.matchesInstalled,true);
 assert.equal(okDep.paths.apiDoc,path.join(verifiedRoot,'node_modules/@sukit/core/docs/API.md'));
 assert.equal(okDep.paths.componentDocsDir,path.join(verifiedRoot,'node_modules/@sukit/core/docs/components'));
 assert.equal(okDep.paths.declarations,path.join(verifiedRoot,'node_modules/@sukit/core/dist/index.d.ts'));
 assert.equal(okDep.paths.guidelinesDir,path.join(verifiedRoot,'node_modules/@sukit/core/dist/guidelines'));

 // Tampering with vendor archive invalidates archive.verified and installedVerified
 await fs.appendFile(vendorPath,'tampered');
 const tamperedDep=await inspectUiDependency(verifiedRoot);
 assert.equal(tamperedDep.archive.verified,false);
 assert.equal(tamperedDep.installedVerified,false);

 // Uninstalled template consumer and lock-mismatch consumer
 const uninstalledDep=await inspectUiDependency(path.join(sukitRoot,'templates/desktop'));
 assert.equal(uninstalledDep.installedVersion,null);
 assert.equal(uninstalledDep.installedVerified,false);
 assert.equal(uninstalledDep.scrollArea,'unknown');
 assert.equal(uninstalledDep.paths.apiDoc,null);

 const mismatchRoot=await consumer(t,'file:vendor/sukit-core-0.4.29.tgz','0.4.29',{capable:true,lockVersion:'0.4.28'});
 const mismatchDep=await inspectUiDependency(mismatchRoot);
 assert.equal(mismatchDep.lockfileStatus,'mismatch');
 assert.equal(mismatchDep.installedVerified,false);
 assert.equal(mismatchDep.scrollArea,'unknown');
});

test('check-ui --project --strict --format json passes clean projects, locates violations, and fails unconfirmed dependencies',async t=>{
 const {root:cleanRoot}=await fullVerifiedConsumer(t);
 await fs.mkdir(path.join(cleanRoot,'src'),{recursive:true});
 await fs.writeFile(path.join(cleanRoot,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");

 const cleanRun=await execCli(['--project',cleanRoot,'--strict','--format','json']);
 assert.equal(cleanRun.exitCode,0);
 assert.equal(cleanRun.stderr,'');
 const cleanJson=JSON.parse(cleanRun.stdout);
 assert.equal(cleanJson.schemaVersion,1);
 assert.equal(cleanJson.checkerVersion,'1.1.0');
 assert.equal(cleanJson.mode,'strict');
 assert.equal(cleanJson.status,'passed');
 assert.equal(cleanJson.targets.length,1);
 assert.equal(cleanJson.targets[0].activeFindingsCount,0);

 // Subprocess execution emits pure JSON on stdout and exits 1 on violation with exact line numbers
 await fs.writeFile(path.join(cleanRoot,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport function App(){\n return <button type=\"button\">Raw</button>;\n}\n");
 const checkScript=fileURLToPath(new URL('../scripts/check-ui.mjs',import.meta.url));
 const proc=spawnSync(process.execPath,[checkScript,'--project',cleanRoot,'--strict','--format','json'],{encoding:'utf8',windowsHide:true});
 assert.equal(proc.status,1);
 assert.equal(proc.stderr,'');
 const failJson=JSON.parse(proc.stdout);
 assert.equal(failJson.status,'failed');
 assert.equal(failJson.exitCode,1);
 assert.equal(failJson.targets[0].activeFindingsCount,1);
 assert.deepEqual(failJson.targets[0].findings,[{
  file:'src/App.tsx',
  line:3,
  message:'Raw <button> duplicates a managed primitive; compose the shared component or extend it.',
 }]);

 // Explicit --project with scrollArea === 'unknown' fails --strict even with zero TSX violations
 const unknownRoot=await consumer(t,'file:vendor/sukit-core-0.4.29.tgz',undefined);
 await fs.mkdir(path.join(unknownRoot,'src'),{recursive:true});
 await fs.writeFile(path.join(unknownRoot,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
 const unknownRun=await execCli(['--project',unknownRoot,'--strict','--format','json']);
 assert.equal(unknownRun.exitCode,1);
 const unknownJson=JSON.parse(unknownRun.stdout);
 assert.equal(unknownJson.status,'failed');
 assert.equal(unknownJson.targets[0].activeFindingsCount,0);
 assert.match(unknownJson.targets[0].identityError,/unconfirmed/);
});

test('check-ui --files loads project src CSS overflow context, ignores unrelated violations/baselines, and rejects escaping paths',async t=>{
 const {root:projRoot}=await fullVerifiedConsumer(t);
 await fs.mkdir(path.join(projRoot,'src'),{recursive:true});
 await fs.writeFile(path.join(projRoot,'src/styles.css'),'.paste-preview { max-height: 160px; overflow: auto; }\n.ui-button { color: red; }\n');
 await fs.writeFile(path.join(projRoot,'src/Legacy.tsx'),'export const Legacy = () => <button>Old</button>;\n');
 await fs.writeFile(path.join(projRoot,'src/Feature.tsx'),'export const Feature = () => <div className="paste-preview">Text</div>;\n');
 await fs.writeFile(path.join(projRoot,'ui-ownership-baseline.json'),JSON.stringify({
  schemaVersion:1,
  description:'legacy baseline',
  entries:[
   {file:'src/Feature.tsx',message:'Declared CSS scroll owner (paste-preview) is missing the public ui-scroll-area marker (requires ThemeProvider; @sukit/core 0.4.29 (installed for file:vendor/sukit-core-0.4.29.tgz)).',count:1},
  ],
 },null,2));

 // Scoped --files check catches missing ui-scroll-area via src/styles.css context, ignores src/Legacy.tsx and src/styles.css private selector, and does NOT auto-load baseline
 const missingMarkerRun=await execCli(['--project',projRoot,'--files','src/Feature.tsx','--strict','--format','json']);
 assert.equal(missingMarkerRun.exitCode,1);
 const missingJson=JSON.parse(missingMarkerRun.stdout);
 assert.equal(missingJson.targets[0].baseline,null);
 assert.deepEqual(missingJson.targets[0].scopedFiles,['src/Feature.tsx']);
 assert.equal(missingJson.targets[0].activeFindingsCount,1);
 assert.equal(missingJson.targets[0].findings[0].file,'src/Feature.tsx');
 assert.match(missingJson.targets[0].findings[0].message,/paste-preview.*missing the public ui-scroll-area/);

 // Once Feature.tsx adds ui-scroll-area, scoped --files check passes despite Legacy.tsx and styles.css violations
 await fs.writeFile(path.join(projRoot,'src/Feature.tsx'),'export const Feature = () => <div className="paste-preview ui-scroll-area">Text</div>;\n');
 const fixedRun=await execCli(['--project',projRoot,'--files','src/Feature.tsx','--strict','--format','json']);
 assert.equal(fixedRun.exitCode,0);
 assert.equal(JSON.parse(fixedRun.stdout).status,'passed');

 // Rejects escaping paths, missing files, and unsupported extensions
 for(const badArgs of [
  ['--project',projRoot,'--files','../outside.tsx','--format','json'],
  ['--project',projRoot,'--files','src/Missing.tsx','--format','json'],
  ['--project',projRoot,'--file','package.json','--format','json'],
  ['--project',projRoot,'--unknown-flag'],
 ]){
  const badRun=await execCli(badArgs);
  assert.equal(badRun.exitCode,1,JSON.stringify(badArgs));
 }
});

test('check-ui --baseline ratchets by (file, message) count across line shifts and blocks extra or new-file violations',async t=>{
 const {root:projRoot}=await fullVerifiedConsumer(t);
 await fs.mkdir(path.join(projRoot,'src'),{recursive:true});
 const rawButtonMsg='Raw <button> duplicates a managed primitive; compose the shared component or extend it.';
 await fs.writeFile(path.join(projRoot,'src/Legacy.tsx'),'export const Legacy = () => <button>One</button>;\n');
 const baselineFile=path.join(projRoot,'ui-ownership-baseline.json');
 await fs.writeFile(baselineFile,JSON.stringify({
  schemaVersion:1,
  description:'ratchet test',
  entries:[{file:'src/Legacy.tsx',message:rawButtonMsg,count:1}],
 },null,2));

 // Shifting line numbers does not break baseline match; text mode honestly reports tracked baseline count
 await fs.writeFile(path.join(projRoot,'src/Legacy.tsx'),'// header 1\n// header 2\n// header 3\nexport const Legacy = () => <button>One</button>;\n');
 const shiftedText=await execCli(['--project',projRoot,'--baseline','ui-ownership-baseline.json','--strict']);
 assert.equal(shiftedText.exitCode,0);
 assert.match(shiftedText.stdout,/UI ownership check passed against baseline: 0 new finding\(s\); 1 known baseline finding\(s\) tracked in ui-ownership-baseline\.json\./);

 const shiftedJsonRun=await execCli(['--project',projRoot,'--baseline','ui-ownership-baseline.json','--strict','--format','json']);
 assert.equal(shiftedJsonRun.exitCode,0);
 const shiftedJson=JSON.parse(shiftedJsonRun.stdout);
 assert.equal(shiftedJson.status,'passed_with_baseline');
 assert.equal(shiftedJson.targets[0].totalFindingsCount,1);
 assert.equal(shiftedJson.targets[0].activeFindingsCount,0);
 assert.equal(shiftedJson.targets[0].baseline.matchedCount,1);

 // Adding a second <button> in the same file triggers exitCode 1 and reports the excess line
 await fs.writeFile(path.join(projRoot,'src/Legacy.tsx'),'export const Legacy = () => <>\n <button>One</button>\n <button>Two</button>\n</>;\n');
 const excessRun=await execCli(['--project',projRoot,'--baseline','ui-ownership-baseline.json','--strict','--format','json']);
 assert.equal(excessRun.exitCode,1);
 const excessJson=JSON.parse(excessRun.stdout);
 assert.equal(excessJson.status,'failed');
 assert.equal(excessJson.targets[0].totalFindingsCount,2);
 assert.equal(excessJson.targets[0].activeFindingsCount,1);
 assert.equal(excessJson.targets[0].findings[0].line,3);

 // Restoring Legacy.tsx to 1 button and adding a new violation in NewPanel.tsx triggers exitCode 1
 await fs.writeFile(path.join(projRoot,'src/Legacy.tsx'),'export const Legacy = () => <button>One</button>;\n');
 await fs.writeFile(path.join(projRoot,'src/NewPanel.tsx'),'export const NewPanel = () => <input />;\n');
 const newFileRun=await execCli(['--project',projRoot,'--baseline','ui-ownership-baseline.json','--strict','--format','json']);
 assert.equal(newFileRun.exitCode,1);
 const newFileJson=JSON.parse(newFileRun.stdout);
 assert.equal(newFileJson.targets[0].activeFindingsCount,1);
 assert.equal(newFileJson.targets[0].findings[0].file,'src/NewPanel.tsx');
});

test('strict --project gate blocks tampered archive, missing lock/integrity, symlink/parent-junction escape, ui-system mismatch, and uninstalled 0.3.0 while passing verified 0.3.0',async t=>{
 // 1. Tampered vendor/*.tgz
 {
  const {root,vendorPath}=await fullVerifiedConsumer(t);
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  await fs.writeFile(path.join(root,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
  await fs.appendFile(vendorPath,'tampered');
  const res=await execCli(['--project',root,'--strict','--format','json']);
  assert.equal(res.exitCode,1);
  assert.match(JSON.parse(res.stdout).targets[0].identityError,/checksum|verification failed/);
 }

 // 2. Missing package-lock.json
 {
  const {root}=await fullVerifiedConsumer(t);
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  await fs.writeFile(path.join(root,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
  await fs.unlink(path.join(root,'package-lock.json'));
  const res=await execCli(['--project',root,'--strict','--format','json']);
  assert.equal(res.exitCode,1);
  assert.match(JSON.parse(res.stdout).targets[0].identityError,/lockfile status is missing/);
 }

 // 3. Lockfile missing integrity for file: archive
 {
  const {root}=await fullVerifiedConsumer(t);
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  await fs.writeFile(path.join(root,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
  const lockFile=path.join(root,'package-lock.json');
  const lock=JSON.parse(await fs.readFile(lockFile,'utf8'));
  delete lock.packages['node_modules/@sukit/core'].integrity;
  await fs.writeFile(lockFile,JSON.stringify(lock,null,2));
  const res=await execCli(['--project',root,'--strict','--format','json']);
  assert.equal(res.exitCode,1);
  const parsed=JSON.parse(res.stdout);
  assert.equal(parsed.targets[0].dependency.lockfileStatus,'mismatch');
  assert.match(parsed.targets[0].identityError,/lockfile status is mismatch/);
 }

 // 4. Direct package symlink/junction, @scope junction, and parent node_modules junction escape
 for(const mode of ['leaf','scope','parent']){
  const {root}=await fullVerifiedConsumer(t);
  const extDir=await fs.mkdtemp(path.join(os.tmpdir(),'sukit-ext-nm-'));
  t.after(()=>fs.rm(extDir,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  await fs.writeFile(path.join(root,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
  if(mode==='leaf'){
   const targetPkg=path.join(extDir,'core');
   await fs.cp(path.join(root,'node_modules/@sukit/core'),targetPkg,{recursive:true});
   await fs.rm(path.join(root,'node_modules/@sukit/core'),{recursive:true,force:true});
   await fs.symlink(targetPkg,path.join(root,'node_modules/@sukit/core'),process.platform==='win32'?'junction':'dir');
  }else if(mode==='scope'){
   const targetScope=path.join(extDir,'@sukit');
   await fs.cp(path.join(root,'node_modules/@sukit'),targetScope,{recursive:true});
   await fs.rm(path.join(root,'node_modules/@sukit'),{recursive:true,force:true});
   await fs.symlink(targetScope,path.join(root,'node_modules/@sukit'),process.platform==='win32'?'junction':'dir');
  }else{
   const targetNm=path.join(extDir,'node_modules');
   await fs.cp(path.join(root,'node_modules'),targetNm,{recursive:true});
   await fs.rm(path.join(root,'node_modules'),{recursive:true,force:true});
   await fs.symlink(targetNm,path.join(root,'node_modules'),process.platform==='win32'?'junction':'dir');
  }
  const res=await execCli(['--project',root,'--strict','--format','json']);
  assert.equal(res.exitCode,1,mode);
  const parsed=JSON.parse(res.stdout);
  assert.equal(parsed.targets[0].dependency.installedSymbolicLink,true,mode);
  assert.equal(parsed.targets[0].dependency.installedVerified,false,mode);
  assert.match(parsed.targets[0].identityError,/symbolic link|escapes project root/);
 }

 // 5. ui-system.json sha256 deletion or archive path mismatch
 for(const mutateState of [
  state=>{delete state.sha256;},
  state=>{state.sha256='0'.repeat(64);},
  state=>{state.archive='vendor/sukit-core-0.4.28.tgz';},
 ]){
  const {root}=await fullVerifiedConsumer(t);
  await fs.mkdir(path.join(root,'src'),{recursive:true});
  await fs.writeFile(path.join(root,'src/App.tsx'),"import {Button} from '@sukit/core';\nexport const App=()=> <Button>OK</Button>;\n");
  const stateFile=path.join(root,'ui-system.json');
  const state=JSON.parse(await fs.readFile(stateFile,'utf8'));
  mutateState(state);
  await fs.writeFile(stateFile,JSON.stringify(state,null,2));
  const res=await execCli(['--project',root,'--strict','--format','json']);
  assert.equal(res.exitCode,1);
  const parsed=JSON.parse(res.stdout);
  assert.equal(parsed.targets[0].dependency.uiSystem.matchesInstalled,false);
  assert.match(parsed.targets[0].identityError,/ui-system\.json/);
 }

 // 6. Uninstalled 0.3.0 fails --project --strict, whereas fully verified 0.3.0 passes --project --strict
 const uninstalled030=await consumer(t,'file:vendor/mono-ui-core-0.3.0.tgz',undefined,{pkgName:'@mono-ui/core'});
 await fs.mkdir(path.join(uninstalled030,'src'),{recursive:true});
 await fs.writeFile(path.join(uninstalled030,'src/App.tsx'),"import {Button} from '@mono-ui/core';\nexport const App=()=> <Button>OK</Button>;\n");
 const uninstRun=await execCli(['--project',uninstalled030,'--strict','--format','json']);
 assert.equal(uninstRun.exitCode,1);
 assert.match(JSON.parse(uninstRun.stdout).targets[0].identityError,/not installed/);

 const {root:verified030}=await fullVerifiedConsumer(t,{version:'0.3.0',pkgName:'@mono-ui/core'});
 await fs.mkdir(path.join(verified030,'src'),{recursive:true});
 await fs.writeFile(path.join(verified030,'src/App.tsx'),"import {Button} from '@mono-ui/core';\nexport const App=()=> <Button>OK</Button>;\n");
 const ok030Run=await execCli(['--project',verified030,'--strict','--format','json']);
 assert.equal(ok030Run.exitCode,0);
 const ok030Json=JSON.parse(ok030Run.stdout);
 assert.equal(ok030Json.status,'passed');
 assert.equal(ok030Json.targets[0].dependency.scrollArea,'unsupported');
 assert.equal(ok030Json.targets[0].dependency.installedVerified,true);
 assert.equal(ok030Json.targets[0].identityError,null);
});

test('path boundary checks block same-prefix sibling escapes, baseline escapes, excluded dirs, and normalize case duplicates',async t=>{
 const {root:projRoot}=await fullVerifiedConsumer(t);
 const siblingRoot=projRoot+'-sibling';
 await fs.mkdir(siblingRoot,{recursive:true});
 t.after(()=>fs.rm(siblingRoot,{recursive:true,force:true}));
 await fs.writeFile(path.join(siblingRoot,'Evil.tsx'),'export const Evil = () => <div />;\n');
 await fs.writeFile(path.join(siblingRoot,'outside-baseline.json'),JSON.stringify({schemaVersion:1,entries:[]}));

 await fs.mkdir(path.join(projRoot,'src'),{recursive:true});
 await fs.writeFile(path.join(projRoot,'src/Feature.tsx'),"import {Button} from '@sukit/core';\nexport const Feature=()=> <Button>OK</Button>;\n");
 await fs.writeFile(path.join(projRoot,'src/..dots.tsx'),"import {Button} from '@sukit/core';\nexport const Dots=()=> <Button>OK</Button>;\n");
 await fs.writeFile(path.join(projRoot,'broken-baseline.json'),'{corrupt');
 await fs.mkdir(path.join(projRoot,'dist'),{recursive:true});
 await fs.writeFile(path.join(projRoot,'dist/Built.tsx'),'export const Built = () => <button />;\n');

 // Valid ..dots.tsx filename inside project is allowed
 const dotsRun=await execCli(['--project',projRoot,'--files','src/..dots.tsx','--strict','--format','json']);
 assert.equal(dotsRun.exitCode,0);
 assert.deepEqual(JSON.parse(dotsRun.stdout).targets[0].scopedFiles,['src/..dots.tsx']);

 // Reject sibling-prefix escape, outside baseline, corrupt baseline, empty --files, and excluded directories
 for(const badArgs of [
  ['--project',projRoot,'--files',path.join(siblingRoot,'Evil.tsx'),'--format','json'],
  ['--project',projRoot,'--baseline','../'+path.basename(siblingRoot)+'/outside-baseline.json','--format','json'],
  ['--project',projRoot,'--baseline',path.join(siblingRoot,'outside-baseline.json'),'--format','json'],
  ['--project',projRoot,'--baseline','broken-baseline.json','--format','json'],
  ['--project',projRoot,'--files'],
  ['--project',projRoot,'--files','node_modules','--format','json'],
  ['--project',projRoot,'--files','vendor','--format','json'],
  ['--project',projRoot,'--files','dist','--format','json'],
  ['--project',projRoot,'--files','dist/Built.tsx','--format','json'],
 ]){
  const badRun=await execCli(badArgs);
  assert.equal(badRun.exitCode,1,JSON.stringify(badArgs));
 }

 // Case-insensitive filesystem deduplicates and normalizes casing to disk realpath
 if(process.platform==='win32'||process.platform==='darwin'){
  const dupRun=await execCli(['--project',projRoot,'--files','src/Feature.tsx','src/feature.tsx','--strict','--format','json']);
  assert.equal(dupRun.exitCode,0);
  const dupJson=JSON.parse(dupRun.stdout);
  assert.deepEqual(dupJson.targets[0].scopedFiles,['src/Feature.tsx']);
  assert.equal(dupJson.targets[0].scannedFilesCount,1);
 }
});
