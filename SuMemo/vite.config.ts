import { resolve } from 'node:path';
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
    port: 5200,
    strictPort: true,
  },
  preview: {
    host: '127.0.0.1',
    port: 4200,
    strictPort: true,
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        sticky: resolve(__dirname, 'sticky.html'),
      },
    },
  },
});
