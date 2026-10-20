import fs from 'node:fs/promises';import path from 'node:path';
import {root,readJson,writeJson,assertName,verifyArchive,pinnedArchive,exists} from './lib.mjs';
try{
 const name=assertName(process.argv[2]);
 const pkg=await readJson(path.join(root,'packages/core/package.json'));
 const source=path.resolve(process.argv[3]??path.join(root,'releases',pinnedArchive(pkg.version)));
 const meta=await verifyArchive(source);
 const target=path.join(root,'projects',name);if(await exists(target))throw new Error('Destination already exists; no files were changed.');
 await fs.cp(path.join(root,'templates/desktop'),target,{recursive:true});
 const fileName=path.basename(source);await fs.mkdir(path.join(target,'vendor'),{recursive:true});
 await fs.copyFile(source,path.join(target,'vendor',fileName));await fs.copyFile(source+'.json',path.join(target,'vendor',fileName+'.json'));
 const manifest=await readJson(path.join(target,'package.json'));manifest.name=name;manifest.dependencies['@mono-ui/core']=`file:vendor/${fileName}`;await writeJson(path.join(target,'package.json'),manifest);
 const tauri=await readJson(path.join(target,'src-tauri/tauri.conf.json'));tauri.productName=name;tauri.identifier=`com.example.${name}`;await writeJson(path.join(target,'src-tauri/tauri.conf.json'),tauri);
 await writeJson(path.join(target,'ui-system.json'),{schemaVersion:1,package:'@mono-ui/core',version:meta.version,archive:`vendor/${fileName}`,sha256:meta.sha256,visualBaseline:'pending-review',history:[]});
 console.log(`Created ${target}\nNext: cd projects/${name}, npm install, npm run dev.\nThe UI is a pinned archive; the source library was NOT copied.\nBefore distributing: replace com.example.* with an identifier you control.`);
}catch(error){console.error(error.message);process.exitCode=1;}
