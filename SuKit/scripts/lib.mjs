import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
export const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const readJson=async(file)=>JSON.parse(await fs.readFile(file,'utf8'));
export const writeJson=async(file,data)=>{await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,JSON.stringify(data,null,2)+'\n');};
export const hash=async(file)=>crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
export const exists=async(file)=>{try{await fs.access(file);return true;}catch{return false;}};
export function runNpm(args,cwd=root){
 // Resolve npm's CLI rather than spawning a .cmd through a shell. Paths with spaces stay safe on Windows.
 const cli=process.env.npm_execpath;
 const command=cli?process.execPath:(process.platform==='win32'?'npm.cmd':'npm');
 const actualArgs=cli?[cli,...args]:args;
 const r=spawnSync(command,actualArgs,{cwd,stdio:'inherit',shell:!cli&&process.platform==='win32'});
 if(r.error)throw r.error;if(r.status!==0)throw new Error(`npm ${args.join(' ')} failed (${r.status})`);
}
export function assertName(value){if(!/^[a-z][a-z0-9-]{1,48}$/.test(value??''))throw new Error('Project name must use 2–49 lowercase letters, digits or hyphens; start with a letter.');return value;}
export const SUPPORTED_UI_PACKAGES=['@sukit/core','@mono-ui/core'];
export function pinnedArchive(version,pkgName='@sukit/core'){
 if(!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(version))throw new Error('Invalid exact version');
 if(pkgName==='@sukit/core')return `sukit-core-${version}.tgz`;
 if(pkgName==='@mono-ui/core')return `mono-ui-core-${version}.tgz`;
 throw new Error(`Unsupported UI package identity: ${JSON.stringify(pkgName)}`);
}
export async function verifyArchive(file){
 if(!file.endsWith('.tgz'))throw new Error('Expected a .tgz UI release.');
 const meta=await readJson(file+'.json');
 if(!SUPPORTED_UI_PACKAGES.includes(meta.name)||path.basename(file)!==pinnedArchive(meta.version,meta.name))throw new Error('Release name/version does not match archive filename.');
 const sha256=await hash(file);if(sha256!==meta.sha256)throw new Error('Release checksum does not match. Do not install this file.');
 return meta;
}
