import { memo, useCallback, useMemo, useRef, type ComponentProps } from "react";
import { Button, Checkbox } from "@sukit/primitives";
import type { SftpEntry } from "./sftp-files";
import { displayRemote, sftpBytes, sftpEntryKinds } from "./sftp-display";

export interface SftpDirectoryTableProps {
  entries: readonly SftpEntry[];
  selectedNames: readonly string[];
  disabled: boolean;
  onToggleEntry: (name: string, checked: boolean) => void;
  onEnterEntry: (name: string) => void;
}

function sameEntries(left: readonly SftpEntry[], right: readonly SftpEntry[]): boolean {
  return left.length === right.length && left.every((entry, index) => {
    const other = right[index];
    return entry.name === other.name && entry.kind === other.kind && Object.is(entry.size, other.size)
      && Object.is(entry.modified, other.modified) && Object.is(entry.permissions, other.permissions);
  });
}

interface DirectoryRowProps extends SftpEntry {
  checked: boolean;
  onToggleEntry: SftpDirectoryTableProps["onToggleEntry"];
  onEnterEntry: SftpDirectoryTableProps["onEnterEntry"];
}
type CheckboxChange = NonNullable<ComponentProps<typeof Checkbox>["onCheckedChange"]>;

const DirectoryRow = memo(function DirectoryRow({ name, kind, size, modified, permissions, checked, onToggleEntry, onEnterEntry }: DirectoryRowProps) {
  const toggle = useCallback<CheckboxChange>(value => {
    if (typeof value === "boolean") onToggleEntry(name, value);
  }, [name, onToggleEntry]);
  const enter = useCallback(() => onEnterEntry(name), [name, onEnterEntry]);
  const displayed = useMemo(() => ({
    name: displayRemote(name), size: sftpBytes(size),
    modified: modified === null ? "未知" : new Date(modified * 1000).toLocaleString("zh-CN", { hour12: false }),
    permissions: permissions === null ? "未知" : (permissions & 0o7777).toString(8).padStart(4, "0"),
  }), [name, size, modified, permissions]);
  return <tr><td><Checkbox label={`选择 ${displayed.name}`} hideLabel checked={checked} onCheckedChange={toggle} /></td>
    <td className="sftp-name">{["directory", "symlink"].includes(kind) ? <Button size="sm" variant="ghost" treatment="text" fullWidth onClick={enter}><span className="sftp-entry-label">{displayed.name}{kind === "symlink" ? " ↗" : "/"}</span></Button> : <span>{displayed.name}</span>}</td>
    <td>{sftpEntryKinds[kind] ?? "未知"}</td><td>{displayed.size}</td><td>{displayed.modified}</td><td>{displayed.permissions}</td></tr>;
});

/** Display-only table. The owning window validates each name against its current directory. */
export function SftpDirectoryTable({ entries, selectedNames, disabled, onToggleEntry, onEnterEntry }: SftpDirectoryTableProps) {
  // Keep this wrapper live even when row inputs are unchanged. Native event
  // wrappers and embedded callbacks can receive a new context on each render.
  const callbacks = useRef({ onToggleEntry, onEnterEntry, disabled });
  callbacks.current = { onToggleEntry, onEnterEntry, disabled };
  const toggleEntry = useCallback((name: string, checked: boolean) => {
    if (!callbacks.current.disabled) callbacks.current.onToggleEntry(name, checked);
  }, []);
  const enterEntry = useCallback((name: string) => {
    if (!callbacks.current.disabled) callbacks.current.onEnterEntry(name);
  }, []);

  const stableEntries = useRef<readonly SftpEntry[]>([]);
  if (!sameEntries(stableEntries.current, entries)) {
    stableEntries.current = entries.map(({ name, kind, size, modified, permissions }) => ({ name, kind, size, modified, permissions }));
  }
  const stableSelection = useRef<ReadonlySet<string>>(new Set());
  const selected = new Set(selectedNames);
  if (selected.size !== stableSelection.current.size || [...selected].some(name => !stableSelection.current.has(name))) {
    stableSelection.current = selected;
  }
  const currentEntries = stableEntries.current;
  const currentSelection = stableSelection.current;
  const rows = useMemo(() => currentEntries.map(entry => <DirectoryRow key={entry.name} {...entry} checked={currentSelection.has(entry.name)}
    onToggleEntry={toggleEntry} onEnterEntry={enterEntry} />), [currentEntries, currentSelection, toggleEntry, enterEntry]);
  return <fieldset className={`sftp-directory-controls${entries.length >= 1000 ? " ui-reduced-motion" : ""}`} disabled={disabled} aria-label="远端目录条目">
    <table className="sftp-table"><colgroup><col /><col /><col /><col /><col /><col /></colgroup><thead><tr><th scope="col">选择</th><th scope="col">名称</th><th scope="col">类型</th><th scope="col">大小</th><th scope="col">修改时间</th><th scope="col">权限</th></tr></thead>
    <tbody>{rows}</tbody>
    </table>
  </fieldset>;
}
