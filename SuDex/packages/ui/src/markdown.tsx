import React from 'react';
import { CodeCard } from '@sukit/workbench';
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

function cellPlainText(tokens: InlineToken[]): string {
  return tokens.map((tok) => tok.value).join('').trim();
}

function isNumericCellText(raw: string): boolean {
  if (!raw || raw === '-' || raw === '—') return true;
  return /^[+-]?\d[\d,._]*(?:\s*(?:%|ms|s|秒|万|MiB|GiB|KB|MB|GB|x|×))?$/i.test(raw);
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
            <div key={idx} onClick={(e) => {
              if ((e.target as HTMLElement).closest('button') && onCopyCode) {
                onCopyCode(block.code);
              }
            }}>
              <CodeCard code={block.code} language={block.language} />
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

        if (block.type === 'table') {
          const numericCols = block.headers.map((_, colIdx) => {
            if (colIdx === 0 || block.rows.length === 0) return false;
            return block.rows.every((row) => isNumericCellText(cellPlainText(row[colIdx] ?? [])));
          });
          return (
            <div key={idx} className="sudex-md-table-wrap sk-scroll">
              <table className="sudex-md-table">
                <thead>
                  <tr>
                    {block.headers.map((cell, ci) => (
                      <th key={ci} data-numeric={numericCols[ci] ? 'true' : undefined}>
                        {renderInline(cell)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, ri) => (
                    <tr key={ri}>
                      {row.map((cell, ci) => (
                        <td key={ci} data-numeric={numericCols[ci] ? 'true' : undefined}>
                          {renderInline(cell)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        if (block.type === 'ul') {
          return (
            <ul key={idx} className="sudex-md-list">
              {block.items.map((item, itemIdx) => (
                <li
                  key={itemIdx}
                  style={item.indent > 0 ? { marginLeft: `${item.indent * 16}px` } : undefined}
                >
                  {renderInline(item.tokens)}
                </li>
              ))}
            </ul>
          );
        }

        if (block.type === 'ol') {
          return (
            <ol key={idx} className="sudex-md-list">
              {block.items.map((item, itemIdx) => (
                <li
                  key={itemIdx}
                  style={item.indent > 0 ? { marginLeft: `${item.indent * 16}px` } : undefined}
                >
                  {renderInline(item.tokens)}
                </li>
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
