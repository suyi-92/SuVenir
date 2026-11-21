import { useMemo, useState, type MouseEvent } from "react";
import { Button, Notice } from "@mono-ui/core";
import { SuTermTooltip } from "./SuTermTooltip";

type Block =
  | { kind: "code"; text: string; language: string; closed: boolean }
  | { kind: "heading"; text: string; level: number }
  | { kind: "list"; items: string[]; start?: number }
  | { kind: "paragraph"; text: string };

const fence = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\n]*)$/u;
const heading = /^ {0,3}(#{1,6})[ \t]+([^\n]+)$/u;
const listItem = /^ {0,3}(?:[-*+]|(\d{1,9})[.)])[ \t]+([^\n]+)$/u;

function openingFence(line: string) {
  const match = fence.exec(line);
  return match && (match[1][0] !== "`" || !match[2].includes("`")) ? match : null;
}

function markdownBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: Block[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index++];
    if (!line.trim()) continue;

    const opener = openingFence(line);
    if (opener) {
      const [, marker, info] = opener;
      const start = index;
      while (index < lines.length) {
        const closer = fence.exec(lines[index]);
        if (closer && closer[1][0] === marker[0] && closer[1].length >= marker.length && !closer[2].trim()) break;
        index++;
      }
      const closed = index < lines.length;
      const language = info.trim().split(/\s/u, 1)[0].slice(0, 32);
      const code = lines.slice(start, index).join("\n");
      blocks.push({ kind: "code", text: code, language, closed });
      if (closed) index++;
      continue;
    }

    const title = heading.exec(line);
    if (title) {
      blocks.push({ kind: "heading", text: title[2].replace(/[ \t]+#+[ \t]*$/u, ""), level: title[1].length });
      continue;
    }

    const item = listItem.exec(line);
    if (item) {
      const items = [item[2]];
      const ordered = item[1] !== undefined;
      for (; index < lines.length; index++) {
        const next = listItem.exec(lines[index]);
        if (!next || ordered !== (next[1] !== undefined)) break;
        items.push(next[2]);
      }
      blocks.push({ kind: "list", items, start: ordered ? Number(item[1]) : undefined });
      continue;
    }

    const start = index - 1;
    while (index < lines.length && lines[index].trim()
      && !openingFence(lines[index]) && !heading.test(lines[index]) && !listItem.test(lines[index])) index++;
    blocks.push({ kind: "paragraph", text: lines.slice(start, index).join("\n") });
  }
  return blocks;
}

function inline(text: string) {
  return text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*)/gu).map((part, index) => {
    if (index % 2 === 0) return part;
    if (part.startsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    if (part.startsWith("**")) return <strong key={index}>{part.slice(2, -2)}</strong>;
    return <em key={index}>{part.slice(1, -1)}</em>;
  });
}

function CodeBlock({ block, allowActions, draftDescription, onDraft, onSaveCommand }: {
  block: Extract<Block, { kind: "code" }>;
  allowActions: boolean;
  draftDescription: string;
  onDraft?: (text: string) => void;
  onSaveCommand?: (text: string, sourceButton: HTMLButtonElement) => void;
}) {
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  async function copy() {
    setStatus("");
    setError("");
    try {
      await navigator.clipboard.writeText(block.text);
      setStatus("已复制");
    } catch {
      setError("无法写入剪贴板。");
    }
  }
  function draft() {
    setStatus("");
    setError("");
    try {
      onDraft?.(block.text);
      setStatus("已放入命令草稿");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法放入命令草稿。");
    }
  }
  function saveCommand(event: MouseEvent<HTMLButtonElement>) {
    setStatus("");
    setError("");
    try {
      onSaveCommand?.(block.text, event.currentTarget);
      setStatus("已打开新建命令");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "无法打开命令编辑器。");
    }
  }
  const actions = allowActions && block.closed && !!block.text;
  return <div className="ai-assistant-code">
    {(block.language || actions) && <div className="ai-assistant-code-heading">
      {block.language && <span>{block.language}</span>}
      {actions && <div className="ai-assistant-code-actions">
        <Button type="button" size="sm" variant="ghost" onClick={() => void copy()}>复制</Button>
        {onSaveCommand && <Button type="button" size="sm" variant="ghost" onClick={saveCommand}>保存为指令</Button>}
        <SuTermTooltip content={draftDescription}>
          <Button type="button" size="sm" variant="ghost" disabled={!onDraft}
            aria-description={draftDescription} onClick={draft}>放入命令草稿</Button>
        </SuTermTooltip>
      </div>}
    </div>}
    <pre className="ui-scroll-area" tabIndex={0}><code>{block.text}</code></pre>
    {status && <div className="ai-assistant-code-status" role="status">{status}</div>}
    {error && <Notice tone="danger" announce>{error}</Notice>}
  </div>;
}

export function AssistantMarkdown({ text, allowActions, draftDescription, onDraft, onSaveCommand }: {
  text: string;
  allowActions: boolean;
  draftDescription: string;
  onDraft?: (text: string) => void;
  onSaveCommand?: (text: string, sourceButton: HTMLButtonElement) => void;
}) {
  const blocks = useMemo(() => markdownBlocks(text), [text]);
  // Render each supported Markdown element as React text or fixed elements.
  return <div className="ai-assistant-markdown">{blocks.map((block, index) => {
    if (block.kind === "code") return <CodeBlock key={index} block={block}
      allowActions={allowActions} draftDescription={draftDescription} onDraft={onDraft} onSaveCommand={onSaveCommand} />;
    if (block.kind === "heading") {
      const Title = (["h3", "h4", "h5", "h6"] as const)[Math.min(3, block.level - 1)];
      return <Title key={index}>{inline(block.text)}</Title>;
    }
    if (block.kind === "list") {
      const items = block.items.map((item, itemIndex) => <li key={itemIndex}>{inline(item)}</li>);
      return block.start === undefined ? <ul key={index}>{items}</ul> : <ol key={index} start={block.start}>{items}</ol>;
    }
    return <p key={index}>{inline(block.text)}</p>;
  })}</div>;
}
