// Real historical archive upgrade/rollback, using the complete template's 0.2.0 API subset.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {spawn,spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {root,readJson,writeJson,hash} from './lib.mjs';
import {checkInstalledArchive} from './consumer-archive.mjs';
import {parseReleaseUpgradeArgs, resolveReleaseUpgradeInput, releaseUpgradeUsage} from './release-upgrade-input.mjs';
import {fixedReleaseLibraryBrand} from './package-capabilities.mjs';

async function snapshot(directory) {
 const files=[];
 async function walk(current) {
  for(const entry of (await fs.readdir(current,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
   if(entry.isDirectory()&&['node_modules','dist','target'].includes(entry.name))continue;
   const file=path.join(current,entry.name);
   if(entry.isDirectory())await walk(file);
   else {assert.ok(entry.isFile(),`Unexpected nonregular input: ${file}`);files.push([path.relative(directory,file),await hash(file)]);}
  }
 }
 await walk(directory);return files;
}

async function availablePort() {
 const server=net.createServer();
 await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
 const port=server.address().port;await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port;
}

export async function checkReleaseUpgrade({archive,from,npmCli=process.env.npm_execpath}={}) {
 if(!archive)throw new Error(releaseUpgradeUsage);
 if(!npmCli||!path.isAbsolute(npmCli))throw new Error('Run this check through npm run test:release-upgrade.');
 const input=await resolveReleaseUpgradeInput({archive,from});
 archive=input.archive;
 const {oldArchive,oldMeta,newMeta}=input;
 // Resolve exact historical expectations before creating or installing anything.
 const brands=new Map([oldMeta,newMeta].map(meta=>[meta.version,fixedReleaseLibraryBrand(meta.version)]));
 await fs.mkdir(path.join(root,'.local'),{recursive:true});
 const base=await fs.mkdtemp(path.join(root,'.local/release-upgrade-')),workspace=path.join(base,'workspace'),output=path.join(base,'output');
 await fs.mkdir(output,{recursive:true});console.log(`Isolated historical release check: ${base}`);
 const records=[],sourceTemplate=path.join(root,'templates/desktop'),templateBefore=await snapshot(sourceTemplate);
 const protectedFiles=[...new Set([oldArchive,oldArchive+'.json',archive,archive+'.json',
  ...['0.2.0','0.3.0'].flatMap(version=>['', '.json'].map(suffix=>path.join(root,`releases/mono-ui-core-${version}.tgz${suffix}`))),
  path.join(root,'scripts/create-app.mjs'),path.join(root,'scripts/update-app.mjs')])];
 const protectedBefore=await Promise.all(protectedFiles.map(async file=>[file,await hash(file)]));
 const manifests=['package.json','package-lock.json','ui-system.json'];
 let browser;
 const run=async(label,command,args,cwd=workspace)=>{
  console.log(`START history-${label}`);
  const result=spawnSync(command,args,{cwd,encoding:'utf8',windowsHide:true,maxBuffer:12*1024*1024});
  const log=(result.stdout??'')+(result.stderr??'');await fs.writeFile(path.join(output,`${label}.log`),log);
  records.push({label,status:result.status});if(result.error)throw result.error;
  assert.equal(result.status,0,`${label} failed\n${log}`);console.log(`PASS history-${label}`);return log;
 };
 const npm=(label,args,cwd)=>run(label,process.execPath,[npmCli,...args],cwd);
 try {
  await fs.mkdir(path.join(workspace,'scripts'),{recursive:true});
  for(const file of ['create-app.mjs','lib.mjs'])await fs.copyFile(path.join(root,'scripts',file),path.join(workspace,'scripts',file));
  await fs.cp(sourceTemplate,path.join(workspace,'templates/desktop'),{recursive:true});
  await writeJson(path.join(workspace,'packages/core/package.json'),await readJson(path.join(root,'packages/core/package.json')));
  await run(`generate-real-${oldMeta.version}`,process.execPath,[path.join(workspace,'scripts/create-app.mjs'),'history-workbench',oldArchive,'--display-name','历史兼容工作台','--identifier','cn.suvenir.historycheck']);
  const project=path.join(workspace,'projects/history-workbench');
  const appSource=await fs.readFile(path.join(project,'src/App.tsx'),'utf8');
  // Keep this compatibility fixture independent from the new-API consumer, which must retain Tabs/ConfirmDialog coverage.
  assert.doesNotMatch(appSource,/\b(?:Tabs|ConfirmDialog|Collapsible|Accordion|Skeleton|Combobox|NumberField|Slider|Popover|PathField|ResizablePanels|TreeView|TaskList|LogView)\b/);
  assert.doesNotMatch(await fs.readFile(path.join(project,'vite.config.ts'),'utf8'),/\balias\s*:|packages[\\/](?:core|ui)[\\/]src/);
  browser=await chromium.launch({headless:true});
  const verify=async(label,release)=>{
   await npm(`install-${label}`,['install','--prefer-offline','--no-audit','--no-fund','--workspaces=false'],project);
   await npm(`verify-${label}`,['run','verify'],project);
   await run(`ownership-${label}`,process.execPath,[path.join(project,'scripts/check-ui.mjs'),'--strict'],project);
   const installed=await checkInstalledArchive(project,release);
   const port=await availablePort(),url=`http://127.0.0.1:${port}/`;let previewLog='';
   const preview=spawn(process.execPath,[path.join(project,'node_modules/vite/bin/vite.js'),'preview','--host','127.0.0.1','--port',String(port),'--strictPort'],{cwd:project,windowsHide:true,stdio:'pipe'});
   preview.stdout.on('data',chunk=>previewLog+=chunk);preview.stderr.on('data',chunk=>previewLog+=chunk);
   const context=await browser.newContext({viewport:{width:1280,height:880},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
   page.on('pageerror',error=>errors.push(error.message));page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
   try {
    let ready=false;for(let attempt=0;attempt<50;attempt++){if(preview.exitCode!==null)throw new Error(previewLog);try{if((await fetch(url)).ok){ready=true;break;}}catch{}await new Promise(resolve=>setTimeout(resolve,100));}
    assert.ok(ready,`History preview did not start: ${previewLog}`);
    await page.goto(url);await page.getByRole('heading',{name:'工作台',exact:true}).waitFor();
    await page.getByText(`开始接入你的业务 · UI ${installed.version}`,{exact:true}).waitFor();
    assert.equal(await page.locator('.ui-sidebar-meta').innerText(),`${brands.get(installed.version)}\nv${installed.version}`);
    assert.equal(await page.title(),'历史兼容工作台');assert.equal(await page.locator('.ui-brand strong').innerText(),'历史兼容工作台');
    assert.equal(await page.locator('.ui-shell').evaluate(el=>getComputedStyle(el).display),'grid');
    for(const theme of ['light','dark']) {
     if(theme==='dark')await page.getByRole('button',{name:'切换深色模式',exact:true}).click();
     await page.getByRole('button',{name:'新建内容',exact:true}).first().click();const dialog=page.getByRole('dialog',{name:'新建内容',exact:true});await dialog.waitFor();
     await dialog.getByRole('textbox',{name:'名称',exact:true}).fill(`历史兼容 ${label} ${theme}`);
     await dialog.getByRole('button',{name:'新建内容',exact:true}).click();await dialog.waitFor({state:'hidden'});
     await page.getByText(`示例回调：历史兼容 ${label} ${theme}。请在业务层接入真实数据。`,{exact:true}).waitFor();
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),true);
    }
    assert.deepEqual(errors,[]);records.push({label:`installed-runtime-${label}`,...installed,runtimeUiVersion:installed.version,themes:['light','dark'],errors});
   } finally {
    await context.close();
    if(preview.exitCode===null)await new Promise(resolve=>{const timer=setTimeout(resolve,5000);preview.once('exit',()=>{clearTimeout(timer);resolve();});preview.kill();});
    await fs.writeFile(path.join(output,`preview-${label}.log`),previewLog);
   }
  };
  await verify(`initial-${oldMeta.version}`,oldArchive);
  const historyBackups=[];
  for(const [label,from,to] of [['upgrade',oldMeta,newMeta],['rollback',newMeta,oldMeta]]) {
   const release=label==='upgrade'?archive:oldArchive,beforeDry=await snapshot(project);
   const before=await Promise.all(manifests.map(async file=>[file,await hash(path.join(project,file))]));
   const dry=await run(`${label}-dry-run`,process.execPath,[path.join(root,'scripts/update-app.mjs'),project,release]);assert.match(dry,/Dry run only/);
   assert.deepEqual(await snapshot(project),beforeDry,'Upgrade preview created or changed project files');
   const apply=await run(`${label}-apply`,process.execPath,[path.join(root,'scripts/update-app.mjs'),project,release,'--apply']);assert.match(apply,/installation and review are pending/);
   assert.equal((await readJson(path.join(project,'node_modules',from.name,'package.json'))).version,from.version);
   assert.equal((await readJson(path.join(project,'package-lock.json'))).packages[`node_modules/${from.name}`].version,from.version);
   const state=await readJson(path.join(project,'ui-system.json')),entry=state.history.at(-1);assert.equal(state.package,to.name);assert.equal(entry.from,from.version);assert.equal(entry.to,to.version);assert.equal(entry.status,'dependency-edited-pending-install-and-review');
   const backup=path.resolve(project,entry.backup);assert.ok(backup.startsWith(path.join(project,'.ui-history')+path.sep));
   assert.deepEqual(await Promise.all(manifests.map(async file=>[file,await hash(path.join(backup,file))])),before);
   await fs.access(path.join(backup,'recovery.json'));historyBackups.push({backup,files:before});
   await verify(`${label}-${to.version}`,release);
  }
  const state=await readJson(path.join(project,'ui-system.json'));assert.equal(state.version,oldMeta.version);assert.equal(state.history.length,2);
  for(const backup of historyBackups)assert.deepEqual(await Promise.all(manifests.map(async file=>[file,await hash(path.join(backup.backup,file))])),backup.files);
  for(const release of [oldArchive,archive])for(const suffix of ['', '.json'])assert.deepEqual(await fs.readFile(path.join(project,'vendor',path.basename(release)+suffix)),await fs.readFile(release+suffix));
  assert.deepEqual(await snapshot(sourceTemplate),templateBefore);
  assert.deepEqual(await Promise.all(protectedFiles.map(async file=>[file,await hash(file)])),protectedBefore);
  const result={status:'passed',base,project,oldArchive,archive,oldMeta,newMeta,from:oldMeta.version,to:newMeta.version,returnedTo:state.version,historyBackups,records,sourceInputsUnchanged:true,archiveBytesUnchanged:true,note:`Real fixed ${oldMeta.version} → final official ${newMeta.version} → real fixed ${oldMeta.version}, using the common 0.2.0 API subset. Each transition used dry-run/apply, npm install, verify, strict ownership, installed archive identity and browser runtime checks. Full new API consumption and native/installer validation are separate.`};
  await writeJson(path.join(output,'release-upgrade-result.json'),result);console.log(`PASS real historical upgrade and rollback; results: ${path.join(output,'release-upgrade-result.json')}`);return result;
 } catch(error) {
  await writeJson(path.join(output,'release-upgrade-result.json'),{status:'failed',base,archive,oldArchive,error:error.stack,records});throw error;
 } finally {await browser?.close();}
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 try {await checkReleaseUpgrade(parseReleaseUpgradeArgs(process.argv.slice(2)));}
 catch(error) {console.error(error.stack??error.message);process.exitCode=1;}
}
