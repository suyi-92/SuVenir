#!/usr/bin/env node
/**
 * SuKit v2 Lean Boundary Guardrail (< 120 lines)
 * Checks 4 hard boundaries across SuVenir projects:
 *   1. No second full UI kit introduced in consumer package.json (antd, @mui/*, @chakra-ui/*, etc.)
 *   2. No deep internal imports into @sukit/* /src/*
 *   3. No consumer CSS selectors directly targeting .sk-* internal private classes
 *   4. No `cursor: grab` / `grabbing` (renders a pixelated low-DPI bitmap in Windows WebView2; use `var(--sk-cursor-drag)` / `pointer`)
 */
import fs from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const args = process.argv.slice(2);
const projectIdx = args.indexOf('--project');
const targets =
  projectIdx >= 0 && args[projectIdx + 1]
    ? [path.resolve(root, args[projectIdx + 1])]
    : [path.resolve(root, 'SuDex')];

const sukitPackagesRoot = path.resolve(root, 'SuKit', 'packages');

const FORBIDDEN_UI_KITS = [
  'antd',
  '@mui/material',
  '@chakra-ui/react',
  '@mantine/core',
  'element-plus',
  'naive-ui',
  'primereact',
];

const DEEP_IMPORT_RE = /from\s+['"]@sukit\/[^'"]+\/src\//g;
const PRIVATE_SK_CSS_RE = /(?:^|[\s,>+~])\.sk-[a-z0-9_-]+/gm;
const GRAB_CURSOR_CSS_RE = /cursor\s*:\s*(?:-webkit-|-moz-)?grab(?:bing)?\b/gi;
const GRAB_CURSOR_TS_RE = /cursor\s*[:=]\s*['"`](?:-webkit-|-moz-)?grab(?:bing)?['"`]/gi;

const violations = [];

function walk(dir, exts, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'target' || entry.name === '.local') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, exts, out);
    else if (exts.some((ext) => entry.name.endsWith(ext))) out.push(full);
  }
  return out;
}

for (const projectDir of targets) {
  const relProject = path.relative(root, projectDir) || '.';
  for (const pkgPath of walk(projectDir, ['package.json'])) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const kit of FORBIDDEN_UI_KITS) {
        if (allDeps[kit]) {
          violations.push(`${path.relative(root, pkgPath)}: forbidden second UI kit "${kit}"`);
        }
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  for (const tsFile of walk(projectDir, ['.ts', '.tsx'])) {
    const text = fs.readFileSync(tsFile, 'utf8');
    const matches = text.match(DEEP_IMPORT_RE);
    if (matches) {
      violations.push(`${path.relative(root, tsFile)}: deep @sukit/*/src import (${matches[0]})`);
    }
    const grabTs = text.match(GRAB_CURSOR_TS_RE);
    if (grabTs) {
      violations.push(`${path.relative(root, tsFile)}: forbidden grab/grabbing cursor (${grabTs[0].trim()}; use pointer / var(--sk-cursor-drag))`);
    }
  }

  for (const cssFile of walk(projectDir, ['.css'])) {
    const text = fs.readFileSync(cssFile, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const isSuKitInternal = cssFile.startsWith(sukitPackagesRoot + path.sep);
    if (!isSuKitInternal) {
      const matches = text.match(PRIVATE_SK_CSS_RE);
      if (matches) {
        violations.push(`${path.relative(root, cssFile)}: direct private class override (${matches[0].trim()})`);
      }
    }
    const grabCss = text.match(GRAB_CURSOR_CSS_RE);
    if (grabCss) {
      violations.push(`${path.relative(root, cssFile)}: forbidden grab/grabbing cursor (${grabCss[0].trim()}; use var(--sk-cursor-drag, pointer))`);
    }
  }

  console.log(`[sukit-boundaries] scanned ${relProject}`);
}

if (violations.length > 0) {
  console.error(`[sukit-boundaries] FAILED (${violations.length} violation(s)):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}

console.log('[sukit-boundaries] OK (0 violations)');
