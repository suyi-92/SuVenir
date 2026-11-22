import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {assertName,pinnedArchive,hash,verifyArchive,writeJson} from '../scripts/lib.mjs';
test('project name excludes paths and shell characters',()=>{for(const name of ['../x','A','x;rm','a b','-bad'])assert.throws(()=>assertName(name));assert.equal(assertName('my-desktop-app'),'my-desktop-app');});
test('version names require an exact version and respect package identity',()=>{assert.equal(pinnedArchive('0.4.29'),`sukit-core-0.4.29.tgz`);assert.equal(pinnedArchive('0.1.0','@mono-ui/core'),'mono-ui-core-0.1.0.tgz');assert.throws(()=>pinnedArchive('^0.1.0'));assert.throws(()=>pinnedArchive('0.4.29','@other/core'));});
test('archive checks verify sukit and legacy mono-ui identities and fail on tampering',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'sukit-test-'));
 try{
  const current=path.join(dir,'sukit-core-0.4.29.tgz');await fs.writeFile(current,'test fixture, not a distributable archive');await writeJson(current+'.json',{name:'@sukit/core',version:'0.4.29',sha256:await hash(current)});
  assert.equal((await verifyArchive(current)).name,'@sukit/core');
  const legacy=path.join(dir,'mono-ui-core-0.1.0.tgz');await fs.writeFile(legacy,'legacy fixture, not a distributable archive');await writeJson(legacy+'.json',{name:'@mono-ui/core',version:'0.1.0',sha256:await hash(legacy)});
  assert.equal((await verifyArchive(legacy)).version,'0.1.0');
  const mismatch=path.join(dir,'mono-ui-core-0.4.29.tgz');await fs.writeFile(mismatch,'mismatch');await writeJson(mismatch+'.json',{name:'@sukit/core',version:'0.4.29',sha256:await hash(mismatch)});
  await assert.rejects(()=>verifyArchive(mismatch),/name\/version/);
  await fs.appendFile(current,'tamper');await assert.rejects(()=>verifyArchive(current),/checksum/);
 }finally{await fs.rm(dir,{recursive:true,force:true});}
});
