import { commandRepositoryLimit, isSavedCommand, prepareCommand, type CommandParameter, type SavedCommand } from "./command-storage.ts";

export interface ExtensionCommand {
  id: string;
  name: string;
  description: string;
  template: string;
  parameters?: CommandParameter[];
}

export interface ExtensionPack {
  id: string;
  name: string;
  description: string;
  source: "builtin" | "local";
  commands: readonly ExtensionCommand[];
}

export const extensionFileLimit = 128 * 1024;
const slug = /^[a-z0-9][a-z0-9-]{0,31}$/u;
const installedId = /^extension:(builtin|local):([a-z0-9][a-z0-9-]{0,31}):([a-z0-9][a-z0-9-]{0,31}):[0-9a-f-]{36}$/u;

export const extensionCatalog: readonly ExtensionPack[] = [
  { id: "linux", name: "Linux 诊断", source: "builtin", description: "查看服务器的内存、磁盘、监听端口和失败服务。", commands: [
    { id: "memory", name: "内存用量", description: "查看可用内存和交换空间。", template: "free -h" },
    { id: "disk", name: "文件系统空间", description: "按易读单位显示文件系统用量。", template: "df -h" },
    { id: "listeners", name: "TCP 监听端口", description: "列出当前主机正在监听的 TCP 端口。", template: "ss -lnt" },
    { id: "units", name: "失败的系统服务", description: "在 systemd 主机上列出失败的单元。", template: "systemctl --failed --no-pager" },
  ] },
  { id: "docker", name: "Docker 巡检", source: "builtin", description: "在有 Docker 访问权限的终端检查容器、镜像和存储。", commands: [
    { id: "containers", name: "所有容器", description: "显示运行中和已退出的容器及其状态。", template: "docker ps -a" },
    { id: "images", name: "本地镜像", description: "列出镜像、标签和大小。", template: "docker image ls" },
    { id: "stats", name: "容器资源快照", description: "采样一次运行中容器的 CPU 和内存。", template: "docker stats --no-stream" },
    { id: "storage", name: "Docker 存储用量", description: "查看镜像、容器、卷和构建缓存的空间。", template: "docker system df" },
  ] },
  { id: "git", name: "Git 仓库检查", source: "builtin", description: "在当前仓库查看分支、工作区改动和提交记录。", commands: [
    { id: "status", name: "工作区状态", description: "以紧凑格式查看分支及文件状态。", template: "git --no-optional-locks status --short --branch" },
    { id: "recent", name: "最近 12 个提交", description: "每行显示一个提交摘要。", template: "git --no-pager log --oneline --max-count=12" },
    { id: "diff", name: "未暂存改动统计", description: "按文件显示增删行数。", template: "git --no-pager diff --stat --no-ext-diff --no-textconv" },
    { id: "branches", name: "本地分支", description: "列出本地分支并标记当前分支。", template: "git --no-pager branch --no-color --no-column --list" },
  ] },
];

function asSavedCommand(pack: ExtensionPack, definition: ExtensionCommand, id: string): SavedCommand {
  return { id, name: definition.name, group: pack.name, description: definition.description, template: definition.template,
    pinned: false, hostIds: [], hostGroups: [], parameters: structuredClone(definition.parameters ?? []) };
}

function commandFields(command: SavedCommand): string {
  return JSON.stringify([command.name, command.group, command.description, command.template, command.pinned,
    command.hostIds, command.hostGroups, command.parameters.map(parameter => [parameter.name, parameter.label, parameter.kind,
      parameter.required, parameter.choices, parameter.defaultValue])]);
}

export function extensionEntries(pack: ExtensionPack, commands: readonly SavedCommand[]) {
  const definitions = new Map(pack.commands.map(command => [command.id, command]));
  const present = new Set<string>();
  const originalIds = new Set<string>();
  let modified = 0;
  for (const item of commands) {
    const id = installedId.exec(item.id);
    if (!id || id[1] !== pack.source || id[2] !== pack.id) continue;
    const definition = definitions.get(id[3]);
    if (!definition) continue;
    present.add(definition.id);
    if (commandFields(item) === commandFields(asSavedCommand(pack, definition, item.id))) originalIds.add(item.id);
    else modified++;
  }
  return { installed: present.size, originalIds, modified, available: pack.commands.filter(command => !present.has(command.id)) };
}

export function installExtension(pack: ExtensionPack, current: readonly SavedCommand[]): SavedCommand[] {
  const { available } = extensionEntries(pack, current);
  if (current.length + available.length > commandRepositoryLimit) throw new Error("命令库最多保存 2,000 条命令，请先释放空间。");
  // Reinstall allocates fresh identities so an earlier trigger cannot regain its old target.
  return [...current, ...available.map(command => asSavedCommand(pack, command,
    `extension:${pack.source}:${pack.id}:${command.id}:${crypto.randomUUID()}`))];
}

export function removeBundledExtension(pack: ExtensionPack, current: readonly SavedCommand[]): SavedCommand[] {
  if (pack.source !== "builtin") throw new Error("本地导入的命令可在命令库中管理。");
  const { originalIds } = extensionEntries(pack, current);
  return current.filter(command => !originalIds.has(command.id));
}

export function installedLocalExtensions(commands: readonly SavedCommand[]) {
  const installed = new Map<string, { id: string; name: string; count: number }>();
  for (const command of commands) {
    const id = installedId.exec(command.id);
    if (id?.[1] !== "local") continue;
    const pack = installed.get(id[2]);
    if (pack) pack.count++;
    else installed.set(id[2], { id: id[2], name: command.group || id[2], count: 1 });
  }
  return [...installed.values()];
}

function textField(value: unknown, max: number, multiline = false): value is string {
  return typeof value === "string" && value.length <= max
    && !/[\p{Bidi_Control}\u206a-\u206f]/u.test(value)
    && !(multiline ? /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u : /[\x00-\x1f\x7f-\x9f]/u).test(value);
}

export function parseLocalExtension(raw: string): ExtensionPack {
  if (raw.length > extensionFileLimit || new TextEncoder().encode(raw).length > extensionFileLimit) throw new Error("扩展文件不能超过 128 KiB。");
  const invalid = () => new Error("扩展 JSON 无效。请核对版本、包 ID、命令字段和模板参数。");
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw invalid(); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw invalid();
  const input = data as Record<string, unknown>;
  if (!Object.keys(input).every(key => ["version", "id", "name", "description", "commands"].includes(key)) || input.version !== 1
    || typeof input.id !== "string" || !slug.test(input.id) || !textField(input.name, 64) || !input.name.trim() || !textField(input.description, 256)
    || !Array.isArray(input.commands) || input.commands.length < 1 || input.commands.length > 24) throw invalid();
  const pack: ExtensionPack = { id: input.id, name: input.name.trim(), description: input.description, source: "local", commands: [] };
  const commands: ExtensionCommand[] = [];
  const ids = new Set<string>();
  for (const item of input.commands) {
    if (!item || typeof item !== "object" || Array.isArray(item) || !Object.keys(item).every(key => ["id", "name", "description", "template", "parameters"].includes(key))
      || typeof item.id !== "string" || !slug.test(item.id) || ids.has(item.id) || !textField(item.name, 64) || !item.name.trim()
      || !textField(item.description, 256) || !textField(item.template, 8192, true)
      || Object.hasOwn(item, "parameters") && (!Array.isArray(item.parameters) || item.parameters.length > 16)) throw invalid();
    const definition: ExtensionCommand = { id: item.id, name: item.name.trim(), description: item.description, template: item.template, parameters: item.parameters };
    const command = asSavedCommand(pack, definition, definition.id);
    if (!isSavedCommand(command) || command.parameters.some(parameter => !textField(parameter.label, 128)
      || parameter.defaultValue !== undefined && !textField(parameter.defaultValue, 512)
      || parameter.choices?.some(choice => !textField(choice, 128)))) throw invalid();
    try {
      const example = Object.fromEntries(command.parameters.map(parameter => [parameter.name, parameter.choices?.[0] ?? "value"]));
      prepareCommand(command, example, "bash");
    } catch { throw invalid(); }
    commands.push(definition);
    ids.add(definition.id);
  }
  return { ...pack, commands };
}
