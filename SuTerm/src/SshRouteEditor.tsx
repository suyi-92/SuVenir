import { Button, Checkbox, Notice, SelectField, TextArea } from "@sukit/primitives";
import type { Host, SshConfigHost } from "./hosts";
import { jumpAlias, localProxyCommand, type ConnectionRoute } from "./ssh-routing";

export function sshRouteEditorView({ route, onChange, alias, configHosts, hosts, isJumpHost, jumpDisabled, onPoolChange, references, disabled, poolDisabled = disabled } : {
  route: ConnectionRoute; onChange: (route: ConnectionRoute) => void; alias: string;
  configHosts: readonly SshConfigHost[]; hosts: readonly Host[]; isJumpHost: boolean; jumpDisabled: boolean;
  onPoolChange: (marked: boolean, disabled: boolean) => void; references: readonly string[]; disabled: boolean; poolDisabled?: boolean;
}) {
  const metadata = new Map(hosts.filter(h => h.sshAlias).map(h => [h.sshAlias!.toLowerCase(), h]));
  const choices = configHosts.filter(h => h.alias.toLowerCase() !== alias.toLowerCase()
    && !metadata.get(h.alias.toLowerCase())?.jumpDisabled
    && h.user.toLowerCase() !== "git" && !/(?:github|gitlab|bitbucket|gitee)\./iu.test(h.alias));
  const pool = choices.filter(h => metadata.get(h.alias.toLowerCase())?.isJumpHost);
  const others = choices.filter(h => !metadata.get(h.alias.toLowerCase())?.isJumpHost);
  const chain = route.mode === "jump" ? route.chain : [];
  const knownCount = references.filter(v => !/[*!?]/u.test(v) && v !== "全局规则").length;
  return <div className="ssh-routing-editor">
    <SelectField label="连接路由" value={route.mode} disabled={disabled} options={[
      { value: "direct", label: "直连（Direct）" }, { value: "proxy", label: "代理（ProxyCommand）" }, { value: "jump", label: "跳板机（ProxyJump）" },
    ]} onValueChange={mode => onChange(mode === "jump" ? {mode, chain: []} : mode === "proxy" ? {mode, command: localProxyCommand} : {mode: "direct"})} />
    {route.mode === "proxy" && <>
      <TextArea label="ProxyCommand" value={route.command} disabled={disabled} rows={3} maxLength={8192}
        onChange={event => onChange({mode: "proxy", command: event.target.value})} />
      <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => onChange({mode: "proxy", command: localProxyCommand})}>使用本地 7890 代理</Button>
    </>}
    {route.mode === "jump" && <>
      <ol className="ssh-jump-chain" aria-label="已选跳板（按连接顺序）">
        {chain.map((hop, index) => <li key={`${index}:${hop}`}><span>{index + 1}. {hop}</span>
          <Button type="button" size="sm" variant="ghost" aria-label={`移除跳板 ${hop}`} disabled={disabled}
            onClick={() => onChange({mode: "jump", chain: chain.filter((_, i) => i !== index)})}>×</Button>
        </li>)}
      </ol>
      <SelectField label="添加跳板机" value="" disabled={disabled} options={[{value: "", label: "选择跳板 Host 别名"},
        ...[["跳板机池", pool], ["其他主机", others]].flatMap(([label, entries]) => {
          const group = entries as typeof choices;
          return group.length ? [{value: `group:${label}`, label: String(label), disabled: true},
            ...group.map(h => ({value: h.alias, label: `${h.alias} · ${h.user}@${h.address}:${h.port}`, disabled: chain.some(v => jumpAlias(v) === h.alias.toLowerCase())}))] : [];
        }),
      ]} onValueChange={value => {if (value) onChange({mode: "jump", chain: [...chain, value]});}} />
      <p className="ssh-hint">每一跳使用自己的 Host 配置与本机密钥。目标认证保持端到端加密。</p>
    </>}
    <div className="ssh-jump-pool">
    <Checkbox label="加入跳板机池" checked={isJumpHost} disabled={poolDisabled || references.length > 0 && isJumpHost}
      onCheckedChange={value => onPoolChange(value === true, false)} />
    {(isJumpHost || references.length > 0) && <Checkbox label="停用此跳板机" checked={jumpDisabled} disabled={poolDisabled || references.length > 0}
      onCheckedChange={value => onPoolChange(true, value === true)} />}
    {(isJumpHost || references.length > 0) && <p className="ssh-hint">被 {knownCount} 台主机引用{references.length ? `：${references.join("、")}` : ""}</p>}
    {references.length > knownCount && <Notice tone="warning">另有通配或全局规则引用，删除与停用也会受到保护。</Notice>}
    </div>
  </div>;
}
