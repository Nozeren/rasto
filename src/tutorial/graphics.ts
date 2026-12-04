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

/** Where the app sits in the frame: a window with a title bar, captions in the band below it. */
export const LAYOUT = (() => {
  // Exactly 16:9 like the page, so the whole-page view is a plain (pre-scaled) copy.
  const content = { w: 1600, h: 900 };
  const bar = 40;
  const x = (WIDTH - content.w) / 2;
  const top = 24;
  return {
    window: { x, y: top, w: content.w, h: content.h + bar } as Rect,
    content: { x, y: top + bar, w: content.w, h: content.h } as Rect,
    radius: 14,
    captionCenterY: Math.round((top + bar + content.h + HEIGHT) / 2) + 2,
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
  kind: 'intro' | 'part' | 'outro';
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
  backdrop(url: string): Promise<Image> {
    const { window: win, radius } = LAYOUT;
    let address = url;
    try {
      const parsed = new URL(url);
      address = parsed.host + (parsed.pathname === '/' ? '' : parsed.pathname) + parsed.search;
    } catch {
      // keep it as given
    }
    return this.render(
      `<div id="shot" class="backdrop"><div class="win"><div class="bar"><i></i><i></i><i></i><div class="url">${escape(address)}</div></div><div class="page"></div></div></div>`,
      `.win { position: absolute; left: ${win.x}px; top: ${win.y}px; width: ${win.w}px; height: ${win.h}px; border-radius: ${radius}px;
          background: #fff; box-shadow: 0 30px 80px rgba(25,35,70,0.18), 0 8px 24px rgba(25,35,70,0.10), 0 0 0 1px rgba(0,0,0,0.06); overflow: hidden; }
       .bar { height: 40px; display: flex; align-items: center; gap: 8px; padding: 0 16px; background: #fbfbfc; border-bottom: 1px solid #e6e6ea; position: relative; }
       .bar i { width: 12px; height: 12px; border-radius: 50%; background: #dcdce1; }
       .url { position: absolute; left: 50%; transform: translateX(-50%); min-width: 420px; max-width: 900px; padding: 5px 18px; border-radius: 8px;
          background: #f0f0f3; color: ${COLORS.muted}; font-size: 15px; font-weight: 500; text-align: center; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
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
    const big = spec.kind === 'part';
    return this.render(
      `<div id="shot" class="backdrop"><div class="card ${spec.kind}">
         <div class="eyebrow">${escape(spec.eyebrow)}</div>
         <h1>${escape(spec.title)}</h1>
         ${spec.subtitle ? `<p class="sub">${escape(spec.subtitle)}</p>` : ''}
         ${spec.heading ? `<div class="heading">${escape(spec.heading)}</div>` : ''}
         ${items ? `<ul>${items}</ul>` : ''}
         ${parts ? `<div class="chips">${parts}</div>` : ''}
       </div></div>`,
      `.card { position: absolute; left: 200px; right: 200px; top: 0; bottom: 0; display: flex; flex-direction: column; justify-content: center; }
       .eyebrow { font-size: 22px; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: ${COLORS.accent}; margin-bottom: 22px; }
       h1 { font-size: ${big ? 92 : 76}px; font-weight: 800; letter-spacing: -0.025em; line-height: 1.06; max-width: 1400px; }
       .sub { margin-top: 22px; font-size: 30px; color: ${COLORS.muted}; font-weight: 500; }
       .heading { margin-top: 64px; font-size: 21px; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: ${COLORS.muted}; }
       ul { list-style: none; padding: 0; margin-top: 22px; display: grid; gap: 16px; max-width: 1300px; }
       li { display: flex; align-items: center; gap: 22px; font-size: 34px; font-weight: 500; background: rgba(255,255,255,0.85);
            border: 1px solid #e3e3e8; border-radius: 16px; padding: 18px 26px; box-shadow: 0 1px 2px rgba(0,0,0,0.05), 0 6px 20px rgba(30,40,80,0.05); }
       .mark { flex: none; width: 46px; height: 46px; border-radius: 50%; background: ${COLORS.accent}; color: #fff; display: grid; place-items: center; font-size: 22px; font-weight: 700; }
       .chips { display: flex; flex-wrap: wrap; gap: 14px; margin-top: 70px; }
       .chip { display: flex; align-items: center; gap: 12px; font-size: 22px; font-weight: 600; color: ${COLORS.muted}; padding: 10px 20px 10px 10px;
               border-radius: 999px; background: rgba(255,255,255,0.7); border: 1px solid #e3e3e8; }
       .chip b { width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; background: #e6e8ee; color: ${COLORS.muted}; font-size: 17px; }
       .chip.done b { background: #cfe0f5; color: ${COLORS.accent}; }
       .chip.now { color: #fff; background: ${COLORS.accent}; border-color: ${COLORS.accent}; box-shadow: 0 8px 24px rgba(0,96,192,0.28); }
       .chip.now b { background: rgba(255,255,255,0.22); color: #fff; }`,
    );
  }

  /** A caption line (or two), for the band under the window. */
  caption(text: string): Promise<Image> {
    return this.render(
      `<div id="shot"><span>${escape(text)}</span></div>`,
      `#shot { display: inline-block; max-width: 1420px; padding: 4px 8px; text-align: center; font-size: 31px; line-height: 1.32; font-weight: 500;
          color: ${COLORS.text}; letter-spacing: -0.005em; text-wrap: balance; }`,
    );
  }

  /** The short label of a callout. */
  label(text: string): Promise<Image> {
    return this.render(
      `<div id="shot"><div class="pill">${escape(text)}</div></div>`,
      `#shot { display: inline-block; padding: 14px 18px 22px; }
       .pill { font-size: 23px; font-weight: 600; color: #fff; background: ${COLORS.accent}; padding: 10px 18px; border-radius: 12px; white-space: nowrap;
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

  /** The pointer: a classic arrow, tip at CURSOR_HOTSPOT. */
  cursor(): Promise<Image> {
    return this.render(
      `<div id="shot"><svg width="32" height="40" viewBox="0 0 16 20"><path d="M1 1 L1 15.6 L4.6 12.3 L7.1 18.2 L9.6 17.1 L7.2 11.5 L12.1 11.3 Z" fill="#111" stroke="#fff" stroke-width="1.3" stroke-linejoin="round"/></svg></div>`,
      `#shot { display: inline-block; padding: 8px 12px 14px 8px; } svg { display: block; filter: drop-shadow(0 3px 4px rgba(0,0,0,0.35)); }`,
    );
  }
}

/** Where the arrow's tip is in the cursor still. */
export const CURSOR_HOTSPOT = { x: 8 + 2, y: 8 + 2 };
