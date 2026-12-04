/**
 * The edit: from the script, the capture timeline and the voice durations, decides what is on screen at every moment
 * of the video. Pure computation (no pixels), saved as plan.json next to the video so pacing can be checked by
 * reading it.
 *
 * Pacing rules:
 * - A step lasts as long as its narration or its actions, whichever is longer, plus short beats: a lead-in before
 *   the voice starts, a moment to see the result of the last action, a breath at the end.
 * - Each action is cued to the words that describe it: the narration is spoken sentence by sentence, so the time of
 *   any word is known (proportionally within its sentence). A click lands just after the narration names the
 *   verb ("click", "type", "press") or the thing being used; actions the text doesn't mention are spread over the
 *   narration. Actions never overlap: each waits for the previous one.
 * - Loading is never shown: the capture holds only settled states, joined here by short cross-fades.
 * - The camera always frames a subject, so the app is never shown small: what the step is about to use (all its
 *   targets together when they fit), else its callout, else what just appeared on the page, else the page's
 *   content. It moves before the narration starts on it (eased, under 1 s), again when the page changes, and
 *   stays put while the next target is already well in view. The whole subject plus a margin is always in the
 *   frame and above the captions: when it can't fit, the camera zooms less.
 * - Dead air is kept short: steps follow each other as soon as both the voice and the last action are done, and long
 *   typing plays faster (marked "sped up").
 */
import { Box, CapturedAction, CapturedStep, Timeline } from './capture';
import { CardSpec, LAYOUT } from './graphics';
import { Script, Step, actionTarget } from './script';
import { VoiceTrack } from './voice';

export const FPS = 30;

export interface Point {
  x: number;
  y: number;
}

/** What the camera looks at: the centre of the view in page CSS pixels, and the zoom (1 = the whole page). */
export interface View {
  cx: number;
  cy: number;
  z: number;
}

export interface Move<T> {
  start: number;
  end: number;
  from: T;
  to: T;
}

export interface Shot {
  at: number;
  frame: string;
  /** Cross-fade from the previous shot, seconds (0 = cut). */
  fade: number;
}

export interface Segment {
  kind: 'card' | 'app';
  start: number;
  end: number;
  title: string;
  /** card: the card's versions (items appearing one by one) and from when each shows. */
  cards?: { at: number; spec: CardSpec }[];
}

export interface Plan {
  duration: number;
  page: [number, number];
  segments: Segment[];
  shots: Shot[];
  camera: Move<View>[];
  cursor: (Move<Point> & { bend: number })[];
  clicks: { at: number; x: number; y: number; box?: Box }[];
  /** Short chips over the app, e.g. "Sped up 3×" during fast typing. */
  badges: { start: number; end: number; text: string }[];
  /** UI sounds, mixed quietly under the voice. */
  sounds: { at: number; kind: 'click' | 'key' }[];
  /** Pauses in the voice longer than 1.2 s outside the end card, for checking the pacing. */
  silences: { at: number; length: number }[];
  callouts: { start: number; end: number; text: string; boxes: Record<string, Box> }[];
  /** Caption cues not drawn on screen (they repeat what a card already shows); still in the .srt. */
  hiddenCaptions: number[];
  keys: { start: number; end: number; key: string }[];
  captions: { start: number; end: number; text: string }[];
  audio: { at: number; file: string; duration: number }[];
  chapters: { at: number; title: string }[];
  /** Per step, for reading the pacing: when it starts, when the voice runs, when each action lands. */
  steps: { id: string; start: number; end: number; voice: [number, number]; actions: { kind: string; at: number; cue: string }[] }[];
}

// Beats, in seconds.
const CARD_FADE = 0.5;
const LEAD = 0.4;
const SENTENCE_GAP = 0.3;
const RESULT_BEAT = 0.5;
const TAIL = 0.3;
const NAV_FADE = 0.3;
const SMALL_FADE = 0.15;
/** Typing on screen: natural speed, and the longest it may take (longer text plays faster). */
const TYPE_CPS = 14;
const TYPE_MAX = 1.0;
const CAMERA_MOVE = 0.85;
const MAX_ZOOM = 1.8;
/** Framing a whole page's content: never below MIN_FRAME_ZOOM (the app must not sit small), never above 1.5. */
const MIN_FRAME_ZOOM = 1.15;
const MAX_FRAME_ZOOM = 1.5;
const END_CARD = 5;

export const easeInOut = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

const CUE_WORDS: Record<string, RegExp> = {
  click: /\b(click|clicks|clicking|select|choose|open|tap|pick|hit|press|tick|check|mark|save|start|pass)\b/gi,
  fill: /\b(click|type|typing|enter|fill|write|put)\b/gi,
  press: /\b(press|hit|submit)\b/gi,
  hover: /\b(hover|point|move|rest)\b/gi,
};

/** The words a locator's target is called on screen, e.g. `text=Pay for an order` or `role=button[name="Save"]`. */
function targetName(locator: string | undefined): string | null {
  if (!locator) return null;
  // The first quoted or /regex/ value: a name, a text, or an attribute such as type="password".
  const quoted = /["'/]([^"'/]{3,})["'/]/.exec(locator) ?? /^text=(.{3,})$/i.exec(locator);
  const name = quoted ? quoted[1].replace(/[\^$\\]/g, '').replace(/[↵⏎]/g, '').trim().toLowerCase() : '';
  return name.length >= 3 ? name : null;
}

interface SpokenText {
  text: string;
  start: number;
  end: number;
  /** Time at which character `index` of `text` is spoken. */
  timeAt: (index: number) => number;
  sentences: { text: string; start: number; end: number; from: number; to: number }[];
}

function spoken(sentences: { text: string; duration: number }[], start: number, files: { file: string }[], audio: Plan['audio'], voiceDir: string): SpokenText {
  const list: SpokenText['sentences'] = [];
  let time = start;
  let text = '';
  sentences.forEach((sentence, i) => {
    if (i > 0) {
      time += SENTENCE_GAP;
      text += ' ';
    }
    list.push({ text: sentence.text, start: time, end: time + sentence.duration, from: text.length, to: text.length + sentence.text.length });
    audio.push({ at: time, file: `${voiceDir}/${files[i].file}`, duration: sentence.duration });
    text += sentence.text;
    time += sentence.duration;
  });
  const timeAt = (index: number) => {
    const sentence = list.find((s) => index <= s.to) ?? list[list.length - 1];
    if (!sentence) return start;
    const fraction = Math.max(0, Math.min(1, (index - sentence.from) / Math.max(1, sentence.to - sentence.from)));
    // Piper leaves ~0.1 s of quiet at each end of a sentence.
    return sentence.start + 0.1 + fraction * Math.max(0, sentence.end - sentence.start - 0.2);
  };
  return { text, start, end: time, timeAt, sentences: list };
}

/** Output pixels per page CSS pixel at zoom 1. */
const baseScale = (page: [number, number]) => LAYOUT.content.w / page[0];

/**
 * The view that shows all of `box` with a margin, above the captions, as close as `maxZoom` allows; never less
 * than `minZoom` unless that would crop the box (then it zooms less: the subject is never cut).
 */
export function viewFor(box: Box, page: [number, number], maxZoom = MAX_ZOOM, minZoom = 1, pad?: number): View {
  const [pw, ph] = page;
  const s0 = baseScale(page);
  const margin = pad ?? Math.max(48, 0.12 * Math.max(box.w, box.h));
  // CSS height above the captions at zoom 1.
  const safeH = (LAYOUT.content.h - LAYOUT.captionZone) / s0;
  const fit = Math.min(pw / (box.w + 2 * margin), safeH / (box.h + 2 * margin));
  let z = Math.min(maxZoom, Math.max(minZoom, fit));
  z = Math.max(1, Math.floor(z * 100) / 100);
  // The box's centre goes to the middle of the area above the captions.
  const lift = LAYOUT.captionZone / 2 / (s0 * z);
  return clampView({ cx: box.x + box.w / 2, cy: box.y + box.h / 2 + lift, z }, page);
}

export function clampView(view: View, page: [number, number]): View {
  const [pw, ph] = page;
  const hw = pw / 2 / view.z;
  const hh = ph / 2 / view.z;
  return { z: view.z, cx: Math.min(pw - hw, Math.max(hw, view.cx)), cy: Math.min(ph - hh, Math.max(hh, view.cy)) };
}

const FULL = (page: [number, number]): View => ({ cx: page[0] / 2, cy: page[1] / 2, z: 1 });

/** The page area a view shows above the captions, in CSS pixels. */
function visibleArea(view: View, page: [number, number]): Box {
  const s0 = baseScale(page);
  const hw = page[0] / 2 / view.z;
  const hh = page[1] / 2 / view.z;
  return { x: view.cx - hw, y: view.cy - hh, w: hw * 2, h: hh * 2 - LAYOUT.captionZone / (s0 * view.z) };
}

/** True when `box` is well inside what `view` shows (above the captions), so the camera need not move. */
function showsComfortably(view: View, box: Box, page: [number, number]): boolean {
  const area = visibleArea(view, page);
  const mx = Math.min(40, area.w * 0.04);
  const my = Math.min(30, area.h * 0.04);
  return box.x >= area.x + mx && box.x + box.w <= area.x + area.w - mx && box.y >= area.y + my && box.y + box.h <= area.y + area.h - my;
}

function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

export function evalMove<T extends View | Point>(moves: Move<T>[], t: number, initial: T): T {
  let current = initial;
  for (const move of moves) {
    if (t < move.start) break;
    if (t >= move.end) {
      current = move.to;
      continue;
    }
    const k = easeInOut((t - move.start) / (move.end - move.start));
    if ('z' in move.from) {
      const from = move.from as View;
      const to = move.to as View;
      // Zoom changes evenly in log space; that is what looks like a steady zoom.
      const z = Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * k);
      return { cx: from.cx + (to.cx - from.cx) * k, cy: from.cy + (to.cy - from.cy) * k, z } as T;
    }
    const from = move.from as Point;
    const to = move.to as Point;
    return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k } as T;
  }
  return current;
}

/**
 * Splits a sentence into caption cues: the whole sentence when it fits two lines (about 100 characters), else
 * pieces broken at a comma near the middle (or at a word), so that no piece is a short leftover.
 */
export function captionChunks(sentence: string, max = 100): string[] {
  if (sentence.length <= max) return [sentence];
  const pieces = Math.ceil(sentence.length / max);
  const target = sentence.length / pieces;
  const words = sentence.split(' ');
  const chunks: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    const remaining = sentence.length - chunks.join(' ').length - next.length;
    if ((next.length >= target * 0.7 && /[,;:]$/.test(word) && remaining > 25) || (next.length > max && current)) {
      if (next.length > max) {
        chunks.push(current);
        current = word;
      } else {
        chunks.push(next);
        current = '';
      }
    } else {
      current = next;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export interface PlanOptions {
  /** Overrides script.eyebrow. */
  eyebrow?: string;
  /** Overrides script.next. */
  next?: string;
}

export function buildPlan(script: Script, timeline: Timeline, track: VoiceTrack, options: PlanOptions = {}): Plan {
  const page = timeline.viewport;
  const plan: Plan = {
    duration: 0,
    page,
    segments: [],
    shots: [],
    camera: [],
    cursor: [],
    clicks: [],
    badges: [],
    sounds: [],
    silences: [],
    callouts: [],
    hiddenCaptions: [],
    keys: [],
    captions: [],
    audio: [],
    chapters: [],
    steps: [],
  };
  const frames = timeline.frames;
  const segment = (id: string) => {
    const found = track.segments[id];
    if (!found) throw new Error(`no voice for "${id}": run the voice stage`);
    return found;
  };
  const speak = (id: string, at: number) => {
    const voiced = segment(id);
    const result = spoken(voiced.sentences, at, voiced.sentences, plan.audio, 'voice');
    for (const sentence of result.sentences) {
      const chunks = captionChunks(sentence.text);
      const total = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      // With the first word: Piper starts speaking ~0.1 s into a clip.
      let time = sentence.start + 0.05;
      for (const chunk of chunks) {
        const length = ((sentence.end - sentence.start) * chunk.length) / total;
        plan.captions.push({ start: time, end: time + length, text: chunk });
        time += length;
      }
    }
    return result;
  };

  let t = 0;
  let view = FULL(page);
  let cursor: Point = { x: page[0] * 0.56, y: page[1] * 0.6 };
  /** No action starts before this: carried across steps, so a step can start talking while the last result settles. */
  let free = 0;

  /** Moves the camera to `to` from `at`; a move still under way is cut short there (smoothly: it eases to a stop). */
  const moveCamera = (to: View, at: number, duration = CAMERA_MOVE): number => {
    if (Math.abs(to.z - view.z) < 0.02 && Math.hypot(to.cx - view.cx, to.cy - view.cy) < 6) return at;
    const last = plan.camera[plan.camera.length - 1];
    if (last && last.end > at) {
      const now = evalMove(plan.camera, at, FULL(page));
      if (at - last.start < 0.05) plan.camera.pop();
      else {
        last.end = at;
        last.to = now;
      }
      view = now;
    }
    plan.camera.push({ start: at, end: at + duration, from: view, to });
    view = to;
    return at + duration;
  };
  /** Looks at `box` unless it is already well in view at about the right zoom. */
  const frame = (box: Box, at: number, maxZoom = MAX_ZOOM, minZoom = 1, duration = CAMERA_MOVE): number => {
    const want = viewFor(box, page, maxZoom, minZoom);
    if (showsComfortably(view, box, page) && Math.abs(Math.log(want.z / view.z)) < 0.28) return at;
    return moveCamera(want, at, duration);
  };
  const contentOf = (id: string): Box => frames[id]?.content ?? { x: 0, y: 0, w: page[0], h: page[1] };
  /** Text and controls present in `after` but not in `before`: what an action made appear. */
  const appeared = (before: string, after: string): Box | null => {
    const old = new Set((frames[before]?.texts ?? []).map((r) => `${r.x},${r.y},${r.w},${r.h}`));
    const fresh = (frames[after]?.texts ?? []).filter((r) => !old.has(`${r.x},${r.y},${r.w},${r.h}`));
    if (!fresh.length || fresh.length > 150) return null;
    const box = fresh.reduce(union);
    // Most of the page changed: that is a new page, framed as such, not a thing that appeared.
    return viewFor(box, page).z >= 1.25 ? box : null;
  };
  /** The best subject among candidates, most important first: the first that fits a real zoom, with as many of the rest as still fit. */
  const subject = (candidates: (Box | null | undefined)[], fallback: Box): { box: Box; content: boolean } => {
    const list = candidates.filter((box): box is Box => !!box);
    if (!list.length) return { box: fallback, content: true };
    let box = list[0];
    for (const next of list.slice(1)) {
      const joined = union(box, next);
      if (viewFor(joined, page).z >= 1.25) box = joined;
    }
    return { box, content: false };
  };
  const look = (pick: { box: Box; content: boolean }, at: number, duration = CAMERA_MOVE) =>
    pick.content ? frame(pick.box, at, MAX_FRAME_ZOOM, MIN_FRAME_ZOOM, duration) : frame(pick.box, at, MAX_ZOOM, 1, duration);

  // Intro card.
  const intro = speak('intro', t + 0.6);
  const learn = script.intro.learn ?? [];
  const eyebrow = options.eyebrow ?? script.eyebrow ?? 'Tutorial';
  const introCard = (shown: number): CardSpec => ({ kind: 'intro', eyebrow, title: script.title, heading: learn.length ? "What you'll learn" : undefined, items: learn, shown });
  const introCards = [{ at: t, spec: introCard(0) }];
  learn.forEach((_, k) => {
    const at = intro.start + (intro.end - intro.start) * (0.12 + (0.7 * k) / Math.max(1, learn.length - 1));
    introCards.push({ at, spec: introCard(k + 1) });
  });
  const introEnd = intro.end + 0.6;
  plan.segments.push({ kind: 'card', start: t, end: introEnd, title: 'Introduction', cards: introCards });
  plan.chapters.push({ at: 0, title: 'Introduction' });
  t = introEnd;

  const captured = new Map(timeline.steps.map((step) => [step.id, step]));
  let lastFrame = timeline.initial;
  /** What the last page change made appear, while that state is on screen. */
  let lastAppeared: { frame: string; box: Box } | null = null;
  const show = (at: number, frame: string, fade: number) => {
    if (frame === lastFrame) return;
    plan.shots.push({ at, frame, fade });
    lastFrame = frame;
  };

  script.parts.forEach((part, p) => {
    const cardStart = t;
    const before = plan.captions.length;
    const title = speak(`part-${p + 1}`, t + 0.4);
    for (let c = before; c < plan.captions.length; c++) plan.hiddenCaptions.push(c);
    const cardEnd = Math.max(title.end + 0.5, cardStart + 2.2);
    plan.segments.push({
      kind: 'card',
      start: cardStart,
      end: cardEnd,
      title: part.title,
      cards: [{ at: cardStart, spec: { kind: 'part', eyebrow: `Part ${p + 1} of ${script.parts.length}`, title: part.title, parts: script.parts.map((x) => x.title), current: p } }],
    });
    plan.chapters.push({ at: cardStart, title: part.title });
    t = cardEnd;
    free = Math.max(free, t);

    const appStart = t;
    // The app comes in already framed on the first step's subject.
    view = FULL(page);
    plan.camera.push({ start: appStart, end: appStart, from: view, to: view });
    part.steps.forEach((step, s) => {
      const cap = captured.get(step.id);
      if (!cap) throw new Error(`step "${step.id}" was not captured: run the capture stage`);
      t = planStep(step, cap, t, s === 0);
    });
    plan.segments.push({ kind: 'app', start: appStart, end: t, title: part.title });
  });

  function planStep(step: Step, cap: CapturedStep, start: number, firstOfPart: boolean): number {
    const voice = speak(step.id, start + LEAD);
    const lower = voice.text.toLowerCase();
    let searchFrom = 0;
    const record: Plan['steps'][number] = { id: step.id, start, end: 0, voice: [voice.start, voice.end], actions: [] };

    // An action followed by waitFor shows straight away the state waited for: loading is cut.
    const actions: CapturedAction[] = cap.actions.map((done, i) => {
      let j = i;
      while (j + 1 < cap.actions.length && cap.actions[j + 1].kind === 'waitFor') j++;
      return j === i || done.kind === 'waitFor' ? done : { ...done, after: cap.actions[j].after, urlChanged: cap.actions.slice(i, j + 1).some((a) => a.urlChanged) };
    });
    const gotoFirst = step.do.length > 0 && 'goto' in step.do[0];
    const startFrame = gotoFirst ? actions[0].after : cap.start;
    if (!gotoFirst) show(start, cap.start, NAV_FADE);
    else show(start, startFrame, firstOfPart ? 0 : NAV_FADE);

    /** Targets of the actions from index `from` on, while they stay on the same page. */
    const targetsFrom = (from: number): Box[] => {
      const boxes: Box[] = [];
      for (let k = from; k < actions.length; k++) {
        if (actions[k].box && ['click', 'fill', 'hover'].includes(actions[k].kind)) boxes.push(actions[k].box as Box);
        if (actions[k].urlChanged) break;
      }
      return boxes;
    };
    const firstTargets = targetsFrom(gotoFirst ? 1 : 0);
    const calloutAtStart = cap.calloutBoxes[startFrame];
    const recent = lastAppeared && lastAppeared.frame === startFrame ? lastAppeared.box : null;
    const opening = step.zoom === 'out'
      ? { box: contentOf(startFrame), content: true }
      : subject([...firstTargets, calloutAtStart, recent], contentOf(startFrame));
    // Framed before the voice starts: from just before the step (or at once when the part's app first appears).
    const cameraStart = firstOfPart ? start : Math.max(start - 0.35, plan.camera.length ? plan.camera[plan.camera.length - 1].start + 0.3 : 0);
    let cameraReady = step.zoom === 'none' && !firstOfPart ? start : firstOfPart ? (moveCamera(viewFor(opening.box, page, opening.content ? MAX_FRAME_ZOOM : MAX_ZOOM, opening.content ? MIN_FRAME_ZOOM : 1), start, 0), start) : look(opening, cameraStart);
    let calloutUsedAt = Infinity;

    step.do.forEach((action, i) => {
      const done: CapturedAction = actions[i];
      let cueIndex = -1;
      let cue = 'spread';
      const name = targetName(actionTarget(action));
      const words = CUE_WORDS[done.kind];
      if (name) {
        const at = lower.indexOf(name, searchFrom);
        if (at >= 0) {
          cueIndex = at + Math.min(name.length, 10);
          cue = `name "${name}"`;
        }
      }
      if (cueIndex < 0 && words) {
        words.lastIndex = searchFrom;
        const match = words.exec(lower);
        // "save" belongs to a later "Save" button, not to this action.
        const later = step.do.slice(i + 1).some((other) => (targetName(actionTarget(other)) ?? '').includes(match?.[0] ?? '\u0000'));
        if (match && !later) {
          cueIndex = Math.min(lower.length, match.index + match[0].length + 6);
          cue = `word "${match[0]}"`;
        }
      }
      let cueTime: number;
      if (cueIndex >= 0) {
        searchFrom = cueIndex;
        cueTime = voice.timeAt(cueIndex);
      } else {
        cueTime = voice.start + ((voice.end - voice.start) * (i + 0.3)) / step.do.length;
      }

      if (done.kind === 'goto') {
        if (i > 0) {
          const at = Math.max(free, cueTime);
          show(at, done.after, NAV_FADE);
          look(subject([...targetsFrom(i + 1), cap.calloutBoxes[done.after]], contentOf(done.after)), at);
          free = at + 0.5;
        }
        record.actions.push({ kind: 'goto', at: i === 0 ? start : free - 0.5, cue: i === 0 ? 'step start' : cue });
        return;
      }
      if (done.kind === 'waitFor') return;
      if (done.kind === 'api' || done.kind === 'select') {
        show(Math.max(free, start), done.after, SMALL_FADE);
        return;
      }
      if (done.kind === 'press') {
        const at = Math.max(cueTime, free + 0.2);
        plan.keys.push({ start: at - 0.2, end: at + 0.9, key: done.value ?? '' });
        plan.sounds.push({ at, kind: 'key' });
        show(at + 0.12, done.after, done.urlChanged ? NAV_FADE : SMALL_FADE);
        free = at + 0.12 + RESULT_BEAT;
        record.actions.push({ kind: 'press', at, cue });
        afterChange(done, i, at + 0.12);
        return;
      }

      const box = done.box;
      if (!box) {
        show(Math.max(free, cueTime), done.after, NAV_FADE);
        return;
      }
      // In a text field, point at its right part: the pointer must not cover what is typed.
      const point = { x: box.x + (done.kind === 'fill' ? Math.max(box.w * 0.82, box.w - 40) : box.w / 2), y: box.y + box.h / 2 };
      const distance = Math.hypot(point.x - cursor.x, point.y - cursor.y) * baseScale(page);
      const glide = Math.min(0.9, Math.max(0.32, 0.25 + distance / 1600));
      let land = Math.max(cueTime, free + glide, cameraReady + 0.1);
      // The target must be in view: if it isn't, the camera goes there while the pointer glides.
      if (!showsComfortably(view, box, page)) {
        const moveStart = Math.max(free, land - glide - 0.6);
        const ready = look(subject([box, ...targetsFrom(i + 1), cap.calloutBoxes[done.before]], contentOf(done.before)), moveStart);
        land = Math.max(land, ready + 0.05);
        cameraReady = ready;
      }
      plan.cursor.push({ start: land - glide, end: land, from: cursor, to: point, bend: plan.cursor.length % 2 ? 0.14 : -0.14 });
      if (step.callout && actionTarget(action) === step.callout.target) calloutUsedAt = Math.min(calloutUsedAt, land);
      cursor = point;
      if (done.hover) show(land - 0.12, done.hover, SMALL_FADE);
      record.actions.push({ kind: done.kind, at: land, cue });

      if (done.kind === 'hover') {
        show(land, done.after, SMALL_FADE);
        free = land + 0.35;
        return;
      }
      plan.clicks.push({ at: land, ...point, box });
      plan.sounds.push({ at: land, kind: 'click' });
      if (done.kind === 'fill' && done.typing) {
        const length = done.typing[done.typing.length - 1].chars || 1;
        const perChar = Math.min(1 / TYPE_CPS, TYPE_MAX / length);
        const typeStart = land + 0.2;
        for (const typed of done.typing) {
          const at = typed.chars === 0 ? land + 0.1 : typeStart + typed.chars * perChar;
          show(at, typed.frame, typed.chars === 0 ? SMALL_FADE : 0);
          if (typed.chars > 0) plan.sounds.push({ at, kind: 'key' });
        }
        const typeEnd = typeStart + length * perChar;
        const speedup = 1 / TYPE_CPS / perChar;
        if (speedup >= 1.6) plan.badges.push({ start: typeStart, end: typeEnd + 0.3, text: `Sped up ${Math.round(speedup)}×` });
        show(typeEnd + 0.05, done.after, SMALL_FADE);
        free = typeEnd + 0.35;
        return;
      }
      show(land + 0.15, done.after, done.urlChanged ? NAV_FADE : SMALL_FADE);
      // A run of clicks close together (ticking steps one by one) keeps a brisk rhythm; otherwise a beat to see the result.
      const nextBox = actions[i + 1]?.kind === 'click' ? actions[i + 1].box : undefined;
      const quick = !done.urlChanged && nextBox && Math.hypot(nextBox.x - box.x, nextBox.y - box.y) < 300;
      free = land + 0.15 + (quick ? 0.15 : done.after !== (done.hover ?? done.before) ? RESULT_BEAT : 0.3);
      afterChange(done, i, land + 0.15);
    });

    /** After the page changed, frame what comes next: the next targets, the callout, what appeared, or the new page. */
    function afterChange(done: CapturedAction, i: number, at: number) {
      const before = done.hover ?? done.before;
      if (done.after === before) return;
      const grew = appeared(before, done.after);
      const oldContent = contentOf(before);
      const newContent = contentOf(done.after);
      const moved = Math.max(Math.abs(oldContent.x - newContent.x), Math.abs(oldContent.y - newContent.y), Math.abs(oldContent.w - newContent.w), Math.abs(oldContent.h - newContent.h)) > 60;
      if (grew) lastAppeared = { frame: done.after, box: grew };
      if (!done.urlChanged && !moved && !(grew && !showsComfortably(view, grew, page))) return;
      const pick = subject([...targetsFrom(i + 1), cap.calloutBoxes[done.after], grew], newContent);
      cameraReady = look(pick, at);
    }

    // A callout that isn't in view yet (e.g. it appeared after the last action): look at it.
    const endFrame = lastFrame;
    const calloutBox = cap.calloutBoxes[endFrame];
    if (step.callout && calloutBox && !showsComfortably(view, calloutBox, page)) {
      cameraReady = look({ box: calloutBox, content: false }, Math.max(free - RESULT_BEAT + 0.2, start));
    }

    // The next step may start talking while the camera finishes settling on this step's result.
    const end = Math.max(voice.end + TAIL, free - 0.15, cameraReady - 0.35);

    if (step.callout) {
      const boxes = cap.calloutBoxes;
      const stepShots = plan.shots.filter((shot) => shot.at < end && shot.at >= start - 0.001);
      const shown = [{ at: start, frame: currentFrameAt(start) }, ...stepShots.map((shot) => ({ at: shot.at, frame: shot.frame }))];
      let open: number | null = null;
      for (let k = 0; k <= shown.length; k++) {
        const at = Math.min(k < shown.length ? shown[k].at : end - 0.2, calloutUsedAt + 0.2);
        const cut = at >= calloutUsedAt + 0.2;
        const visible = !cut && k < shown.length && shown[k].frame in boxes;
        if (visible && open === null) open = at;
        if (!visible && open !== null) {
          const settle = plan.camera.filter((move) => move.start < open! + 1.0 && move.end > open!).reduce((latest, move) => Math.max(latest, move.end), open);
          const from = Math.max(open + 0.15, settle + 0.05, start + 0.3);
          if (at - from > 0.6) plan.callouts.push({ start: from, end: at, text: step.callout.text, boxes });
          open = null;
        }
        if (cut) break;
      }
    }

    record.end = end;
    plan.steps.push(record);
    return end;
  }

  function currentFrameAt(time: number): string {
    let frame = timeline.initial;
    for (const shot of plan.shots) if (shot.at <= time) frame = shot.frame;
    return frame;
  }

  // Recap card, then the end card.
  t = Math.max(t, free);
  const outroStart = t;
  const outro = speak('outro', t + 0.5);
  const recap = script.outro.recap ?? [];
  const outroCard = (shown: number): CardSpec => ({ kind: 'outro', eyebrow: 'Recap', title: script.title, heading: 'Remember', items: recap, shown });
  const outroCards = [{ at: outroStart, spec: outroCard(0) }];
  recap.forEach((_, k) => {
    const at = outro.start + (outro.end - outro.start) * (0.08 + (0.62 * k) / Math.max(1, recap.length - 1));
    outroCards.push({ at, spec: outroCard(k + 1) });
  });
  const outroEnd = outro.end + 0.8;
  plan.segments.push({ kind: 'card', start: outroStart, end: outroEnd, title: 'Recap', cards: outroCards });
  plan.chapters.push({ at: outroStart, title: 'Recap' });
  const next = (options.next ?? script.next ?? '').replace(/^next:\s*/i, '').trim();
  const endSpec: CardSpec = next
    ? { kind: 'end', eyebrow: '', heading: 'Up next', title: next.charAt(0).toUpperCase() + next.slice(1), subtitle: `You've finished: ${script.title}` }
    : { kind: 'end', eyebrow: '', title: 'Thanks for watching', subtitle: script.title };
  plan.segments.push({ kind: 'card', start: outroEnd, end: outroEnd + END_CARD, title: 'End', cards: [{ at: outroEnd, spec: endSpec }] });
  plan.duration = outroEnd + END_CARD;

  plan.camera.sort((a, b) => a.start - b.start);
  plan.shots.sort((a, b) => a.at - b.at);
  plan.sounds.sort((a, b) => a.at - b.at);

  // Captions: hold each until the next one when the pause between them is short, so they don't flicker.
  for (let c = 0; c + 1 < plan.captions.length; c++) {
    const gap = plan.captions[c + 1].start - plan.captions[c].end;
    if (gap > 0 && gap < 0.7) plan.captions[c].end = plan.captions[c + 1].start;
    else plan.captions[c].end += Math.min(0.25, Math.max(0, gap - 0.05));
  }
  // Pauses in the voice, for checking the pacing (the end card is meant to be quiet).
  const clips = [...plan.audio].sort((a, b) => a.at - b.at);
  for (let c = 0; c + 1 < clips.length; c++) {
    const gap = clips[c + 1].at + 0.1 - (clips[c].at + clips[c].duration - 0.1);
    if (gap > 1.2) plan.silences.push({ at: clips[c].at + clips[c].duration, length: Math.round(gap * 100) / 100 });
  }
  return plan;
}
export const CARD_CROSSFADE = CARD_FADE;
