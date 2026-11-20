import { useEffect, useState } from "react";
import { Button, IconButton, Notice, Popover } from "@mono-ui/core";
import { Bookmark } from "lucide-react";
import { displayRemote } from "./sftp-display";
import { readRemoteBookmarks, updateRemoteBookmark, type RemoteBookmark } from "./sftp-path-navigation";

export function SftpBookmarks({ storageKey, currentPath, localHint, canSave, visible, navigate }: {
  storageKey: string;
  currentPath: string;
  localHint?: string;
  canSave: boolean;
  visible: boolean;
  navigate(bookmark: RemoteBookmark): void;
}) {
  const [open, setOpen] = useState(false);
  const [paths, setPaths] = useState<RemoteBookmark[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!visible) setOpen(false);
  }, [visible]);
  useEffect(() => {
    if (!open || !visible) return;
    function refresh() {
      try { setPaths(readRemoteBookmarks(storageKey)); setError(""); }
      catch (reason) { setPaths([]); setError(String(reason)); }
    }
    function changed(event: StorageEvent) {
      if (event.key === storageKey || event.key === null) refresh();
    }
    refresh();
    window.addEventListener("storage", changed);
    return () => window.removeEventListener("storage", changed);
  }, [storageKey, open, visible]);

  async function update(bookmark: RemoteBookmark, save: boolean) {
    setBusy(true);
    try { setPaths(await updateRemoteBookmark(storageKey, bookmark, save)); setError(""); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  const saved = paths.find(item => item.path === currentPath);
  const paired = !!localHint && saved?.localHint === localHint;
  return <Popover title="远端目录书签" open={visible && open} onOpenChange={setOpen}
    trigger={<Button variant="ghost" size="sm" aria-label="远端目录书签"><Bookmark size={15} aria-hidden="true" /></Button>}>
    <div className="sftp-bookmarks">
      <Button variant="secondary" size="sm" fullWidth disabled={!canSave || busy || !!saved}
        onClick={() => void update({ path: currentPath }, true)}>{saved ? "当前目录已加书签" : "收藏当前目录"}</Button>
      {localHint && <Button variant="secondary" size="sm" fullWidth disabled={!canSave || busy || paired}
        onClick={() => void update({ path: currentPath, localHint }, true)}>{paired ? "当前双栏位置已加书签" : "收藏当前双栏位置"}</Button>}
      {!!paths.length && <ul className="sftp-bookmark-list ui-scroll-area" aria-label="已收藏的远端目录">
        {paths.map(bookmark => <li key={bookmark.path}>
          <Button variant="ghost" size="sm" fullWidth aria-label={`前往书签 ${displayRemote(bookmark.path)}`}
            aria-description={bookmark.localHint ? `本地目录 ${bookmark.localHint}` : undefined}
            onClick={() => { setOpen(false); navigate(bookmark); }}>{displayRemote(bookmark.path)}</Button>
          <IconButton variant="ghost" size="sm" icon="close" disabled={busy} label={`移除书签 ${displayRemote(bookmark.path)}`}
            onClick={() => void update(bookmark, false)} />
        </li>)}
      </ul>}
      {!paths.length && !error && <p className="ssh-hint">此主机暂无目录书签。</p>}
      {error && <Notice tone="danger">{error}</Notice>}
    </div>
  </Popover>;
}
