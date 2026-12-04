/**
 * Compose: renders the plan (plan.ts) into the finished video, frame by frame, in Node, and pipes raw frames to ffmpeg
 * (H.264, 1920x1080, 30 fps, BT.709) with the loudness-normalised narration (AAC) and the chapters embedded.
 *
 * Why render frames here rather than in an ffmpeg filter graph: the camera needs sub-pixel, eased zoom and pan
 * (ffmpeg's zoompan works in whole pixels and visibly jitters), the cursor needs to glide along a curve, and every
 * moment depends on the plan's many small timings; in TypeScript that is ordinary code, deterministic, and testable.
 * The app is captured at 2x, and each still is kept at three pre-filtered sizes, so the camera always samples a size
 * close to what it shows: sharp when zoomed in, no shimmer when zoomed out.
 *
 * Also writes, next to the video: <name>.srt (captions), <name>.chapters.md (for the YouTube description) and
 * plan.json in the work folder (the timing of everything, to check the pacing).
 */
import { spawn } from 'child_process';
import { once } from 'events';
import { promises as fs } from 'fs';
import path from 'path';
import { ffmpegPath } from '../compress';
import { Box, Timeline, readTimeline } from './capture';
import { CURSOR_HOTSPOT, CardSpec, COLORS, Graphics, HEIGHT, LAYOUT, WIDTH } from './graphics';
import { CARD_CROSSFADE, FPS, Plan, Point, View, buildPlan, easeInOut, evalMove } from './plan';
import { Image, Rect, cloneImage, createImage, decodePng, drawHighlight, drawRing, drawSprite, hexColor, mix, resize, roundedCorners, sampleInto } from './raster';
import { captureKey, Script } from './script';
import { onAbort } from './abort';
import { VoiceTrack, narration, readVoiceTrack, readWav, wavBytes } from './voice';

const LOUDNESS = { I: -16, TP: -1.5, LRA: 11 };

export interface ComposeResult {
  video: string;
  srt: string;
  chapters: string;
  duration: number;
  frames: number;
  seconds: number;
  summary: PlanSummary;
}

/** What an agent needs to review the video without watching it: where everything is, and the pauses. */
export interface PlanSummary {
  /** Seconds. */
  length: number;
  chapters: { at: number; title: string }[];
  /** Each step's time span in the video and its narration span, seconds. */
  steps: { id: string; start: number; end: number; voice: [number, number] }[];
  /** Pauses in the voice over 1.2 s (the end card excluded). */
  pauses: { at: number; length: number }[];
}

const round = (value: number) => Math.round(value * 10) / 10;

export function summarize(plan: Plan): PlanSummary {
  return {
    length: round(plan.duration),
    chapters: plan.chapters.map((chapter) => ({ at: round(chapter.at), title: chapter.title })),
    steps: plan.steps.map((step) => ({ id: step.id, start: round(step.start), end: round(step.end), voice: [round(step.voice[0]), round(step.voice[1])] })),
    pauses: plan.silences.map((gap) => ({ at: round(gap.at), length: round(gap.length) })),
  };
}

export async function compose(
  script: Script,
  outDir: string,
  options: {
    output?: string;
    log?: (line: string) => void;
    progress?: (fraction: number) => void;
    from?: number;
    to?: number;
    displayHost?: string;
    eyebrow?: string;
    next?: string;
    /** The URL the capture ran against: compose refuses a capture made for other actions or another app. */
    baseUrl?: string;
  } = {},
): Promise<ComposeResult> {
  const log = options.log ?? (() => undefined);
  const started = Date.now();
  const timeline = await readTimeline(outDir);
  if (!timeline) throw new Error('no capture yet: run the capture stage first');
  if (timeline.key !== captureKey(script, options.baseUrl ?? script.app.baseUrl)) {
    throw new Error("the script's actions, callouts, viewport or app URL changed since the capture: run the capture stage again");
  }
  const track = await readVoiceTrack(outDir);
  if (!track) throw new Error('no voice yet: run the voice stage first');
  for (const segment of narration(script)) {
    if (track.segments[segment.id]?.text !== segment.text) throw new Error(`the narration of "${segment.id}" changed: run the voice stage again`);
  }

  const plan = buildPlan(script, timeline, track, { eyebrow: options.eyebrow, next: options.next });
  const host = options.displayHost ?? script.app.displayHost;
  await fs.writeFile(path.join(outDir, 'plan.json'), JSON.stringify(plan, null, 2));
  const output = path.resolve(options.output ?? path.join(outDir, `${script.slug}.mp4`));
  await fs.mkdir(path.dirname(output), { recursive: true });
  const base = output.replace(/\.mp4$/i, '');
  log(`compose: ${plan.duration.toFixed(1)} s, ${plan.shots.length} shots, ${plan.camera.length} camera moves`);
  const longest = plan.silences.reduce((max, gap) => Math.max(max, gap.length), 0);
  log(`compose: ${plan.silences.length} pause(s) over 1.2 s in the voice${plan.silences.length ? `, longest ${longest.toFixed(1)} s at ${plan.silences.find((gap) => gap.length === longest)?.at.toFixed(1)} s` : ''}`);

  // Text, cards and frame: rendered once by Chrome.
  const address = (url: string) => displayUrl(url, host);
  const art = await prepareGraphics(plan, timeline, outDir, address);
  log(`compose: graphics ready (${art.cards.size} cards, ${art.captions.size} captions)`);

  const audio = await prepareAudio(plan, outDir, log);
  // Everything is written under temporary names and renamed at the end: a canceled or failed render leaves nothing
  // half-written next to the output, and never replaces an earlier video with a broken one.
  const srt = `${base}.srt`;
  const chaptersFile = `${base}.chapters.md`;
  const parts = { video: `${base}.part.mp4`, srt: `${srt}.part`, chapters: `${chaptersFile}.part` };
  const removeParts = () => Promise.all(Object.values(parts).map((file) => fs.rm(file, { force: true })));
  const forget = onAbort(removeParts);
  await fs.writeFile(parts.srt, toSrt(plan.captions));
  await fs.writeFile(parts.chapters, toChaptersMd(script, plan));
  const meta = path.join(outDir, 'chapters.ffmeta');
  await fs.writeFile(meta, toFfmetadata(script, plan));

  const renderer = new Renderer(plan, timeline, outDir, art, address);
  const first = Math.max(0, Math.floor((options.from ?? 0) * FPS));
  const last = Math.min(Math.ceil(plan.duration * FPS), options.to !== undefined ? Math.ceil(options.to * FPS) : Infinity);
  const encoder = startEncoder(parts.video, audio, meta, first / FPS);
  const stopEncoder = onAbort(() => encoder.proc.kill('SIGKILL'));
  let frames = 0;
  try {
    for (let n = first; n < last; n++) {
      const image = await renderer.frame(n / FPS);
      // A copy: the renderer reuses its buffer for the next frame while this one may still be queued.
      if (!encoder.proc.stdin.write(Buffer.from(image.data))) {
        await once(encoder.proc.stdin, 'drain');
      }
      frames++;
      if (n % FPS === 0) options.progress?.((n - first) / Math.max(1, last - first));
      if (n % (FPS * 10) === 0) log(`compose: ${(n / FPS).toFixed(0)} / ${plan.duration.toFixed(0)} s`);
    }
    encoder.proc.stdin.end();
    await encoder.done;
    stopEncoder();
    // Done: from here a cancel must not remove parts that are being moved into place. The captions and chapters go
    // first, the video last: an interrupted rename leaves at worst new captions beside the old video, never a new
    // video beside old captions.
    forget();
    await fs.rename(parts.srt, srt);
    await fs.rename(parts.chapters, chaptersFile);
    await fs.rename(parts.video, output);
  } catch (error) {
    encoder.proc.kill();
    stopEncoder();
    forget();
    await removeParts();
    throw error;
  }
  const seconds = (Date.now() - started) / 1000;
  log(`compose: ${frames} frames in ${seconds.toFixed(0)} s -> ${output}`);
  return { video: output, srt, chapters: chaptersFile, duration: plan.duration, frames, seconds, summary: summarize(plan) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Graphics

interface Art {
  cursor: Image;
  backdrops: Map<string, Image>;
  cards: Map<string, Image>;
  captions: Map<string, Image>;
  labels: Map<string, Image>;
  keys: Map<string, Image>;
  badges: Map<string, Image>;
}

/**
 * What the address bar shows: the display host instead of the real one (a local test server's 127.0.0.1:8092 looks
 * unfinished), and long ids shortened to their first 8 characters.
 */
export function displayUrl(url: string, host?: string): string {
  try {
    const parsed = new URL(url);
    const local = /^(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(parsed.hostname);
    const shown = host || (local ? 'app.example.com' : parsed.host);
    const path = parsed.pathname
      .split('/')
      .map((part) => (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(part) || /^[0-9a-f]{20,}$/i.test(part) ? part.slice(0, 8) : part))
      .join('/');
    return shown + (path === '/' ? '' : path) + parsed.search;
  } catch {
    return url;
  }
}

const cardKey = (spec: CardSpec) => JSON.stringify(spec);

async function prepareGraphics(plan: Plan, timeline: Timeline, outDir: string, address: (url: string) => string): Promise<Art> {
  const graphics = await Graphics.open(outDir);
  try {
    const art: Art = { cursor: await graphics.cursor(), backdrops: new Map(), cards: new Map(), captions: new Map(), labels: new Map(), keys: new Map(), badges: new Map() };
    const addresses = new Set(Object.values(timeline.frames).map((frame) => address(frame.url)));
    for (const shown of addresses) art.backdrops.set(shown, await graphics.backdrop(shown));
    for (const badge of plan.badges) if (!art.badges.has(badge.text)) art.badges.set(badge.text, await graphics.badge(badge.text));
    for (const segment of plan.segments) {
      for (const card of segment.cards ?? []) art.cards.set(cardKey(card.spec), await graphics.card(card.spec));
    }
    for (const caption of plan.captions) if (!art.captions.has(caption.text)) art.captions.set(caption.text, await graphics.caption(caption.text));
    for (const callout of plan.callouts) if (!art.labels.has(callout.text)) art.labels.set(callout.text, await graphics.label(callout.text));
    for (const key of plan.keys) if (!art.keys.has(key.key)) art.keys.set(key.key, await graphics.keycap(key.key));
    return art;
  } finally {
    await graphics.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Frames

/** A captured still at a few sizes; `scale` is image pixels per page CSS pixel. Sizes are made when first needed. */
interface Levels {
  levels: { scale: number; image: Image | null; make: () => Image }[];
}

class Renderer {
  private readonly out = createImage(WIDTH, HEIGHT);
  private readonly scratch = createImage(WIDTH, HEIGHT);
  private readonly appLayer = createImage(WIDTH, HEIGHT);
  private appKey = '';
  private readonly cache = new Map<string, Levels>();
  private readonly s0: number;
  private readonly accent = hexColor(COLORS.accent);
  private readonly ripple = hexColor(COLORS.accentBright);
  private readonly labelSides = new Map<object, number>();

  /** The part of the page area not under the captions. */
  private safeArea(): Rect {
    const c = LAYOUT.content;
    return { x: c.x, y: c.y, w: c.w, h: c.h - LAYOUT.captionZone };
  }

  /** A clicked element lights up for a moment, so the click reads even without seeing the pointer. */
  private drawPress(t: number, view: View, dst: Image): void {
    for (const click of this.plan.clicks) {
      const since = t - click.at;
      if (since < 0 || since > 0.55 || !click.box) continue;
      const rect = this.boxToScreen(click.box, view);
      const k = since / 0.55;
      const pad = 4;
      drawHighlight(dst, { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 }, 8, this.ripple, 3, 0.9 * (1 - k) ** 1.5, 0, LAYOUT.content);
    }
  }

  private drawBadge(t: number, dst: Image): void {
    for (const badge of this.plan.badges) {
      if (t < badge.start || t > badge.end) continue;
      const image = this.art.badges.get(badge.text);
      if (!image) continue;
      const opacity = Math.min(1, (t - badge.start) / 0.15, (badge.end - t) / 0.2);
      const c = LAYOUT.content;
      drawSprite(dst, image, c.x + c.w - image.width - 16, c.y + 12, opacity);
    }
  }

  constructor(
    private readonly plan: Plan,
    private readonly timeline: Timeline,
    private readonly outDir: string,
    private readonly art: Art,
    private readonly address: (url: string) => string,
  ) {
    this.s0 = LAYOUT.content.w / plan.page[0];
  }

  async frame(t: number): Promise<Image> {
    const segments = this.plan.segments;
    let index = segments.findIndex((segment) => t < segment.end);
    if (index < 0) index = segments.length - 1;
    const segment = segments[index];
    await this.renderSegment(index, t, this.out);
    if (index > 0 && t < segment.start + CARD_CROSSFADE) {
      await this.renderSegment(index - 1, t, this.scratch);
      mix(this.scratch, this.out, easeInOut((t - segment.start) / CARD_CROSSFADE));
      this.out.data.set(this.scratch.data);
    }
    this.drawCaption(t);
    return this.out;
  }

  private async renderSegment(index: number, t: number, dst: Image): Promise<void> {
    const segment = this.plan.segments[index];
    if (segment.kind === 'card') this.renderCard(segment.cards ?? [], t, dst);
    else await this.renderApp(t, dst);
  }

  private renderCard(cards: { at: number; spec: CardSpec }[], t: number, dst: Image): void {
    let i = 0;
    while (i + 1 < cards.length && cards[i + 1].at <= t) i++;
    const current = this.art.cards.get(cardKey(cards[i].spec)) as Image;
    dst.data.set(current.data);
    const fade = 0.4;
    if (i > 0 && t < cards[i].at + fade) {
      const previous = this.art.cards.get(cardKey(cards[i - 1].spec)) as Image;
      // Back to the previous version, then towards the new one: the new item fades in.
      dst.data.set(previous.data);
      mix(dst, current, easeInOut((t - cards[i].at) / fade));
    }
  }

  // The app: frame, page through the camera, highlight, cursor.
  private async renderApp(t: number, dst: Image): Promise<void> {
    const { shot, previous, k } = this.shotAt(t);
    const view = this.clampedView(evalMove(this.plan.camera, t, { cx: this.plan.page[0] / 2, cy: this.plan.page[1] / 2, z: 1 }));
    const url = this.address(this.timeline.frames[k < 0.5 && previous ? previous : shot]?.url ?? '');
    const key = `${shot}|${previous}|${k.toFixed(3)}|${view.cx.toFixed(2)}|${view.cy.toFixed(2)}|${view.z.toFixed(4)}|${url}`;
    if (key !== this.appKey) {
      const backdrop = this.art.backdrops.get(url) ?? [...this.art.backdrops.values()][0];
      this.appLayer.data.set(backdrop.data);
      await this.drawPage(shot, view, this.appLayer);
      if (previous && k < 1) {
        const under = cloneImage(this.appLayer);
        await this.drawPage(previous, view, under);
        mix(under, this.appLayer, easeInOut(k));
        this.appLayer.data.set(under.data);
      }
      roundedCorners(this.appLayer, backdrop, LAYOUT.window, LAYOUT.radius, false, true);
      this.appKey = key;
    }
    dst.data.set(this.appLayer.data);
    this.drawPress(t, view, dst);
    this.drawCallout(t, shot, view, dst);
    this.drawKey(t, dst);
    this.drawBadge(t, dst);
    this.drawCursor(t, view, dst);
  }

  private shotAt(t: number): { shot: string; previous: string | null; k: number } {
    const shots = this.plan.shots;
    let i = -1;
    while (i + 1 < shots.length && shots[i + 1].at <= t) i++;
    if (i < 0) return { shot: this.timeline.initial, previous: null, k: 1 };
    const current = shots[i];
    const previous = i > 0 ? shots[i - 1].frame : this.timeline.initial;
    if (current.fade > 0 && t < current.at + current.fade) return { shot: current.frame, previous, k: (t - current.at) / current.fade };
    return { shot: current.frame, previous: null, k: 1 };
  }

  private clampedView(view: View): View {
    // Camera values rounded to 1/1000 px: identical views give identical keys, so held frames are reused.
    return { cx: Math.round(view.cx * 1000) / 1000, cy: Math.round(view.cy * 1000) / 1000, z: Math.round(view.z * 10000) / 10000 };
  }

  private async levels(frame: string): Promise<Levels> {
    let found = this.cache.get(frame);
    if (found) {
      this.cache.delete(frame);
      this.cache.set(frame, found);
      return found;
    }
    const info = this.timeline.frames[frame];
    const full = decodePng(await fs.readFile(path.join(this.outDir, 'capture', info.file)));
    const scale = full.width / this.plan.page[0];
    const { w, h } = LAYOUT.content;
    const levels: Levels['levels'] = [
      { scale: this.s0, image: null, make: () => resize(full, w, h) },
      { scale: this.s0 * 1.5, image: null, make: () => resize(full, Math.round(w * 1.5), Math.round(h * 1.5)) },
      { scale, image: full, make: () => full },
    ];
    found = { levels };
    this.cache.set(frame, found);
    while (this.cache.size > 6) this.cache.delete(this.cache.keys().next().value as string);
    return found;
  }

  /** Draws the page as the camera sees it into the content area. */
  private async drawPage(frame: string, view: View, dst: Image): Promise<void> {
    const { levels } = await this.levels(frame);
    const wanted = this.s0 * view.z;
    // The size closest to what is shown (in log terms): never far from 1:1 sampling.
    let best = levels[0];
    for (const level of levels) if (Math.abs(Math.log(level.scale / wanted)) < Math.abs(Math.log(best.scale / wanted))) best = level;
    const { x, y, w, h } = LAYOUT.content;
    best.image ??= best.make();
    const step = best.scale / wanted;
    const sx = best.scale * (view.cx - w / (2 * wanted));
    const sy = best.scale * (view.cy - h / (2 * wanted));
    const snap = (value: number) => (Math.abs(value - Math.round(value)) < 1e-3 ? Math.round(value) : value);
    sampleInto(dst, x, y, w, h, best.image as Image, snap(sx), snap(sy), Math.abs(step - 1) < 1e-6 ? 1 : step);
  }

  /** Page CSS point -> frame pixel, through the camera. */
  private toScreen(point: Point, view: View): Point {
    const { x, y, w, h } = LAYOUT.content;
    const scale = this.s0 * view.z;
    return { x: x + w / 2 + (point.x - view.cx) * scale, y: y + h / 2 + (point.y - view.cy) * scale };
  }

  private boxToScreen(box: Box, view: View): Rect {
    const a = this.toScreen({ x: box.x, y: box.y }, view);
    const b = this.toScreen({ x: box.x + box.w, y: box.y + box.h }, view);
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  }

  private drawCallout(t: number, shot: string, view: View, dst: Image): void {
    for (const callout of this.plan.callouts) {
      if (t < callout.start || t > callout.end) continue;
      // Only where the shown state has the element: a box from another state would point at the wrong place.
      const box = callout.boxes[shot];
      if (!box) continue;
      const fadeIn = easeInOut(Math.min(1, (t - callout.start) / 0.35));
      const fadeOut = Math.min(1, (callout.end - t) / 0.25);
      const opacity = Math.min(fadeIn, fadeOut);
      const rect = this.boxToScreen(box, view);
      const pad = 6;
      const ring = { x: rect.x - pad, y: rect.y - pad, w: rect.w + pad * 2, h: rect.h + pad * 2 };
      drawHighlight(dst, ring, 10, this.accent, 3, opacity, 0.16, LAYOUT.content);
      const label = this.art.labels.get(callout.text);
      if (!label) continue;
      const content = LAYOUT.content;
      const lift = (1 - fadeIn) * 10;
      // Where the label goes is decided once per callout (on the settled camera), then follows the element.
      let side = this.labelSides.get(callout);
      if (side === undefined) {
        const texts = (this.timeline.frames[shot]?.texts ?? []).map((r) => this.boxToScreen(r, view));
        side = chooseLabelSide(ring, label, this.safeArea(), texts);
        this.labelSides.set(callout, side);
      }
      const { x: lx, y: ly } = labelPosition(side, ring, label, this.safeArea());
      drawSprite(dst, label, lx, ly - lift, opacity, 1, content);
    }
  }

  private drawKey(t: number, dst: Image): void {
    for (const key of this.plan.keys) {
      if (t < key.start || t > key.end) continue;
      const image = this.art.keys.get(key.key);
      if (!image) continue;
      const opacity = Math.min(1, (t - key.start) / 0.15, (key.end - t) / 0.2);
      const pop = 0.94 + 0.06 * easeInOut(Math.min(1, (t - key.start) / 0.2));
      const { x, y, w, h } = LAYOUT.content;
      drawSprite(dst, image, x + w / 2 - (image.width * pop) / 2, y + h - image.height * pop - 26, opacity, pop);
    }
  }

  private cursorAt(t: number): Point {
    const moves = this.plan.cursor;
    let point: Point = moves.length ? moves[0].from : { x: this.plan.page[0] / 2, y: this.plan.page[1] / 2 };
    for (const move of moves) {
      if (t < move.start) break;
      if (t >= move.end) {
        point = move.to;
        continue;
      }
      const k = easeInOut((t - move.start) / (move.end - move.start));
      const dx = move.to.x - move.from.x;
      const dy = move.to.y - move.from.y;
      // A slight arc, like a hand moving a mouse.
      const arc = Math.sin(Math.PI * k) * move.bend;
      return { x: move.from.x + dx * k - dy * arc, y: move.from.y + dy * k + dx * arc };
    }
    return point;
  }

  private drawCursor(t: number, view: View, dst: Image): void {
    const at = this.toScreen(this.cursorAt(t), view);
    let press = 1;
    for (const click of this.plan.clicks) {
      const since = t - click.at;
      if (since < -0.12 || since > 0.6) continue;
      if (since >= 0) {
        const p = this.toScreen(click, view);
        const k = since / 0.6;
        drawRing(dst, p.x, p.y, 14 + 46 * easeInOut(k), 4.5, this.ripple, 0.9 * (1 - k), since < 0.18 ? 0.4 * (1 - since / 0.18) : 0);
      }
      press = Math.min(press, 1 - 0.14 * Math.max(0, 1 - Math.abs(since) / 0.12));
    }
    const content = LAYOUT.content;
    if (at.x < content.x - 20 || at.y < content.y - 20 || at.x > content.x + content.w || at.y > content.y + content.h) return;
    drawSprite(dst, this.art.cursor, at.x - CURSOR_HOTSPOT.x * press, at.y - CURSOR_HOTSPOT.y * press, 1, press, content);
  }

  private drawCaption(t: number): void {
    const index = this.plan.captions.findIndex((cue) => t >= cue.start && t < cue.end);
    if (index < 0 || this.plan.hiddenCaptions.includes(index)) return;
    const caption = this.plan.captions[index];
    const image = this.art.captions.get(caption.text);
    if (!image) return;
    const opacity = Math.min(1, (t - caption.start) / 0.06, (caption.end - t) / 0.1 + 0.0001);
    drawSprite(this.out, image, Math.round(WIDTH / 2 - image.width / 2), Math.round(LAYOUT.captionBottom - image.height + 18), Math.max(0, opacity));
  }
}

/**
 * Where a callout's label goes, as a side of the highlighted element: above, below, right or left of it, centred
 * or aligned to an edge. The label must not touch the element and must stay in the page area above the captions;
 * among those places, the one covering the least text wins (ties: the order below, above first).
 */
const LABEL_SIDES = ['above', 'above-left', 'above-right', 'right', 'left', 'below', 'below-left', 'below-right'] as const;

function labelPosition(side: number, ring: Rect, label: Image, area: Rect): Point {
  const gap = 2; // the label image carries ~14 px of shadow padding
  const cx = ring.x + ring.w / 2 - label.width / 2;
  const above = ring.y - label.height + gap + 4;
  const below = ring.y + ring.h - gap - 8;
  const middle = ring.y + ring.h / 2 - label.height / 2 + 4;
  let p: Point;
  switch (LABEL_SIDES[side]) {
    case 'above': p = { x: cx, y: above }; break;
    case 'above-left': p = { x: ring.x - 14, y: above }; break;
    case 'above-right': p = { x: ring.x + ring.w - label.width + 14, y: above }; break;
    case 'right': p = { x: ring.x + ring.w - gap - 4, y: middle }; break;
    case 'left': p = { x: ring.x - label.width + gap + 4, y: middle }; break;
    case 'below': p = { x: cx, y: below }; break;
    case 'below-left': p = { x: ring.x - 14, y: below }; break;
    default: p = { x: ring.x + ring.w - label.width + 14, y: below };
  }
  // Slide along the edge to stay inside the area.
  return { x: Math.max(area.x + 2, Math.min(area.x + area.w - label.width - 2, p.x)), y: Math.max(area.y + 2, Math.min(area.y + area.h - label.height - 2, p.y)) };
}

function chooseLabelSide(ring: Rect, label: Image, area: Rect, texts: Rect[]): number {
  // The pill inside the label image (without its shadow padding).
  const pill = (p: Point): Rect => ({ x: p.x + 16, y: p.y + 12, w: label.width - 34, h: label.height - 34 });
  const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  let best = 0;
  let bestScore = Infinity;
  LABEL_SIDES.forEach((_, side) => {
    const box = pill(labelPosition(side, ring, label, area));
    // Covering the element itself is never acceptable.
    let score = overlap(box, ring) > 0 ? 1e9 : 0;
    for (const text of texts) {
      // Text inside the element is part of the element, already counted.
      if (text.x >= ring.x && text.y >= ring.y && text.x + text.w <= ring.x + ring.w && text.y + text.h <= ring.y + ring.h) continue;
      score += overlap(box, text);
    }
    score += side * 50; // a slight preference for the earlier places
    if (score < bestScore) {
      bestScore = score;
      best = side;
    }
  });
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Audio, captions, chapters, encoding

function ffmpeg(args: string[]): Promise<string> {
  if (!ffmpegPath) return Promise.reject(new Error('ffmpeg binary not found (ffmpeg-static)'));
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath as string, ['-nostdin', '-y', '-hide_banner', ...args]);
    const forget = onAbort(() => proc.kill('SIGKILL'));
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on('error', reject);
    proc.on('exit', forget);
    proc.on('close', (code) => (code === 0 ? resolve(stderr) : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim().split('\n').slice(-3).join(' | ')}`))));
  });
}

/** Lays the sentences on one track, then normalises its loudness (two-pass EBU R128) to 48 kHz. */
async function prepareAudio(plan: Plan, outDir: string, log: (line: string) => void): Promise<string> {
  let rate = 0;
  const clips = [];
  for (const clip of plan.audio) {
    const wav = await readWav(path.join(outDir, clip.file));
    rate ||= wav.sampleRate;
    if (wav.sampleRate !== rate) throw new Error(`${clip.file}: every clip must have the same sample rate`);
    clips.push({ at: clip.at, samples: wav.samples });
  }
  rate ||= 22050;
  const track = new Float32Array(Math.ceil(plan.duration * rate) + rate);
  for (const clip of clips) {
    const offset = Math.round(clip.at * rate);
    for (let i = 0; i < clip.samples.length && offset + i < track.length; i++) track[offset + i] += clip.samples[i];
  }
  addUiSounds(track, rate, plan.sounds);
  const raw = path.join(outDir, 'narration.raw.wav');
  await fs.writeFile(raw, wavBytes(track, rate));
  const target = `I=${LOUDNESS.I}:TP=${LOUDNESS.TP}:LRA=${LOUDNESS.LRA}`;
  const measured = JSON.parse(/\{[^{}]*"input_i"[^{}]*\}/.exec(await ffmpeg(['-i', raw, '-af', `loudnorm=${target}:print_format=json`, '-f', 'null', '-']))?.[0] ?? '{}');
  const normalised = path.join(outDir, 'narration.wav');
  await ffmpeg([
    '-i', raw,
    '-af', `loudnorm=${target}:measured_I=${measured.input_i}:measured_TP=${measured.input_tp}:measured_LRA=${measured.input_lra}:measured_thresh=${measured.input_thresh}:offset=${measured.target_offset}:linear=true,aresample=48000`,
    '-ar', '48000', '-ac', '1', normalised,
  ]);
  log(`compose: narration ${measured.input_i} LUFS -> ${LOUDNESS.I} LUFS`);
  return normalised;
}

/**
 * Quiet UI sounds, synthesised (no sound files to license): a click is a short soft tick with a low body, a key tap a
 * shorter, quieter tick. Deterministic: the "randomness" of the noise comes from a fixed seed per event.
 */
function addUiSounds(track: Float32Array, rate: number, sounds: Plan['sounds']): void {
  sounds.forEach((sound, n) => {
    const start = Math.round(sound.at * rate);
    const length = Math.round((sound.kind === 'click' ? 0.05 : 0.025) * rate);
    const level = sound.kind === 'click' ? 0.09 : 0.035;
    let seed = 1234567 + n * 7919;
    let low = 0;
    for (let i = 0; i < length && start + i < track.length; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = seed / 0x3fffffff - 1;
      low += 0.35 * (noise - low); // soften the noise
      const time = i / rate;
      const envelope = Math.exp(-time * (sound.kind === 'click' ? 90 : 160));
      const body = sound.kind === 'click' ? 0.6 * Math.sin(2 * Math.PI * 180 * time) : 0;
      track[start + i] += level * envelope * (low + body);
    }
  });
}

function startEncoder(output: string, audio: string, meta: string, offset: number) {
  if (!ffmpegPath) throw new Error('ffmpeg binary not found (ffmpeg-static)');
  const proc = spawn(ffmpegPath, [
    '-nostdin', '-y', '-hide_banner', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${WIDTH}x${HEIGHT}`, '-r', String(FPS), '-i', 'pipe:0',
    '-ss', offset.toFixed(3), '-i', audio,
    '-i', meta,
    '-map', '0:v', '-map', '1:a', '-map_metadata', '2', '-map_chapters', offset > 0 ? '-1' : '2',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-g', String(FPS * 4),
    '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv',
    '-c:a', 'aac', '-b:a', '160k',
    '-shortest', '-movflags', '+faststart',
    output,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr?.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
  const done = new Promise<void>((resolve, reject) => {
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`))));
  });
  return { proc, done };
}

export function timestamp(seconds: number, srt = false): string {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  if (srt) return `${pad(h)}:${pad(m)}:${pad(s)},${pad(ms % 1000, 3)}`;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function toSrt(captions: Plan['captions']): string {
  return captions.map((cue, i) => `${i + 1}\n${timestamp(cue.start, true)} --> ${timestamp(cue.end, true)}\n${cue.text}\n`).join('\n');
}

function toChaptersMd(script: Script, plan: Plan): string {
  const lines = plan.chapters.map((chapter) => `${timestamp(Math.floor(chapter.at))} ${chapter.title}`);
  return `# ${script.title}\n\nLength ${timestamp(plan.duration)}. Chapters, to paste into the YouTube description:\n\n${lines.join('\n')}\n`;
}

function toFfmetadata(script: Script, plan: Plan): string {
  const esc = (text: string) => text.replace(/([=;#\\\n])/g, '\\$1');
  let out = `;FFMETADATA1\ntitle=${esc(script.title)}\n`;
  plan.chapters.forEach((chapter, i) => {
    const end = i + 1 < plan.chapters.length ? plan.chapters[i + 1].at : plan.duration;
    out += `\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=${Math.round(chapter.at * 1000)}\nEND=${Math.round(end * 1000)}\ntitle=${esc(chapter.title)}\n`;
  });
  return out;
}

export type { VoiceTrack };
