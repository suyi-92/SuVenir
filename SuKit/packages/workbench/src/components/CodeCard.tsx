import React from 'react';
import { Check, Copy } from 'lucide-react';
import { cx } from '@sukit/primitives';

type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number' | 'fn';

const KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'from', 'type', 'interface',
  'async', 'await', 'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue', 'try',
  'catch', 'finally', 'throw', 'new', 'class', 'extends', 'implements', 'public', 'private',
  'fn', 'pub', 'struct', 'enum', 'impl', 'match', 'use', 'mod', 'mut', 'def', 'None', 'True',
  'False', 'true', 'false', 'null', 'undefined', 'void', 'select', 'where',
]);

function tokenizeLine(line: string): Array<{ kind: TokenKind; text: string }> {
  const out: Array<{ kind: TokenKind; text: string }> = [];
  const re = /(\/\/.*$|#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\s*\()|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
    if (m[1]) out.push({ kind: 'comment', text: m[1] });
    else if (m[2]) out.push({ kind: 'string', text: m[2] });
    else if (m[3]) out.push({ kind: 'number', text: m[3] });
    else if (m[4]) out.push({ kind: KEYWORDS.has(m[4]) ? 'keyword' : 'fn', text: m[4] });
    else if (m[5]) out.push({ kind: KEYWORDS.has(m[5]) ? 'keyword' : 'plain', text: m[5] });
    last = re.lastIndex;
  }
  if (last < line.length) out.push({ kind: 'plain', text: line.slice(last) });
  return out.length ? out : [{ kind: 'plain', text: ' ' }];
}

export interface CodeCardProps extends React.HTMLAttributes<HTMLDivElement> {
  code: string;
  language?: string;
  filename?: string;
  showLineNumbers?: boolean;
  copyable?: boolean;
}

export function CodeCard({
  code,
  language,
  filename,
  showLineNumbers = false,
  copyable = true,
  className,
  ...rest
}: CodeCardProps) {
  const [copied, setCopied] = React.useState(false);
  const lines = React.useMemo(() => code.replace(/\r\n/g, '\n').split('\n'), [code]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <div className={cx('sk-code-card', className)} {...rest}>
      <div className="sk-code-header">
        <span className="sk-code-meta">{filename || language || 'code'}</span>
        {copyable ? (
          <button type="button" className="sk-code-copy" onClick={() => void handleCopy()}>
            {copied ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={1.7} />}
            <span>{copied ? '已复制' : '复制'}</span>
          </button>
        ) : null}
      </div>
      <pre className="sk-code-pre sk-scroll">
        <code>
          {lines.map((line, i) => (
            <div key={i} className="sk-code-line">
              {showLineNumbers ? <span className="sk-code-ln">{i + 1}</span> : null}
              <span className="sk-code-text">
                {tokenizeLine(line).map((tok, j) =>
                  tok.kind === 'plain' ? (
                    <React.Fragment key={j}>{tok.text}</React.Fragment>
                  ) : (
                    <span key={j} className={`sk-tok-${tok.kind}`}>
                      {tok.text}
                    </span>
                  ),
                )}
              </span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}

export interface DiffViewProps extends React.HTMLAttributes<HTMLDivElement> {
  diff: string;
  filename?: string;
  showLineNumbers?: boolean;
}

export function DiffView({ diff, filename, showLineNumbers = true, className, ...rest }: DiffViewProps) {
  const parsedLines = React.useMemo(() => {
    const raw = diff.replace(/\r\n/g, '\n').split('\n');
    let oldLn = 0;
    let newLn = 0;
    let hasHunk = false;
    return raw.map((line) => {
      const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/.exec(line);
      if (hunkMatch) {
        hasHunk = true;
        oldLn = Number(hunkMatch[1]);
        newLn = Number(hunkMatch[2]);
        return { line, kind: 'hunk' as const, oldNum: '··', newNum: '··' };
      }
      if (line.startsWith('+') && !line.startsWith('+++')) {
        const curNew = hasHunk ? String(newLn++) : '';
        return { line, kind: 'add' as const, oldNum: '', newNum: curNew };
      }
      if (line.startsWith('-') && !line.startsWith('---')) {
        const curOld = hasHunk ? String(oldLn++) : '';
        return { line, kind: 'del' as const, oldNum: curOld, newNum: '' };
      }
      if (hasHunk && !line.startsWith('---') && !line.startsWith('+++') && !line.startsWith('\\')) {
        const curOld = String(oldLn++);
        const curNew = String(newLn++);
        return { line, kind: 'ctx' as const, oldNum: curOld, newNum: curNew };
      }
      return { line, kind: 'ctx' as const, oldNum: '', newNum: '' };
    });
  }, [diff]);

  const stats = React.useMemo(() => {
    let added = 0;
    let removed = 0;
    for (const item of parsedLines) {
      if (item.kind === 'add') added++;
      else if (item.kind === 'del') removed++;
    }
    return { added, removed };
  }, [parsedLines]);

  const anyNumbered = React.useMemo(
    () => parsedLines.some((item) => item.oldNum !== '' || item.newNum !== ''),
    [parsedLines],
  );

  return (
    <div className={cx('sk-code-card sk-diff-card', className)} {...rest}>
      <div className="sk-code-header">
        <span className="sk-code-meta">{filename || 'unified diff'}</span>
        <span className="sk-diff-stats">
          <span className="sk-diff-stat-add">+{stats.added}</span>
          <span className="sk-diff-stat-del">-{stats.removed}</span>
        </span>
      </div>
      <pre className="sk-code-pre sk-scroll">
        <code>
          {parsedLines.map((item, i) => (
            <div key={i} className="sk-diff-line" data-kind={item.kind} data-diff-kind={item.kind}>
              {showLineNumbers && anyNumbered ? (
                <span className="sk-diff-ln" aria-hidden="true">
                  <span className="sk-diff-ln-col">{item.oldNum}</span>
                  <span className="sk-diff-ln-col">{item.newNum}</span>
                </span>
              ) : null}
              <span className="sk-diff-text">{item.line || ' '}</span>
            </div>
          ))}
        </code>
      </pre>
    </div>
  );
}
