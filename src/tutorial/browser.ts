/**
 * The system Chrome, headless, driven by playwright-core (no bundled browser download). Software rendering: no GPU
 * flags, so it never competes with the desktop for the GPU.
 */
import { existsSync } from 'fs';
import type { Browser } from 'playwright-core';
import { chromium } from 'playwright-core';
import { onAbort } from './abort';

const CANDIDATES = [
  process.env.RASTO_CHROME,
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
];

export function chromePath(): string {
  const found = CANDIDATES.find((candidate) => candidate && existsSync(candidate));
  if (!found) throw new Error('Google Chrome not found: set RASTO_CHROME to its path');
  return found;
}

/**
 * Playwright's own signal handlers are off: on a cancel, the worker's handler closes the browser through onAbort and
 * then exits (Playwright's would close Chrome and leave the job running into errors).
 */
export async function launchChrome(): Promise<Browser> {
  const browser = await chromium.launch({
    executablePath: chromePath(),
    headless: true,
    args: ['--hide-scrollbars', '--force-color-profile=srgb'],
    handleSIGINT: false,
    handleSIGTERM: false,
    handleSIGHUP: false,
  });
  const forget = onAbort(() => browser.close());
  browser.on('disconnected', forget);
  return browser;
}
