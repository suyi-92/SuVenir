import { chromium, type FullConfig } from '@playwright/test';

// Wait for Vite to serve the interactive workbench before the timed scenarios begin.
export default async function prepareWorkbench(config: FullConfig) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ baseURL: config.projects[0].use.baseURL });
    await page.goto('/', { waitUntil: 'commit' });
    await page.getByTestId('sudex-new-thread-btn').waitFor({ timeout: 60_000 });
  } finally {
    await browser.close();
  }
}
