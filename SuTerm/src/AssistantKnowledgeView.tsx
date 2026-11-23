import {
  cloneElement,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { Badge, Button, Checkbox, Notice, TextArea, TextField } from "@sukit/core";
import { BookOpen, Eye, FileUp, Pencil, Plus, Search, Trash2 } from "lucide-react";

export type AssistantKnowledgeMatchSource = "bm25" | "vector" | "hybrid";

export interface AssistantKnowledgeDocumentItem {
  id: string;
  title: string;
  fileName: string;
  fileType: string;
  enabled: boolean;
  charCount: number;
  chunkCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AssistantKnowledgeDocumentContent {
  summary: AssistantKnowledgeDocumentItem;
  content: string;
  truncated: boolean;
}

export interface AssistantKnowledgeStatusData {
  autoRag: boolean;
  embeddingEnabled: boolean;
  embeddingProfileId?: string | null;
  embeddingModel: string;
  embeddedChunkCount: number;
  documentCount: number;
  enabledCount: number;
  chunkCount: number;
  databaseBytes: number;
  budgetBytes?: number;
  documents: readonly AssistantKnowledgeDocumentItem[];
}

export interface AssistantKnowledgeHitItem {
  chunkId: number;
  docId: string;
  docTitle: string;
  fileName: string;
  fileType: string;
  chunkIndex: number;
  sectionTitle: string;
  snippet: string;
  score: number;
  matchSource?: AssistantKnowledgeMatchSource;
}

export interface AssistantKnowledgeSaveNoteInput {
  id?: string | null;
  title: string;
  content: string;
}

export interface AssistantKnowledgeMutationNotice {
  embeddingWarning?: string;
}

export interface AssistantKnowledgeRebuildVectorsResult {
  embeddedChunks: number;
  totalChunks: number;
  status: AssistantKnowledgeStatusData;
}

export interface AssistantKnowledgeViewHandle {
  importFiles(files: readonly File[]): Promise<void>;
}

export interface AssistantKnowledgeViewProps {
  ref?: Ref<AssistantKnowledgeViewHandle>;
  status: AssistantKnowledgeStatusData;
  loading?: boolean;
  rebuildingVectors?: boolean;
  error?: string;
  disabled?: boolean;
  maxFileBytes?: number;
  hiddenInputs?: ReactNode;
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
  formatBytes?: (bytes: number) => string;
  matchSourceLabel?: (source?: AssistantKnowledgeMatchSource) => string;
  formatError?: (reason: unknown) => string;
  onToggleAutoRag(enabled: boolean): Promise<unknown>;
  onRequestImport?: () => void;
  onImportFile?: (input: {
    fileName: string;
    bytes: Uint8Array;
  }) => Promise<AssistantKnowledgeMutationNotice | void>;
  onLoadDocument(
    docId: string,
    maxChars?: number,
  ): Promise<AssistantKnowledgeDocumentContent | null>;
  onSaveNote(
    input: AssistantKnowledgeSaveNoteInput,
  ): Promise<AssistantKnowledgeMutationNotice | void>;
  onToggleDocument(docId: string, enabled: boolean): Promise<unknown>;
  onDeleteDocument(docId: string): Promise<unknown>;
  onRebuildVectors?: () => Promise<AssistantKnowledgeRebuildVectorsResult>;
  onSearch(query: string, topK?: number): Promise<readonly AssistantKnowledgeHitItem[]>;
  onRetry?: () => void | Promise<void>;
}

const defaultMaxFileBytes = 16 * 1024 * 1024;

export function formatKnowledgeFileTypeBadge(fileType: string): string {
  switch (fileType) {
    case "pdf":
      return "PDF";
    case "docx":
      return "DOCX";
    case "xlsx":
      return "XLSX";
    case "csv":
      return "CSV";
    case "markdown":
      return "MD";
    default:
      return "TXT";
  }
}

function defaultFormatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function defaultMatchSourceLabel(source?: AssistantKnowledgeMatchSource): string {
  if (source === "hybrid") return "混合命中";
  if (source === "vector") return "语义向量";
  return "关键词";
}

function defaultFormatError(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message.trim();
  if (typeof reason === "string" && reason.trim()) return reason.trim();
  return "知识库操作失败。";
}

function escapeSelectorValue(val: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(val)
    : val.replace(/["\\]/gu, "\\$&");
}

function isFocusableControl(el: HTMLElement | null | undefined): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  if ("disabled" in el && Boolean((el as HTMLButtonElement | HTMLInputElement).disabled)) {
    return false;
  }
  return true;
}

export function AssistantKnowledgeView({
  ref,
  status,
  loading = false,
  rebuildingVectors = false,
  error = "",
  disabled = false,
  maxFileBytes = defaultMaxFileBytes,
  hiddenInputs,
  renderTooltip,
  formatBytes = defaultFormatBytes,
  matchSourceLabel = defaultMatchSourceLabel,
  formatError = defaultFormatError,
  onToggleAutoRag,
  onRequestImport,
  onImportFile,
  onLoadDocument,
  onSaveNote,
  onToggleDocument,
  onDeleteDocument,
  onRebuildVectors,
  onSearch,
  onRetry,
}: AssistantKnowledgeViewProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const newNoteTriggerRef = useRef<HTMLButtonElement>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const searchFormRef = useRef<HTMLFormElement>(null);
  const searchSeqRef = useRef(0);
  const suppressTooltipFocusRef = useRef(false);

  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [noteEditor, setNoteEditor] = useState<{
    id: string | null;
    title: string;
    content: string;
  } | null>(null);
  const [previewDoc, setPreviewDoc] = useState<{
    id: string;
    title: string;
    content: string;
    truncated: boolean;
  } | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<readonly AssistantKnowledgeHitItem[] | null>(null);
  const [searching, setSearching] = useState(false);

  const controlsDisabled = Boolean(disabled || busy || rebuildingVectors || loading);
  const docIdSet = new Set(status.documents.map(doc => doc.id));

  // Synchronize transient inline/search state when documents are externally removed or cleared
  if (deletingId !== null && !docIdSet.has(deletingId)) {
    setDeletingId(null);
  }
  if (previewDoc !== null && !docIdSet.has(previewDoc.id)) {
    setPreviewDoc(null);
  }
  if (noteEditor !== null && noteEditor.id !== null && !docIdSet.has(noteEditor.id)) {
    setNoteEditor(null);
  }
  if (!loading && status.documentCount === 0) {
    if (searching) setSearching(false);
    if (searchHits !== null) setSearchHits(null);
    if (searchQuery !== "") setSearchQuery("");
  }

  useEffect(() => {
    if (!loading && status.documentCount === 0) {
      ++searchSeqRef.current;
    }
  }, [loading, status.documentCount]);

  function focusQuietly(el: HTMLElement | null | undefined) {
    if (!el) return;
    suppressTooltipFocusRef.current = true;
    try {
      el.focus({ preventScroll: true });
    } finally {
      suppressTooltipFocusRef.current = false;
    }
  }

  const wrapTip = (
    content: string,
    element: ReactElement<{ onFocus?: (event: FocusEvent<HTMLElement>) => void }>,
  ): ReactNode => {
    if (!renderTooltip) return element;
    const originalOnFocus = element.props.onFocus;
    const guarded = cloneElement(element, {
      onFocus(event: FocusEvent<HTMLElement>) {
        if (suppressTooltipFocusRef.current) {
          event.preventDefault();
        }
        originalOnFocus?.(event);
      },
    });
    return renderTooltip(content, guarded);
  };

  function getSearchInput(): HTMLInputElement | null {
    const input = searchFormRef.current?.querySelector<HTMLInputElement>("input") ?? null;
    return isFocusableControl(input) ? input : null;
  }

  function focusKnowledgeControl(
    target: "new-note" | "search" | { docId: string; role: "preview" | "edit" | "delete" },
  ) {
    requestAnimationFrame(() => {
      if (target === "search") {
        const searchInput = getSearchInput();
        if (searchInput) {
          focusQuietly(searchInput);
          return;
        }
      } else if (target !== "new-note") {
        const escaped = escapeSelectorValue(`${target.docId}:${target.role}`);
        const candidate =
          containerRef.current?.querySelector<HTMLElement>(`[data-kb-focus="${escaped}"]`) ?? null;
        if (isFocusableControl(candidate)) {
          focusQuietly(candidate);
          return;
        }
      }
      const newNoteBtn = isFocusableControl(newNoteTriggerRef.current)
        ? newNoteTriggerRef.current
        : null;
      const searchInput = getSearchInput();
      focusQuietly(newNoteBtn ?? searchInput ?? containerRef.current);
    });
  }

  function handleRootKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== "Escape"
      || event.defaultPrevented
      || event.nativeEvent.isComposing
      || event.keyCode === 229
    ) {
      return;
    }

    const hasDeleting = deletingId !== null && docIdSet.has(deletingId);
    const hasNoteEditor = noteEditor !== null;
    const hasPreview = previewDoc !== null && docIdSet.has(previewDoc.id);

    if (!hasDeleting && !hasNoteEditor && !hasPreview) {
      // Allow Escape to bubble to AssistantShell when no inline layer is open
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    if (controlsDisabled) return;

    if (hasDeleting && deletingId !== null) {
      const docId = deletingId;
      setDeletingId(null);
      focusKnowledgeControl({ docId, role: "delete" });
      return;
    }

    if (hasNoteEditor && noteEditor !== null) {
      const editDocId = noteEditor.id;
      setNoteEditor(null);
      focusKnowledgeControl(editDocId ? { docId: editDocId, role: "edit" } : "new-note");
      return;
    }

    if (hasPreview && previewDoc !== null) {
      const docId = previewDoc.id;
      setPreviewDoc(null);
      focusKnowledgeControl({ docId, role: "preview" });
    }
  }

  async function runSearch(raw = searchQuery) {
    const q = raw.trim();
    const seq = ++searchSeqRef.current;
    if (!q) {
      setSearching(false);
      setSearchHits(null);
      return;
    }
    setSearching(true);
    setLocalError("");
    try {
      const hits = await onSearch(q, 5);
      if (seq !== searchSeqRef.current) return;
      setSearchHits(hits);
    } catch (reason) {
      if (seq !== searchSeqRef.current) return;
      setLocalError(formatError(reason));
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  }

  async function importFiles(files: readonly File[]) {
    if (!files.length || controlsDisabled || !onImportFile) return;
    setBusy(true);
    setLocalError("");
    setFeedback("");
    let importedCount = 0;
    const warnings: string[] = [];
    try {
      for (const file of files) {
        if (file.size > maxFileBytes) {
          const maxMb = Math.round((maxFileBytes / (1024 * 1024)) * 10) / 10;
          throw new Error(`文件“${file.name}”超过 ${maxMb} MB 上限。`);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await onImportFile({ fileName: file.name, bytes });
        if (res && res.embeddingWarning) warnings.push(res.embeddingWarning);
        importedCount++;
      }
      setFeedback(
        warnings.length > 0
          ? `已成功解析并索引 ${importedCount} 篇文档（${warnings[0]}）`
          : `已成功解析并索引 ${importedCount} 篇文档。`,
      );
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
    }
  }

  useImperativeHandle(ref, () => ({ importFiles }));

  async function openNoteEditorFor(item?: AssistantKnowledgeDocumentItem) {
    if (controlsDisabled) return;
    setLocalError("");
    setFeedback("");
    if (!item) {
      setDeletingId(null);
      setPreviewDoc(null);
      setNoteEditor({ id: null, title: "", content: "" });
      return;
    }
    setBusy(true);
    try {
      const detail = await onLoadDocument(item.id, 60_000);
      if (!detail) throw new Error("未找到对应的知识库文档。");
      setDeletingId(null);
      setPreviewDoc(null);
      setNoteEditor({ id: item.id, title: detail.summary.title, content: detail.content });
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function submitNote() {
    if (!noteEditor || controlsDisabled) return;
    const editDocId = noteEditor.id;
    const title = noteEditor.title.trim();
    const content = noteEditor.content.trim();
    if (!title || !content) return;
    setBusy(true);
    setLocalError("");
    setFeedback("");
    let saved = false;
    try {
      const res = await onSaveNote({
        id: editDocId,
        title,
        content,
      });
      setNoteEditor(null);
      setFeedback(res?.embeddingWarning ?? "知识笔记已保存并更新全文索引。");
      if (searchQuery.trim()) void runSearch(searchQuery);
      saved = true;
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
      if (saved) {
        focusKnowledgeControl(editDocId ? { docId: editDocId, role: "edit" } : "new-note");
      }
    }
  }

  async function handleRebuildVectors() {
    if (controlsDisabled || !onRebuildVectors) return;
    setLocalError("");
    setFeedback("");
    try {
      const res = await onRebuildVectors();
      setFeedback(
        res.embeddedChunks > 0
          ? `已补全 ${res.embeddedChunks} 个分块的向量索引（${res.status.embeddedChunkCount}/${res.status.chunkCount}）。`
          : `全部分块均已建立向量索引（${res.status.embeddedChunkCount}/${res.status.chunkCount}）。`,
      );
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setLocalError(formatError(reason));
    }
  }

  async function togglePreview(item: AssistantKnowledgeDocumentItem) {
    if (previewDoc?.id === item.id) {
      setPreviewDoc(null);
      focusKnowledgeControl({ docId: item.id, role: "preview" });
      return;
    }
    if (controlsDisabled) return;
    setBusy(true);
    setLocalError("");
    let opened = false;
    try {
      const detail = await onLoadDocument(item.id, 8_000);
      if (!detail) throw new Error("未找到对应的知识库文档。");
      setDeletingId(null);
      setNoteEditor(null);
      setPreviewDoc({
        id: item.id,
        title: detail.summary.title,
        content: detail.content,
        truncated: detail.truncated,
      });
      opened = true;
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
      if (opened) {
        requestAnimationFrame(() => {
          const closeBtn = isFocusableControl(previewCloseRef.current)
            ? previewCloseRef.current
            : null;
          (closeBtn ?? containerRef.current)?.focus({ preventScroll: true });
        });
      }
    }
  }

  async function handleToggleEnabled(docId: string, enabled: boolean) {
    if (controlsDisabled) return;
    setBusy(true);
    setLocalError("");
    try {
      await onToggleDocument(docId, enabled);
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(docId: string) {
    if (controlsDisabled) return;
    const currentIdx = status.documents.findIndex(doc => doc.id === docId);
    const neighborDocId =
      (currentIdx >= 0
        ? (status.documents[currentIdx + 1]?.id ?? status.documents[currentIdx - 1]?.id)
        : undefined) ?? null;

    setBusy(true);
    setLocalError("");
    let deleted = false;
    try {
      await onDeleteDocument(docId);
      setDeletingId(null);
      if (previewDoc?.id === docId) setPreviewDoc(null);
      if (noteEditor?.id === docId) setNoteEditor(null);
      if (searchQuery.trim()) void runSearch(searchQuery);
      deleted = true;
    } catch (reason) {
      setLocalError(formatError(reason));
    } finally {
      setBusy(false);
      if (deleted) {
        focusKnowledgeControl(
          neighborDocId ? { docId: neighborDocId, role: "preview" } : "new-note",
        );
      }
    }
  }

  const displayError = error || localError;

  return (
    <div
      ref={containerRef}
      className="ai-assistant-knowledge ui-scroll-area"
      role="region"
      aria-label="本地知识库"
      tabIndex={-1}
      onKeyDown={handleRootKeyDown}
    >
      {hiddenInputs}

      <div className="ai-assistant-knowledge-toolbar">
        <div className="ai-assistant-knowledge-auto-rag">
          <Checkbox
            label="提问时自动检索知识库并注入引用"
            checked={status.autoRag}
            disabled={controlsDisabled}
            onCheckedChange={val => {
              setLocalError("");
              void onToggleAutoRag(val === true).catch(reason =>
                setLocalError(formatError(reason)),
              );
            }}
          />
        </div>
        <div className="ai-assistant-knowledge-actions">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={controlsDisabled}
            onClick={onRequestImport}
          >
            <FileUp size={14} aria-hidden="true" />
            导入文档
          </Button>
          <Button
            ref={newNoteTriggerRef}
            type="button"
            size="sm"
            variant="secondary"
            disabled={controlsDisabled}
            onClick={() => void openNoteEditorFor()}
          >
            <Plus size={14} aria-hidden="true" />
            新建笔记
          </Button>
        </div>
        <p className="ai-assistant-knowledge-meta">
          支持 PDF、Word (.docx)、Excel (.xlsx)、CSV、Markdown 与纯文本 · 已启用 {status.enabledCount}/
          {status.documentCount} 篇（{status.chunkCount} 分块 · {formatBytes(status.databaseBytes)}）
        </p>
        {status.embeddingEnabled && (
          <div className="ai-assistant-knowledge-hybrid-bar">
            <div className="ai-assistant-knowledge-hybrid-info">
              <Badge tone="positive">
                混合检索 · 向量 {status.embeddedChunkCount}/{status.chunkCount}
              </Badge>
              {Boolean(status.embeddingModel.trim()) && (
                <span className="ai-assistant-knowledge-model" title={status.embeddingModel}>
                  {status.embeddingModel}
                </span>
              )}
            </div>
            {status.embeddedChunkCount < status.chunkCount && onRebuildVectors && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                loading={rebuildingVectors}
                disabled={controlsDisabled}
                onClick={() => void handleRebuildVectors()}
              >
                补全向量
              </Button>
            )}
          </div>
        )}
      </div>

      {displayError && (
        <div className="ai-assistant-history-error">
          <Notice tone="danger" announce>{displayError}</Notice>
          {error && onRetry && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => {
                setLocalError("");
                void onRetry();
              }}
            >
              重试读取
            </Button>
          )}
        </div>
      )}
      {feedback && (
        <p role="status" className="ai-assistant-knowledge-feedback">
          {feedback}
        </p>
      )}

      {noteEditor && (
        <form
          className="ai-assistant-knowledge-editor"
          onSubmit={event => {
            event.preventDefault();
            void submitNote();
          }}
        >
          <strong>{noteEditor.id ? "编辑知识笔记" : "新建知识笔记"}</strong>
          <TextField
            label="笔记标题"
            required
            maxLength={100}
            placeholder="例如：核心网关 502 应急手册"
            autoFocus
            value={noteEditor.title}
            disabled={controlsDisabled}
            onChange={event =>
              setNoteEditor(cur => cur && { ...cur, title: event.target.value })
            }
          />
          <TextArea
            label="笔记内容（支持 Markdown # 标题分节）"
            rows={5}
            spellCheck={false}
            placeholder={"# 故障现象\n...\n\n# 排查步骤\n..."}
            value={noteEditor.content}
            disabled={controlsDisabled}
            onChange={event =>
              setNoteEditor(cur => cur && { ...cur, content: event.target.value })
            }
          />
          <div className="ai-assistant-history-inline-actions">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={controlsDisabled}
              onClick={() => {
                const editDocId = noteEditor.id;
                setNoteEditor(null);
                focusKnowledgeControl(editDocId ? { docId: editDocId, role: "edit" } : "new-note");
              }}
            >
              取消
            </Button>
            <Button
              type="submit"
              size="sm"
              loading={busy}
              disabled={controlsDisabled || !noteEditor.title.trim() || !noteEditor.content.trim()}
            >
              保存笔记
            </Button>
          </div>
        </form>
      )}

      {status.documentCount > 0 && (
        <form
          ref={searchFormRef}
          className="ai-assistant-knowledge-search"
          onSubmit={event => {
            event.preventDefault();
            void runSearch();
          }}
        >
          <TextField
            label="检索知识库"
            hideLabel
            placeholder="检索文档内容、错误码或关键词…"
            value={searchQuery}
            disabled={searching}
            onChange={event => {
              const val = event.target.value;
              setSearchQuery(val);
              if (!val.trim()) {
                ++searchSeqRef.current;
                setSearching(false);
                setSearchHits(null);
              }
            }}
          />
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={searching}
            disabled={!searchQuery.trim()}
          >
            <Search size={13} aria-hidden="true" />
            检索
          </Button>
        </form>
      )}

      {searchHits !== null && (
        <div className="ai-assistant-knowledge-hits" role="region" aria-label="知识库检索结果">
          <div className="ai-assistant-knowledge-hits-head">
            <strong>检索命中（{searchHits.length}）</strong>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                ++searchSeqRef.current;
                setSearching(false);
                setSearchHits(null);
                setSearchQuery("");
                focusKnowledgeControl("search");
              }}
            >
              清除结果
            </Button>
          </div>
          {searchHits.length === 0 ? (
            <p className="ai-assistant-knowledge-meta">未命中已启用的知识库分块。</p>
          ) : (
            <ul className="ai-assistant-knowledge-hit-list" role="list">
              {searchHits.map(hit => (
                <li key={hit.chunkId} className="ai-assistant-knowledge-hit">
                  <div className="ai-assistant-knowledge-hit-title">
                    <div className="ai-assistant-knowledge-hit-heading">
                      <strong>《{hit.docTitle}》</strong>
                      <Badge
                        tone={
                          hit.matchSource === "hybrid"
                            ? "positive"
                            : hit.matchSource === "vector"
                              ? "accent"
                              : "neutral"
                        }
                      >
                        {matchSourceLabel(hit.matchSource)}
                      </Badge>
                    </div>
                    <span>{hit.sectionTitle}</span>
                  </div>
                  <pre className="ai-assistant-tool-output ui-scroll-area" tabIndex={0}>
                    <code>{hit.snippet}</code>
                  </pre>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {previewDoc && (
        <div
          className="ai-assistant-knowledge-preview"
          role="region"
          aria-label={`预览 ${previewDoc.title}`}
          tabIndex={-1}
        >
          <div className="ai-assistant-knowledge-hits-head">
            <strong>
              预览：《{previewDoc.title}》{previewDoc.truncated ? "（前 8000 字）" : ""}
            </strong>
            <Button
              ref={previewCloseRef}
              type="button"
              size="sm"
              variant="ghost"
              disabled={controlsDisabled}
              onClick={() => {
                const docId = previewDoc.id;
                setPreviewDoc(null);
                focusKnowledgeControl({ docId, role: "preview" });
              }}
            >
              关闭预览
            </Button>
          </div>
          <pre className="ai-assistant-tool-output ui-scroll-area" tabIndex={0}>
            <code>{previewDoc.content}</code>
          </pre>
        </div>
      )}

      {loading && !status.documents.length ? (
        <p role="status" className="ai-assistant-history-status">
          正在读取知识库…
        </p>
      ) : !status.documents.length ? (
        <div className="ai-assistant-empty">
          <BookOpen size={24} aria-hidden="true" />
          <p>导入运维手册、PDF/Word/Excel 台账或新建笔记，提问时将自动检索并引用来源。</p>
        </div>
      ) : (
        <ul className="ai-assistant-knowledge-list" role="list" aria-label="知识库文档列表">
          {status.documents.map(doc => {
            const isDeleting = deletingId === doc.id;
            const isPreviewing = previewDoc?.id === doc.id;
            const isEditing = noteEditor?.id === doc.id;
            return (
              <li
                key={doc.id}
                className="ai-assistant-knowledge-item"
                data-disabled={!doc.enabled ? "true" : undefined}
                data-active={isPreviewing || isEditing ? "true" : undefined}
              >
                <div className="ai-assistant-knowledge-doc-row">
                  <div className="ai-assistant-knowledge-doc-check">
                    <Checkbox
                      hideLabel
                      label={`启用 ${doc.title}`}
                      checked={doc.enabled}
                      disabled={controlsDisabled}
                      onCheckedChange={val => void handleToggleEnabled(doc.id, val === true)}
                    />
                  </div>
                  <div className="ai-assistant-knowledge-doc-main">
                    <div className="ai-assistant-knowledge-doc-head">
                      <strong className="ai-assistant-knowledge-doc-title" title={doc.title}>
                        {doc.title}
                      </strong>
                      <span className="ai-assistant-doc-type-badge">
                        {formatKnowledgeFileTypeBadge(doc.fileType)}
                      </span>
                    </div>
                    <span className="ai-assistant-knowledge-doc-meta">
                      {doc.chunkCount} 个分块 · {doc.charCount} 字
                      {!doc.enabled ? " · 已暂停检索" : ""}
                    </span>
                  </div>
                  <div className="ai-assistant-row-actions">
                    <span
                      className="ai-assistant-row-action-slot"
                      data-active={isPreviewing ? "true" : undefined}
                    >
                      {wrapTip(
                        "预览解析内容",
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-icon-only
                          data-kb-focus={`${doc.id}:preview`}
                          aria-label={`预览 ${doc.title}`}
                          aria-pressed={isPreviewing}
                          disabled={controlsDisabled}
                          onClick={() => void togglePreview(doc)}
                        >
                          <Eye size={14} aria-hidden="true" />
                        </Button>,
                      )}
                    </span>
                    {doc.fileType === "markdown" && (
                      <span
                        className="ai-assistant-row-action-slot"
                        data-active={isEditing ? "true" : undefined}
                      >
                        {wrapTip(
                          "编辑笔记",
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            data-icon-only
                            data-kb-focus={`${doc.id}:edit`}
                            aria-label={`编辑 ${doc.title}`}
                            aria-pressed={isEditing}
                            disabled={controlsDisabled}
                            onClick={() => void openNoteEditorFor(doc)}
                          >
                            <Pencil size={14} aria-hidden="true" />
                          </Button>,
                        )}
                      </span>
                    )}
                    <span
                      className="ai-assistant-row-action-slot"
                      data-active={isDeleting ? "true" : undefined}
                    >
                      {wrapTip(
                        "删除文档",
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          data-icon-only
                          data-kb-focus={`${doc.id}:delete`}
                          aria-label={`删除知识文档 ${doc.title}`}
                          disabled={controlsDisabled}
                          onClick={() => {
                            if (deletingId === doc.id) {
                              setDeletingId(null);
                              return;
                            }
                            setPreviewDoc(null);
                            setNoteEditor(null);
                            setDeletingId(doc.id);
                          }}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                        </Button>,
                      )}
                    </span>
                  </div>
                </div>
                {isDeleting && (
                  <div
                    className="ai-assistant-history-confirm"
                    role="group"
                    aria-label={`确认删除 ${doc.title}`}
                  >
                    <span>从知识库删除「{doc.title}」？</span>
                    <div className="ai-assistant-history-inline-actions">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        autoFocus
                        disabled={controlsDisabled}
                        onClick={() => {
                          setDeletingId(null);
                          focusKnowledgeControl({ docId: doc.id, role: "delete" });
                        }}
                      >
                        取消
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="danger"
                        loading={busy}
                        disabled={controlsDisabled}
                        onClick={() => void confirmDelete(doc.id)}
                      >
                        确认删除文档
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
