import {defineConfig} from '@playwright/test';

const baseURL = 'http://127.0.0.1:5210';
export default defineConfig({
  testDir: './tests/e2e',
  use: {baseURL, headless: true},
  webServer: {command: 'npm run dev', url: baseURL},
});
