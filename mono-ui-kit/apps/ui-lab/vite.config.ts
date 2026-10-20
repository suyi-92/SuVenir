import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: { alias: [
    { find: '@mono-ui/core/styles.css', replacement: fileURLToPath(new URL('../../packages/core/src/styles.css', import.meta.url)) },
    { find: /^@mono-ui\/core$/, replacement: fileURLToPath(new URL('../../packages/core/src/index.ts', import.meta.url)) },
  ], dedupe: ['react', 'react-dom'] },
  server: { port: 5173, strictPort: true, host: '127.0.0.1', watch: { ignored: ['**/src-tauri/**'] } },
  build: { target: 'es2022' },
});
