import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

const PROJECT_ROOT = fileURLToPath(new URL('.', import.meta.url))
  .replaceAll('\\', '/')
  .replace(/\/$/, '');

const ALLOWED_VITE_VIRTUAL_HELPERS = new Set([
  '\0vite/preload-helper.js',
  '\0vite/modulepreload-polyfill.js',
  '\0commonjsHelpers.js',
]);

const ALLOWED_PRELOAD_CHUNK_MODULES = new Set([
  '\0vite/preload-helper.js',
  '\0vite/modulepreload-polyfill.js',
]);

type AstNode = {
  type?: string;
  await?: boolean;
  [key: string]: unknown;
};

type BundleEntryItem = {
  type: string;
  isEntry?: boolean;
  imports?: string[];
  modules?: Record<string, unknown>;
  code?: string;
};

function isFunctionNode(type: string | undefined): boolean {
  return type === 'FunctionDeclaration'
    || type === 'FunctionExpression'
    || type === 'ArrowFunctionExpression';
}

export function hasTopLevelAwait(ast: unknown): boolean {
  const stack: unknown[] = [ast];
  while (stack.length > 0) {
    const raw = stack.pop();
    if (!raw || typeof raw !== 'object') continue;
    const node = raw as AstNode;
    if (isFunctionNode(node.type)) continue;
    if (node.type === 'AwaitExpression' || (node.type === 'ForOfStatement' && node.await === true)) {
      return true;
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end' || key === 'range') continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (let i = value.length - 1; i >= 0; i--) {
          const elem = value[i] as AstNode | null | undefined;
          if (elem && typeof elem === 'object' && typeof elem.type === 'string') stack.push(elem);
        }
      } else if (value && typeof value === 'object' && typeof (value as AstNode).type === 'string') {
        stack.push(value);
      }
    }
  }
  return false;
}

function isMainBootstrapId(rawId: string, projectRoot: string): boolean {
  if (rawId.startsWith('\0') || rawId.includes('?')) return false;
  const clean = rawId.replaceAll('\\', '/');
  const root = projectRoot.replaceAll('\\', '/').replace(/\/$/, '');
  return clean.toLowerCase() === `${root}/src/main.tsx`.toLowerCase();
}

function isAllowedCssModuleId(rawId: string): boolean {
  const [filePath, query] = rawId.replaceAll('\\', '/').split('?', 2);
  if (!filePath.endsWith('.css')) return false;
  if (query === undefined) return true;
  const params = new URLSearchParams(query);
  for (const key of params.keys()) {
    if (key !== 'used' && key !== 'direct' && !key.endsWith('.css')) return false;
  }
  return true;
}

function isAllowedEntryModuleId(rawId: string, projectRoot: string): boolean {
  if (rawId.startsWith('\0')) {
    return ALLOWED_VITE_VIRTUAL_HELPERS.has(rawId);
  }
  if (isMainBootstrapId(rawId, projectRoot)) return true;
  if (!rawId.includes('?')) {
    const clean = rawId.replaceAll('\\', '/');
    const root = projectRoot.replaceAll('\\', '/').replace(/\/$/, '');
    if (clean.toLowerCase() === `${root}/index.html`.toLowerCase()) return true;
  }
  return isAllowedCssModuleId(rawId);
}

export function verifyEntryIsolation(
  bundle: Record<string, BundleEntryItem>,
  options: {mode?: string; parse?: (code: string) => unknown; projectRoot?: string},
) {
  const projectRoot = options.projectRoot ?? PROJECT_ROOT;
  let entryCount = 0;
  for (const item of Object.values(bundle)) {
    if (item.type === 'chunk' && item.isEntry) {
      entryCount += 1;
      for (const depName of item.imports ?? []) {
        const dep = bundle[depName];
        const depModules = dep?.type === 'chunk' ? Object.keys(dep.modules ?? {}) : [];
        const onlyVitePreload = dep?.type === 'chunk'
          && (dep.imports?.length ?? 0) === 0
          && depModules.length > 0
          && depModules.every(id => ALLOWED_PRELOAD_CHUNK_MODULES.has(id));
        if (!onlyVitePreload) {
          throw new Error(`入口模块包含业务或第三方静态 JS 依赖（${depName}），将破坏无边框兜底外壳。`);
        }
        if (typeof options.parse === 'function' && typeof dep.code === 'string') {
          if (hasTopLevelAwait(options.parse(dep.code))) {
            throw new Error(`入口预加载辅助块（${depName}）包含顶层 await，将阻塞无边框静态兜底外壳执行。`);
          }
        }
      }
      const modulesMap = item.modules ?? {};
      const moduleIds = Object.keys(modulesMap);
      let hasMainBootstrap = false;
      for (const id of moduleIds) {
        if (!isAllowedEntryModuleId(id, projectRoot)) {
          throw new Error(`入口模块内联了非允许的业务或第三方模块（${id}），将破坏无边框兜底外壳。`);
        }
        if (isMainBootstrapId(id, projectRoot)) {
          const meta = modulesMap[id];
          const renderedLength = meta && typeof meta === 'object' && 'renderedLength' in meta
            ? (meta as {renderedLength?: unknown}).renderedLength
            : undefined;
          if (typeof renderedLength === 'number' && renderedLength <= 0) {
            throw new Error('主入口恢复引导模块（src/main.tsx）渲染体积为零。');
          }
          hasMainBootstrap = true;
        }
      }
      if (!hasMainBootstrap || typeof item.code !== 'string' || item.code.trim().length === 0) {
        throw new Error('主入口块缺少无边框恢复引导模块（src/main.tsx）。');
      }
      if (typeof options.parse === 'function') {
        const ast = options.parse(item.code);
        if (hasTopLevelAwait(ast)) {
          throw new Error('入口模块包含顶层 await，动态块异常时将阻塞无边框静态兜底外壳执行。');
        }
      }
    }
    if (options.mode === 'desktop' && item.type === 'chunk' && Object.keys(item.modules ?? {}).some(id =>
      /\/src\/runtime\/(mock\.ts|fixtures\/)/.test(id.replaceAll('\\', '/')))) {
      throw new Error('桌面产物包含模拟运行时或场景。');
    }
  }
  if (entryCount === 0) {
    throw new Error('构建产物缺少主入口模块。');
  }
}

const local = {host: '127.0.0.1', strictPort: true};

export default defineConfig(({mode}) => ({
  plugins: [react(), {
    name: 'suwifi-desktop-isolation',
    apply: 'build',
    generateBundle(_, bundle) {
      try {
        verifyEntryIsolation(bundle as unknown as Record<string, BundleEntryItem>, {
          mode,
          parse: (code: string) => this.parse(code),
        });
      } catch (error) {
        this.error(error instanceof Error ? error.message : String(error));
      }
    },
  }],
  base: './',
  optimizeDeps: {include: ['@tauri-apps/api/window']},
  resolve: {dedupe: ['react', 'react-dom']},
  define: {__SUWIFI_DESKTOP_ONLY__: mode === 'desktop'},
  server: {
    ...local,
    port: 5210,
    watch: {ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**', '**/.local/**']},
  },
  preview: {...local, port: 4210},
  build: {
    target: 'es2022',
    modulePreload: false,
    chunkSizeWarningLimit: 600,
    outDir: mode === 'desktop' ? 'dist/desktop' : 'dist/web',
  },
}));
