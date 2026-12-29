import {defineConfig} from 'vite';
import react from '@vitejs/plugin-react';

const local = {host: '127.0.0.1', strictPort: true};

export default defineConfig(({mode}) => ({
  plugins: [react(), {
    name: 'suwifi-desktop-isolation',
    apply: 'build',
    generateBundle(_, bundle) {
      if (mode !== 'desktop') return;
      for (const item of Object.values(bundle)) {
        if (item.type === 'chunk' && Object.keys(item.modules).some(id =>
          /\/src\/runtime\/(mock\.ts|fixtures\/)/.test(id.replaceAll('\\', '/')))) {
          this.error('桌面产物包含模拟运行时或场景。');
        }
      }
    },
  }],
  base: './',
  resolve: {dedupe: ['react', 'react-dom']},
  define: {__SUWIFI_DESKTOP_ONLY__: mode === 'desktop'},
  server: {
    ...local,
    port: 5210,
    watch: {ignored: ['**/src-tauri/**', '**/crates/**', '**/target/**', '**/.local/**']},
  },
  preview: {...local, port: 4210},
  build: {target: 'es2022', outDir: mode === 'desktop' ? 'dist/desktop' : 'dist/web'},
}));
