import {defineConfig} from '@playwright/test';

const baseURL = 'http://127.0.0.1:4210';
export default defineConfig({
  testDir: '..',
  testMatch: ['**/e2e/*.spec.ts', '**/preview/*.spec.ts'],
  use: {baseURL, headless: true},
  webServer: {command: 'npm run preview', cwd: '../..', url: baseURL},
});
