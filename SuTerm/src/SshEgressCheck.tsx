import { Button, Notice } from "@sukit/primitives";
import { NativeClipboardCopy } from "./native-view-protocol";
interface Measurement {ip: string | null; elapsedMs: number; error: string | null}
export interface SshEgressReport {builtin: Measurement; system: Measurement; matches: boolean; command: string | null}
export function SshEgressCheck({busy, error, report, disabled, dirty, onCheck}: {
  busy: boolean; error: string; report: SshEgressReport | null; disabled: boolean; dirty: boolean; onCheck(): void;
}) {
  return <div className="ssh-egress-check">
    <Button type="button" variant="secondary" size="sm" disabled={disabled || dirty || busy} loading={busy} onClick={onCheck}>核验双端出口 IP</Button>
    <div className="ssh-egress-details">
    <p className="ssh-hint">{dirty ? "请先保存并同步修改后再核验。" : "核验已同步的路由；需已信任各跳主机并支持非交互认证。"}</p>
    {error && <Notice tone="danger">{error}</Notice>}
    {report && <Notice tone={report.matches ? "positive" : "warning"} title={report.matches ? "本次双端出口 IP 100% 一致" : "双端未通过一致性核验"}>
      <p>SuTerm：{report.builtin.ip ?? report.builtin.error} · {report.builtin.elapsedMs} ms</p>
      <p>OpenSSH CLI：{report.system.ip ?? report.system.error} · {report.system.elapsedMs} ms</p>
      {report.command && <><code>{report.command}</code><NativeClipboardCopy label="复制 UFW 放行参考" text={report.command}/>
        <p>先放行此 IP，新开窗口验活，再删除旧规则。网络或跳板变化后请重新核验。</p></>}
    </Notice>}
    </div>
  </div>;
}
