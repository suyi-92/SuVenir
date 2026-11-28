import React from 'react';
import { DiffView } from '@sukit/workbench';

export type DiffRenderMode = 'unified' | 'split';

interface SplitDiffSideCell {
  lineNumber: number | null;
  text: string;
  kind: 'ctx' | 'del' | 'add' | 'empty';
}

type SplitDiffRow =
  | {
      type: 'hunk';
      header: string;
    }
  | {
      type: 'pair';
      left: SplitDiffSideCell;
      right: SplitDiffSideCell;
    };

export function parseSplitDiffRows(diff: string): SplitDiffRow[] {
  const rawLines = diff.replace(/\r\n/g, '\n').split('\n');
  const rows: SplitDiffRow[] = [];
  let oldLn = 1;
  let newLn = 1;
  let pendingDel: Array<{ ln: number; text: string }> = [];
  let pendingAdd: Array<{ ln: number; text: string }> = [];

  const flushPending = () => {
    const count = Math.max(pendingDel.length, pendingAdd.length);
    for (let i = 0; i < count; i += 1) {
      const delItem = pendingDel[i];
      const addItem = pendingAdd[i];
      rows.push({
        type: 'pair',
        left: delItem
          ? { lineNumber: delItem.ln, text: delItem.text, kind: 'del' }
          : { lineNumber: null, text: '', kind: 'empty' },
        right: addItem
          ? { lineNumber: addItem.ln, text: addItem.text, kind: 'add' }
          : { lineNumber: null, text: '', kind: 'empty' },
      });
    }
    pendingDel = [];
    pendingAdd = [];
  };

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx]!;
    if (
      idx === rawLines.length - 1 &&
      line === '' &&
      rows.length > 0 &&
      pendingDel.length === 0 &&
      pendingAdd.length === 0
    ) {
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      continue;
    }
    const hunkMatch = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@(.*)$/.exec(line);
    if (hunkMatch) {
      flushPending();
      oldLn = Number.parseInt(hunkMatch[1]!, 10) || 1;
      newLn = Number.parseInt(hunkMatch[2]!, 10) || 1;
      rows.push({ type: 'hunk', header: line });
      continue;
    }
    if (line.startsWith('@@')) {
      flushPending();
      rows.push({ type: 'hunk', header: line });
      continue;
    }
    if (line.startsWith('\\ No newline')) {
      continue;
    }
    if (line.startsWith('-')) {
      pendingDel.push({ ln: oldLn, text: line.slice(1) });
      oldLn += 1;
    } else if (line.startsWith('+')) {
      pendingAdd.push({ ln: newLn, text: line.slice(1) });
      newLn += 1;
    } else {
      flushPending();
      const ctxText = line.startsWith(' ') ? line.slice(1) : line;
      rows.push({
        type: 'pair',
        left: { lineNumber: oldLn, text: ctxText, kind: 'ctx' },
        right: { lineNumber: newLn, text: ctxText, kind: 'ctx' },
      });
      oldLn += 1;
      newLn += 1;
    }
  }
  flushPending();
  return rows;
}

export function DiffViewerCard({
  diff,
  filename,
  mode = 'unified',
}: {
  diff: string;
  filename?: string;
  mode?: DiffRenderMode;
}) {
  const splitRows = React.useMemo(
    () => (mode === 'split' ? parseSplitDiffRows(diff) : []),
    [diff, mode],
  );

  if (mode !== 'split') {
    return <DiffView filename={filename} diff={diff} />;
  }

  return (
    <div className="sudex-split-diff-card" data-testid="sudex-split-diff-view">
      {filename ? <div className="sudex-split-diff-head">{filename}</div> : null}
      <div className="sudex-split-diff-scroll sk-scroll">
        <div className="sudex-split-diff-table" role="table" aria-label={filename || '并排代码差异'}>
          {splitRows.map((row, idx) =>
            row.type === 'hunk' ? (
              <div key={idx} className="sudex-split-diff-hunk" role="row">
                {row.header}
              </div>
            ) : (
              <div key={idx} className="sudex-split-diff-row" role="row">
                <div
                  className="sudex-split-diff-cell"
                  data-kind={row.left.kind}
                  role="cell"
                >
                  <span className="sudex-split-diff-ln">
                    {row.left.lineNumber ?? ''}
                  </span>
                  <span className="sudex-split-diff-marker" aria-hidden="true">
                    {row.left.kind === 'del' ? '-' : ' '}
                  </span>
                  <span className="sudex-split-diff-code">
                    {row.left.text || ' '}
                  </span>
                </div>
                <div
                  className="sudex-split-diff-cell"
                  data-kind={row.right.kind}
                  role="cell"
                >
                  <span className="sudex-split-diff-ln">
                    {row.right.lineNumber ?? ''}
                  </span>
                  <span className="sudex-split-diff-marker" aria-hidden="true">
                    {row.right.kind === 'add' ? '+' : ' '}
                  </span>
                  <span className="sudex-split-diff-code">
                    {row.right.text || ' '}
                  </span>
                </div>
              </div>
            ),
          )}
        </div>
      </div>
    </div>
  );
}
