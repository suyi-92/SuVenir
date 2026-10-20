import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';import {spawnSync} from 'node:child_process';
import {root,writeJson,hash,readJson} from '../scripts/lib.mjs';
// These fixtures exercise dependency-file lifecycle only, not npm install or package compilation.
test('create, refuse overwrite, dry-run, apply and rollback preserve pinned version records',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'mono-lifecycle-')),name='fixture-'+Date.now(),project=path.join(root,'projects',name);
 const execute=(script,args)=>spawnSync(process.execPath,[path.join(root,'scripts',script),...args],{cwd:root,encoding:'utf8'});
 try{
  const archives=[];for(const version of ['0.1.0','0.1.1']){const file=path.join(temp,`mono-ui-core-${version}.tgz`);await fs.writeFile(file,`checksum fixture ${version}: no executable code`);await writeJson(file+'.json',{name:'@mono-ui/core',version,sha256:await hash(file)});archives.push(file);}
  let result=execute('create-app.mjs',[name,archives[0]]);assert.equal(result.status,0,result.stderr);
  assert.equal((await readJson(path.join(project,'ui-system.json'))).version,'0.1.0');
  result=execute('create-app.mjs',[name,archives[0]]);assert.notEqual(result.status,0);
  const before=await fs.readFile(path.join(project,'package.json'),'utf8');
  result=execute('update-app.mjs',[project,archives[1]]);assert.equal(result.status,0,result.stderr);assert.equal(await fs.readFile(path.join(project,'package.json'),'utf8'),before);
  result=execute('update-app.mjs',[project,archives[1],'--apply']);assert.equal(result.status,0,result.stderr);assert.equal((await readJson(path.join(project,'ui-system.json'))).version,'0.1.1');
  result=execute('update-app.mjs',[project,archives[0],'--apply']);assert.equal(result.status,0,result.stderr);
  const end=await readJson(path.join(project,'ui-system.json'));assert.equal(end.version,'0.1.0');assert.equal(end.history.length,2);
 }finally{await fs.rm(project,{recursive:true,force:true});await fs.rm(temp,{recursive:true,force:true});}
});
