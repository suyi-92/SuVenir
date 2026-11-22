import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { Button, Notice } from "@sukit/core";
import { Check, Copy } from "lucide-react";
import {
  parseAssistantMarkdownBlocks,
  parseAssistantMarkdownInline,
  type AssistantMarkdownBlock,
  type AssistantMarkdownInlineToken,
  type AssistantMarkdownListItem,
  type AssistantMarkdownSublist,
  type AssistantMarkdownTableAlign,
} from "./assistant-markdown";

export {
  parseAssistantMarkdownBlocks,
  parseAssistantMarkdownInline,
  type AssistantMarkdownBlock,
  type AssistantMarkdownInlineToken,
  type AssistantMarkdownListItem,
  type AssistantMarkdownSublist,
  type AssistantMarkdownTableAlign,
};

export interface AssistantCodeBlockAction {
  id: string;
  label: string;
  tooltip?: string;
  description?: string;
  icon: ReactNode;
  disabled?: boolean;
  statusText?: string;
  onRun(code: string, sourceButton: HTMLButtonElement): void | Promise<void>;
}

export interface AssistantMarkdownProps {
  text: string;
  allowActions?: boolean;
  codeActions?: readonly AssistantCodeBlockAction[];
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
}

function renderInlineTokens(tokens: readonly AssistantMarkdownInlineToken[]): ReactNode {
  return tokens.map((token, index) => {
    switch (token.kind) {
      case "text":
        return <Fragment key={index}>{token.text}</Fragment>;
      case "code":
        return <code key={index}>{token.text}</code>;
      case "bold_italic":
        return <strong key={index}><em>{renderInlineTokens(token.children)}</em></strong>;
      case "bold":
        return <strong key={index}>{renderInlineTokens(token.children)}</strong>;
      case "italic":
        return <em key={index}>{renderInlineTokens(token.children)}</em>;
      case "strike":
        return <del key={index}>{renderInlineTokens(token.children)}</del>;
    }
  });
}

function renderInline(text: string): ReactNode {
  return renderInlineTokens(parseAssistantMarkdownInline(text));
}

function CodeBlock({
  block,
  allowActions,
  codeActions,
  renderTooltip,
}: {
  block: Extract<AssistantMarkdownBlock, { kind: "code" }>;
  allowActions: boolean;
  codeActions?: readonly AssistantCodeBlockAction[];
  renderTooltip?: (content: string, child: ReactElement) => ReactNode;
}) {
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const wrapTip = (content: string, element: ReactElement): ReactNode =>
    renderTooltip ? renderTooltip(content, element) : element;

  async function handleCopy() {
    setStatus("");
    setError("");
    try {
      await navigator.clipboard.writeText(block.text);
      setCopied(true);
      setStatus("已复制");
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = setTimeout(() => {
        copyTimerRef.current = null;
        setCopied(false);
      }, 1800);
    } catch {
      setCopied(false);
      setError("无法写入剪贴板。");
    }
  }

  async function handleRunAction(
    action: AssistantCodeBlockAction,
    event: MouseEvent<HTMLButtonElement>,
  ) {
    setStatus("");
    setError("");
    const button = event.currentTarget;
    try {
      await action.onRun(block.text, button);
      if (action.statusText) {
        setStatus(action.statusText);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : `无法执行「${action.label}」。`);
    }
  }

  const actionsVisible = allowActions && block.closed && !!block.text;
  const headingLabel = block.language || (actionsVisible ? "code" : "");

  return (
    <div className="ai-assistant-code">
      {(headingLabel || actionsVisible) && (
        <div className="ai-assistant-code-heading">
          {headingLabel && <span className="ai-assistant-code-lang">{headingLabel}</span>}
          {status && (
            <span className="ai-assistant-code-status" role="status">
              {status}
            </span>
          )}
          {actionsVisible && (
            <div className="ai-assistant-code-actions">
              <span className="ai-assistant-code-action-slot" data-copied={copied ? "true" : undefined}>
                {wrapTip(
                  copied ? "已复制" : "复制代码",
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-icon-only
                    aria-label="复制"
                    onClick={() => void handleCopy()}
                  >
                    {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                  </Button>,
                )}
              </span>
              {codeActions?.map(action => (
                <span key={action.id} className="ai-assistant-code-action-slot">
                  {wrapTip(
                    action.tooltip ?? action.label,
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      data-icon-only
                      aria-label={action.label}
                      aria-description={action.description}
                      disabled={action.disabled}
                      onClick={event => void handleRunAction(action, event)}
                    >
                      {action.icon}
                    </Button>,
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
      <pre className="ui-scroll-area" tabIndex={0}><code>{block.text}</code></pre>
      {error && <Notice tone="danger" announce>{error}</Notice>}
    </div>
  );
}

function renderListItems(items: readonly AssistantMarkdownListItem[]): ReactNode {
  return items.map((item, itemIndex) => (
    <li key={itemIndex}>
      {renderInline(item.text)}
      {item.children.map((sublist, subIndex) => {
        const subItems = sublist.items.map((subText, subItemIndex) => (
          <li key={subItemIndex}>{renderInline(subText)}</li>
        ));
        return sublist.ordered ? (
          <ol key={subIndex} start={sublist.start}>{subItems}</ol>
        ) : (
          <ul key={subIndex}>{subItems}</ul>
        );
      })}
    </li>
  ));
}

function renderBlocks(
  blocks: readonly AssistantMarkdownBlock[],
  options: {
    allowActions: boolean;
    codeActions?: readonly AssistantCodeBlockAction[];
    renderTooltip?: (content: string, child: ReactElement) => ReactNode;
  },
): ReactNode {
  return blocks.map((block, index) => {
    switch (block.kind) {
      case "code":
        return (
          <CodeBlock
            key={index}
            block={block}
            allowActions={options.allowActions}
            codeActions={options.codeActions}
            renderTooltip={options.renderTooltip}
          />
        );
      case "heading": {
        const Title = (["h3", "h4", "h5", "h6"] as const)[Math.min(3, block.level - 1)];
        return <Title key={index} data-level={block.level}>{renderInline(block.text)}</Title>;
      }
      case "hr":
        return <hr key={index} className="ai-assistant-hr" />;
      case "blockquote":
        return (
          <blockquote key={index} className="ai-assistant-blockquote">
            {renderBlocks(block.blocks, options)}
          </blockquote>
        );
      case "table":
        return (
          <div key={index} className="ai-assistant-table-wrap ui-scroll-area" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  {block.headers.map((header, colIndex) => (
                    <th key={colIndex} scope="col" data-align={block.alignments[colIndex]}>
                      {renderInline(header)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    {row.map((cell, colIndex) => (
                      <td key={colIndex} data-align={block.alignments[colIndex]}>
                        {renderInline(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "list": {
        const children = renderListItems(block.items);
        return block.ordered ? (
          <ol key={index} start={block.start}>{children}</ol>
        ) : (
          <ul key={index}>{children}</ul>
        );
      }
      case "paragraph":
        return <p key={index}>{renderInline(block.text)}</p>;
    }
  });
}

export function AssistantMarkdown({
  text,
  allowActions = false,
  codeActions,
  renderTooltip,
}: AssistantMarkdownProps) {
  const blocks = useMemo(() => parseAssistantMarkdownBlocks(text), [text]);
  // Render each supported Markdown element as pure React text or fixed elements (never raw HTML).
  return (
    <div className="ai-assistant-markdown">
      {renderBlocks(blocks, { allowActions, codeActions, renderTooltip })}
    </div>
  );
}
