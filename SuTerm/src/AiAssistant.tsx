import { useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Button, Dialog, Notice, TextArea, TextField } from "@mono-ui/core";
import { assistantEndpoint, assistantMessages, assistantProviderFingerprint, assistantQuestionLimit,
  assistantSummary, assistantSummaryLimit, type AssistantTurn } from "./ai-assistant";

interface Props {
  open: boolean;
  onOpenChange(open: boolean): void;
  readTerminalSummary?: () => string | Promise<string>;
}

function reasonText(reason: unknown): string {
  return reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "助手操作未完成。";
}

function AssistantForm({ busy, setBusy, readTerminalSummary }: {
  busy: boolean;
  setBusy(value: boolean): void;
  readTerminalSummary?: Props["readTerminalSummary"];
}) {
  const [turns, setTurns] = useState<AssistantTurn[]>([]);
  const [question, setQuestion] = useState("");
  const [summary, setSummary] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [destination, setDestination] = useState("");
  const operation = useRef(false);
  const form = useRef<HTMLFormElement>(null);

  async function run(action: () => Promise<void>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    try { await action(); }
    catch (reason) { setError(reasonText(reason)); }
    finally { operation.current = false; setBusy(false); }
  }

  function readSummary() {
    if (!readTerminalSummary) return;
    void run(async () => {
      const text = assistantSummary(await readTerminalSummary());
      if (!text.trim()) throw new Error("当前终端没有可用的文本摘要。");
      setSummary(text);
    });
  }

  function send() {
    if (!form.current?.reportValidity()) return;
    const fields = new FormData(form.current);
    const endpoint = assistantEndpoint(String(fields.get("endpoint") ?? "").trim());
    const model = String(fields.get("model") ?? "").trim();
    const apiKey = String(fields.get("apiKey") ?? "").trim();
    void run(async () => {
      if (!endpoint) throw new Error("请输入完整的 HTTPS Chat Completions 网址，路径以 /chat/completions 结尾。");
      if (assistantSummary(summary ?? "") && destination !== endpoint.host) {
        setDestination(endpoint.host);
        throw new Error("发送目标已更新，请核对目标和终端摘要后再次发送。");
      }
      const provider = await assistantProviderFingerprint(endpoint, model, apiKey);
      const messages = assistantMessages(turns, question, summary ?? "", provider);
      const answer = await invoke<string>("assistant_chat_complete", { request: { endpoint: endpoint.href, model, ...(apiKey && { apiKey }), messages } });
      if (typeof answer !== "string" || !answer.trim()) throw new Error("助手没有返回可显示的文本。");
      const displayedQuestion = assistantMessages([], question, "", provider)[0].content;
      setTurns(previous => [...previous.slice(-7), { question: displayedQuestion, answer,
        attachedTerminal: !!assistantSummary(summary ?? ""), providerFingerprint: provider }]);
      setQuestion("");
      setSummary(null);
    });
  }

  return <form ref={form} className="host-form repair-preview" autoComplete="off" onSubmit={event => event.preventDefault()}>
    <div className="host-form-fields">
      <TextField label="Chat Completions 网址" name="endpoint" type="url" placeholder="https://api.example.net/v1/chat/completions"
        required disabled={busy} maxLength={2048} autoComplete="off"
        onChange={event => setDestination(assistantEndpoint(event.target.value.trim())?.host ?? "")} />
      <TextField label="模型名称" name="model" required disabled={busy} maxLength={128} autoComplete="off" />
      <TextField label="API 密钥（可选）" name="apiKey" type="password" maxLength={4096} disabled={busy} autoComplete="off" />
    </div>
    {!!turns.length && <div role="log" aria-label="助手对话" style={{ maxHeight: "16rem", overflowY: "auto", whiteSpace: "pre-wrap" }}>
      {turns.map((turn, index) => <div key={index}>
        <p><strong>你</strong><br />{turn.question}</p>
        <p><strong>助手</strong><br />{turn.answer}</p>
      </div>)}
    </div>}
    <TextArea label="要发送的问题" rows={3} required disabled={busy} value={question}
      maxLength={assistantQuestionLimit} onChange={event => setQuestion(event.target.value)} />
    {summary !== null && <TextArea label="发送前核对终端摘要" rows={5} disabled={busy} value={summary}
      maxLength={assistantSummaryLimit} onChange={event => setSummary(event.target.value)} />}
    {destination && <p className="ssh-hint">发送目标 {destination}</p>}
    {error && <Notice tone="danger" announce>{error}</Notice>}
    <div className="setting-actions">
      {readTerminalSummary && <Button type="button" variant="secondary" disabled={busy} onClick={readSummary}>读取终端摘要</Button>}
      {summary !== null && <Button type="button" variant="secondary" disabled={busy} onClick={() => setSummary(null)}>移除终端摘要</Button>}
      <Button type="button" loading={busy} disabled={!question.trim()} onClick={send}>发送给助手</Button>
    </div>
  </form>;
}

export function AiAssistant({ open, onOpenChange, readTerminalSummary }: Props) {
  const [busy, setBusy] = useState(false);
  return <Dialog open={open} onOpenChange={next => { if (!busy) onOpenChange(next); }} title="AI 助手" size="wide"
    dismissOnOutsidePointer={false} footer={<Button variant="secondary" disabled={busy} onClick={() => onOpenChange(false)}>关闭</Button>}>
    {open && (isTauri() ? <AssistantForm busy={busy} setBusy={setBusy} readTerminalSummary={readTerminalSummary} />
      : <Notice tone="info">在 SuTerm 桌面应用中配置 HTTPS 助手服务。</Notice>)}
  </Dialog>;
}
