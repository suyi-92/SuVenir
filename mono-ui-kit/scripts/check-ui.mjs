import fs from 'node:fs/promises';import path from 'node:path';import ts from 'typescript';import {root} from './lib.mjs';
const findings=[];
async function walk(dir){let list;try{list=await fs.readdir(dir,{withFileTypes:true});}catch{return [];}const result=[];for(const e of list){if(['node_modules','dist','src-tauri'].includes(e.name))continue;const file=path.join(dir,e.name);if(e.isDirectory())result.push(...await walk(file));else if(/\.tsx$/.test(e.name))result.push(file);}return result;}
const locations=[path.join(root,'src'),path.join(root,'apps'),path.join(root,'templates/desktop/src')];
for(const location of locations)for(const file of await walk(location)){
 const text=await fs.readFile(file,'utf8'),source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),managed=new Set();
 const report=(node,message)=>{const {line}=source.getLineAndCharacterOfPosition(node.getStart());findings.push(`${path.relative(root,file)}:${line+1} ${message}`);};
 for(const statement of source.statements)if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)){
  const id=statement.moduleSpecifier.text;
  if(id==='@mono-ui/core'&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings))for(const el of statement.importClause.namedBindings.elements)managed.add(el.name.text);
  if(/packages\/(core|ui)\/src|@mono-ui\/core\/(src|dist)\/.+\.(t|j)sx?$/.test(id))report(statement,'Import the public @mono-ui/core API, not component source internals.');
 }
 function visit(node){
  if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
   const tag=node.tagName.getText(source);
   if(['button','input','textarea','select','dialog'].includes(tag))report(node,`Raw <${tag}> duplicates a managed primitive; compose the shared component or extend it.`);
   for(const a of node.attributes.properties)if(ts.isJsxAttribute(a)){
    const name=a.name.getText(source);
    if(managed.has(tag)&&['className','style'].includes(name))report(a,'A shared component is being visually overridden; prefer a semantic prop or shared variant.');
    if(name==='role'&&a.initializer&&ts.isStringLiteral(a.initializer)&&a.initializer.text==='button'&&!managed.has(tag))report(a,'A custom button role bypasses the shared Button implementation.');
   }
  }
  ts.forEachChild(node,visit);
 }
 visit(source);
}
if(findings.length){console.log(findings.join('\n'));console.log(`\n${findings.length} ownership/duplication finding(s). Fix locally or explain a precise exception; do not stop unrelated work.`);if(process.argv.includes('--strict'))process.exitCode=1;}
else console.log('UI ownership check passed: no authored raw controls, deep source imports or visual overrides found in scanned pages.');
console.log('This AST check cannot prove semantic sameness or visual quality. It does not evaluate aesthetic changes.');
