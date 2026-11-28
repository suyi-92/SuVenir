import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  resolve: {
    dedupe: ['react', 'react-dom'],
  },
  clearScreen: false,
  server: {
    host: '127.0.0.1',
    port: 5190,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('lucide-react')) {
              return 'icons';
            }
            if (/[/\\]node_modules[/\\](react|react-dom|scheduler)[/\\]/.test(id)) {
              return 'react-runtime';
            }
            return 'vendor';
          }
          if (id.includes('/SuKit/') || id.includes('\\SuKit\\')) {
            return 'sukit';
          }
          if (id.includes('mockClient')) {
            return 'mock-client';
          }
          if (id.includes('SuDexPanel')) {
            return 'sudex-panel';
          }
          if (
            id.includes('modelCapabilities') ||
            id.includes('endpointPreview') ||
            id.includes('workspacePath') ||
            id.includes('eventSequencer')
          ) {
            return 'model-registry';
          }
          if (
            id.includes('GitWorkingTreePane') ||
            id.includes('ArtifactPreviewPane') ||
            id.includes('DiffSplitView') ||
            id.includes('InspectorRail') ||
            id.includes('UserInputRequestCard') ||
            id.includes('markdown') ||
            id.includes('codeHighlight')
          ) {
            return 'code-diff';
          }
          return undefined;
        },
      },
    },
  },
});
