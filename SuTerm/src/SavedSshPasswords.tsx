import { useEffect, useState } from "react";
import { Button, Notice, SettingRow } from "@sukit/primitives";
import { forgetSavedSshPassword, isDesktop, listSavedSshPasswords, type SavedSshPassword } from "./ssh";

/** Keep credential management in the owner. Only endpoint metadata goes to the settings window. */
export function useSavedSshPasswordsView(settingsOpen: boolean) {
  const [expanded, setExpanded] = useState(false);
  const [entries, setEntries] = useState<SavedSshPassword[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const desktop = isDesktop();
  useEffect(() => { if (!settingsOpen) setExpanded(false); }, [settingsOpen]);
  if (!settingsOpen) return null;

  async function update(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  }

  return <div data-setting-item="ssh-passwords" tabIndex={-1}>
    <SettingRow label="已保存的 SSH 密码" description={desktop ? "密码保存在当前 Windows 用户的凭据管理器。" : "请在 Windows 桌面应用中管理。"}>
      <Button size="sm" variant="secondary" disabled={!desktop || busy} aria-expanded={expanded} aria-controls="saved-ssh-passwords" onClick={() => {
        if (expanded) { setExpanded(false); return; }
        setExpanded(true);
        setEntries([]);
        return update(async () => setEntries(await listSavedSshPasswords()));
      }}>{expanded ? "收起" : "管理密码"}</Button>
    </SettingRow>
    {expanded && <div id="saved-ssh-passwords">
      {error && <Notice tone="danger">{error}</Notice>}
      {entries.length > 0 ? <ul className="saved-ssh-passwords" aria-label="已保存的 SSH 密码">
        {entries.map(entry => {
          const host = entry.host.includes(":") && !entry.host.startsWith("[") ? `[${entry.host}]` : entry.host;
          const endpoint = `${entry.user}@${host}:${entry.port}`;
          return <li key={entry.id}>
            <span>{endpoint}</span>
            <Button variant="ghost" size="sm" disabled={busy} aria-label={`忘记 ${endpoint} 的密码`}
              onClick={() => update(async () => {
                await forgetSavedSshPassword(entry.id);
                setEntries(current => current.filter(item => item.id !== entry.id));
              })}>忘记</Button>
          </li>;
        })}
      </ul> : !error && <p className="ssh-hint" role="status">{busy ? "正在读取密码条目…" : "没有已保存的 SSH 密码。"}</p>}
    </div>}
  </div>;
}
