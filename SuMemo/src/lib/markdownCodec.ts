import type { JSONContent } from '@tiptap/core';

export interface InlineMark {
  type: 'bold' | 'italic' | 'strike' | 'code' | 'highlight' | 'link';
  attrs?: Record<string, unknown>;
}

/**
 * Strips inline Markdown syntax (`**`, `*`, `~~`, `==`, `` ` ``, links, and images)
 * into clean human-readable preview text for list rows, cards, and CommandPalette.
 */
export function stripInlineMarkdown(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => (alt.trim() ? `[图片: ${alt.trim()}]` : '[图片]'))
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/==([^=]+)==/g, '$1')
    .replace(/~~([^~]+)~~/g, '$1')
    .replace(/(^|[^*])\*([^*]+)\*(?!\*)/g, '$1$2')
    .trim();
}

const INLINE_TOKEN_RE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|==[^=\n]+==|~~[^~\n]+~~|\[[^\]]+\]\([^)\s]+\)|(?<!\*)\*[^*\n]+\*(?!\*))/g;

export function parseInlineNodes(text: string): JSONContent[] {
  if (!text) return [];
  const out: JSONContent[] = [];
  let lastIdx = 0;

  const pushPlain = (slice: string) => {
    if (!slice) return;
    out.push({ type: 'text', text: slice });
  };

  for (const match of text.matchAll(INLINE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      pushPlain(text.slice(lastIdx, idx));
    }
    const tok = match[0];
    if (tok.startsWith('`') && tok.endsWith('`')) {
      out.push({
        type: 'text',
        text: tok.slice(1, -1),
        marks: [{ type: 'code' }],
      });
    } else if (tok.startsWith('**') && tok.endsWith('**')) {
      out.push({
        type: 'text',
        text: tok.slice(2, -2),
        marks: [{ type: 'bold' }],
      });
    } else if (tok.startsWith('==') && tok.endsWith('==')) {
      out.push({
        type: 'text',
        text: tok.slice(2, -2),
        marks: [{ type: 'highlight' }],
      });
    } else if (tok.startsWith('~~') && tok.endsWith('~~')) {
      out.push({
        type: 'text',
        text: tok.slice(2, -2),
        marks: [{ type: 'strike' }],
      });
    } else if (tok.startsWith('[') && tok.includes('](') && tok.endsWith(')')) {
      const splitPos = tok.indexOf('](');
      const label = tok.slice(1, splitPos);
      const href = tok.slice(splitPos + 2, -1);
      out.push({
        type: 'text',
        text: label,
        marks: [{ type: 'link', attrs: { href } }],
      });
    } else if (tok.startsWith('*') && tok.endsWith('*')) {
      out.push({
        type: 'text',
        text: tok.slice(1, -1),
        marks: [{ type: 'italic' }],
      });
    } else {
      pushPlain(tok);
    }
    lastIdx = idx + tok.length;
  }

  if (lastIdx < text.length) {
    pushPlain(text.slice(lastIdx));
  }

  return out;
}

function makeParagraph(text: string): JSONContent {
  const content = parseInlineNodes(text);
  return content.length > 0 ? { type: 'paragraph', content } : { type: 'paragraph' };
}

const HEADING_RE = /^(#{1,3})[ \t]+(.*)$/;
const HR_RE = /^(?:---+|\*\*\*+|___+)[ \t]*$/;
const CODE_FENCE_RE = /^```([a-zA-Z0-9_-]*)[ \t]*$/;
const IMAGE_LINE_RE = /^!\[([^\]]*)\]\(([^)]+)\)[ \t]*$/;
const BLOCKQUOTE_RE = /^>[ \t]?(.*)$/;
const TASK_ITEM_RE = /^([ \t]*)-\s*\[([ xX])\](?:[ \t]+(.*))?$/;
const BULLET_ITEM_RE = /^([ \t]*)[-*][ \t]+(.*)$/;
const ORDERED_ITEM_RE = /^([ \t]*)(\d+)\.[ \t]+(.*)$/;

function indentWidth(ws: string): number {
  let n = 0;
  for (const ch of ws) n += ch === '\t' ? 2 : 1;
  return n;
}

function parseTaskList(lines: string[], startIndex: number, baseIndent: number): {
  node: JSONContent;
  nextIndex: number;
} {
  const items: JSONContent[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i]!;
    const m = TASK_ITEM_RE.exec(line);
    if (!m) break;
    const ind = indentWidth(m[1]!);
    if (ind < baseIndent) break;
    if (ind > baseIndent && items.length > 0) {
      const sub = parseTaskList(lines, i, ind);
      const prev = items[items.length - 1]!;
      prev.content = [...(prev.content ?? []), sub.node];
      i = sub.nextIndex;
      continue;
    }
    const checked = m[2]!.toLowerCase() === 'x';
    const text = m[3] ?? '';
    items.push({
      type: 'taskItem',
      attrs: { checked },
      content: [makeParagraph(text)],
    });
    i += 1;
  }

  return {
    node: { type: 'taskList', content: items },
    nextIndex: i,
  };
}

function parseBulletList(lines: string[], startIndex: number, baseIndent: number): {
  node: JSONContent;
  nextIndex: number;
} {
  const items: JSONContent[] = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i]!;
    if (TASK_ITEM_RE.test(line)) break;
    const m = BULLET_ITEM_RE.exec(line);
    if (!m) break;
    const ind = indentWidth(m[1]!);
    if (ind < baseIndent) break;
    if (ind > baseIndent && items.length > 0) {
      const sub = parseBulletList(lines, i, ind);
      const prev = items[items.length - 1]!;
      prev.content = [...(prev.content ?? []), sub.node];
      i = sub.nextIndex;
      continue;
    }
    items.push({
      type: 'listItem',
      content: [makeParagraph(m[2] ?? '')],
    });
    i += 1;
  }

  return {
    node: { type: 'bulletList', content: items },
    nextIndex: i,
  };
}

function parseOrderedList(lines: string[], startIndex: number, baseIndent: number): {
  node: JSONContent;
  nextIndex: number;
} {
  const items: JSONContent[] = [];
  let i = startIndex;
  let startNum = 1;

  while (i < lines.length) {
    const line = lines[i]!;
    const m = ORDERED_ITEM_RE.exec(line);
    if (!m) break;
    const ind = indentWidth(m[1]!);
    if (ind < baseIndent) break;
    if (ind > baseIndent && items.length > 0) {
      const sub = parseOrderedList(lines, i, ind);
      const prev = items[items.length - 1]!;
      prev.content = [...(prev.content ?? []), sub.node];
      i = sub.nextIndex;
      continue;
    }
    if (items.length === 0) {
      startNum = Number(m[2]) || 1;
    }
    items.push({
      type: 'listItem',
      content: [makeParagraph(m[3] ?? '')],
    });
    i += 1;
  }

  return {
    node: {
      type: 'orderedList',
      attrs: { start: startNum },
      content: items,
    },
    nextIndex: i,
  };
}

function parseBlocks(lines: string[]): JSONContent[] {
  const blocks: JSONContent[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    // Blank separator line between blocks:
    // A single blank line separates blocks; consecutive extra blank lines preserve intentional vertical air.
    if (line.trim() === '') {
      let blanks = 0;
      while (i < lines.length && lines[i]!.trim() === '') {
        blanks += 1;
        i += 1;
      }
      if (blocks.length > 0 && i < lines.length && blanks >= 2) {
        for (let b = 1; b < blanks; b += 1) {
          blocks.push({ type: 'paragraph' });
        }
      }
      continue;
    }

    // Fenced code block
    const fence = CODE_FENCE_RE.exec(line);
    if (fence) {
      const language = fence[1] || null;
      i += 1;
      const codeLines: string[] = [];
      while (i < lines.length && !/^```[ \t]*$/.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }
      if (i < lines.length) i += 1; // consume closing ```
      const codeText = codeLines.join('\n');
      blocks.push({
        type: 'codeBlock',
        attrs: { language },
        content: codeText ? [{ type: 'text', text: codeText }] : undefined,
      });
      continue;
    }

    // Horizontal rule
    if (HR_RE.test(line)) {
      blocks.push({ type: 'horizontalRule' });
      i += 1;
      continue;
    }

    // ATX Heading (# .. ###)
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = Math.min(3, heading[1]!.length);
      const content = parseInlineNodes(heading[2]!);
      blocks.push({
        type: 'heading',
        attrs: { level },
        content: content.length > 0 ? content : undefined,
      });
      i += 1;
      continue;
    }

    // Standalone image
    const img = IMAGE_LINE_RE.exec(line);
    if (img) {
      blocks.push({
        type: 'image',
        attrs: { alt: img[1] || '', src: img[2]! },
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (BLOCKQUOTE_RE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const qm = BLOCKQUOTE_RE.exec(lines[i]!);
        if (!qm) break;
        quoteLines.push(qm[1]!);
        i += 1;
      }
      const inner = parseBlocks(quoteLines);
      blocks.push({
        type: 'blockquote',
        content: inner.length > 0 ? inner : [{ type: 'paragraph' }],
      });
      continue;
    }

    // Task list
    const taskMatch = TASK_ITEM_RE.exec(line);
    if (taskMatch) {
      const parsed = parseTaskList(lines, i, indentWidth(taskMatch[1]!));
      blocks.push(parsed.node);
      i = parsed.nextIndex;
      continue;
    }

    // Bullet list
    const bulletMatch = BULLET_ITEM_RE.exec(line);
    if (bulletMatch) {
      const parsed = parseBulletList(lines, i, indentWidth(bulletMatch[1]!));
      blocks.push(parsed.node);
      i = parsed.nextIndex;
      continue;
    }

    // Ordered list
    const orderedMatch = ORDERED_ITEM_RE.exec(line);
    if (orderedMatch) {
      const parsed = parseOrderedList(lines, i, indentWidth(orderedMatch[1]!));
      blocks.push(parsed.node);
      i = parsed.nextIndex;
      continue;
    }

    // Standard paragraph line
    blocks.push(makeParagraph(line));
    i += 1;
  }

  return blocks;
}

export function markdownToDoc(md: string): JSONContent {
  const normalized = (md ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }
  const blocks = parseBlocks(normalized.split('\n'));
  return {
    type: 'doc',
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }],
  };
}

function serializeInline(nodes?: JSONContent[]): string {
  if (!nodes || nodes.length === 0) return '';
  let out = '';
  for (const node of nodes) {
    if (node.type === 'hardBreak') {
      out += '\n';
      continue;
    }
    if (node.type === 'image') {
      const alt = String(node.attrs?.alt ?? '');
      const src = String(node.attrs?.src ?? '');
      if (src) out += `![${alt}](${src})`;
      continue;
    }
    if (node.type !== 'text' || typeof node.text !== 'string') continue;

    let piece = node.text;
    const marks = node.marks ?? [];
    const hasCode = marks.some((m) => m.type === 'code');
    if (hasCode) {
      piece = `\`${piece}\``;
    } else {
      for (const mark of marks) {
        if (mark.type === 'bold') piece = `**${piece}**`;
        else if (mark.type === 'italic') piece = `*${piece}*`;
        else if (mark.type === 'strike') piece = `~~${piece}~~`;
        else if (mark.type === 'highlight') piece = `==${piece}==`;
        else if (mark.type === 'link' && mark.attrs?.href) {
          piece = `[${piece}](${String(mark.attrs.href)})`;
        }
      }
    }
    out += piece;
  }
  return out;
}

function serializeList(node: JSONContent, indent = ''): string {
  const items = node.content ?? [];
  const lines: string[] = [];

  if (node.type === 'taskList') {
    for (const item of items) {
      const checked = Boolean(item.attrs?.checked);
      const children = item.content ?? [];
      const firstPara = children.find((c) => c.type === 'paragraph');
      const headText = serializeInline(firstPara?.content);
      lines.push(`${indent}- [${checked ? 'x' : ' '}] ${headText}`.trimEnd());
      for (const child of children) {
        if (child === firstPara) continue;
        if (child.type === 'taskList' || child.type === 'bulletList' || child.type === 'orderedList') {
          const sub = serializeList(child, `${indent}  `);
          if (sub) lines.push(sub);
        } else if (child.type === 'paragraph') {
          const extra = serializeInline(child.content);
          if (extra) lines.push(`${indent}  ${extra}`);
        }
      }
    }
    return lines.join('\n');
  }

  const isOrdered = node.type === 'orderedList';
  let num = Number(node.attrs?.start ?? 1) || 1;

  for (const item of items) {
    const prefix = isOrdered ? `${num++}.` : '-';
    const children = item.content ?? [];
    const firstPara = children.find((c) => c.type === 'paragraph');
    const headText = serializeInline(firstPara?.content);
    lines.push(`${indent}${prefix} ${headText}`.trimEnd());
    for (const child of children) {
      if (child === firstPara) continue;
      if (child.type === 'taskList' || child.type === 'bulletList' || child.type === 'orderedList') {
        const sub = serializeList(child, `${indent}  `);
        if (sub) lines.push(sub);
      } else if (child.type === 'paragraph') {
        const extra = serializeInline(child.content);
        if (extra) lines.push(`${indent}  ${extra}`);
      }
    }
  }

  return lines.join('\n');
}

function serializeBlocks(blocks: JSONContent[]): string {
  const chunks: Array<{ type: string; text: string; emptyPara?: boolean }> = [];

  for (const block of blocks) {
    switch (block.type) {
      case 'paragraph': {
        const text = serializeInline(block.content);
        chunks.push({ type: 'paragraph', text, emptyPara: text.length === 0 });
        break;
      }
      case 'heading': {
        const level = Math.max(1, Math.min(3, Number(block.attrs?.level ?? 2)));
        const text = serializeInline(block.content);
        chunks.push({ type: 'heading', text: `${'#'.repeat(level)} ${text}`.trimEnd() });
        break;
      }
      case 'taskList':
      case 'bulletList':
      case 'orderedList': {
        chunks.push({ type: block.type, text: serializeList(block) });
        break;
      }
      case 'blockquote': {
        const inner = serializeBlocks(block.content ?? []);
        const quoted = inner
          .split('\n')
          .map((l) => (l ? `> ${l}` : '>'))
          .join('\n');
        chunks.push({ type: 'blockquote', text: quoted });
        break;
      }
      case 'codeBlock': {
        const lang = String(block.attrs?.language ?? '');
        const body = (block.content ?? []).map((c) => c.text ?? '').join('');
        chunks.push({ type: 'codeBlock', text: `\`\`\`${lang}\n${body}\n\`\`\`` });
        break;
      }
      case 'horizontalRule': {
        chunks.push({ type: 'horizontalRule', text: '---' });
        break;
      }
      case 'image': {
        const alt = String(block.attrs?.alt ?? '');
        const src = String(block.attrs?.src ?? '');
        if (src) {
          chunks.push({ type: 'image', text: `![${alt}](${src})` });
        }
        break;
      }
      default:
        break;
    }
  }

  // Trim trailing empty paragraphs so normal editing never leaves trailing whitespace bloat
  while (chunks.length > 0 && chunks[chunks.length - 1]!.emptyPara) {
    chunks.pop();
  }
  while (chunks.length > 0 && chunks[0]!.emptyPara) {
    chunks.shift();
  }
  if (chunks.length === 0) return '';

  let out = '';
  for (let i = 0; i < chunks.length; i += 1) {
    const cur = chunks[i]!;
    if (i === 0) {
      out += cur.text;
      continue;
    }
    const prev = chunks[i - 1]!;
    if (cur.emptyPara) {
      out += '\n';
    } else if (prev.emptyPara) {
      out += `\n\n${cur.text}`;
    } else if (prev.type === 'paragraph' && cur.type === 'paragraph') {
      out += `\n${cur.text}`;
    } else {
      out += `\n\n${cur.text}`;
    }
  }

  return out;
}

export function docToMarkdown(doc: JSONContent | null | undefined): string {
  if (!doc || !Array.isArray(doc.content)) return '';
  return serializeBlocks(doc.content);
}

/**
 * Returns true when two Markdown documents differ solely by `- [ ]` <-> `- [x]` task checkbox state,
 * allowing task-item clicks to flush to SQLite immediately without keystroke debounce delay.
 */
export function isTaskCheckboxToggleOnly(prevMd: string, nextMd: string): boolean {
  if (prevMd === nextMd) return false;
  const normalizeTasks = (s: string) => s.replace(/^([ \t]*-\s*\[)[ xX](\])/gm, '$1 $2');
  return normalizeTasks(prevMd) === normalizeTasks(nextMd);
}
