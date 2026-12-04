/**
 * Perform & capture: drives the app in a headless Chrome and keeps a still of every distinct state the viewer needs
 * to see, plus a timeline of what was done, when, and where on the page.
 *
 * Stills, not a live recording. A tutorial never shows the app loading: the compose stage plays each state for as long as
 * the narration needs and joins them with short cross-fades, so a capture of states is all it needs, and it makes the
 * result the same on every run whatever the machine's speed. Each still is taken once the page has settled (no
 * network requests in flight and no DOM changes for a moment), at twice the viewport's resolution so zoomed-in shots
 * stay sharp. Typing is captured one still per character (a few at a time for long text), so it plays like typing.
 *
 * Kept in `<out>/capture/`: frames/NNNN.png and timeline.json. The key in timeline.json covers what the browser did, not the
 * narration, so editing `say` reuses the capture.
 */
import { promises as fs } from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { Locator, Page } from 'playwright-core';
import { launchChrome } from './browser';
import { Action, Script, actionKind, actionTarget, allSteps, appUrl, captureKey, checkBaseUrl } from './script';

/** A box on the page, in CSS pixels of the viewport. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FrameInfo {
  file: string;
  url: string;
  title: string;
  /** Where the page's content is (the text and controls in view, in the main area if the page has one). */
  content?: Box;
  /** Boxes of the visible text and controls, so labels can be placed where they cover nothing. */
  texts?: Box[];
  /** Milliseconds since the capture started. */
  t: number;
}

export interface CapturedAction {
  kind: ReturnType<typeof actionKind>;
  target?: string;
  /** fill: the text; press: the key; goto: the URL. */
  value?: string;
  /** When it was performed, ms since the capture started. */
  t: number;
  /** The target's box when it was used. */
  box?: Box;
  /** The state just before (target scrolled into view), with the pointer over the target, and once settled after. */
  before: string;
  hover?: string;
  after: string;
  /** fill: the state after each burst of typing, with how many characters were in by then. */
  typing?: { frame: string; chars: number }[];
  urlChanged: boolean;
  /** How long the app took to settle afterwards: the wait the video leaves out. */
  settleMs: number;
}

export interface CapturedStep {
  id: string;
  /** The state when the step begins. */
  start: string;
  actions: CapturedAction[];
  /** Where the callout target is in each state of this step that shows it. */
  calloutBoxes: Record<string, Box>;
}

export interface Timeline {
  key: string;
  baseUrl: string;
  viewport: [number, number];
  /** Device pixels per CSS pixel in the frames. */
  scale: number;
  /** The state after setup, before the first step. */
  initial: string;
  steps: CapturedStep[];
  frames: Record<string, FrameInfo>;
  capturedAt: string;
  durationMs: number;
}

export const SCALE = 2;

export async function readTimeline(outDir: string): Promise<Timeline | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(outDir, 'capture', 'timeline.json'), 'utf8')) as Timeline;
  } catch {
    return null;
  }
}

export async function capture(
  script: Script,
  outDir: string,
  baseUrl: string,
  options: { force?: boolean; log?: (line: string) => void; progress?: (fraction: number) => void } = {},
): Promise<Timeline> {
  const log = options.log ?? (() => undefined);
  const progress = options.progress ?? (() => undefined);
  checkBaseUrl(baseUrl);
  const key = captureKey(script, baseUrl);
  const existing = await readTimeline(outDir);
  if (existing && existing.key === key && !options.force) {
    log('capture: unchanged, reusing it');
    return existing;
  }

  const dir = path.join(outDir, 'capture');
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(path.join(dir, 'frames'), { recursive: true });

  const [width, height] = script.app.viewport ?? [1920, 1080];
  const browser = await launchChrome();
  const started = Date.now();
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: SCALE,
      colorScheme: 'light',
      reducedMotion: 'reduce',
      locale: script.language || 'en-US',
    });
    const page = await context.newPage();
    const network = trackNetwork(page);
    const frames: Record<string, FrameInfo> = {};
    let lastHash = '';
    let lastId = '';
    let count = 0;

    const now = () => Date.now() - started;
    /** The current step's callout target, measured in every still of that step. */
    let callout: string | undefined;
    let calloutBoxes: Record<string, Box> = {};
    const settle = () => settlePage(page, network);
    /** A still of the page now; the previous id again when nothing changed. */
    const shoot = async (): Promise<string> => {
      const png = await page.screenshot({ type: 'png', animations: 'disabled', caret: 'initial', scale: 'device' });
      const digest = createHash('sha1').update(png).digest('hex');
      if (digest === lastHash) return lastId;
      const id = String(++count).padStart(4, '0');
      const file = path.join('frames', `${id}.png`);
      await fs.writeFile(path.join(dir, file), png);
      const layout = await pageLayout(page);
      frames[id] = { file, url: page.url(), title: await page.title().catch(() => ''), t: now(), ...layout };
      lastHash = digest;
      lastId = id;
      return id;
    };
    const shootStep = async (): Promise<string> => {
      const id = await shoot();
      if (callout && !(id in calloutBoxes)) {
        const box = await visibleBox(page.locator(callout).first());
        if (box) calloutBoxes[id] = box;
      }
      return id;
    };
    const resolveUrl = (target: string) => appUrl(target, baseUrl);

    // Setup, off camera.
    for (const action of script.app.setup ?? []) {
      log(`setup: ${JSON.stringify(action)}`);
      await perform(page, action, resolveUrl);
      await settle();
    }
    const initial = await shoot();

    const steps: CapturedStep[] = [];
    const total = allSteps(script).length;
    for (const step of allSteps(script)) {
      progress(steps.length / total);
      log(`capture: ${step.id}`);
      callout = step.callout?.target;
      calloutBoxes = {};
      const start = await shootStep();
      const actions: CapturedAction[] = [];

      for (const action of step.do) {
        const kind = actionKind(action);
        const target = actionTarget(action);
        const urlBefore = page.url();
        const record: CapturedAction = { kind, target, t: now(), before: lastId, after: lastId, urlChanged: false, settleMs: 0 };
        if ('fill' in action) record.value = action.text;
        if ('press' in action) record.value = action.press;
        if ('goto' in action) record.value = resolveUrl(action.goto);

        try {
          if (target && kind !== 'waitFor') {
            const locator = page.locator(target).first();
            await locator.waitFor({ state: 'visible', timeout: 10_000 });
            await locator.scrollIntoViewIfNeeded();
            await settle();
            record.before = await shootStep();
            record.box = (await visibleBox(locator)) ?? undefined;
            if (record.box) {
              await page.mouse.move(record.box.x + record.box.w / 2, record.box.y + record.box.h / 2);
              await page.waitForTimeout(250);
              record.hover = await shootStep();
            }
          }
          record.t = now();
          const settleStart = Date.now();

          if ('fill' in action) {
            record.typing = await typeInto(page, page.locator(action.fill).first(), action.text, shootStep);
          } else if ('waitFor' in action) {
            const locator = page.locator(action.waitFor).first();
            await locator.waitFor({ state: 'visible', timeout: 15_000 });
            record.box = (await visibleBox(locator)) ?? undefined;
          } else {
            await perform(page, action, resolveUrl);
          }
          await settle();
          record.settleMs = Date.now() - settleStart;
          record.after = await shootStep();
          record.urlChanged = page.url() !== urlBefore;
        } catch (error) {
          await fs.writeFile(path.join(dir, 'failure.png'), await page.screenshot().catch(() => Buffer.alloc(0)));
          throw new Error(`step "${step.id}", ${JSON.stringify(action)}: ${(error as Error).message.split('\n')[0]} (see capture/failure.png)`);
        }
        actions.push(record);
      }
      steps.push({ id: step.id, start, actions, calloutBoxes });
    }

    const timeline: Timeline = {
      key,
      baseUrl,
      viewport: [width, height],
      scale: SCALE,
      initial,
      steps,
      frames,
      capturedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
    };
    await fs.writeFile(path.join(dir, 'timeline.json'), JSON.stringify(timeline, null, 2));
    log(`capture: ${count} stills in ${(timeline.durationMs / 1000).toFixed(1)} s`);
    return timeline;
  } finally {
    await browser.close();
  }
}

export async function perform(page: Page, action: Action, resolveUrl: (target: string) => string): Promise<void> {
  if ('goto' in action) await page.goto(resolveUrl(action.goto), { waitUntil: 'load' });
  else if ('click' in action) await page.locator(action.click).first().click({ timeout: 10_000 });
  else if ('fill' in action) await page.locator(action.fill).first().fill(action.text, { timeout: 10_000 });
  else if ('press' in action) await page.keyboard.press(action.press);
  else if ('hover' in action) await page.locator(action.hover).first().hover({ timeout: 10_000 });
  else if ('waitFor' in action) await page.locator(action.waitFor).first().waitFor({ state: 'visible', timeout: 15_000 });
  else if ('select' in action) await page.locator(action.select).first().selectOption({ label: action.option }, { timeout: 10_000 });
  else if ('api' in action) {
    const { method, path: route, body } = action.api;
    // No redirects: a request with the app's cookies must not be sent on to another site.
    const response = await page.request.fetch(resolveUrl(route), { method, data: body, maxRedirects: 0 });
    // A setup that was already done (409 and friends) is fine; a server error is not.
    if (response.status() >= 500) throw new Error(`${method} ${route} answered ${response.status()}`);
  }
  // A goto (or a click) that ended up on another site, e.g. through a redirect: stop there.
  const now = page.url();
  const app = new URL(resolveUrl('/')).origin;
  if (/^https?:/.test(now) && new URL(now).origin !== app) throw new Error(`the page left the app (${app}) for ${new URL(now).origin}`);
}

/** Types `text` into the field one burst at a time (one character, or a few for long text), a still after each. */
async function typeInto(page: Page, locator: Locator, text: string, shoot: () => Promise<string>): Promise<{ frame: string; chars: number }[]> {
  await locator.click({ timeout: 10_000 });
  await locator.fill('');
  const frames = [{ frame: await shoot(), chars: 0 }];
  const burst = Math.max(1, Math.ceil(text.length / 40));
  for (let i = 0; i < text.length; i += burst) {
    await page.keyboard.type(text.slice(i, i + burst));
    await page.waitForTimeout(30);
    frames.push({ frame: await shoot(), chars: Math.min(text.length, i + burst) });
  }
  return frames;
}

async function visibleBox(locator: Locator): Promise<Box | null> {
  try {
    if (!(await locator.isVisible())) return null;
    const box = await locator.boundingBox();
    if (!box || box.width < 1 || box.height < 1) return null;
    return { x: round(box.x), y: round(box.y), w: round(box.width), h: round(box.height) };
  } catch {
    return null;
  }
}

const round = (value: number) => Math.round(value * 10) / 10;

interface Network {
  inflight: () => number;
  lastActivity: () => number;
}

function trackNetwork(page: Page): Network {
  let inflight = 0;
  let last = Date.now();
  const pending = new Set<unknown>();
  page.on('request', (request) => {
    // Long-lived streams never finish; they don't count as loading.
    if (['eventsource', 'websocket'].includes(request.resourceType())) return;
    pending.add(request);
    inflight = pending.size;
    last = Date.now();
  });
  const done = (request: unknown) => {
    pending.delete(request);
    inflight = pending.size;
    last = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return { inflight: () => inflight, lastActivity: () => last };
}

/** Waits until nothing is loading and the DOM has been still for a moment (5 s at most). */
async function settlePage(page: Page, network: Network): Promise<void> {
  const deadline = Date.now() + 5000;
  await page.waitForLoadState('load', { timeout: 5000 }).catch(() => undefined);
  while (Date.now() < deadline && (network.inflight() > 0 || Date.now() - network.lastActivity() < 200)) {
    await page.waitForTimeout(50);
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.evaluate(
        (budget) =>
          new Promise<void>((resolve) => {
            let last = performance.now();
            const started = last;
            const observer = new MutationObserver(() => (last = performance.now()));
            observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
            const tick = () => {
              const time = performance.now();
              if (time - last > 250 || time - started > budget) {
                observer.disconnect();
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
              } else {
                setTimeout(tick, 40);
              }
            };
            tick();
          }),
        Math.max(300, deadline - Date.now()),
      );
      await page.evaluate(() => document.fonts?.ready.then(() => undefined));
      await waitForContent(page, deadline);
      return;
    } catch {
      // The page navigated while we watched it: watch the new one.
      await page.waitForLoadState('load', { timeout: 5000 }).catch(() => undefined);
    }
  }
}

/**
 * Waits until the page shows real content: some visible text, nothing marked busy or looking like a spinner or a
 * skeleton, and the content's extent the same twice in a row. A page that has finished loading its data can still
 * be empty for a frame while it renders.
 */
async function waitForContent(page: Page, deadline: number): Promise<void> {
  let previous = '';
  while (Date.now() < Math.max(deadline, Date.now() + 300)) {
    const state = await page
      .evaluate(() => {
        const busy = [...document.querySelectorAll('[aria-busy="true"], .spinner, .loading, .skeleton, [class*="spinner"], [class*="skeleton"]')].some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
        });
        const text = (document.body?.innerText ?? '').trim().length;
        return { busy, text, extent: document.body ? document.body.scrollHeight + 'x' + document.querySelectorAll('*').length : '' };
      })
      .catch(() => ({ busy: true, text: 0, extent: '' }));
    const key = `${state.text}|${state.extent}`;
    if (!state.busy && state.text > 0 && key === previous) return;
    previous = key;
    await page.waitForTimeout(120);
    if (Date.now() > deadline + 3000) return;
  }
}

/** The content box and text boxes of what is in view now (CSS pixels of the viewport). */
async function pageLayout(page: Page): Promise<{ content?: Box; texts?: Box[] }> {
  return page
    .evaluate(() => {
      const vw = innerWidth;
      const vh = innerHeight;
      const leaves: DOMRect[] = [];
      const visible = (el: Element) => {
        const style = getComputedStyle(el);
        return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
      };
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
      for (let node = walker.nextNode(); node && leaves.length < 1500; node = walker.nextNode()) {
        const el = node as Element;
        const control = el.matches('input, textarea, select, button, img, svg, canvas, [role=img], [role=progressbar], progress');
        const ownText = [...el.childNodes].some((child) => child.nodeType === 3 && (child.textContent ?? '').trim());
        if (!control && !ownText) continue;
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) continue;
        leaves.push(r);
      }
      const main = document.querySelector('main, [role=main]');
      const area = main ? main.getBoundingClientRect() : new DOMRect(0, 0, vw, vh);
      const inArea = leaves.filter((r) => r.left >= area.left - 1 && r.right <= area.right + 1 && r.top >= area.top - 1 && r.bottom <= area.bottom + 1);
      const use = inArea.length ? inArea : leaves;
      let content;
      if (use.length) {
        const x0 = Math.max(0, Math.min(...use.map((r) => r.left)));
        const y0 = Math.max(0, Math.min(...use.map((r) => r.top)));
        const x1 = Math.min(vw, Math.max(...use.map((r) => r.right)));
        const y1 = Math.min(vh, Math.max(...use.map((r) => r.bottom)));
        content = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      const round = (v: number) => Math.round(v);
      const texts = leaves.slice(0, 600).map((r) => ({ x: round(r.left), y: round(r.top), w: round(r.width), h: round(r.height) }));
      return { content, texts };
    })
    .catch(() => ({}));
}
