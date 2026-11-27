export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; value: string };

export interface WorkspaceFileRef {
  path: string;
  line: number | null;
}

const WORKSPACE_FILE_REF_RE =
  /^(?:\.\/)?([A-Za-z0-9_.\-/\\]+\.(?:ts|tsx|js|jsx|mjs|cjs|css|scss|less|html|vue|svelte|rs|toml|json|yaml|yml|md|py|go|java|kt|c|cc|cpp|h|hpp|cs|sh|ps1|sql|xml))(?::(\d+)(?::\d+|-\d+)?|#L(\d+)(?:-L?\d+)?)?$/i;

/**
 * Recognizes workspace-relative source file references inside inline code spans
 * such as `packages/ui/src/SuDexPanel.tsx:120`, `crates/runtime/src/lib.rs#L42`,
 * or `src/SessionLatencyHint.tsx`.
 */
export function parseWorkspaceFileRef(raw: string): WorkspaceFileRef | null {
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > 220 ||
    trimmed.includes('://') ||
    trimmed.startsWith('@') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('-') ||
    /\s/.test(trimmed)
  ) {
    return null;
  }
  const match = WORKSPACE_FILE_REF_RE.exec(trimmed);
  if (!match) return null;
  const rawPath = (match[1] ?? '').replace(/\\/g, '/').replace(/^\.\//, '');
  if (!rawPath) return null;
  const segments = rawPath.split('/').filter(Boolean);
  if (segments.length === 0 || segments.includes('..') || segments.includes('.')) {
    return null;
  }
  const lineStr = match[2] ?? match[3] ?? null;
  const parsedLine = lineStr ? Number.parseInt(lineStr, 10) : null;
  const line =
    parsedLine !== null && Number.isFinite(parsedLine) && parsedLine >= 1 ? parsedLine : null;
  // Require either an explicit line anchor (`:line` / `#Lline`) or a directory path segment
  // so bare tool/script filenames like `check-ui-boundaries.mjs` aren't treated as jump links.
  if (line === null && segments.length < 2) {
    return null;
  }
  return {
    path: segments.join('/'),
    line,
  };
}

export interface MarkdownListItem {
  indent: number;
  tokens: InlineToken[];
}

export type MarkdownBlock =
  | { type: 'code'; language: string; code: string }
  | { type: 'heading'; level: 1 | 2 | 3 | 4 | 5 | 6; tokens: InlineToken[] }
  | { type: 'ul'; items: MarkdownListItem[] }
  | { type: 'ol'; items: MarkdownListItem[] }
  | { type: 'table'; headers: InlineToken[][]; rows: InlineToken[][][] }
  | { type: 'paragraph'; tokens: InlineToken[] };

export function parseInlineTokens(line: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let cursor = 0;

  while (cursor < line.length) {
    const nextBacktick = line.indexOf('`', cursor);
    const nextBold = line.indexOf('**', cursor);

    let pick: 'code' | 'strong' | null = null;
    let startIdx = -1;

    if (nextBacktick !== -1 && (nextBold === -1 || nextBacktick < nextBold)) {
      pick = 'code';
      startIdx = nextBacktick;
    } else if (nextBold !== -1) {
      pick = 'strong';
      startIdx = nextBold;
    }

    if (!pick || startIdx === -1) {
      tokens.push({ type: 'text', value: line.slice(cursor) });
      break;
    }

    if (startIdx > cursor) {
      tokens.push({ type: 'text', value: line.slice(cursor, startIdx) });
    }

    if (pick === 'code') {
      const closeIdx = line.indexOf('`', startIdx + 1);
      if (closeIdx === -1) {
        tokens.push({ type: 'text', value: line.slice(startIdx) });
        break;
      }
      tokens.push({ type: 'code', value: line.slice(startIdx + 1, closeIdx) });
      cursor = closeIdx + 1;
    } else {
      const closeIdx = line.indexOf('**', startIdx + 2);
      if (closeIdx === -1) {
        tokens.push({ type: 'text', value: line.slice(startIdx) });
        break;
      }
      tokens.push({ type: 'strong', value: line.slice(startIdx + 2, closeIdx) });
      cursor = closeIdx + 2;
    }
  }

  return tokens;
}

/**
 * Splits a GFM pipe-table row while respecting escaped pipes (`\|`) and pipes
 * inside inline code spans (`` `a | b` ``).
 */
export function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) {
    trimmed = trimmed.slice(0, -1);
  }

  const cells: string[] = [];
  let current = '';
  let inCode = false;

  for (let idx = 0; idx < trimmed.length; idx += 1) {
    const ch = trimmed[idx];
    if (ch === '\\' && idx + 1 < trimmed.length && trimmed[idx + 1] === '|' && !inCode) {
      current += '|';
      idx += 1;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      current += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function inlineTokensPlainText(tokens: InlineToken[]): string {
  return tokens
    .map((tok) => {
      if (tok.type === 'code') return `\`${tok.value}\``;
      if (tok.type === 'strong') return `**${tok.value}**`;
      return tok.value;
    })
    .join('')
    .replace(/\|/g, '\\|');
}

export function serializeMarkdownTable(
  block: Extract<MarkdownBlock, { type: 'table' }>,
): string {
  const headerLine = `| ${block.headers.map(inlineTokensPlainText).join(' | ')} |`;
  const sepLine = `| ${block.headers.map(() => '---').join(' | ')} |`;
  const rowLines = block.rows.map(
    (row) => `| ${block.headers.map((_, ci) => inlineTokensPlainText(row[ci] ?? [])).join(' | ')} |`,
  );
  return [headerLine, sepLine, ...rowLines].join('\n');
}

function computeListIndent(rawLine: string): number {
  const expanded = rawLine.match(/^[\t ]*/)?.[0]?.replace(/\t/g, '  ') ?? '';
  return Math.min(3, Math.floor(expanded.length / 2));
}

function matchCodeFenceStart(line: string): string | null {
  const m = line.match(/^\s*```(.*)$/);
  if (!m) return null;
  const info = m[1].trim();
  // CommonMark: backtick info strings cannot contain backticks (otherwise inline ```` ```foo``` ````)
  if (info.includes('`')) return null;
  const firstWord = info.split(/\s+/)[0] ?? '';
  const cleanLang = firstWord.replace(/[^\w.+-]/g, '');
  return cleanLang || 'text';
}

export function parseMarkdownBlocks(raw: string): MarkdownBlock[] {
  const normalized = raw.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const loopStart = i;
    const line = lines[i];

    const fenceLang = matchCodeFenceStart(line);
    if (fenceLang !== null) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        i += 1;
      }
      blocks.push({
        type: 'code',
        language: fenceLang,
        code: codeLines.join('\n'),
      });
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    const headingMatch = line.match(/^\s*(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(6, headingMatch[1].length) as 1 | 2 | 3 | 4 | 5 | 6;
      blocks.push({
        type: 'heading',
        level,
        tokens: parseInlineTokens(headingMatch[2].trim()),
      });
      i += 1;
      continue;
    }

    // Markdown pipe tables
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line).map((cell) => parseInlineTokens(cell));
      i += 2;
      const rows: InlineToken[][][] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]).map((cell) => parseInlineTokens(cell)));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: MarkdownListItem[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const indent = computeListIndent(lines[i]);
        const content = lines[i].replace(/^\s*[-*]\s+/, '');
        items.push({ indent, tokens: parseInlineTokens(content) });
        i += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: MarkdownListItem[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        const indent = computeListIndent(lines[i]);
        const content = lines[i].replace(/^\s*\d+\.\s+/, '');
        items.push({ indent, tokens: parseInlineTokens(content) });
        i += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paragraphLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      matchCodeFenceStart(lines[i]) === null &&
      !/^\s*(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paragraphLines.push(lines[i]);
      i += 1;
    }

    // Hard termination invariant: always advance at least 1 line even on malformed syntax!
    if (paragraphLines.length === 0 || i <= loopStart) {
      paragraphLines.push(lines[loopStart]);
      i = loopStart + 1;
    }

    blocks.push({
      type: 'paragraph',
      tokens: parseInlineTokens(paragraphLines.join('\n')),
    });
  }

  return blocks;
}
