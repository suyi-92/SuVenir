import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..', '..');

describe('SuKit v2 tokens, architecture & boundary checks', () => {
  it('keeps invalid borders on hover and ignores disabled trailing actions', () => {
    const css = fs.readFileSync(path.join(root, 'SuKit/packages/primitives/src/styles/forms.css'), 'utf8');
    assert.doesNotMatch(css, /:has\(:disabled\)/);
    assert.ok(css.includes('.sk-input-wrap:has(> .sk-input:disabled, > .sk-textarea:disabled)'));
    assert.ok(css.includes('.sk-field:has(> .sk-input-wrap > .sk-input:disabled, > .sk-textarea:disabled)'));
    assert.match(css, /\.sk-input-wrap:not\(\[data-invalid="true"\]\)[^{]*:hover/);
    assert.match(css, /\.sk-input-wrap\[data-invalid="true"\]\s*\{\s*border-color: var\(--sk-danger\)/);
  });

  it('defines all 5 orthogonal presets × light/dark inside @layer sukit.tokens without !important', () => {
    const css = fs.readFileSync(path.join(root, 'SuKit/packages/tokens/src/tokens.css'), 'utf8');
    assert.match(css, /@layer sukit\.tokens, sukit\.reset, sukit\.primitives, sukit\.workbench;/);
    assert.equal(css.includes('!important'), false, 'tokens.css must not use !important');
    for (const preset of ['paper', 'pure', 'silk', 'botanical', 'glass']) {
      for (const mode of ['light', 'dark']) {
        assert.equal(
          css.includes(`[data-sukit-theme="${preset}"][data-sukit-mode="${mode}"]`),
          true,
          `Missing theme block for ${preset}/${mode}`,
        );
      }
    }
    // Verify micro-squircle button radii (not 9999px)
    assert.match(css, /--sk-radius-sm:\s*7px;/);
    assert.match(css, /--sk-radius-md:\s*9px;/);
    assert.match(css, /--sk-radius-lg:\s*10px;/);
    // Verify native OS vector hand cursor contract for drag affordances
    assert.match(css, /--sk-cursor-drag:\s*pointer;/);
    assert.match(css, /--sk-cursor-dragging:\s*pointer;/);
    const resetCss = fs.readFileSync(path.join(root, 'SuKit/packages/tokens/src/reset.css'), 'utf8');
    assert.match(resetCss, /\[draggable="true"\]\s*\{\s*cursor:\s*var\(--sk-cursor-drag,\s*pointer\);/);
  });

  it('has zero !important in primitives and workbench CSS layers', () => {
    const cssFiles = [
      'SuKit/packages/primitives/src/styles/controls.css',
      'SuKit/packages/primitives/src/styles/forms.css',
      'SuKit/packages/primitives/src/styles/feedback.css',
      'SuKit/packages/primitives/src/styles/overlays.css',
      'SuKit/packages/workbench/src/styles/workbench.css',
    ];
    for (const rel of cssFiles) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      assert.equal(content.includes('!important'), false, `${rel} must not contain !important`);
    }
  });

  it('keeps SuKit v2 boundary checker script lean and passing across all SuVenir projects (zero grab/grabbing cursors)', () => {
    const scriptPath = path.join(root, 'SuKit/scripts/check-ui-boundaries.mjs');
    const lines = fs.readFileSync(scriptPath, 'utf8').split('\n').length;
    assert.ok(lines <= 120, `Boundary checker should stay <= 120 lines (got ${lines})`);
    for (const target of ['SuKit/packages', 'SuKit/apps/playground', 'SuDex', 'SuTerm', 'SuMemo']) {
      const out = execFileSync(process.execPath, [scriptPath, '--project', target], {
        cwd: root,
        encoding: 'utf8',
      });
      assert.match(out, /OK \(0 violations\)/, `Boundary check failed on ${target}`);
    }
  });

  it('keeps Dialog and Popover callback refs referentially stable across re-renders and anchors top-left on resize', () => {
    const overlaySrc = fs.readFileSync(
      path.join(root, 'SuKit/packages/primitives/src/components/Overlay.tsx'),
      'utf8',
    );
    assert.match(overlaySrc, /const bindDrag = drag\.bind;/);
    assert.match(overlaySrc, /const bindActivation = activation\.bind;/);
    assert.match(overlaySrc, /\[bindDrag,\s*bindOwner,\s*bindPortal,\s*bindActivation,\s*release\]/);
    assert.equal(
      overlaySrc.includes('[drag, bindOwner, bindPortal, activation, release]'),
      false,
      'Dialog bindContent must not depend on unstable drag/activation object literals',
    );
    assert.match(overlaySrc, /const bindTrigger = React\.useCallback\(/);

    const dragSrc = fs.readFileSync(
      path.join(root, 'SuKit/packages/primitives/src/internal/dialog-drag.ts'),
      'utf8',
    );
    assert.match(dragSrc, /x:\s*offset\.current\.x\s*\+\s*\(width\s*-\s*prev\.width\)\s*\/\s*2/);
    assert.match(dragSrc, /y:\s*offset\.current\.y\s*\+\s*\(height\s*-\s*prev\.height\)\s*\/\s*2/);
  });
});
