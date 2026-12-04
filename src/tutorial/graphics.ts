/**
 * Everything drawn with text (title, chapter and recap cards, captions, callout labels, key caps, the window frame
 * around the app, the cursor) is laid out by Chrome with HTML and CSS and kept as a still: real typography and
 * shadows for free, in the look of Rasto (static/styles.css: calm greys, one blue accent, rounded cards) and in the
 * Inter font the apps use. The compose stage then only moves, fades and blends those stills.
 *
 * Each still is cached under `<out>/graphics/` by a hash of its HTML, so a re-compose renders only what changed.
 */
import { promises as fs, readFileSync } from 'fs';
import path from 'path';
import type { Browser, Page } from 'playwright-core';
import { launchChrome } from './browser';
import { Image, Rect, decodePng } from './raster';
import { hash } from './script';

export const WIDTH = 1920;
export const HEIGHT = 1080;

/**
 * Where the app sits in the frame: a large window with a slim title bar, filling most of the frame so the UI is as
 * big as it can be. Captions are drawn over the bottom of the window, on a dark backing; the camera keeps what it
 * frames above them (`captionZone`).
 */
export const LAYOUT = (() => {
  // Exactly 16:9 like the page.
  const content = { w: 1792, h: 1008 };
  const bar = 32;
  const x = (WIDTH - content.w) / 2;
  const top = Math.round((HEIGHT - content.h - bar) / 2);
  return {
    window: { x, y: top, w: content.w, h: content.h + bar } as Rect,
    content: { x, y: top + bar, w: content.w, h: content.h } as Rect,
    radius: 12,
    /** Output pixels at the bottom of the content kept for captions. */
    captionZone: 132,
    captionBottom: top + bar + content.h - 26,
  };
})();

export const COLORS = {
  accent: '#0060c0',
  accentBright: '#0a84ff',
  text: '#1d1d1f',
  muted: '#5f5f64',
};

const fontFace = (() => {
  let css = '';
  return () => {
    if (css) return css;
    const dir = path.dirname(require.resolve('@fontsource/inter/package.json'));
    for (const weight of [400, 500, 600, 700, 800]) {
      const data = readFileSync(path.join(dir, 'files', `inter-latin-${weight}-normal.woff2`)).toString('base64');
      css += `@font-face{font-family:Inter;font-weight:${weight};src:url(data:font/woff2;base64,${data}) format('woff2');}`;
    }
    return css;
  };
})();

const escape = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);

const BASE_CSS = `
* { box-sizing: border-box; margin: 0; }
html, body { background: transparent; font-family: Inter, sans-serif; color: ${COLORS.text}; -webkit-font-smoothing: antialiased; }
.backdrop { position: absolute; inset: 0; width: ${WIDTH}px; height: ${HEIGHT}px; overflow: hidden;
  background: radial-gradient(1100px 700px at 12% 8%, rgba(10,132,255,0.10), transparent 60%),
              radial-gradient(900px 700px at 95% 100%, rgba(120,90,255,0.08), transparent 60%),
              linear-gradient(160deg, #f4f6fa 0%, #eef0f5 55%, #e9ecf3 100%); }
`;

export interface CardSpec {
  kind: 'intro' | 'part' | 'outro' | 'end';
  eyebrow: string;
  title: string;
  subtitle?: string;
  heading?: string;
  items?: string[];
  /** How many items are shown (the rest are laid out but invisible, so nothing moves as they appear). */
  shown?: number;
  /** part cards: every part's title, and which one this is. */
  parts?: string[];
  current?: number;
}

export class Graphics {
  private constructor(
    private readonly browser: Browser,
    private readonly page: Page,
    private readonly dir: string,
  ) {}

  static async open(outDir: string): Promise<Graphics> {
    const dir = path.join(outDir, 'graphics');
    await fs.mkdir(dir, { recursive: true });
    const browser = await launchChrome();
    const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT }, deviceScaleFactor: 1 });
    return new Graphics(browser, page, dir);
  }

  async close(): Promise<void> {
    await this.browser.close();
  }

  /** Renders `body` and keeps the element #shot (transparent outside it). */
  private async render(body: string, css = ''): Promise<Image> {
    const html = `<!doctype html><html><head><style>${fontFace()}${BASE_CSS}${css}</style></head><body>${body}</body></html>`;
    const file = path.join(this.dir, `${hash(html)}.png`);
    let png: Buffer;
    try {
      png = await fs.readFile(file);
    } catch {
      await this.page.setContent(html, { waitUntil: 'load' });
      await this.page.evaluate(() => document.fonts.ready.then(() => undefined));
      png = await this.page.locator('#shot').screenshot({ omitBackground: true, animations: 'disabled' });
      await fs.writeFile(file, png);
    }
    return decodePng(png);
  }

  /** The frame around the app: background, window shadow, title bar with the page's address. */
  /** `address` is what the address bar shows (see displayUrl). */
  backdrop(address: string): Promise<Image> {
    const { window: win, radius } = LAYOUT;
    return this.render(
      `<div id="shot" class="backdrop"><div class="win"><div class="bar"><i></i><i></i><i></i><div class="url">${escape(address)}</div></div><div class="page"></div></div></div>`,
      `.win { position: absolute; left: ${win.x}px; top: ${win.y}px; width: ${win.w}px; height: ${win.h}px; border-radius: ${radius}px;
          background: #fff; box-shadow: 0 30px 80px rgba(25,35,70,0.18), 0 8px 24px rgba(25,35,70,0.10), 0 0 0 1px rgba(0,0,0,0.06); overflow: hidden; }
       .bar { height: 32px; display: flex; align-items: center; gap: 7px; padding: 0 14px; background: #fbfbfc; border-bottom: 1px solid #e6e6ea; position: relative; }
       .bar i { width: 11px; height: 11px; border-radius: 50%; background: #dcdce1; }
       .url { position: absolute; left: 50%; transform: translateX(-50%); min-width: 380px; max-width: 900px; padding: 3px 16px; border-radius: 7px;
          background: #f0f0f3; color: ${COLORS.muted}; font-size: 14px; font-weight: 500; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
    );
  }

  card(spec: CardSpec): Promise<Image> {
    const shown = spec.shown ?? spec.items?.length ?? 0;
    const items = (spec.items ?? [])
      .map((item, i) => {
        const mark = spec.kind === 'outro' ? '<svg viewBox="0 0 24 24" width="22" height="22"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>' : String(i + 1);
        return `<li style="opacity:${i < shown ? 1 : 0}"><span class="mark">${mark}</span><span>${escape(item)}</span></li>`;
      })
      .join('');
    const parts = (spec.parts ?? [])
      .map((title, i) => `<div class="chip ${i === spec.current ? 'now' : i < (spec.current ?? 0) ? 'done' : ''}"><b>${i + 1}</b>${escape(title)}</div>`)
      .join('');
    const css = `
       .eyebrow { font-size: 24px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: ${COLORS.accent}; margin-bottom: 24px; }
       h1 { font-weight: 800; letter-spacing: -0.025em; line-height: 1.05; }
       .sub { margin-top: 26px; font-size: 32px; color: ${COLORS.muted}; font-weight: 500; line-height: 1.35; }
       .heading { font-size: 22px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: ${COLORS.muted}; margin-bottom: 20px; }
       ul { list-style: none; padding: 0; display: grid; gap: 16px; }
       li { display: flex; align-items: center; gap: 22px; font-size: 32px; line-height: 1.25; font-weight: 500; background: rgba(255,255,255,0.88);
            border: 1px solid #e3e3e8; border-radius: 18px; padding: 20px 26px; box-shadow: 0 1px 2px rgba(0,0,0,0.05), 0 8px 24px rgba(30,40,80,0.06); }
       .mark { flex: none; width: 48px; height: 48px; border-radius: 50%; background: ${COLORS.accent}; color: #fff; display: grid; place-items: center; font-size: 23px; font-weight: 700; }
       .two { position: absolute; inset: 0 140px; display: grid; grid-template-columns: 1fr 1.05fr; gap: 100px; align-items: center; }
       .two h1 { font-size: 84px; }
       .center { position: absolute; inset: 0 160px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; }
       .center h1 { font-size: 104px; }
       .chips { display: flex; flex-wrap: wrap; justify-content: center; gap: 14px; margin-top: 70px; }
       .chip { display: flex; align-items: center; gap: 12px; font-size: 24px; font-weight: 600; color: ${COLORS.muted}; padding: 10px 22px 10px 10px;
               border-radius: 999px; background: rgba(255,255,255,0.75); border: 1px solid #e3e3e8; }
       .chip b { width: 36px; height: 36px; border-radius: 50%; display: grid; place-items: center; background: #e6e8ee; color: ${COLORS.muted}; font-size: 18px; }
       .chip.done b { background: #cfe0f5; color: ${COLORS.accent}; }
       .chip.now { color: #fff; background: ${COLORS.accent}; border-color: ${COLORS.accent}; box-shadow: 0 8px 24px rgba(0,96,192,0.28); }
       .chip.now b { background: rgba(255,255,255,0.22); color: #fff; }
       .end .next { font-size: 30px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: ${COLORS.accent}; margin-bottom: 26px; }
       .end h1 { font-size: 80px; max-width: 1500px; }
       .end .done { margin-top: 56px; font-size: 28px; color: ${COLORS.muted}; font-weight: 500; }`;
    let body: string;
    if (spec.kind === 'part') {
      body = `<div class="center"><div class="eyebrow">${escape(spec.eyebrow)}</div><h1>${escape(spec.title)}</h1>${parts ? `<div class="chips">${parts}</div>` : ''}</div>`;
    } else if (spec.kind === 'end') {
      body = `<div class="center end">${spec.heading ? `<div class="next">${escape(spec.heading)}</div>` : ''}<h1>${escape(spec.title)}</h1>${spec.subtitle ? `<div class="done">${escape(spec.subtitle)}</div>` : ''}</div>`;
    } else {
      // Title on the left, the list on the right; the list's heading appears with its first item.
      body = `<div class="two"><div><div class="eyebrow">${escape(spec.eyebrow)}</div><h1>${escape(spec.title)}</h1>${spec.subtitle ? `<p class="sub">${escape(spec.subtitle)}</p>` : ''}</div>
        <div>${spec.heading ? `<div class="heading" style="opacity:${shown > 0 ? 1 : 0}">${escape(spec.heading)}</div>` : ''}${items ? `<ul>${items}</ul>` : ''}</div></div>`;
    }
    return this.render(`<div id="shot" class="backdrop">${body}</div>`, css);
  }

  /** A caption line (or two), for the band under the window. */
  caption(text: string): Promise<Image> {
    return this.render(
      `<div id="shot"><div class="cap">${escape(text)}</div></div>`,
      `#shot { display: inline-block; padding: 10px 14px 18px; }
       .cap { max-width: 1560px; padding: 8px 26px 10px; border-radius: 14px; background: rgba(18, 20, 26, 0.78); text-align: center;
          font-size: 44px; line-height: 1.28; font-weight: 500; color: #fff; letter-spacing: -0.005em; text-wrap: balance;
          box-shadow: 0 6px 24px rgba(0,0,0,0.18); }`,
    );
  }

  /** The short label of a callout. */
  label(text: string): Promise<Image> {
    return this.render(
      `<div id="shot"><div class="pill">${escape(text)}</div></div>`,
      `#shot { display: inline-block; padding: 14px 18px 22px; }
       .pill { font-size: 26px; font-weight: 600; color: #fff; background: ${COLORS.accent}; padding: 10px 18px; border-radius: 12px; white-space: nowrap;
          box-shadow: 0 10px 26px rgba(0,60,140,0.30), 0 2px 6px rgba(0,0,0,0.12); }`,
    );
  }

  /** A pressed key, shown while it is pressed. */
  keycap(key: string): Promise<Image> {
    const pretty = key.replace(/ControlOrMeta|Control/g, 'Ctrl').replace(/\+/g, ' + ');
    const symbol = /^Enter$/.test(key) ? ' ⏎' : '';
    return this.render(
      `<div id="shot"><div class="key">${escape(pretty)}${symbol}</div></div>`,
      `#shot { display: inline-block; padding: 16px 20px 26px; }
       .key { font-size: 28px; font-weight: 600; color: ${COLORS.text}; background: linear-gradient(#fff, #f3f3f6); padding: 12px 24px; border-radius: 14px;
          border: 1px solid #d2d2d8; box-shadow: 0 4px 0 #d2d2d8, 0 12px 28px rgba(20,30,60,0.22); }`,
    );
  }

  /** A small chip, e.g. "Sped up 3×" while typing plays faster than real time. */
  badge(text: string): Promise<Image> {
    return this.render(
      `<div id="shot"><div class="b">${escape(text)}</div></div>`,
      `#shot { display: inline-block; padding: 12px 16px 20px; }
       .b { font-size: 22px; font-weight: 600; color: #fff; background: rgba(18,20,26,0.72); padding: 7px 14px; border-radius: 10px; }`,
    );
  }

  /** The pointer: a classic arrow, tip at CURSOR_HOTSPOT. */
  cursor(): Promise<Image> {
    return this.render(
      `<div id="shot"><svg width="48" height="60" viewBox="0 0 16 20"><path d="M1 1 L1 15.6 L4.6 12.3 L7.1 18.2 L9.6 17.1 L7.2 11.5 L12.1 11.3 Z" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg></div>`,
      `#shot { display: inline-block; padding: 8px 12px 14px 8px; } svg { display: block; filter: drop-shadow(0 3px 4px rgba(0,0,0,0.35)); }`,
    );
  }
}

/** Where the arrow's tip is in the cursor still. */
export const CURSOR_HOTSPOT = { x: 8 + 3, y: 8 + 3 };
