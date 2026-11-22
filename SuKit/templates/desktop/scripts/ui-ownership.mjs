import ts from 'typescript';
import fs from 'node:fs/promises';
import path from 'node:path';

const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const unknown=(reason,pkg='@sukit/core')=>({scrollArea:'unknown',identity:pkg,reason});
const fixedVersion=spec=>typeof spec==='string'?(spec.match(/^(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1]??spec.match(/(?:^|\/)(?:sukit|mono-ui)-core-(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.tgz$/)?.[1]):undefined;
const legacy=version=>['0.2.0','0.3.0','0.4.0'].includes(version);

/** Read only this consumer's declared/local installed identity. A surrounding
 * repository's node_modules is never a substitute for a fixed consumer package.
 * Support needs the package's documented marker, CSS and Provider/controller
 * implementation, rather than an assumed semver threshold. */
export async function resolveUiCapabilities(project){
 try{
  const manifest=await readJson(path.join(project,'package.json'));
  let pkgName='@sukit/core',spec,location,source=false;
  if(['sukit-workspace','mono-ui-workspace'].includes(manifest.name)&&manifest.workspaces?.includes('packages/*')&&manifest.workspaces?.includes('apps/*')){
   const core=path.join(project,'packages/core'),coreManifest=await readJson(path.join(core,'package.json')),lab=await readJson(path.join(project,'apps/ui-lab/package.json')),lock=await readJson(path.join(project,'package-lock.json'));
   if(!['@sukit/core','@mono-ui/core'].includes(coreManifest.name))return unknown('workspace core package identity is unsupported');
   pkgName=coreManifest.name;location=path.join(project,'node_modules',pkgName);
   const installed=await fs.realpath(location);
   if(installed!==await fs.realpath(core)||lock.packages?.[`node_modules/${pkgName}`]?.resolved!=='packages/core'||!lock.packages[`node_modules/${pkgName}`].link)return unknown('workspace core link/lock identity does not match',pkgName);
   spec=lab.dependencies?.[pkgName];location=core;source=true;
  }else{
   const hasSukit=Object.hasOwn(manifest.dependencies??{},'@sukit/core'),hasLegacy=Object.hasOwn(manifest.dependencies??{},'@mono-ui/core');
   if(hasSukit&&hasLegacy)return unknown('conflicting @sukit/core and @mono-ui/core dependencies declared');
   pkgName=hasSukit?'@sukit/core':(hasLegacy?'@mono-ui/core':'@sukit/core');
   spec=manifest.dependencies?.[pkgName];location=path.join(project,'node_modules',pkgName);
  }
  if(!spec)return unknown(`no declared ${pkgName} dependency`,pkgName);
  const declared=fixedVersion(spec);
  let installed;
  try{installed=await readJson(path.join(location,'package.json'));}catch(error){
   if(error.code!=='ENOENT')return unknown(`declared ${spec}; local installed package manifest cannot be ${error instanceof SyntaxError?'parsed':'read'}: ${error.name}: ${error.message}`,pkgName);
   if(legacy(declared))return {scrollArea:'unsupported',identity:`${pkgName} ${declared} (declared ${spec}; not installed)`,reason:'this fixed archive predates ui-scroll-area'};
   return unknown(`declared ${spec}; no local installed package to verify`,pkgName);
  }
  if(installed.name!==pkgName||typeof installed.version!=='string'||declared&&declared!==installed.version)return unknown(`declared ${spec}; installed identity ${installed.name}@${installed.version} does not match`,pkgName);
  const identity=`${pkgName} ${installed.version} (${source?'workspace source':`installed for ${spec}`})`;
  if(!source){
   let lock;try{lock=await readJson(path.join(project,'package-lock.json'));}catch(error){if(error.code!=='ENOENT')return unknown(`consumer lockfile cannot be read: ${error.message}`,pkgName);}
   if(lock){
    const entry=lock.packages?.[`node_modules/${pkgName}`];
    if(!entry||entry.version!==installed.version||lock.packages?.['']?.dependencies?.[pkgName]!==spec||spec.startsWith('file:')&&entry.resolved!==spec)return unknown(`declared ${spec}, local installed ${installed.version} and consumer lockfile disagree`,pkgName);
   }
  }
  if(legacy(installed.version))return {scrollArea:'unsupported',identity,reason:'this fixed archive predates ui-scroll-area'};
  const [api,css,provider,controller]=await Promise.all(['docs/API.md',source?'src/styles.css':'dist/styles.css',source?'src/components.tsx':'dist/components.js',source?'src/scroll-area.ts':'dist/scroll-area.js'].map(file=>fs.readFile(path.join(location,file),'utf8').catch(()=>'')));
  const bindsMarker=controller.includes("classList.add('ui-scroll-area')")||controller.includes('classList.add("ui-scroll-area")');
  if(api.includes('ui-scroll-area')&&api.includes('ThemeProvider')&&/\.ui-scroll-area\s*\{/.test(css)&&/retainScrollAreas\(document\)/.test(provider)&&bindsMarker)return {scrollArea:'supported',identity,reason:'local API, CSS and ThemeProvider scroll controller verified'};
  return {scrollArea:'unknown',identity,reason:'local API/CSS/ThemeProvider scroll controller support is not confirmed'};
 }catch(error){return unknown(`cannot verify consumer identity: ${error.message}`);}
}

/** Deliberately bounded checks; source strings and read-only DOM observations are not violations. */
export function inspectOwnership(entries,capabilities=unknown('consumer identity was not supplied')){
 const findings=[],overflowClasses=new Set();
 const report=(file,line,message)=>findings.push({file,line,message});
 for(const {file,text} of entries.filter(entry=>entry.file.endsWith('.css'))){
  const clean=text.replace(/\/\*[\s\S]*?\*\//g,comment=>comment.replace(/[^\n]/g,' '));
  for(const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
   const selector=match[1].trim(),body=match[2],line=clean.slice(0,match.index+match[1].indexOf(selector)).split('\n').length;
   const privateClasses=[...selector.matchAll(/\.ui-([\w-]+)/g)].map(value=>value[1]).filter(value=>value!=='scroll-area');
   if(privateClasses.length)report(file,line,`Page CSS targets private core structure (${privateClasses.join(', ')}); use owned layout or a semantic prop.`);
   if(/\boverflow(?:-[xy])?\s*:[^;}]*\b(?:auto|scroll)\b/.test(body)){
    for(const part of selector.split(',')){
     // Only a simple terminal app class can be related to literal JSX reliably.
     const owner=part.trim().match(/^\.([\w-]+)(?:\.ui-scroll-area)?$/);
     if(owner&&!owner[1].startsWith('ui-'))overflowClasses.add(owner[1]);
    }
   }
  }
 }
 for(const {file,text} of entries.filter(entry=>entry.file.endsWith('.tsx'))){
  const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX),managed=new Set(),tainted=new Set();
  const at=(node,message)=>report(file,source.getLineAndCharacterOfPosition(node.getStart(source)).line+1,message);
  const literal=node=>node&&(ts.isStringLiteral(node)||ts.isNoSubstitutionTemplateLiteral(node))?node.text:undefined;
  for(const statement of source.statements)if(ts.isImportDeclaration(statement)&&ts.isStringLiteral(statement.moduleSpecifier)){
   const id=statement.moduleSpecifier.text;
   if((id==='@sukit/core'||id==='@mono-ui/core')&&statement.importClause?.namedBindings&&ts.isNamedImports(statement.importClause.namedBindings))for(const item of statement.importClause.namedBindings.elements)managed.add(item.name.text);
   if(/packages\/(core|ui)\/src|@(?:sukit|mono-ui)\/core\/(src|dist)\/.+\.(t|j)sx?$/.test(id))at(statement,'Import the public @sukit/core API, not component source internals.');
  }
  function privateTarget(node){
   if(!node)return false;
   if(ts.isIdentifier(node))return tainted.has(node.text);
   if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)||ts.isAsExpression(node)||ts.isParenthesizedExpression(node)||ts.isNonNullExpression(node))return privateTarget(node.expression);
   if(ts.isCallExpression(node)){
    const method=ts.isPropertyAccessExpression(node.expression)?node.expression.name.text:'';
    if(['querySelector','querySelectorAll','closest','matches'].includes(method)){
     const selector=literal(node.arguments[0]);
     if(selector&&/\.ui-(?!scroll-area\b)[\w-]+/.test(selector))return true;
    }
    return privateTarget(node.expression);
   }
   if(ts.isConditionalExpression(node))return privateTarget(node.whenTrue)||privateTarget(node.whenFalse);
   if(ts.isBinaryExpression(node))return privateTarget(node.left)||privateTarget(node.right);
   return false;
  }
  function collect(node){if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&privateTarget(node.initializer))tainted.add(node.name.text);ts.forEachChild(node,collect);}
  for(let pass=0;pass<3;pass++)collect(source);
  function visit(node){
   if(ts.isJsxOpeningElement(node)||ts.isJsxSelfClosingElement(node)){
    const tag=node.tagName.getText(source);
    if(['button','input','textarea','select','dialog','details','summary'].includes(tag))at(node,`Raw <${tag}> duplicates a managed primitive; compose the shared component or extend it.`);
    for(const attribute of node.attributes.properties)if(ts.isJsxAttribute(attribute)){
     const name=attribute.name.getText(source),value=attribute.initializer&&ts.isJsxExpression(attribute.initializer)?literal(attribute.initializer.expression):literal(attribute.initializer);
     if(managed.has(tag)&&['className','style'].includes(name))at(attribute,'A shared component is being visually overridden; prefer a semantic prop or shared variant.');
     if(name==='role'&&value==='button'&&!managed.has(tag))at(attribute,'A custom button role bypasses the shared Button implementation.');
     if(name==='className'&&value){
      const classes=value.split(/\s+/),owners=classes.filter(value=>overflowClasses.has(value));
      if(owners.length||classes.includes('ui-scroll-area')){
       if(capabilities.scrollArea==='supported'){
        if(owners.length&&!classes.includes('ui-scroll-area'))at(attribute,`Declared CSS scroll owner (${owners.join(', ')}) is missing the public ui-scroll-area marker (requires ThemeProvider; ${capabilities.identity}).`);
       }else if(capabilities.scrollArea==='unsupported')at(attribute,`${capabilities.identity} does not support ui-scroll-area; adding the class cannot supply it. Use this version's documented Page/Dialog or another applicable scroll component, or explicitly upgrade after a supporting fixed archive is available.`);
       else at(attribute,`ui-scroll-area capability is unconfirmed (${capabilities.identity}: ${capabilities.reason}). Verify this consumer's package.json, lockfile and local installed API/runtime before choosing its public scroll entry.`);
      }
     }
    }
   }
   if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken&&ts.isPropertyAccessExpression(node.left)&&privateTarget(node.left.expression))at(node,'Page code mutates private core DOM; use an owned anchor or a documented ref/API.');
   if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&privateTarget(node.expression.expression)){
    const method=node.expression.name.text;
    if(['focus','scrollTo','scrollIntoView','setAttribute','removeAttribute','toggleAttribute','addEventListener','setProperty','removeProperty','add','remove','toggle','replace'].includes(method))at(node,'Page code changes private core DOM interaction/style; use a documented ref/API.');
   }
   ts.forEachChild(node,visit);
  }
  visit(source);
 }
 return findings;
}
