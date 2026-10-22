import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import ts from 'typescript';
import {root} from './lib.mjs';
import {replaceProjectFiles} from './file-updates.mjs';

function publicExports(core, index) {
  const configFile = path.join(core, 'tsconfig.json');
  const config = ts.readConfigFile(configFile, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, core);
  if (parsed.errors.length) {
    throw new Error(parsed.errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
  }
  const program = ts.createProgram(parsed.fileNames, parsed.options);
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(index);
  const symbol = source && checker.getSymbolAtLocation(source);
  if (!symbol) throw new Error(`Cannot inspect public exports: ${index}`);

  const visited = new Set();
  function inspect(module) {
    if (visited.has(module)) return;
    visited.add(module);
    for (const declaration of module.declarations ?? []) {
      if (!ts.isSourceFile(declaration)) continue;
      const errors = program.getSyntacticDiagnostics(declaration);
      if (errors.length) throw new Error(`Cannot inspect invalid public module: ${declaration.fileName}`);
      for (const statement of declaration.statements) {
        if (!ts.isExportDeclaration(statement) || !statement.moduleSpecifier) continue;
        const target = checker.getSymbolAtLocation(statement.moduleSpecifier);
        if (!target) throw new Error(`Cannot resolve public re-export: ${statement.moduleSpecifier.getText(declaration)}`);
        inspect(target);
      }
    }
  }
  inspect(symbol);
  return new Set(checker.getExportsOfModule(symbol).map(exported => exported.name));
}

export async function createComponent(name, {projectRoot = root, io = fs} = {}) {
  if (!/^[A-Z][A-Za-z0-9]{2,40}$/.test(name ?? '')) {
    throw new Error('Use a PascalCase component name, e.g. ImportSummary.');
  }
  const core = path.join(projectRoot, 'packages/core');
  const index = path.join(core, 'src/index.ts');
  const originalIndex = await io.readFile(index);
  const exported = publicExports(core, index);
  const collisions = [name, `${name}Props`].filter(candidate => exported.has(candidate));
  if (collisions.length) {
    throw new Error(`Public export already exists: ${collisions.join(', ')}. Extend the existing API instead.`);
  }

  const targets = [
    ...['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'].map(extension => `src/extensions/${name}${extension}`),
    `docs/components/${name}.md`,
  ];
  for (const target of targets) {
    try {
      await io.lstat(path.join(core, target));
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    throw new Error(`Component target already exists: ${target}. No files changed.`);
  }

  const source = `import React from 'react';\nimport {Panel,Text} from '../components.js';\n\nexport interface ${name}Props {\n  title: string;\n  description?: string;\n}\n/** Initial composition; adapt to a concrete need before treating it as a stable API. */\nexport function ${name}({title,description}: ${name}Props) {\n  return <Panel title={title}><Text tone="secondary">{description ?? '待实现的组件内容'}</Text></Panel>;\n}\n`;
  const note = `# ${name}\n\n状态：新建草案，尚未确认视觉。\n\n## 当前需求\n写明为什么现有组件不能满足，避免平行实现。\n\n## 接口\n参数定义在 ${name}Props；业务数据与副作用留在调用方。\n\n## 验证\n在 ui-lab 的组件实验室添加一个真实使用示例，查看明暗主题、键盘与边界状态。\n`;
  const indexText = originalIndex.toString('utf8');
  const separator = indexText.endsWith('\n') ? '' : '\n';
  return replaceProjectFiles(core, [
    {file: `src/extensions/${name}.tsx`, expected: null, content: source},
    {file: `docs/components/${name}.md`, expected: null, content: note},
    {file: 'src/index.ts', expected: originalIndex, content: indexText + separator + `export * from './extensions/${name}.js';\n`},
  ], {io});
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await createComponent(process.argv[2]);
    console.log(`Created ${process.argv[2]}, its public export and a focused design note.\nNext: implement the actual requirement and add one example to ComponentsPage. Do not build an entire abstraction hierarchy.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
