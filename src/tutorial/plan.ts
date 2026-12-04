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
 * - The camera zooms towards what the step uses (eased, ~1 s, finished before the click lands), stays put while the
 *   next target is already in view, and comes back out when the page changes or a part ends.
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
  clicks: { at: number; x: number; y: number }[];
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
const LEAD = 0.45;
const SENTENCE_GAP = 0.32;
const RESULT_BEAT = 1.0;
const TAIL = 0.45;
const NAV_FADE = 0.35;
const SMALL_FADE = 0.15;
const TYPE_CPS = 13;
const TYPE_MAX = 2.4;
const CAMERA_MOVE = 1.0;
const MAX_ZOOM = 1.8;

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

/** The view that shows `box` comfortably, or the whole page when it is already big. */
export function viewFor(box: Box, page: [number, number]): View {
  const [pw, ph] = page;
  // Context around the target: generous for small things, at least 30% on each side for wide ones (a text field).
  const wanted = Math.max(Math.min(box.w * 2.4, box.w + 600), box.w * 1.6, box.h * 2.4 * (pw / ph), box.w + 300, pw / MAX_ZOOM);
  let z = Math.min(MAX_ZOOM, pw / wanted);
  if (z < 1.2) return { cx: pw / 2, cy: ph / 2, z: 1 };
  z = Math.round(z * 100) / 100;
  return clampView({ cx: box.x + box.w / 2, cy: box.y + box.h / 2, z }, page);
}

export function clampView(view: View, page: [number, number]): View {
  const [pw, ph] = page;
  const hw = pw / 2 / view.z;
  const hh = ph / 2 / view.z;
  return { z: view.z, cx: Math.min(pw - hw, Math.max(hw, view.cx)), cy: Math.min(ph - hh, Math.max(hh, view.cy)) };
}

const FULL = (page: [number, number]): View => ({ cx: page[0] / 2, cy: page[1] / 2, z: 1 });

/** True when `box` is well inside what `view` shows, so the camera need not move. */
function showsComfortably(view: View, box: Box, page: [number, number]): boolean {
  const hw = page[0] / 2 / view.z;
  const hh = page[1] / 2 / view.z;
  const marginX = hw * 0.12;
  const marginY = hh * 0.14;
  return box.x >= view.cx - hw + marginX && box.x + box.w <= view.cx + hw - marginX && box.y >= view.cy - hh + marginY && box.y + box.h <= view.cy + hh - marginY;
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

/** Splits a sentence into caption cues of at most ~84 characters (one or two short lines), at commas if possible. */
export function captionChunks(sentence: string, max = 84): string[] {
  if (sentence.length <= max) return [sentence];
  const words = sentence.split(' ');
  const chunks: string[] = [];
  let current = '';
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    // Break after a comma once the line is half full, or when it would get too long.
    if (next.length > max && current) {
      chunks.push(current);
      current = word;
    } else {
      current = next;
      if (/[,;:]$/.test(word) && current.length > max * 0.5 && sentence.length - (chunks.join(' ').length + current.length) > 20) {
        chunks.push(current);
        current = '';
      }
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function buildPlan(script: Script, timeline: Timeline, track: VoiceTrack): Plan {
  const page = timeline.viewport;
  const plan: Plan = {
    duration: 0,
    page,
    segments: [],
    shots: [],
    camera: [],
    cursor: [],
    clicks: [],
    callouts: [],
    hiddenCaptions: [],
    keys: [],
    captions: [],
    audio: [],
    chapters: [],
    steps: [],
  };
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
      let time = sentence.start;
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
  let cameraFree = 0;
  let cursor: Point = { x: page[0] * 0.56, y: page[1] * 0.6 };
  const moveCamera = (to: View, earliest: number, duration = CAMERA_MOVE): number => {
    if (Math.abs(to.z - view.z) < 0.01 && Math.hypot(to.cx - view.cx, to.cy - view.cy) < 4) return earliest;
    const start = Math.max(earliest, cameraFree);
    plan.camera.push({ start, end: start + duration, from: view, to });
    view = to;
    cameraFree = start + duration;
    return cameraFree;
  };

  // Intro card.
  const intro = speak('intro', t + 0.8);
  const learn = script.intro.learn ?? [];
  const introCard = (shown: number): CardSpec => ({
    kind: 'intro',
    eyebrow: script.audience ? `Tutorial · for ${script.audience.replace(/^for\s+/i, '')}` : 'Tutorial',
    title: script.title,
    heading: learn.length ? "What you'll learn" : undefined,
    items: learn,
    shown,
  });
  const introCards = [{ at: t, spec: introCard(0) }];
  learn.forEach((_, k) => {
    const at = intro.start + (intro.end - intro.start) * (0.25 + (0.6 * k) / Math.max(1, learn.length - 1));
    introCards.push({ at, spec: introCard(k + 1) });
  });
  const introEnd = intro.end + 1.1;
  plan.segments.push({ kind: 'card', start: t, end: introEnd, title: 'Introduction', cards: introCards });
  plan.chapters.push({ at: 0, title: 'Introduction' });
  t = introEnd;

  const captured = new Map(timeline.steps.map((step) => [step.id, step]));
  let lastFrame = timeline.initial;
  const show = (at: number, frame: string, fade: number) => {
    if (frame === lastFrame) return;
    plan.shots.push({ at, frame, fade });
    lastFrame = frame;
  };

  script.parts.forEach((part, p) => {
    // Part card.
    const cardStart = t;
    const before = plan.captions.length;
    const title = speak(`part-${p + 1}`, t + 0.7);
    for (let c = before; c < plan.captions.length; c++) plan.hiddenCaptions.push(c);
    const cardEnd = Math.max(title.end + 0.9, cardStart + 2.6);
    plan.segments.push({
      kind: 'card',
      start: cardStart,
      end: cardEnd,
      title: part.title,
      cards: [{ at: cardStart, spec: { kind: 'part', eyebrow: `Part ${p + 1} of ${script.parts.length}`, title: part.title, parts: script.parts.map((x) => x.title), current: p } }],
    });
    plan.chapters.push({ at: cardStart, title: part.title });
    t = cardEnd;

    // The app, step by step.
    const appStart = t;
    view = FULL(page);
    cameraFree = appStart;
    part.steps.forEach((step, s) => {
      const cap = captured.get(step.id);
      if (!cap) throw new Error(`step "${step.id}" was not captured: run the capture stage`);
      const isLast = s === part.steps.length - 1;
      t = planStep(step, cap, t, isLast);
    });
    plan.segments.push({ kind: 'app', start: appStart, end: t, title: part.title });
  });

  function planStep(step: Step, cap: CapturedStep, start: number, lastOfPart: boolean): number {
    const voice = speak(step.id, start + LEAD);
    const lower = voice.text.toLowerCase();
    let searchFrom = 0;
    let free = start;
    const zoomMode = step.zoom ?? autoZoom(step, cap, page);
    const record: Plan['steps'][number] = { id: step.id, start, end: 0, voice: [voice.start, voice.end], actions: [] };

    if (step.do.length === 0 || !('goto' in step.do[0])) show(start, cap.start, NAV_FADE);
    if (zoomMode === 'out') free = Math.max(free, moveCamera(FULL(page), start) - 0.3);

    // An action followed by waitFor shows straight away the state waited for: loading is cut.
    const actions: CapturedAction[] = cap.actions.map((done, i) => {
      let j = i;
      while (j + 1 < cap.actions.length && cap.actions[j + 1].kind === 'waitFor') j++;
      return j === i || done.kind === 'waitFor' ? done : { ...done, after: cap.actions[j].after, urlChanged: cap.actions.slice(i, j + 1).some((a) => a.urlChanged) };
    });
    /** When the callout's own target is used, the callout has done its job: it ends then. */
    let calloutUsedAt = Infinity;

    step.do.forEach((action, i) => {
      const done: CapturedAction = actions[i];
      // When the narration speaks of this action.
      let cueIndex = -1;
      let cue = 'spread';
      const name = targetName(actionTarget(action));
      const words = CUE_WORDS[done.kind];
      if (name) {
        const at = lower.indexOf(name, searchFrom);
        if (at >= 0) {
          cueIndex = at + Math.min(name.length, 14);
          cue = `name "${name}"`;
        }
      }
      if (cueIndex < 0 && words) {
        words.lastIndex = searchFrom;
        const match = words.exec(lower);
        if (match) {
          // The verb, then a moment for the words naming what it acts on.
          cueIndex = Math.min(lower.length, match.index + match[0].length + 10);
          cue = `word "${match[0]}"`;
        }
      }
      let cueTime: number;
      if (cueIndex >= 0) {
        searchFrom = cueIndex;
        cueTime = voice.timeAt(cueIndex);
      } else {
        cueTime = voice.start + ((voice.end - voice.start) * (i + 0.5)) / step.do.length;
      }

      if (done.kind === 'goto') {
        const at = i === 0 ? start : Math.max(free, cueTime);
        if (view.z > 1) moveCamera(FULL(page), at, 0.8);
        show(at, done.after, i === 0 ? 0 : NAV_FADE);
        free = at + 0.6;
        record.actions.push({ kind: 'goto', at, cue: i === 0 ? 'step start' : cue });
        return;
      }
      if (done.kind === 'waitFor') return;
      if (done.kind === 'api' || done.kind === 'select') {
        show(Math.max(free, start), done.after, SMALL_FADE);
        return;
      }
      if (done.kind === 'press') {
        const at = Math.max(cueTime, free + 0.25);
        plan.keys.push({ start: at - 0.2, end: at + 1.0, key: done.value ?? '' });
        show(at + 0.12, done.after, done.urlChanged ? NAV_FADE : SMALL_FADE);
        free = at + 0.6;
        record.actions.push({ kind: 'press', at, cue });
        afterChange(done, at + 0.12);
        return;
      }

      // click, fill, hover: the cursor glides to the target.
      const box = done.box;
      if (!box) {
        show(Math.max(free, cueTime), done.after, NAV_FADE);
        return;
      }
      // In a text field, point at its right part: the pointer must not cover what is typed.
      const point = { x: box.x + (done.kind === 'fill' ? Math.max(box.w * 0.82, box.w - 40) : box.w / 2), y: box.y + box.h / 2 };
      const distance = Math.hypot(point.x - cursor.x, point.y - cursor.y) * (LAYOUT.content.w / page[0]);
      const glide = Math.min(1.0, Math.max(0.55, 0.4 + distance / 1500));
      let land = Math.max(cueTime, free + glide);
      if (zoomMode === 'target') {
        const want = viewFor(unionWithCallout(box, cap, done.before), page);
        const needed = !(view.z > 1 && Math.abs(Math.log(want.z / view.z)) < 0.25 && showsComfortably(view, box, page));
        if (needed && (want.z > 1 || view.z > 1)) {
          const settled = moveCamera(want, Math.max(free, cueTime - glide - 0.7, start + 0.15));
          land = Math.max(land, settled + 0.05);
        }
      }
      plan.cursor.push({ start: land - glide, end: land, from: cursor, to: point, bend: plan.cursor.length % 2 ? 0.1 : -0.1 });
      if (step.callout && actionTarget(action) === step.callout.target) calloutUsedAt = Math.min(calloutUsedAt, land);
      cursor = point;
      if (done.hover) show(land - 0.12, done.hover, SMALL_FADE);
      record.actions.push({ kind: done.kind, at: land, cue });

      if (done.kind === 'hover') {
        show(land, done.after, SMALL_FADE);
        free = land + 0.4;
        return;
      }
      plan.clicks.push({ at: land, ...point });
      if (done.kind === 'fill' && done.typing) {
        const length = done.typing[done.typing.length - 1].chars || 1;
        const perChar = Math.min(1 / TYPE_CPS, TYPE_MAX / length);
        const typeStart = land + 0.35;
        for (const typed of done.typing) show(typed.chars === 0 ? land + 0.1 : typeStart + typed.chars * perChar, typed.frame, typed.chars === 0 ? SMALL_FADE : 0);
        const typeEnd = typeStart + length * perChar;
        show(typeEnd + 0.1, done.after, SMALL_FADE);
        free = typeEnd + 0.45;
        return;
      }
      show(land + 0.15, done.after, done.urlChanged ? NAV_FADE : SMALL_FADE);
      free = land + 0.15 + 0.5;
      afterChange(done, land + 0.15);
    });

    /** After the page changed, look at the whole new page (or at the step's callout in it). */
    function afterChange(done: CapturedAction, at: number) {
      if (!done.urlChanged || zoomMode === 'none') return;
      const box = cap.calloutBoxes[done.after];
      if (zoomMode === 'target' && box) moveCamera(viewFor(box, page), at + 0.2);
      else if (view.z > 1) moveCamera(FULL(page), at + 0.2);
    }

    // A callout with no action on it: look at it.
    const lastFrame = actions.length ? actions[actions.length - 1].after : cap.start;
    const calloutBox = cap.calloutBoxes[lastFrame];
    const calloutView = calloutBox ? viewFor(calloutBox, page) : null;
    const lookAtCallout = calloutView && (view.z === 1 ? calloutView.z > 1 : !showsComfortably(view, calloutBox!, page));
    if (step.callout && calloutBox && zoomMode === 'target' && lookAtCallout) {
      free = Math.max(free, moveCamera(viewFor(calloutBox, page), free));
    }

    let end = Math.max(voice.end + TAIL, free + RESULT_BEAT, cameraFree + 0.4);
    if (lastOfPart && view.z > 1) {
      // Back out before the next card, so the part ends on the whole page.
      const out = moveCamera(FULL(page), Math.max(end - 0.4, free), 0.9);
      end = Math.max(end, out + 0.5);
    }

    if (step.callout) {
      const boxes = cap.calloutBoxes;
      // Visible while the shots of this step show the target, once the camera has stopped moving onto it.
      const stepShots = plan.shots.filter((shot) => shot.at < end && shot.at >= start - 0.001);
      const shown = [{ at: start, frame: currentFrameAt(start) }, ...stepShots.map((shot) => ({ at: shot.at, frame: shot.frame }))];
      let open: number | null = null;
      for (let k = 0; k <= shown.length; k++) {
        const at = Math.min(k < shown.length ? shown[k].at : end - 0.25, calloutUsedAt + 0.2);
        const cut = at >= calloutUsedAt + 0.2;
        const visible = !cut && k < shown.length && shown[k].frame in boxes;
        if (visible && open === null) open = at;
        if (!visible && open !== null) {
          const settle = plan.camera.filter((move) => move.start < open! + 1.2 && move.end > open!).reduce((latest, move) => Math.max(latest, move.end), open);
          const from = Math.max(open + 0.25, settle + 0.1, start + 0.5);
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

  // Outro card.
  const outroStart = t;
  const outro = speak('outro', t + 0.8);
  const recap = script.outro.recap ?? [];
  const outroCard = (shown: number): CardSpec => ({ kind: 'outro', eyebrow: 'Recap', title: script.title, heading: 'Remember', items: recap, shown });
  const outroCards = [{ at: outroStart, spec: outroCard(0) }];
  recap.forEach((_, k) => {
    const at = outro.start + (outro.end - outro.start) * (0.15 + (0.6 * k) / Math.max(1, recap.length - 1));
    outroCards.push({ at, spec: outroCard(k + 1) });
  });
  const outroEnd = outro.end + 2.2;
  plan.segments.push({ kind: 'card', start: outroStart, end: outroEnd, title: 'Recap', cards: outroCards });
  plan.chapters.push({ at: outroStart, title: 'Recap' });
  plan.duration = outroEnd;

  plan.camera.sort((a, b) => a.start - b.start);
  plan.shots.sort((a, b) => a.at - b.at);
  return plan;

  function unionWithCallout(box: Box, cap: CapturedStep, frame: string): Box {
    const other = cap.calloutBoxes[frame];
    if (!other) return box;
    const x = Math.min(box.x, other.x);
    const y = Math.min(box.y, other.y);
    const union = { x, y, w: Math.max(box.x + box.w, other.x + other.w) - x, h: Math.max(box.y + box.h, other.y + other.h) - y };
    // Only when both fit a real zoom; otherwise the action's target wins.
    return viewFor(union, page).z > 1 ? union : box;
  }
}

/** No hint: zoom when the step uses something small, else show the whole page. */
function autoZoom(step: Step, cap: CapturedStep, page: [number, number]): 'target' | 'out' {
  const boxes = cap.actions.map((action) => action.box).filter((box): box is Box => !!box);
  return boxes.some((box) => box.w * box.h < page[0] * page[1] * 0.15) ? 'target' : 'out';
}

export const CARD_CROSSFADE = CARD_FADE;
