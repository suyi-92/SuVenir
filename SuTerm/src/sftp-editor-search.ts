import { SFTP_EDITOR_FILE_LIMIT, SFTP_EDITOR_NEWLINE_EDITS_LIMIT, type SftpEditorPatch } from "./sftp-editor-model.ts";

interface Range { start: number; end: number }
export type EditorSearchAction = "next" | "previous" | "replace" | "all";
export interface EditorSearchRequest {
  text: string;
  query: string;
  replacement: string;
  regex: boolean;
  matchCase: boolean;
  selection: Range;
  skipCurrent: boolean;
  action: EditorSearchAction;
}
export type EditorSearchResult =
  | { type: "match"; range: Range; wrapped: boolean }
  | { type: "replace"; count: number; edit?: Pick<SftpEditorPatch, "start" | "deleteCount" | "text" | "newlineEdits"> }
  | { type: "missing" };

const quotePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const newlineCount = (value: string) => {
  let count = 0;
  for (let index = value.indexOf("\n"); index !== -1; index = value.indexOf("\n", index + 1)) count++;
  return count;
};

function* replacementParts(replacement: string, match: RegExpMatchArray, source: string): Iterable<string> {
  let cursor = 0, next = 0;
  for (let marker = replacement.indexOf("$", next); marker !== -1; marker = replacement.indexOf("$", next)) {
    const code = replacement[marker + 1];
    next = marker + 1;
    let end = marker + 2;
    let value: string | undefined;
    if (code === "$") value = "$";
    else if (code === "&") value = match[0];
    else if (code === "`") value = source.slice(0, match.index!);
    else if (code === "'") value = source.slice(match.index! + match[0].length);
    else if (code === "<" && match.groups) {
      const close = replacement.indexOf(">", end);
      if (close !== -1) {
        value = match.groups[replacement.slice(end, close)] ?? "";
        end = close + 1;
      }
    } else if (code && /\d/u.test(code)) {
      let capture = Number(code);
      const second = replacement[end];
      if (second && /\d/u.test(second) && capture * 10 + Number(second) < match.length && capture * 10 + Number(second) !== 0) {
        capture = capture * 10 + Number(second);
        end++;
      }
      if (capture > 0 && capture < match.length) value = match[capture] ?? "";
    }
    if (value === undefined) continue;
    yield replacement.slice(cursor, marker);
    yield value;
    cursor = next = end;
  }
  yield replacement.slice(cursor);
}

export function searchEditorText(request: EditorSearchRequest): EditorSearchResult {
  const { text, query, replacement, regex, matchCase, selection, skipCurrent, action } = request;
  if (!query) return { type: "missing" };
  if (query.length > 4096 || regex && replacement.length > 4096) throw new Error("查找表达式和正则替换模板最多为 4096 个字符。");
  let pattern: RegExp;
  const flags = `gu${regex ? "m" : ""}${matchCase ? "" : "i"}`;
  try { pattern = new RegExp(regex ? query : quotePattern(query), flags); }
  catch { throw new Error("正则表达式无效，请检查语法。"); }
  const chunks: string[] = [];
  const newlineEdits: number[] = [];
  let count = 0;
  let start = -1;
  let cursor = 0;
  let retainedLines = 0;
  let outputLength = 0;
  let fallback: Range | undefined;
  let previous: Range | undefined;
  function append(part: string) {
    outputLength += part.length;
    if (outputLength > SFTP_EDITOR_FILE_LIMIT) throw new Error("替换结果超过单文件 2 MiB 预算。");
    if (part) chunks.push(part);
  }
  for (const match of text.matchAll(pattern)) {
    const index = match.index!;
    const end = index + match[0].length;
    const range = { start: index, end };
    const isSelection = index === selection.start && end === selection.end;
    if (action === "previous") {
      fallback = range;
      if (end <= selection.start && !(isSelection && skipCurrent)) previous = range;
      continue;
    }
    if (action === "next" || action === "replace" && !isSelection) {
      if (action === "next" && index >= selection.end && !(isSelection && skipCurrent)) return { type: "match", range, wrapped: false };
      if (!fallback || action === "replace" && fallback.start < selection.end && index >= selection.end) fallback = range;
      continue;
    }
    if (start < 0) { start = index; cursor = index; }
    const between = text.slice(cursor, index);
    append(between);
    retainedLines += newlineCount(between);
    const removedLines = newlineCount(match[0]);
    let insertedLines = 0;
    for (const part of regex ? replacementParts(replacement, match, text) : [replacement]) {
      append(part);
      insertedLines += newlineCount(part);
    }
    if (insertedLines === removedLines) retainedLines += removedLines;
    else {
      if (newlineEdits.length >= SFTP_EDITOR_NEWLINE_EDITS_LIMIT) throw new Error("本次替换涉及过多换行，已保留原文。");
      newlineEdits.push(retainedLines, removedLines, insertedLines);
      retainedLines = 0;
    }
    cursor = end;
    count++;
    if (action === "replace") break;
  }
  if (previous) return { type: "match", range: previous, wrapped: false };
  if (fallback && !count) return { type: "match", range: fallback, wrapped: action !== "replace" || fallback.start < selection.end };
  if (!count) return { type: "missing" };
  const value = chunks.join("");
  if (text.length - (cursor - start) + value.length > SFTP_EDITOR_FILE_LIMIT) throw new Error("替换结果超过单文件 2 MiB 预算。");
  return { type: "replace", count, edit: { start, deleteCount: cursor - start, text: value, newlineEdits } };
}
