import { NativeAuthentication } from "./native-view-protocol";
import { NativeDialog as Dialog, useNativeWindows } from "./native-windows";
import { memo, useEffect,useRef,useState, useSyncExternalStore, type FormEvent } from "react";
import {
  Badge,
  Button,
  Notice,
  SelectField,
  TextField,
} from "@sukit/primitives";
import { hostPickerOptions, type Host } from "./hosts";
import { isDesktop } from "./ssh";
import {
  ToolJobManager,
  toolCheckCommand,
  toolResultText,
  type ToolSnapshot,
} from "./tool-runtime";
import "./tool-connection-check.css";
import {useToolPresentation} from './use-tool-presentation';
import type {ToolRequest} from './tool-workflow';

const statusText = {
  starting: "正在启动",
  running: "运行中",
  cancelling: "正在取消",
  finished: "已结束",
};

export const ToolConnectionCheck = memo(function ToolConnectionCheck({
  open,
  onOpenChange,
  hosts,
  manager,
  onPreview,
  request,blocked=false,onPresented=()=>{},
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  hosts: readonly Host[];
  manager: ToolJobManager;
  onPreview: (host: Host) => void;
  request?:ToolRequest;blocked?:boolean;onPresented?:(request:ToolRequest,error?:string)=>void;
}) {
  const allJobs = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const jobs = allJobs.filter(job => job.owner === "check");
  const [hostId, setHostId] = useState("");
  const [error, setError] = useState("");
  const selected = hosts.find((host) => host.id === hostId);
  const [locatedJob,setLocatedJob]=useState(''),jobSections=useRef(new Map<string,HTMLElement>());
  const dialogRef=useToolPresentation(open,request,blocked,value=>{
    if(!value.hostId&&!value.jobId)return;
    if(value.hostId){if(!hosts.some(host=>host.id===value.hostId)&&!value.jobId)return '此主机已失效，请重新选择主机。';setHostId(value.hostId);}
    setLocatedJob(value.jobId??'');
  },onPresented,value=>value.jobId&&!manager.getSnapshot().some(job=>job.id===value.jobId&&job.owner==='check'&&job.host.id===value.hostId)?'此检查记录已释放，请查看当前记录。':value.hostId&&!value.jobId&&!hosts.some(host=>host.id===value.hostId)?'此主机已失效，请重新选择主机。':undefined);
  useEffect(()=>{if(open&&locatedJob&&request?.jobId===locatedJob)jobSections.current.get(locatedJob)?.scrollIntoView({block:'nearest'});},[open,locatedJob,request?.serial]);

  function start() {
    if (!selected) return;
    setError("");
    try {
      let key: string | null = null;
      if (selected.auth === "common") {
        key = localStorage.getItem("suterm.ssh.common-key.v1")?.trim() || null;
        if (!key) throw new Error("请先在 SSH 设置中保存通用私钥路径。");
      }
      manager.start(selected, key);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    }
  }
  function changeOpen(value: boolean) {
    if (!value) manager.cancelAll("check");
    onOpenChange(value);
  }

  return (
    <>
      <Dialog nativeKind="check"
        ref={dialogRef}
        open={open}
        modal={false}
        onOpenChange={changeOpen}
        title="主机诊断"
        description="工具通过共享 SSH 连接的独立通道执行检查，必要时显示统一认证窗口。关闭此面板会取消检查。"
        footer={
          <Button variant="secondary" onClick={() => changeOpen(false)}>
            关闭工具检查
          </Button>
        }
      >
        {open && <>
        <div className="tool-check-form">
          <SelectField
            label="检查主机"
            value={hostId}
            onValueChange={id => { setHostId(id); setLocatedJob(""); }}
            options={[
              { value: "", label: "选择已有主机", disabled: true },
              ...hostPickerOptions(hosts, jobs.map(job => job.host)),
            ]}
          />
          <Button key={JSON.stringify(selected)} onClick={start} disabled={!selected || !isDesktop()}>
            开始检查
          </Button>
          <Button variant="secondary" disabled={!selected} onClick={() => selected && onPreview(selected)}>SSH 有效配置</Button>
        </div>
        <p className="ssh-hint">
          执行 <code>{toolCheckCommand}</code>，总超时 60 秒，包含认证等待。
        </p>
        {!isDesktop() && (
          <Notice tone="warning">
            请使用 SuTerm Windows 桌面应用运行工具连接检查。
          </Notice>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
        <div className="tool-check-jobs" aria-label="工具检查作业">
          {jobs.filter(job => job.host.id === hostId).map((job) => (
            <section
              key={job.id}
              ref={node=>{if(node)jobSections.current.set(job.id,node);else jobSections.current.delete(job.id);}}
              className="tool-check-job"
              aria-label={`${job.host.name} 工具检查`} data-native-located={locatedJob === job.id || undefined} data-native-location-token={locatedJob === job.id ? request?.serial : undefined}
            >
              <div className="tool-check-heading">
                {locatedJob===job.id&&<span role="status">已定位此检查作业</span>}
                <strong>{job.host.name}</strong>
                <Badge>{statusText[job.status]}</Badge>
                {job.status !== "finished" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={job.status === "cancelling"}
                    onClick={() => manager.cancel(job.id)}
                    aria-label={`取消 ${job.host.name} 工具检查`}
                  >
                    取消检查
                  </Button>
                )}
              </div>
              <p className="ssh-hint">{job.host.user}@{job.host.address}:{job.host.port}</p>
              {job.truncated && (
                <p className="ssh-hint" role="status">
                  较早输出已截断，保留最近最多 64 KiB 的原始输出。
                </p>
              )}
              <pre
                className="tool-check-output"
                aria-label={`${job.host.name} 工具输出`}
              >
                {job.output.map((output, index) => (
                  <span key={index} data-stream={output.stream}>
                    {output.text}
                  </span>
                ))}
              </pre>
              {job.error && <Notice tone="danger">{job.error}</Notice>}
              {job.result && (
                <p role="status">
                  {toolResultText(job.result, job.markerFound)}
                </p>
              )}
            </section>
          ))}
        </div>
        <p className="ssh-hint">取消完成表示本地连接资源已清理。</p>
        </>}
      </Dialog>
    </>
  );
});

export const ToolAuthenticationQueue = memo(function ToolAuthenticationQueue({ manager, delegateSftp = false }: { manager: ToolJobManager; delegateSftp?: boolean }) {
  const jobs = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const next = jobs.flatMap(job => job.prompts.map(prompt => ({ job, prompt })))
    .sort((left, right) => left.prompt.order - right.prompt.order)[0];
  return next && !(delegateSftp && next.job.owner === "sftp") ? <ToolAuthentication key={`${next.job.id}:${next.prompt.id}`}
    job={next.job} prompt={next.prompt} manager={manager} /> : null;
});

export function ToolAuthentication({
  job,
  prompt,
  manager,
}: {
  job: ToolSnapshot;
  prompt: { id: string; text: string };
  manager: Pick<ToolJobManager, "respond" | "cancel">;
}) {
  const native = useNativeWindows();
  const [response, setResponse] = useState("");
  const [visible, setVisible] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    if (
      new TextEncoder().encode(response).length > 1023 ||
      /[\0\r\n]/u.test(response)
    ) {
      setError("响应最多 1023 个 UTF-8 字节，不能包含换行或空字符。");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      await manager.respond(job.id, prompt.id, response);
      setResponse("");
    } catch (error) {
      setError(String(error));
      setSubmitting(false);
    }
  }
  if (native.desktop) return <Dialog nativeKind="auth" nativeSource={`${job.id}:${prompt.id}`} nativeAuthOwner={job.owner}
    open dismissOnOutsidePointer={false} onOpenChange={open => { if (!open) manager.cancel(job.id); }}
    title="工具 SSH 认证" description={`${job.label ? `${job.label} · ` : ""}${job.host.name} · ${job.host.user}@${job.host.address}`}>
    <NativeAuthentication promptId={prompt.id} promptText={prompt.text} submitting={submitting} error={error}
      onCancel={() => manager.cancel(job.id)} onRespond={async secret => {
        if (submitting) throw new Error("认证响应正在提交。");
        if (new TextEncoder().encode(secret).length > 1023 || /[\0\r\n]/u.test(secret)) throw new Error("响应最多 1023 个 UTF-8 字节，不能包含换行或空字符。");
        setSubmitting(true); setError("");
        try { await manager.respond(job.id, prompt.id, secret); }
        catch (cause) { setError(String(cause)); throw cause; }
        finally { setSubmitting(false); }
      }} />
  </Dialog>;
  return (
    <Dialog nativeKind="auth"
      open
      dismissOnOutsidePointer={false}
      onOpenChange={(open) => {
        if (!open) manager.cancel(job.id);
      }}
      title="工具 SSH 认证"
      description={`${job.label ? `${job.label} · ` : ""}${job.host.name} · ${job.host.user}@${job.host.address}`}
      footer={
        <>
          <Button variant="secondary" onClick={() => manager.cancel(job.id)}>
            取消此工具作业
          </Button>
          <Button
            type="submit"
            form="tool-authentication"
            disabled={submitting}
          >
            提交响应
          </Button>
        </>
      }
    >
      <pre className="tool-authentication-prompt">{prompt.text}</pre>
      <form id="tool-authentication" onSubmit={(event) => void submit(event)}>
        <TextField
          label="认证响应"
          type={visible ? "text" : "password"}
          value={response}
          autoComplete="off"
          autoFocus
          disabled={submitting}
          onChange={(event) => setResponse(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={visible}
          onClick={() => setVisible((value) => !value)}
        >
          {visible ? "隐藏输入" : "显示输入"}
        </Button>
        {error && <Notice tone="danger">{error}</Notice>}
      </form>
    </Dialog>
  );
}
