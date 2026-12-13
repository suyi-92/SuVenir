import { Children, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, TextField } from "@sukit/primitives";
import "./settings-center.css";

const categories = ["终端外观", "SSH 与主机", "备份与迁移", "终端增强", "终端录制"] as const;
const catalog = [
  ["终端外观", "界面风格", "风格 主题 纸墨 纯白 水银 青瓷 玻璃", "preset"],
  ["终端外观", "界面主题", "应用 外观 深色 浅色", "theme"],
  ["终端外观", "终端配色", "配色 主题 跟随界面 深色 浅色", "scheme"],
  ["终端外观", "默认字号", "字体 大小 px", "font"],
  ["终端外观", "行距", "行高 排版", "height"],
  ["终端外观", "回滚行数", "输出 历史 缓冲", "scrollback"],
  ["SSH 与主机", "跳板机池", "跳板 ProxyJump ProxyCommand 同步 出口", "ssh-sync"],
  ["SSH 与主机", "通用私钥路径", "通用密钥 认证 OpenSSH", "keypath"],
  ["SSH 与主机", "已保存的 SSH 密码", "记住密码 凭据 认证", "ssh-passwords"],
  ["备份与迁移", "全量备份与恢复", "导出全量备份 恢复全量备份 完全备份 整机迁移 整机还原 安全合并 新电脑 OpenSSH config known_hosts 指令 转发 主题 外观", "full-backup"],
  ["备份与迁移", "连接备份与迁移", "仅主机资料备份与迁移 导入 导出主机资料 恢复主机资料 CSV PuTTY WebDAV 同步", "connection-backup"],
  ["终端增强", "终端增强", "Shell 集成 执行历史 命令历史 SFTP 目录跟随 鼠标 粘贴", "terminal-enhancement"],
  ["终端录制", "单条录制限额", "容量 MiB", "file-cap"],
  ["终端录制", "全局录制限额", "容量 MiB", "total-cap"],
  ["终端录制", "自动分段轮转", "容量 分段", "rotate"],
  ["终端录制", "自动清理旧录制", "自动清理 录制", "prune"],
  ["终端录制", "保留天数", "清理 录制", "days"],
  ["终端录制", "保留数量", "清理 录制", "count"],
] as const;

/** Runs in the displaying webview so search and focus never target the owner window. */
export function SettingsCenter({ children, value, disabled }: { children?: ReactNode; value?: string; disabled?: boolean }) {
  const [category, setCategory] = useState<string>(value ?? categories[0]);
  const [query, setQuery] = useState("");
  const [searchJump, setSearchJump] = useState<{ id: string } | null>(null);
  const [selected, setSelected] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const searchBox = useRef<HTMLDivElement>(null);
  const categoriesRef = useRef<HTMLElement>(null);
  const content = Children.toArray(children);
  const term = query.trim().toLowerCase();
  const results = term ? catalog.filter(row => row.slice(0, 3).join(" ").toLowerCase().includes(term)) : [];
  function jump(index: number) {
    if (disabled) return;
    const match = results[index];
    if (!match) return;
    setCategory(match[0]); setSearchJump({ id: match[3] }); setQuery(""); setSelected(0);
  }
  useLayoutEffect(() => {
    panel.current?.scrollTo(0, 0);
  }, [category]);
  useLayoutEffect(() => {
    if (!searchJump) return;
    const row = panel.current?.querySelector<HTMLElement>(`[data-setting-item="${searchJump.id}"]`);
    const controls = row?.querySelectorAll<HTMLElement>('input, button, select, [tabindex="0"]');
    const control = controls && Array.from(controls).find(element => element.tabIndex >= 0 && element.getClientRects().length > 0
      && !element.matches(':disabled, [aria-disabled="true"]') && !element.closest('[hidden], [inert], [aria-hidden="true"]')
      && getComputedStyle(element).visibility === 'visible');
    const categoryButton = categoriesRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
    (control ?? categoryButton)?.focus({ preventScroll: true });
    (control ?? row)?.scrollIntoView({ block: "nearest" });
  }, [searchJump]);
  useLayoutEffect(() => {
    if (!term) return;
    const window = searchBox.current?.ownerDocument.defaultView;
    function clearSearch(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229
        || !(event.target instanceof Node) || !searchBox.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
    }
    // The dialog handles Escape during document capture. The search gets the first Escape.
    window?.addEventListener("keydown", clearSearch, true);
    return () => window?.removeEventListener("keydown", clearSearch, true);
  }, [term]);
  return <div className="settings-center">
    <aside className="settings-index">
      <div className="settings-search" ref={searchBox} onKeyDown={event => {
        if (disabled || event.nativeEvent.isComposing || !term) return;
        if (!results.length) return;
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); jump(selected); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault(); setSelected((selected + results.length + (event.key === "ArrowDown" ? 1 : -1)) % results.length);
        }
      }}>
        <TextField label="搜索设置" hideLabel placeholder="搜索设置" value={query} disabled={disabled} onChange={event => { setQuery(event.target.value); setSelected(0); }} />
        {!disabled && term && <div className="settings-results sk-scroll" aria-label="设置搜索结果">
          {results.length ? results.map(([section, label,, id], index) =>
            <button type="button" key={id} data-selected={index === selected || undefined}
              onPointerDown={event => event.currentTarget.setAttribute("data-pointer-focus", "")}
              onFocus={event => {
                if (event.currentTarget.ownerDocument.documentElement.getAttribute("data-ui-input-modality") === "pointer") {
                  event.currentTarget.setAttribute("data-pointer-focus", "");
                }
              }}
              onKeyDown={event => {
                if (!event.ctrlKey && !event.altKey && !event.metaKey
                  && ["Tab", "ArrowUp", "ArrowDown", "Enter", " "].includes(event.key)) {
                  event.currentTarget.removeAttribute("data-pointer-focus");
                }
              }}
              onBlur={event => {
                if (event.currentTarget.ownerDocument.activeElement !== event.currentTarget) {
                  event.currentTarget.removeAttribute("data-pointer-focus");
                }
              }}
              onClick={() => jump(index)}>{label}{section !== label && <small>{section}</small>}</button>) : <span role="status">没有匹配设置</span>}
        </div>}
      </div>
      <nav ref={categoriesRef} className="sk-scroll" aria-label="设置分类" onKeyDown={event => {
        if (disabled) return;
        const index = categories.findIndex(value => value === category);
        const next = event.key === "ArrowDown" ? (index + 1) % categories.length : event.key === "ArrowUp" ? (index + categories.length - 1) % categories.length : event.key === "Home" ? 0 : event.key === "End" ? categories.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault(); setCategory(categories[next]); setQuery("");
        categoriesRef.current?.querySelectorAll("button")[next]?.focus();
      }}>
        {categories.map(name => <Button key={name} variant="ghost" size="sm" aria-current={category === name ? "page" : undefined} disabled={disabled} onClick={() => { setQuery(""); setCategory(name); }}>{name}</Button>)}
      </nav>
    </aside>
    <div ref={panel} className="settings-content sk-scroll">
      {categories.map((name, index) => <section key={name} aria-label={name} hidden={category !== name}>
        <h2>{name}</h2>{content[index]}
      </section>)}
    </div>
  </div>;
}
