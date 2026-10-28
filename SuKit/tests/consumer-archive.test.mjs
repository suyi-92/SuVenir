import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {root,readJson,writeJson,hash} from '../scripts/lib.mjs';
import {checkInstalledArchive} from '../scripts/consumer-archive.mjs';

async function fixture(t) {
 const local=path.join(root,'.local');await fs.mkdir(local,{recursive:true});
 const directory=await fs.mkdtemp(path.join(local,'consumer-identity-test-'));
 assert.ok(directory.startsWith(local+path.sep));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const project=path.join(directory,'consumer'),archive=path.join(directory,'mono-ui-core-0.3.0.tgz');
 const bytes=Buffer.from('Identity-check fixture only; npm installation is covered separately.');
 await fs.writeFile(archive,bytes);
 const meta={name:'@mono-ui/core',version:'0.3.0',sha256:await hash(archive)};await writeJson(archive+'.json',meta);
 const vendor=path.join(project,'vendor',path.basename(archive)),pinned=`file:vendor/${path.basename(archive)}`;
 await fs.mkdir(path.dirname(vendor),{recursive:true});
 for(const suffix of ['', '.json'])await fs.copyFile(archive+suffix,vendor+suffix);
 await writeJson(path.join(project,'package.json'),{dependencies:{'@mono-ui/core':pinned}});
 await writeJson(path.join(project,'ui-system.json'),{package:meta.name,version:meta.version,archive:`vendor/${path.basename(archive)}`,sha256:meta.sha256});
 await writeJson(path.join(project,'node_modules/@mono-ui/core/package.json'),{name:meta.name,version:meta.version});
 await writeJson(path.join(project,'package-lock.json'),{packages:{'':{dependencies:{'@mono-ui/core':pinned}},'node_modules/@mono-ui/core':{version:meta.version,resolved:pinned,integrity:'sha512-'+crypto.createHash('sha512').update(bytes).digest('base64')}}});
 return {project,archive,vendor};
}

test('installed archive evidence agrees across physical package, vendor, manifest, state and lock integrity',async t=>{
 const {project,archive}=await fixture(t),evidence=await checkInstalledArchive(project,archive);
 assert.equal(evidence.archive,archive);assert.equal(evidence.installedVersion,'0.3.0');assert.equal(evidence.sha256,await hash(archive));assert.match(evidence.integrity,/^sha512-/);
});

for(const field of ['resolved','integrity','version'])test(`installed archive check rejects stale lock ${field}`,async t=>{
 const {project,archive}=await fixture(t),file=path.join(project,'package-lock.json'),lock=await readJson(file);
 lock.packages['node_modules/@mono-ui/core'][field]='stale-value';await writeJson(file,lock);
 await assert.rejects(checkInstalledArchive(project,archive),assert.AssertionError);
});

test('installed archive check rejects vendor byte replacement despite unchanged version text',async t=>{
 const {project,archive,vendor}=await fixture(t);await fs.appendFile(vendor,'tampered');
 await assert.rejects(checkInstalledArchive(project,archive),/checksum does not match/);
});

test('installed archive check rejects stale installed package after dependency-file apply',async t=>{
 const {project,archive}=await fixture(t);await writeJson(path.join(project,'node_modules/@mono-ui/core/package.json'),{name:'@mono-ui/core',version:'0.2.0'});
 await assert.rejects(checkInstalledArchive(project,archive),assert.AssertionError);
});
