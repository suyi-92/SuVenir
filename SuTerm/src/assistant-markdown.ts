export type AssistantMarkdownTableAlign = "left" | "center" | "right";

export interface AssistantMarkdownSublist {
  ordered: boolean;
  start?: number;
  items: string[];
}

export interface AssistantMarkdownListItem {
  text: string;
  children: AssistantMarkdownSublist[];
}

export type AssistantMarkdownBlock =
  | { kind: "code"; text: string; language: string; closed: boolean }
  | { kind: "heading"; text: string; level: number }
  | { kind: "hr" }
  | {
      kind: "table";
      headers: string[];
      alignments: AssistantMarkdownTableAlign[];
      rows: string[][];
    }
  | { kind: "blockquote"; blocks: AssistantMarkdownBlock[] }
  | { kind: "list"; ordered: boolean; start?: number; items: AssistantMarkdownListItem[] }
  | { kind: "paragraph"; text: string };

export type AssistantMarkdownInlineToken =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "bold_italic"; children: AssistantMarkdownInlineToken[] }
  | { kind: "bold"; children: AssistantMarkdownInlineToken[] }
  | { kind: "italic"; children: AssistantMarkdownInlineToken[] }
  | { kind: "strike"; children: AssistantMarkdownInlineToken[] };

const fencePattern = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/u;
const headingPattern = /^ {0,3}(#{1,6})[ \t]+([^\n]+)$/u;
const thematicBreakPattern = /^ {0,3}(?:-(?:[ \t]*-){2,}|\*(?:[ \t]*\*){2,}|_(?:[ \t]*_){2,})[ \t]*$/u;
const blockquotePattern = /^ {0,3}>[ \t]?(.*)$/u;
const listLinePattern = /^([ \t]*)(?:([-*+])|(\d{1,9})[.)])[ \t]+([^\n]+)$/u;
const tableDelimiterLinePattern = /^[ \t:|-]+$/u;
const tableDelimiterCellPattern = /^:?-+:?$/u;

const inlineCodeUnit = "`[^`\\n]+`";
const loneBacktickUnit = "`(?![^`\\n]+`)";
const inlineTokenPattern = new RegExp(
  `(${[
    inlineCodeUnit,
    `\\*\\*\\*(?=\\S)(?:${inlineCodeUnit}|${loneBacktickUnit}|[^*\`\\n])+?(?<=\\S)\\*\\*\\*`,
    `\\*\\*(?=\\S)(?:${inlineCodeUnit}|${loneBacktickUnit}|[^*\`\\n]|\\*(?!\\*))+?(?<=\\S)\\*\\*`,
    `~~(?=\\S)(?:${inlineCodeUnit}|${loneBacktickUnit}|[^~\`\\n]|~(?!~))+?(?<=\\S)~~`,
    `\\*(?=\\S)(?:${inlineCodeUnit}|${loneBacktickUnit}|[^*\`\\n])+?(?<=\\S)\\*`,
  ].join("|")})`,
  "gu",
);

function openingFence(line: string): RegExpExecArray | null {
  const match = fencePattern.exec(line);
  return match && (match[1][0] !== "`" || !match[2].includes("`")) ? match : null;
}

function matchListLine(line: string): {
  indent: number;
  ordered: boolean;
  start?: number;
  text: string;
} | null {
  if (thematicBreakPattern.test(line)) return null;
  const match = listLinePattern.exec(line);
  if (!match) return null;
  const indent = Array.from(match[1]).reduce((sum, ch) => sum + (ch === "\t" ? 4 : 1), 0);
  const ordered = match[3] !== undefined;
  return {
    indent,
    ordered,
    ...(ordered ? { start: Number(match[3]) } : {}),
    text: match[4],
  };
}

function isTopLevelListLine(line: string): boolean {
  const matched = matchListLine(line);
  return matched !== null && matched.indent <= 3;
}

function splitTableRow(rawLine: string): string[] {
  const trimmed = rawLine.replace(/^ {0,3}/u, "").replace(/[ \t]+$/u, "");
  const parts: string[] = [];
  let current = "";
  let inCode = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (!inCode && ch === "\\" && i + 1 < trimmed.length && trimmed[i + 1] === "|") {
      current += "|";
      i++;
      continue;
    }
    if (ch === "`") {
      if (inCode) {
        inCode = false;
      } else if (trimmed.indexOf("`", i + 1) !== -1) {
        inCode = true;
      }
      current += ch;
      continue;
    }
    if (ch === "|" && !inCode) {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current);

  if (trimmed.startsWith("|") && parts.length > 0) {
    parts.shift();
  }
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|") && parts.length > 0) {
    parts.pop();
  }
  return parts.map(cell => cell.trim());
}

function hasUnescapedPipeOutsideCode(rawLine: string): boolean {
  let inCode = false;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (!inCode && ch === "\\" && i + 1 < rawLine.length) {
      i++;
      continue;
    }
    if (ch === "`") {
      if (inCode) {
        inCode = false;
      } else if (rawLine.indexOf("`", i + 1) !== -1) {
        inCode = true;
      }
      continue;
    }
    if (ch === "|" && !inCode) return true;
  }
  return false;
}

function parseTableDelimiterRow(
  rawLine: string,
  expectedCols: number,
): AssistantMarkdownTableAlign[] | null {
  if (expectedCols <= 0 || !rawLine.includes("|") || !tableDelimiterLinePattern.test(rawLine)) {
    return null;
  }
  if (expectedCols === 1 && !rawLine.trim().startsWith("|")) {
    return null;
  }
  const cells = splitTableRow(rawLine);
  if (cells.length !== expectedCols) return null;

  const alignments: AssistantMarkdownTableAlign[] = [];
  for (const cell of cells) {
    if (!tableDelimiterCellPattern.test(cell)) return null;
    if (cell.startsWith(":") && cell.endsWith(":")) {
      alignments.push("center");
    } else if (cell.endsWith(":")) {
      alignments.push("right");
    } else {
      alignments.push("left");
    }
  }
  return alignments;
}

function matchTableHeaderAt(
  lines: readonly string[],
  atIndex: number,
): { headers: string[]; alignments: AssistantMarkdownTableAlign[] } | null {
  if (atIndex + 1 >= lines.length) return null;
  const headerLine = lines[atIndex];
  if (
    !headerLine.trim()
    || !hasUnescapedPipeOutsideCode(headerLine)
    || openingFence(headerLine)
    || headingPattern.test(headerLine)
    || thematicBreakPattern.test(headerLine)
    || blockquotePattern.test(headerLine)
    || isTopLevelListLine(headerLine)
  ) {
    return null;
  }
  const headers = splitTableRow(headerLine);
  if (headers.length === 0) return null;
  const alignments = parseTableDelimiterRow(lines[atIndex + 1], headers.length);
  if (!alignments) return null;
  return { headers, alignments };
}

export function parseAssistantMarkdownBlocks(text: string, depth = 0): AssistantMarkdownBlock[] {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: AssistantMarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index++];
    if (!line.trim()) continue;

    const opener = openingFence(line);
    if (opener) {
      const [, marker, info] = opener;
      const start = index;
      while (index < lines.length) {
        const closer = fencePattern.exec(lines[index]);
        if (
          closer
          && closer[1][0] === marker[0]
          && closer[1].length >= marker.length
          && !closer[2].trim()
        ) {
          break;
        }
        index++;
      }
      const closed = index < lines.length;
      const language = info.trim().split(/\s/u, 1)[0].slice(0, 32);
      const code = lines.slice(start, index).join("\n");
      blocks.push({ kind: "code", text: code, language, closed });
      if (closed) index++;
      continue;
    }

    const title = headingPattern.exec(line);
    if (title) {
      blocks.push({
        kind: "heading",
        text: title[2].replace(/[ \t]+#+[ \t]*$/u, ""),
        level: title[1].length,
      });
      continue;
    }

    if (thematicBreakPattern.test(line)) {
      blocks.push({ kind: "hr" });
      continue;
    }

    const quoteMatch = blockquotePattern.exec(line);
    if (quoteMatch) {
      const quoteLines = [quoteMatch[1]];
      while (index < lines.length) {
        const nextQuote = blockquotePattern.exec(lines[index]);
        if (!nextQuote) break;
        quoteLines.push(nextQuote[1]);
        index++;
      }
      const quoteText = quoteLines.join("\n");
      const innerBlocks = depth < 3
        ? parseAssistantMarkdownBlocks(quoteText, depth + 1)
        : [{ kind: "paragraph" as const, text: quoteText }];
      blocks.push({
        kind: "blockquote",
        blocks: innerBlocks.length > 0 ? innerBlocks : [{ kind: "paragraph", text: "" }],
      });
      continue;
    }

    const tableHeader = matchTableHeaderAt(lines, index - 1);
    if (tableHeader) {
      index++; // skip delimiter line
      const rows: string[][] = [];
      while (index < lines.length) {
        const rowLine = lines[index];
        if (
          !rowLine.trim()
          || !hasUnescapedPipeOutsideCode(rowLine)
          || openingFence(rowLine)
          || headingPattern.test(rowLine)
          || thematicBreakPattern.test(rowLine)
          || blockquotePattern.test(rowLine)
          || isTopLevelListLine(rowLine)
        ) {
          break;
        }
        const cells = splitTableRow(rowLine);
        rows.push(
          Array.from({ length: tableHeader.headers.length }, (_, col) => cells[col] ?? ""),
        );
        index++;
      }
      blocks.push({
        kind: "table",
        headers: tableHeader.headers,
        alignments: tableHeader.alignments,
        rows,
      });
      continue;
    }

    const firstItem = matchListLine(line);
    if (firstItem && firstItem.indent <= 3) {
      const baseIndent = firstItem.indent;
      const rootOrdered = firstItem.ordered;
      const items: AssistantMarkdownListItem[] = [{ text: firstItem.text, children: [] }];
      while (index < lines.length) {
        const nextItem = matchListLine(lines[index]);
        if (!nextItem) break;
        if (nextItem.indent >= baseIndent + 2) {
          const parent = items[items.length - 1];
          const lastSub = parent.children[parent.children.length - 1];
          if (lastSub && lastSub.ordered === nextItem.ordered) {
            lastSub.items.push(nextItem.text);
          } else {
            parent.children.push({
              ordered: nextItem.ordered,
              ...(nextItem.ordered ? { start: nextItem.start } : {}),
              items: [nextItem.text],
            });
          }
          index++;
          continue;
        }
        if (nextItem.ordered !== rootOrdered) break;
        items.push({ text: nextItem.text, children: [] });
        index++;
      }
      blocks.push({
        kind: "list",
        ordered: rootOrdered,
        ...(rootOrdered ? { start: firstItem.start } : {}),
        items,
      });
      continue;
    }

    const start = index - 1;
    while (
      index < lines.length
      && lines[index].trim()
      && !openingFence(lines[index])
      && !headingPattern.test(lines[index])
      && !thematicBreakPattern.test(lines[index])
      && !blockquotePattern.test(lines[index])
      && !isTopLevelListLine(lines[index])
      && !matchTableHeaderAt(lines, index)
    ) {
      index++;
    }
    blocks.push({ kind: "paragraph", text: lines.slice(start, index).join("\n") });
  }

  return blocks;
}

export function parseAssistantMarkdownInline(
  text: string,
  depth = 0,
): AssistantMarkdownInlineToken[] {
  if (!text) return [];
  if (depth >= 4) return [{ kind: "text", text }];

  const parts = text.split(inlineTokenPattern);
  const tokens: AssistantMarkdownInlineToken[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 0) {
      tokens.push({ kind: "text", text: part });
      continue;
    }
    if (part.startsWith("`")) {
      tokens.push({ kind: "code", text: part.slice(1, -1) });
      continue;
    }
    if (part.startsWith("***")) {
      tokens.push({
        kind: "bold_italic",
        children: parseAssistantMarkdownInline(part.slice(3, -3), depth + 1),
      });
      continue;
    }
    if (part.startsWith("**")) {
      tokens.push({
        kind: "bold",
        children: parseAssistantMarkdownInline(part.slice(2, -2), depth + 1),
      });
      continue;
    }
    if (part.startsWith("~~")) {
      tokens.push({
        kind: "strike",
        children: parseAssistantMarkdownInline(part.slice(2, -2), depth + 1),
      });
      continue;
    }
    tokens.push({
      kind: "italic",
      children: parseAssistantMarkdownInline(part.slice(1, -1), depth + 1),
    });
  }

  return tokens;
}
