import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TERMINAL_CORE_MODULES = new Set([
  'TerminalPane.tsx',
  'bash-readline.ts',
  'command-history.ts',
  'command-storage.ts',
  'foreground-shell.ts',
  'host-encoding.ts',
  'host-storage.ts',
  'hosts.ts',
  'port-forward-rules.ts',
  'port-forwarding.ts',
  'readline-paste-echo.ts',
  'session-recovery.ts',
  'session-runtime.ts',
  'session-source.ts',
  'shell-integration.ts',
  'shell-scripts.ts',
  'ssh.ts',
  'terminal-actions.ts',
  'terminal-adapter.ts',
  'terminal-graphics.ts',
  'terminal-links.ts',
  'terminal-protocols-vt-prefix.ts',
  'terminal-protocols.ts',
  'terminal-scrollbar.ts',
  'terminal-theme.ts',
  'terminal-transfer.ts',
  'tmux-control-runtime.ts',
  'tmux-control-view.tsx',
  'tmux-control.ts',
  'workspace-storage.ts',
  'workspace.ts',
]);

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: [
      {
        find: '@sudex/ui/styles.css',
        replacement: path.resolve(__dirname, '../SuDex/packages/ui/src/styles.css'),
      },
      {
        find: '@sudex/ui',
        replacement: path.resolve(__dirname, '../SuDex/packages/ui/src/index.ts'),
      },
    ],
    dedupe: ['react', 'react-dom', '@sukit/core'],
  },
  server: {
    host: '127.0.0.1',
    port: 5180,
    strictPort: true,
    fs: {
      allow: [__dirname, path.resolve(__dirname, '../SuDex/packages/ui')],
    },
    watch: {ignored: ['**/src-tauri/**', '**/.local/**']},
  },
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.endsWith('.css') || id.includes('.css?') || id.includes('?worker')) {
            return undefined;
          }
          if (id.includes('commonjsHelpers') || id.includes('vite/preload-helper')) {
            return 'vendor-react';
          }
          const cleanId = id.split('?')[0].replaceAll('\\', '/');
          if (cleanId.includes('/node_modules/')) {
            if (cleanId.includes('/node_modules/@xterm/addon-image/')) return 'vendor-xterm-image';
            if (cleanId.includes('/node_modules/@xterm/')) return 'vendor-xterm';
            if (
              cleanId.includes('/node_modules/@vscode/iconv-lite-umd/') ||
              cleanId.includes('/node_modules/trzsz/') ||
              cleanId.includes('/node_modules/zmodem.js/') ||
              cleanId.includes('/node_modules/pako/') ||
              cleanId.includes('/node_modules/ts-md5/')
            ) {
              return 'vendor-terminal-io';
            }
            if (cleanId.includes('/node_modules/lucide-react/')) return 'vendor-icons';
            if (cleanId.includes('/node_modules/@sukit/core/')) return 'vendor-ui';
            if (
              cleanId.includes('/node_modules/react/') ||
              cleanId.includes('/node_modules/react-dom/') ||
              cleanId.includes('/node_modules/scheduler/') ||
              cleanId.includes('/node_modules/@radix-ui/') ||
              cleanId.includes('/node_modules/tslib/')
            ) {
              return 'vendor-react';
            }
            if (cleanId.includes('/node_modules/@tauri-apps/')) return 'vendor-tauri';
            return undefined;
          }
          const srcMarker = '/src/';
          const srcIndex = cleanId.lastIndexOf(srcMarker);
          if (srcIndex !== -1) {
            const relPath = cleanId.slice(srcIndex + srcMarker.length);
            if (TERMINAL_CORE_MODULES.has(relPath)) return 'terminal-core';
          }
          return undefined;
        },
      },
    },
  },
});
