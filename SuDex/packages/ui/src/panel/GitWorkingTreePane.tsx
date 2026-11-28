import React from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  FileDiff,
  GitBranch,
  GitMerge,
  Lock,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import {
  Badge,
  Button,
  Checkbox,
  EmptyState,
  IconButton,
  Inline,
  Notice,
  Spinner,
  Stack,
  Text,
  TextArea,
  Tooltip,
} from '@sukit/primitives';
import { DiffViewerCard, type DiffRenderMode } from './DiffSplitView.tsx';
import type { GitFileStatusKind, GitWorkingTreeFile, GitWorkingTreeOverview } from '../types.ts';

function isProtectedSecretFile(file: GitWorkingTreeFile): boolean {
  const lower = file.path.trim().toLowerCase();
  const base = lower.split('/').pop() ?? lower;
  if (
    base === '.env' ||
    (base.startsWith('.env.') &&
      base !== '.env.example' &&
      base !== '.env.sample' &&
      base !== '.env.template')
  ) {
    return true;
  }
  if (
    base === 'id_rsa' ||
    base === 'id_ed25519' ||
    base === 'id_ecdsa' ||
    base === '.npmrc' ||
    base === '.pypirc' ||
    base === 'credentials.json'
  ) {
    return true;
  }
  return (
    base.endsWith('.pem') ||
    base.endsWith('.key') ||
    base.endsWith('.pfx') ||
    Boolean(file.unifiedDiff?.includes('安全脱敏'))
  );
}

function formatGitStatusMeta(status: GitFileStatusKind): {
  label: string;
  tone: 'neutral' | 'positive' | 'accent' | 'danger';
} {
  switch (status) {
    case 'added':
      return { label: '新增', tone: 'positive' };
    case 'deleted':
      return { label: '删除', tone: 'danger' };
    case 'renamed':
      return { label: '重命名', tone: 'accent' };
    case 'untracked':
      return { label: '未跟踪', tone: 'neutral' };
    case 'conflicted':
      return { label: '冲突', tone: 'danger' };
    default:
      return { label: '修改', tone: 'accent' };
  }
}

function buildSuggestedChineseCommitMessage(
  branch: string | null | undefined,
  files: GitWorkingTreeFile[],
): string {
  const rawBranch = (branch || 'MAIN').trim();
  const tail = rawBranch.split('/').filter(Boolean).pop() || 'LOCAL';
  const prefixTag = tail.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '').toUpperCase() || 'LOCAL';
  if (files.length === 0) {
    return `【${prefixTag}】整理工作区代码改动`;
  }
  const hasAdded = files.some((f) => f.status === 'added' || f.status === 'untracked');
  const hasDeleted = files.some((f) => f.status === 'deleted');
  const verb =
    hasAdded && !hasDeleted && files.length === 1
      ? '新增'
      : hasDeleted && files.length === 1
        ? '清理'
        : '更新';
  const firstShort = files[0]!.path.split('/').pop() || files[0]!.path;
  if (files.length === 1) {
    return `【${prefixTag}】${verb} ${firstShort}`;
  }
  const secondShort = files[1]!.path.split('/').pop() || files[1]!.path;
  if (files.length === 2) {
    return `【${prefixTag}】${verb} ${firstShort} 与 ${secondShort}`;
  }
  return `【${prefixTag}】${verb} ${firstShort} 等 ${files.length} 个文件`;
}

export function GitWorkingTreePane({
  overview,
  loading,
  committing,
  mergingWorktree,
  error,
  diffMode,
  isBusy,
  onRefresh,
  onCommit,
  onMergeWorktree,
  onOpenFileRef,
}: {
  overview: GitWorkingTreeOverview | null;
  loading: boolean;
  committing: boolean;
  mergingWorktree: boolean;
  error: string | null;
  diffMode: DiffRenderMode;
  isBusy: boolean;
  onRefresh: () => void;
  onCommit: (paths: string[], message: string) => Promise<void>;
  onMergeWorktree?: (commitMessage?: string | null) => Promise<void>;
  onOpenFileRef?: (path: string, line: number | null) => void;
}) {
  const [selectedPaths, setSelectedPaths] = React.useState<string[]>([]);
  const [commitMessage, setCommitMessage] = React.useState('');
  const [collapsedFiles, setCollapsedFiles] = React.useState<Record<string, boolean>>({});

  const files = overview?.files ?? [];
  const committableFiles = React.useMemo(
    () => files.filter((f) => !isProtectedSecretFile(f) && f.status !== 'conflicted'),
    [files],
  );
  const committableKey = React.useMemo(
    () => committableFiles.map((f) => f.path).join('\n'),
    [committableFiles],
  );

  React.useEffect(() => {
    const allowedSet = new Set(committableFiles.map((f) => f.path));
    setSelectedPaths((prev) => {
      const retained = prev.filter((p) => allowedSet.has(p));
      if (retained.length > 0) return retained;
      return committableFiles.map((f) => f.path);
    });
  }, [committableKey, committableFiles]);

  if (loading && !overview) {
    return (
      <div className="sudex-thinking-placeholder" data-testid="sudex-git-worktree-loading">
        <Spinner size={14} />
        <Text size="small" tone="muted">
          正在扫描 Git 工作树状态…
        </Text>
      </div>
    );
  }

  if (overview && !overview.isGitRepo) {
    return (
      <div data-testid="sudex-git-worktree-pane">
        <EmptyState
          icon={<GitBranch size={16} strokeWidth={1.7} />}
          title="当前工作区尚未初始化 Git 仓库"
          description="关联 Git 工程目录后，可在此审阅受控改码与命令行产生的真实工作树变更并直接完成本地提交。"
        />
      </div>
    );
  }

  const allSelected =
    committableFiles.length > 0 && selectedPaths.length === committableFiles.length;
  const canMergeWorktree = Boolean(
    overview?.worktreeBranch &&
      onMergeWorktree &&
      (overview.aheadOfBase > 0 || committableFiles.length > 0),
  );

  const handleToggleAll = (checked: boolean) => {
    setSelectedPaths(checked ? committableFiles.map((f) => f.path) : []);
  };

  const handleToggleFile = (path: string, checked: boolean) => {
    setSelectedPaths((prev) =>
      checked ? (prev.includes(path) ? prev : [...prev, path]) : prev.filter((p) => p !== path),
    );
  };

  const handleDraftCommitMessage = () => {
    const chosenFiles = committableFiles.filter((f) => selectedPaths.includes(f.path));
    const msg = buildSuggestedChineseCommitMessage(
      overview?.worktreeBranch ?? overview?.branch,
      chosenFiles.length > 0 ? chosenFiles : committableFiles,
    );
    setCommitMessage(msg);
  };

  const handleSubmitCommit = async () => {
    const msg = commitMessage.trim();
    if (!msg || selectedPaths.length === 0) return;
    await onCommit(selectedPaths, msg);
    setCommitMessage('');
  };

  const handleMergeClick = async () => {
    if (!onMergeWorktree || !overview?.worktreeBranch) return;
    const autoMsg =
      files.length > 0
        ? commitMessage.trim() ||
          buildSuggestedChineseCommitMessage(overview.worktreeBranch, committableFiles)
        : null;
    await onMergeWorktree(autoMsg);
    setCommitMessage('');
  };

  return (
    <div className="sudex-git-pane" data-testid="sudex-git-worktree-pane">
      <div className="sudex-git-summary-bar">
        <Inline gap={2} wrap>
          <span className="sudex-git-branch-pill" data-testid="sudex-git-branch-pill">
            <GitBranch size={12} strokeWidth={1.85} aria-hidden="true" />
            <span>{overview?.branch || 'HEAD'}</span>
          </span>
          {(overview?.aheadOfBase ?? 0) > 0 ? (
            <Badge tone="accent">{`领先 ${overview!.aheadOfBase} 个提交`}</Badge>
          ) : null}
          {files.length > 0 ? (
            <span className="sudex-net-diff-stats">
              <span className="sudex-diff-stat-add">{`+${overview?.totalAdded ?? 0}`}</span>
              <span className="sudex-diff-stat-del">{`-${overview?.totalRemoved ?? 0}`}</span>
            </span>
          ) : (
            <Badge tone="positive">工作树干净</Badge>
          )}
        </Inline>
        <Tooltip content="刷新 Git 工作树真实状态" side="left">
          <IconButton
            icon={<RefreshCw size={13} strokeWidth={1.8} />}
            size="xs"
            variant="ghost"
            label="刷新 Git 工作树"
            disabled={loading || committing || mergingWorktree}
            onClick={onRefresh}
            data-testid="sudex-git-refresh-btn"
          />
        </Tooltip>
      </div>

      {error ? (
        <div data-testid="sudex-git-error">
          <Notice tone="danger">{error}</Notice>
        </div>
      ) : null}

      {overview?.worktreeBranch && onMergeWorktree ? (
        <div className="sudex-worktree-merge-card" data-testid="sudex-worktree-merge-card">
          <div className="sudex-worktree-merge-copy">
            <div className="sudex-worktree-merge-title">
              <GitMerge size={13.5} strokeWidth={1.85} aria-hidden="true" />
              <span>{`隔离分支 ${overview.worktreeBranch} → ${overview.baseBranch || 'main'}`}</span>
            </div>
            <Text size="xs" tone="muted">
              {files.length > 0
                ? `当前包含 ${files.length} 个未提交文件${overview.aheadOfBase > 0 ? `与 ${overview.aheadOfBase} 个领先提交` : ''}，一键合入将自动提交改动、合并回主仓库并安全回收隔离目录。`
                : overview.aheadOfBase > 0
                  ? `已完成 ${overview.aheadOfBase} 个隔离提交，可一键合入主分支并回收临时 Worktree。`
                  : '当前隔离分支尚无新增改动或领先提交。'}
            </Text>
          </div>
          <Button
            variant="primary"
            size="xs"
            icon={<GitMerge size={12.5} strokeWidth={1.9} />}
            loading={mergingWorktree}
            disabled={!canMergeWorktree || isBusy || committing}
            onClick={() => void handleMergeClick()}
            data-testid="sudex-merge-worktree-btn"
          >
            合入主分支并回收
          </Button>
        </div>
      ) : null}

      {committableFiles.length > 0 ? (
        <div className="sudex-git-commit-box" data-testid="sudex-git-commit-box">
          <div className="sudex-git-commit-toolbar">
            <Checkbox
              label={`全选改动 (${selectedPaths.length}/${committableFiles.length})`}
              checked={allSelected}
              onCheckedChange={(chk) => handleToggleAll(chk === true)}
              data-testid="sudex-git-select-all"
            />
            <Button
              variant="ghost"
              size="xs"
              icon={<Sparkles size={12} strokeWidth={1.8} />}
              onClick={handleDraftCommitMessage}
              data-testid="sudex-git-draft-msg-btn"
            >
              拟定摘要
            </Button>
          </div>
          <TextArea
            rows={2}
            autoResize
            maxAutoHeight={96}
            aria-label="本地 Git 提交说明"
            placeholder="输入本地提交说明（仅提交勾选文件，不自动推送远端）…"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            data-testid="sudex-git-commit-input"
          />
          <div className="sudex-git-commit-actions">
            <Text size="xs" tone="muted">
              仅按勾选路径精确暂存并提交至当前本地分支
            </Text>
            <Button
              variant="primary"
              size="xs"
              icon={<Check size={12.5} strokeWidth={2} />}
              loading={committing}
              disabled={
                selectedPaths.length === 0 ||
                !commitMessage.trim() ||
                isBusy ||
                mergingWorktree
              }
              onClick={() => void handleSubmitCommit()}
              data-testid="sudex-git-commit-btn"
            >
              {`本地提交 (${selectedPaths.length})`}
            </Button>
          </div>
        </div>
      ) : null}

      {files.length > 0 ? (
        <Stack gap={2}>
          {files.map((file, idx) => {
            const secretBlocked = isProtectedSecretFile(file);
            const checked = !secretBlocked && selectedPaths.includes(file.path);
            const statusMeta = formatGitStatusMeta(file.status);
            const isExpanded = !(collapsedFiles[file.path] ?? idx >= 4);
            return (
              <div
                key={file.path}
                className="sudex-net-diff-card sudex-git-file-card"
                data-filepath={file.path}
                data-testid="sudex-git-file-card"
              >
                <div className="sudex-git-file-head">
                  <div className="sudex-git-file-check-row">
                    <Checkbox
                      checked={checked}
                      disabled={secretBlocked || file.status === 'conflicted' || committing}
                      aria-label={`选择文件 ${file.path}`}
                      onCheckedChange={(next) => handleToggleFile(file.path, next === true)}
                    />
                    {onOpenFileRef && file.status !== 'deleted' && !secretBlocked ? (
                      <button
                        type="button"
                        className="sudex-net-diff-path-btn"
                        onClick={() => onOpenFileRef(file.path, null)}
                      >
                        {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      </button>
                    ) : (
                      <span className="sudex-net-diff-path">
                        {file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                      </span>
                    )}
                  </div>
                  <Inline gap={1} wrap>
                    <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                    {secretBlocked ? (
                      <Badge tone="neutral">
                        <Inline gap={1}>
                          <Lock size={10} strokeWidth={2} />
                          <span>敏感文件保护</span>
                        </Inline>
                      </Badge>
                    ) : (
                      <span className="sudex-net-diff-stats">
                        <span className="sudex-diff-stat-add">{`+${file.addedLines}`}</span>
                        <span className="sudex-diff-stat-del">{`-${file.removedLines}`}</span>
                      </span>
                    )}
                    {file.unifiedDiff ? (
                      <IconButton
                        icon={
                          isExpanded ? (
                            <ChevronDown size={13} strokeWidth={1.8} />
                          ) : (
                            <ChevronRight size={13} strokeWidth={1.8} />
                          )
                        }
                        size="xs"
                        variant="ghost"
                        label={isExpanded ? '收起差异' : '展开差异'}
                        onClick={() =>
                          setCollapsedFiles((prev) => ({
                            ...prev,
                            [file.path]: isExpanded,
                          }))
                        }
                      />
                    ) : null}
                  </Inline>
                </div>

                {isExpanded && file.unifiedDiff ? (
                  <DiffViewerCard diff={file.unifiedDiff} mode={diffMode} />
                ) : null}
              </div>
            );
          })}
        </Stack>
      ) : (
        <EmptyState
          icon={<FileDiff size={16} strokeWidth={1.7} />}
          title="工作树无未提交改动"
          description="受控文件修改、命令行脚本生成或手动编辑的文件会实时汇总于此，支持勾选提交。"
        />
      )}
    </div>
  );
}
