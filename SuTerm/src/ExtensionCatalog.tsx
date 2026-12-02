import { useRef, useState, useSyncExternalStore } from "react";
import { Badge, Button, Checkbox, Collapsible, Dialog, Notice, TextField } from "@sukit/primitives";
import type { CommandRepositoryStore } from "./command-storage";
import { extensionCatalog, extensionEntries, extensionFileLimit, installedLocalExtensions, installExtension,
  parseLocalExtension, removeBundledExtension, type ExtensionPack } from "./extension-catalog";
import "./extension-catalog.css";

const example = JSON.stringify({ version: 1, id: "system", name: "系统指令", description: "示例扩展", commands: [
  { id: "memory", name: "内存用量", description: "查看可用内存。", template: "free -h" },
] }, null, 2);

function CommandPreview({ pack }: { pack: ExtensionPack }) {
  return <ul className="extension-command-list" aria-label={`${pack.name} 命令`}>
    {pack.commands.map(command => <li key={command.id}>
      <strong>{command.name}</strong>
      {command.description && <p>{command.description}</p>}
      <pre dir="ltr">{command.template}</pre>
      {!!command.parameters?.length && <ul aria-label={`${command.name} 参数`}>
        {command.parameters.map(parameter => <li key={parameter.name}>
          <p>{parameter.label} · {parameter.kind === "secret" ? "敏感参数" : parameter.kind === "choice" ? "选项" : "文本"} · {parameter.required ? "必填" : "选填"}</p>
          {!!parameter.choices?.length && <p>可选值 {parameter.choices.join("、")}</p>}
          {parameter.defaultValue !== undefined && <p>默认值 <code dir="ltr">{parameter.defaultValue}</code></p>}
        </li>)}
      </ul>}
    </li>)}
  </ul>;
}

export default function ExtensionCatalog({ repository, activationKey, onClose, onOpenCommands }: {
  repository: CommandRepositoryStore;
  activationKey?: string | number;
  onClose(): void;
  onOpenCommands?(): void;
}) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const [installedOnly, setInstalledOnly] = useState(false);
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState<{ tone: "positive" | "danger"; text: string }>();
  const [preview, setPreview] = useState<{ file: string; pack: ExtensionPack }>();
  const fileGeneration = useRef(0);
  const saving = useRef(false);
  const installedLocal = installedLocalExtensions(saved.commands);
  const catalog = extensionCatalog.map(pack => ({ pack, entries: extensionEntries(pack, saved.commands) }));

  async function update(pack: ExtensionPack, kind: "install" | "remove") {
    if (saving.current) return;
    saving.current = true;
    setPending(`${pack.source}:${pack.id}`);
    setMessage(undefined);
    try {
      const current = repository.getSnapshot();
      if (current.status !== "ready") throw new Error(current.message);
      const commands = kind === "install" ? installExtension(pack, current.commands) : removeBundledExtension(pack, current.commands);
      const count = Math.abs(current.commands.length - commands.length);
      if (count) {
        const result = await repository.save(commands, current.raw);
        if (!result.ok) throw new Error(result.message);
      }
      setMessage({ tone: "positive", text: count
        ? `${pack.name} · 已${kind === "install" ? "安装" : "移除"} ${count} 条命令。`
        : `${pack.name} · 命令库已是当前状态。` });
      if (pack.source === "local") setPreview(undefined);
    } catch (error) { setMessage({ tone: "danger", text: error instanceof Error ? error.message : String(error) }); }
    finally { saving.current = false; setPending(""); }
  }

  async function read(file?: File) {
    const generation = ++fileGeneration.current;
    setPreview(undefined);
    setMessage(undefined);
    if (!file) return;
    try {
      if (file.size > extensionFileLimit) throw new Error("扩展文件不能超过 128 KiB。");
      const pack = parseLocalExtension(await file.text());
      if (fileGeneration.current === generation) setPreview({ file: file.name.replace(/[\p{Bidi_Control}\u206a-\u206f\x00-\x1f\x7f-\x9f]/gu, "�"), pack });
    } catch (error) {
      if (fileGeneration.current === generation) setMessage({ tone: "danger", text: error instanceof Error ? error.message : String(error) });
    }
  }

  function close(openCommands = false) {
    if (saving.current) return;
    fileGeneration.current++;
    if (openCommands && onOpenCommands) onOpenCommands();
    else onClose();
  }

  const visible = catalog.filter(({ entries }) => !installedOnly || entries.installed > 0);
  const previewEntries = preview && extensionEntries(preview.pack, saved.commands);
  const disabled = !!pending || saved.status !== "ready";
  return <Dialog open activationKey={activationKey} modal={false} draggable onOpenChange={open => { if (!open) close(); }} title="扩展市场" size="wide" dismissOnOutsidePointer={false}
    description="安装常用命令包，在命令库预览和使用。适用的单行指令也会出现在命令编辑器的建议中。"
    footer={<><Button variant="secondary" disabled={!!pending} onClick={() => close()}>关闭</Button>
      {onOpenCommands && <Button disabled={!!pending} onClick={() => close(true)}>打开命令库</Button>}</>}>
    <div className="extension-catalog">
      {saved.message && <Notice tone="warning">{saved.message}</Notice>}
      {message && <div role="status"><Notice tone={message.tone}>{message.text}</Notice></div>}
      <div className="extension-toolbar">
        <Checkbox label="仅显示已安装" checked={installedOnly} onCheckedChange={value => setInstalledOnly(value === true)} />
        <Button size="sm" variant="ghost" disabled={!!pending} onClick={() => { repository.reload(); setMessage(undefined); }}>重新读取命令库</Button>
      </div>
      {!!visible.length && <div className="extension-grid" role="region" aria-label="内置命令扩展">
        {visible.map(({ pack, entries }) => {
          const complete = entries.installed === pack.commands.length;
          const label = complete ? "已安装" : entries.installed ? `已安装 ${entries.installed}/${pack.commands.length}` : "可安装";
          return <section className="extension-card" key={pack.id} aria-label={pack.name}>
            <header><h3>{pack.name}</h3><Badge tone={complete ? "positive" : "neutral"}>{label}</Badge></header>
            <p>{pack.description}</p>
            {entries.modified > 0 && <p className="extension-muted">已自定义 {entries.modified} 条。移除扩展时保留这些命令。</p>}
            <Collapsible title={`预览 ${pack.commands.length} 条命令`}><CommandPreview pack={pack} /></Collapsible>
            <div className="extension-toolbar">
              {!complete && <Button size="sm" disabled={disabled} onClick={() => void update(pack, "install")}>
                {entries.installed ? "补装缺少的命令" : "安装"}</Button>}
              {!!entries.originalIds.size && <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void update(pack, "remove")}>移除原始命令</Button>}
            </div>
          </section>;
        })}
      </div>}
      {installedOnly && !visible.length && !installedLocal.length && <p className="extension-muted">尚未安装扩展。</p>}
      {!!installedLocal.length && <section className="extension-local-list" aria-label="已导入的本地扩展">
        <h3>本地扩展</h3>
        <ul>{installedLocal.map(pack => <li key={pack.id}><strong>{pack.name}</strong><span>{pack.count} 条命令</span></li>)}</ul>
        <p className="extension-muted">可在命令库编辑或移除本地扩展中的指令。</p>
      </section>}
      {!installedOnly && <Collapsible title="导入本地 JSON 扩展">
        <div className="extension-import">
          <TextField label="扩展 JSON 文件" type="file" accept=".json,application/json" disabled={!!pending} onChange={event => {
            const file = event.target.files?.[0]; event.target.value = ""; void read(file);
          }} />
          {preview && <section aria-label="本地扩展预览" className="extension-import-preview">
            <h3>{preview.pack.name}</h3>
            <p>{preview.file} · {preview.pack.commands.length} 条命令</p>
            {preview.pack.description && <p>{preview.pack.description}</p>}
            <Notice tone="warning">核对下方指令后导入你信任的文件。指令会保存到本机命令库，由你在终端中发起执行。</Notice>
            <CommandPreview pack={preview.pack} />
            {previewEntries && previewEntries.installed > 0 && <p className="extension-muted">已有 {previewEntries.installed} 条同包命令，导入时保留。</p>}
            <div className="extension-toolbar">
              <Button size="sm" disabled={disabled || !previewEntries?.available.length} onClick={() => void update(preview.pack, "install")}>导入预览中的命令</Button>
              <Button size="sm" variant="ghost" disabled={!!pending} onClick={() => { fileGeneration.current++; setPreview(undefined); }}>清除预览</Button>
            </div>
          </section>}
          <Collapsible title="JSON 格式示例"><pre className="extension-example" dir="ltr">{example}</pre></Collapsible>
        </div>
      </Collapsible>}
    </div>
  </Dialog>;
}
