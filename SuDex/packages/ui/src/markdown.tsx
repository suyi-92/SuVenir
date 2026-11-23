import React from 'react';
import { IconButton, Text, Tooltip } from '@sukit/core';
import {
  parseMarkdownBlocks,
  type InlineToken,
} from './markdownParser.ts';

export * from './markdownParser.ts';

function renderInline(tokens: InlineToken[]): React.ReactNode {
  return tokens.map((tok, idx) => {
    if (tok.type === 'code') {
      return (
        <code key={idx} className="sudex-inline-code">
          {tok.value}
        </code>
      );
    }
    if (tok.type === 'strong') {
      return <strong key={idx}>{tok.value}</strong>;
    }
    return <React.Fragment key={idx}>{tok.value}</React.Fragment>;
  });
}

export function MarkdownContent({
  text,
  onCopyCode,
}: {
  text: string;
  onCopyCode?: (code: string) => void;
}) {
  const blocks = React.useMemo(() => parseMarkdownBlocks(text), [text]);

  return (
    <div className="sudex-markdown">
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <div key={idx} className="sudex-code-card">
              <div className="sudex-code-header">
                <Text size="mono" tone="muted">
                  {block.language}
                </Text>
                <Tooltip content="复制代码">
                  <IconButton
                    icon="copy"
                    label="复制代码"
                    variant="ghost"
                    size="sm"
                    onClick={() => onCopyCode?.(block.code)}
                  />
                </Tooltip>
              </div>
              <pre className="sudex-code-pre ui-scroll-area">
                <code>{block.code}</code>
              </pre>
            </div>
          );
        }

        if (block.type === 'heading') {
          return (
            <div key={idx} className="sudex-md-heading" data-level={block.level}>
              {renderInline(block.tokens)}
            </div>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={idx} className="sudex-md-list">
              {block.items.map((itemTokens, itemIdx) => (
                <li key={itemIdx}>{renderInline(itemTokens)}</li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={idx} className="sudex-md-list">
              {block.items.map((itemTokens, itemIdx) => (
                <li key={itemIdx}>{renderInline(itemTokens)}</li>
              ))}
            </ol>
          );
        }

        return (
          <p key={idx} className="sudex-md-paragraph">
            {renderInline(block.tokens)}
          </p>
        );
      })}
    </div>
  );
}
