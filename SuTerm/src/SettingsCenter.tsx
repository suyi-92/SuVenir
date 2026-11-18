import { Children, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button, TextField } from "@mono-ui/core";
import "./settings-center.css";

const categories = ["终端外观", "SSH 与主机", "终端录制", "工具与恢复", "帮助"] as const;
const catalog = [
  ["终端外观", "终端配色", "配色 主题 跟随界面 深色 浅色", "scheme"],
  ["终端外观", "默认字号", "字体 大小 px", "font"],
  ["终端外观", "行距", "行高 排版", "height"],
  ["终端外观", "回滚行数", "输出 历史 缓冲", "scrollback"],
  ["SSH 与主机", "通用私钥路径", "通用密钥 认证 OpenSSH", "keypath"],
  ["SSH 与主机", "主机默认编码", "连接 UTF-8 GB18030 GBK Big5 Shift-JIS EUC-JP EUC-KR Windows-1252", "encoding"],
  ["SSH 与主机", "主机命令历史", "持久保存 Shell", "history"],
  ["SSH 与主机", "编辑此主机的专用密钥", "SSH 主机配置 身份认证 单独私钥", "dedicated-key"],
  ["SSH 与主机", "SSH 有效配置", "预览 解析", "preview"],
  ["终端录制", "单条录制限额", "容量 MiB", "file-cap"],
  ["终端录制", "全局录制限额", "容量 MiB", "total-cap"],
  ["终端录制", "录制轮转", "容量 分段", "rotate"],
  ["终端录制", "自动保留策略", "自动清理 录制", "prune"],
  ["终端录制", "保留天数", "清理 录制", "days"],
  ["终端录制", "保留数量", "清理 录制", "count"],
  ["工具与恢复", "SFTP 本次运行自动重连", "文件连接 恢复", "sftp"],
  ["工具与恢复", "监控本次运行自动重连", "监控连接 自动恢复", "monitor"],
  ["工具与恢复", "转发规则自动重连", "端口 转发规则 持久重试", "forward"],
  ["帮助", "使用帮助", "快捷键 说明 关于", "help"],
] as const;

/** Runs in the displaying webview so search and focus never target the owner window. */
export function SettingsCenter({ children, value }: { children?: ReactNode; value?: string }) {
  const [category, setCategory] = useState<string>(value ?? categories[0]);
  const [query, setQuery] = useState("");
  const [target, setTarget] = useState("");
  const [selected, setSelected] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const categoriesRef = useRef<HTMLElement>(null);
  const content = Children.toArray(children);
  const term = query.trim().toLowerCase();
  const results = term ? catalog.filter(row => row.slice(0, 3).join(" ").toLowerCase().includes(term)) : [];
  function jump(index: number) {
    const match = results[index];
    if (!match) return;
    setCategory(match[0]); setTarget(match[3]); setQuery(""); setSelected(0);
  }
  useLayoutEffect(() => {
    if (!target) return;
    const row = panel.current?.querySelector<HTMLElement>(`[data-setting-item="${target}"]`);
    const control = row?.querySelector<HTMLElement>('input:not(:disabled),button:not(:disabled),select:not(:disabled),[tabindex="0"]');
    (control ?? row)?.focus();
    row?.scrollIntoView({ block: "nearest" });
  }, [category, target, query]);
  return <div className="settings-center">
    <aside className="settings-index">
      <div className="settings-search" onKeyDown={event => {
        if (event.nativeEvent.isComposing || !term) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setQuery(""); return; }
        if (!results.length) return;
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) { event.preventDefault(); jump(selected); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault(); setSelected((selected + results.length + (event.key === "ArrowDown" ? 1 : -1)) % results.length);
        }
      }}>
        <TextField label="搜索设置" hideLabel placeholder="搜索设置" value={query} onChange={event => { setTarget(""); setQuery(event.target.value); setSelected(0); }} />
        {term && <div className="settings-results" aria-label="设置搜索结果">
          {results.length ? results.map(([section, label,, id], index) =>
            <button type="button" key={id} data-selected={index === selected || undefined} onClick={() => jump(index)}>{label}<small>{section}</small></button>) : <span role="status">没有匹配设置</span>}
        </div>}
      </div>
      <nav ref={categoriesRef} aria-label="设置分类" onKeyDown={event => {
        const index = categories.findIndex(value => value === category);
        const next = event.key === "ArrowDown" ? (index + 1) % categories.length : event.key === "ArrowUp" ? (index + categories.length - 1) % categories.length : event.key === "Home" ? 0 : event.key === "End" ? categories.length - 1 : -1;
        if (next < 0) return;
        event.preventDefault(); setCategory(categories[next]); setTarget(""); setQuery("");
        categoriesRef.current?.querySelectorAll("button")[next]?.focus();
      }}>
        {categories.map(name => <Button key={name} variant="ghost" size="sm" aria-current={category === name ? "page" : undefined} onClick={() => { setQuery(""); setCategory(name); setTarget(""); }}>{name}</Button>)}
      </nav>
    </aside>
    <div ref={panel} className="settings-content">
      {categories.map((name, index) => <section key={name} aria-label={name} hidden={category !== name}>
        <h2>{name}</h2>{content[index]}
      </section>)}
    </div>
  </div>;
}
