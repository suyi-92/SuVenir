import type { ShellKind } from "./shell-integration.ts";

export interface RemoteShellResult { stdout: string; stderr: string; exitCode: number | null }
export type RemoteShellExecute = (script: string, shell: "posix" | "powershell") => Promise<RemoteShellResult>;
export type ShellFileEncoding = "utf-8" | "utf-16le" | "utf-16be";
export interface ShellInstallRead { files: Record<string, string | null>; encodings: Record<string, ShellFileEncoding> }
export interface ShellInstallFile { path: string; original: string | null; replacement: string | null; encoding?: ShellFileEncoding }
export interface ShellInstallationPlan { shell: ShellKind; action: "install" | "uninstall"; files: ShellInstallFile[]; version: 1 }
export const shellInstallBegin = "# >>> SuTerm shell integration v1 >>>";
export const shellInstallEnd = "# <<< SuTerm shell integration v1 <<<";

/** Only a complete owned block may be replaced. Bytes outside it are retained. */
export function updateShellProfile(original: string, loader: string | null): string {
  const begins = [...original.matchAll(/^# >>> SuTerm shell integration v[^\r\n]*>>>\r?$/gmu)];
  const ends = [...original.matchAll(/^# <<< SuTerm shell integration v[^\r\n]*<<<\r?$/gmu)];
  if (begins.length !== ends.length || begins.length > 1 || begins.length && begins[0].index >= ends[0].index) throw new Error("Shell 配置中的 SuTerm 标记冲突，请先核对原配置。");
  if ((original.includes("# >>> SuTerm shell integration") || original.includes("# <<< SuTerm shell integration")) && !begins.length) throw new Error("Shell 配置中的 SuTerm 标记格式不完整。");
  if (begins.length && (!begins[0][0].includes(" v1 >>>") || !ends[0][0].includes(" v1 <<<"))) throw new Error("Shell 配置来自另一版本，请使用对应版本处理。");
  const newline = original.includes("\r\n") ? "\r\n" : "\n";
  const separatorMarker = "# SuTerm inserted separator";
  const createdMarker = "# SuTerm created profile";
  const createdProfile = !!begins.length && original.slice(begins[0].index, ends[0].index).split(/\r?\n/u).includes(createdMarker);
  const insertedSeparator = begins.length ? original.slice(begins[0].index, ends[0].index).split(/\r?\n/u)[1] === separatorMarker
    : !!original && !original.endsWith("\n");
  const block = loader === null ? "" : `${insertedSeparator ? newline : ""}${shellInstallBegin}${newline}${insertedSeparator ? separatorMarker + newline : ""}${createdProfile ? createdMarker + newline : ""}${loader}${newline}${shellInstallEnd}${newline}`;
  if (begins.length) {
    let end = ends[0].index! + ends[0][0].length;
    if (original.slice(end, end + 2) === "\r\n") end += 2;
    else if (original[end] === "\n") end++;
    const start = begins[0].index! - (insertedSeparator ? newline.length : 0);
    if (start < 0 || insertedSeparator && original.slice(start, begins[0].index) !== newline) throw new Error("Shell 配置中的 SuTerm 分隔标记冲突。");
    return original.slice(0, start) + block + original.slice(end);
  }
  if (loader === null) return original;
  return original + block;
}

export function shellProfilePaths(shell: ShellKind): string[] {
  if (shell === "bash") return [".bashrc", ".bash_profile"];
  if (shell === "zsh") return [".zshrc"];
  if (shell === "fish") return [".config/fish/config.fish"];
  if (shell === "nushell") return [".config/nushell/config.nu"];
  return ["Documents/PowerShell/Microsoft.PowerShell_profile.ps1"];
}
function encoded(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  return btoa(binary);
}
function hookPath(shell: ShellKind): string {
  return `.local/share/suterm/shell-v1/${shell}.${shell === "powershell" ? "ps1" : shell === "nushell" ? "nu" : shell === "fish" ? "fish" : "sh"}`;
}
function hookChecksum(source: string): string {
  let checksum = 2_166_136_261;
  for (const byte of new TextEncoder().encode(source)) checksum = Math.imul(checksum ^ byte, 16_777_619) >>> 0;
  return checksum.toString(16).padStart(8, "0");
}
export function buildShellInstallPlan(shell: ShellKind, action: "install" | "uninstall", source: Readonly<Record<string, string | null>> | ShellInstallRead, script: string): ShellInstallationPlan {
  const parsed = typeof source.files === "object" && source.files !== null && typeof source.encodings === "object" && source.encodings !== null
    ? source as ShellInstallRead : { files: source as Readonly<Record<string, string | null>>, encodings: {} as Record<string, ShellFileEncoding> };
  const files = parsed.files;
  const hook = hookPath(shell);
  const profiles = Object.keys(files).filter(path => path !== hook);
  if (!profiles.length || !(hook in files)) throw new Error("远端 Shell 配置路径尚未解析。");
  const loader = shell === "powershell" ? `. (Join-Path $HOME '${hook}')`
    : shell === "nushell" ? `source ~/${hook}`
      : shell === "fish" ? `test -f "$HOME/${hook}"; and source "$HOME/${hook}"`
        : `[ ! -f "$HOME/${hook}" ] || . "$HOME/${hook}"`;
  const originalHook = files[hook];
  if (originalHook !== null && !originalHook.startsWith("# SuTerm owned shell integration v1\n")) throw new Error("远端 hook 文件属于其他来源，安装已停止。");
  if (originalHook !== null) {
    const match = originalHook.match(/^# SuTerm owned shell integration v1\n# SuTerm content fnv1a=([a-f0-9]{8})\n/u);
    if (!match || hookChecksum(originalHook.slice(match[0].length)) !== match[1]) throw new Error("远端 SuTerm hook 已被修改或缺少完整性标记，请保留当前原文并核对后操作。");
  }
  return { shell, action, version: 1, files: [
    { path: hook, original: originalHook, replacement: action === "install" ? `# SuTerm owned shell integration v1\n# SuTerm content fnv1a=${hookChecksum(script)}\n${script}` : null },
    ...profiles.map(path => {
      const original = files[path];
      let replacement: string | null = updateShellProfile(original ?? "", action === "install" ? loader : null);
      if (action === "install" && original === null) replacement = replacement.replace(`${shellInstallBegin}\n`, `${shellInstallBegin}\n# SuTerm created profile\n`);
      const owned = original?.split(shellInstallBegin)[1]?.split(shellInstallEnd)[0] ?? "";
      if (action === "uninstall" && (original === null || replacement === "" && /(?:^|\r?\n)# SuTerm created profile(?:\r?\n|$)/u.test(owned))) replacement = null;
      return { path, original, replacement, encoding: parsed.encodings[path] ?? "utf-8" };
    }),
  ] };
}

export function shellInstallReadCommand(shell: ShellKind): string {
  const specification = encoded(JSON.stringify({ shell, paths: [...shellProfilePaths(shell), hookPath(shell)] }));
  if (shell === "powershell") return `$ErrorActionPreference='Stop'
${powerShellPathGuard}
$spec=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${specification}'))|ConvertFrom-Json
$files=@{}
foreach($p in $spec.paths){
 $full=Join-Path $HOME $p
 if($p -like 'Documents/*'){$full=$PROFILE.CurrentUserAllHosts}
 $full=[IO.Path]::GetFullPath($full); Assert-SuTermPath $full
 $p=$full.Substring(([IO.Path]::GetFullPath($HOME).TrimEnd([char[]]'\\/')).Length+1).Replace([char]92,[char]47)
 if(Test-Path -LiteralPath $full){
  if((Get-Item -LiteralPath $full).Length -gt 1048576){throw 'Shell profile exceeds limit'}
  $files[$p]=[Convert]::ToBase64String([IO.File]::ReadAllBytes($full))
 }else{$files[$p]=$null}
}
@{version=1;files=$files}|ConvertTo-Json -Compress`;
  return `python3 -c '${pythonReadHelper}' '${specification}'`;
}
const pythonReadHelper = `import os,sys,json,base64,pathlib
spec=json.loads(base64.b64decode(sys.argv[1])); home=pathlib.Path.home(); files={}
paths=spec["paths"]
if spec["shell"]=="bash":
 login=next((p for p in [".bash_profile",".bash_login",".profile"] if (home/p).exists()),".bash_profile"); paths=[".bashrc",login,paths[-1]]
if spec["shell"]=="zsh" and os.environ.get("ZDOTDIR"):
 dot=pathlib.Path(os.environ["ZDOTDIR"]).absolute(); paths=[str((dot/".zshrc").relative_to(home)),paths[-1]]
if spec["shell"] in ["fish","nushell"] and os.environ.get("XDG_CONFIG_HOME"):
 config=pathlib.Path(os.environ["XDG_CONFIG_HOME"]).absolute(); paths=[str((config/("fish/config.fish" if spec["shell"]=="fish" else "nushell/config.nu")).relative_to(home)),paths[-1]]
for rel in paths:
 p=home/rel
 if p.is_symlink(): raise Exception("Shell profile is a link")
 if p.exists() and p.stat().st_size>1048576: raise Exception("Shell profile exceeds limit")
 files[rel]=base64.b64encode(p.read_bytes()).decode() if p.exists() else None
print(json.dumps({"version":1,"files":files}))`;

export function parseShellInstallRead(output: string): ShellInstallRead {
  const document = JSON.parse(output);
  if (document?.version !== 1 || !document.files || typeof document.files !== "object" || Array.isArray(document.files)
    || Object.keys(document.files).length > 8) throw new Error("远端 Shell 配置响应无效。");
  const files: Record<string, string | null> = {};
  const encodings: Record<string, ShellFileEncoding> = {};
  for (const [path, bytes] of Object.entries(document.files)) {
    if (!safeRelativePath(path) || bytes !== null && (typeof bytes !== "string" || bytes.length > 1_500_000)) throw new Error("远端 Shell 配置超限或路径无效。");
    if (bytes === null) { files[path] = null; encodings[path] = "utf-8"; continue; }
    const original = Uint8Array.from(atob(bytes as string), character => character.charCodeAt(0));
    const encoding = original[0] === 255 && original[1] === 254 ? "utf-16le" : original[0] === 254 && original[1] === 255 ? "utf-16be" : "utf-8";
    files[path] = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(original); encodings[path] = encoding;
  }
  return { files, encodings };
}
function safeRelativePath(path: string): boolean {
  return !!path && path.length < 4_096 && !/^[\\/]|^[A-Za-z]:|[\0\r\n]/u.test(path)
    && !path.split(/[\\/]/u).some(part => part === ".." || part === "");
}

export function shellInstallApplyCommand(plan: ShellInstallationPlan): string {
  if (plan.files.some(file => !safeRelativePath(file.path)) || plan.files.length > 8) throw new Error("安装计划路径无效。");
  const specification = encoded(JSON.stringify({ version: 1, files: plan.files.map(file => ({ path: file.path,
    original: file.original === null ? null : encodeShellFile(file.original, file.encoding), replacement: file.replacement === null ? null : encodeShellFile(file.replacement, file.encoding) })) }));
  if (plan.shell === "powershell") return powerShellApplyHelper(specification);
  return `python3 -c '${pythonApplyHelper}' '${specification}'`;
}
function encodeShellFile(source: string, encoding: ShellFileEncoding = "utf-8"): string {
  if (encoding === "utf-8") return encoded(source);
  let bytes = "";
  for (let index = 0; index < source.length; index++) {
    const code = source.charCodeAt(index);
    bytes += encoding === "utf-16le" ? String.fromCharCode(code & 255, code >>> 8) : String.fromCharCode(code >>> 8, code & 255);
  }
  return btoa(bytes);
}
const pythonApplyHelper = `import os,sys,json,base64,pathlib,tempfile,time
spec=json.loads(base64.b64decode(sys.argv[1])); home=pathlib.Path.home().resolve(); root=home/".local/share/suterm"
if os.path.commonpath([str(root.resolve()),str(home)])!=str(home): raise Exception("Shell installation root is outside home")
root.mkdir(parents=True,exist_ok=True); lock=root/"shell-install.lock"
try: lock.mkdir(mode=448)
except FileExistsError: raise Exception("Shell installation is locked; inspect the existing operation before retrying")
changed=[]
try:
 files=spec["files"]
 for f in files:
  p=home/f["path"]
  if p.is_symlink() or os.path.commonpath([str(p.resolve()),str(home)])!=str(home): raise Exception("Shell path is a link or outside home")
  current=p.read_bytes() if p.exists() else None; expected=base64.b64decode(f["original"]) if f["original"] is not None else None
  if current!=expected: raise Exception("Shell profile changed; reload before installing")
 backup=root/("shell-backup-"+str(time.time_ns())); backup.mkdir(mode=448); manifest=[]
 for index,f in enumerate(files):
  old=base64.b64decode(f["original"]) if f["original"] is not None else None
  if old is not None: (backup/str(index)).write_bytes(old)
  manifest.append({"path":f["path"],"existed":old is not None,"backup":str(index)})
 (backup/"manifest.json").write_text(json.dumps({"version":1,"files":manifest}),encoding="utf-8")
 for f in files:
  p=home/f["path"]; p.parent.mkdir(parents=True,exist_ok=True); new=base64.b64decode(f["replacement"]) if f["replacement"] is not None else None
  if new is None:
   if p.exists(): p.unlink()
  else:
   fd,tmp=tempfile.mkstemp(prefix=".suterm-",dir=p.parent)
   try:
    with os.fdopen(fd,"wb") as out: out.write(new); out.flush(); os.fsync(out.fileno())
    os.chmod(tmp,p.stat().st_mode & 511 if p.exists() else 384); os.replace(tmp,p)
   finally:
    if os.path.exists(tmp): os.unlink(tmp)
  changed.append(f)
 print(json.dumps({"version":1,"backup":str(backup),"files":[f["path"] for f in files]}))
except BaseException:
 for f in reversed(changed):
  p=home/f["path"]
  if f["original"] is None:
   if p.exists(): p.unlink()
  else: p.write_bytes(base64.b64decode(f["original"]))
 raise
finally: lock.rmdir()`;

function powerShellApplyHelper(specification: string): string {
  return `$ErrorActionPreference='Stop'
${powerShellPathGuard}
$spec=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${specification}'))|ConvertFrom-Json
$root=Join-Path $HOME '.local/share/suterm'; Assert-SuTermPath $root; [IO.Directory]::CreateDirectory($root)|Out-Null
$lockPath=Join-Path $root 'shell-install.lock'; $lock=$null; $changed=@(); $backup=Join-Path $root ('shell-backup-'+[Guid]::NewGuid().ToString('N'))
try {
 $lock=[IO.File]::Open($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 foreach($f in $spec.files){$p=[IO.Path]::GetFullPath((Join-Path $HOME $f.path)); Assert-SuTermPath $p; if(Test-Path -LiteralPath $p){$actual=[Convert]::ToBase64String([IO.File]::ReadAllBytes($p))}else{$actual=$null}; if($actual -cne $f.original){throw 'Shell profile changed; reload before installing'}}
 [IO.Directory]::CreateDirectory($backup)|Out-Null; $i=0
 foreach($f in $spec.files){if($null -ne $f.original){[IO.File]::WriteAllBytes((Join-Path $backup "$i"),[Convert]::FromBase64String($f.original))}; $i++}
 $spec|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $backup 'manifest.json') -Encoding utf8
 foreach($f in $spec.files){$p=Join-Path $HOME $f.path; [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($p))|Out-Null; if($null -eq $f.replacement){if(Test-Path -LiteralPath $p){[IO.File]::Delete($p)}}else{$tmp=$p+'.suterm-'+[Guid]::NewGuid().ToString('N'); [IO.File]::WriteAllBytes($tmp,[Convert]::FromBase64String($f.replacement)); if([IO.File]::Exists($p)){[IO.File]::Replace($tmp,$p,[NullString]::Value)}else{[IO.File]::Move($tmp,$p)}}; $changed+=,$f}
 @{version=1;backup=$backup;files=@($spec.files.path)}|ConvertTo-Json -Compress
} catch { foreach($f in $changed){$p=Join-Path $HOME $f.path; if($null -eq $f.original){[IO.File]::Delete($p)}else{[IO.File]::WriteAllBytes($p,[Convert]::FromBase64String($f.original))}}; throw } finally {if($tmp -and [IO.File]::Exists($tmp)){[IO.File]::Delete($tmp)}; if($null -ne $lock){$lock.Dispose(); [IO.File]::Delete($lockPath)}}`;
}

const powerShellPathGuard = `function Assert-SuTermPath([string]$Full){
 $base=[IO.Path]::GetFullPath($HOME).TrimEnd([char[]]'\\/')
 $comparison=[StringComparison]::Ordinal
 if($env:OS -eq 'Windows_NT'){$comparison=[StringComparison]::OrdinalIgnoreCase}
 if(!$Full.StartsWith($base+[IO.Path]::DirectorySeparatorChar,$comparison)){throw 'Shell path outside home'}
 $node=$Full
 while($node -and $node.Length -gt $base.Length){
  if(Test-Path -LiteralPath $node){if((Get-Item -LiteralPath $node -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Shell path contains a link'}}
  $node=[IO.Path]::GetDirectoryName($node)
 }
}`;

export async function applyShellInstallation(shell: ShellKind, action: "install" | "uninstall", script: string, execute: RemoteShellExecute): Promise<{ backup: string; files: string[] }> {
  const mode = shell === "powershell" ? "powershell" : "posix";
  const read = await execute(shellInstallReadCommand(shell), mode);
  if (read.exitCode !== 0) throw new Error(`读取远端 Shell 配置失败。${read.stderr.slice(0, 2_048)}`);
  const plan = buildShellInstallPlan(shell, action, parseShellInstallRead(read.stdout), script);
  const applied = await execute(shellInstallApplyCommand(plan), mode);
  if (applied.exitCode !== 0) throw new Error(`Shell 安装操作失败，请核对远端配置与备份。${applied.stderr.slice(0, 2_048)}`);
  const result = JSON.parse(applied.stdout);
  if (result?.version !== 1 || typeof result.backup !== "string" || !Array.isArray(result.files)) throw new Error("远端已完成操作，回执格式异常，请核对备份与配置。");
  return { backup: result.backup, files: result.files };
}
