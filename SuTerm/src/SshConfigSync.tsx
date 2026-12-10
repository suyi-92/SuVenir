import { Button } from "@sukit/primitives";
import type { Host, SshConfigHost } from "./hosts";
import { routeLabel } from "./ssh-routing";

export function sshConfigSyncView({hosts, configHosts, onEdit, onCreate}: {
  hosts: readonly Host[]; configHosts: readonly SshConfigHost[]; onEdit: (host: Host) => void; onCreate: () => void;
}) {
  return <section data-setting-item="ssh-sync" aria-label="跳板机池">
    <strong>跳板机池</strong>
    <p className="ssh-hint">编辑并保存后同步 SSH config，对新建立的连接生效。</p>
    {hosts.filter(h => h.isJumpHost).map(host => {
      const config = configHosts.find(h => h.alias === host.sshAlias);
      return <div className="ssh-environment-actions" key={host.id}>
        <span>{host.sshAlias || host.name} · {host.jumpDisabled ? "已停用" : routeLabel(config?.route)} · 被 {config?.referencedBy?.filter(v => !/[*!?]/u.test(v) && v !== "全局规则").length ?? 0} 台主机引用</span>
        <Button type="button" size="sm" variant="secondary" onClick={() => onEdit(host)}>编辑跳板 {host.sshAlias || host.name}</Button>
      </div>;
    })}
    <Button type="button" size="sm" variant="secondary" onClick={onCreate}>新建逻辑跳板机</Button>
  </section>;
}
