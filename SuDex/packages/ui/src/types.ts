export type WireProtocol =
  | 'openAiResponses'
  | 'openAiChatCompletions'
  | 'anthropicMessages';

export type ReasoningEffort = 'auto' | 'low' | 'medium' | 'high' | 'xhigh';

export type ApprovalMode = 'confirmWrites' | 'workspaceAuto';

export interface ModelOption {
  id: string;
  label: string;
}

export interface ModelCapabilities {
  supportsTools: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  contextWindow: number | null;
}

export interface ProviderProfile {
  id: string;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  hasApiKey: boolean;
  isLocalLoopback: boolean;
  models: ModelOption[];
  defaultModel: string;
  externalConsentGranted: boolean;
  verifiedAt: number | null;
  capabilities: ModelCapabilities;
}

export interface SaveProviderInput {
  id?: string | null;
  name: string;
  protocol: WireProtocol;
  endpoint: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
  models: ModelOption[];
  defaultModel: string;
  capabilities?: ModelCapabilities | null;
}

export interface ProviderTestResult {
  ok: boolean;
  providerId: string;
  latencyMs: number;
  message: string;
  verifiedAt: number | null;
  resolvedUrl?: string | null;
}

export interface TestProviderDraftInput {
  providerId?: string | null;
  protocol: WireProtocol;
  endpoint: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
  modelId?: string | null;
}

export interface FetchProviderModelsInput {
  providerId?: string | null;
  protocol: WireProtocol;
  endpoint: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
}

export interface FetchModelsResult {
  models: ModelOption[];
  resolvedUrl: string;
  message?: string | null;
}

export interface ImportCodexConfigResult {
  importedCount: number;
  importedProviderIds: string[];
  importedProviderNames: string[];
  activeProviderId?: string | null;
  activeModelId?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  message: string;
}

export interface UpdateThreadSettingsInput {
  threadId: string;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
}

export interface ModelSelection {
  providerId: string;
  modelId: string;
}

export type TurnStatus =
  | 'running'
  | 'completed'
  | 'cancelled'
  | 'interrupted'
  | 'failed';

export type OperationState =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export type ActionState =
  | 'proposed'
  | 'awaitingApproval'
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'unknown';

export type ApprovalChoice = 'approveOnce' | 'approveForThread' | 'reject';

export type NoticeTone = 'neutral' | 'info' | 'positive' | 'warning' | 'danger';

export interface WorkspaceInfo {
  rootPath: string | null;
  displayName: string | null;
  isGitRepo: boolean;
  hasSukitSkill: boolean;
  hasSukitChecker: boolean;
  recentWorkspaces?: string[];
}

export interface SetWorkspaceInput {
  rootPath?: string | null;
}

export interface RespondApprovalInput {
  threadId: string;
  approvalId: string;
  decision: ApprovalChoice;
  expectedPlanDigest?: string | null;
}

export interface ImageAttachmentInput {
  name: string;
  mimeType: string;
  base64Data: string;
}

export interface ImageAttachmentMeta {
  id: string;
  name: string;
  mimeType: string;
  byteLen: number;
  previewDataUrl?: string | null;
}

export interface ContextUsage {
  estimatedTokens: number;
  contextWindow: number;
  usagePercent: number;
  activeMessageCount: number;
  hasCompactionSummary: boolean;
}

export interface CompactThreadInput {
  threadId: string;
  focusNote?: string | null;
}

export interface CompactThreadResult {
  snapshot: ThreadSnapshot;
  compactedCount: number;
  usedModelSummary: boolean;
  note: string;
}

export interface UndoActionInput {
  threadId: string;
  itemId: string;
}

export interface TurnRecord {
  id: string;
  threadId: string;
  clientCommandId: string;
  providerId: string;
  modelId: string;
  status: TurnStatus;
  error: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export type ConversationItem =
  | {
      kind: 'userMessage';
      id: string;
      turnId: string;
      text: string;
      contextLabel: string | null;
      referencedFiles?: string[];
      attachments?: ImageAttachmentMeta[];
      createdAt: number;
    }
  | {
      kind: 'assistantMessage';
      id: string;
      turnId: string;
      text: string;
      reasoningText?: string | null;
      providerId: string;
      modelId: string;
      streaming: boolean;
      interrupted: boolean;
      createdAt: number;
    }
  | {
      kind: 'action';
      id: string;
      turnId: string;
      assistantItemId?: string | null;
      toolCallId: string;
      toolName?: string | null;
      argumentsJson?: string | null;
      verb: string;
      targetLabel: string;
      detail: string | null;
      outputText?: string | null;
      diffPreview?: string | null;
      exitCode?: number | null;
      state: ActionState;
      operationId: string | null;
      artifactRef: string | null;
      undoToken?: string | null;
      undone?: boolean;
      createdAt: number;
    }
  | {
      kind: 'approval';
      id: string;
      turnId: string;
      approvalId: string;
      title: string;
      scopeLabel: string;
      steps: string[];
      planDigest: string;
      diffPreview?: string | null;
      decision: ApprovalChoice | null;
      cancelled?: boolean;
      createdAt: number;
    }
  | {
      kind: 'modelSwitch';
      id: string;
      turnId: string | null;
      fromLabel: string;
      toLabel: string;
      note: string;
      createdAt: number;
    }
  | {
      kind: 'systemNotice';
      id: string;
      turnId: string | null;
      tone: NoticeTone;
      text: string;
      createdAt: number;
    };

export interface ThreadSummary {
  id: string;
  title: string;
  scopeLabel: string | null;
  workspaceRoot?: string | null;
  activeProviderId: string;
  activeModelId: string;
  pendingModelSwitch: ModelSelection | null;
  hasLocalHistory: boolean;
  runningTurnId: string | null;
  updatedAt: number;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
}

export interface ThreadSnapshot {
  id: string;
  title: string;
  scopeLabel: string | null;
  workspaceRoot?: string | null;
  activeProviderId: string;
  activeModelId: string;
  pendingModelSwitch: ModelSelection | null;
  hasLocalHistory: boolean;
  turns: TurnRecord[];
  items: ConversationItem[];
  latestSeq: number;
  updatedAt: number;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
  contextUsage?: ContextUsage | null;
}

export interface CreateThreadInput {
  title?: string | null;
  scopeLabel?: string | null;
  workspaceRoot?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
}

export interface StartTurnInput {
  threadId: string;
  clientCommandId: string;
  text: string;
  contextLabel?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
  referencedFiles?: string[];
  attachments?: ImageAttachmentInput[];
}

export type StartTurnOutcome =
  | {
      status: 'started';
      turn: TurnRecord;
      snapshot: ThreadSnapshot;
    }
  | {
      status: 'deduplicated';
      turn: TurnRecord;
      snapshot: ThreadSnapshot;
    }
  | {
      status: 'destinationConsentRequired';
      threadId: string;
      providerId: string;
      providerName: string;
      endpoint: string;
    };

export interface SelectModelInput {
  threadId: string;
  providerId: string;
  modelId: string;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
}

export interface SelectModelResult {
  appliedImmediately: boolean;
  note: string;
  snapshot: ThreadSnapshot;
}

export type RuntimeEventPayload =
  | {
      type: 'assistantDelta';
      turnId: string;
      itemId: string;
      delta: string;
      text: string;
    }
  | {
      type: 'assistantReasoningDelta';
      turnId: string;
      itemId: string;
      delta: string;
      text: string;
    }
  | {
      type: 'actionOutputDelta';
      turnId: string;
      itemId: string;
      delta: string;
      outputText: string;
    }
  | {
      type: 'itemUpserted';
      item: ConversationItem;
    }
  | {
      type: 'turnUpdated';
      turn: TurnRecord;
    }
  | {
      type: 'threadSummaryUpdated';
      summary: ThreadSummary;
    }
  | {
      type: 'destinationConsentRequired';
      providerId: string;
      providerName: string;
      endpoint: string;
    }
  | {
      type: 'workspaceUpdated';
      workspace: WorkspaceInfo;
    };

export interface RuntimeEvent {
  seq: number;
  threadId: string;
  timestamp: number;
  payload: RuntimeEventPayload;
}

export type HistoryBucket = 'today' | 'yesterday' | 'previous7Days' | 'older';

export interface HistoryGroup {
  bucket: HistoryBucket;
  label: string;
  threads: ThreadSummary[];
}

export interface HistoryOverview {
  groups: HistoryGroup[];
}

export type SearchStrategy = 'fts5Trigram' | 'substringFallback' | 'recentOverview';

export interface HistorySearchHit {
  threadId: string;
  threadTitle: string;
  itemId: string | null;
  snippet: string;
  scopeLabel: string | null;
  workspaceRoot?: string | null;
  updatedAt: number;
}

export interface HistorySearchResult {
  query: string;
  matchStrategy: SearchStrategy;
  hits: HistorySearchHit[];
}

export interface SubscribeOptions {
  afterSeq?: number;
  threadId?: string;
  onEvent: (event: RuntimeEvent) => void;
}

export interface SuDexClient {
  listThreads(): Promise<ThreadSummary[]>;
  historyOverview(): Promise<HistoryOverview>;
  searchHistory(query: string): Promise<HistorySearchResult>;
  createThread(input?: CreateThreadInput): Promise<ThreadSnapshot>;
  openThread(threadId: string): Promise<ThreadSnapshot>;
  deleteThread(threadId: string): Promise<void>;
  startTurn(input: StartTurnInput): Promise<StartTurnOutcome>;
  interruptTurn(threadId: string): Promise<ThreadSnapshot>;
  respondApproval(input: RespondApprovalInput): Promise<ThreadSnapshot>;
  getWorkspace?(): Promise<WorkspaceInfo>;
  setWorkspace?(input: SetWorkspaceInput): Promise<WorkspaceInfo>;
  pickWorkspaceFolder?(): Promise<string | null>;
  listWorkspaceFiles?(query: string, limit?: number): Promise<string[]>;
  pickImageFiles?(): Promise<ImageAttachmentInput[]>;
  compactThread?(input: CompactThreadInput): Promise<CompactThreadResult>;
  undoActionEdit?(input: UndoActionInput): Promise<ThreadSnapshot>;
  selectModel(input: SelectModelInput): Promise<SelectModelResult>;
  updateThreadSettings?(input: UpdateThreadSettingsInput): Promise<ThreadSnapshot>;
  grantExternalDestination(providerId: string): Promise<ProviderProfile>;
  listProviders(): Promise<ProviderProfile[]>;
  saveProvider(input: SaveProviderInput): Promise<ProviderProfile>;
  deleteProvider(providerId: string): Promise<void>;
  testProvider(providerId: string): Promise<ProviderTestResult>;
  testProviderDraft?(input: TestProviderDraftInput): Promise<ProviderTestResult>;
  fetchProviderModels?(input: FetchProviderModelsInput): Promise<FetchModelsResult>;
  importCodexConfig?(): Promise<ImportCodexConfigResult>;
  subscribe(options: SubscribeOptions): () => void;
}
