import React from 'react';
import { Check, Copy, FileDiff } from 'lucide-react';
import { cx } from '@sukit/primitives';

export type SyntaxTokenKind =
  | 'plain'
  | 'comment'
  | 'string'
  | 'keyword'
  | 'type'
  | 'number'
  | 'fn'
  | 'attr'
  | 'punct';

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const COMMON_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'import', 'export', 'from', 'default', 'as',
  'type', 'interface', 'implements', 'extends', 'new', 'class', 'public', 'private', 'protected',
  'readonly', 'static', 'async', 'await', 'if', 'else', 'for', 'while', 'do', 'switch', 'case',
  'break', 'continue', 'try', 'catch', 'finally', 'throw', 'typeof', 'instanceof', 'in', 'of',
  'void', 'null', 'undefined', 'true', 'false', 'yield',
  'fn', 'pub', 'struct', 'enum', 'impl', 'trait', 'for', 'where', 'match', 'use', 'mod', 'crate',
  'super', 'self', 'Self', 'mut', 'ref', 'move', 'loop', 'unsafe', 'extern', 'dyn', 'Some', 'None',
  'Ok', 'Err',
  'def', 'elif', 'lambda', 'pass', 'raise', 'with', 'global', 'nonlocal', 'assert', 'del', 'is',
  'and', 'or', 'not', 'True', 'False',
  'select', 'insert', 'update', 'delete', 'into', 'values', 'join', 'left', 'right', 'inner',
  'outer', 'on', 'group', 'by', 'order', 'having', 'limit', 'offset', 'create', 'table', 'alter',
  'drop', 'index', 'primary', 'key', 'foreign', 'references', 'distinct', 'union', 'all',
  'package', 'func', 'defer', 'go', 'chan', 'map', 'range', 'fallthrough',
  'param', 'begin', 'process', 'end', 'foreach', 'trap',
]);

const COMMON_TYPES = new Set([
  'string', 'number', 'boolean', 'object', 'symbol', 'bigint', 'any', 'unknown', 'never',
  'Record', 'Array', 'Promise', 'Map', 'Set', 'ReadonlyArray', 'Partial', 'Required', 'Omit', 'Pick',
  'u8', 'u16', 'u32', 'u64', 'u128', 'usize', 'i8', 'i16', 'i32', 'i64', 'i128', 'isize',
  'f32', 'f64', 'bool', 'char', 'str', 'String', 'Vec', 'Option', 'Result', 'Box', 'Arc', 'Rc',
  'Mutex', 'RwLock', 'Path', 'PathBuf', 'HashMap', 'BTreeMap', 'HashSet',
  'int', 'float', 'dict', 'list', 'tuple', 'bytes',
]);

function normalizeLang(raw?: string): string {
  const clean = (raw ?? '').trim().toLowerCase();
  if (!clean) return 'text';
  if (clean === 'rs') return 'rust';
  if (clean === 'js' || clean === 'mjs' || clean === 'cjs') return 'javascript';
  if (clean === 'ts' || clean === 'mts' || clean === 'cts') return 'typescript';
  if (clean === 'py') return 'python';
  if (clean === 'sh' || clean === 'zsh' || clean === 'shell') return 'bash';
  if (clean === 'ps1' || clean === 'pwsh') return 'powershell';
  if (clean === 'yml') return 'yaml';
  if (clean === 'htm' || clean === 'xml' || clean === 'svg') return 'html';
  return clean;
}

export function tokenizeCodeLine(line: string, language?: string): SyntaxToken[] {
  if (!line) {
    return [{ kind: 'plain', text: ' ' }];
  }
  const lang = normalizeLang(language);
  if (lang === 'text' || lang === 'plaintext' || lang === 'txt') {
    return [{ kind: 'plain', text: line }];
  }

  if (lang === 'json') {
    const out: SyntaxToken[] = [];
    const jsonRe = /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([{}\[\],:])/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = jsonRe.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      if (m[1]) {
        out.push({ kind: m[2] ? 'attr' : 'string', text: m[1] });
        if (m[2]) out.push({ kind: 'punct', text: m[2] });
      } else if (m[3]) {
        out.push({ kind: 'keyword', text: m[3] });
      } else if (m[4]) {
        out.push({ kind: 'number', text: m[4] });
      } else if (m[5]) {
        out.push({ kind: 'punct', text: m[5] });
      }
      last = jsonRe.lastIndex;
    }
    if (last < line.length) out.push({ kind: 'plain', text: line.slice(last) });
    return out;
  }

  if (lang === 'html') {
    const out: SyntaxToken[] = [];
    const htmlRe = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][A-Za-z0-9:-]*)|(\s+[A-Za-z_:][A-Za-z0-9_.:-]*)(?=\s*=)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\/?>)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = htmlRe.exec(line)) !== null) {
      if (m.index > last) out.push({ kind: 'plain', text: line.slice(last, m.index) });
      if (m[1]) out.push({ kind: 'comment', text: m[1] });
      else if (m[2]) out.push({ kind: 'keyword', text: m[2] });
      else if (m[3]) out.push({ kind: 'attr', text: m[3] });
      else if (m[4]) out.push({ kind: 'string', text: m[4] });
      else if (m[5]) out.push({ kind: 'keyword', text: m[5] });
      last = htmlRe.lastIndex;
    }
    if (last < line.length) out.push({ kind: 'plain', text: line.slice(last) });
    return out;
  }

  const hashComments =
    lang === 'python' ||
    lang === 'bash' ||
    lang === 'powershell' ||
    lang === 'yaml' ||
    lang === 'toml';
  const sqlComments = lang === 'sql';

  const tokenRe = hashComments
    ? /(#.*$)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$[A-Za-z_][A-Za-z0-9_]*)|\b(0x[0-9a-fA-F_]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\s*\()|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
    : sqlComments
      ? /(--.*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\s*\()|\b([A-Za-z_][A-Za-z0-9_]*)\b/g
      : /(\/\/.*$|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(#\[[^\]]*\]|@[A-Za-z_][A-Za-z0-9_]*)|\b(0x[0-9a-fA-F_]+|\d+(?:_\d+)*(?:\.\d+)?)\b|\b([A-Za-z_][A-Za-z0-9_]*)\b(?=\s*(?:\(|!))|\b([A-Za-z_][A-Za-z0-9_]*)\b/g;

  const out: SyntaxToken[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(line)) !== null) {
    if (m.index > last) {
      out.push({ kind: 'plain', text: line.slice(last, m.index) });
    }
    if (hashComments) {
      if (m[1]) out.push({ kind: 'comment', text: m[1] });
      else if (m[2]) out.push({ kind: 'string', text: m[2] });
      else if (m[3]) out.push({ kind: 'attr', text: m[3] });
      else if (m[4]) out.push({ kind: 'number', text: m[4] });
      else if (m[5]) out.push({ kind: COMMON_KEYWORDS.has(m[5]) ? 'keyword' : 'fn', text: m[5] });
      else if (m[6]) {
        const w = m[6];
        out.push({
          kind: COMMON_KEYWORDS.has(w)
            ? 'keyword'
            : COMMON_TYPES.has(w)
              ? 'type'
              : 'plain',
          text: w,
        });
      }
    } else if (sqlComments) {
      if (m[1]) out.push({ kind: 'comment', text: m[1] });
      else if (m[2]) out.push({ kind: 'string', text: m[2] });
      else if (m[3]) out.push({ kind: 'number', text: m[3] });
      else if (m[4]) {
        const lower = m[4].toLowerCase();
        out.push({ kind: COMMON_KEYWORDS.has(lower) ? 'keyword' : 'fn', text: m[4] });
      } else if (m[5]) {
        const lower = m[5].toLowerCase();
        out.push({ kind: COMMON_KEYWORDS.has(lower) ? 'keyword' : 'plain', text: m[5] });
      }
    } else {
      if (m[1]) out.push({ kind: 'comment', text: m[1] });
      else if (m[2]) out.push({ kind: 'string', text: m[2] });
      else if (m[3]) out.push({ kind: 'attr', text: m[3] });
      else if (m[4]) out.push({ kind: 'number', text: m[4] });
      else if (m[5]) {
        out.push({ kind: COMMON_KEYWORDS.has(m[5]) ? 'keyword' : 'fn', text: m[5] });
      } else if (m[6]) {
        const w = m[6];
        const isUpperIdent = /^[A-Z][A-Za-z0-9_]*$/.test(w);
        out.push({
          kind: COMMON_KEYWORDS.has(w)
            ? 'keyword'
            : COMMON_TYPES.has(w) || isUpperIdent
              ? 'type'
              : 'plain',
          text: w,
        });
      }
    }
    last = tokenRe.lastIndex;
  }
  if (last < line.length) {
    out.push({ kind: 'plain', text: line.slice(last) });
  }
  return out.length > 0 ? out : [{ kind: 'plain', text: ' ' }];
}

export interface HighlightedCodeCardProps {
  code: string;
  language?: string;
  filename?: string;
  applyTargetPath?: string | null;
  showLineNumbers?: boolean;
  copyable?: boolean;
  className?: string;
  onCopyCode?: (code: string) => void;
  onRequestApply?: (filePath: string, code: string) => void;
}

export function HighlightedCodeCard({
  code,
  language,
  filename,
  applyTargetPath,
  showLineNumbers = false,
  copyable = true,
  className,
  onCopyCode,
  onRequestApply,
}: HighlightedCodeCardProps) {
  const [copied, setCopied] = React.useState(false);
  const lines = React.useMemo(() => code.replace(/\r\n/g, '\n').split('\n'), [code]);

  const handleCopy = async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
      }
      onCopyCode?.(code);
      setCopied(true);
      if (typeof window !== 'undefined') {
        window.setTimeout(() => setCopied(false), 1500);
      }
    } catch {
      onCopyCode?.(code);
    }
  };

  const displayMeta = filename || applyTargetPath || language || 'code';

  return (
    <div
      className={cx('sudex-hl-code-card', className)}
      data-language={normalizeLang(language)}
      data-testid="sudex-highlighted-code-card"
    >
      <div className="sudex-hl-code-head">
        <span className="sudex-hl-code-meta">{displayMeta}</span>
        <div className="sudex-hl-code-actions">
          {applyTargetPath && onRequestApply ? (
            <button
              type="button"
              className="sudex-hl-code-apply"
              title={`预览差异并受控写入 ${applyTargetPath}`}
              onClick={() => onRequestApply(applyTargetPath, code)}
              data-filepath={applyTargetPath}
              data-testid="sudex-codeblock-apply-btn"
            >
              <FileDiff size={12} strokeWidth={1.8} />
              <span>预览并应用</span>
            </button>
          ) : null}
          {copyable ? (
            <button
              type="button"
              className="sudex-hl-code-copy"
              onClick={() => void handleCopy()}
              aria-label={copied ? '已复制代码' : '复制代码'}
            >
              {copied ? <Check size={12} strokeWidth={2} /> : <Copy size={12} strokeWidth={1.75} />}
              <span>{copied ? '已复制' : '复制'}</span>
            </button>
          ) : null}
        </div>
      </div>
      <pre className="sudex-hl-code-pre sk-scroll">
        <code>
          {lines.map((line, lineIdx) => (
            <div key={lineIdx} className="sudex-hl-code-line">
              {showLineNumbers ? (
                <span className="sudex-hl-code-ln">{lineIdx + 1}</span>
              ) : null}
              <span className="sudex-hl-code-text">
                {tokenizeCodeLine(line, language).map((tok, tokIdx) =>
                  tok.kind === 'plain' ? (
                    <React.Fragment key={tokIdx}>{tok.text}</React.Fragment>
                  ) : (
                    <span key={tokIdx} className={`sudex-hl-tok-${tok.kind}`}>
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
