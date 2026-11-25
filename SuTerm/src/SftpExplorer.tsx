import { useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from "react";
import { ContextMenu, type ContextMenuItem } from "@sukit/primitives";
import { ChevronDown, ChevronRight, Eye, File, Folder, FolderOpen, Link2 } from "lucide-react";
import { directoryAt, displayRemote, remoteJoin, remoteParent, type SftpConnection, type SftpEntry } from "./sftp-files";

export interface ExplorerEntry extends SftpEntry { path: string; parent: string; jobId: string; requestId: string }
type Row = { kind: "entry" | "loading" | "more" | "retry" | "empty" | "hidden"; path: string; depth: number; entry?: ExplorerEntry; message?: string };
export interface ExplorerPosition {
  expanded: ReadonlySet<string>; selected: ReadonlySet<string>; cursor: string; anchor: string; scroll: number;
}
type Props = {
  position?: ExplorerPosition; remember(position: ExplorerPosition): void;
  connection: SftpConnection; hidden: boolean; sort: string;
  showHidden(): void;
  treeRef: RefObject<HTMLDivElement | null>;
  dropDirectory?: string | null;
  onSelectionChange?(entries: ExplorerEntry[]): void;
  onTransfer?(entries: ExplorerEntry[]): void;
  onDragEntries?(event: DragEvent, entries: ExplorerEntry[]): void;
  list(path: string, more?: boolean): void;
  menu(items: ExplorerEntry[], directory: string): ContextMenuItem[];
  open(entry: ExplorerEntry): void;
};

const rowHeight = 26;
function ordered(entries: readonly SftpEntry[], hidden: boolean, sort: string) {
  const [field, direction] = sort.split("-");
  return entries.filter(entry => hidden || !entry.name.startsWith(".")).sort((a, b) => {
    if ((a.kind === "directory") !== (b.kind === "directory")) return a.kind === "directory" ? -1 : 1;
    const left = field === "modified" ? a.modified : field === "size" ? a.size : a.name;
    const right = field === "modified" ? b.modified : field === "size" ? b.size : b.name;
    if (left === null) return right === null ? 0 : 1;
    if (right === null) return -1;
    return (typeof left === "string" && typeof right === "string" ? left.localeCompare(right, "zh-CN") : Number(left) - Number(right)) * (direction === "desc" ? -1 : 1);
  });
}

export function SftpExplorer({ connection, hidden, sort, showHidden, list, menu, open, position, remember, dropDirectory, onSelectionChange, onTransfer, onDragEntries, treeRef: tree }: Props) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => position?.expanded ?? new Set());
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => position?.selected ?? new Set());
  const [cursor, setCursor] = useState(position?.cursor ?? "");
  const anchor = useRef(position?.anchor ?? "");
  const [scroll, setScroll] = useState(position?.scroll ?? 0);
  const initialScroll = useRef(scroll);
  const [height, setHeight] = useState(420);
  const [menuRows, setMenuRows] = useState<{ items: ExplorerEntry[]; directory: string }>({ items: [], directory: connection.path });
  useEffect(() => {
    remember({ expanded, selected, cursor, anchor: anchor.current, scroll });
  }, [expanded, selected, cursor, scroll, remember]);
  const listRef = useRef(list);
  listRef.current = list;

  const rows = useMemo(() => {
    const result: Row[] = [];
    function append(path: string, depth: number) {
      const directory = directoryAt(connection, path);
      if (!directory) { result.push({ kind: "retry", path, depth, message: "读取目录" }); return; }
      const entries = ordered(directory.entries, hidden, sort);
      for (const value of entries) {
        const child = remoteJoin(path, value.name);
        const entry = { ...value, path: child, parent: path, jobId: connection.jobId, requestId: directory.requestId };
        result.push({ kind: "entry", path: child, depth, entry });
        if (value.kind === "directory" && expanded.has(child)) append(child, depth + 1);
      }
      if (directory.listing) result.push({ kind: "loading", path, depth, message: "读取中…" });
      else if (!directory.directoryValid) result.push({ kind: "retry", path, depth, message: directory.error ? "重试 · " + directory.error : "重新读取目录" });
      else if (directory.more) result.push({ kind: "more", path, depth, message: "加载更多条目" });
      else if (!entries.length) {
        result.push(directory.entries.length
          ? { kind: "hidden", path, depth, message: "仅有隐藏项 · 显示隐藏文件" }
          : { kind: "empty", path, depth, message: "目录为空" });
      }
    }
    append(connection.path, 1);
    return result;
  }, [connection.jobId, connection.path, connection.entries, connection.more, connection.error, connection.listing,
    connection.requestId, connection.directoryValid, connection.directories, expanded, hidden, sort]);
  const selectedEntries = useMemo(() => rows.flatMap(row => row.entry && selected.has(row.path) ? [row.entry] : []), [rows, selected]);
  useEffect(() => { onSelectionChange?.(selectedEntries); }, [onSelectionChange, selectedEntries]);

  useEffect(() => {
    if (!tree.current) return;
    tree.current.scrollTop = initialScroll.current;
    const observer = new ResizeObserver(([entry]) => setHeight(entry.contentRect.height));
    observer.observe(tree.current);
    return () => observer.disconnect();
  }, [tree]);
  useEffect(() => {
    if (!hidden) setSelected(previous => {
      const visible = [...previous].filter(path => !path.slice(connection.path.length).split("/").some(name => name.startsWith(".")));
      return visible.length === previous.size ? previous : new Set(visible);
    });
  }, [hidden, connection.path]);
  function key(row: Row) { return row.kind + ":" + row.path; }
  const index = Math.max(0, rows.findIndex(row => key(row) === cursor));
  const start = Math.max(0, Math.floor(Math.min(scroll, Math.max(0, rows.length * rowHeight - height)) / rowHeight) - 6);
  const visible = rows.slice(start, start + Math.ceil(height / rowHeight) + 14);
  function focusRow(row: Row) {
    setCursor(key(row));
    const pos = rows.indexOf(row) * rowHeight;
    if (tree.current && pos >= 0) {
      if (pos < tree.current.scrollTop) tree.current.scrollTop = pos;
      else if (pos + rowHeight > tree.current.scrollTop + height) tree.current.scrollTop = pos + rowHeight - height;
    }
  }
  function pick(row: Row, extend = false, toggle = false) {
    focusRow(row);
    if (!row.entry) return;
    const first = rows.findIndex(item => item.path === anchor.current && item.entry);
    if (extend && first >= 0) {
      const last = rows.indexOf(row);
      setSelected(new Set(rows.slice(Math.min(first,last), Math.max(first,last) + 1).flatMap(item => item.entry ? [item.path] : [])));
    } else {
      anchor.current = row.path;
      setSelected(previous => {
        const next = toggle ? new Set(previous) : new Set<string>();
        if (toggle && next.has(row.path)) next.delete(row.path); else next.add(row.path);
        return next;
      });
    }
  }
  function expand(row: Row) {
    if (row.entry?.kind !== "directory") return;
    const next = new Set(expanded);
    if (next.has(row.path)) next.delete(row.path);
    else { next.add(row.path); if (!directoryAt(connection, row.path)) listRef.current(row.path); }
    setExpanded(next);
  }
  function activate(row: Row) {
    if (row.kind === "more" || row.kind === "retry") list(row.path, row.kind === "more");
    else if (row.kind === "hidden") showHidden();
    else if (row.entry?.kind === "directory") expand(row);
    else if (row.entry) open(row.entry);
  }
  const [pointerFocus, setPointerFocus] = useState(false);
  const markPointerFocus = () => {
    tree.current?.setAttribute("data-pointer-focus", "");
    setPointerFocus(true);
  };
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229
      && (event.key === "ContextMenu"
        || (event.key === "F10" && !event.ctrlKey && !event.metaKey)
        || (event.key === "Enter" && event.ctrlKey && event.shiftKey)
        || (!event.altKey && !event.metaKey && ["ArrowDown", "ArrowUp", "End", "Home"].includes(event.key))
        || (!event.ctrlKey && !event.altKey && !event.metaKey
          && ["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Enter", " ", "Spacebar", "Tab", "F6", "F8"].includes(event.key)))) {
      tree.current?.removeAttribute("data-pointer-focus");
      setPointerFocus(false);
    }
    const row = rows[index];
    if (!row || event.nativeEvent.isComposing) return;
    if (event.key === "ContextMenu" || event.shiftKey && event.key === "F10") {
      event.preventDefault();
      const element = tree.current?.querySelector<HTMLElement>('[data-row-index="' + index + '"]') ?? tree.current;
      const bounds = element?.getBoundingClientRect();
      element?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: (bounds?.left ?? 0) + 20, clientY: (bounds?.top ?? 0) + 12, button: 2 }));
      return;
    }
    if (event.key === "Enter" && event.ctrlKey && event.shiftKey && onTransfer) {
      event.preventDefault();
      event.stopPropagation();
      onTransfer(selectedEntries);
      return;
    }
    if (["ArrowDown","ArrowUp","End","Home"].includes(event.key)) {
      const target = event.key === "End" ? rows.length - 1 : event.key === "Home" ? 0 : Math.max(0, Math.min(rows.length - 1, index + (event.key === "ArrowDown" ? 1 : -1)));
      if (event.ctrlKey) focusRow(rows[target]); else pick(rows[target], event.shiftKey);
    } else if (event.key === "ArrowRight" && row.entry?.kind === "directory") {
      if (!expanded.has(row.path)) expand(row); else if (rows[index + 1]) pick(rows[index + 1]);
    } else if (event.key === "ArrowLeft") {
      if (row.entry?.kind === "directory" && expanded.has(row.path)) expand(row);
      else { const parent = rows.find(item => item.entry?.kind === "directory" && item.path === (row.entry ? remoteParent(row.path) : row.path)); if (parent) pick(parent); }
    } else if (event.key === "Enter") activate(row);
    else if (event.key === " ") pick(row, event.shiftKey, event.ctrlKey || event.metaKey);
    else return;
    event.preventDefault(); event.stopPropagation();
  }
  const trigger = <div ref={tree} role="tree" tabIndex={0} data-sftp-tree data-pointer-focus={pointerFocus ? "" : undefined}
    aria-label="远端文件树" aria-multiselectable="true"
    aria-keyshortcuts={onTransfer ? "Control+Shift+Enter" : undefined}
    aria-activedescendant={index >= start && index < start + visible.length ? "sftp-item-" + connection.jobId + "-" + index : undefined}
    className="sftp-explorer sk-scroll" onKeyDown={keyboard} onScroll={event => setScroll(event.currentTarget.scrollTop)}
    onPointerDown={markPointerFocus}
    onFocus={event => {
      if (event.currentTarget.hasAttribute("data-pointer-focus")
        || event.currentTarget.ownerDocument.documentElement.getAttribute("data-ui-input-modality") === "pointer") {
        event.currentTarget.setAttribute("data-pointer-focus", "");
        setPointerFocus(true);
      }
    }}
    onBlur={event => {
      if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
        event.currentTarget.removeAttribute("data-pointer-focus");
        setPointerFocus(false);
      }
    }}
    onClick={event => { if (!(event.target as HTMLElement).closest("[data-row-index]")) setSelected(new Set()); }}
    onContextMenuCapture={event => {
      const target = (event.target as HTMLElement).closest<HTMLElement>("[data-row-index]");
      const row = target ? rows[Number(target.dataset.rowIndex)] : undefined;
      let items: ExplorerEntry[] = [];
      if (row?.entry) {
        if (selected.has(row.path)) items = selectedEntries;
        else { pick(row); items = [row.entry]; }
      } else setSelected(new Set());
      setMenuRows({ items, directory: row?.entry?.kind === "directory" ? row.path : row?.entry?.parent ?? row?.path ?? connection.path });
    }}>
    <div style={{ height: rows.length * rowHeight, position: "relative" }}>
      {visible.map((row, offset) => {
        const n = start + offset;
        const folder = row.entry?.kind === "directory";
        const Glyph = folder ? expanded.has(row.path) ? FolderOpen : Folder : row.entry?.kind === "symlink" ? Link2 : File;
        return <div key={key(row)} id={"sftp-item-" + connection.jobId + "-" + n} data-row-index={n} role="treeitem"
          data-drop-parent={row.entry?.parent} data-drop-name={row.entry?.name} data-drop-kind={row.entry?.kind}
          data-drop-revision={row.entry?.requestId} data-empty-dir={row.kind === "empty" || row.kind === "hidden" ? row.path : undefined}
          data-drop-active={folder && row.path === dropDirectory || undefined}
          draggable={onDragEntries && row.entry && (row.entry.kind === "file" || folder) ? true : undefined}
          onDragStart={event => {
            if (!onDragEntries || !row.entry) return;
            onDragEntries(event, selected.has(row.path) ? selectedEntries : [row.entry]);
          }}
          data-reveal-hidden={row.kind === "hidden" || undefined}
          aria-label={row.entry ? displayRemote(row.entry.name) : row.message} aria-level={row.depth} aria-expanded={folder ? expanded.has(row.path) : undefined}
          aria-selected={row.entry ? selected.has(row.path) : undefined} data-current={n === index || undefined}
          className={"sftp-tree-row " + (!row.entry ? "sftp-tree-status" : "")} style={{ top: n * rowHeight, paddingInlineStart: 4 + (row.depth - 1) * 14 }}
          title={row.kind === "retry" ? `${displayRemote(row.path)} · ${row.message}` : undefined}
          onClick={event => {
            markPointerFocus();
            tree.current?.focus({ preventScroll: true });
            if (row.kind === "retry" || row.kind === "more" || row.kind === "hidden") activate(row); else pick(row, event.shiftKey, event.ctrlKey || event.metaKey);
          }} onDoubleClick={() => { if (row.entry) activate(row); }}>
          {folder ? <button type="button" tabIndex={-1} className="sftp-disclosure" aria-label={(expanded.has(row.path) ? "收起 " : "展开 ") + displayRemote(row.entry!.name)}
            onDoubleClick={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); markPointerFocus(); tree.current?.focus(); focusRow(row); expand(row); }}>
            {expanded.has(row.path) ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button> : <span className="sftp-disclosure" />}
          {row.kind === "hidden" ? <Eye size={15} aria-hidden="true" /> : row.entry && <Glyph size={15} aria-hidden="true" />}
          <span>{row.kind === "hidden" ? "仅有隐藏项 · 显示" : row.entry ? displayRemote(row.entry.name) : row.message}</span>
        </div>;
      })}
    </div>
  </div>;
  return <ContextMenu trigger={trigger} label="文件操作" items={menu(menuRows.items, menuRows.directory)} />;
}
