import { useRef } from "react";
import { Button, Combobox, ContextMenu, type ContextMenuItem } from "@sukit/primitives";
import { ArrowUp, Pencil } from "lucide-react";
import { displayRemote, remoteParent } from "./sftp-files";

export function SftpPathBar({ path, draft, setDraft, suggestions, dropDirectory, items, navigate }: {
  path: string;
  draft: string | null;
  setDraft(value: string | null): void;
  suggestions: readonly string[];
  dropDirectory?: string | null;
  items: ContextMenuItem[];
  navigate(path: string): void;
}) {
  const pathButton = useRef<HTMLButtonElement>(null);
  const displayPath = dropDirectory ? "上传到 " + displayRemote(dropDirectory) : displayRemote(path);

  function finishEditing() {
    setDraft(null);
    requestAnimationFrame(() => pathButton.current?.focus({ preventScroll: true }));
  }

  return <div className="sftp-path-bar" role="group" aria-label="路径导航">
    <Button variant="ghost" size="sm" aria-label="前往父目录" disabled={!path.startsWith("/") || path === "/"}
      onClick={() => { setDraft(null); navigate(remoteParent(path)); }}>
      <ArrowUp size={15} aria-hidden="true" />
    </Button>
    <div className="sftp-root-path" data-sftp-root data-drop-active={dropDirectory === path || undefined}>
      {draft !== null ? <>
        <form className="sftp-inline-path-entry" onSubmit={event => {
          event.preventDefault();
          if (draft) { navigate(draft); finishEditing(); }
        }} onKeyDown={event => {
          if (event.defaultPrevented || event.key !== "Escape" || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          event.preventDefault();
          finishEditing();
        }}>
          <Combobox label="编辑远端路径" hideLabel autoFocus allowCustomValue clearable={false} value={draft}
            options={suggestions.map(value => ({ value, label: value }))} size="sm"
            placeholder="远端路径" onValueChange={value => setDraft(value ?? "")} />
          <Button type="submit" size="sm" variant="secondary" disabled={!draft}>前往</Button>
        </form>
        {dropDirectory && <p className="sftp-path">{displayPath}</p>}
      </> : <ContextMenu label="目录操作" items={items} trigger={
        <div className="sftp-path-trigger">
          <Button ref={pathButton} variant="ghost" size="sm" fullWidth aria-label="编辑远端路径" aria-description={displayPath}
            onClick={() => setDraft(/[\r\n]/u.test(path) ? "" : path)}>
            <span className="sftp-path-content">
              <span className="sftp-path-value">{displayPath}</span><Pencil size={13} aria-hidden="true" />
            </span>
          </Button>
        </div>
      } />}
    </div>
  </div>;
}
