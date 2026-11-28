import React from 'react';
import { Check, Copy, CornerDownRight, Download } from 'lucide-react';
import { Badge, Button, Inline, SegmentedControl } from '@sukit/primitives';
import { HighlightedCodeCard } from '../codeHighlight.tsx';
import { MarkdownContent } from '../markdown.tsx';

export type ThreadArtifactKind = 'diff' | 'table' | 'code' | 'html' | 'svg' | 'markdown';

export interface ThreadArtifactItem {
  id: string;
  itemId: string;
  label: string;
  kind: ThreadArtifactKind;
  language?: string;
  content: string;
}

export function detectCodeArtifactKind(
  language: string | undefined,
  code: string,
): { kind: 'html' | 'svg' | 'markdown' | 'code'; labelPrefix: string } {
  const norm = (language ?? '').trim().toLowerCase();
  const trimmed = code.trimStart();
  if (norm === 'svg' || (norm === 'xml' && trimmed.startsWith('<svg')) || /^<svg[\s>]/i.test(trimmed)) {
    return { kind: 'svg', labelPrefix: 'SVG 矢量图' };
  }
  if (
    norm === 'html' ||
    norm === 'htm' ||
    /^<!doctype\s+html/i.test(trimmed) ||
    /^<html[\s>]/i.test(trimmed)
  ) {
    return { kind: 'html', labelPrefix: 'HTML 预览产物' };
  }
  if (norm === 'md' || norm === 'markdown') {
    return { kind: 'markdown', labelPrefix: 'Markdown 文档' };
  }
  return { kind: 'code', labelPrefix: '代码片段' };
}

function buildSandboxedSrcDoc(kind: 'html' | 'svg', content: string): string {
  const cspMeta =
    '<meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:;" />';
  const baseReset =
    '<style>html,body{margin:0;padding:12px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#18181b;background:#ffffff;box-sizing:border-box}svg{max-width:100%;height:auto;display:block;margin:0 auto}</style>';
  if (kind === 'svg') {
    return `<!doctype html><html><head>${cspMeta}${baseReset}</head><body>${content}</body></html>`;
  }
  if (/<head[\s>]/i.test(content)) {
    return content.replace(/<head([^>]*)>/i, `<head$1>${cspMeta}`);
  }
  return `<!doctype html><html><head>${cspMeta}${baseReset}</head><body>${content}</body></html>`;
}

function resolveArtifactDownloadFilename(artifact: ThreadArtifactItem): string {
  const baseSlug =
    artifact.label
      .replace(/[^\w\u4e00-\u9fa5.-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'artifact';
  if (artifact.kind === 'html') return `${baseSlug}.html`;
  if (artifact.kind === 'svg') return `${baseSlug}.svg`;
  if (artifact.kind === 'table' || artifact.kind === 'markdown') return `${baseSlug}.md`;
  const extMap: Record<string, string> = {
    rust: 'rs',
    rs: 'rs',
    typescript: 'ts',
    ts: 'ts',
    tsx: 'tsx',
    javascript: 'js',
    js: 'js',
    jsx: 'jsx',
    json: 'json',
    python: 'py',
    py: 'py',
    css: 'css',
    sql: 'sql',
    powershell: 'ps1',
    ps1: 'ps1',
    bash: 'sh',
    sh: 'sh',
    toml: 'toml',
    yaml: 'yaml',
    yml: 'yml',
  };
  const ext = extMap[(artifact.language ?? '').toLowerCase()] ?? 'txt';
  return `${baseSlug}.${ext}`;
}

export function ArtifactPreviewPane({
  artifact,
  onJumpToItem,
  onCopySuccess,
}: {
  artifact: ThreadArtifactItem;
  onJumpToItem: (itemId: string) => void;
  onCopySuccess?: (label: string) => void;
}) {
  const supportsVisualPreview =
    artifact.kind === 'html' ||
    artifact.kind === 'svg' ||
    artifact.kind === 'table' ||
    artifact.kind === 'markdown';
  const [tab, setTab] = React.useState<'preview' | 'source'>(
    supportsVisualPreview ? 'preview' : 'source',
  );
  const [copied, setCopied] = React.useState(false);

  React.useEffect(() => {
    setTab(supportsVisualPreview ? 'preview' : 'source');
  }, [artifact.id, supportsVisualPreview]);

  const handleCopy = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(artifact.content);
      }
      setCopied(true);
      onCopySuccess?.(artifact.label);
      if (typeof window !== 'undefined') {
        window.setTimeout(() => setCopied(false), 1500);
      }
    } catch {
      // Ignore restricted clipboard environment
    }
  };

  const handleDownload = () => {
    if (typeof document === 'undefined' || typeof Blob === 'undefined') return;
    const mime =
      artifact.kind === 'html'
        ? 'text/html;charset=utf-8'
        : artifact.kind === 'svg'
          ? 'image/svg+xml;charset=utf-8'
          : 'text/plain;charset=utf-8';
    const blob = new Blob([artifact.content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = resolveArtifactDownloadFilename(artifact);
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="sudex-artifact-pane" data-testid="sudex-artifact-preview-pane">
      <div className="sudex-artifact-pane-toolbar">
        <div className="sudex-artifact-pane-title-row">
          <span className="sudex-artifact-pane-title">{artifact.label}</span>
          <Badge tone="neutral">
            {artifact.kind === 'html'
              ? '安全沙箱 HTML'
              : artifact.kind === 'svg'
                ? '安全沙箱 SVG'
                : artifact.kind === 'table'
                  ? '表格产物'
                  : artifact.language || '源码'}
          </Badge>
        </div>

        <div className="sudex-artifact-pane-controls">
          {supportsVisualPreview ? (
            <SegmentedControl
              size="sm"
              aria-label="产物预览与源码切换"
              value={tab}
              onValueChange={(next) => setTab(next as 'preview' | 'source')}
              options={[
                { value: 'preview', label: '预览' },
                { value: 'source', label: '源码' },
              ]}
            />
          ) : null}
          <Inline gap={1} wrap>
            <Button
              variant="secondary"
              size="xs"
              icon={copied ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={1.75} />}
              onClick={() => void handleCopy()}
              data-testid="sudex-artifact-copy-btn"
            >
              {copied ? '已复制' : '复制'}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              icon={<Download size={12} strokeWidth={1.75} />}
              onClick={handleDownload}
              data-testid="sudex-artifact-download-btn"
            >
              下载
            </Button>
            <Button
              variant="ghost"
              size="xs"
              icon={<CornerDownRight size={12} strokeWidth={1.8} />}
              onClick={() => onJumpToItem(artifact.itemId)}
              data-testid="sudex-artifact-jump-btn"
            >
              定位对话
            </Button>
          </Inline>
        </div>
      </div>

      <div className="sudex-artifact-pane-stage">
        {tab === 'preview' && (artifact.kind === 'html' || artifact.kind === 'svg') ? (
          <div className="sudex-artifact-iframe-wrap">
            <iframe
              sandbox=""
              referrerPolicy="no-referrer"
              srcDoc={buildSandboxedSrcDoc(artifact.kind, artifact.content)}
              title={artifact.label}
              className="sudex-artifact-iframe"
              data-testid="sudex-artifact-sandbox-iframe"
            />
          </div>
        ) : tab === 'preview' && (artifact.kind === 'table' || artifact.kind === 'markdown') ? (
          <div className="sudex-artifact-markdown-card">
            <MarkdownContent text={artifact.content} />
          </div>
        ) : (
          <HighlightedCodeCard
            code={artifact.content}
            language={
              artifact.language ||
              (artifact.kind === 'html'
                ? 'html'
                : artifact.kind === 'svg'
                  ? 'svg'
                  : artifact.kind === 'table' || artifact.kind === 'markdown'
                    ? 'markdown'
                    : 'text')
            }
            showLineNumbers
            copyable={false}
          />
        )}
      </div>
    </div>
  );
}
