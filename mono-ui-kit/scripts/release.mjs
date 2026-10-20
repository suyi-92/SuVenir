import fs from 'node:fs/promises';import path from 'node:path';
import {root,readJson,writeJson,exists,hash,runNpm,pinnedArchive} from './lib.mjs';
try{
 const pkg=await readJson(path.join(root,'packages/core/package.json'));
 const destination=path.join(root,'releases');await fs.mkdir(destination,{recursive:true});
 const archive=path.join(destination,pinnedArchive(pkg.version));
 if(await exists(archive)||await exists(archive+'.json'))throw new Error('This version already exists. Keep releases immutable; increment the package version first.');
 const tokenVersion=await fs.readFile(path.join(root,'packages/core/src/version.ts'),'utf8');
 if(!tokenVersion.includes(`'${pkg.version}'`))throw new Error('Update src/version.ts to match package.json before releasing.');
 runNpm(['run','ui:check','--','--strict']);
 runNpm(['run','typecheck']);runNpm(['test']);runNpm(['run','build:ui']);
 const temp=await fs.mkdtemp(path.join(destination,'.pack-'));
 try{
  runNpm(['pack','--workspace','@mono-ui/core','--pack-destination',temp]);
  const packed=path.join(temp,path.basename(archive));
  if(!await exists(packed))throw new Error('npm pack did not produce the expected archive.');
  // Exclusive copy prevents an existing release from being overwritten.
  await fs.copyFile(packed,archive,fs.constants.COPYFILE_EXCL);
  await writeJson(archive+'.json',{name:pkg.name,version:pkg.version,sha256:await hash(archive),createdAt:new Date().toISOString(),visualApproval:'not-implied',notes:'A buildable source release is not visual or security certification.'});
 }finally{await fs.rm(temp,{recursive:true,force:true});}
 console.log(`\nRelease created: ${archive}\nNo public registry was contacted by the pack step. Visual approval is separate.`);
}catch(error){console.error(error.message);process.exitCode=1;}
