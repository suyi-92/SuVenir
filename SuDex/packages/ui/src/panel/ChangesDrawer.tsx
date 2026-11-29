import type React from 'react';
import { Check, Eye, FileCode2, FileDiff, GitBranch, RefreshCw, X } from 'lucide-react';
import {
  Badge,
  Button,
  EmptyState,
  IconButton,
  Inline,
  Notice,
  SegmentedControl,
  Spinner,
  Text,
  type useToast,
} from '@sukit/primitives';
import { ArtifactPreviewPane, type ThreadArtifactItem } from './ArtifactPreviewPane.tsx';
import { DiffViewerCard, type DiffRenderMode } from './DiffSplitView.tsx';
import { GitWorkingTreePane } from './GitWorkingTreePane.tsx';
import type {
  ApprovalMode,
  ConversationItem,
  FilePreviewResult,
  GitWorkingTreeOverview,
  PreviewFileApplyResult,
  SuDexClient,
  FileNetDiffEntry,
} from '../types.ts';

export type ChangesDrawerTab = 'net' | 'git' | 'steps' | 'preview' | 'artifact';

export interface CodeApplyDraft {
  path: string;
  content: string;
  preview: PreviewFileApplyResult | null;
  loading: boolean;
  applying: boolean;
  error: string | null;
}

interface ChangesDrawerProps {
  client: SuDexClient;
  changesDrawerTab: ChangesDrawerTab;
  setChangesDrawerTab: (tab: ChangesDrawerTab) => void;
  setChangesDrawerOpen: (open: boolean) => void;
  diffRenderMode: DiffRenderMode;
  setDiffRenderMode: (mode: DiffRenderMode) => void;
  previewContainerRef: React.Ref<HTMLDivElement>;
  gitOverview: GitWorkingTreeOverview | null;
  gitFileCount: number;
  gitLoading: boolean;
  gitCommitting: boolean;
  gitMerging: boolean;
  gitError: string | null;
  refreshGitWorkingTree: () => Promise<void>;
  handleCommitGitChanges: (paths: string[], message: string) => Promise<void>;
  handleMergeThreadWorktree: (commitMessage?: string | null) => Promise<void>;
  selectedArtifact: ThreadArtifactItem | null;
  jumpToTranscriptItem: (itemId: string) => void;
  toast: ReturnType<typeof useToast>['toast'];
  codeApplyDraft: CodeApplyDraft | null;
  setCodeApplyDraft: (draft: CodeApplyDraft | null) => void;
  handleConfirmApplyCodeBlock: () => Promise<void>;
  approvalMode: ApprovalMode;
  isStreaming: boolean;
  isAwaitingApproval: boolean;
  compacting: boolean;
  filePreview: FilePreviewResult | null;
  filePreviewLoading: boolean;
  filePreviewError: string | null;
  handleOpenFileRef: (path: string, line: number | null) => Promise<void>;
  changesCount: number;
  threadDiffActions: Extract<ConversationItem, { kind: 'action' }>[];
  netFileDiffs: FileNetDiffEntry[];
  undoingItemId: string | null;
  revertingFilePath: string | null;
  undoingTurnId: string | null;
  handleRevertFile: (filePath: string) => Promise<void>;
}

export function ChangesDrawer({
  client,
  changesDrawerTab,
  setChangesDrawerTab,
  setChangesDrawerOpen,
  diffRenderMode,
  setDiffRenderMode,
  previewContainerRef,
  gitOverview,
  gitFileCount,
  gitLoading,
  gitCommitting,
  gitMerging,
  gitError,
  refreshGitWorkingTree,
  handleCommitGitChanges,
  handleMergeThreadWorktree,
  selectedArtifact,
  jumpToTranscriptItem,
  toast,
  codeApplyDraft,
  setCodeApplyDraft,
  handleConfirmApplyCodeBlock,
  approvalMode,
  isStreaming,
  isAwaitingApproval,
  compacting,
  filePreview,
  filePreviewLoading,
  filePreviewError,
  handleOpenFileRef,
  changesCount,
  threadDiffActions,
  netFileDiffs,
  undoingItemId,
  revertingFilePath,
  undoingTurnId,
  handleRevertFile,
}: ChangesDrawerProps) {
  return (
    <aside
      className="sudex-changes-drawer"
      data-wide={
        diffRenderMode === 'split' ||
        changesDrawerTab === 'artifact' ||
        changesDrawerTab === 'git' ||
        Boolean(codeApplyDraft)
          ? 'true'
          : undefined
      }
      data-testid="sudex-changes-drawer"
      aria-label="本会话代码变更与源码预览"
    >
      <div className="sudex-changes-drawer-head">
        <Inline gap={2}>
          {changesDrawerTab === 'artifact' ? (
            <Eye size={14} strokeWidth={1.75} />
          ) : changesDrawerTab === 'preview' ? (
            codeApplyDraft ? (
              <FileDiff size={14} strokeWidth={1.75} />
            ) : (
              <FileCode2 size={14} strokeWidth={1.75} />
            )
          ) : changesDrawerTab === 'git' ? (
            <GitBranch size={14} strokeWidth={1.75} />
          ) : (
            <FileDiff size={14} strokeWidth={1.7} />
          )}
          <Text size="label">
            {changesDrawerTab === 'artifact'
              ? '产物预览与源码'
              : changesDrawerTab === 'preview'
                ? codeApplyDraft
                  ? '代码块受控应用预览'
                  : '源码证据预览'
                : changesDrawerTab === 'git'
                  ? `Git 工作树 (${gitFileCount})`
                  : `本会话变更 (${changesCount})`}
          </Text>
        </Inline>
        <Inline gap={1}>
          {((changesDrawerTab === 'net' ||
            changesDrawerTab === 'git' ||
            changesDrawerTab === 'steps') &&
            (changesCount > 0 || gitFileCount > 0 || threadDiffActions.length > 0)) ||
          (changesDrawerTab === 'preview' && Boolean(codeApplyDraft?.preview)) ? (
            <SegmentedControl
              size="sm"
              aria-label="差异排版切换"
              value={diffRenderMode}
              onValueChange={(next) => setDiffRenderMode(next as DiffRenderMode)}
              options={[
                { value: 'unified', label: '统一' },
                { value: 'split', label: '并排' },
              ]}
            />
          ) : null}
          <IconButton
            icon={<X size={13} strokeWidth={1.8} />}
            size="xs"
            variant="ghost"
            label="关闭变更抽屉"
            onClick={() => setChangesDrawerOpen(false)}
          />
        </Inline>
      </div>

      {Boolean(client.inspectGitWorkingTree) ||
      changesCount > 0 ||
      selectedArtifact !== null ||
      changesDrawerTab === 'artifact' ||
      codeApplyDraft !== null ||
      filePreview !== null ||
      filePreviewLoading ||
      filePreviewError !== null ? (
        <div className="sudex-changes-drawer-tabs">
          <SegmentedControl
            size="sm"
            aria-label="变更审阅视图切换"
            value={changesDrawerTab}
            onValueChange={(next) =>
              setChangesDrawerTab(
                next as 'net' | 'git' | 'steps' | 'preview' | 'artifact',
              )
            }
            options={[
              { value: 'net', label: `按文件净变更 (${changesCount})` },
              ...(client.inspectGitWorkingTree
                ? [{ value: 'git', label: `Git 工作树 (${gitFileCount})` }]
                : []),
              { value: 'steps', label: `逐次记录 (${threadDiffActions.length})` },
              ...(codeApplyDraft || filePreview || filePreviewLoading || filePreviewError
                ? [{ value: 'preview', label: codeApplyDraft ? '应用预览' : '源码预览' }]
                : []),
              ...(selectedArtifact || changesDrawerTab === 'artifact'
                ? [{ value: 'artifact', label: '产物预览' }]
                : []),
            ]}
          />
        </div>
      ) : null}

      <div
        ref={previewContainerRef}
        className="sudex-changes-drawer-body sk-scroll"
      >
        {changesDrawerTab === 'git' ? (
          <GitWorkingTreePane
            overview={gitOverview}
            loading={gitLoading}
            committing={gitCommitting}
            mergingWorktree={gitMerging}
            error={gitError}
            diffMode={diffRenderMode}
            isBusy={isStreaming || isAwaitingApproval || compacting}
            onRefresh={() => void refreshGitWorkingTree()}
            onOpenFileRef={client.readFilePreview ? handleOpenFileRef : undefined}
            onCommit={handleCommitGitChanges}
            onMergeWorktree={
              client.mergeThreadWorktree ? handleMergeThreadWorktree : undefined
            }
          />
        ) : changesDrawerTab === 'artifact' ? (
          selectedArtifact ? (
            <ArtifactPreviewPane
              artifact={selectedArtifact}
              onJumpToItem={jumpToTranscriptItem}
              onCopySuccess={(lbl) => toast(`已复制「${lbl}」`, { tone: 'positive' })}
            />
          ) : (
            <EmptyState
              icon={<Eye size={16} strokeWidth={1.7} />}
              title="暂无可预览产物"
              description="当模型输出 HTML、SVG、表格或代码块后，可从右侧输出内容一键打开预览。"
            />
          )
        ) : changesDrawerTab === 'preview' ? (
          codeApplyDraft ? (
            <div
              className="sudex-code-apply-preview-card"
              data-testid="sudex-code-apply-preview-card"
            >
              <div className="sudex-code-apply-head">
                <div className="sudex-code-apply-meta">
                  <span className="sudex-file-preview-path">{codeApplyDraft.path}</span>
                  {codeApplyDraft.preview ? (
                    <Inline gap={1} wrap>
                      <Badge tone={codeApplyDraft.preview.existedBefore ? 'accent' : 'positive'}>
                        {codeApplyDraft.preview.existedBefore ? '覆盖更新' : '新建文件'}
                      </Badge>
                      <span className="sudex-net-diff-stats">
                        <span className="sudex-diff-stat-add">{`+${codeApplyDraft.preview.addedLines}`}</span>
                        <span className="sudex-diff-stat-del">{`-${codeApplyDraft.preview.removedLines}`}</span>
                      </span>
                    </Inline>
                  ) : null}
                </div>
                <Inline gap={1}>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={codeApplyDraft.applying}
                    onClick={() => {
                      setCodeApplyDraft(null);
                      setChangesDrawerTab('net');
                    }}
                    data-testid="sudex-cancel-code-apply-btn"
                  >
                    取消
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    icon={<Check size={12} strokeWidth={2} />}
                    loading={codeApplyDraft.applying}
                    disabled={
                      codeApplyDraft.loading ||
                      !codeApplyDraft.preview ||
                      codeApplyDraft.preview.unchanged ||
                      approvalMode === 'planOnly' ||
                      isStreaming ||
                      isAwaitingApproval ||
                      compacting
                    }
                    onClick={() => void handleConfirmApplyCodeBlock()}
                    data-testid="sudex-confirm-code-apply-btn"
                  >
                    {codeApplyDraft.preview?.unchanged ? '内容一致无需写入' : '确认写入文件'}
                  </Button>
                </Inline>
              </div>
              {approvalMode === 'planOnly' ? (
                <Notice tone="warning">
                  当前为规划只读模式（PlanOnly），请先切换至请求批准或自动改码模式后再确认写入。
                </Notice>
              ) : null}
              {codeApplyDraft.error ? (
                <Notice tone="danger">{codeApplyDraft.error}</Notice>
              ) : null}
              {codeApplyDraft.loading ? (
                <div className="sudex-thinking-placeholder">
                  <Spinner size={14} />
                  <Text size="small" tone="muted">
                    正在对比工作区文件并生成差异预览…
                  </Text>
                </div>
              ) : codeApplyDraft.preview ? (
                <DiffViewerCard
                  filename={codeApplyDraft.path}
                  diff={codeApplyDraft.preview.unifiedDiff}
                  mode={diffRenderMode}
                />
              ) : null}
            </div>
          ) : filePreviewLoading ? (
            <div className="sudex-thinking-placeholder">
              <Spinner size={14} />
              <Text size="small" tone="muted">
                正在读取源码片段…
              </Text>
            </div>
          ) : filePreviewError ? (
            <Notice tone="danger">{filePreviewError}</Notice>
          ) : filePreview ? (
            <div
              className="sudex-file-preview-pane"
              data-testid="sudex-file-preview-pane"
            >
              <div className="sudex-file-preview-head">
                <span className="sudex-file-preview-path">
                  {filePreview.path}
                </span>
                <Inline gap={1} wrap>
                  {filePreview.focusLine ? (
                    <Badge tone="accent">{`定位第 ${filePreview.focusLine} 行`}</Badge>
                  ) : null}
                  <span className="sudex-file-preview-range">
                    {`L${filePreview.startLine}–L${filePreview.endLine} / 共 ${filePreview.totalLines} 行`}
                  </span>
                </Inline>
              </div>
              <div className="sudex-file-preview-lines sk-scroll">
                {filePreview.lines.map((ln) => {
                  const isFocus = filePreview.focusLine === ln.lineNumber;
                  return (
                    <div
                      key={ln.lineNumber}
                      className="sudex-file-preview-row"
                      data-line={ln.lineNumber}
                      data-focus={isFocus ? 'true' : undefined}
                      data-testid={
                        isFocus ? 'sudex-preview-focus-line' : undefined
                      }
                    >
                      <span className="sudex-file-preview-ln">{ln.lineNumber}</span>
                      <span className="sudex-file-preview-code">{ln.text || ' '}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <EmptyState
              icon={<FileCode2 size={16} strokeWidth={1.7} />}
              title="暂无源码预览"
              description="点击回复中的代码路径引用（如 file.ts:42）即可在此处定位源码上下文。"
            />
          )
        ) : changesDrawerTab === 'steps' ? (
          threadDiffActions.length > 0 ? (
            threadDiffActions.map((act) => (
              <DiffViewerCard
                key={act.id}
                filename={act.targetLabel}
                diff={act.diffPreview!}
                mode={diffRenderMode}
              />
            ))
          ) : (
            <EmptyState
              icon={<FileDiff size={16} strokeWidth={1.7} />}
              title="暂无分步变更记录"
              description="模型每次执行受控文件编辑后，此处可回看单步操作对应的差异快照。"
            />
          )
        ) : netFileDiffs.length > 0 ? (
          netFileDiffs.map((entry) => (
            <div
              key={entry.filePath}
              className="sudex-net-diff-card"
              data-filepath={entry.filePath}
              data-source={entry.source}
              data-testid="sudex-net-diff-card"
            >
              <div className="sudex-net-diff-head">
                <div className="sudex-net-diff-meta">
                  {client.readFilePreview ? (
                    <button
                      type="button"
                      className="sudex-net-diff-path-btn"
                      onClick={() => void handleOpenFileRef(entry.filePath, null)}
                    >
                      {entry.filePath}
                    </button>
                  ) : (
                    <span className="sudex-net-diff-path">
                      {entry.filePath}
                    </span>
                  )}
                  <Inline gap={1} wrap>
                    {entry.source === 'shellDetected' ? (
                      <Badge tone="neutral">命令行改动</Badge>
                    ) : entry.editCount > 1 ? (
                      <Badge tone="accent">{`合并 ${entry.editCount} 次修改`}</Badge>
                    ) : null}
                    {entry.source === 'fileEdit' ? (
                      <span className="sudex-net-diff-stats">
                        <span className="sudex-diff-stat-add">{`+${entry.addedLines}`}</span>
                        <span className="sudex-diff-stat-del">{`-${entry.removedLines}`}</span>
                      </span>
                    ) : null}
                  </Inline>
                </div>
                {client.revertFile && entry.source === 'fileEdit' ? (
                  <Button
                    variant="secondary"
                    size="xs"
                    icon={<RefreshCw size={12} strokeWidth={1.75} />}
                    disabled={
                      !entry.canRevertFile ||
                      isStreaming ||
                      isAwaitingApproval ||
                      compacting ||
                      Boolean(undoingItemId) ||
                      Boolean(revertingFilePath) ||
                      Boolean(undoingTurnId)
                    }
                    loading={revertingFilePath === entry.filePath}
                    onClick={() => void handleRevertFile(entry.filePath)}
                    data-testid="sudex-revert-file-btn"
                  >
                    回退此文件
                  </Button>
                ) : null}
              </div>

              {entry.conflictReason ? (
                <div
                  className="sudex-net-diff-conflict"
                  data-testid="sudex-net-diff-conflict"
                >
                  {entry.conflictReason}
                </div>
              ) : null}

              {entry.unifiedDiff ? (
                <DiffViewerCard diff={entry.unifiedDiff} mode={diffRenderMode} />
              ) : null}
            </div>
          ))
        ) : threadDiffActions.length > 0 ? (
          threadDiffActions.map((act) => (
            <DiffViewerCard
              key={act.id}
              filename={act.targetLabel}
              diff={act.diffPreview!}
              mode={diffRenderMode}
            />
          ))
        ) : (
          <EmptyState
            icon={<FileDiff size={16} strokeWidth={1.7} />}
            title="暂无文件变更"
            description="执行受控改码后，此处将按文件聚合展示净 Unified Diff 并支持按文件回退。"
          />
        )}
      </div>
    </aside>
  );
}
