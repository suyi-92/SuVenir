import { createElement, type ReactNode } from "react";

type CodeLanguage = "javascript" | "python" | "shell" | "json" | "configuration";
type PreviewLanguage = CodeLanguage | "markdown";
const extensions: Record<string, PreviewLanguage> = {
  js: "javascript", jsx: "javascript", ts: "javascript", tsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", sh: "shell", bash: "shell", zsh: "shell", json: "json", jsonc: "json",
  yaml: "configuration", yml: "configuration", toml: "configuration", ini: "configuration", conf: "configuration",
  md: "markdown", markdown: "markdown",
};
const fences: Record<string, CodeLanguage> = { javascript: "javascript", typescript: "javascript", python: "python", shell: "shell", shellscript: "shell" };

export function sftpEditorPreviewLanguage(path: string): PreviewLanguage | undefined {
  const extension = /\.([a-z]+)$/iu.exec(path)?.[1].toLowerCase();
  return extension && Object.hasOwn(extensions, extension) ? extensions[extension] : undefined;
}

const keywords: Record<CodeLanguage, ReadonlySet<string>> = {
  javascript: new Set("async await break case class const continue default else export extends false for function if import interface let new null return switch throw true try type undefined var while yield".split(" ")),
  python: new Set("and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None not or pass raise return True try while with yield".split(" ")),
  shell: new Set("case do done elif else esac export fi for function if in local readonly return set then until while".split(" ")),
  json: new Set(["true", "false", "null"]),
  configuration: new Set(["true", "false", "null", "yes", "no", "on", "off"]),
};

function highlighted(text: string, language: CodeLanguage): ReactNode {
  const slashComments = language === "javascript" || language === "json";
  const atoms = slashComments
    ? /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|\b\d+(?:\.\d+)?\b|[a-z_$][\w$]*/giu
    : /#[^\n]*|"(?:\\[^\n]|[^"\\\n])*"|'(?:\\[^\n]|[^'\\\n])*'|\b\d+(?:\.\d+)?\b|[a-z_][\w]*/giu;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(atoms)) {
    const token = match[0], index = match.index!;
    const category = token.startsWith("#") || token.startsWith("//") || token.startsWith("/*") ? "comment"
      : /^["'`]/u.test(token) ? "string" : /^\d/u.test(token) ? "number" : keywords[language].has(token) ? "keyword" : "";
    if (!category) continue;
    nodes.push(text.slice(cursor, index), <span className={`sftp-syntax-${category}`} key={index}>{token}</span>);
    cursor = index + token.length;
  }
  nodes.push(text.slice(cursor));
  return nodes;
}

function inlineMarkdown(text: string): ReactNode {
  if (text.length > 4096) return text;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/`([^`\n]+)`|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|\[([^\]\n]+)\]\(([^)\n]+)\)/gu)) {
    const index = match.index!;
    nodes.push(text.slice(cursor, index));
    nodes.push(match[1] ? <code key={index}>{match[1]}</code>
      : match[2] ? <strong key={index}>{match[2]}</strong>
      : match[3] ? <em key={index}>{match[3]}</em>
      : `${match[4]} (${match[5]})`);
    cursor = index + match[0].length;
  }
  nodes.push(text.slice(cursor));
  return nodes;
}

function markdown(text: string): ReactNode {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length;) {
    const key = index;
    const line = lines[index++];
    const fence = /^ {0,3}(`{3,}|~{3,})(?![`~])(.*)$/u.exec(line);
    if (fence) {
      const code: string[] = [];
      const end = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`, "u");
      while (index < lines.length && !end.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index++;
      const label = fence[2].trim().toLowerCase();
      const language: PreviewLanguage | undefined = Object.hasOwn(fences, label) ? fences[label]
        : Object.hasOwn(extensions, label) ? extensions[label] : undefined;
      const source = code.join("\n");
      blocks.push(<pre key={key}><code>{language && language !== "markdown" ? highlighted(source, language) : source}</code></pre>);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+)$/u.exec(line);
    if (heading) {
      blocks.push(createElement(`h${Math.min(6, heading[1].length + 1)}`, { key }, inlineMarkdown(heading[2])));
      continue;
    }
    const list = /^(?:[-*+]\s+|\d{1,9}\.\s+)(.*)$/u;
    const first = list.exec(line);
    if (first) {
      const ordered = /^\d/u.test(line);
      const items = [first[1]];
      while (index < lines.length && /^\d/u.test(lines[index]) === ordered) {
        const next = list.exec(lines[index]);
        if (!next) break;
        index++;
        items.push(next[1]);
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(<List key={key}>{items.map((item, itemIndex) => <li key={itemIndex}>{inlineMarkdown(item)}</li>)}</List>);
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/u.test(line)) blocks.push(<hr key={key} />);
    else if (line.startsWith("> ")) blocks.push(<blockquote key={key}>{inlineMarkdown(line.slice(2))}</blockquote>);
    else if (line.trim()) blocks.push(<p key={key}>{inlineMarkdown(line)}</p>);
  }
  return blocks;
}

const previewLimit = 48 * 1024;
export function SftpEditorPreview({ text, language }: { text: string; language: PreviewLanguage }) {
  const source = text.slice(0, previewLimit);
  return <>
    <div className="sftp-editor-preview ui-scroll-area" role="region" tabIndex={0} aria-label={language === "markdown" ? "Markdown 内容" : "语法预览内容"}>
      {language === "markdown" ? markdown(source) : <pre><code>{highlighted(source, language)}</code></pre>}
    </div>
    {text.length > previewLimit && <p className="ssh-hint">仅预览前 {previewLimit.toLocaleString("zh-CN")} 个字符。</p>}
  </>;
}
