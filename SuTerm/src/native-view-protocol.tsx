import { Fragment, isValidElement, useState, type ReactNode } from "react";
import {
  ActionButton, Badge, Button, Checkbox, Collapsible, Combobox, DropdownMenu, IconButton,
  Notice, Progress, SearchField, SelectField, SettingRow, TextField, TextArea, Tabs, ThemePicker, Toggle, Tooltip,
} from "@sukit/primitives";
import { Command, Server, Terminal } from "lucide-react";
import { TerminalRecordingPlayer } from "./TerminalRecordingPlayer";
import { NativeSecretField } from "./NativeSecretField";
import { SettingsCenter } from "./SettingsCenter";
import { ShellCommandCard, ShellCommandEditorDialog, ShellCommandFillButton, ShellCommandLibrary, ShellCommandList } from "./ShellCommandLibrary";
import { SftpDirectoryTable } from "./SftpDirectoryTable";
import { SftpTextEditor } from "./SftpTextEditor";
import { editorNewlineEditsValid } from "./sftp-editor-model";
import { SuTermTooltip, SuTermTooltipMenu } from "./SuTermTooltip";

/** The wire vocabulary contains shared UI and registered pure display
 * components. Their operations use opaque capabilities and closed argument data. */
export const nativeViewComponents = {
  ActionButton, Badge, Button, Checkbox, Collapsible, Combobox, DropdownMenu, IconButton,
  Notice, Progress, SearchField, SelectField, SettingRow, TextField, TextArea, Tabs, ThemePicker, Toggle, Tooltip, Command, Server, Terminal,
  TerminalRecordingPlayer, NativeSecretField, SettingsCenter, NativeAsyncAction, NativeClipboardCopy, NativeDownload, NativeSftpMaintenanceCancel, NativeSftpMaintenanceAction,
  ShellCommandCard, ShellCommandEditorDialog, ShellCommandFillButton, ShellCommandLibrary, ShellCommandList, SftpDirectoryTable, SftpTextEditor,
  SuTermTooltip, SuTermTooltipMenu,
};

export function NativeAsyncAction({ actionId: _id, label, disabled, onExecute }: {
  actionId: string; label: string; disabled?: boolean; onExecute(): Promise<unknown>;
}) {
  return <Button disabled={disabled} onClick={() => onExecute()}>{label}</Button>;
}

export interface NativeClipboardCopyProps { text: string; label?: string }
export interface NativeDownloadProps { text: string; fileName: string; label?: string; iconOnly?: boolean }

export function NativeSftpMaintenanceCancel({ onCancel }: { onCancel(): unknown }) {
  return <Button type="button" variant="secondary" onClick={() => onCancel()}>取消后续维护操作</Button>;
}

export interface NativeSftpMaintenanceActionProps {
  action: "planMirror" | "execute";
  jobId: string;
  planId?: string;
  disabled: boolean;
  onExecute(): Promise<void>;
}

export function NativeSftpMaintenanceAction({ action, disabled, onExecute }: NativeSftpMaintenanceActionProps) {
  return <Button type="button" size={action === "planMirror" ? "sm" : undefined} variant={action === "planMirror" ? "secondary" : undefined}
    disabled={disabled} onClick={() => onExecute()}>{action === "planMirror" ? "选择本地根并预览镜像" : "确认执行已预览计划"}</Button>;
}

function NativeLocalAction({ label, action, iconOnly }: { label: string; action(): void | Promise<void>; iconOnly?: boolean }) {
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const execute = () => {
    setPending(true); setFeedback(null);
    try {
      const result = action();
      void Promise.resolve(result).then(() => setFeedback({ ok: true, text: "已完成" }), error => setFeedback({ ok: false, text: String(error) })).finally(() => setPending(false));
    } catch (error) { setFeedback({ ok: false, text: String(error) }); setPending(false); }
  };
  return <div className="native-local-action">
    {iconOnly ? <SuTermTooltip content={label}><IconButton type="button" icon="download" size="sm" variant="ghost" label={label} disabled={pending} onClick={execute} /></SuTermTooltip>
      : <Button type="button" disabled={pending} onClick={execute}>{label}</Button>}
    {feedback && (!iconOnly || !feedback.ok) && <Notice tone={feedback.ok ? "positive" : "danger"}>{feedback.text}</Notice>}
  </div>;
}

/** User-activated browser capabilities must run in the window receiving the
 * click, rather than in the unfocused owner runtime. Text is display data only. */
export function NativeClipboardCopy({ text, label = "复制" }: NativeClipboardCopyProps) {
  return <NativeLocalAction label={label} action={async () => {
    if (typeof text !== "string") throw new Error("复制内容无效。");
    if (!navigator.clipboard?.writeText) throw new Error("当前窗口不能访问剪贴板，请选中内容后复制。");
    await navigator.clipboard.writeText(text);
  }} />;
}

export function NativeDownload({ text, fileName, label = "导出原始存档", iconOnly }: NativeDownloadProps) {
  return <NativeLocalAction label={label} iconOnly={iconOnly} action={() => downloadText(text, fileName)} />;
}

export function downloadText(text: string, fileName: string, mime = "application/json"): void {
  if (typeof text !== "string" || typeof fileName !== "string" || !fileName || /[\\/\0\r\n]/u.test(fileName)) throw new Error("导出内容或文件名无效。");
  const url = URL.createObjectURL(new Blob([text], { type: `${mime};charset=utf-8` }));
  const anchor = document.createElement("a");
  try { anchor.href = url; anchor.download = fileName; document.body.appendChild(anchor); anchor.click(); }
  finally { anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

export interface NativeAuthenticationProps {
  scope?: "shared";
  promptId: string;
  promptText: string;
  onRespond(response: string): unknown;
  onRememberAndRespond?(response: string): unknown;
  onCancel(): unknown;
  submitting?: boolean;
  error?: string;
}

/** A protocol marker. Its response field exists only in the native client. */
export function NativeAuthentication(_props: NativeAuthenticationProps) { return null; }

export type NativeWireValue = null | boolean | number | string | NativeWireValue[] | { [key: string]: NativeWireValue };
export interface NativeWireElement {
  $native: "element";
  type: string;
  key: string | null;
  props: { [key: string]: NativeWireValue };
}
export interface NativeWireHandler { $native: "handler"; id: string; event: string }
export type NativeEventHandler = (...values: unknown[]) => unknown;
export interface NativeViewNodes { tree?: ReactNode; footer?: ReactNode; description?: ReactNode }
export interface NativeEncodedView {
  tree: NativeWireValue;
  footer: NativeWireValue;
  description: NativeWireValue;
  handlers: Map<string, NativeEventHandler>;
}

const components = new Map<unknown, string>([
  ...Object.entries(nativeViewComponents).map(([name, component]) => [component, name] as const),
  [Fragment, "Fragment"], [NativeAuthentication, "NativeAuthentication"],
]);
const htmlTags = new Set(("a abbr address article aside b blockquote br button caption circle code col colgroup datalist dd defs details div dl dt em fieldset figcaption figure footer form g h1 h2 h3 h4 h5 h6 header hr i img input label legend li line main mark nav ol optgroup option p path polygon polyline pre progress rect section select small span strong sub summary sup svg table tbody td text textarea th thead time tr u ul").split(" "));
const eventNames = new Set(["onClick", "onSubmit", "onChange", "onValueChange", "onCheckedChange", "onKeyDown", "onKeyUp", "onBlur", "onFocus", "onToggle", "onSelect", "onOpenChange", "onPointerDown", "onPointerUp", "onRespond", "onRememberAndRespond", "onCancel"]);
const directoryEvents = new Set(["onToggleEntry", "onEnterEntry"]);
const directoryProps = new Set(["entries", "selectedNames", "disabled", "onToggleEntry", "onEnterEntry"]);
const directoryEntryFields = new Set(["name", "kind", "size", "modified", "permissions"]);
const editorEvents = new Set(["onRequestDocument", "onRequestHistory", "onPatch", "onSave", "onClose"]);
const editorMetadataFields = new Set(["docId", "jobId", "version", "hostLabel", "path", "encoding", "bom", "newlines", "dirty", "saving", "restored", "error", "uncertainPath", "permissions"]);
const plainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const forbiddenKeys = new Set(["__proto__", "prototype", "constructor", "dangerouslySetInnerHTML"]);
const displayProps = new Set(("children id name title description label content footer className style role tabIndex hidden inert disabled required readOnly autoFocus autoComplete list placeholder value defaultValue checked defaultChecked type form action icon variant size tone treatment emphasis loading fullWidth hideLabel trailing error options items trigger tooltip side align open delayDuration showModeSwitch compact min max step maxLength minLength inputMode pattern multiple accept rows cols scope colSpan rowSpan wrap spellCheck htmlFor dateTime href target rel download src alt width height viewBox preserveAspectRatio d x y x1 x2 y1 y2 cx cy r rx ry points fill fillRule stroke strokeWidth strokeLinecap strokeLinejoin strokeDasharray strokeDashoffset opacity focusable promptId promptText submitting text fileName").split(" "));
const recordProps = new Set(("id value label content description disabled icon action danger type onSelect items children name").split(" "));
const styleProps = new Set(("display gridTemplateColumns gridTemplateRows gap rowGap columnGap flex flexDirection flexWrap alignItems justifyContent width height minWidth minHeight maxWidth maxHeight overflow overflowX overflowY whiteSpace fontSize fontFamily lineHeight color background backgroundColor borderColor padding paddingInline paddingBlock paddingTop paddingBottom paddingLeft paddingRight margin marginInline marginBlock marginTop marginBottom marginLeft marginRight opacity transform position top left right bottom zIndex pointerEvents userSelect flexBasis flexShrink flexGrow fontWeight textAlign wordBreak overflowWrap").split(" "));
function allowedDisplayProp(key: string) { return key === "start" || displayProps.has(key) || eventNames.has(key) || /^(aria|data)-[a-z0-9-]+$/.test(key); }

function validateHandlerArgs(event: string, values: unknown[], component?: string, inputType?: string) {
  const invalid = () => { throw new Error(`窗口事件参数不符合 ${event} 的约定。`); };
  const single = () => { if (values.length !== 1) invalid(); return values[0]; };
  const narrowEvent = (value: unknown) => plainObject(value) && value.$native === "event" && plainObject(value.target) && typeof value.preventDefault === "function";
  if (component === "ShellCommandList" && event === "onReorder") {
    const [source, target, position] = values;
    const commandId = (id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 256 && !id.includes("\0");
    if (values.length !== 3 || !commandId(source) || !commandId(target) || source === target || position !== "before" && position !== "after") invalid();
    return;
  }
  if (component === "TerminalRecordingPlayer" && event === "onRequestPage") {
    const after = single();
    if (!Number.isSafeInteger(after) || (after as number) < 0) invalid();
    return;
  }
  if ((component === "NativeSftpMaintenanceAction" || component === "NativeAsyncAction") && event === "onExecute") { if (values.length) invalid(); return; }
  if (component === "SftpTextEditor") {
    if (event === "onRequestDocument") { if (values.length) invalid(); return; }
    if (event === "onRequestHistory") { if (typeof single() !== "boolean") invalid(); return; }
    if (event === "onSave" || event === "onClose") {
      if (values.length !== 2 || typeof values[0] !== "string" || !Number.isSafeInteger(values[1]) || Number(values[1]) < 0) invalid();
      return;
    }
    const patch = single();
    if (!plainObject(patch) || Object.keys(patch).some(key => !["docId", "baseVersion", "sequence", "start", "deleteCount", "text", "newlineEdits", "undoOf", "redoOf"].includes(key))
      || typeof patch.docId !== "string" || typeof patch.text !== "string" || patch.text.length > 2 * 1024 * 1024
      || ["baseVersion", "sequence", "start", "deleteCount"].some(key => !Number.isSafeInteger(patch[key]) || Number(patch[key]) < 0)) invalid();
    if (plainObject(patch) && (patch.newlineEdits !== undefined && (!editorNewlineEditsValid(patch.newlineEdits) || patch.undoOf !== undefined || patch.redoOf !== undefined)
      || patch.undoOf !== undefined && patch.redoOf !== undefined
      || ["undoOf", "redoOf"].some(key => patch[key] !== undefined && (!Number.isSafeInteger(patch[key]) || Number(patch[key]) <= 0)))) invalid();
    return;
  }
  if (component === "SftpDirectoryTable" && event === "onToggleEntry") {
    if (values.length !== 2 || typeof values[0] !== "string" || typeof values[1] !== "boolean") invalid();
    return;
  }
  if (component === "SftpDirectoryTable" && event === "onEnterEntry") {
    if (values.length !== 1 || typeof values[0] !== "string") invalid();
    return;
  }
  if (event === "onValueChange") {
    const value = single(); if (typeof value !== "string" && !((component === "Tabs" || component === "Combobox") && value === null)) invalid(); return;
  }
  if (event === "onCheckedChange") {
    const value = single();
    if (typeof value !== "boolean" && !(component === "Checkbox" && value === "indeterminate")) invalid();
    return;
  }
  if (event === "onOpenChange") { if (typeof single() !== "boolean") invalid(); return; }
  if (event === "onRespond" || event === "onRememberAndRespond") {
    const value = single();
    if (typeof value !== "string" || new TextEncoder().encode(value).length > 1023 || /[\0\r\n]/u.test(value)) invalid();
    return;
  }
  if (event === "onCancel") { if (values.length) invalid(); return; }
  if (event === "onChange") {
    const value = single(); if (!narrowEvent(value)) invalid();
    const target = (value as { target: Record<string, unknown> }).target;
    if (component === "TextField" || component === "SearchField" || component === "TextArea" || component === "textarea" || component === "select" || component === "input" && inputType !== "checkbox" && inputType !== "radio") {
      if (typeof target.value !== "string") invalid();
    } else if (component === "input" && (inputType === "checkbox" || inputType === "radio")) {
      if (typeof target.checked !== "boolean") invalid();
    } else if (typeof target.value !== "string" && typeof target.checked !== "boolean") invalid();
    return;
  }
  if (event === "onClick" || event === "onSubmit" || event === "onSelect") { if (values.length > 1 || values.length === 1 && !narrowEvent(values[0])) invalid(); return; }
  const value = single();
  if (!narrowEvent(value)) invalid();
  if ((event === "onKeyDown" || event === "onKeyUp") && typeof (value as { key?: unknown }).key !== "string") invalid();
}

function visibleLabel(value: unknown, depth = 0): string {
  if (depth > 8 || value == null || typeof value === "boolean") return "";
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (Array.isArray(value)) return value.map(item => visibleLabel(item, depth + 1)).join("|");
  if (isValidElement<Record<string, unknown>>(value)) return visibleLabel(value.props.children, depth + 1);
  return "";
}

/** Retained per logical source lease. Handler ids are opaque capabilities. A
 * semantic/path change retires the old capability rather than retargeting it. */
export class NativeViewEncoder {
  readonly handlers = new Map<string, NativeEventHandler>();
  readonly documentHandlers = new Set<string>();
  readonly cancelHandlers = new Set<string>();
  readonly maintenanceActionHandlers = new Set<string>();
  private ids = new Map<string, string>();
  private active = new Set<string>();
  private disabledForms = new Set<string>();

  reset() { this.ids.clear(); this.handlers.clear(); this.active.clear(); this.documentHandlers.clear(); this.cancelHandlers.clear(); this.maintenanceActionHandlers.clear(); }

  encodeView(nodes: NativeViewNodes): NativeEncodedView {
    this.documentHandlers.clear();
    this.cancelHandlers.clear();
    this.maintenanceActionHandlers.clear();
    this.active.clear();
    const submits = new Map<string, boolean>();
    const scan = (value: unknown, formId = "", disabled = false): void => {
      if (Array.isArray(value)) { value.forEach(item => scan(item, formId, disabled)); return; }
      if (!isValidElement<Record<string, unknown>>(value)) return;
      const props = value.props;
      const blocked = disabled || props.disabled === true || props.inert === true || props.loading === true;
      const currentForm = value.type === "form" && typeof props.id === "string" ? props.id : formId;
      if (props.type === "submit") {
        const targetForm = typeof props.form === "string" ? props.form : currentForm;
        if (targetForm) submits.set(targetForm, (submits.get(targetForm) ?? true) && blocked);
      }
      scan(props.children, currentForm, blocked);
    };
    scan(nodes.tree); scan(nodes.footer);
    this.disabledForms = new Set([...submits].filter(([, disabled]) => disabled).map(([id]) => id));
    const result = {
      tree: this.encode(nodes.tree, "tree"),
      footer: this.encode(nodes.footer, "footer"),
      description: this.encode(nodes.description, "description"),
      handlers: this.handlers,
    };
    for (const [path, id] of this.ids) if (!this.active.has(path)) { this.ids.delete(path); this.handlers.delete(id); }
    return result;
  }

  private encodeDirectoryTable(element: { key: string | null; props: Record<string, unknown> }, path: string, depth: number, blocked: boolean): NativeWireValue {
    const p = element.props;
    if (Object.keys(p).some(key => !directoryProps.has(key))) throw new Error("原生目录表含未登记属性。");
    if (!Array.isArray(p.entries) || !Array.isArray(p.selectedNames) || p.selectedNames.some(name => typeof name !== "string")) throw new Error("原生目录表资料无效。");
    if (p.disabled !== undefined && typeof p.disabled !== "boolean" || typeof p.onToggleEntry !== "function" || typeof p.onEnterEntry !== "function") throw new Error("原生目录表操作无效。");
    const entries = p.entries.map(entry => {
      if (!plainObject(entry) || Object.keys(entry).some(key => !directoryEntryFields.has(key)) || typeof entry.name !== "string" || typeof entry.kind !== "string") throw new Error("原生目录条目无效。");
      for (const key of ["size", "modified", "permissions"]) {
        if (entry[key] !== null && (typeof entry[key] !== "number" || !Number.isFinite(entry[key]))) throw new Error("原生目录条目数字无效。");
      }
      return { name: entry.name, kind: entry.kind, size: entry.size as number | null, modified: entry.modified as number | null, permissions: entry.permissions as number | null };
    });
    const disabled = blocked || p.disabled === true;
    // Directory identity is the React key. Selection and progress updates keep
    // these two opaque capabilities while their callbacks are replaced below.
    const identity = `${path}/${JSON.stringify(["SftpDirectoryTable", element.key])}`;
    return {
      $native: "element", type: "SftpDirectoryTable", key: element.key,
      props: {
        entries,
        selectedNames: [...p.selectedNames] as string[],
        disabled,
        onToggleEntry: this.encode(p.onToggleEntry, `${identity}/onToggleEntry`, "onToggleEntry", depth + 1, disabled, "SftpDirectoryTable"),
        onEnterEntry: this.encode(p.onEnterEntry, `${identity}/onEnterEntry`, "onEnterEntry", depth + 1, disabled, "SftpDirectoryTable"),
      },
    };
  }

  private encode(value: unknown, path: string, event?: string, depth = 0, blocked = false, component?: string, inputType?: string): NativeWireValue {
    if (depth > 96) throw new Error("原生窗口内容嵌套过深。");
    if (value == null || typeof value === "boolean") return value ?? null;
    if (typeof value === "string") return value;
    if (typeof value === "number") { if (!Number.isFinite(value)) throw new Error("原生窗口内容含无效数字。"); return value; }
    if (typeof value === "function") {
      if (!event || !eventNames.has(event) && !(component === "SftpDirectoryTable" && directoryEvents.has(event)) && !(component === "SftpTextEditor" && editorEvents.has(event)) && !(component === "TerminalRecordingPlayer" && event === "onRequestPage") && !((component === "NativeSftpMaintenanceAction" || component === "NativeAsyncAction") && event === "onExecute") && !(component === "ShellCommandList" && event === "onReorder")) throw new Error(`原生窗口不支持函数属性：${event ?? path}`);
      if (blocked) return null;
      this.active.add(path);
      let id = this.ids.get(path);
      if (!id) { id = globalThis.crypto.randomUUID(); this.ids.set(path, id); }
      this.handlers.set(id, (...values) => { validateHandlerArgs(event, values, component, inputType); return (value as NativeEventHandler)(...values); });
      if (component === "SftpTextEditor" && (event === "onRequestDocument" || event === "onPatch")) this.documentHandlers.add(id);
      if (component === "NativeSftpMaintenanceCancel" && event === "onCancel") this.cancelHandlers.add(id);
      if ((component === "NativeSftpMaintenanceAction" || component === "NativeAsyncAction") && event === "onExecute") this.maintenanceActionHandlers.add(id);
      return { $native: "handler", id, event };
    }
    if (Array.isArray(value)) return value.map((entry, index) => {
      const part = isValidElement(entry) && entry.key != null ? `key:${entry.key}` : String(index);
      return this.encode(entry, `${path}/${part}`, event, depth + 1, blocked, component, inputType);
    });
    if (isValidElement<Record<string, unknown>>(value)) {
      const type = typeof value.type === "string" && htmlTags.has(value.type) ? value.type : components.get(value.type);
      if (!type) throw new Error(`原生窗口含未登记的组件：${typeof value.type === "function" ? value.type.name : String(value.type)}`);
      if (type === "SftpDirectoryTable") return this.encodeDirectoryTable(value, path, depth, blocked);
      if (type === "TerminalRecordingPlayer") {
        const p = value.props;
        if (Object.keys(p).some(key => !["recordingId", "cols", "rows", "frameCount", "title", "onRequestPage"].includes(key))
          || !Number.isSafeInteger(p.recordingId) || Number(p.recordingId) <= 0
          || !Number.isSafeInteger(p.cols) || Number(p.cols) < 2 || Number(p.cols) > 1000
          || !Number.isSafeInteger(p.rows) || Number(p.rows) < 1 || Number(p.rows) > 1000
          || !Number.isSafeInteger(p.frameCount) || Number(p.frameCount) < 0 || Number(p.frameCount) > 1000000
          || typeof p.title !== "string" || typeof p.onRequestPage !== "function") throw new Error("录制播放器资料无效。");
        return { $native: "element", type, key: value.key == null ? null : String(value.key), props: {
          recordingId: Number(p.recordingId), cols: Number(p.cols), rows: Number(p.rows), frameCount: Number(p.frameCount), title: p.title,
          onRequestPage: this.encode(p.onRequestPage, `${path}/recording/${p.recordingId}/page`, "onRequestPage", depth + 1, blocked, type),
        } };
      }
      if (type === "NativeAsyncAction") {
        const p = value.props;
        if (Object.keys(p).some(key => !["actionId", "label", "disabled", "onExecute"].includes(key))
          || typeof p.actionId !== "string" || !p.actionId || p.actionId.length > 4096 || typeof p.label !== "string"
          || typeof p.onExecute !== "function") throw new Error("长操作参数无效。");
        return { $native: "element", type, key: value.key == null ? null : String(value.key),
          props: { label: p.label, disabled: !!p.disabled || blocked,
            onExecute: this.encode(p.onExecute, `${path}/async/${p.actionId}`, "onExecute", depth + 1, blocked || !!p.disabled, type) } };
      }
      if (type === "NativeSftpMaintenanceCancel") {
        const p = value.props;
        if (Object.keys(p).some(key => key !== "onCancel") || typeof p.onCancel !== "function") throw new Error("维护取消操作无效。");
        return { $native: "element", type, key: value.key == null ? null : String(value.key), props: {
          onCancel: this.encode(p.onCancel, `${path}/maintenance-cancel/${value.key ?? ""}`, "onCancel", depth + 1, blocked, type),
        } };
      }
      if (type === "NativeSftpMaintenanceAction") {
        const p = value.props;
        if (Object.keys(p).some(key => !["action", "jobId", "planId", "disabled", "onExecute"].includes(key))
          || !["planMirror", "execute"].includes(String(p.action)) || typeof p.jobId !== "string" || !p.disabled && !p.jobId || p.jobId.length > 256
          || typeof p.disabled !== "boolean" || typeof p.onExecute !== "function"
          || (p.action === "execute" ? typeof p.planId !== "string" || !p.planId || p.planId.length > 256 : p.planId !== undefined)) throw new Error("维护执行操作无效。");
        const identity = JSON.stringify([value.key, p.action, p.jobId, p.planId]);
        return { $native: "element", type, key: value.key == null ? null : String(value.key), props: {
          action: p.action as string, jobId: p.jobId, ...(p.planId === undefined ? {} : { planId: p.planId as string }), disabled: blocked || p.disabled,
          onExecute: this.encode(p.onExecute, `${path}/maintenance-action/${identity}`, "onExecute", depth + 1, blocked || p.disabled, type),
        } };
      }
      if (type === "SftpTextEditor") {
        const p = value.props;
        if (typeof p.docId !== "string" || !Number.isSafeInteger(p.version) || !plainObject(p.metadata)
          || Object.keys(p).some(key => !["docId", "version", "metadata", "disabled", ...editorEvents].includes(key))) throw new Error("编辑文档窗口资料无效。");
        const metadata: Record<string, NativeWireValue> = {};
        for (const [key, item] of Object.entries(p.metadata)) {
          if (!editorMetadataFields.has(key) || item !== null && !["string", "boolean", "number"].includes(typeof item)) throw new Error("编辑文档元数据无效。");
          metadata[key] = item as NativeWireValue;
        }
        const props: Record<string, NativeWireValue> = { docId: p.docId, version: p.version as number, metadata, disabled: blocked || p.disabled === true };
        for (const event of editorEvents) {
          if (event === "onRequestHistory" && p[event] === undefined) continue;
          if (typeof p[event] !== "function") throw new Error("编辑文档操作缺失。");
          const synchronization = event === "onRequestDocument" || event === "onPatch";
          props[event] = this.encode(p[event], `${path}/editor/${p.docId}/${event}`, event, depth + 1, !synchronization && (blocked || p.disabled === true), "SftpTextEditor");
        }
        return { $native: "element", type, key: value.key == null ? null : String(value.key), props };
      }
      const p = value.props;
      const identity = JSON.stringify([type, value.key, p.id, p.name, p.label, p.action, p.form, p.type, p.promptId, p["aria-label"], /^(Button|ActionButton|IconButton|button|a|summary)$/.test(type) ? visibleLabel(p.children) : ""]);
      const disabled = blocked || p.disabled === true || p.inert === true || p.loading === true || p["aria-disabled"] === true || p["aria-disabled"] === "true";
      const props: Record<string, NativeWireValue> = {};
      for (const [key, item] of Object.entries(p)) {
        if (key === "ref" || item === undefined) continue;
        if (forbiddenKeys.has(key)) throw new Error(`原生窗口不支持属性：${key}`);
        const selectionBehavior = typeof item === "boolean" && (
          type === "SelectField" && key === "scrollButtons" || type === "Combobox" && (key === "allowCustomValue" || key === "clearable")
        );
        const reorder = type === "ShellCommandList" && key === "onReorder" && typeof item === "function";
        const downloadIcon = type === "NativeDownload" && key === "iconOnly" && typeof item === "boolean";
        if (!allowedDisplayProp(key) && !selectionBehavior && !reorder && !downloadIcon) throw new Error(`原生窗口含未登记属性：${key}`);
        if (key === "onRememberAndRespond" && (type !== "NativeAuthentication" || p.scope !== "shared" || typeof item !== "function")) throw new Error("记住密码操作缺少共享认证上下文。");
        if (key === "start" && (type !== "ol" || !Number.isSafeInteger(item))) throw new Error("原生有序列表起始序号无效。");
        const disabledSubmit = key === "onSubmit" && type === "form" && typeof p.id === "string" && this.disabledForms.has(p.id);
        const responding = type === "NativeAuthentication" && (key === "onRespond" || key === "onRememberAndRespond") && p.submitting === true;
        const propPath = reorder ? `${key}/${JSON.stringify(p["data-reorder-scope"] ?? null)}` : key;
        props[key] = this.encode(item, `${path}/${identity}/${propPath}`, key, depth + 1, disabled || disabledSubmit || responding, type, typeof p.type === "string" ? p.type : undefined);
      }
      return { $native: "element", type, key: value.key == null ? null : String(value.key), props };
    }
    if (plainObject(value)) {
      const result: Record<string, NativeWireValue> = {};
      const identity = JSON.stringify([value.id, value.value, value.label, value.name]);
      const disabled = blocked || value.disabled === true || value.inert === true;
      for (const [key, item] of Object.entries(value)) {
        if (item === undefined) continue;
        if (forbiddenKeys.has(key)) throw new Error(`原生窗口不支持属性：${key}`);
        if (event === "style" ? !styleProps.has(key) && !/^--[a-zA-Z0-9-]+$/.test(key) : !recordProps.has(key)) throw new Error(`原生窗口含未登记资料属性：${key}`);
        result[key] = this.encode(item, `${path}/${identity}/${key}`, key, depth + 1, disabled, component, inputType);
      }
      return result;
    }
    throw new Error(`原生窗口内容不可序列化：${path}`);
  }
}

export function createViewEncoder() { return new NativeViewEncoder(); }

export function nativeElementType(name: string): unknown {
  if (name === "Fragment") return Fragment;
  if (htmlTags.has(name)) return name;
  if (Object.hasOwn(nativeViewComponents, name)) return nativeViewComponents[name as keyof typeof nativeViewComponents];
  throw new Error(`原生窗口收到未登记组件：${name}`);
}

/** DOM events are reduced to data; DOM nodes, browser globals and credentials
 * from unrelated fields never enter this transport. */
export function encodeNativeEventArgs(values: readonly unknown[]): NativeWireValue[] {
  function encode(value: unknown, depth = 0): NativeWireValue {
    if (depth > 12) throw new Error("窗口事件参数嵌套过深。");
    if (value == null) return null;
    if (typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "object" && "preventDefault" in value && typeof value.preventDefault === "function") {
      const event = value as { target?: unknown; currentTarget?: unknown; key?: unknown; code?: unknown; keyCode?: unknown; ctrlKey?: unknown; altKey?: unknown; metaKey?: unknown; shiftKey?: unknown; nativeEvent?: { isComposing?: unknown } };
      const target = (event.target ?? event.currentTarget) as { value?: unknown; checked?: unknown; selectionStart?: unknown; selectionEnd?: unknown } | undefined;
      const result: Record<string, NativeWireValue> = { $native: "event", target: {} };
      const targetData = result.target as Record<string, NativeWireValue>;
      for (const key of ["value", "checked", "selectionStart", "selectionEnd"] as const) if (target && ["string", "boolean", "number"].includes(typeof target[key])) targetData[key] = encode(target[key], depth + 1);
      for (const key of ["key", "code", "keyCode", "ctrlKey", "altKey", "metaKey", "shiftKey"] as const) if (event[key] !== undefined) result[key] = encode(event[key], depth + 1);
      result.isComposing = event.nativeEvent?.isComposing === true;
      return result;
    }
    if (Array.isArray(value)) return value.map(entry => encode(entry, depth + 1));
    if (plainObject(value)) {
      const result: Record<string, NativeWireValue> = {};
      for (const [key, item] of Object.entries(value)) {
        if (forbiddenKeys.has(key)) throw new Error("窗口事件参数无效。");
        if (item !== undefined) result[key] = encode(item, depth + 1);
      }
      return result;
    }
    throw new Error("窗口事件含不可传递的参数。");
  }
  return values.map(value => encode(value));
}

export function decodeNativeEventArgs(values: unknown): unknown[] {
  if (!Array.isArray(values) || values.length > 16) throw new Error("窗口事件参数无效。");
  function decode(value: unknown, depth = 0): unknown {
    if (depth > 12) throw new Error("窗口事件参数嵌套过深。");
    if (value == null || typeof value === "string" || typeof value === "boolean") return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (Array.isArray(value)) return value.map(item => decode(item, depth + 1));
    if (!plainObject(value)) throw new Error("窗口事件参数无效。");
    if (value.$native === "event") {
      if (!plainObject(value.target)) throw new Error("窗口事件目标无效。");
      const allowedEvent = new Set(["$native", "target", "key", "code", "keyCode", "ctrlKey", "altKey", "metaKey", "shiftKey", "isComposing"]);
      if (Object.keys(value).some(key => !allowedEvent.has(key))) throw new Error("窗口事件参数无效。");
      const allowedTarget = new Set(["value", "checked", "selectionStart", "selectionEnd"]);
      if (Object.keys(value.target).some(key => !allowedTarget.has(key))) throw new Error("窗口事件目标无效。");
      if (value.target.value !== undefined && typeof value.target.value !== "string" || value.target.checked !== undefined && typeof value.target.checked !== "boolean") throw new Error("窗口事件目标无效。");
      for (const key of ["selectionStart", "selectionEnd"]) if (value.target[key] !== undefined && value.target[key] !== null && (!Number.isSafeInteger(value.target[key]) || Number(value.target[key]) < 0)) throw new Error("窗口事件目标无效。");
      for (const key of ["key", "code"]) if (value[key] !== undefined && (typeof value[key] !== "string" || value[key].length > 256)) throw new Error("窗口事件参数无效。");
      for (const key of ["ctrlKey", "altKey", "metaKey", "shiftKey", "isComposing"]) if (value[key] !== undefined && typeof value[key] !== "boolean") throw new Error("窗口事件参数无效。");
      if (value.keyCode !== undefined && (!Number.isSafeInteger(value.keyCode) || Number(value.keyCode) < 0 || Number(value.keyCode) > 65535)) throw new Error("窗口事件参数无效。");
      const target = decode(value.target, depth + 1);
      let prevented = false;
      return { ...value, target, currentTarget: target, nativeEvent: { isComposing: value.isComposing === true }, preventDefault() { prevented = true; }, stopPropagation() {}, get defaultPrevented() { return prevented; } };
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (forbiddenKeys.has(key) || key === "$native") throw new Error("窗口事件参数无效。");
      result[key] = decode(item, depth + 1);
    }
    return result;
  }
  return values.map(value => decode(value));
}
