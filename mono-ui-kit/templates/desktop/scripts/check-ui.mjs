import fs from 'node:fs/promises';
import path from 'node:path';
import {root} from './lib.mjs';
import {inspectOwnership} from './ui-ownership.mjs';

async function walk(dir){
 let list;try{list=await fs.readdir(dir,{withFileTypes:true});}catch{return [];}
 const result=[];
 for(const entry of list){
  if(['node_modules','dist','src-tauri','.local','.ui-history'].includes(entry.name))continue;
  const file=path.join(dir,entry.name);
  if(entry.isDirectory())result.push(...await walk(file));
  else if(/\.(tsx|css)$/.test(entry.name))result.push(file);
 }
 return result;
}
const files=(await Promise.all(['src','apps','templates/desktop/src'].map(dir=>walk(path.join(root,dir))))).flat();
const entries=await Promise.all(files.map(async file=>({file:path.relative(root,file),text:await fs.readFile(file,'utf8')})));
const findings=inspectOwnership(entries);
if(findings.length){
 console.log(findings.map(({file,line,message})=>`${file}:${line} ${message}`).join('\n'));
 console.log(`\n${findings.length} ownership finding(s) in the scanned TSX/CSS rules.`);
 if(process.argv.includes('--strict'))process.exitCode=1;
}else console.log('UI ownership check passed: no matches for the configured TSX/CSS boundary rules.');
console.log('Coverage: authored primitives/disclosures, direct core imports/overrides, private DOM mutations, and literal CSS overflow owners missing ui-scroll-area.');
console.log('Limits: dynamic selectors/classes, arbitrary CSS/layout and semantic duplication require code review and rendered scroll/keyboard/lifecycle regression. This check does not approve visual quality.');
