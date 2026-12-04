/**
 * Dry run of a tutorial script, before spending minutes on a render: the setup, then every step's actions in order in a
 * headless Chrome at the script's viewport, with a screenshot after each step. It reports per step whether the actions
 * worked, and whether the callout's target is exactly one visible element (before the step's actions or after them,
 * which is when the capture measures it). Strict (the default): every element a click, fill, hover or select acts on
 * must be exactly one visible element, else the step fails (the capture would use the first of several, maybe the
 * wrong one); not strict, that is a warning. It stops at the first failing step: the steps after it depend on it.
 *
 * Like the capture, it changes the app's data (it signs in, creates things): render from a fresh instance afterwards.
 */
import { promises as fs } from 'fs';
import path from 'path';
import type { Page } from 'playwright-core';
import { launchChrome } from './browser';
import { perform } from './capture';
import { Action, actionTarget, appUrl, checkBaseUrl, loadScript, Script } from './script';

export interface CalloutCheck {
  target: string;
  /** How many elements the target matched when it was looked for last. */
  matches: number;
  /** True when it was exactly one visible element before or after the step's actions. */
  found: boolean;
  /** When it was found. */
  when?: 'before' | 'after';
  /** The page with the callout's element outlined in magenta. */
  screenshot?: string;
}

export interface StepCheck {
  id: string;
  status: 'ok' | 'error' | 'skipped';
  error?: string;
  /** The page's path after the step. */
  url?: string;
  ms?: number;
  /** After the step (or where it failed). */
  screenshot?: string;
  callout?: CalloutCheck;
  /** Not errors, but worth fixing: a target that matches several elements (the first one is used). */
  warnings?: string[];
}

export interface CheckResult {
  ok: boolean;
  script: string;
  baseUrl: string;
  folder: string;
  strict: boolean;
  setup: { status: 'ok' | 'error'; error?: string; screenshot?: string };
  steps: StepCheck[];
  summary: string;
  note: string;
}

const firstLine = (error: unknown) => (error instanceof Error ? error.message : String(error)).split('\n')[0];

export async function check(
  scriptFile: string,
  outDir: string,
  options: { baseUrl?: string; strict?: boolean; log?: (line: string) => void; progress?: (fraction: number) => void } = {},
): Promise<CheckResult> {
  const log = options.log ?? (() => undefined);
  const script: Script = await loadScript(scriptFile);
  const baseUrl = options.baseUrl ?? script.app.baseUrl;
  checkBaseUrl(baseUrl);
  await fs.rm(outDir, { recursive: true, force: true });
  await fs.mkdir(outDir, { recursive: true });
  const steps = script.parts.flatMap((part) => part.steps);
  const result: CheckResult = {
    ok: false,
    script: path.resolve(scriptFile),
    baseUrl,
    folder: outDir,
    strict: options.strict !== false,
    setup: { status: 'ok' },
    steps: [],
    summary: '',
    note: 'The check changed the app data like a real run would: start the app fresh before rendering.',
  };
  const [width, height] = script.app.viewport ?? [1920, 1080];
  const browser = await launchChrome();
  try {
    const context = await browser.newContext({ viewport: { width, height }, colorScheme: 'light', reducedMotion: 'reduce', locale: script.language || 'en-US' });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const resolveUrl = (target: string) => appUrl(target, baseUrl);
    const shot = async (name: string) => {
      const file = path.join(outDir, `${name}.png`);
      await page.screenshot({ path: file }).catch(() => undefined);
      return file;
    };

    try {
      for (const action of script.app.setup ?? []) {
        try {
          await perform(page, action, resolveUrl);
        } catch (error) {
          throw new Error(`${JSON.stringify(action)}: ${firstLine(error)}`);
        }
      }
      result.setup.screenshot = await shot('00-setup');
      log('check: setup ok');
    } catch (error) {
      result.setup = { status: 'error', error: firstLine(error), screenshot: await shot('00-setup-error') };
      log(`check: setup failed: ${result.setup.error}`);
    }

    let failed = result.setup.status === 'error';
    for (const [index, step] of steps.entries()) {
      options.progress?.(index / steps.length);
      if (failed) {
        result.steps.push({ id: step.id, status: 'skipped' });
        continue;
      }
      const name = `${String(index + 1).padStart(2, '0')}-${step.id}`;
      const started = Date.now();
      const entry: StepCheck = { id: step.id, status: 'ok' };
      try {
        const warnings: string[] = [];
        let callout: CalloutCheck | undefined;
        if (step.callout) {
          callout = await findCallout(page, step.callout.target, 'before', `${name}-callout`, outDir);
        }
        for (const action of step.do) {
          await checkTarget(page, action, warnings, result.strict);
          await perform(page, action, resolveUrl);
        }
        if (step.callout && callout && !callout.found) {
          callout = await findCallout(page, step.callout.target, 'after', `${name}-callout`, outDir);
        }
        await page.waitForTimeout(400);
        entry.url = page.url().replace(new URL(baseUrl).origin, '') || '/';
        entry.screenshot = await shot(name);
        if (warnings.length) entry.warnings = warnings;
        if (callout) {
          entry.callout = callout;
          if (!callout.found) {
            entry.status = 'error';
            entry.error = `callout target ${callout.target} is not exactly one visible element before or after the step (matches: ${callout.matches})`;
          }
        }
      } catch (error) {
        entry.status = 'error';
        entry.error = firstLine(error);
        entry.screenshot = await shot(`${name}-error`);
      }
      entry.ms = Date.now() - started;
      log(`check: ${step.id} ${entry.status}${entry.error ? `: ${entry.error}` : ''}`);
      result.steps.push(entry);
      if (entry.status === 'error') failed = true;
    }
  } finally {
    await browser.close();
  }
  const errors = result.steps.filter((step) => step.status === 'error').length + (result.setup.status === 'error' ? 1 : 0);
  const done = result.steps.filter((step) => step.status === 'ok').length;
  const warned = result.steps.filter((step) => step.warnings?.length).length;
  result.ok = errors === 0;
  result.summary = result.ok
    ? `All ${done} steps ran${warned ? `; ${warned} with warnings` : ''}.`
    : `${done} of ${steps.length} steps ran before an error; the rest were skipped.`;
  await fs.writeFile(path.join(outDir, 'check.json'), JSON.stringify(result, null, 2));
  return result;
}

async function findCallout(page: Page, target: string, when: 'before' | 'after', name: string, outDir: string): Promise<CalloutCheck> {
  const locator = page.locator(target);
  const matches = await locator.count().catch(() => 0);
  const found = matches === 1 && (await locator.isVisible().catch(() => false));
  const check: CalloutCheck = { target, matches, found };
  if (!found) return check;
  check.when = when;
  const box = await locator.boundingBox();
  if (box) {
    await page.evaluate(({ x, y, width, height }) => {
      const mark = document.createElement('div');
      mark.id = '__rasto_callout';
      Object.assign(mark.style, { position: 'fixed', left: `${x - 4}px`, top: `${y - 4}px`, width: `${width + 8}px`, height: `${height + 8}px`, border: '4px solid #f0f', zIndex: '2147483647', pointerEvents: 'none' });
      document.body.appendChild(mark);
    }, box);
    check.screenshot = path.join(outDir, `${name}-${when}.png`);
    await page.screenshot({ path: check.screenshot });
    await page.evaluate(() => document.getElementById('__rasto_callout')?.remove());
  }
  return check;
}

/** The element an action works on: exactly one visible match (strict), else an error; a warning when not strict. */
async function checkTarget(page: Page, action: Action, warnings: string[], strict: boolean): Promise<void> {
  const target = actionTarget(action);
  if (!target || 'waitFor' in action) return;
  const locator = page.locator(target);
  // Wait for it like the action would, so a page still loading isn't counted as "no match".
  await locator.first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
  const visible = await locator.filter({ visible: true }).count().catch(() => 0);
  if (visible === 1) return;
  const all = await locator.count().catch(() => 0);
  const problem = visible === 0
    ? `${target} matches no visible element${all ? ` (${all} hidden)` : ''}`
    : `${target} matches ${visible} visible elements; the capture would use the first: make the locator exact`;
  if (strict || visible === 0) throw new Error(problem);
  warnings.push(problem);
}
