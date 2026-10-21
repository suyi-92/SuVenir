import fs from 'node:fs';import path from 'node:path';import crypto from 'node:crypto';import {fileURLToPath} from 'node:url';import ts from 'typescript';
const root=fileURLToPath(new URL('../',import.meta.url));
const old=fs.readFileSync(path.join(root,'preview/history/legacy-offline-v0.1.0.html'),'utf8');
let runtime=fs.readFileSync(path.join(root,'preview/vendor/react-preview-runtime.js'),'utf8');
runtime=runtime.replace(/\/\* Preview runtime:[\s\S]*?\*\//,'/* React/ReactDOM 19.1.1 runtime retained from supplied archive; see THIRD-PARTY-NOTICES.txt. */');
const names=['packages/core/src/version.ts','packages/core/src/icons.tsx','packages/core/src/components.tsx','packages/core/src/patterns.tsx','packages/core/src/index.ts','apps/ui-lab/src/model.mjs','apps/ui-lab/src/App.tsx','tests/visual-fixtures/current.tsx'];
let diagnostics=[],manifest=[];
const defs=names.map(f=>{
 const source=fs.readFileSync(path.join(root,f),'utf8');
 const out=ts.transpileModule(source,{compilerOptions:{jsx:ts.JsxEmit.React,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true},reportDiagnostics:true,fileName:f.replace(/\.mjs$/,'.ts')});
 const issues=(out.diagnostics||[]).filter(d=>d.category===ts.DiagnosticCategory.Error);
 diagnostics.push(...issues.map(d=>({file:f,message:ts.flattenDiagnosticMessageText(d.messageText,' ')})));
 manifest.push({file:f,sha256:crypto.createHash('sha256').update(source).digest('hex')});
 return JSON.stringify('/'+f.replace(/\.tsx?$/,'.js'))+':function(module,exports,require){\n'+out.outputText+'\n}';
}).join(',\n');
if(diagnostics.length)throw Error(JSON.stringify(diagnostics));
const loader=`
const __cache={};
function __resolve(id,from){
 if(id==='@mono-ui/core')return '/packages/core/src/index.js';
 if(!id.startsWith('.'))return id;
 const a=(from.slice(0,from.lastIndexOf('/')+1)+id).split('/'),b=[];
 for(const p of a){if(p==='..')b.pop();else if(p&&p!=='.')b.push(p);}return '/'+b.join('/');
}
function __require(id,from='/'){
 const k=__resolve(id,from);
 if(k==='react')return __runtime.React;
 if(k==='react-dom/client')return __runtime.ReactDOMClient;
 if(k.endsWith('.css'))return {};
 if(k.startsWith('@radix-ui/'))return new Proxy({__esModule:true},{get:(obj,key)=>key==='__esModule'?true:()=>{throw Error('Radix intentionally unavailable in isolated source fixture: '+k+'.'+String(key));}});
 if(__cache[k])return __cache[k].exports;
 if(!__modules[k])throw Error('Missing source module '+k);
 const m={exports:{}};__cache[k]=m;__modules[k](m,m.exports,next=>__require(next,k));return m.exports;
}
__runtime.ReactDOMClient.createRoot(document.getElementById('root')).render(__runtime.React.createElement(__require('/tests/visual-fixtures/current.js').CurrentFixture));
`;
for(const f of ['packages/core/src/tokens.css','packages/core/src/styles.css','apps/ui-lab/src/lab.css'])manifest.push({file:f,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(root,f))).digest('hex')});
const css=['packages/core/src/tokens.css','packages/core/src/styles.css','apps/ui-lab/src/lab.css'].map(f=>fs.readFileSync(path.join(root,f),'utf8').replace(/@import[^;]+;/g,'')).join('\n');
const notices=old.slice(old.indexOf('<!--'),old.indexOf('-->')+3);
const html=`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mono UI · isolated source rendering</title>${notices}<style>${css}</style></head><body><div id="root"></div><script>${runtime}\nconst __modules={${defs}};${loader}</script></body></html>`;
fs.writeFileSync(path.join(root,'preview/current/source-fixture.html'),html);
fs.writeFileSync(path.join(root,'preview/current/source-render-manifest.json'),JSON.stringify({scope:'isolated actual React components; no Radix substitutes rendered; NOT full application validation',typescript:ts.version,diagnostics,files:manifest},null,2));
console.log('Transpiled',names.length,'source modules; syntax diagnostics:',diagnostics.length);
