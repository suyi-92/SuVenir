import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {assertName,pinnedArchive,hash,verifyArchive,writeJson} from '../scripts/lib.mjs';
test('project name excludes paths and shell characters',()=>{for(const name of ['../x','A','x;rm','a b','-bad'])assert.throws(()=>assertName(name));assert.equal(assertName('my-desktop-app'),'my-desktop-app');});
test('version names require an exact version',()=>{assert.equal(pinnedArchive('0.1.0'),'mono-ui-core-0.1.0.tgz');assert.throws(()=>pinnedArchive('^0.1.0'));});
test('archive checks fail on tampering',async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mono-test-'));
 try{const f=path.join(dir,'mono-ui-core-0.1.0.tgz');await fs.writeFile(f,'test fixture, not a distributable archive');await writeJson(f+'.json',{name:'@mono-ui/core',version:'0.1.0',sha256:await hash(f)});assert.equal((await verifyArchive(f)).version,'0.1.0');await fs.appendFile(f,'tamper');await assert.rejects(()=>verifyArchive(f),/checksum/);}finally{await fs.rm(dir,{recursive:true,force:true});}
});
