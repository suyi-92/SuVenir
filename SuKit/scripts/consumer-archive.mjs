import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import {readJson,verifyArchive} from './lib.mjs';

// Check the installed artifact, not merely the dependency edit performed by app:upgrade.
export async function checkInstalledArchive(project,archive) {
 archive=path.resolve(archive);
 const meta=await verifyArchive(archive),name=path.basename(archive),pinned=`file:vendor/${name}`;
 const pkgName=meta.name,otherPkgName=pkgName==='@sukit/core'?'@mono-ui/core':'@sukit/core';
 const manifest=await readJson(path.join(project,'package.json'));
 const state=await readJson(path.join(project,'ui-system.json'));
 const lock=await readJson(path.join(project,'package-lock.json'));
 const location=path.join(project,'node_modules',pkgName);
 const installed=await readJson(path.join(location,'package.json'));
 const vendor=path.join(project,'vendor',name),vendorMeta=await verifyArchive(vendor);
 const bytes=await fs.readFile(archive);
 const integrity='sha512-'+crypto.createHash('sha512').update(bytes).digest('base64');
 assert.equal((await fs.lstat(location)).isSymbolicLink(),false,'Consumer must install the tgz, without a workspace link');
 assert.equal(installed.name,meta.name);assert.equal(installed.version,meta.version);
 assert.equal(manifest.dependencies[pkgName],pinned);
 assert.equal(manifest.dependencies[otherPkgName],undefined);
 assert.equal(lock.packages[''].dependencies[pkgName],pinned);
 assert.equal(lock.packages[''].dependencies[otherPkgName],undefined);
 const locked=lock.packages[`node_modules/${pkgName}`];
 assert.ok(locked,`Missing lock entry node_modules/${pkgName}`);
 assert.equal(locked.version,meta.version);assert.equal(locked.resolved,pinned);assert.equal(locked.integrity,integrity);
 assert.equal(state.package,meta.name);assert.equal(state.version,meta.version);
 assert.equal(state.archive,`vendor/${name}`);assert.equal(state.sha256,meta.sha256);
 assert.equal(vendorMeta.version,meta.version);assert.equal(vendorMeta.sha256,meta.sha256);
 assert.deepEqual(await fs.readFile(vendor),bytes);
 assert.deepEqual(await fs.readFile(vendor+'.json'),await fs.readFile(archive+'.json'));
 return {archive,package:meta.name,version:meta.version,sha256:meta.sha256,installedVersion:installed.version,dependency:pinned,resolved:locked.resolved,integrity};
}
