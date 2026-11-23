import { useRef, type ChangeEvent } from "react";
import {
  AssistantKnowledgeView,
  type AssistantKnowledgeViewHandle,
} from "./AssistantKnowledgeView";
import { SuTermTooltip } from "./SuTermTooltip";
import { assistantRichDocumentLimitBytes, knowledgeMatchSourceLabel } from "./ai-assistant";
import { formatHistoryBytes } from "./assistant-history";
import {
  deleteAssistantKnowledgeDocument,
  getAssistantKnowledgeDocument,
  importAssistantKnowledgeFile,
  rebuildAssistantKnowledgeEmbeddings,
  refreshAssistantKnowledge,
  saveAssistantKnowledgeNote,
  searchAssistantKnowledge,
  setAssistantKnowledgeAutoRag,
  toggleAssistantKnowledgeDocument,
  useAssistantKnowledge,
} from "./assistant-knowledge";
import { assistantErrorText } from "./assistant-profile";

const knowledgeFileAccept =
  ".pdf,.docx,.xlsx,.csv,.tsv,.md,.markdown,.txt,.log,.conf,.cfg,.ini,.yaml,.yml,.json,.toml,.env,.sh,.ps1,.py,.sql";

export function AssistantKnowledgePanel({
  visible,
  disabled,
}: {
  visible: boolean;
  disabled?: boolean;
}) {
  const knowledge = useAssistantKnowledge(visible);
  const viewRef = useRef<AssistantKnowledgeViewHandle>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function handleImportFiles(event: ChangeEvent<HTMLInputElement>) {
    const fileList = event.target.files;
    const files = fileList ? Array.from(fileList) : [];
    event.target.value = "";
    if (files.length > 0) {
      void viewRef.current?.importFiles(files);
    }
  }

  return (
    <AssistantKnowledgeView
      ref={viewRef}
      status={knowledge.status}
      loading={knowledge.loading}
      rebuildingVectors={knowledge.rebuildingVectors}
      error={knowledge.error}
      disabled={disabled}
      maxFileBytes={assistantRichDocumentLimitBytes}
      hiddenInputs={
        <input
          ref={fileInputRef}
          type="file"
          hidden
          multiple
          accept={knowledgeFileAccept}
          data-testid="knowledge-file-input"
          onChange={handleImportFiles}
        />
      }
      renderTooltip={(content, child) => <SuTermTooltip content={content}>{child}</SuTermTooltip>}
      formatBytes={formatHistoryBytes}
      matchSourceLabel={knowledgeMatchSourceLabel}
      formatError={assistantErrorText}
      onToggleAutoRag={enabled => setAssistantKnowledgeAutoRag(enabled)}
      onRequestImport={() => fileInputRef.current?.click()}
      onImportFile={input => importAssistantKnowledgeFile(input)}
      onLoadDocument={(docId, maxChars) => getAssistantKnowledgeDocument(docId, maxChars)}
      onSaveNote={input => saveAssistantKnowledgeNote(input)}
      onToggleDocument={(docId, enabled) => toggleAssistantKnowledgeDocument(docId, enabled)}
      onDeleteDocument={docId => deleteAssistantKnowledgeDocument(docId)}
      onRebuildVectors={() => rebuildAssistantKnowledgeEmbeddings(false)}
      onSearch={(query, topK) => searchAssistantKnowledge(query, topK)}
      onRetry={() => refreshAssistantKnowledge()}
    />
  );
}
