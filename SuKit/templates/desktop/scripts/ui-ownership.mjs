import ts from 'typescript';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

export const CHECKER_VERSION = '1.1.0';

const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const sha256Bytes=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const sha512Base64=bytes=>'sha512-'+crypto.createHash('sha512').update(bytes).digest('base64');
const toPosix=value=>value.split(path.sep).join('/').replaceAll('\\','/');
const escapesRoot=rel=>rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel);
const unknown=(reason,pkg='@sukit/core')=>({scrollArea:'unknown',identity:pkg,reason});
const fixedVersion=spec=>typeof spec==='string'?(spec.match(/^(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/)?.[1]??spec.match(/(?:^|\/)(?:sukit|mono-ui)-core-(\d+\.\d+\.\d+(?:-[\w.-]+)?)\.tgz$/)?.[1]):undefined;
const legacy=version=>['0.2.0','0.3.0','0.4.0'].includes(version);
const isSourceWorkspaceManifest=manifest=>Boolean(manifest&&['sukit-workspace','mono-ui-workspace'].includes(manifest.name)&&Array.isArray(manifest.workspaces)&&manifest.workspaces.includes('packages/*')&&manifest.workspaces.includes('apps/*'));
const expectedArchiveName=(version,pkgName)=>pkgName==='@mono-ui/core'?`mono-ui-core-${version}.tgz`:`sukit-core-${version}.tgz`;

async function existingPath(target,kind){
 try{
  const stat=await fs.stat(target);
  if(kind==='dir'?stat.isDirectory():stat.isFile())return path.resolve(target);
 }catch{}
 return null;
}

/** Read only this consumer's declared/local installed identity. A surrounding
 * repository's node_modules is never a substitute for a fixed consumer package.
 * Support needs the package's documented marker, CSS and Provider/controller
 * implementation, rather than an assumed semver threshold. */
export async function resolveUiCapabilities(project){
 try{
  const manifest=await readJson(path.join(project,'package.json'));
  let pkgName='@sukit/core',spec,location,source=false;
  if(isSourceWorkspaceManifest(manifest)){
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

/** Statically inspect a target project's UI package dependency, lockfile, archive, ui-system.json and local docs/types paths. */
export async function inspectUiDependency(project){
 const projectRoot=path.resolve(project);
 const capabilities=await resolveUiCapabilities(projectRoot);
 let manifest=null;
 try{manifest=await readJson(path.join(projectRoot,'package.json'));}catch{}
 const sourceWorkspace=isSourceWorkspaceManifest(manifest);
 let packageName='@sukit/core',declaredSpec=null,declaredVersion=null,conflictingDeps=false;
 let docsRootCandidate=null;
 if(sourceWorkspace){
  const coreDir=path.join(projectRoot,'packages/core');
  let coreManifest=null,labManifest=null;
  try{coreManifest=await readJson(path.join(coreDir,'package.json'));}catch{}
  try{labManifest=await readJson(path.join(projectRoot,'apps/ui-lab/package.json'));}catch{}
  packageName=coreManifest?.name==='@mono-ui/core'?'@mono-ui/core':'@sukit/core';
  declaredSpec=typeof labManifest?.dependencies?.[packageName]==='string'?labManifest.dependencies[packageName]:null;
  declaredVersion=fixedVersion(declaredSpec)??(typeof coreManifest?.version==='string'?coreManifest.version:null);
  docsRootCandidate=coreDir;
 }else{
  const deps=manifest?.dependencies&&typeof manifest.dependencies==='object'&&!Array.isArray(manifest.dependencies)?manifest.dependencies:{};
  const hasSukit=Object.hasOwn(deps,'@sukit/core'),hasLegacy=Object.hasOwn(deps,'@mono-ui/core');
  conflictingDeps=hasSukit&&hasLegacy;
  packageName=hasSukit?'@sukit/core':(hasLegacy?'@mono-ui/core':'@sukit/core');
  declaredSpec=!conflictingDeps&&typeof deps[packageName]==='string'?deps[packageName]:null;
  declaredVersion=declaredSpec?(fixedVersion(declaredSpec)??null):null;
  docsRootCandidate=path.join(projectRoot,'node_modules',packageName);
 }

 const nodeModulesPkgDir=path.join(projectRoot,'node_modules',packageName);
 let installedSymbolicLink=null,installedVersion=null,installedNameMatches=false,installedEscapesRoot=false;
 try{
  const stat=await fs.lstat(nodeModulesPkgDir);
  let linkDetected=stat.isSymbolicLink();
  if(!sourceWorkspace){
   const nmDir=path.join(projectRoot,'node_modules');
   try{if((await fs.lstat(nmDir)).isSymbolicLink())linkDetected=true;}catch{}
   const scopePart=packageName.includes('/')?packageName.split('/')[0]:null;
   if(scopePart){
    try{if((await fs.lstat(path.join(nmDir,scopePart))).isSymbolicLink())linkDetected=true;}catch{}
   }
   try{
    const [realProjectRoot,realInstalledDir]=await Promise.all([fs.realpath(projectRoot),fs.realpath(nodeModulesPkgDir)]);
    const relReal=path.relative(realProjectRoot,realInstalledDir);
    if(escapesRoot(relReal)){
     installedEscapesRoot=true;
     linkDetected=true;
    }
   }catch{
    installedEscapesRoot=true;
    linkDetected=true;
   }
  }
  installedSymbolicLink=linkDetected;
  const installedManifest=await readJson(path.join(nodeModulesPkgDir,'package.json'));
  if(typeof installedManifest?.version==='string')installedVersion=installedManifest.version;
  installedNameMatches=installedManifest?.name===packageName;
 }catch{}

 let archive={path:null,sha256:null,verified:false};
 let archiveBytes=null;
 if(!sourceWorkspace&&typeof declaredSpec==='string'&&declaredSpec.startsWith('file:')){
  const rawRel=declaredSpec.slice('file:'.length);
  const resolvedArchive=path.resolve(projectRoot,rawRel);
  const relCheck=path.relative(projectRoot,resolvedArchive);
  if(!relCheck||escapesRoot(relCheck)){
   archive={path:resolvedArchive,sha256:null,verified:false,reason:'declared archive path escapes project root'};
  }else if(!resolvedArchive.endsWith('.tgz')){
   archive={path:resolvedArchive,sha256:null,verified:false,reason:'declared file dependency is not a .tgz archive'};
  }else{
   try{
    const aStat=await fs.lstat(resolvedArchive);
    if(aStat.isSymbolicLink()||!aStat.isFile())throw new Error('archive is not a regular file');
    const [realProjectRoot,realArchive]=await Promise.all([fs.realpath(projectRoot),fs.realpath(resolvedArchive)]);
    if(escapesRoot(path.relative(realProjectRoot,realArchive)))throw new Error('archive realpath escapes project root');
    archiveBytes=await fs.readFile(resolvedArchive);
    const actualSha=sha256Bytes(archiveBytes);
    let meta;
    try{
     const mStat=await fs.lstat(resolvedArchive+'.json');
     if(mStat.isSymbolicLink()||!mStat.isFile())throw new Error('archive metadata is not a regular file');
     const realMeta=await fs.realpath(resolvedArchive+'.json');
     if(escapesRoot(path.relative(realProjectRoot,realMeta)))throw new Error('archive metadata realpath escapes project root');
     meta=await readJson(resolvedArchive+'.json');
    }catch(error){
     archive={path:resolvedArchive,sha256:actualSha,verified:false,reason:`archive metadata (.tgz.json) cannot be verified: ${error.message}`};
    }
    if(meta){
     if(meta.name!==packageName||typeof meta.version!=='string'||(declaredVersion&&meta.version!==declaredVersion)||path.basename(resolvedArchive)!==expectedArchiveName(meta.version,packageName)){
      archive={path:resolvedArchive,sha256:actualSha,verified:false,reason:'archive metadata name/version does not match filename or declared package'};
     }else if(meta.sha256!==actualSha){
      archive={path:resolvedArchive,sha256:actualSha,verified:false,reason:'archive sha256 checksum does not match metadata'};
     }else{
      archive={path:resolvedArchive,sha256:actualSha,verified:true};
     }
    }
   }catch(error){
    archive={path:resolvedArchive,sha256:null,verified:false,reason:error.code==='ENOENT'?'declared archive file is missing':`declared archive cannot be read: ${error.message}`};
   }
  }
 }

 let lockfileStatus='missing';
 try{
  const lock=await readJson(path.join(projectRoot,'package-lock.json'));
  const entry=lock?.packages?.[`node_modules/${packageName}`];
  if(sourceWorkspace){
   let linkRealMatches=false;
   try{
    linkRealMatches=(await fs.realpath(nodeModulesPkgDir))===(await fs.realpath(path.join(projectRoot,'packages/core')));
   }catch{}
   lockfileStatus=Boolean(entry&&entry.resolved==='packages/core'&&entry.link&&linkRealMatches)?'verified':'mismatch';
  }else if(conflictingDeps||!declaredSpec){
   lockfileStatus='mismatch';
  }else{
   const rootDep=lock?.packages?.['']?.dependencies?.[packageName];
   const expectedVer=installedVersion??declaredVersion;
   const isFileSpec=declaredSpec.startsWith('file:');
   const resolvedOk=!isFileSpec||entry?.resolved===declaredSpec;
   const integrityOk=isFileSpec
    ?(Boolean(archiveBytes)&&typeof entry?.integrity==='string'&&entry.integrity===sha512Base64(archiveBytes))
    :(!archiveBytes||typeof entry?.integrity!=='string'||entry.integrity===sha512Base64(archiveBytes));
   lockfileStatus=Boolean(entry&&!entry.link&&rootDep===declaredSpec&&expectedVer&&entry.version===expectedVer&&resolvedOk&&integrityOk)?'verified':'mismatch';
  }
 }catch(error){
  lockfileStatus=error.code==='ENOENT'?'missing':'unreadable';
 }

 const installedVerified=sourceWorkspace
  ?(capabilities.scrollArea==='supported'&&lockfileStatus==='verified'&&installedNameMatches&&Boolean(installedVersion)&&(!declaredVersion||installedVersion===declaredVersion))
  :(!conflictingDeps&&Boolean(declaredSpec)&&Boolean(declaredVersion)&&installedNameMatches&&installedVersion===declaredVersion&&installedSymbolicLink===false&&!installedEscapesRoot&&lockfileStatus==='verified'&&(!declaredSpec.startsWith('file:')||archive.verified));

 let uiSystem={present:false};
 try{
  const rawState=await readJson(path.join(projectRoot,'ui-system.json'));
  const history=Array.isArray(rawState?.history)?rawState.history:[];
  const lastEntry=history.length?history[history.length-1]:null;
  const lastHistoryStatus=typeof lastEntry?.status==='string'?lastEntry.status:null;
  const isFileSpec=typeof declaredSpec==='string'&&declaredSpec.startsWith('file:');
  const archiveStateMatches=isFileSpec
   ?Boolean(
    archive.verified&&
    typeof rawState?.sha256==='string'&&
    rawState.sha256===archive.sha256&&
    typeof rawState?.archive==='string'&&
    toPosix(rawState.archive).replace(/^\.\//,'')===toPosix(declaredSpec.slice('file:'.length)).replace(/^\.\//,'')
   )
   :(!archive.sha256||(typeof rawState?.sha256==='string'&&rawState.sha256===archive.sha256));
  const matchesInstalled=Boolean(
   installedNameMatches&&
   installedVersion&&
   (!declaredVersion||installedVersion===declaredVersion)&&
   (sourceWorkspace||(installedSymbolicLink===false&&!installedEscapesRoot))&&
   rawState?.package===packageName&&
   rawState?.version===installedVersion&&
   archiveStateMatches
  );
  uiSystem={
   present:true,
   ...(typeof rawState?.package==='string'?{package:rawState.package}:{}),
   ...(typeof rawState?.version==='string'?{version:rawState.version}:{}),
   ...(typeof rawState?.archive==='string'?{archive:rawState.archive}:{}),
   ...(typeof rawState?.sha256==='string'?{sha256:rawState.sha256}:{}),
   ...(typeof rawState?.visualBaseline==='string'?{visualBaseline:rawState.visualBaseline}:{}),
   lastHistoryStatus,
   matchesInstalled,
  };
 }catch(error){
  if(error.code!=='ENOENT')uiSystem={present:true,lastHistoryStatus:null,matchesInstalled:false};
 }

 const packageRoot=(docsRootCandidate&&!installedEscapesRoot)?await existingPath(docsRootCandidate,'dir'):null;
 const paths={
  packageRoot,
  apiDoc:packageRoot?await existingPath(path.join(packageRoot,'docs/API.md'),'file'):null,
  componentDocsDir:packageRoot?await existingPath(path.join(packageRoot,'docs/components'),'dir'):null,
  declarations:packageRoot?await existingPath(path.join(packageRoot,'dist/index.d.ts'),'file'):null,
  guidelinesDir:packageRoot?await existingPath(path.join(packageRoot,'dist/guidelines'),'dir'):null,
 };

 return {
  projectRoot,
  sourceWorkspace,
  packageName,
  declaredSpec,
  declaredVersion,
  installedVersion,
  installedSymbolicLink,
  installedVerified,
  lockfileStatus,
  archive,
  uiSystem,
  paths,
  scrollArea:capabilities.scrollArea,
  identity:capabilities.identity,
  reason:capabilities.reason,
 };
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
