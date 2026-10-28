// Exercise the real generator and complete template without touching projects/ or user data.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {root,readJson,writeJson,hash,verifyArchive,exists} from './lib.mjs';
import {checkGuidelineLinks} from './guideline-links.mjs';

async function treeSnapshot(directory) {
 const files=[];
 async function visit(current) {
  for(const entry of (await fs.readdir(current,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
   const file=path.join(current,entry.name);
   if(entry.isDirectory())await visit(file);
   else {assert.ok(entry.isFile(),`Unexpected linked template input: ${file}`);files.push([path.relative(directory,file),await hash(file)]);}
  }
 }
 await visit(directory);return files;
}

async function availablePort() {
 const server=net.createServer();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=server.address().port;
 await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));
 return port;
}

async function stopServer(server) {
 if(!server||server.exitCode!==null)return;
 await new Promise(resolve=>{
  const timer=setTimeout(resolve,5000);
  server.once('exit',()=>{clearTimeout(timer);resolve();});
  server.kill();
 });
}

/** Verify a supplied real tgz using unchanged generator/template inputs in an isolated workspace. */
export async function checkTemplateConsumer({archive,npmCli=process.env.npm_execpath,expectedLibraryBrand}={}) {
 if(!archive)throw new Error('Usage: npm run test:template -- <path/to/mono-ui-core-X.Y.Z.tgz>');
 if(!npmCli||!path.isAbsolute(npmCli))throw new Error('Run this check through npm run test:template or npm run test:package.');
 await fs.access(npmCli);
 archive=path.resolve(archive);
 const meta=await verifyArchive(archive);
 // Immutable releases retain their original brand; current-source packages use SuKit.
 expectedLibraryBrand??=['0.2.0','0.3.0','0.4.0'].includes(meta.version)?'Mono UI':'SuKit';
 await fs.mkdir(path.join(root,'.local'),{recursive:true});
 const base=await fs.mkdtemp(path.join(root,'.local/template-consumer-'));
 const workspace=path.join(base,'workspace'),output=path.join(base,'output');
 await fs.mkdir(output,{recursive:true});
 console.log(`Isolated full-template check: ${base}`);
 const records=[],projects=[];
 const sourceTemplate=path.join(root,'templates/desktop');
 const templateBefore=await treeSnapshot(sourceTemplate);
 const protectedFiles=[archive,archive+'.json',path.join(root,'scripts/create-app.mjs'),path.join(root,'scripts/lib.mjs')];
 const protectedBefore=await Promise.all(protectedFiles.map(async file=>[file,await hash(file)]));
 let browser;
 const run=async(label,command,args,cwd=workspace,{reject=false,env=process.env}={})=>{
  console.log(`START template-${label}`);
  const result=spawnSync(command,args,{cwd,encoding:'utf8',env,windowsHide:true,maxBuffer:12*1024*1024});
  const log=(result.stdout??'')+(result.stderr??'');
  await fs.writeFile(path.join(output,`${label}.log`),log);
  records.push({label,status:result.status,expected:reject?'nonzero':0});
  if(result.error)throw result.error;
  if(reject)assert.notEqual(result.status,0,`${label} unexpectedly succeeded`);
  else assert.equal(result.status,0,`${label} failed\n${log}`);
  console.log(`PASS template-${label}`);return log;
 };
 const npm=(label,args,cwd)=>run(label,process.execPath,[npmCli,...args],cwd);
 try {
  // Only these two scripts are generator dependencies; copy the complete application template.
  await fs.mkdir(path.join(workspace,'scripts'),{recursive:true});
  for(const file of ['create-app.mjs','lib.mjs'])await fs.copyFile(path.join(root,'scripts',file),path.join(workspace,'scripts',file));
  await fs.cp(sourceTemplate,path.join(workspace,'templates/desktop'),{recursive:true});
  const templateManifest=await readJson(path.join(sourceTemplate,'package.json'));
  const templateTauri=await readJson(path.join(sourceTemplate,'src-tauri/tauri.conf.json'));
  const sourceManifest=await readJson(path.join(root,'packages/core/package.json'));
  // The default archive lookup is tested against the supplied version, including synthetic test versions.
  await writeJson(path.join(workspace,'packages/core/package.json'),{...sourceManifest,version:meta.version});
  await fs.mkdir(path.join(workspace,'releases'),{recursive:true});
  for(const suffix of ['', '.json'])await fs.copyFile(archive+suffix,path.join(workspace,'releases',path.basename(archive)+suffix));
  const generator=path.join(workspace,'scripts/create-app.mjs');
  const cases=[
   {name:'legacy-workbench',displayName:'legacy-workbench',identifier:'com.example.legacy-workbench',args:['legacy-workbench',archive]},
   {name:'chinese-workbench',displayName:'苏忆 工作台 & “桌面”',identifier:'cn.suvenir.workbench',args:['chinese-workbench',archive,'--display-name','苏忆 工作台 & “桌面”','--identifier','cn.suvenir.workbench']},
   {name:'atelier-desktop2',displayName:"苏忆 工作台 & '桌面' “2”",identifier:'cn.suvenir.atelier2',args:['atelier-desktop2',archive,'--display-name',"苏忆 工作台 & '桌面' “2”",'--identifier','cn.suvenir.atelier2']},
  ];
  // Preserve the no-archive legacy command as well as the explicit archive form used below.
  await run('generate-default-archive',process.execPath,[generator,'default-workbench']);
  const defaultManifest=await readJson(path.join(workspace,'projects/default-workbench/package.json'));
  assert.equal(defaultManifest.dependencies['@mono-ui/core'],`file:vendor/${path.basename(archive)}`);
  assert.equal((await readJson(path.join(workspace,'projects/default-workbench/ui-system.json'))).sha256,meta.sha256);
  const invalidLog=await run('reject-invalid-display-name',process.execPath,[generator,'invalid-workbench',archive,'--display-name','Invalid <name>'],workspace,{reject:true});
  assert.match(invalidLog,/display|product|name|名称/i);
  assert.equal(await exists(path.join(workspace,'projects/invalid-workbench')),false);
  browser=await chromium.launch({headless:true});
  for(const fixture of cases) {
   const project=path.join(workspace,'projects',fixture.name),label=fixture.name;
   const generationLog=await run(`generate-${label}`,process.execPath,[generator,...fixture.args]);
   const hasApostrophe=fixture.displayName.includes("'");
   if(hasApostrophe) {
    assert.match(generationLog,/Windows 交付提示/);
    assert.match(generationLog,/NSIS/);
    assert.match(generationLog,/desktop:build:exe/);
   } else assert.doesNotMatch(generationLog,/Windows 交付提示/);
   const manifest=await readJson(path.join(project,'package.json'));
   const tauri=await readJson(path.join(project,'src-tauri/tauri.conf.json'));
   const cargo=await fs.readFile(path.join(project,'src-tauri/Cargo.toml'),'utf8');
   const main=await fs.readFile(path.join(project,'src-tauri/src/main.rs'),'utf8');
   const crate=fixture.name.replaceAll('-','_')+'_lib';
   assert.equal(manifest.name,fixture.name);assert.equal(manifest.version,templateManifest.version);
   assert.equal(tauri.productName,fixture.displayName);assert.equal(tauri.app.windows[0].title,fixture.displayName);
   assert.equal(tauri.identifier,fixture.identifier);assert.equal(tauri.mainBinaryName,fixture.name);assert.equal(tauri.version,templateTauri.version);
   assert.match(cargo,new RegExp(`\\[package\\]\\s+name\\s*=\\s*"${fixture.name}"`));
   assert.match(cargo,new RegExp(`\\[lib\\]\\s+name\\s*=\\s*"${crate}"`));
   assert.match(main,new RegExp(`\\b${crate}::run\\(\\)`));
   for(const required of ['src-tauri/src/lib.rs','src-tauri/build.rs','src-tauri/capabilities/default.json','src-tauri/icons/icon.ico','scripts/check-ui.mjs','scripts/check-desktop-name.mjs','scripts/build-desktop.mjs','AGENTS.md','docs/UI.md'])await fs.access(path.join(project,required));
   const vite=await fs.readFile(path.join(project,'vite.config.ts'),'utf8');
   assert.doesNotMatch(vite,/\balias\s*:|packages[\\/](?:core|ui)[\\/]src/);
   const generatedSnapshot=await treeSnapshot(project);
   const overwriteLog=await run(`refuse-overwrite-${label}`,process.execPath,[generator,...fixture.args],workspace,{reject:true});
   assert.match(overwriteLog,/Destination already exists/);
   assert.deepEqual(await treeSnapshot(project),generatedSnapshot,'Existing project files changed after refused generation');
   const preflightEnvironment={...process.env,TAURI_ENV_PLATFORM:'windows',TAURI_CONFIG:'{}',MONO_UI_BUILD_BUNDLES:'["nsis"]'};
   const preflightLog=await run(`windows-preflight-${label}`,process.execPath,['scripts/check-desktop-name.mjs'],project,{reject:hasApostrophe,env:preflightEnvironment});
   if(hasApostrophe)assert.match(preflightLog,/Windows NSIS 打包预检失败/);
   assert.deepEqual(await treeSnapshot(project),generatedSnapshot,'Build name preflight must not alter generated files');

   assert.equal(await exists(path.join(project,'package-lock.json')),false,'The first install must start without a lockfile');
   await npm(`install-${label}`,['install','--prefer-offline','--no-audit','--no-fund','--workspaces=false'],project);
   await npm(`verify-${label}`,['run','verify'],project);
   await run(`ownership-${label}`,process.execPath,[path.join(project,'scripts/check-ui.mjs'),'--strict'],project);

   const pinned=`file:vendor/${path.basename(archive)}`;
   const installedPath=path.join(project,'node_modules/@mono-ui/core');
   const installed=await readJson(path.join(installedPath,'package.json'));
   const lock=await readJson(path.join(project,'package-lock.json'));
   const state=await readJson(path.join(project,'ui-system.json'));
   const vendor=path.join(project,'vendor',path.basename(archive));
   const vendorMeta=await verifyArchive(vendor);
   assert.equal(manifest.dependencies['@mono-ui/core'],pinned);
   assert.equal(lock.packages[''].dependencies['@mono-ui/core'],pinned);
   assert.equal(lock.packages['node_modules/@mono-ui/core'].resolved,pinned);
   assert.equal(lock.packages['node_modules/@mono-ui/core'].version,meta.version);
   assert.equal(lock.packages['node_modules/@mono-ui/core'].integrity,'sha512-'+crypto.createHash('sha512').update(await fs.readFile(archive)).digest('base64'));
   assert.equal(installed.version,meta.version);assert.equal((await fs.lstat(installedPath)).isSymbolicLink(),false);
   assert.equal(state.package,'@mono-ui/core');assert.equal(state.version,meta.version);
   assert.equal(state.archive,`vendor/${path.basename(archive)}`);assert.equal(state.sha256,meta.sha256);
   assert.deepEqual(state.history,[]);assert.equal(state.visualBaseline,'pending-review');
   assert.deepEqual(vendorMeta,meta);assert.equal(await hash(vendor),meta.sha256);
   for(const file of [installed.exports['.'].import,installed.exports['.'].types,installed.exports['./styles.css'],installed.exports['./tokens.css'],'README.md','docs/API.md','docs/components/Pagination.md','dist/guidelines/DESIGN.md'])await fs.access(path.join(installedPath,file));
   const guidelineLinks=await checkGuidelineLinks(installedPath);
   const lockedBefore=await Promise.all(['package.json','package-lock.json','ui-system.json'].map(async file=>[file,await hash(path.join(project,file))]));

   const port=await availablePort(),url=`http://127.0.0.1:${port}/`;
   let previewLog='';
   const preview=spawn(process.execPath,[path.join(project,'node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:project,windowsHide:true,stdio:'pipe'});
   preview.stdout.on('data',chunk=>previewLog+=chunk);preview.stderr.on('data',chunk=>previewLog+=chunk);
   let spawnError;preview.on('error',error=>{spawnError=error;});
   try {
    let ready=false;
    for(let attempt=0;attempt<100;attempt++) {
     if(spawnError)throw spawnError;
     if(preview.exitCode!==null)throw new Error(`Template preview exited: ${previewLog}`);
     try {if((await fetch(url)).ok){ready=true;break;}}catch{}
     await new Promise(resolve=>setTimeout(resolve,100));
    }
    assert.equal(ready,true,`Template preview did not start: ${previewLog}`);
    const context=await browser.newContext({viewport:{width:1280,height:880},reducedMotion:'reduce'});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
    try {
     await page.goto(url);await page.getByRole('heading',{name:'工作台',exact:true}).waitFor();
     assert.equal(await page.title(),fixture.displayName);
     assert.equal(await page.locator('.ui-brand strong').innerText(),fixture.displayName);
     await page.getByText(`开始接入你的业务 · UI ${meta.version}`,{exact:true}).waitFor();
     assert.equal(await page.locator('.ui-sidebar-meta').innerText(),`${expectedLibraryBrand}\nv${meta.version}`);
     assert.equal(await page.locator('.ui-shell').evaluate(element=>getComputedStyle(element).display),'grid');
     assert.ok(await page.locator('.ui-shell').evaluate(element=>getComputedStyle(element).getPropertyValue('--ui-control').trim()));
     for(const theme of ['light','dark']) {
      if(theme==='dark')await page.getByRole('button',{name:'切换深色模式',exact:true}).click();
      await page.screenshot({path:path.join(output,`${label}-${theme}.png`)});
      const create=page.getByRole('button',{name:'新建内容',exact:true}).first();
      await create.click();const dialog=page.getByRole('dialog',{name:'新建内容',exact:true});await dialog.waitFor();
      const input=dialog.getByRole('textbox',{name:'名称',exact:true});await input.fill(`固定包 ${theme}`);
      await dialog.getByRole('button',{name:'新建内容',exact:true}).click();await dialog.waitFor({state:'hidden'});
      await page.getByText(`示例回调：固定包 ${theme}。请在业务层接入真实数据。`,{exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
     }
     assert.deepEqual(errors,[]);
     records.push({label:`browser-${label}`,version:meta.version,themes:['light','dark'],guidelineLinks,errors,checks:'actual runtime version, title, AppShell brand, package CSS, Dialog and business callback'});
     console.log(`PASS template-browser-${label}: ${meta.version}`);
    }finally {await context.close();}
   }finally {await stopServer(preview);await fs.writeFile(path.join(output,`preview-${label}.log`),previewLog);}
   assert.deepEqual(await Promise.all(['package.json','package-lock.json','ui-system.json'].map(async file=>[file,await hash(path.join(project,file))])),lockedBefore);
   projects.push({name:fixture.name,displayName:fixture.displayName,identifier:fixture.identifier,path:project,expectedExecutable:path.join(project,'src-tauri/target/release',fixture.name+(process.platform==='win32'?'.exe':'')),version:installed.version,sha256:meta.sha256});
  }
  assert.deepEqual(await treeSnapshot(sourceTemplate),templateBefore);
  assert.deepEqual(await Promise.all(protectedFiles.map(async file=>[file,await hash(file)])),protectedBefore);
  const result={status:'passed',base,archive,version:meta.version,sha256:meta.sha256,projects,records,sourceInputsUnchanged:true,note:'Actual tgz and full generated applications. Browser preview verified; native executable/installer validation is separate.'};
  await writeJson(path.join(output,'template-result.json'),result);
  console.log(`PASS full template generation → first install → verify → browser; results: ${path.join(output,'template-result.json')}`);
  return result;
 }catch(error) {
  await writeJson(path.join(output,'template-result.json'),{status:'failed',base,archive,version:meta.version,error:error.stack,projects,records});throw error;
 }finally {await browser?.close();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 try {await checkTemplateConsumer({archive:process.argv[2]});}
 catch(error) {console.error(error.stack??error.message);process.exitCode=1;}
}
