import fs from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root} from './lib.mjs';
import {CHECKER_VERSION,inspectOwnership,inspectUiDependency} from './ui-ownership.mjs';

const EXCLUDED_DIRS=new Set([
 'node_modules',
 'dist',
 'src-tauri',
 'target',
 '.git',
 '.local',
 '.ui-history',
 'vendor',
 'playwright-report',
 'test-results',
]);

const COVERAGE_TEXT='authored primitives/disclosures, direct core imports/overrides, private DOM mutations, and literal CSS overflow owners against this consumer\'s confirmed scroll capability.';
const LIMITS_TEXT='dynamic selectors/classes, arbitrary CSS/layout and semantic duplication require code review and rendered scroll/keyboard/lifecycle regression. This check does not approve visual quality.';

const toPosix=value=>value.split(path.sep).join('/').replaceAll('\\','/');
const escapesRoot=rel=>rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel);
const hasExcludedSegment=rel=>rel.split(/[\\/]/).filter(Boolean).some(seg=>EXCLUDED_DIRS.has(seg));

async function isUnlinkedDirectory(dir){
 try{
  const stat=await fs.lstat(dir);
  return !stat.isSymbolicLink()&&stat.isDirectory();
 }catch{
  return false;
 }
}

async function walk(dir,extensionPattern=/\.(tsx|css)$/){
 if(!(await isUnlinkedDirectory(dir)))return [];
 let list;
 try{list=await fs.readdir(dir,{withFileTypes:true});}catch{return [];}
 list.sort((a,b)=>a.name.localeCompare(b.name));
 const result=[];
 for(const entry of list){
  if(entry.isSymbolicLink())continue;
  if(EXCLUDED_DIRS.has(entry.name))continue;
  const file=path.join(dir,entry.name);
  if(entry.isDirectory())result.push(...await walk(file,extensionPattern));
  else if(entry.isFile()&&extensionPattern.test(entry.name))result.push(file);
 }
 return result;
}

export function parseCliArgs(argv){
 let project=null,baseline=null,strict=false,format='text',formatExplicit=false;
 const files=[];
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];
  if(arg==='--strict'){
   strict=true;
  }else if(arg==='--project'||arg.startsWith('--project=')){
   const value=arg==='--project'?argv[++i]:arg.slice('--project='.length);
   if(!value||arg==='--project'&&value.startsWith('--'))throw new Error('Option --project requires a directory path.');
   if(project!==null)throw new Error('Option --project cannot be specified multiple times.');
   project=value;
  }else if(arg==='--baseline'||arg.startsWith('--baseline=')){
   const value=arg==='--baseline'?argv[++i]:arg.slice('--baseline='.length);
   if(!value||arg==='--baseline'&&value.startsWith('--'))throw new Error('Option --baseline requires a JSON file path.');
   if(baseline!==null)throw new Error('Option --baseline cannot be specified multiple times.');
   baseline=value;
  }else if(arg==='--format'||arg.startsWith('--format=')){
   const value=arg==='--format'?argv[++i]:arg.slice('--format='.length);
   if(value!=='text'&&value!=='json')throw new Error(`Unsupported --format value: ${JSON.stringify(value)}. Expected "text" or "json".`);
   format=value;
   formatExplicit=true;
  }else if(arg==='--file'||arg.startsWith('--file=')){
   const value=arg==='--file'?argv[++i]:arg.slice('--file='.length);
   if(!value||arg==='--file'&&value.startsWith('--'))throw new Error('Option --file requires a file or directory path.');
   files.push(value);
  }else if(arg==='--files'||arg.startsWith('--files=')){
   if(arg.startsWith('--files=')){
    const value=arg.slice('--files='.length);
    if(!value)throw new Error('Option --files requires at least one path.');
    files.push(value);
   }else{
    let count=0;
    while(i+1<argv.length&&!argv[i+1].startsWith('--')){
     files.push(argv[++i]);
     count++;
    }
    if(count===0)throw new Error('Option --files requires at least one path.');
   }
  }else{
   throw new Error(`Unknown option or unexpected argument: ${arg}`);
  }
 }
 return {project,files,baseline,strict,format,formatExplicit};
}

function detectFormatHint(argv){
 for(let i=0;i<argv.length;i++){
  if(argv[i]==='--format'&&argv[i+1]==='json')return 'json';
  if(argv[i]==='--format=json')return 'json';
 }
 return 'text';
}

function sortFindings(items){
 return [...items].sort((a,b)=>
  (a.file<b.file?-1:a.file>b.file?1:0)||
  (a.line-b.line)||
  (a.message<b.message?-1:a.message>b.message?1:0)
 );
}

async function loadBaseline(targetProject,rawBaseline){
 const baselinePath=path.resolve(targetProject,rawBaseline);
 const relLexical=path.relative(targetProject,baselinePath);
 if(!relLexical||escapesRoot(relLexical)){
  throw new Error(`Baseline path escapes target project root: ${rawBaseline}`);
 }
 let stat;
 try{stat=await fs.lstat(baselinePath);}catch{
  throw new Error(`Baseline file does not exist: ${rawBaseline}`);
 }
 if(stat.isSymbolicLink()||!stat.isFile())throw new Error(`Baseline path must be a regular file: ${rawBaseline}`);
 const [realProjectRoot,realBaseline]=await Promise.all([fs.realpath(targetProject),fs.realpath(baselinePath)]);
 const relReal=path.relative(realProjectRoot,realBaseline);
 if(!relReal||escapesRoot(relReal)){
  throw new Error(`Baseline path escapes target project root: ${rawBaseline}`);
 }
 const canonicalBaselinePath=path.join(targetProject,relReal);
 let parsed;
 try{parsed=JSON.parse(await fs.readFile(canonicalBaselinePath,'utf8'));}catch(error){
  throw new Error(`Cannot parse baseline file (${rawBaseline}): ${error.message}`);
 }
 if(parsed?.schemaVersion!==1||!Array.isArray(parsed.entries)){
  throw new Error(`Invalid baseline schema in ${rawBaseline}: expected schemaVersion 1 and entries array.`);
 }
 const allowedMap=new Map();
 for(const entry of parsed.entries){
  if(!entry||typeof entry.file!=='string'||!entry.file||typeof entry.message!=='string'||!entry.message||!Number.isInteger(entry.count)||entry.count<0){
   throw new Error(`Invalid baseline entry in ${rawBaseline}: each entry requires file, message, and integer count >= 0.`);
  }
  const normalizedFile=toPosix(entry.file).replace(/^\.\//,'');
  const key=`${normalizedFile}\0${entry.message}`;
  allowedMap.set(key,(allowedMap.get(key)??0)+entry.count);
 }
 return {
  path:canonicalBaselinePath,
  relativePath:toPosix(relReal),
  allowedMap,
 };
}

function applyBaseline(allFindings,baselineSpec,scopedRelFileSet){
 const sorted=sortFindings(allFindings);
 if(!baselineSpec){
  return {
   baseline:null,
   activeFindings:sorted,
   matchedCount:0,
   resolvedCount:0,
  };
 }
 const relevantAllowed=new Map();
 for(const [key,count] of baselineSpec.allowedMap.entries()){
  const file=key.slice(0,key.indexOf('\0'));
  if(!scopedRelFileSet||scopedRelFileSet.has(file))relevantAllowed.set(key,count);
 }
 const grouped=new Map();
 for(const item of sorted){
  const key=`${item.file}\0${item.message}`;
  let bucket=grouped.get(key);
  if(!bucket){bucket=[];grouped.set(key,bucket);}
  bucket.push(item);
 }
 let matchedCount=0,resolvedCount=0,allowedCountTotal=0;
 const active=[];
 for(const [key,items] of grouped.entries()){
  const allowed=relevantAllowed.get(key)??0;
  matchedCount+=Math.min(items.length,allowed);
  if(items.length>allowed)active.push(...items.slice(allowed));
 }
 for(const [key,allowed] of relevantAllowed.entries()){
  allowedCountTotal+=allowed;
  const actual=grouped.get(key)?.length??0;
  if(allowed>actual)resolvedCount+=allowed-actual;
 }
 const activeFindings=sortFindings(active);
 return {
  baseline:{
   path:baselineSpec.path,
   relativePath:baselineSpec.relativePath,
   allowedCount:allowedCountTotal,
   matchedCount,
   resolvedCount,
   newCount:activeFindings.length,
  },
  activeFindings,
  matchedCount,
  resolvedCount,
 };
}

async function resolveScopedFiles(targetProject,relBase,rawFiles){
 const realProjectRoot=await fs.realpath(targetProject);
 const scopedSet=new Set();
 for(const rawPath of rawFiles){
  const candidate=path.resolve(targetProject,rawPath);
  const relLexical=path.relative(targetProject,candidate);
  if(escapesRoot(relLexical)){
   throw new Error(`Scoped path escapes target project root: ${rawPath}`);
  }
  if(hasExcludedSegment(relLexical)){
   throw new Error(`Scoped path targets an excluded directory: ${rawPath}`);
  }
  let stat;
  try{stat=await fs.lstat(candidate);}catch{
   throw new Error(`Scoped path does not exist: ${rawPath}`);
  }
  if(stat.isSymbolicLink()){
   throw new Error(`Scoped path must not be a symbolic link: ${rawPath}`);
  }
  const realCandidate=await fs.realpath(candidate);
  const relReal=path.relative(realProjectRoot,realCandidate);
  if(escapesRoot(relReal)){
   throw new Error(`Scoped path escapes target project root: ${rawPath}`);
  }
  if(hasExcludedSegment(relReal)){
   throw new Error(`Scoped path targets an excluded directory: ${rawPath}`);
  }
  const canonicalCandidate=relReal?path.join(targetProject,relReal):targetProject;
  if(stat.isFile()){
   if(!/\.(tsx|css)$/.test(canonicalCandidate)){
    throw new Error(`Scoped file must be a .tsx or .css file: ${rawPath}`);
   }
   scopedSet.add(canonicalCandidate);
  }else if(stat.isDirectory()){
   for(const discovered of await walk(canonicalCandidate))scopedSet.add(discovered);
  }else{
   throw new Error(`Unsupported scoped path: ${rawPath}`);
  }
 }
 const absFiles=[...scopedSet].sort((a,b)=>a.localeCompare(b));
 const relFiles=absFiles.map(file=>toPosix(path.relative(relBase,file)));
 return {absFiles,relFiles};
}

async function collectCssContextFiles(targetProject,scopedAbsFiles,isSourceWorkspace){
 if(!scopedAbsFiles.some(file=>file.endsWith('.tsx')))return [];
 const scopedSet=new Set(scopedAbsFiles);
 const cssDirs=new Set([path.join(targetProject,'src')]);
 if(isSourceWorkspace){
  for(const file of scopedAbsFiles){
   const rel=toPosix(path.relative(targetProject,file));
   const appMatch=rel.match(/^apps\/([^/]+)\/src\//);
   if(appMatch)cssDirs.add(path.join(targetProject,'apps',appMatch[1],'src'));
  }
 }
 const contextCss=[];
 for(const dir of cssDirs){
  for(const cssFile of await walk(dir,/\.css$/)){
   if(!scopedSet.has(cssFile))contextCss.push(cssFile);
  }
 }
 return contextCss;
}

function buildStrictIdentityError(dependency){
 const reasons=[];
 if(dependency.scrollArea==='unknown'){
  reasons.push(`scroll capability is unconfirmed (${dependency.identity}: ${dependency.reason})`);
 }
 if(!dependency.installedVerified){
  const details=[];
  if(!dependency.declaredSpec)details.push('missing or conflicting UI dependency declaration');
  else if(!dependency.declaredVersion)details.push(`non-pinned dependency spec "${dependency.declaredSpec}"`);
  if(!dependency.installedVersion)details.push('package is not installed locally');
  else if(dependency.declaredVersion&&dependency.installedVersion!==dependency.declaredVersion){
   details.push(`installed version ${dependency.installedVersion} does not match declared ${dependency.declaredVersion}`);
  }
  if(!dependency.sourceWorkspace&&dependency.installedSymbolicLink===true){
   details.push('installed package uses a symbolic link or escapes project root');
  }
  if(dependency.lockfileStatus!=='verified'){
   details.push(`lockfile status is ${dependency.lockfileStatus}`);
  }
  if(!dependency.sourceWorkspace&&dependency.declaredSpec?.startsWith('file:')&&!dependency.archive.verified){
   details.push(dependency.archive.reason??'vendor archive verification failed');
  }
  reasons.push(`installed package verification failed (${details.join('; ')||'unverified consumer state'})`);
 }
 if(dependency.uiSystem.present&&!dependency.uiSystem.matchesInstalled){
  reasons.push('ui-system.json does not match the verified installed package and vendor archive');
 }
 return reasons.length?`Consumer UI dependency gate failed: ${reasons.join(' | ')}.`:null;
}

export async function runCli(argv=process.argv.slice(2),io={stdout:line=>console.log(line),stderr:line=>console.error(line)}){
 const formatHint=detectFormatHint(argv);
 const fail=(message,mode='report')=>{
  io.stderr(message);
  const report={
   schemaVersion:1,
   checkerVersion:CHECKER_VERSION,
   mode,
   status:'failed',
   exitCode:1,
   error:message,
   targets:[],
   coverage:COVERAGE_TEXT,
   limits:LIMITS_TEXT,
  };
  if(formatHint==='json')io.stdout(JSON.stringify(report,null,2));
  return {exitCode:1,report};
 };

 let options;
 try{options=parseCliArgs(argv);}catch(error){
  return fail(error.message,argv.includes('--strict')?'strict':'report');
 }
 const mode=options.strict?'strict':'report';
 const explicitProject=options.project!==null;

 let targetSpecs=[];
 if(explicitProject||options.files.length>0||options.baseline!==null){
  const targetProject=path.resolve(options.project??root);
  let manifest;
  try{
   const pkgFile=path.join(targetProject,'package.json');
   const stat=await fs.lstat(pkgFile);
   if(stat.isSymbolicLink()||!stat.isFile())throw new Error('package.json must be a regular file');
   manifest=JSON.parse(await fs.readFile(pkgFile,'utf8'));
  }catch(error){
   return fail(`Cannot read target project package.json in ${targetProject}: ${error.message}`,mode);
  }
  const isSourceWorkspace=Boolean(
   manifest&&
   ['sukit-workspace','mono-ui-workspace'].includes(manifest.name)&&
   Array.isArray(manifest.workspaces)&&
   manifest.workspaces.includes('packages/*')&&
   manifest.workspaces.includes('apps/*')
  );
  const candidateNames=isSourceWorkspace?['src','apps']:['src','packages','apps'];
  const dirs=[];
  for(const name of candidateNames){
   const candidateDir=path.join(targetProject,name);
   if(await isUnlinkedDirectory(candidateDir))dirs.push(candidateDir);
  }
  targetSpecs=[{project:targetProject,relBase:targetProject,dirs,isSourceWorkspace}];
 }else{
  const hasWorkspaceLayout=(await isUnlinkedDirectory(path.join(root,'apps')))||(await isUnlinkedDirectory(path.join(root,'templates/desktop/src')));
  if(hasWorkspaceLayout){
   targetSpecs=[
    {project:root,relBase:root,dirs:[path.join(root,'src'),path.join(root,'apps')],isSourceWorkspace:true},
    {project:path.join(root,'templates/desktop'),relBase:root,dirs:[path.join(root,'templates/desktop/src')],isSourceWorkspace:false},
   ];
  }else{
   targetSpecs=[{project:root,relBase:root,dirs:[path.join(root,'src')],isSourceWorkspace:false}];
  }
 }

 let baselineSpec=null;
 if(options.baseline!==null){
  try{baselineSpec=await loadBaseline(targetSpecs[0].project,options.baseline);}
  catch(error){return fail(error.message,mode);}
 }

 const targetReports=[];
 const textScrollLines=[];
 for(const spec of targetSpecs){
  let absFiles,scopedFiles=null,scopedSet=null,contextCssFiles=[];
  if(options.files.length>0){
   try{
    const scoped=await resolveScopedFiles(spec.project,spec.relBase,options.files);
    absFiles=scoped.absFiles;
    scopedFiles=scoped.relFiles;
    scopedSet=new Set(scoped.relFiles);
    contextCssFiles=await collectCssContextFiles(spec.project,absFiles,spec.isSourceWorkspace);
   }catch(error){
    return fail(error.message,mode);
   }
  }else{
   absFiles=(await Promise.all(spec.dirs.map(dir=>walk(dir)))).flat();
   if(!explicitProject&&options.baseline===null&&absFiles.length===0)continue;
  }

  const dependency=await inspectUiDependency(spec.project);
  const capabilities={scrollArea:dependency.scrollArea,identity:dependency.identity,reason:dependency.reason};
  const filesToRead=[...absFiles,...contextCssFiles];
  const entries=await Promise.all(filesToRead.map(async file=>({
   file:toPosix(path.relative(spec.relBase,file)),
   text:await fs.readFile(file,'utf8'),
  })));
  const rawFindings=inspectOwnership(entries,capabilities);
  const targetFindings=scopedSet?rawFindings.filter(item=>scopedSet.has(item.file)):rawFindings;
  const ratcheted=applyBaseline(targetFindings,baselineSpec,scopedSet);
  const identityError=options.strict&&explicitProject?buildStrictIdentityError(dependency):null;

  textScrollLines.push(`Scroll capability: ${capabilities.scrollArea}; ${capabilities.identity}; ${capabilities.reason}.`);
  if(identityError)textScrollLines.push(`Strict dependency gate failed: ${identityError}`);

  targetReports.push({
   projectRoot:dependency.projectRoot,
   scopedFiles,
   scannedFilesCount:absFiles.length,
   dependency,
   identityError,
   baseline:ratcheted.baseline,
   totalFindingsCount:targetFindings.length,
   activeFindingsCount:ratcheted.activeFindings.length,
   findings:ratcheted.activeFindings,
  });
 }

 const allActiveFindings=targetReports.flatMap(item=>item.findings);
 const hasIdentityFailure=targetReports.some(item=>Boolean(item.identityError));
 const failed=allActiveFindings.length>0||hasIdentityFailure;
 const exitCode=options.strict&&failed?1:0;
 const status=failed?'failed':(baselineSpec?'passed_with_baseline':'passed');

 const report={
  schemaVersion:1,
  checkerVersion:CHECKER_VERSION,
  mode,
  status,
  exitCode,
  targets:targetReports,
  coverage:COVERAGE_TEXT,
  limits:LIMITS_TEXT,
 };

 if(options.format==='json'){
  io.stdout(JSON.stringify(report,null,2));
 }else{
  for(const line of textScrollLines)io.stdout(line);
  if(allActiveFindings.length>0){
   io.stdout(allActiveFindings.map(({file,line,message})=>`${file}:${line} ${message}`).join('\n'));
   if(baselineSpec){
    const matchedTotal=targetReports.reduce((sum,item)=>sum+(item.baseline?.matchedCount??0),0);
    const resolvedTotal=targetReports.reduce((sum,item)=>sum+(item.baseline?.resolvedCount??0),0);
    io.stdout(`\n${allActiveFindings.length} new ownership finding(s) beyond baseline (${matchedTotal} known baseline finding(s) matched in ${baselineSpec.relativePath}${resolvedTotal>0?`; ${resolvedTotal} resolved finding(s) can be tightened`:''}).`);
   }else{
    io.stdout(`\n${allActiveFindings.length} ownership finding(s) in the scanned TSX/CSS rules.`);
   }
  }else if(hasIdentityFailure){
   io.stdout('UI ownership check failed: consumer UI dependency identity/capability failed strict verification.');
  }else if(baselineSpec){
   const matchedTotal=targetReports.reduce((sum,item)=>sum+(item.baseline?.matchedCount??0),0);
   const resolvedTotal=targetReports.reduce((sum,item)=>sum+(item.baseline?.resolvedCount??0),0);
   io.stdout(`UI ownership check passed against baseline: 0 new finding(s); ${matchedTotal} known baseline finding(s) tracked in ${baselineSpec.relativePath}.`);
   if(resolvedTotal>0){
    io.stdout(`Baseline note: ${resolvedTotal} tracked baseline finding(s) no longer occur; tighten ${baselineSpec.relativePath} when ready.`);
   }
  }else{
   io.stdout('UI ownership check passed: no matches for the configured TSX/CSS boundary rules.');
  }
  io.stdout(`Coverage: ${COVERAGE_TEXT}`);
  io.stdout(`Limits: ${LIMITS_TEXT}`);
 }

 return {exitCode,report};
}

function isDirectExecution(){
 if(!process.argv[1])return false;
 const selfPath=fileURLToPath(import.meta.url);
 try{return realpathSync(process.argv[1])===realpathSync(selfPath);}
 catch{return path.resolve(process.argv[1])===path.resolve(selfPath);}
}

if(isDirectExecution()){
 const {exitCode}=await runCli(process.argv.slice(2));
 if(exitCode!==0)process.exitCode=exitCode;
}
