import { useRef, useState, type ChangeEvent } from "react";
import { Badge, Button, Checkbox, Notice, TextArea, TextField } from "@sukit/core";
import { BookOpen, Eye, FileUp, Pencil, Plus, Search, Trash2 } from "lucide-react";
import { SuTermTooltip } from "./SuTermTooltip";
import { assistantRichDocumentLimitBytes, knowledgeMatchSourceLabel } from "./ai-assistant";
import { formatHistoryBytes } from "./assistant-history";
import {
  deleteAssistantKnowledgeDocument, getAssistantKnowledgeDocument, importAssistantKnowledgeFile,
  rebuildAssistantKnowledgeEmbeddings, refreshAssistantKnowledge, saveAssistantKnowledgeNote,
  searchAssistantKnowledge, setAssistantKnowledgeAutoRag, toggleAssistantKnowledgeDocument, useAssistantKnowledge,
  type AssistantKnowledgeDocumentSummary, type AssistantKnowledgeHit,
} from "./assistant-knowledge";
import { assistantErrorText } from "./assistant-profile";

const knowledgeFileAccept = ".pdf,.docx,.xlsx,.csv,.tsv,.md,.markdown,.txt,.log,.conf,.cfg,.ini,.yaml,.yml,.json,.toml,.env,.sh,.ps1,.py,.sql";

function fileTypeLabel(fileType: string): string {
  switch (fileType) {
    case "pdf": return "PDF";
    case "docx": return "DOCX";
    case "xlsx": return "XLSX";
    case "csv": return "CSV";
    case "markdown": return "MD";
    default: return "TXT";
  }
}

export function AssistantKnowledgePanel({ visible, disabled }: { visible: boolean; disabled?: boolean }) {
  const knowledge = useAssistantKnowledge(visible);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const newNoteTriggerRef = useRef<HTMLButtonElement>(null);
  const previewCloseRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");

  // Note editor state
  const [noteEditor, setNoteEditor] = useState<{ id: string | null; title: string; content: string } | null>(null);
  // Document preview state
  const [previewDoc, setPreviewDoc] = useState<{ id: string; title: string; content: string; truncated: boolean } | null>(null);
  // Delete confirmation
  const [deletingId, setDeletingId] = useState<string | null>(null);
  // Search tester state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<AssistantKnowledgeHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  const controlsDisabled = Boolean(disabled || busy || knowledge.rebuildingVectors || knowledge.loading);

  function focusKnowledgeControl(target: "new-note" | { docId: string; role: "preview" | "edit" | "delete" }) {
    requestAnimationFrame(() => {
      if (target === "new-note") {
        (newNoteTriggerRef.current ?? containerRef.current)?.focus({ preventScroll: true });
        return;
      }
      const el = containerRef.current?.querySelector<HTMLElement>(
        `[data-kb-focus="${target.docId}:${target.role}"]`,
      ) ?? newNoteTriggerRef.current ?? containerRef.current;
      el?.focus({ preventScroll: true });
    });
  }

  async function handleImportFiles(event: ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    const files = fileList ? Array.from(fileList) : [];
    event.target.value = "";
    if (!files.length || controlsDisabled) return;

    setBusy(true);
    setError("");
    setFeedback("");
    let importedCount = 0;
    const warnings: string[] = [];
    try {
      for (const file of files) {
        if (file.size > assistantRichDocumentLimitBytes) {
          throw new Error(`文件“${file.name}”超过 16 MB 上限。`);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        const res = await importAssistantKnowledgeFile({ fileName: file.name, bytes });
        if (res.embeddingWarning) warnings.push(res.embeddingWarning);
        importedCount++;
      }
      setFeedback(
        warnings.length > 0
          ? `已成功解析并索引 ${importedCount} 篇文档（${warnings[0]}）`
          : `已成功解析并索引 ${importedCount} 篇文档。`,
      );
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function openNoteEditorFor(item?: AssistantKnowledgeDocumentSummary) {
    if (controlsDisabled) return;
    setError("");
    setFeedback("");
    if (!item) {
      setPreviewDoc(null);
      setNoteEditor({ id: null, title: "", content: "" });
      return;
    }
    setBusy(true);
    try {
      const detail = await getAssistantKnowledgeDocument(item.id, 60_000);
      if (!detail) throw new Error("未找到对应的知识库文档。");
      setPreviewDoc(null);
      setNoteEditor({ id: item.id, title: detail.summary.title, content: detail.content });
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function submitNote() {
    if (!noteEditor || controlsDisabled) return;
    const title = noteEditor.title.trim();
    const content = noteEditor.content.trim();
    if (!title || !content) return;
    setBusy(true);
    setError("");
    setFeedback("");
    try {
      const res = await saveAssistantKnowledgeNote({
        id: noteEditor.id,
        title,
        content,
      });
      setNoteEditor(null);
      setFeedback(res.embeddingWarning ?? "知识笔记已保存并更新全文索引。");
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleRebuildVectors() {
    if (controlsDisabled) return;
    setError("");
    setFeedback("");
    try {
      const res = await rebuildAssistantKnowledgeEmbeddings(false);
      setFeedback(
        res.embeddedChunks > 0
          ? `已补全 ${res.embeddedChunks} 个分块的向量索引（${res.status.embeddedChunkCount}/${res.status.chunkCount}）。`
          : `全部分块均已建立向量索引（${res.status.embeddedChunkCount}/${res.status.chunkCount}）。`,
      );
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setError(assistantErrorText(reason));
    }
  }

  async function togglePreview(item: AssistantKnowledgeDocumentSummary) {
    if (previewDoc?.id === item.id) {
      setPreviewDoc(null);
      focusKnowledgeControl({ docId: item.id, role: "preview" });
      return;
    }
    if (controlsDisabled) return;
    setBusy(true);
    setError("");
    try {
      const detail = await getAssistantKnowledgeDocument(item.id, 8_000);
      if (!detail) throw new Error("未找到对应的知识库文档。");
      setNoteEditor(null);
      setPreviewDoc({
        id: item.id,
        title: detail.summary.title,
        content: detail.content,
        truncated: detail.truncated,
      });
      requestAnimationFrame(() => {
        previewCloseRef.current?.focus({ preventScroll: true });
      });
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleEnabled(docId: string, enabled: boolean) {
    if (controlsDisabled) return;
    setBusy(true);
    setError("");
    try {
      await toggleAssistantKnowledgeDocument(docId, enabled);
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete(docId: string) {
    if (controlsDisabled) return;
    setBusy(true);
    setError("");
    try {
      await deleteAssistantKnowledgeDocument(docId);
      setDeletingId(null);
      if (previewDoc?.id === docId) setPreviewDoc(null);
      if (noteEditor?.id === docId) setNoteEditor(null);
      if (searchQuery.trim()) void runSearch(searchQuery);
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setBusy(false);
    }
  }

  async function runSearch(raw = searchQuery) {
    const q = raw.trim();
    if (!q) {
      setSearchHits(null);
      return;
    }
    setSearching(true);
    setError("");
    try {
      const hits = await searchAssistantKnowledge(q, 5);
      setSearchHits(hits);
    } catch (reason) {
      setError(assistantErrorText(reason));
    } finally {
      setSearching(false);
    }
  }

  const { status } = knowledge;

  return <div ref={containerRef} className="ai-assistant-knowledge ui-scroll-area" role="region" aria-label="本地知识库" tabIndex={-1}>
    <input ref={fileInputRef} type="file" hidden multiple accept={knowledgeFileAccept}
      data-testid="knowledge-file-input"
      onChange={event => void handleImportFiles(event)} />

    <div className="ai-assistant-knowledge-toolbar">
      <Checkbox label="提问时自动检索知识库并注入引用" checked={status.autoRag}
        disabled={controlsDisabled}
        onCheckedChange={val => {
          setError("");
          void setAssistantKnowledgeAutoRag(val === true).catch(reason => setError(assistantErrorText(reason)));
        }} />
      <div className="ai-assistant-knowledge-actions">
        <Button type="button" size="sm" variant="secondary" disabled={controlsDisabled}
          onClick={() => fileInputRef.current?.click()}>
          <FileUp size={14} aria-hidden="true" />导入文档
        </Button>
        <Button ref={newNoteTriggerRef} type="button" size="sm" variant="secondary" disabled={controlsDisabled}
          onClick={() => void openNoteEditorFor()}>
          <Plus size={14} aria-hidden="true" />新建笔记
        </Button>
      </div>
      <p className="ai-assistant-knowledge-meta">
        支持 PDF、Word (.docx)、Excel (.xlsx)、CSV、Markdown 与纯文本 · 已启用 {status.enabledCount}/{status.documentCount} 篇（{status.chunkCount} 分块 · {formatHistoryBytes(status.databaseBytes)}）
      </p>
      {status.embeddingEnabled && <div className="ai-assistant-knowledge-hybrid-bar">
        <Badge tone="positive">混合检索 · 向量 {status.embeddedChunkCount}/{status.chunkCount}</Badge>
        {Boolean(status.embeddingModel.trim()) && <span className="ai-assistant-knowledge-meta">{status.embeddingModel}</span>}
        {status.embeddedChunkCount < status.chunkCount && <Button type="button" size="sm" variant="secondary"
          loading={knowledge.rebuildingVectors} disabled={controlsDisabled}
          onClick={() => void handleRebuildVectors()}>补全向量</Button>}
      </div>}
    </div>

    {(knowledge.error || error) && <div className="ai-assistant-history-error">
      <Notice tone="danger" announce>{knowledge.error || error}</Notice>
      {knowledge.error && <Button type="button" size="sm" variant="secondary"
        onClick={() => void refreshAssistantKnowledge()}>重试读取</Button>}
    </div>}
    {feedback && <p role="status" className="ai-assistant-knowledge-feedback">{feedback}</p>}

    {noteEditor && <form className="ai-assistant-knowledge-editor" onSubmit={event => {
      event.preventDefault();
      void submitNote();
    }} onKeyDown={event => {
      if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        if (controlsDisabled) return;
        const editDocId = noteEditor.id;
        setNoteEditor(null);
        focusKnowledgeControl(editDocId ? { docId: editDocId, role: "edit" } : "new-note");
      }
    }}>
      <strong>{noteEditor.id ? "编辑知识笔记" : "新建知识笔记"}</strong>
      <TextField label="笔记标题" required maxLength={100} placeholder="例如：核心网关 502 应急手册"
        autoFocus value={noteEditor.title} disabled={controlsDisabled}
        onChange={event => setNoteEditor(cur => cur && { ...cur, title: event.target.value })} />
      <TextArea label="笔记内容（支持 Markdown # 标题分节）" rows={5} spellCheck={false}
        placeholder={"# 故障现象\n...\n\n# 排查步骤\n..."}
        value={noteEditor.content} disabled={controlsDisabled}
        onChange={event => setNoteEditor(cur => cur && { ...cur, content: event.target.value })} />
      <div className="ai-assistant-history-inline-actions">
        <Button type="button" size="sm" variant="secondary" disabled={controlsDisabled}
          onClick={() => {
            const editDocId = noteEditor.id;
            setNoteEditor(null);
            focusKnowledgeControl(editDocId ? { docId: editDocId, role: "edit" } : "new-note");
          }}>取消</Button>
        <Button type="submit" size="sm" loading={busy}
          disabled={controlsDisabled || !noteEditor.title.trim() || !noteEditor.content.trim()}>保存笔记</Button>
      </div>
    </form>}

    {status.documentCount > 0 && <form className="ai-assistant-knowledge-search" onSubmit={event => {
      event.preventDefault();
      void runSearch();
    }}>
      <TextField label="检索知识库" hideLabel placeholder="检索文档内容、错误码或关键词…"
        value={searchQuery} disabled={searching}
        onChange={event => {
          const val = event.target.value;
          setSearchQuery(val);
          if (!val.trim()) setSearchHits(null);
        }} />
      <Button type="submit" size="sm" variant="secondary" loading={searching} disabled={!searchQuery.trim()}>
        <Search size={13} aria-hidden="true" />检索
      </Button>
    </form>}

    {searchHits !== null && <div className="ai-assistant-knowledge-hits" role="region" aria-label="知识库检索结果">
      <div className="ai-assistant-knowledge-hits-head">
        <strong>检索命中（{searchHits.length}）</strong>
        <Button type="button" size="sm" variant="ghost" onClick={() => { setSearchHits(null); setSearchQuery(""); }}>清除结果</Button>
      </div>
      {searchHits.length === 0 ? <p className="ai-assistant-knowledge-meta">未命中已启用的知识库分块。</p>
        : <ul className="ai-assistant-knowledge-hit-list" role="list">
          {searchHits.map(hit => <li key={hit.chunkId} className="ai-assistant-knowledge-hit">
            <div className="ai-assistant-knowledge-hit-title">
              <div className="ai-assistant-knowledge-hit-heading">
                <strong>《{hit.docTitle}》</strong>
                <Badge tone={hit.matchSource === "hybrid" ? "positive" : hit.matchSource === "vector" ? "accent" : "neutral"}>
                  {knowledgeMatchSourceLabel(hit.matchSource)}
                </Badge>
              </div>
              <span>{hit.sectionTitle}</span>
            </div>
            <pre className="ai-assistant-tool-output"><code>{hit.snippet}</code></pre>
          </li>)}
        </ul>}
    </div>}

    {previewDoc && <div className="ai-assistant-knowledge-preview" role="region" aria-label={`预览 ${previewDoc.title}`}
      tabIndex={-1} onKeyDown={event => {
        if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          event.stopPropagation();
          if (controlsDisabled) return;
          const docId = previewDoc.id;
          setPreviewDoc(null);
          focusKnowledgeControl({ docId, role: "preview" });
        }
      }}>
      <div className="ai-assistant-knowledge-hits-head">
        <strong>预览：《{previewDoc.title}》{previewDoc.truncated ? "（前 8000 字）" : ""}</strong>
        <Button ref={previewCloseRef} type="button" size="sm" variant="ghost" disabled={controlsDisabled}
          onClick={() => {
            const docId = previewDoc.id;
            setPreviewDoc(null);
            focusKnowledgeControl({ docId, role: "preview" });
          }}>关闭预览</Button>
      </div>
      <pre className="ai-assistant-tool-output"><code>{previewDoc.content}</code></pre>
    </div>}

    {knowledge.loading && !status.documents.length ? <p role="status" className="ai-assistant-history-status">正在读取知识库…</p>
      : !status.documents.length ? <div className="ai-assistant-empty">
        <BookOpen size={24} aria-hidden="true" />
        <p>导入运维手册、PDF/Word/Excel 台账或新建笔记，提问时将自动检索并引用来源。</p>
      </div> : <ul className="ai-assistant-history-list" role="list" aria-label="知识库文档列表">
        {status.documents.map(doc => {
          const isDeleting = deletingId === doc.id;
          return <li key={doc.id} className="ai-assistant-history-item">
            <div className="ai-assistant-knowledge-doc-row">
              <div className="ai-assistant-knowledge-doc-main">
                <div className="ai-assistant-knowledge-doc-head">
                  <Checkbox hideLabel label={`启用 ${doc.title}`} checked={doc.enabled}
                    disabled={controlsDisabled}
                    onCheckedChange={val => void handleToggleEnabled(doc.id, val === true)} />
                  <strong className="ai-assistant-history-title">{doc.title}</strong>
                  <Badge tone="neutral">{fileTypeLabel(doc.fileType)}</Badge>
                </div>
                <span className="ai-assistant-history-meta">
                  {doc.chunkCount} 个分块 · {doc.charCount} 字{!doc.enabled ? " · 已暂停检索" : ""}
                </span>
              </div>
              <div className="ai-assistant-history-actions">
                <SuTermTooltip content="预览解析内容">
                  <Button type="button" size="sm" variant="ghost" data-icon-only
                    data-kb-focus={`${doc.id}:preview`}
                    aria-label={`预览 ${doc.title}`} disabled={controlsDisabled}
                    onClick={() => void togglePreview(doc)}>
                    <Eye size={14} aria-hidden="true" />
                  </Button>
                </SuTermTooltip>
                {doc.fileType === "markdown" && <SuTermTooltip content="编辑笔记">
                  <Button type="button" size="sm" variant="ghost" data-icon-only
                    data-kb-focus={`${doc.id}:edit`}
                    aria-label={`编辑 ${doc.title}`} disabled={controlsDisabled}
                    onClick={() => void openNoteEditorFor(doc)}>
                    <Pencil size={14} aria-hidden="true" />
                  </Button>
                </SuTermTooltip>}
                <SuTermTooltip content="删除文档">
                  <Button type="button" size="sm" variant="ghost" data-icon-only
                    data-kb-focus={`${doc.id}:delete`}
                    aria-label={`删除知识文档 ${doc.title}`} disabled={controlsDisabled}
                    onClick={() => setDeletingId(doc.id)}>
                    <Trash2 size={14} aria-hidden="true" />
                  </Button>
                </SuTermTooltip>
              </div>
            </div>
            {isDeleting && <div className="ai-assistant-history-confirm" role="group" aria-label={`确认删除 ${doc.title}`}
              onKeyDown={event => {
                if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                  event.preventDefault();
                  event.stopPropagation();
                  if (controlsDisabled) return;
                  setDeletingId(null);
                  focusKnowledgeControl({ docId: doc.id, role: "delete" });
                }
              }}>
              <span>从知识库删除「{doc.title}」？</span>
              <div className="ai-assistant-history-inline-actions">
                <Button type="button" size="sm" variant="secondary" autoFocus disabled={controlsDisabled}
                  onClick={() => {
                    setDeletingId(null);
                    focusKnowledgeControl({ docId: doc.id, role: "delete" });
                  }}>取消</Button>
                <Button type="button" size="sm" variant="danger" loading={busy} disabled={controlsDisabled}
                  onClick={() => void confirmDelete(doc.id)}>确认删除文档</Button>
              </div>
            </div>}
          </li>;
        })}
      </ul>}
  </div>;
}
