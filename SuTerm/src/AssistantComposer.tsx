import {
  Fragment,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { Button, IconButton, Notice, TextArea } from "@sukit/core";
import { ArrowUp, ChevronDown, ChevronRight, Slash, Square } from "lucide-react";

export interface AssistantComposerHandle {
  focusEditor(options?: { moveCursorToEnd?: boolean }): void;
}

export interface AssistantComposerContextChip {
  text: string;
  dismissed: boolean;
  onDismiss(): void;
  onRestore(): void;
}

export interface AssistantComposerImageItem {
  id: string;
  name: string;
  sizeLabel: string;
  dataUrl: string;
}

export interface AssistantComposerAttachment {
  key: string;
  title: string;
  meta?: string;
  text: string;
  maxLength?: number;
  sourceNote?: string;
  stale?: boolean;
  staleMessage?: string;
  previewLabel?: string;
  removeLabel?: string;
  onChangeText(nextText: string): void;
  onRemove(): void;
}

export interface AssistantComposerSlashItem {
  key: string;
  optionId: string;
  command: string;
  title: string;
  badge: string;
  builtIn: boolean;
  description?: string;
}

export interface AssistantComposerSlashMenu {
  open: boolean;
  listboxId: string;
  activeIndex: number;
  activeOptionId?: string;
  options: readonly AssistantComposerSlashItem[];
  onActiveIndexChange(index: number): void;
  onSelect(index: number): void;
  onToggle(): void;
  onDismiss(options?: { restoreFocus?: boolean }): void;
}

export interface AssistantComposerAction {
  id: string;
  label: string;
  tooltip?: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  dataAttributes?: Readonly<Record<`data-${string}`, string>>;
  onClick(): void;
}

export interface AssistantComposerProps {
  ref?: Ref<AssistantComposerHandle>;
  value: string;
  placeholder: string;
  maxLength?: number;
  pending: boolean;
  submitDisabled: boolean;
  error?: string;
  hiddenInputs?: ReactNode;
  contextChip?: AssistantComposerContextChip | null;
  attachment?: AssistantComposerAttachment | null;
  images?: readonly AssistantComposerImageItem[];
  maxImages?: number;
  onRemoveImage?: (id: string) => void;
  slashMenu?: AssistantComposerSlashMenu;
  captureActions?: readonly AssistantComposerAction[];
  profilePicker?: ReactNode;
  footerFeedback?: ReactNode;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
  onChange(nextValue: string): void;
  onPaste?: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
  onSubmit(): void;
  onStop(): void;
}

export function AssistantComposer({
  ref,
  value,
  placeholder,
  maxLength,
  pending,
  submitDisabled,
  error,
  hiddenInputs,
  contextChip,
  attachment,
  images,
  maxImages = 4,
  onRemoveImage,
  slashMenu,
  captureActions,
  profilePicker,
  footerFeedback,
  renderTooltip,
  onChange,
  onPaste,
  onSubmit,
  onStop,
}: AssistantComposerProps) {
  const composeRef = useRef<HTMLFormElement>(null);
  const slashMenuRef = useRef<HTMLDivElement>(null);
  const slashTriggerWrapRef = useRef<HTMLSpanElement>(null);
  const editorFieldWrapRef = useRef<HTMLDivElement>(null);

  const currentAttachmentKey = attachment?.key ?? "";
  const currentStale = Boolean(attachment?.stale);
  const [expanded, setExpanded] = useState(() => Boolean(attachment));
  const [prevKey, setPrevKey] = useState(currentAttachmentKey);
  const [prevStale, setPrevStale] = useState(currentStale);

  if (prevKey !== currentAttachmentKey) {
    setPrevKey(currentAttachmentKey);
    setPrevStale(currentStale);
    setExpanded(Boolean(attachment));
  } else if (prevStale !== currentStale) {
    setPrevStale(currentStale);
    if (currentStale) {
      setExpanded(true);
    }
  }

  const attachmentExpanded = Boolean(attachment && expanded);
  const attachmentPreviewLabel = attachment?.previewLabel ?? "发送前核对终端附件";
  const attachmentRemoveLabel = attachment?.removeLabel ?? "移除终端附件";

  const getEditorElement = (): HTMLTextAreaElement | null =>
    editorFieldWrapRef.current?.querySelector("textarea") ?? null;

  function focusEditor(options?: { moveCursorToEnd?: boolean }) {
    const input = getEditorElement();
    input?.focus({ preventScroll: true });
    if (options?.moveCursorToEnd) {
      requestAnimationFrame(() => {
        const current = getEditorElement();
        if (!current) return;
        current.focus({ preventScroll: true });
        const end = current.value.length;
        current.setSelectionRange(end, end);
      });
    }
  }

  useImperativeHandle(ref, () => ({ focusEditor }));

  const slashOpen = Boolean(slashMenu?.open && slashMenu.options.length > 0);
  const latestDismissSlashRef = useRef(slashMenu?.onDismiss);
  latestDismissSlashRef.current = slashMenu?.onDismiss;

  useLayoutEffect(() => {
    const form = composeRef.current;
    if (!slashOpen || !form) {
      form?.style.removeProperty("--ai-slash-avail");
      return;
    }
    const host = form.parentElement;
    const win = form.ownerDocument.defaultView;
    const syncSlashHeight = () => {
      const currentForm = composeRef.current;
      const currentHost = currentForm?.parentElement;
      if (!currentForm || !currentHost) return;
      const composeRect = currentForm.getBoundingClientRect();
      const parentRect = currentHost.getBoundingClientRect();
      const avail = Math.max(88, Math.floor(composeRect.top - parentRect.top - 10));
      currentForm.style.setProperty("--ai-slash-avail", `${avail}px`);
    };
    syncSlashHeight();
    const observer = typeof ResizeObserver === "function"
      ? new ResizeObserver(() => syncSlashHeight())
      : null;
    observer?.observe(form);
    if (host) observer?.observe(host);
    win?.addEventListener("resize", syncSlashHeight);
    return () => {
      observer?.disconnect();
      win?.removeEventListener("resize", syncSlashHeight);
      form.style.removeProperty("--ai-slash-avail");
    };
  }, [slashOpen]);

  useEffect(() => {
    const form = composeRef.current;
    if (!slashOpen || !form) return;
    const doc = form.ownerDocument;
    const handleOutsidePointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Node)) {
        return;
      }
      const target = event.target;
      if (
        slashMenuRef.current?.contains(target)
        || slashTriggerWrapRef.current?.contains(target)
        || editorFieldWrapRef.current?.contains(target)
      ) {
        return;
      }
      latestDismissSlashRef.current?.({ restoreFocus: false });
    };
    doc.addEventListener("pointerdown", handleOutsidePointerDown, true);
    return () => doc.removeEventListener("pointerdown", handleOutsidePointerDown, true);
  }, [slashOpen]);

  const wrapTip = (content: string, element: ReactElement): ReactNode =>
    renderTooltip ? renderTooltip(content, element) : element;

  function handleEditorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      !slashOpen
      || !slashMenu
      || event.nativeEvent.isComposing
      || event.keyCode === 229
    ) {
      return;
    }
    const count = slashMenu.options.length;
    const currentIndex = Math.min(slashMenu.activeIndex, count - 1);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      const nextIdx = (currentIndex + 1) % count;
      slashMenu.onActiveIndexChange(nextIdx);
      const nextOptId = slashMenu.options[nextIdx]?.optionId;
      if (nextOptId) {
        composeRef.current?.ownerDocument.getElementById(nextOptId)?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      const nextIdx = (currentIndex + count - 1) % count;
      slashMenu.onActiveIndexChange(nextIdx);
      const nextOptId = slashMenu.options[nextIdx]?.optionId;
      if (nextOptId) {
        composeRef.current?.ownerDocument.getElementById(nextOptId)?.scrollIntoView({ block: "nearest" });
      }
      return;
    }
    if (
      (event.key === "Enter" || event.key === "Tab")
      && !event.shiftKey
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
    ) {
      event.preventDefault();
      slashMenu.onSelect(currentIndex);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      slashMenu.onDismiss({ restoreFocus: true });
    }
  }

  const hasImages = Boolean(images && images.length > 0);
  const hasRail = Boolean(contextChip || attachment || hasImages);
  const sendLabel = pending ? "停止生成" : "发送给助手";

  return (
    <form
      ref={composeRef}
      className="ai-assistant-compose"
      autoComplete="off"
      onKeyDown={event => {
        if (
          slashOpen
          && slashMenu
          && event.key === "Escape"
          && !event.defaultPrevented
          && !event.nativeEvent.isComposing
          && event.keyCode !== 229
        ) {
          event.preventDefault();
          event.stopPropagation();
          slashMenu.onDismiss({ restoreFocus: true });
        }
      }}
      onSubmit={event => {
        event.preventDefault();
        if (pending || submitDisabled) return;
        onSubmit();
      }}
    >
      {hiddenInputs}
      {slashOpen && slashMenu && (
        <div
          ref={slashMenuRef}
          id={slashMenu.listboxId}
          className="ai-assistant-slash-menu ui-scroll-area"
          role="listbox"
          aria-label="快捷提示词模板列表"
        >
          {slashMenu.options.map((item, idx) => {
            const isActive = idx === Math.min(slashMenu.activeIndex, slashMenu.options.length - 1);
            return (
              <div
                key={item.key}
                id={item.optionId}
                role="option"
                aria-selected={isActive}
                className="ai-assistant-slash-option"
                data-active={isActive || undefined}
                onMouseEnter={() => slashMenu.onActiveIndexChange(idx)}
                onMouseDown={event => event.preventDefault()}
                onClick={() => slashMenu.onSelect(idx)}
              >
                <div className="ai-assistant-slash-option-head">
                  <code className="ai-assistant-slash-cmd">/{item.command}</code>
                  <strong className="ai-assistant-slash-title">{item.title}</strong>
                  <span className="ai-assistant-slash-badge" data-builtin={item.builtIn ? "true" : "false"}>
                    {item.badge}
                  </span>
                </div>
                {item.description && <span className="ai-assistant-slash-desc">{item.description}</span>}
              </div>
            );
          })}
        </div>
      )}
      <div className="ai-assistant-compose-scroll ui-scroll-area">
        {error && (
          <div className="ai-assistant-compose-error">
            <Notice tone="danger" announce>{error}</Notice>
          </div>
        )}
        <div className="ai-assistant-editor">
          {hasRail && (
            <div className="ai-assistant-composer-rail">
              {(contextChip || attachment) && (
                <div className="ai-assistant-chip-row">
                  {contextChip && (
                    !contextChip.dismissed ? (
                      <div className="ai-assistant-chip" role="region" aria-label="当前会话信息">
                        <span className="ai-assistant-chip-dot" aria-hidden="true" />
                        <span className="ai-assistant-chip-text" title={contextChip.text}>
                          {contextChip.text}
                        </span>
                        <span className="ai-assistant-chip-close">
                          {wrapTip(
                            "取消本次会话信息",
                            <IconButton
                              type="button"
                              icon="close"
                              size="sm"
                              variant="ghost"
                              label="取消本次会话信息"
                              disabled={pending}
                              onClick={contextChip.onDismiss}
                            />,
                          )}
                        </span>
                      </div>
                    ) : (
                      <div className="ai-assistant-chip" data-muted="true">
                        <span className="ai-assistant-chip-text">本次不附带会话信息</span>
                        <span className="ai-assistant-chip-restore">
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={pending}
                            onClick={contextChip.onRestore}
                          >
                            恢复
                          </Button>
                        </span>
                      </div>
                    )
                  )}
                  {attachment && (
                    <div
                      className="ai-assistant-chip"
                      data-kind="attachment"
                      data-expanded={attachmentExpanded || undefined}
                      data-stale={attachment.stale || undefined}
                    >
                      <span className="ai-assistant-chip-toggle">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-expanded={attachmentExpanded}
                          aria-label={attachmentExpanded ? "收起附件预览" : "展开附件预览"}
                          onClick={() => setExpanded(prev => !prev)}
                        >
                          <span className="ai-assistant-chip-toggle-inner">
                            <span className="ai-assistant-chip-chevron" aria-hidden="true">
                              {attachmentExpanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                            </span>
                            <span className="ai-assistant-chip-title" title={attachment.title}>
                              {attachment.title}
                            </span>
                            {attachment.meta && (
                              <span className="ai-assistant-chip-meta">{attachment.meta}</span>
                            )}
                          </span>
                        </Button>
                      </span>
                      <span className="ai-assistant-chip-close">
                        {wrapTip(
                          attachmentRemoveLabel,
                          <IconButton
                            type="button"
                            icon="close"
                            size="sm"
                            variant="ghost"
                            label={attachmentRemoveLabel}
                            disabled={pending}
                            onClick={attachment.onRemove}
                          />,
                        )}
                      </span>
                    </div>
                  )}
                </div>
              )}
              {attachment && attachmentExpanded && (
                <div className="ai-assistant-attachment-drawer">
                  <div className="ai-assistant-attachment-field">
                    <TextArea
                      label={attachmentPreviewLabel}
                      hideLabel
                      rows={2}
                      spellCheck={false}
                      disabled={pending}
                      value={attachment.text}
                      maxLength={attachment.maxLength}
                      onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
                        attachment.onChangeText(event.target.value)
                      }
                    />
                  </div>
                  {attachment.sourceNote && (
                    <p className="ai-assistant-attachment-note" title={attachment.sourceNote}>
                      {attachment.sourceNote}
                    </p>
                  )}
                </div>
              )}
              {attachment?.stale && (
                <div className="ai-assistant-attachment-warning">
                  <Notice tone="warning" announce>
                    {attachment.staleMessage ?? "终端或连接已变化。请移除附件，或从当前终端重新获取。"}
                  </Notice>
                </div>
              )}
              {images && images.length > 0 && (
                <div className="ai-assistant-image-strip" role="region" aria-label="待发送图片附件">
                  <span className="ai-assistant-image-count">
                    图片附件 · 已选 {images.length}/{maxImages} 张
                  </span>
                  <ul className="ai-assistant-image-list" role="list">
                    {images.map(img => (
                      <li
                        key={img.id}
                        className="ai-assistant-image-item"
                        title={`${img.name} (${img.sizeLabel})`}
                      >
                        <img className="ai-assistant-image-thumb" src={img.dataUrl} alt={img.name} />
                        <span className="ai-assistant-image-name">{img.name}</span>
                        <span className="ai-assistant-chip-close">
                          {wrapTip(
                            `移除图片 ${img.name}`,
                            <IconButton
                              type="button"
                              icon="close"
                              size="sm"
                              variant="ghost"
                              label={`移除图片 ${img.name}`}
                              disabled={pending}
                              onClick={() => onRemoveImage?.(img.id)}
                            />,
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
          <div ref={editorFieldWrapRef} className="ai-assistant-editor-field">
            <TextArea
              label="要发送的问题"
              hideLabel
              aria-controls={slashOpen && slashMenu ? slashMenu.listboxId : undefined}
              aria-activedescendant={slashOpen && slashMenu ? slashMenu.activeOptionId : undefined}
              placeholder={placeholder}
              rows={2}
              value={value}
              disabled={pending}
              maxLength={maxLength}
              onKeyDown={handleEditorKeyDown}
              onPaste={onPaste}
              onChange={event => onChange(event.target.value)}
            />
          </div>
          <div className="ai-assistant-editor-toolbar">
            <div className="ai-assistant-capture-actions">
              {slashMenu && (
                <span ref={slashTriggerWrapRef} className="ai-assistant-slash-trigger">
                  {wrapTip(
                    "插入 / 快捷提示词模板",
                    <Button
                      type="button"
                      size="sm"
                      variant={slashOpen ? "secondary" : "ghost"}
                      data-icon-only
                      aria-label="快捷提示词模板"
                      aria-haspopup="listbox"
                      aria-expanded={slashOpen}
                      aria-controls={slashOpen ? slashMenu.listboxId : undefined}
                      disabled={pending}
                      onClick={slashMenu.onToggle}
                    >
                      <Slash size={15} aria-hidden="true" />
                    </Button>,
                  )}
                </span>
              )}
              {captureActions?.map(action => (
                <Fragment key={action.id}>
                  {wrapTip(
                    action.tooltip ?? action.label,
                    <Button
                      type="button"
                      size="sm"
                      variant={action.active ? "secondary" : "ghost"}
                      data-icon-only
                      aria-label={action.label}
                      disabled={Boolean(pending || action.disabled)}
                      onClick={action.onClick}
                      {...action.dataAttributes}
                    >
                      {action.icon}
                    </Button>,
                  )}
                </Fragment>
              ))}
            </div>
            {profilePicker}
            {wrapTip(
              sendLabel,
              <Button
                type={pending ? "button" : "submit"}
                size="sm"
                variant={pending ? "secondary" : "primary"}
                data-icon-only
                aria-label={sendLabel}
                disabled={!pending && submitDisabled}
                onClick={event => {
                  // A second click at the same position must not act on the newly changed action.
                  if (event.detail > 1 || pending) event.preventDefault();
                  if (pending && event.detail <= 1) onStop();
                }}
              >
                {pending ? (
                  <Square size={12} fill="currentColor" aria-hidden="true" />
                ) : (
                  <ArrowUp size={17} aria-hidden="true" />
                )}
              </Button>,
            )}
          </div>
        </div>
        {footerFeedback}
      </div>
    </form>
  );
}
