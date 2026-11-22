import { type KeyboardEvent, type ReactElement, type ReactNode, type RefObject } from "react";
import { Button, DropdownMenu, IconButton } from "@sukit/core";
import { ArrowLeft, BookOpen, ChevronDown, History } from "lucide-react";

export type AssistantShellSubview = "chat" | "knowledge" | "history";

export interface AssistantShellModeOption<TMode extends string = string> {
  id: TMode;
  shortLabel: string;
  menuLabel: string;
  description: string;
}

export interface AssistantShellModeConfig<TMode extends string = string> {
  value: TMode;
  options: readonly AssistantShellModeOption<TMode>[];
  disabled?: boolean;
  onChange(nextMode: TMode): void;
}

export interface AssistantShellProps<TMode extends string = string> {
  title?: string;
  subview?: AssistantShellSubview;
  subviewTitles?: Partial<Record<Exclude<AssistantShellSubview, "chat">, string>>;
  onBackToChat?: () => void;
  mode?: AssistantShellModeConfig<TMode> | null;
  showDesktopActions?: boolean;
  actionsDisabled?: boolean;
  knowledgeTriggerRef?: RefObject<HTMLButtonElement | null>;
  historyTriggerRef?: RefObject<HTMLButtonElement | null>;
  onToggleKnowledge?: () => void;
  onToggleHistory?: () => void;
  onNewConversation?: () => void;
  onOpenSettings?: () => void;
  onClose?: () => void;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
  children: ReactNode;
}

const defaultSubviewTitles: Record<Exclude<AssistantShellSubview, "chat">, string> = {
  knowledge: "本地知识库",
  history: "历史会话",
};

export function AssistantShell<TMode extends string = string>({
  title = "AI 助手",
  subview = "chat",
  subviewTitles,
  onBackToChat,
  mode,
  showDesktopActions = false,
  actionsDisabled = false,
  knowledgeTriggerRef,
  historyTriggerRef,
  onToggleKnowledge,
  onToggleHistory,
  onNewConversation,
  onOpenSettings,
  onClose,
  renderTooltip,
  children,
}: AssistantShellProps<TMode>) {
  const isSubview = subview !== "chat";
  const knowledgeOpen = subview === "knowledge";
  const historyOpen = subview === "history";
  const headingText = isSubview
    ? (subviewTitles?.[subview] ?? defaultSubviewTitles[subview])
    : title;
  const activeModeOption = mode?.options.find(item => item.id === mode.value);

  const wrapTip = (content: string, element: ReactElement): ReactNode =>
    renderTooltip ? renderTooltip(content, element) : element;

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      isSubview
      && !actionsDisabled
      && event.key === "Escape"
      && !event.defaultPrevented
      && !event.nativeEvent.isComposing
      && event.keyCode !== 229
    ) {
      event.preventDefault();
      onBackToChat?.();
    }
  }

  return (
    <div className="ai-assistant" onKeyDown={handleKeyDown}>
      <header className="ai-assistant-heading">
        <div className="ai-assistant-heading-title">
          {isSubview && (
            <div className="ai-assistant-back-action">
              {wrapTip(
                "返回对话",
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={actionsDisabled}
                  aria-label="返回对话"
                  onClick={onBackToChat}
                >
                  <span className="ai-assistant-back-label">
                    <ArrowLeft size={13} aria-hidden="true" />
                    <span>返回对话</span>
                  </span>
                </Button>,
              )}
            </div>
          )}
          <h2>{headingText}</h2>
          {!isSubview && mode && (
            <div className="ai-assistant-mode-picker">
              <DropdownMenu
                side="bottom"
                align="start"
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={mode.disabled}
                    aria-label="切换助手模式"
                    aria-description={activeModeOption?.description}
                  >
                    <span className="ai-assistant-mode-label">
                      <span>{activeModeOption?.shortLabel ?? mode.value}</span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </span>
                  </Button>
                }
                items={mode.options.map(option => ({
                  id: option.id,
                  label: option.menuLabel,
                  disabled: option.id === mode.value,
                  onSelect: () => mode.onChange(option.id),
                }))}
              />
            </div>
          )}
        </div>
        <div className="ai-assistant-heading-actions">
          {showDesktopActions && (
            <>
              {wrapTip(
                knowledgeOpen ? "返回对话" : "本地知识库",
                <Button
                  ref={knowledgeTriggerRef}
                  type="button"
                  size="sm"
                  variant={knowledgeOpen ? "secondary" : "ghost"}
                  data-icon-only
                  aria-label="知识库"
                  aria-pressed={knowledgeOpen}
                  disabled={actionsDisabled}
                  onClick={onToggleKnowledge}
                >
                  <BookOpen size={15} aria-hidden="true" />
                </Button>,
              )}
              {wrapTip(
                historyOpen ? "返回对话" : "历史会话",
                <Button
                  ref={historyTriggerRef}
                  type="button"
                  size="sm"
                  variant={historyOpen ? "secondary" : "ghost"}
                  data-icon-only
                  aria-label="历史会话"
                  aria-pressed={historyOpen}
                  disabled={actionsDisabled}
                  onClick={onToggleHistory}
                >
                  <History size={15} aria-hidden="true" />
                </Button>,
              )}
              {wrapTip(
                "新对话",
                <IconButton
                  label="新对话"
                  icon="plus"
                  size="sm"
                  variant="ghost"
                  disabled={actionsDisabled}
                  onClick={onNewConversation}
                />,
              )}
              {wrapTip(
                "AI 助手设置",
                <IconButton
                  label="AI 助手设置"
                  icon="settings"
                  size="sm"
                  variant="ghost"
                  onClick={onOpenSettings}
                />,
              )}
            </>
          )}
          {wrapTip(
            "收起 AI 助手",
            <IconButton label="收起 AI 助手" icon="close" size="sm" variant="ghost" onClick={onClose} />,
          )}
        </div>
      </header>
      {children}
    </div>
  );
}
