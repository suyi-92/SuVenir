import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const testsDir = path.dirname(fileURLToPath(import.meta.url));
const sutermRoot = path.resolve(testsDir, "..");
const srcDir = path.join(sutermRoot, "src");

const reusableUiFiles = [
  "assistant-ui.ts",
  "AssistantShell.tsx",
  "AssistantWelcome.tsx",
  "AssistantComposer.tsx",
  "assistant-markdown.ts",
  "AssistantMarkdown.tsx",
  "AssistantTurnView.tsx",
  "AssistantKnowledgeView.tsx",
  "AssistantHistoryView.tsx",
] as const;

const allowedExternalModules = new Set([
  "react",
  "react/jsx-runtime",
  "@sukit/core",
  "lucide-react",
]);

const allowedSiblingSpecifiers = new Set(
  reusableUiFiles.flatMap(file => {
    const stem = file.replace(/\.(tsx|ts)$/u, "");
    return [`./${stem}`, `./${file}`];
  }),
);

function collectModuleSpecifiers(fileName: string, sourceText: string): Array<{
  specifier: string;
  line: number;
}> {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, kind);
  const found: Array<{ specifier: string; line: number }> = [];

  const record = (node: ts.Node, specifier: string) => {
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    found.push({ specifier, line });
  };

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node)
      && node.moduleSpecifier
      && ts.isStringLiteral(node.moduleSpecifier)
    ) {
      record(node.moduleSpecifier, node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node)) {
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequireCall =
        ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (isDynamicImport || isRequireCall) {
        const arg = node.arguments[0];
        if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
          record(arg, arg.text);
        } else {
          record(node, "<non-literal-dynamic-import>");
        }
      }
    } else if (
      ts.isImportTypeNode(node)
      && ts.isLiteralTypeNode(node.argument)
      && ts.isStringLiteral(node.argument.literal)
    ) {
      record(node.argument, node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(source);
  return found;
}

test("reusable assistant UI modules stay host-agnostic with zero @tauri-apps or SuTerm IPC dependencies", async () => {
  const violations: string[] = [];

  for (const file of reusableUiFiles) {
    const absPath = path.join(srcDir, file);
    const text = await fs.readFile(absPath, "utf8");
    const specifiers = collectModuleSpecifiers(file, text);

    for (const { specifier, line } of specifiers) {
      if (specifier.startsWith("@tauri-apps/")) {
        violations.push(`${file}:${line} imports forbidden Tauri module "${specifier}"`);
        continue;
      }
      const allowed =
        allowedExternalModules.has(specifier) || allowedSiblingSpecifiers.has(specifier);
      if (!allowed) {
        violations.push(`${file}:${line} imports disallowed host/external module "${specifier}"`);
      }
    }
  }

  assert.deepEqual(violations, []);

  // Verify the unified barrel re-exports all 8 sibling reusable UI modules
  const barrelText = await fs.readFile(path.join(srcDir, "assistant-ui.ts"), "utf8");
  const barrelTargets = new Set(
    collectModuleSpecifiers("assistant-ui.ts", barrelText).map(item =>
      item.specifier.replace(/\.(tsx|ts)$/u, ""),
    ),
  );
  for (const file of reusableUiFiles) {
    if (file === "assistant-ui.ts") continue;
    const expected = `./${file.replace(/\.(tsx|ts)$/u, "")}`;
    assert.ok(barrelTargets.has(expected), `assistant-ui.ts must re-export ${expected}`);
  }
});

test("ai-assistant.css contains zero --app-* host variables and zero hardcoded color literals", async () => {
  const cssPath = path.join(srcDir, "ai-assistant.css");
  const rawCss = await fs.readFile(cssPath, "utf8");
  const strippedCss = rawCss.replace(/\/\*[\s\S]*?\*\//gu, comment =>
    comment.replace(/[^\n]/gu, " "),
  );

  const lines = strippedCss.split(/\r?\n/u);
  const violations: string[] = [];

  const hardcodedColorFnPattern = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\s*\(/iu;
  assert.equal(hardcodedColorFnPattern.test("color(display-p3 1 0 0)"), true);
  assert.equal(hardcodedColorFnPattern.test("oklch(0.62 0.15 250)"), true);
  assert.equal(
    hardcodedColorFnPattern.test("color-mix(in srgb, var(--ai-accent) 45%, var(--ai-border))"),
    false,
  );

  lines.forEach((lineText, idx) => {
    const lineNo = idx + 1;
    if (/--app-[\w-]+/u.test(lineText)) {
      violations.push(`ai-assistant.css:${lineNo} references host --app-* variable: ${lineText.trim()}`);
    }
    if (/#[0-9a-fA-F]{3,8}\b/u.test(lineText)) {
      violations.push(`ai-assistant.css:${lineNo} contains hardcoded hex color: ${lineText.trim()}`);
    }
    if (hardcodedColorFnPattern.test(lineText)) {
      violations.push(`ai-assistant.css:${lineNo} contains hardcoded CSS color function: ${lineText.trim()}`);
    }
  });

  assert.deepEqual(violations, []);
});

test("reusable assistant UI modules and ai-assistant.css pass SuKit inspectOwnership with zero findings", async () => {
  const ownershipModuleUrl = new URL(
    "../../SuKit/scripts/ui-ownership.mjs",
    import.meta.url,
  ).href;
  const { inspectOwnership, resolveUiCapabilities } = (await import(ownershipModuleUrl)) as {
    inspectOwnership(
      entries: Array<{ file: string; text: string }>,
      capabilities: { scrollArea: string; identity: string; reason: string },
    ): Array<{ file: string; line: number; message: string }>;
    resolveUiCapabilities(
      project: string,
    ): Promise<{ scrollArea: string; identity: string; reason: string }>;
  };

  const capabilities = await resolveUiCapabilities(sutermRoot);
  assert.equal(capabilities.scrollArea, "supported", capabilities.reason);

  const entries: Array<{ file: string; text: string }> = [];
  for (const file of reusableUiFiles) {
    entries.push({
      file: `src/${file}`,
      text: await fs.readFile(path.join(srcDir, file), "utf8"),
    });
  }
  entries.push({
    file: "src/ai-assistant.css",
    text: await fs.readFile(path.join(srcDir, "ai-assistant.css"), "utf8"),
  });

  const findings = inspectOwnership(entries, capabilities);
  assert.deepEqual(findings, []);
});
