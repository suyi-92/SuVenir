import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {root,writeJson,hash,readJson} from '../scripts/lib.mjs';
// These fixtures exercise dependency-file lifecycle only, not npm install or package compilation.
test('create, refuse overwrite, dry-run, apply and rollback preserve pinned version records',async()=>{
 const base=path.join(root,'.local','app-lifecycle','inputs');await fs.mkdir(base,{recursive:true});
 const temp=await fs.mkdtemp(path.join(base,'workspace-')),name='lifecycle-fixture',project=path.join(temp,'projects',name);
 const execute=(script,args)=>spawnSync(process.execPath,[path.join(temp,'scripts',script),...args],{cwd:temp,encoding:'utf8'});
 try{
  await fs.cp(path.join(root,'templates/desktop'),path.join(temp,'templates/desktop'),{recursive:true});
  await fs.mkdir(path.join(temp,'scripts'));for(const file of ['create-app.mjs','update-app.mjs','file-updates.mjs','lib.mjs'])await fs.copyFile(path.join(root,'scripts',file),path.join(temp,'scripts',file));
  await writeJson(path.join(temp,'packages/core/package.json'),{name:'@sukit/core',version:'0.4.29'});
  const oldFile=path.join(temp,'mono-ui-core-0.1.0.tgz');await fs.writeFile(oldFile,'checksum fixture 0.1.0: no executable code');await writeJson(oldFile+'.json',{name:'@mono-ui/core',version:'0.1.0',sha256:await hash(oldFile)});
  const newFile=path.join(temp,'sukit-core-0.4.29.tgz');await fs.writeFile(newFile,'checksum fixture 0.4.29: no executable code');await writeJson(newFile+'.json',{name:'@sukit/core',version:'0.4.29',sha256:await hash(newFile)});
  const archives=[oldFile,newFile];
  let result=execute('create-app.mjs',[name,archives[0],'--display-name','回退工作台','--identifier','cn.example.lifecycle']);assert.equal(result.status,0,result.stderr);
  const namingFiles=['src-tauri/tauri.conf.json','src-tauri/Cargo.toml','src-tauri/src/main.rs','src/app-config.ts','index.html'];
  const namingBefore=await Promise.all(namingFiles.map(file=>fs.readFile(path.join(project,file))));
  assert.equal((await readJson(path.join(project,'ui-system.json'))).version,'0.1.0');
  assert.equal((await readJson(path.join(project,'ui-system.json'))).package,'@mono-ui/core');
  result=execute('create-app.mjs',[name,archives[0]]);assert.notEqual(result.status,0);
  const before=await fs.readFile(path.join(project,'package.json'),'utf8');
  result=execute('update-app.mjs',[project,archives[1]]);assert.equal(result.status,0,result.stderr);assert.equal(await fs.readFile(path.join(project,'package.json'),'utf8'),before);
  result=execute('update-app.mjs',[project,archives[1],'--apply']);assert.equal(result.status,0,result.stderr);
  assert.equal((await readJson(path.join(project,'ui-system.json'))).version,'0.4.29');
  assert.equal((await readJson(path.join(project,'ui-system.json'))).package,'@sukit/core');
  assert.match(await fs.readFile(path.join(project,'src/App.tsx'),'utf8'),/from '@sukit\/core'/);
  result=execute('update-app.mjs',[project,archives[0],'--apply']);assert.equal(result.status,0,result.stderr);
  const end=await readJson(path.join(project,'ui-system.json'));assert.equal(end.version,'0.1.0');assert.equal(end.package,'@mono-ui/core');assert.equal(end.history.length,2);
  assert.match(await fs.readFile(path.join(project,'src/App.tsx'),'utf8'),/from '@mono-ui\/core'/);
  assert.equal((await readJson(path.join(project,'package.json'))).name,name);
  assert.deepEqual(await Promise.all(namingFiles.map(file=>fs.readFile(path.join(project,file)))),namingBefore);
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
