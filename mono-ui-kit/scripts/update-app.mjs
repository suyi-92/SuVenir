import fs from 'node:fs/promises';import path from 'node:path';
import {root,readJson,writeJson,verifyArchive,exists} from './lib.mjs';
try{
 const [projectArg,releaseArg]=process.argv.slice(2).filter(x=>!x.startsWith('--'));
 if(!projectArg||!releaseArg)throw new Error('Usage: npm run app:upgrade -- <project-directory> <release.tgz> [--apply]');
 const project=path.resolve(projectArg),release=path.resolve(releaseArg),meta=await verifyArchive(release);
 const packagePath=path.join(project,'package.json'),statePath=path.join(project,'ui-system.json');
 const manifest=await readJson(packagePath),previous=await readJson(statePath);
 if(previous.package!=='@mono-ui/core')throw new Error('The project does not declare a supported UI system.');
 console.log(`Plan: ${previous.version} → ${meta.version}\nArchive SHA-256: ${meta.sha256}\nTarget: ${project}`);
 if(previous.version===meta.version&&previous.sha256===meta.sha256){console.log('Already pinned to this exact release. No changes.');}
 else if(!process.argv.includes('--apply')){console.log('Dry run only. Add --apply to change dependency files; nothing has been modified.');}
 else{
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),backup=path.join(project,'.ui-history',stamp);await fs.mkdir(backup,{recursive:true});
  for(const file of ['package.json','package-lock.json','ui-system.json'])if(await exists(path.join(project,file)))await fs.copyFile(path.join(project,file),path.join(backup,file));
  const vendor=path.join(project,'vendor');await fs.mkdir(vendor,{recursive:true});const name=path.basename(release),dest=path.join(vendor,name);
  if(await exists(dest)){const existing=await verifyArchive(dest);if(existing.sha256!==meta.sha256)throw new Error('A different archive already uses the same version. No dependency files changed.');}
  else{await fs.copyFile(release,dest);await fs.copyFile(release+'.json',dest+'.json');}
  manifest.dependencies['@mono-ui/core']=`file:vendor/${name}`;
  await writeJson(packagePath,manifest);
  await writeJson(statePath,{...previous,version:meta.version,archive:`vendor/${name}`,sha256:meta.sha256,visualBaseline:'pending-review',history:[...(previous.history??[]),{from:previous.version,to:meta.version,at:stamp,backup:path.relative(project,backup),status:'dependency-edited-pending-install-and-review'}]});
  console.log('Dependency edited. node_modules and lockfile are intentionally not changed.\nNext: npm install, npm run verify, screenshots in light/dark, then desktop build.\nRollback: run this script against the OLD vendor archive, or restore backed-up manifests/lockfile and npm ci.\nData migrations are outside this UI-only rollback.');
 }
}catch(error){console.error(error.message);process.exitCode=1;}
