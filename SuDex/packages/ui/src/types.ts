export type WireProtocol =
  | 'openAiResponses'
  | 'openAiChatCompletions'
  | 'anthropicMessages';

export type ReasoningEffort =
  | 'auto'
  | 'none'
  | 'minimal'
  | 'low'
  | 'medium'
  | 'high'
  | 'xhigh'
  | 'max'
  | 'ultra';

export type ReasoningMode =
  | 'none'
  | 'fixedAlwaysOn'
  | 'binaryToggle'
  | 'effortLevels'
  | 'tokenBudget';

export type ModelLifecycle = 'active' | 'deprecated' | 'shutdown' | 'unknown';

export type ApprovalMode = 'confirmWrites' | 'workspaceAuto' | 'fullAccess' | 'planOnly';

export type ForkMode = 'inclusive' | 'retryEdit' | 'summarySeed';

export interface ModelOption {
  id: string;
  label: string;
}

export interface PerModelCapability {
  contextWindow?: number | null;
  maxInputTokens?: number | null;
  maxOutputTokens?: number | null;
  reasoningMode?: ReasoningMode | null;
  supportsReasoning?: boolean | null;
  reasoningEfforts?: ReasoningEffort[];
  defaultEffort?: ReasoningEffort | null;
  supportsVision?: boolean | null;
  supportsTools?: boolean | null;
}

export interface ResolvedModelCapabilities {
  providerFamily: string;
  lifecycle: ModelLifecycle;
  supportsTools: boolean;
  supportsVision: boolean;
  reasoningMode: ReasoningMode;
  supportsReasoning: boolean;
  supportsThinkingToggle: boolean;
  reasoningEfforts: ReasoningEffort[];
  defaultEffort: ReasoningEffort | null;
  contextWindow: number;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  autoCompactPercent: number;
  effectiveContextPercent: number;
  verified: boolean;
}

export type MaxTokensFieldMode = 'auto' | 'maxCompletionTokens' | 'maxTokens';

export type ThinkingWireFormat = 'auto' | 'openAiReasoningEffort' | 'deepSeekThinking';

export interface ProviderCompatConfig {
  supportsDeveloperRole?: boolean | null;
  maxTokensField?: MaxTokensFieldMode;
  thinkingFormat?: ThinkingWireFormat;
  maxOutputTokens?: number | null;
  effortWireMap?: Record<string, string>;
  costMultiplier?: number | null;
}

export interface ModelCapabilities {
  supportsTools: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  contextWindow: number | null;
  perModel?: Record<string, PerModelCapability>;
  compat?: ProviderCompatConfig;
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
  modelCapabilities?: Record<string, PerModelCapability>;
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
  fastMode?: boolean | null;
  contextWindowOverride?: number | null;
  clearContextWindowOverride?: boolean;
}

export interface SetThreadPinnedInput {
  threadId: string;
  pinned: boolean;
}

export interface RenameThreadInput {
  threadId: string;
  title: string;
}

export interface ExportMarkdownInput {
  suggestedFilename: string;
  content: string;
}

export interface ExportMarkdownResult {
  saved: boolean;
  savedPath?: string | null;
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

export type ApprovalChoice =
  | 'approveOnce'
  | 'approveForThread'
  | 'approvePrefix'
  | 'reject';

export type NoticeTone = 'neutral' | 'info' | 'positive' | 'warning' | 'danger';

export interface WorkspaceInfo {
  rootPath: string | null;
  displayName: string | null;
  isGitRepo: boolean;
  gitBranch?: string | null;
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

export interface AskUserOption {
  label: string;
  description?: string | null;
}

export interface AskUserQuestion {
  id: string;
  header?: string | null;
  question: string;
  options: AskUserOption[];
  multiSelect?: boolean;
}

export interface UserQuestionAnswer {
  questionId: string;
  selectedOptions: string[];
  customText?: string | null;
}

export interface RespondUserInput {
  threadId: string;
  requestId: string;
  answers: UserQuestionAnswer[];
  skipped?: boolean;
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

export interface TextAttachmentInput {
  name: string;
  content: string;
}

export interface TextAttachmentMeta {
  id: string;
  name: string;
  byteLen: number;
  lineCount: number;
  previewSnippet: string;
  spillId?: string | null;
}

export interface StepUsageStats {
  inputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens: number;
  reasoningTokens?: number;
  ttftMs?: number | null;
  durationMs?: number | null;
}

export interface ContextUsage {
  lastStepCacheHitPercent?: number | null;
  cacheStatusNote?: string | null;
  estimatedTokens: number;
  contextWindow: number;
  usagePercent: number;
  activeMessageCount: number;
  hasCompactionSummary: boolean;
  anchoredToProviderUsage?: boolean;
  autoCompactTokenLimit?: number | null;
  effectiveContextTokens?: number | null;
  sessionInputTokens?: number;
  sessionCacheReadTokens?: number;
  sessionOutputTokens?: number;
  lastTtftMs?: number | null;
  lastDurationMs?: number | null;
  lastOutputTokens?: number | null;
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
      textAttachments?: TextAttachmentMeta[];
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
      usage?: StepUsageStats | null;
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
      suggestedPrefix?: string | null;
      decision: ApprovalChoice | null;
      cancelled?: boolean;
      createdAt: number;
    }
  | {
      kind: 'userInputRequest';
      id: string;
      turnId: string;
      requestId: string;
      title: string;
      questions: AskUserQuestion[];
      answers?: UserQuestionAnswer[] | null;
      skipped?: boolean;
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
  worktreeBranch?: string | null;
  worktreeBaseRoot?: string | null;
  pinned?: boolean;
  activeProviderId: string;
  activeModelId: string;
  pendingModelSwitch: ModelSelection | null;
  hasLocalHistory: boolean;
  runningTurnId: string | null;
  hasPendingApproval?: boolean;
  lastTurnStatus?: TurnStatus | null;
  queuedCount?: number;
  updatedAt: number;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
  fastMode?: boolean;
}

export type InboxDeliveryMode = 'steer' | 'followUp';

export interface QueuedPromptItem {
  id: string;
  threadId: string;
  clientCommandId: string;
  mode: InboxDeliveryMode;
  text: string;
  contextLabel?: string | null;
  referencedFiles?: string[];
  pinnedSkills?: string[];
  attachments?: ImageAttachmentMeta[];
  textAttachments?: TextAttachmentMeta[];
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
  createdAt: number;
}

export interface EnqueuePromptInput {
  threadId: string;
  clientCommandId: string;
  mode: InboxDeliveryMode;
  text: string;
  contextLabel?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
  referencedFiles?: string[];
  pinnedSkills?: string[];
  attachments?: ImageAttachmentInput[];
  textAttachments?: TextAttachmentInput[];
}

export interface CancelQueuedPromptInput {
  threadId: string;
  queueId: string;
}

export interface ForkThreadInput {
  sourceThreadId: string;
  upToTurnId?: string | null;
  beforeTurn?: boolean;
  mode?: ForkMode;
  title?: string | null;
}

export type TodoStatus = 'pending' | 'inProgress' | 'completed' | 'blocked';

export interface TodoItem {
  id: string;
  content: string;
  status: TodoStatus;
}

export type FileChangeSource = 'fileEdit' | 'shellDetected';

export interface FileNetDiffEntry {
  filePath: string;
  source: FileChangeSource;
  editCount: number;
  addedLines: number;
  removedLines: number;
  unifiedDiff?: string | null;
  canRevertFile: boolean;
  conflictReason?: string | null;
  turnIds: string[];
}

export interface RevertFileInput {
  threadId: string;
  filePath: string;
}

export interface RevertFileResult {
  filePath: string;
  detail: string;
  snapshot: ThreadSnapshot;
}

export interface UndoTurnInput {
  threadId: string;
  turnId: string;
}

export interface UndoTurnResult {
  revertedFiles: string[];
  detail: string;
  snapshot: ThreadSnapshot;
}

export interface ReadFilePreviewInput {
  workspaceRoot?: string | null;
  path: string;
  line?: number | null;
  contextLines?: number | null;
}

export interface FilePreviewLine {
  lineNumber: number;
  text: string;
}

export interface FilePreviewResult {
  path: string;
  totalLines: number;
  startLine: number;
  endLine: number;
  focusLine?: number | null;
  lines: FilePreviewLine[];
}

export interface ThreadSnapshot {
  id: string;
  title: string;
  scopeLabel: string | null;
  workspaceRoot?: string | null;
  worktreeBranch?: string | null;
  worktreeBaseRoot?: string | null;
  pinned?: boolean;
  activeProviderId: string;
  activeModelId: string;
  pendingModelSwitch: ModelSelection | null;
  hasLocalHistory: boolean;
  turns: TurnRecord[];
  items: ConversationItem[];
  queuedPrompts?: QueuedPromptItem[];
  todos?: TodoItem[];
  netFileDiffs?: FileNetDiffEntry[];
  latestSeq: number;
  updatedAt: number;
  reasoningEffort?: ReasoningEffort;
  approvalMode?: ApprovalMode;
  fastMode?: boolean;
  contextWindowOverride?: number | null;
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
  fastMode?: boolean | null;
  contextWindowOverride?: number | null;
  isolateWorktree?: boolean;
}

export interface IsolateThreadWorktreeInput {
  threadId: string;
  branchHint?: string | null;
}

export interface StartTurnInput {
  threadId: string;
  clientCommandId: string;
  text: string;
  contextLabel?: string | null;
  reasoningEffort?: ReasoningEffort | null;
  approvalMode?: ApprovalMode | null;
  referencedFiles?: string[];
  pinnedSkills?: string[];
  attachments?: ImageAttachmentInput[];
  textAttachments?: TextAttachmentInput[];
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
      text?: string | null;
    }
  | {
      type: 'assistantReasoningDelta';
      turnId: string;
      itemId: string;
      delta: string;
      text?: string | null;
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
    }
  | {
      type: 'queueUpdated';
      threadId: string;
      queuedPrompts: QueuedPromptItem[];
    }
  | {
      type: 'planUpdated';
      threadId: string;
      todos: TodoItem[];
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

export type SkillScope = 'project' | 'global';

export interface SkillEntry {
  id: string;
  name: string;
  description: string;
  scope: SkillScope;
  sourceLabel: string;
  rootDir: string;
  skillFilePath: string;
  enabled: boolean;
}

export interface ProjectRuleInfo {
  filename: string;
  path: string;
  charCount: number;
}

export interface WorkspaceCommandInfo {
  name: string;
  description: string;
  scope: SkillScope;
  sourceLabel: string;
  filePath: string;
}

export interface SkillsOverview {
  commands?: WorkspaceCommandInfo[];
  skills: SkillEntry[];
  projectRules: ProjectRuleInfo[];
  workspaceRoot: string | null;
}

export interface PromptPreset {
  id: string;
  name: string;
  description: string;
  content: string;
  isBuiltin: boolean;
}

export interface SavePromptPresetInput {
  id?: string | null;
  name: string;
  description: string;
  content: string;
}

export interface PromptsOverview {
  presets: PromptPreset[];
  activePresetId: string | null;
  projectRules: ProjectRuleInfo[];
}

export type McpTransportKind = 'stdio' | 'streamableHttp';

export type McpApprovalPolicy = 'alwaysAsk' | 'readOnlyHintAuto';

export interface McpToolInfo {
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  disabled: boolean;
}

export interface McpServerProfile {
  id: string;
  name: string;
  transport: McpTransportKind;
  enabled: boolean;
  command: string | null;
  args: string[];
  envKeys: string[];
  env?: Record<string, string>;
  endpoint: string | null;
  hasAuthToken: boolean;
  isLocalLoopback: boolean;
  approvalPolicy: McpApprovalPolicy;
  disabledTools: string[];
  cachedTools: McpToolInfo[];
  lastCheckedAt: number | null;
  lastError: string | null;
}

export interface SaveMcpServerInput {
  id?: string | null;
  name: string;
  transport: McpTransportKind;
  enabled: boolean;
  command?: string | null;
  args: string[];
  env: Record<string, string>;
  endpoint?: string | null;
  authToken?: string | null;
  clearAuthToken?: boolean;
  approvalPolicy: McpApprovalPolicy;
  disabledTools: string[];
}

export interface McpServerTestResult {
  ok: boolean;
  serverId: string;
  latencyMs: number;
  message: string;
  serverInfo: string | null;
  tools: McpToolInfo[];
  checkedAt: number | null;
}

export interface ImportCodexMcpResult {
  importedCount: number;
  importedServerIds: string[];
  importedServerNames: string[];
  skippedNotices: string[];
  message: string;
}

export type GitFileStatusKind =
  | 'modified'
  | 'added'
  | 'deleted'
  | 'renamed'
  | 'untracked'
  | 'conflicted';

export interface GitWorkingTreeFile {
  path: string;
  origPath?: string | null;
  status: GitFileStatusKind;
  staged: boolean;
  unstaged: boolean;
  addedLines: number;
  removedLines: number;
  unifiedDiff?: string | null;
}

export interface GitWorkingTreeOverview {
  isGitRepo: boolean;
  workspaceRoot?: string | null;
  branch?: string | null;
  baseBranch?: string | null;
  aheadOfBase: number;
  worktreeBranch?: string | null;
  worktreeBaseRoot?: string | null;
  files: GitWorkingTreeFile[];
  totalAdded: number;
  totalRemoved: number;
  truncated: boolean;
}

export interface InspectGitWorkingTreeInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
}

export interface GitCommitInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
  paths: string[];
  message: string;
}

export interface GitCommitResult {
  commitSha: string;
  branch?: string | null;
  committedFiles: number;
  summary: string;
  overview: GitWorkingTreeOverview;
}

export interface MergeThreadWorktreeInput {
  threadId: string;
  commitMessage?: string | null;
}

export interface MergeThreadWorktreeResult {
  mergedBranch: string;
  targetBranch: string;
  mergedCommits: number;
  removedWorktree: boolean;
  detail: string;
  snapshot: ThreadSnapshot;
}

export interface WorkspaceScopeInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
}

export interface AllowedPrefixesOverview {
  workspaceRoot?: string | null;
  prefixes: string[];
}

export interface UpdateAllowedPrefixInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
  prefix: string;
}

export interface BackgroundProcessInfo {
  handleId: string;
  pid: number;
  command: string;
  label?: string | null;
  cwd: string;
  status: string;
  exitCode?: number | null;
  elapsedMs: number;
  recentOutput: string;
}

export interface StopBackgroundProcessInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
  handleId: string;
}

export interface PreviewFileApplyInput {
  threadId?: string | null;
  workspaceRoot?: string | null;
  path: string;
  content: string;
}

export interface PreviewFileApplyResult {
  path: string;
  existedBefore: boolean;
  baseSha256: string;
  unifiedDiff: string;
  addedLines: number;
  removedLines: number;
  unchanged: boolean;
}

export interface ApplyFileContentInput {
  threadId: string;
  path: string;
  content: string;
  expectedBaseSha256?: string | null;
}

export interface ApplyFileContentResult {
  path: string;
  existedBefore: boolean;
  addedLines: number;
  removedLines: number;
  detail: string;
  snapshot: ThreadSnapshot;
}

export interface SubscribeOptions {
  afterSeq?: number;
  threadId?: string;
  onEvent: (event: RuntimeEvent) => void;
}

export interface SuDexClient {
  listThreads(): Promise<ThreadSummary[]>;
  historyOverview(): Promise<HistoryOverview>;
  searchHistory(query: string, workspaceRoot?: string | null): Promise<HistorySearchResult>;
  createThread(input?: CreateThreadInput): Promise<ThreadSnapshot>;
  openThread(threadId: string): Promise<ThreadSnapshot>;
  deleteThread(threadId: string): Promise<void>;
  setThreadPinned?(input: SetThreadPinnedInput): Promise<ThreadSummary>;
  renameThread?(input: RenameThreadInput): Promise<ThreadSummary>;
  startTurn(input: StartTurnInput): Promise<StartTurnOutcome>;
  enqueuePrompt?(input: EnqueuePromptInput): Promise<ThreadSnapshot>;
  cancelQueuedPrompt?(input: CancelQueuedPromptInput): Promise<ThreadSnapshot>;
  forkThread?(input: ForkThreadInput): Promise<ThreadSnapshot>;
  isolateThreadWorktree?(input: IsolateThreadWorktreeInput): Promise<ThreadSnapshot>;
  mergeThreadWorktree?(input: MergeThreadWorktreeInput): Promise<MergeThreadWorktreeResult>;
  inspectGitWorkingTree?(input?: InspectGitWorkingTreeInput): Promise<GitWorkingTreeOverview>;
  commitGitChanges?(input: GitCommitInput): Promise<GitCommitResult>;
  listAllowedCommandPrefixes?(input?: WorkspaceScopeInput): Promise<AllowedPrefixesOverview>;
  addAllowedCommandPrefix?(input: UpdateAllowedPrefixInput): Promise<AllowedPrefixesOverview>;
  removeAllowedCommandPrefix?(input: UpdateAllowedPrefixInput): Promise<AllowedPrefixesOverview>;
  clearAllowedCommandPrefixes?(input?: WorkspaceScopeInput): Promise<AllowedPrefixesOverview>;
  listBackgroundProcesses?(input?: WorkspaceScopeInput): Promise<BackgroundProcessInfo[]>;
  stopBackgroundProcess?(input: StopBackgroundProcessInput): Promise<BackgroundProcessInfo>;
  interruptTurn(threadId: string): Promise<ThreadSnapshot>;
  respondApproval(input: RespondApprovalInput): Promise<ThreadSnapshot>;
  respondUserInput?(input: RespondUserInput): Promise<ThreadSnapshot>;
  getWorkspace?(): Promise<WorkspaceInfo>;
  setWorkspace?(input: SetWorkspaceInput): Promise<WorkspaceInfo>;
  pickWorkspaceFolder?(): Promise<string | null>;
  listWorkspaceFiles?(query: string, limit?: number, scope?: WorkspaceScopeInput): Promise<string[]>;
  pickImageFiles?(): Promise<ImageAttachmentInput[]>;
  pickTextFiles?(): Promise<TextAttachmentInput[]>;
  exportMarkdownFile?(input: ExportMarkdownInput): Promise<ExportMarkdownResult>;
  compactThread?(input: CompactThreadInput): Promise<CompactThreadResult>;
  undoActionEdit?(input: UndoActionInput): Promise<ThreadSnapshot>;
  revertFile?(input: RevertFileInput): Promise<RevertFileResult>;
  undoTurnEdits?(input: UndoTurnInput): Promise<UndoTurnResult>;
  readFilePreview?(input: ReadFilePreviewInput): Promise<FilePreviewResult>;
  previewFileApply?(input: PreviewFileApplyInput): Promise<PreviewFileApplyResult>;
  applyFileContent?(input: ApplyFileContentInput): Promise<ApplyFileContentResult>;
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
  listSkills?(scope?: WorkspaceScopeInput): Promise<SkillsOverview>;
  setSkillEnabled?(skillId: string, enabled: boolean, scope?: WorkspaceScopeInput): Promise<SkillsOverview>;
  listPrompts?(scope?: WorkspaceScopeInput): Promise<PromptsOverview>;
  savePromptPreset?(input: SavePromptPresetInput): Promise<PromptsOverview>;
  deletePromptPreset?(presetId: string): Promise<PromptsOverview>;
  setActivePromptPreset?(presetId: string | null): Promise<PromptsOverview>;
  listMcpServers?(): Promise<McpServerProfile[]>;
  saveMcpServer?(input: SaveMcpServerInput): Promise<McpServerProfile>;
  deleteMcpServer?(serverId: string): Promise<void>;
  testMcpServer?(serverId: string): Promise<McpServerTestResult>;
  importCodexMcp?(scope?: WorkspaceScopeInput): Promise<ImportCodexMcpResult>;
  subscribe(options: SubscribeOptions): () => void;
}
