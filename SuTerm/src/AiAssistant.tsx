import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { Badge, Button, DropdownMenu, IconButton, Notice, TextArea } from "@mono-ui/core";
import { AssistantMarkdown } from "./AssistantMarkdown";
import { SuTermTooltip } from "./SuTermTooltip";
import {
  assistantMessages, assistantQuestion, assistantQuestionLimit, assistantSummary, assistantSummaryLimit,
  sameAssistantTarget, type AssistantAttachment, type AssistantAttachmentKind, type AssistantTerminalTarget,
  type AssistantTurn,
} from "./ai-assistant";
import {
  activateAssistantProfile, assistantErrorText, refreshAssistantProfiles, useAssistantProfiles,
  type AssistantActivation, type AssistantProfile,
} from "./assistant-profile";
import "./ai-assistant.css";

interface Props {
  visible: boolean;
  onClose(): void;
  onOpenSettings(): void;
  captureTerminal(kind: AssistantAttachmentKind): AssistantAttachment;
  terminalTarget: AssistantTerminalTarget | null;
  validateTerminalTarget(target: AssistantTerminalTarget): void;
  onDraftCommand(text: string, target: AssistantTerminalTarget): void;
}

type AttachmentPreview = AssistantAttachment & { kind: AssistantAttachmentKind };
type AttachmentSource = Pick<AttachmentPreview, "kind" | "target">;
type TurnOutcome = "complete" | "stopped" | "failed";
type StreamEvent = { text: string } | { done: true };

interface DisplayTurn extends AssistantTurn {
  id: string;
  source: AttachmentSource | null;
}

interface ActiveRequest {
  turn: DisplayTurn;
  done: boolean;
  resolved: boolean;
}

const attachmentLabel = { selection: "终端选区", tail: "终端摘录" } as const;
const transcriptTurnLimit = 8;
const profileChangedMessage = "助手配置已变更，请重新读取后再试。";
const activationChangedMessage = "当前助手配置已切换，请重新选择后再试。";

function cancelRequest(requestId: string) {
  return invoke<void>("assistant_chat_cancel", { requestId });
}

function TurnView({ turn, outcome, target, onDraftCommand }: {
  turn: DisplayTurn;
  outcome?: TurnOutcome;
  target: AssistantTerminalTarget | null;
  onDraftCommand: Props["onDraftCommand"];
}) {
  const draftTarget = turn.source?.target ?? target;
  const canDraft = draftTarget && sameAssistantTarget(draftTarget, target);
  const draftDescription = canDraft ? `放入命令草稿 · ${draftTarget.label}`
    : draftTarget ? "请切回回复关联的终端" : "当前没有可用的终端";
  return <article className="ai-assistant-turn">
    <div className="ai-assistant-question">
      <strong className="ai-assistant-speaker">你</strong>
      <p>{turn.question}</p>
      {turn.source && <div className="ai-assistant-source">
        {attachmentLabel[turn.source.kind]} · {turn.source.target.label}
      </div>}
    </div>
    <div className="ai-assistant-answer">
      <div className="ai-assistant-answer-heading">
        <strong className="ai-assistant-speaker">助手</strong>
        {outcome !== "complete" && <span>{outcome === "stopped" ? "已停止"
          : outcome === "failed" ? "生成失败" : "正在生成…"}</span>}
      </div>
      {turn.answer && <AssistantMarkdown text={turn.answer} allowActions={outcome === "complete"}
        draftDescription={draftDescription} onDraft={canDraft ? text => onDraftCommand(text, draftTarget) : undefined} />}
    </div>
  </article>;
}

function Conversation({ profile, activationEpoch, profileLoading, profileError, switching, draftPresent,
  visible, terminalTarget, captureTerminal, validateTerminalTarget, onDraftCommand }: Pick<Props,
  "visible" | "terminalTarget" | "captureTerminal" | "validateTerminalTarget" | "onDraftCommand"
> & {
  profile: AssistantProfile;
  activationEpoch: AssistantActivation["epoch"];
  profileLoading: boolean;
  profileError: string;
  switching: boolean;
  draftPresent: RefObject<boolean>;
}) {
  const [turns, setTurns] = useState<Array<DisplayTurn & { outcome: TurnOutcome }>>([]);
  const [pending, setPending] = useState<DisplayTurn | null>(null);
  const [question, setQuestion] = useState("");
  const [attachment, setAttachment] = useState<AttachmentPreview | null>(null);
  const [error, setError] = useState("");
  const [scopeError, setScopeError] = useState("");
  const active = useRef<ActiveRequest | null>(null);
  const latestRequestId = useRef<string | null>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const followReply = useRef(true);
  const stale = attachment !== null && !sameAssistantTarget(attachment.target, terminalTarget);
  const profileIssue = profileError || scopeError;
  const profileUnavailable = profileLoading || !!profileIssue;
  const hasDraft = !pending && (!!question.trim() || attachment !== null);

  useLayoutEffect(() => {
    draftPresent.current = hasDraft;
    return () => { draftPresent.current = false; };
  }, [draftPresent, hasDraft]);

  useLayoutEffect(() => () => {
    const request = active.current;
    active.current = null;
    latestRequestId.current = null;
    if (request) void cancelRequest(request.turn.id).catch(() => undefined);
  }, []);

  useLayoutEffect(() => {
    const view = transcript.current;
    if (visible && view && followReply.current) view.scrollTop = view.scrollHeight;
  }, [visible, pending, turns]);

  function readTerminal(kind: AssistantAttachmentKind) {
    if (active.current) return;
    setError("");
    try {
      const captured = captureTerminal(kind);
      const text = assistantSummary(captured.text);
      if (!text.trim()) throw new Error(kind === "selection" ? "请先在当前终端选择文本。" : "当前终端没有可用的文本摘录。");
      setAttachment({ ...captured, text, kind });
    } catch (reason) {
      setError(assistantErrorText(reason));
    }
  }

  function finish(request: ActiveRequest, outcome: TurnOutcome, message = "") {
    if (active.current !== request) return;
    active.current = null;
    setPending(null);
    setTurns(previous => [...previous.slice(1 - transcriptTurnLimit), { ...request.turn, outcome }]);
    if (outcome === "complete") {
      setQuestion("");
      setAttachment(null);
    }
    setError(message);
  }

  function complete(request: ActiveRequest) {
    if (!request.done || !request.resolved) return;
    if (!request.turn.answer.trim()) {
      finish(request, "failed", "助手没有返回可显示的文本。");
    } else {
      finish(request, "complete");
    }
  }

  async function send() {
    if (active.current || stale || profileUnavailable || switching) return;
    setError("");
    let request: ActiveRequest | null = null;
    try {
      const excerpt = assistantSummary(attachment?.text ?? "");
      const source = attachment && excerpt ? { kind: attachment.kind, target: attachment.target } : null;
      const displayedQuestion = assistantQuestion(question);
      const messages = assistantMessages(turns.filter(turn => turn.outcome === "complete"), displayedQuestion, excerpt, profile.connectionRevision);
      const requestId = crypto.randomUUID();
      const stream: ActiveRequest = { done: false, resolved: false, turn: {
        id: requestId, question: displayedQuestion, answer: "", source,
        attachedTerminal: source !== null, profileRevision: profile.connectionRevision,
      } };
      if (attachment) validateTerminalTarget(attachment.target);
      const onEvent = new Channel<StreamEvent>(event => {
        if (active.current !== stream) return;
        if ("done" in event) {
          stream.done = true;
          complete(stream);
        } else {
          stream.turn = { ...stream.turn, answer: stream.turn.answer + event.text };
          setPending(stream.turn);
        }
      });
      request = stream;
      active.current = stream;
      latestRequestId.current = requestId;
      followReply.current = true;
      setPending(stream.turn);
      await invoke<void>("assistant_chat_stream", {
        request: { requestId, profileId: profile.id, revision: profile.connectionRevision, activationEpoch, messages }, onEvent,
      });
      stream.resolved = true;
      complete(stream);
    } catch (reason) {
      const message = assistantErrorText(reason);
      if (!request) setError(message);
      else if (active.current === request && (message === profileChangedMessage || message === activationChangedMessage)) {
        setScopeError(message);
        finish(request, "failed");
      } else finish(request, "failed", message);
    }
  }

  function stop() {
    const request = active.current;
    if (!request) return;
    finish(request, "stopped");
    void cancelRequest(request.turn.id).catch(reason => {
      if (latestRequestId.current === request.turn.id) setError(assistantErrorText(reason));
    });
  }

  return <>
    {profileUnavailable && <div className="ai-assistant-unavailable">
      <Notice tone={profileLoading ? "info" : "danger"} announce>
        {profileLoading ? "正在读取 AI 助手配置…" : profileIssue}
      </Notice>
      {!profileLoading && <Button size="sm" variant="secondary"
        onClick={() => void refreshAssistantProfiles().then(() => setScopeError(""))}>重试读取配置</Button>}
    </div>}
    <div ref={transcript} className="ai-assistant-transcript ui-scroll-area" role="log" aria-label="助手对话"
      aria-busy={!!pending} tabIndex={turns.length || pending ? 0 : undefined} onScroll={event => {
        const view = event.currentTarget;
        if (visible) followReply.current = view.scrollHeight - view.scrollTop - view.clientHeight < 24;
      }}>
      {!turns.length && !pending && <p className="ai-assistant-empty">输入问题开始对话。</p>}
      {turns.map(turn => <TurnView key={turn.id} turn={turn} outcome={turn.outcome}
        target={terminalTarget} onDraftCommand={onDraftCommand} />)}
      {pending && <TurnView turn={pending} target={terminalTarget} onDraftCommand={onDraftCommand} />}
    </div>
    <form className="ai-assistant-compose ui-scroll-area" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      void send();
    }}>
      {attachment && <div className="ai-assistant-attachment">
        <div className="ai-assistant-attachment-heading">
          <strong>{attachmentLabel[attachment.kind]} · {attachment.target.label}</strong>
          <SuTermTooltip content="移除终端附件">
            <IconButton type="button" icon="close" size="sm" variant="ghost" label="移除终端附件"
              disabled={!!pending} onClick={() => { setAttachment(null); setError(""); }} />
          </SuTermTooltip>
        </div>
        <TextArea label="发送前核对终端附件" hideLabel rows={3} spellCheck={false} disabled={!!pending}
          value={attachment.text} maxLength={assistantSummaryLimit} onChange={event => {
            const text = event.target.value;
            setAttachment(previous => previous && { ...previous, text });
          }} />
        {attachment.sourceNote && <p className="ai-assistant-source">{attachment.sourceNote}</p>}
        {stale && <Notice tone="warning" announce>终端或连接已变化。请移除附件，或从当前终端重新获取。</Notice>}
      </div>}
      <TextArea label="要发送的问题" hideLabel placeholder="输入问题" rows={3} value={question} disabled={!!pending}
        maxLength={assistantQuestionLimit} onChange={event => setQuestion(event.target.value)} />
      {error && <Notice tone="danger" announce>{error}</Notice>}
      <div className="ai-assistant-compose-actions">
        {terminalTarget && (!attachment || stale) && <div className="ai-assistant-capture-actions">
          <Button type="button" size="sm" variant="ghost" disabled={!!pending} data-terminal-action="attach"
            onClick={() => readTerminal("selection")}>添加终端选区</Button>
          <Button type="button" size="sm" variant="ghost" disabled={!!pending}
            onClick={() => readTerminal("tail")}>添加终端摘录</Button>
        </div>}
        {pending
          ? <Button key="stop" type="button" size="sm" variant="secondary" onClick={event => {
            event.preventDefault();
            stop();
          }}>停止生成</Button>
          : <Button key="send" type="submit" size="sm" disabled={!assistantQuestion(question) || stale || profileUnavailable || switching}>
            发送给助手
          </Button>}
      </div>
    </form>
  </>;
}

export function AiAssistant({ onClose, onOpenSettings, ...conversationProps }: Props) {
  const { collection: { profiles, defaultId, active }, loading, error } = useAssistantProfiles(conversationProps.visible);
  const [conversationId, setConversationId] = useState(0);
  const [switchConfirmation, setSwitchConfirmation] = useState<{ conversationKey: string; targetId: string } | null>(null);
  const [activating, setActivating] = useState(false);
  const [activationError, setActivationError] = useState("");
  const draftPresent = useRef(false);
  const profileTrigger = useRef<HTMLButtonElement>(null);
  const desktop = isTauri();
  const profile = active && profiles.find(candidate => candidate.id === active.profileId);
  const conversationKey = profile && active ? `${profile.id}:${profile.connectionRevision}:${active.epoch}:${conversationId}` : "";
  const switchTarget = switchConfirmation?.conversationKey === conversationKey
    ? profiles.find(candidate => candidate.id === switchConfirmation.targetId) : undefined;
  const switching = activating || !!switchTarget;
  const canChooseProfile = profiles.length > 0 && !loading && !error;

  async function activate(profileId: string) {
    setActivationError("");
    setActivating(true);
    try {
      await activateAssistantProfile(profileId);
      setSwitchConfirmation(null);
    } catch (reason) {
      setActivationError(assistantErrorText(reason));
    } finally {
      setActivating(false);
    }
  }

  function chooseProfile(profileId: string) {
    if (activating || loading || error || profileId === profile?.id) return;
    setActivationError("");
    if (draftPresent.current) {
      setSwitchConfirmation({ conversationKey, targetId: profileId });
    } else {
      void activate(profileId);
    }
  }

  return <div className="ai-assistant">
    <header className="ai-assistant-heading">
      <h2>AI 助手</h2>
      <div className="ai-assistant-heading-actions">
        {desktop && <>
          <SuTermTooltip content="新对话">
            <IconButton label="新对话" icon="plus" size="sm" variant="ghost" disabled={!profile || switching}
              onClick={() => setConversationId(previous => previous + 1)} />
          </SuTermTooltip>
          <SuTermTooltip content="AI 助手设置">
            <IconButton label="AI 助手设置" icon="settings" size="sm" variant="ghost" onClick={onOpenSettings} />
          </SuTermTooltip>
        </>}
        <SuTermTooltip content="收起 AI 助手">
          <IconButton label="收起 AI 助手" icon="close" size="sm" variant="ghost" onClick={onClose} />
        </SuTermTooltip>
      </div>
    </header>
    {desktop && (profile || canChooseProfile) && <div className="ai-assistant-provider">
      <div className="ai-assistant-provider-name">
        {profile ? <>
          <strong title={profile.name}>{profile.name}</strong>
          {profile.id === defaultId && <Badge>默认</Badge>}
        </> : <strong>请选择要使用的 AI 配置</strong>}
      </div>
      <DropdownMenu align="end" trigger={<Button ref={profileTrigger} type="button" size="sm" variant="secondary"
        disabled={!canChooseProfile} aria-busy={activating || undefined}>
        {profile ? "切换 AI 配置" : "选择 AI 配置"}
      </Button>} items={profiles.map(candidate => {
        const isDefault = candidate.id === defaultId;
        const isCurrent = candidate.id === profile?.id;
        const state = isDefault ? isCurrent ? "（默认 · 当前）" : "（默认）" : isCurrent ? "（当前）" : "";
        return { id: candidate.id, label: `${candidate.name}${state}`, disabled: isCurrent || activating,
          onSelect: () => chooseProfile(candidate.id) };
      })} />
      {profile && <>
        <span className="ai-assistant-provider-detail" title={profile.model}>{profile.model}</span>
        <span className="ai-assistant-provider-detail ai-assistant-provider-address" tabIndex={0}>
          发送目标 {profile.endpoint}
        </span>
      </>}
    </div>}
    {switchTarget && <div className="ai-assistant-switch" role="group" aria-label="确认切换 AI 配置">
      <Notice tone="warning" announce>切换到「{switchTarget.name}」将开启新对话，并清除未发送的问题和终端附件。</Notice>
      <div className="ai-assistant-switch-actions">
        <Button type="button" size="sm" variant="secondary" disabled={activating}
          onClick={() => {
            setSwitchConfirmation(null);
            setActivationError("");
            profileTrigger.current?.focus({ preventScroll: true });
          }}>取消切换</Button>
        <Button type="button" size="sm" disabled={activating || loading || !!error}
          onClick={() => {
            profileTrigger.current?.focus({ preventScroll: true });
            void activate(switchTarget.id);
          }}>确认切换</Button>
      </div>
    </div>}
    {activationError && <div className="ai-assistant-unavailable"><Notice tone="danger" announce>{activationError}</Notice></div>}
    {desktop && profile && active ? <Conversation key={conversationKey} profile={profile} activationEpoch={active.epoch}
      profileLoading={loading} profileError={error} switching={switching} draftPresent={draftPresent} {...conversationProps} />
      : (!desktop || !canChooseProfile) && <div className="ai-assistant-unavailable">
        {!desktop ? <Notice tone="info">请在 SuTerm 桌面应用中使用 AI 助手。</Notice>
          : loading ? <Notice tone="info" announce>正在读取 AI 助手配置…</Notice>
          : error ? <>
            <Notice tone="danger" announce>{error}</Notice>
            <Button size="sm" variant="secondary" onClick={() => void refreshAssistantProfiles()}>重试读取配置</Button>
          </> : <>
            <p>配置服务地址和模型后开始对话。</p>
            <Button size="sm" onClick={onOpenSettings}>配置 AI 助手</Button>
          </>}
      </div>}
  </div>;
}
