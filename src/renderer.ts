/**
 * Renderer (plain script, no imports).
 *
 * Guided flow: ① Cases (load + queue) → ② What to record (source + live preview) → ③ Save to → recording → done.
 * The chosen screen/window is drawn onto a canvas with a banner showing the current Gherkin step, and the canvas is
 * what gets recorded. Global hotkeys (handled in main) move between steps, pause, and close cases with a result.
 *
 * An API recording (remote control, `api: true`) goes through the same flow and state without any capture: no preview,
 * HUD or countdown, and the HTTP calls logged under each step (main performs or receives them) are the evidence.
 */

const CAPTURE_FPS = 15;
const FLASH_MS = 2000;
const BANNER_FONT = '-apple-system, "Segoe UI", Roboto, sans-serif';
const BANNER_BACKGROUND = 'rgba(15, 23, 42, 0.9)';
const GUIDE_BADGE_COLOR = '#3b82f6';
/** The HUD's small white text needs darker colours than the video's large label; these match its buttons in hud.css. */
const HUD_FLASH_COLORS: Record<CaseResult | 'guide', string> = { pass: '#137a3f', fail: '#cf3137', blocked: '#a85c00', guide: '#2563eb' };
/** How long a guide's title card and each part card stay on screen. */
const CARD_MS = 3000;
const CARD_LINES = 3;
const IS_MAC = navigator.platform.toUpperCase().includes('MAC');

type View = 'cases' | 'source' | 'save' | 'recording' | 'done' | 'history';

interface Step {
  keyword: string;
  text: string;
  extra?: string[];
  background?: boolean;
  part?: string;
  /** A guide's part as "Part partNumber of partCount", worked out once in buildCase. */
  partNumber?: number;
  partCount?: number;
}

/** A case ready to record: Background included (if chosen) and Examples placeholders filled in. */
interface ActiveCase {
  id: string;
  /** Banner / queue label, e.g. "C101 · Guest". */
  label: string;
  /** Examples row value (e.g. "Guest"), used in the file name. */
  row: string | null;
  title: string;
  /** A Markdown guide (guide.ts): numbered banner, ends with Done and a closing card, recorded on its own. */
  guide: boolean;
  /** The Examples row in full ("user: Guest, payment: card"), so two rows that start alike can be told apart. */
  detail?: string;
  steps: Step[];
}

const HOTKEY_LABELS: Record<HotkeyAction, string> = {
  next: 'Next step',
  previous: 'Previous step',
  pause: 'Pause / resume',
  pass: 'Case passed',
  fail: 'Case failed',
  blocked: 'Case blocked',
  note: 'Add a note',
};

const RESULT_STYLE: Record<CaseResult, { label: string; color: string }> = {
  pass: { label: 'PASSED', color: '#1f9d55' },
  fail: { label: 'FAILED', color: '#e5484d' },
  blocked: { label: 'BLOCKED', color: '#d97706' },
};

/** The step card's colour for a result: darker than RESULT_STYLE, so its white text stays readable. */
const CARD_RESULT_COLORS: Record<CaseResult, string> = { pass: '#15803d', fail: '#b91c1c', blocked: '#b45309' };

const BANNER_KEYWORD_COLORS: Record<string, string> = {
  Given: '#60a5fa',
  When: '#fbbf24',
  Then: '#34d399',
  And: '#cbd5e1',
  But: '#f87171',
};

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

// ---------------------------------------------------------------------------------------------------------------------
// State

let view: View = 'cases';
let settings: AppSettings | null = null;

// Cases
let loadedFeature: GherkinFeature | null = null;
let scenarioIndex = 0;
let rowIndex = 0;
let runTests: RunTest[] = [];
/** The TestRail run last loaded (R100): step ③ offers to post the results to it. */
let loadedRunId: number | null = null;
/** How sending the last recording to Rumo went, for the Done screen. */
let rumoOutcome: { state: 'posting' } | { state: 'error'; error: string } | ({ state: 'done' } & Extract<RumoPostResult, { ok: true }>) | null = null;
/** How posting the last recording to TestRail went, for the Done screen and the remote status. */
let testrailOutcome: { state: 'posting' | 'done' | 'error' | 'off'; run: string; cases?: TestRailCaseOutcome[]; error?: string } | null = null;
let queue: ActiveCase[] = [];

// Source + preview
let selectedSource: CaptureSource | null = null;
let stream: MediaStream | null = null;
/** A browser tab recorded through DevTools (kind 'tab'): its latest frame, drawn like a captured window's. */
let tabFrame: HTMLImageElement | null = null;
let tabStreaming = false;
/** The tab's viewport in CSS pixels (from the last frame), to place clicks on the canvas. */
let tabViewport = { width: 0, height: 0 };
/** The recorded tab's sensitive fields (viewport CSS px), pixelated on every frame; see screencast.ts. */
let blurRects: [number, number, number, number][] = [];
const blurCanvas = document.createElement('canvas');
/** Clicks being drawn as ripples, and the label of the last click or typing (screencast.ts inputTracker). */
let inputRipples: { x: number; y: number; at: number }[] = [];
let inputLabel: { text: string; until: number } | null = null;
/** The step card's bottom corner: the setting, until a click lands under the card and it moves to the other one. */
let cardCorner: 'left' | 'right' | null = null;
/** The last note, shown above the step card for NOTE_MS. */
let noteShown: { text: string; until: number } | null = null;
const NOTE_MS = 4000;
const NOTE_MAX_LENGTH = 500;
/** Where the card was last drawn, in canvas pixels, to know when a click lands under it. */
let cardRect = { x: 0, y: 0, w: 0, h: 0 };
const RIPPLE_MS = 700;
const INPUT_LABEL_MS = 1800;
let drawHandle: number | undefined;

// Recording
// Not named `recorder`: that would clash with the global `window.recorder` API the preload exposes.
let mediaRecorder: MediaRecorder | null = null;
/** Chunks go to main (unsaved.ts) as they come, one after another; finishing waits for the last one. */
let chunkWrites: Promise<void> = Promise.resolve();
let snapshotHandle: number | undefined;
/** True once the captured window has delivered a picture (a window source can stream nothing at all, see noPicture). */
let sourceHasPicture = false;
/** Bytes of video the recorder has produced; still 0 a few seconds in means nothing is being recorded. */
let capturedBytes = 0;
let noDataHandle: number | undefined;
let timerHandle: number | undefined;
let runCases: ActiveCase[] = [];
let runIndex = 0;
let activeCase: ActiveCase | null = null;
let stepIndex = 0;
let paused = false;
let activeMs = 0;
let segmentStart = 0;
let runStartedAt = '';
let finishing = false;
/** A case's result, shown for FLASH_MS on the step card (and the HUD): with the step it happened on and what comes next. */
let flash: { text: string; color: string; until: number; result?: CaseResult; label?: string; step?: { keyword: string; text: string }; at?: string; trailer?: string } | null = null;
/** A guide's title card and part cards, one after another over the whole frame (see showCards). */
interface GuideCard {
  kicker: string;
  title: string;
  from: number;
  until: number;
}
let cards: GuideCard[] = [];
/** The parts whose card was already shown in this recording: going back and forward again doesn't repeat it. */
let shownParts = new Set<number>();
/** The card the HUD was last told about, to update the HUD when a card starts or ends. */
let hudCardTitle: string | null = null;
let loggedCases: LoggedCase[] = [];
/** 'captured', or why the browser console couldn't be; undefined when it's off in ⚙ Settings. */
let browserConsole: string | undefined;
/** Same for the network (.har). */
let browserNetwork: string | undefined;
/** Wall-clock marks (start, pauses, resumes) so main can place the .har's requests in the video. */
let timeline: TimelineMark[] = [];
let lastSavedPath = '';
/** The step log of the recording on the Done screen, when it has a report to open. */
let lastLog = '';
/** The last save worked (lastSavedPath is then the video, not a raw capture), so it can be sent to Rumo. */
let lastSaveOk = false;
/** True while the finished recording is being compressed and saved. */
let compressing = false;
/** Why the recording stopped by itself, for the Done screen; empty when the user stopped it. */
let stoppedEarly = '';
/** Tries a failed save again, while the Done screen offers it. */
let retrySave: (() => Promise<void>) | null = null;
/** How the last save went, for the remote status: what the Done screen shows. */
let lastSave: Record<string, unknown> | null = null;
/** A remote recording asked for no HUD (rasto record --no-hud); reset by every start. */
let remoteHud = true;
let countdownUntil = 0;
let countdownHandle: number | undefined;
/** An API recording is running: no capture, the calls under each step are the evidence (see startApiRecording). */
let apiRun = false;
/** The last recording started was an API one: for the Done screen and the status after it ended. */
let lastRunApi = false;
/** Calls logged in this API recording so far: the next one's index (its place in the .har). */
let apiCallCount = 0;

// Settings dialog
let capturingAction: HotkeyAction | null = null;

const canvasEl = $<HTMLCanvasElement>('canvas');
const ctx = canvasEl.getContext('2d') as CanvasRenderingContext2D;
const sourceVideo = document.createElement('video');
sourceVideo.muted = true;

// ---------------------------------------------------------------------------------------------------------------------
// Helpers

/** The last error the status line showed, for the remote status (nobody may be looking at the window). */
let lastError: { text: string; at: string } | null = null;

function setStatus(text: string, kind: 'info' | 'ok' | 'error' = 'info'): void {
  if (kind === 'error' && text) lastError = { text, at: new Date().toISOString() };
  const status = $<HTMLDivElement>('status');
  status.textContent = text;
  status.dataset.kind = kind;
  // Read out at once if it's a problem, otherwise when the screen reader is free.
  status.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
}

/** Tells a screen reader what the recording is doing. */
function announce(text: string): void {
  $<HTMLDivElement>('announce').textContent = text;
}

/** Makes a row that reacts to clicks usable from the keyboard and by screen readers too. */
function activatable(node: HTMLElement, action: () => void): void {
  node.tabIndex = 0;
  node.setAttribute('role', 'button');
  node.addEventListener('click', action);
  node.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    action();
  });
}

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** One date format everywhere: "7 Dec 2026, 14:03" (the report's). */
function formatDay(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}
function formatTime(date: Date): string {
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });
}
function formatWhen(date: Date): string {
  return `${formatDay(date)}, ${formatTime(date)}`;
}

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** An icon from the sprite in index.html (i-<name>), drawn in the text colour. Decorative: the word next to it says it. */
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.appendChild(use);
  return svg;
}

/** A state as a mark and a word (never colour alone): Recording, Paused, Passed, Failed… `state` picks its colours. */
function stateChip(state: string, iconName: string, text: string, small = false): HTMLSpanElement {
  const chip = el('span', `state-chip${small ? ' small' : ''}`);
  chip.dataset.state = state;
  chip.append(icon(iconName), el('span', '', text));
  return chip;
}

function isRecording(): boolean {
  return apiRun || (mediaRecorder !== null && mediaRecorder.state !== 'inactive');
}

function elapsedMs(): number {
  return activeMs + (isRecording() && !paused ? Date.now() - segmentStart : 0);
}

/** A hotkey's keys as a person reads them, one entry per key: ["Ctrl", "Alt", "F5"], on a Mac ["⌃", "⌥", "F5"]. */
function acceleratorParts(accelerator: string): string[] {
  const names: Record<string, string> = IS_MAC
    ? { Control: '⌃', Alt: '⌥', Shift: '⇧', Command: '⌘', Right: '→', Left: '←', Up: '↑', Down: '↓', Space: '␣' }
    : { Control: 'Ctrl', Command: 'Win', Right: '→', Left: '←', Up: '↑', Down: '↓' };
  return accelerator.split('+').filter(Boolean).map((part) => names[part] ?? part);
}

function prettyAccelerator(accelerator: string): string {
  if (!accelerator) return '—';
  return acceleratorParts(accelerator).join(IS_MAC ? '' : '+');
}

/** A hotkey as keycaps, one per key: [Ctrl] [Alt] [N]. */
function keycaps(accelerator: string): HTMLElement[] {
  return acceleratorParts(accelerator).map((part) => el('kbd', '', part));
}

/** A notice with its mark: the text, and after it anything to act on (a button). Hidden when there is no text. */
function showNotice(id: string, text: string, ...actions: HTMLElement[]): void {
  const notice = $<HTMLDivElement>(id);
  notice.textContent = '';
  if (text) notice.append(icon('warn'), el('span', '', text), ...actions);
  notice.hidden = !text;
}

/** A plain button that does one thing. */
function actionButton(label: string, onClick: () => void, className = ''): HTMLButtonElement {
  const button = el('button', className, label);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function acceleratorFromEvent(event: KeyboardEvent): string | null {
  const keyMap: Record<string, string> = {
    ArrowRight: 'Right', ArrowLeft: 'Left', ArrowUp: 'Up', ArrowDown: 'Down',
    Space: 'Space', Enter: 'Enter', Tab: 'Tab', Backspace: 'Backspace',
    PageUp: 'PageUp', PageDown: 'PageDown', Home: 'Home', End: 'End',
  };
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(event.code)) key = event.code.slice(3);
  else if (/^Digit[0-9]$/.test(event.code)) key = event.code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(event.code)) key = event.code;
  else key = keyMap[event.code];
  if (!key) return null;

  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push('Control');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');
  if (event.metaKey) modifiers.push(IS_MAC ? 'Command' : 'Super');
  return [...modifiers, key].join('+');
}

function stepLine(step: Step, className = 'step-line'): HTMLDivElement {
  const line = el('div', className);
  if (step.keyword) line.append(el('span', `kw kw-${step.keyword}`, step.keyword), ' ');
  line.append(step.text);
  return line;
}

/** Background and scenario steps are numbered separately: "Background 2/4", "Step 3/10". */
function stepPosition(c: ActiveCase, index: number): { section: string; position: number; total: number } {
  const backgroundCount = c.steps.filter((s) => s.background).length;
  if (c.steps[index]?.background) return { section: 'Background', position: index + 1, total: backgroundCount };
  return { section: 'Step', position: index - backgroundCount + 1, total: c.steps.length - backgroundCount };
}

// ---------------------------------------------------------------------------------------------------------------------
// Navigation

const FLOW: View[] = ['cases', 'source', 'save'];

function canLeave(from: View): string | null {
  if (from === 'cases' && !queue.length && !currentCase()) return 'Load a case first.';
  if (from === 'source' && !selectedSource) return 'Pick what to record first.';
  return null;
}

/**
 * Adds cases to the queue and returns the status message. A guide is recorded on its own: adding one replaces the
 * queue, and adding cases replaces a queued guide.
 */
function addToQueue(cases: ActiveCase[], what: string): string {
  if (!cases.length) return `Nothing to add (${queue.length} in the queue).`;
  const addingGuide = cases.some((c) => c.guide);
  const replacing = queue.length > 0 && (addingGuide || queue.some((c) => c.guide));
  if (replacing) queue = [];
  autoQueued = false;
  queue.push(...cases);
  renderQueue();
  if (addingGuide) return `${what} queued. A guide is recorded on its own${replacing ? ', so it replaced the queue' : ''}.`;
  return `${what} added${replacing ? ' in place of the queued guide' : ''} (${queue.length} in the queue).`;
}

/**
 * True while the queue holds only the loaded case, put there by leaving ① and not by the person. Back on ① it is
 * taken out again, so what is loaded then (the same case, or another one) is what Next records.
 */
let autoQueued = false;

/** Leaving ① with an empty queue records the loaded case on its own. */
function queueLoadedCaseIfEmpty(): void {
  if (queue.length) return;
  const c = currentCase();
  if (!c) return;
  queue.push(c);
  autoQueued = true;
  renderQueue();
}

/** Back on ①: the case that was queued only by leaving it is no longer queued. */
function dropAutoQueued(): void {
  if (!autoQueued) return;
  autoQueued = false;
  queue = [];
  renderQueue();
}

function showView(next: View): void {
  view = next;
  if (next === 'cases') dropAutoQueued();
  document.querySelectorAll<HTMLElement>('.view').forEach((v) => (v.hidden = v.dataset.view !== next));

  const flowIndex = FLOW.indexOf(next);
  document.querySelectorAll<HTMLButtonElement>('.stepper-item').forEach((item) => {
    const index = FLOW.indexOf(item.dataset.goto as View);
    item.classList.toggle('active', index === flowIndex);
    item.classList.toggle('done', flowIndex > index || next === 'done');
    if (index === flowIndex) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  document.querySelector('.stepper')?.classList.toggle('hidden', next === 'recording');
  const historyBtn = $<HTMLButtonElement>('open-history');
  historyBtn.classList.toggle('active', next === 'history');
  updateNavigation();
  if (next !== 'history') $<HTMLVideoElement>('hr-video').pause();

  // Focus was on something now hidden: start from the new view, or keyboard users land at the top of the window.
  const focused = document.activeElement;
  if (!focused || focused === document.body || focused.closest('.view[hidden]')) {
    const opened = document.querySelector<HTMLElement>(`.view[data-view="${next}"]`);
    if (opened) {
      opened.tabIndex = -1;
      opened.focus({ preventScroll: true });
    }
  }

  document.querySelector('.actionbar')?.classList.toggle('hidden', !FLOW.includes(next));
  $<HTMLButtonElement>('back').disabled = flowIndex <= 0;
  $<HTMLSpanElement>('next-label').textContent =
    next === 'save' ? 'Start recording' : next === 'cases' ? 'Next: what to record' : 'Next: save to';
  // Starting a recording is the record colour, with the record mark; "next" is the blue of going on.
  $<HTMLButtonElement>('next').classList.toggle('record', next === 'save');
  updateNext();
  // A recording that didn't finish saving is offered here at once, not only after a restart.
  if (next === 'cases') void renderUnsaved();

  if (next === 'source') void enterSource();
  if (next === 'save') void enterSave();
  if (next === 'cases') stopPreview();
}

/** No leaving while recording, or while saving: a failed save is only explained on the Done screen. */
function updateNavigation(): void {
  const locked = view === 'recording' || compressing;
  document.querySelectorAll<HTMLButtonElement>('.stepper-item').forEach((item) => (item.disabled = locked));
  $<HTMLButtonElement>('open-history').disabled = locked;
}

/** Next is off while there is nothing to go on with, and says what is missing. */
function updateNext(): void {
  const next = $<HTMLButtonElement>('next');
  const missing = FLOW.includes(view) ? canLeave(view) : null;
  next.disabled = !!missing;
  next.title = missing ?? '';
  // The reason is said next to the button, not only in its tooltip.
  $<HTMLSpanElement>('next-reason').textContent = missing ?? '';
  // One filled button at a time: the step to take now. With nothing loaded on Cases that is Load (or the open paste
  // box, or the tutorial's Render); once there is something to record it is Next.
  const pasting = !$<HTMLDivElement>('paste-box').hidden;
  const tutorial = !$<HTMLDivElement>('tutorial-card').hidden;
  const waiting = view === 'cases' && !!missing;
  next.classList.toggle('primary', !missing);
  $<HTMLButtonElement>('paste-use').classList.toggle('primary', waiting && pasting);
  $<HTMLButtonElement>('tutorial-render').classList.toggle('primary', waiting && tutorial && !pasting);
  $<HTMLButtonElement>('case-load').classList.toggle('primary', waiting && !pasting && !tutorial);
}

function setCompressing(value: boolean): void {
  compressing = value;
  updateNavigation();
}

function goNext(): void {
  const problem = canLeave(view);
  if (problem) {
    setStatus(problem, 'error');
    return;
  }
  if (view === 'cases') queueLoadedCaseIfEmpty();
  if (view === 'save') {
    void startRecording();
    return;
  }
  showView(FLOW[FLOW.indexOf(view) + 1]);
}

function goBack(): void {
  const index = FLOW.indexOf(view);
  if (index > 0) showView(FLOW[index - 1]);
}

// ---------------------------------------------------------------------------------------------------------------------
// ① Cases

function substitute(text: string, headers: string[], row: string[]): string {
  return headers.reduce((acc, header, i) => acc.split(`<${header}>`).join(row[i] ?? ''), text);
}

/** Numbers a guide's parts: each new "## " heading (even a repeated one) starts the next part. */
function numberParts(steps: Step[]): Step[] {
  let number = 0;
  steps.forEach((step, i) => {
    if (step.part && (i === 0 || steps[i - 1].part !== step.part)) number += 1;
    if (step.part) step.partNumber = number;
  });
  steps.forEach((step) => {
    if (step.part) step.partCount = number;
  });
  return steps;
}

function buildCase(feature: GherkinFeature, sIndex: number, rIndex: number, withBackground: boolean): ActiveCase {
  const scenario = feature.scenarios[sIndex];
  const examples = scenario.examples;
  const row = examples?.rows[rIndex];
  const fill = (step: GherkinStep, background: boolean): Step => ({
    keyword: step.keyword,
    text: examples && row ? substitute(step.text, examples.headers, row) : step.text,
    extra: examples && row ? step.extra.map((line) => substitute(line, examples.headers, row)) : step.extra,
    background,
    part: step.part,
  });
  const guide = feature.kind === 'guide';
  // Without a @C tag, the scenario's number in the feature: S1, S2… (distinct in file names, History and results).
  const id = guide ? 'GUIDE' : scenario.caseId ?? `S${sIndex + 1}`;
  const title = examples && row ? substitute(scenario.name || feature.name, examples.headers, row) : scenario.name || feature.name;
  return {
    id,
    label: guide ? 'Guide' : row ? `${id} · ${row[0]}` : id,
    row: row ? row[0] : null,
    title,
    guide,
    ...(examples && row ? { detail: examples.headers.map((h, j) => `${h}: ${row[j] ?? ''}`).join(', ') } : {}),
    steps: numberParts([
      ...(withBackground ? feature.background.map((s) => fill(s, true)) : []),
      ...scenario.steps.map((s) => fill(s, false)),
    ]),
  };
}

function currentCase(): ActiveCase | null {
  if (!loadedFeature || !loadedFeature.scenarios.length) return null;
  return buildCase(loadedFeature, scenarioIndex, rowIndex, $<HTMLInputElement>('include-bg').checked);
}

function renderCaseCard(): void {
  const card = $<HTMLDivElement>('case-card');
  $<HTMLDivElement>('cases-empty').hidden =
    !!loadedFeature || !$<HTMLDivElement>('run-box').hidden || !$<HTMLDivElement>('paste-box').hidden || !$<HTMLDivElement>('tutorial-card').hidden;
  card.hidden = !loadedFeature;
  $<HTMLButtonElement>('toggle-paste').setAttribute('aria-expanded', String(!$<HTMLDivElement>('paste-box').hidden));
  // The queue panel shows the loaded case while the queue is empty (it is what Next records).
  renderQueue();
  if (!loadedFeature) return;

  const scenario = loadedFeature.scenarios[scenarioIndex];
  const isGuide = loadedFeature.kind === 'guide';
  $<HTMLDivElement>('case-id').textContent = isGuide ? 'Guide' : scenario.caseId ?? `Case ${scenarioIndex + 1} (no TestRail id)`;
  $<HTMLLabelElement>('include-bg-label').hidden = isGuide;
  $<HTMLDivElement>('case-name').textContent = (currentCase() as ActiveCase).title;

  const select = $<HTMLSelectElement>('scenario-select');
  select.hidden = loadedFeature.scenarios.length <= 1;
  select.innerHTML = '';
  loadedFeature.scenarios.forEach((s, i) => {
    const option = el('option', '', `${s.caseId ? `${s.caseId} · ` : ''}${s.name}`);
    option.value = String(i);
    option.selected = i === scenarioIndex;
    option.disabled = !s.steps.length;
    if (!s.steps.length) option.textContent += ' (no steps)';
    select.appendChild(option);
  });

  const examples = scenario.examples;
  $<HTMLDivElement>('rows').hidden = !examples;
  $<HTMLButtonElement>('add-all-rows').hidden = !examples || examples.rows.length < 2;
  const chips = $<HTMLDivElement>('row-chips');
  chips.innerHTML = '';
  examples?.rows.forEach((row, i) => {
    // Every value of the row, so rows that start with the same value still differ.
    const chip = el('button', `chip${i === rowIndex ? ' selected' : ''}`, row.join(' · '));
    chip.type = 'button';
    chip.setAttribute('aria-pressed', String(i === rowIndex));
    chip.title = examples.headers.map((h, j) => `${h}: ${row[j]}`).join('\n');
    chip.addEventListener('click', () => {
      rowIndex = i;
      renderCaseCard();
    });
    chips.appendChild(chip);
  });

  const c = currentCase() as ActiveCase;
  const bgCount = c.steps.filter((s) => s.background).length;
  $<HTMLElement>('steps-summary').textContent = `${c.steps.length - bgCount} steps${bgCount ? ` + ${bgCount} Background` : ''}`;
  const list = $<HTMLDivElement>('case-steps');
  list.innerHTML = '';
  let lastGroup = '';
  for (const step of c.steps) {
    const group = step.background ? 'Background' : isGuide ? 'Steps' : 'Scenario';
    if (group !== lastGroup) {
      list.appendChild(el('div', 'step-group', group));
      lastGroup = group;
    }
    list.appendChild(stepLine(step));
  }
}

/** Why this can't be recorded, or '': it needs at least one scenario, and steps in it. */
function featureProblem(feature: GherkinFeature): string {
  if (!feature.scenarios.length) return 'No Scenario found.';
  if (!feature.scenarios.some((s) => s.steps.length)) return 'No steps found.';
  return '';
}

function useFeature(feature: GherkinFeature, source: string): boolean {
  const problem = featureProblem(feature);
  if (problem) {
    setStatus(`${source} can't be recorded: ${problem.replace(/\.$/, '').toLowerCase()}.`, 'error');
    return false;
  }
  showNotice('cases-notice', '');
  loadedFeature = feature;
  // Start at the first scenario that has steps: one without any can't be recorded.
  scenarioIndex = Math.max(0, feature.scenarios.findIndex((s) => s.steps.length));
  rowIndex = 0;
  $<HTMLInputElement>('include-bg').checked = settings?.preferences.includeBackground ?? true;
  $<HTMLDivElement>('paste-box').hidden = true;
  renderCaseCard();
  setStatus(`${source} loaded.`, 'ok');
  return true;
}

function renderRunTests(): void {
  const filter = $<HTMLInputElement>('run-filter').value.trim().toLowerCase();
  const list = $<HTMLUListElement>('run-tests');
  list.innerHTML = '';
  runTests
    .filter((t) => !filter || `${t.caseId} ${t.title} ${t.status}`.toLowerCase().includes(filter))
    .forEach((test) => {
      const li = el('li');
      const pill = el('span', 'pill', test.status);
      pill.dataset.status = test.status.toLowerCase();
      li.append(pill, el('b', '', test.caseId), el('span', 'title', test.title));
      li.title = `Load ${test.caseId}`;
      activatable(li, () => void loadInput(test.caseId));
      list.appendChild(li);
    });
}

async function loadInput(input: string): Promise<void> {
  const value = input.trim();
  if (!value) return;
  const loadBtn = $<HTMLButtonElement>('case-load');
  loadBtn.disabled = true;
  setStatus(`Loading ${value} from TestRail…`);
  const result = await window.recorder.testrailLoad(value);
  loadBtn.disabled = false;

  if (!result.ok) {
    // Not set up is not an error of the person's: say what to do, here, with the way to do it.
    const info = await window.recorder.getTestRail();
    if (info.source === 'none') {
      setStatus('');
      showNotice('cases-notice', `TestRail isn't set up yet, so ${value} can't be loaded. Add its address and your API key in Settings, or start from a file or pasted steps.`,
        actionButton('Open Settings', () => void openSettings('set-testrail')));
    } else {
      showNotice('cases-notice', '');
      setStatus(`TestRail: ${result.error}`, 'error');
    }
    return;
  }
  showNotice('cases-notice', '');
  if (result.kind === 'run') {
    runTests = result.run.tests;
    loadedRunId = result.run.id;
    $<HTMLInputElement>('out-run').value = `R${result.run.id}`;
    $<HTMLInputElement>('out-post').checked = true;
    $<HTMLDivElement>('run-title').textContent = `Run ${result.run.id} · ${result.run.name} · ${runTests.length} tests`;
    $<HTMLDivElement>('run-box').hidden = false;
    $<HTMLInputElement>('run-filter').value = '';
    renderRunTests();
    renderCaseCard();
    setStatus('Click a test to load it.', 'ok');
    $<HTMLInputElement>('run-filter').focus();
  } else {
    useFeature(result.feature, value);
  }
}

function renderQueue(): void {
  const list = $<HTMLOListElement>('queue');
  list.innerHTML = '';
  $<HTMLSpanElement>('queue-count').textContent = String(queue.length);
  $<HTMLButtonElement>('clear-queue').disabled = !queue.length;

  updateNext();
  // The model: a loaded case is recorded as it is. Queueing is only for recording several in one video.
  const loaded = queue.length ? null : currentCase();
  $<HTMLElement>('queue-title').textContent = queue.length ? 'Queue' : 'Will record';
  $<HTMLSpanElement>('queue-count').hidden = !queue.length;
  $<HTMLButtonElement>('clear-queue').hidden = !queue.length;
  const hint = $<HTMLParagraphElement>('queue-hint');
  hint.textContent = queue.length
    ? 'Recorded one after another in the same video, in this order. Next records the queue.'
    : loaded
      ? 'Next records this case as it is. To record several cases in one video, press Add to queue, then load the next one.'
      : '';
  hint.hidden = !hint.textContent;
  // With a queue, a loaded case that isn't in it would be left out: say so next to its button.
  const stray = queue.length ? currentCase() : null;
  const left = !!stray && !queue.some((c) => c.label === stray.label && c.title === stray.title);
  $<HTMLSpanElement>('queue-note').textContent = left ? 'Not in the queue yet: Next records only the queue.' : '';
  if (!queue.length && loaded) {
    const li = el('li', 'will');
    const who = el('div', 'who');
    who.append(el('b', '', shownId(loaded.label)), el('div', '', loaded.title));
    if (loaded.detail) who.append(el('div', 'row-detail', loaded.detail));
    li.append(icon('check'), who);
    list.appendChild(li);
    return;
  }
  if (!queue.length) {
    const empty = el('li', 'empty');
    empty.append(el('b', '', 'Nothing to record yet'), 'Load a case: it is recorded as it is. Queue several to record them one after another in the same video.');
    list.appendChild(empty);
    return;
  }
  queue.forEach((c, i) => {
    const li = el('li');
    const who = el('div', 'who');
    who.append(el('b', '', shownId(c.label)), el('div', '', c.title));
    if (c.detail) who.append(el('div', 'row-detail', c.detail));
    who.title = [c.title, c.detail].filter(Boolean).join('\n');
    const actions = el('span', 'actions');
    const action = (mark: string, title: string, disabled: boolean, onClick: () => void) => {
      const b = el('button');
      b.append(icon(mark));
      b.type = 'button';
      b.title = title;
      b.setAttribute('aria-label', `${title}: ${shownId(c.label)}`);
      b.disabled = disabled;
      b.addEventListener('click', onClick);
      actions.appendChild(b);
    };
    action('up', 'Move up', i === 0, () => moveQueued(i, -1));
    action('down', 'Move down', i === queue.length - 1, () => moveQueued(i, 1));
    action('x', 'Remove', false, () => {
      queue.splice(i, 1);
      renderQueue();
    });
    li.append(el('span', 'n', String(i + 1)), who, actions);
    list.appendChild(li);
  });
}

function moveQueued(index: number, delta: number): void {
  const target = index + delta;
  if (target < 0 || target >= queue.length) return;
  [queue[index], queue[target]] = [queue[target], queue[index]];
  renderQueue();
}

// ---------------------------------------------------------------------------------------------------------------------
// ② What to record

let allSources: CaptureSource[] = [];
/** On Wayland: what the person chose in the system's picker, kept while the list is rebuilt without asking again. */
let pickedSources: CaptureSource[] = [];

async function enterSource(): Promise<void> {
  if (!allSources.length) await loadSources();
  else renderSources();
  if (selectedSource && !previewing()) void startPreview();
}

/** A source is being drawn into the canvas: a captured window or screen, or a browser tab's frames. */
function previewing(): boolean {
  return stream !== null || (tabStreaming && tabFrame !== null);
}

/** Above the preview, in one line: which cases will be recorded, on what, at what size. */
function showRecordSummary(what: string, width: number, height: number): void {
  const cases = queue.length ? queue : [currentCase()].filter((c): c is ActiveCase => !!c);
  const names = cases.map((c) => shownId(c.label));
  const which = !cases.length ? '' : cases.length === 1 ? `${names[0]} ` : `${cases.length} cases (${names.slice(0, 3).join(', ')}${names.length > 3 ? '…' : ''}) `;
  $<HTMLParagraphElement>('source-summary').textContent = `Will record ${which}on ${what}, ${width}×${height}.`;
  $<HTMLParagraphElement>('preview-caption').textContent = 'This is what the video will look like, step label included.';
}

/**
 * Lists what can be recorded. On Wayland listing windows and screens opens the system's picker, so it happens only
 * with `pick`: the person pressed "Choose a window or screen…", or a remote record asked with pick. It is not
 * remembered: every other reload keeps what was chosen last and opens nothing.
 */
async function loadSources(pick = false): Promise<void> {
  const warning = $<HTMLDivElement>('access-warning');
  const access = await window.recorder.screenAccess();
  warning.hidden = access === 'granted';
  if (access !== 'granted') {
    warning.innerHTML = '';
    warning.append(document.createTextNode(
      `Screen Recording permission is "${access}", so other apps' windows are hidden. Allow it for Electron (or your terminal), then restart the app. `,
    ));
    const open = el('button', 'link', 'Open the setting');
    open.type = 'button';
    open.addEventListener('click', () => void window.recorder.openScreenSettings());
    warning.appendChild(open);
  }

  try {
    // Tabs of the browser on the debugging port come first: they can be recorded even when it runs headless.
    // On Wayland listing windows opens the system's picker, so that waits for its button ("Choose a window or screen…").
    const wayland = await window.recorder.isWayland();
    $<HTMLDivElement>('wayland-pick').hidden = !wayland;
    const [tabs, sources] = await Promise.all([window.recorder.listTabs(), wayland && !pick ? pickedSources : window.recorder.listSources()]);
    if (wayland && pick) pickedSources = sources;
    allSources = [...tabs, ...sources];
  } catch (error) {
    setStatus(`Could not list screens and windows: ${(error as Error).message}`, 'error');
    allSources = [];
  }
  renderSources();
}

function renderSources(): void {
  const filter = $<HTMLInputElement>('source-filter').value.trim().toLowerCase();
  const grid = $<HTMLDivElement>('sources');
  grid.innerHTML = '';
  const shown = allSources.filter((s) => !filter || s.name.toLowerCase().includes(filter));
  // Nothing to pick: say why, and what makes something appear.
  const empty = $<HTMLDivElement>('sources-empty');
  empty.hidden = shown.length > 0;
  if (!shown.length) {
    const port = settings?.preferences.browserPort ?? 9222;
    $<HTMLParagraphElement>('sources-empty-text').textContent = allSources.length
      ? `Nothing matches "${filter}". Clear the filter, or record a tab of a browser started like this:`
      : $<HTMLDivElement>('wayland-pick').hidden
        ? 'No window, screen or browser tab was found. To record a browser tab, start the browser like this:'
        : 'No browser tab was found. Choose a window or screen above, or start a browser like this to record its tabs:';
    $<HTMLElement>('chrome-command').textContent = `google-chrome --remote-debugging-port=${port}`;
  }
  shown
    .forEach((source) => {
      const selected = selectedSource?.id === source.id;
      const card = el('button', `source${selected ? ' selected' : ''}`);
      card.type = 'button';
      card.title = source.name;
      card.setAttribute('aria-pressed', String(selected));
      const img = el('img');
      img.src = source.thumbnail;
      img.alt = '';
      card.append(img, el('span', 'kind', { tab: 'Browser tab', window: 'Window', screen: 'Screen' }[source.kind]), el('span', 'name', source.name));
      if (selected) {
        const badge = el('span', 'selected-badge');
        badge.append(icon('check'), 'Selected');
        card.append(badge);
      }
      card.addEventListener('click', () => {
        selectedSource = source;
        renderSources();
        updateNext();
        void startPreview();
      });
      grid.appendChild(card);
    });
}

function stopPreview(): void {
  if (isRecording()) return;
  window.clearInterval(drawHandle);
  drawHandle = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  sourceVideo.srcObject = null;
  if (tabStreaming) void window.recorder.screencastStop();
  tabStreaming = false;
  tabFrame = null;
  inputRipples = [];
  inputLabel = null;
  blurRects = [];
}

let firstFrame: (() => void) | null = null;

window.recorder.onFrame(({ data, viewport }) => {
  if (!tabStreaming) return;
  tabViewport = viewport;
  const image = new Image();
  image.onload = () => {
    tabFrame = image;
    firstFrame?.();
    firstFrame = null;
  };
  image.src = `data:image/jpeg;base64,${data}`;
});

function inputText(event: InputEvent): string {
  if (event.kind === 'click') return `Click · ${event.text}`;
  if (event.kind === 'type') return `Type · ${event.text}: ${event.value ?? ''}`;
  if (event.kind === 'select') return `Choose · ${event.text}: ${event.value ?? ''}`;
  return `Key · ${event.text}`;
}

/** A click or typing in the recorded tab: drawn on the next frames, and logged under the step on screen. */
window.recorder.onInput((event) => {
  if (!tabStreaming) return;
  const now = Date.now();
  if (event.kind === 'click' && event.x !== undefined && event.y !== undefined) {
    inputRipples.push({ x: event.x, y: event.y, at: now });
    dodgeCard(event.x, event.y);
  }
  inputLabel = { text: inputText(event), until: now + INPUT_LABEL_MS };
  if (!isRecording()) return;
  const step = loggedCases[loggedCases.length - 1]?.steps.at(-1);
  if (!step) return;
  const actions = (step.actions ??= []);
  const last = actions.at(-1);
  // Typing in the same field is one action holding its final value.
  if (event.kind === 'type' && last?.kind === 'type' && last.text === event.text) {
    last.value = event.value;
    return;
  }
  actions.push({ kind: event.kind, text: event.text, ...(event.value !== undefined ? { value: event.value } : {}), atMs: elapsedMs() });
});

/** A click (viewport px) under the step card, or just around it, moves the card to the other bottom corner. */
function dodgeCard(x: number, y: number): void {
  if (!tabViewport.width || !cardRect.w) return;
  const cx = (x * canvasEl.width) / tabViewport.width;
  const cy = (y * canvasEl.height) / tabViewport.height;
  const margin = (canvasEl.height / 540) * 24;
  const under = cx > cardRect.x - margin && cx < cardRect.x + cardRect.w + margin && cy > cardRect.y - margin && cy < cardRect.y + cardRect.h + margin;
  if (under) cardCorner = (cardCorner ?? settings?.preferences.labelCorner ?? 'left') === 'left' ? 'right' : 'left';
}

/**
 * Pixelates the sensitive fields: each area (plus a margin, so a field that just moved stays covered) is shrunk to
 * blocks of about 12 px and drawn back without smoothing. Nothing of the original pixels is kept in the video.
 */
function drawBlur(width: number, height: number): void {
  if (!blurRects.length || !tabViewport.width) return;
  const sx = width / tabViewport.width;
  const sy = height / tabViewport.height;
  const margin = 6 * sx;
  const block = Math.max(8, Math.round(12 * sx));
  const bctx = blurCanvas.getContext('2d');
  if (!bctx) return;
  for (const [x, y, w, h] of blurRects) {
    const left = Math.max(0, Math.floor(x * sx - margin));
    const top = Math.max(0, Math.floor(y * sy - margin));
    const right = Math.min(width, Math.ceil((x + w) * sx + margin));
    const bottom = Math.min(height, Math.ceil((y + h) * sy + margin));
    const bw = right - left;
    const bh = bottom - top;
    if (bw < 2 || bh < 2) continue;
    blurCanvas.width = Math.max(1, Math.round(bw / block));
    blurCanvas.height = Math.max(1, Math.round(bh / block));
    bctx.imageSmoothingEnabled = true;
    bctx.drawImage(canvasEl, left, top, bw, bh, 0, 0, blurCanvas.width, blurCanvas.height);
    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(blurCanvas, 0, 0, blurCanvas.width, blurCanvas.height, left, top, bw, bh);
    ctx.restore();
  }
}

window.recorder.onBlurRects((rects) => {
  if (tabStreaming) blurRects = rects;
});

/** Ripples where the tab was clicked (under the banner). */
function drawRipples(width: number, height: number): void {
  const now = Date.now();
  inputRipples = inputRipples.filter((r) => now - r.at < RIPPLE_MS);
  if (!inputRipples.length || !tabViewport.width) return;
  const scale = Math.max(0.6, width / 1280);
  for (const ripple of inputRipples) {
    const t = (now - ripple.at) / RIPPLE_MS;
    const x = (ripple.x * width) / tabViewport.width;
    const y = (ripple.y * height) / tabViewport.height;
    ctx.beginPath();
    ctx.arc(x, y, (10 + 26 * t) * scale, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 59, 48, ${0.22 * (1 - t)})`;
    ctx.fill();
    ctx.lineWidth = 3 * scale;
    ctx.strokeStyle = `rgba(255, 59, 48, ${1 - t})`;
    ctx.stroke();
    if (t < 0.5) {
      ctx.beginPath();
      ctx.arc(x, y, 5 * scale, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 59, 48, 0.9)';
      ctx.fill();
    }
  }
}

/** Streams a browser tab's frames (screencast.ts) and sizes the video to the first one. */
async function startTabPreview(source: CaptureSource): Promise<void> {
  tabStreaming = true;
  const arrived = new Promise<boolean>((resolve) => {
    firstFrame = () => resolve(true);
    window.setTimeout(() => resolve(false), 5000);
  });
  const result = await window.recorder.screencastStart(source.id.replace(/^tab:/, ''));
  if (!result.ok || !(await arrived)) {
    tabStreaming = false;
    firstFrame = null;
    setStatus(`Could not record the tab "${source.name}": ${result.ok ? 'no frame from the browser within 5 s' : result.error}`, 'error');
    return;
  }
  const frame = tabFrame as HTMLImageElement;
  // Even sizes: H.264 needs them.
  canvasEl.width = frame.naturalWidth - (frame.naturalWidth % 2);
  canvasEl.height = frame.naturalHeight - (frame.naturalHeight % 2);
  drawHandle = window.setInterval(drawFrame, 1000 / CAPTURE_FPS);
  showRecordSummary(`the browser tab "${source.name}"`, canvasEl.width, canvasEl.height);
  setStatus(`Will record the browser tab "${source.name}".`, 'ok');
}

/** How long a window may take to show its first picture before Rasto says it gets none. */
const PICTURE_TIMEOUT_MS = 4000;

/**
 * Why a window gives no picture. On Linux under Wayland the screen-share stream can deliver nothing at all (the frames
 * can't be read, e.g. "Error creating EGLImage" in the log): then a browser tab can still be recorded directly.
 */
function noPicture(name: string): string {
  const linux = navigator.userAgent.includes('Linux');
  return `No picture is coming from "${name}", so nothing would be recorded.`
    + (linux ? ' On Linux with Wayland, screen sharing can fail like this: record the browser tab instead (a Chrome started with --remote-debugging-port; see docs/browser.md at github.com/Nozeren/rasto).' : ' Pick it again, or another window.');
}

/** Resolves true as soon as the window shows a picture, false after `ms` without one. */
async function pictureArrives(ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (!sourceHasPicture && Date.now() < until) await new Promise((resolve) => window.setTimeout(resolve, 100));
  return sourceHasPicture;
}

/** Captures the selected source and draws it with the banner, so the preview is exactly the video. */
async function startPreview(): Promise<void> {
  if (!selectedSource) return;
  stopPreview();
  if (selectedSource.kind === 'tab') {
    await startTabPreview(selectedSource);
    return;
  }
  sourceHasPicture = false;
  const constraints = {
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: selectedSource.id, maxFrameRate: CAPTURE_FPS } },
  } as unknown as MediaStreamConstraints;

  try {
    stream = await navigator.mediaDevices.getUserMedia(constraints);
    const lostName = selectedSource.name;
    // Fires when the source goes away, not when stopPreview stops the track.
    stream.getVideoTracks()[0].addEventListener('ended', () => recordingLost(`"${lostName}" is no longer available: it was closed, or sharing stopped.`));
  } catch (error) {
    setStatus(`Could not capture "${selectedSource.name}": ${(error as Error).message}`, 'error');
    return;
  }
  sourceVideo.srcObject = stream;
  await sourceVideo.play();
  const { width = 1920, height = 1080 } = stream.getVideoTracks()[0].getSettings();
  canvasEl.width = width;
  canvasEl.height = height;
  drawHandle = window.setInterval(drawFrame, 1000 / CAPTURE_FPS);
  showRecordSummary(`"${selectedSource.name}"`, width, height);
  setStatus(`Will record "${selectedSource.name}".`, 'ok');
  const source = selectedSource;
  if (!(await pictureArrives(PICTURE_TIMEOUT_MS)) && selectedSource === source && stream) {
    $<HTMLParagraphElement>('preview-caption').textContent = 'No picture from this window.';
    setStatus(noPicture(source.name), 'error');
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// ③ Save to

/** What the video will hide, said where the choice is made: blurring has limits a tester should know before recording. */
function blurSummary(): string {
  if (!selectedSource) return '';
  if (selectedSource.kind !== 'tab') return 'Sensitive fields are not blurred in window and screen recordings. Use test data, or record a browser tab.';
  if (!settings?.preferences.blurSensitive) return 'Blurring sensitive fields is off (Settings, Privacy).';
  return 'Blurs the sensitive fields Rasto recognises on this page, not inside embedded frames. Check the video before sharing it.';
}

async function enterSave(): Promise<void> {
  applyOutputPreview(await window.recorder.previewOutput());
  fillDatalist('recent-subjects', settings?.recent.subjects ?? []);
  fillDatalist('recent-configs', settings?.recent.configs ?? []);

  const cases = $<HTMLOListElement>('summary-cases');
  cases.innerHTML = '';
  queue.forEach((c) => cases.appendChild(el('li', '', `${shownId(c.label)}: ${c.title}`)));
  $<HTMLDivElement>('summary-source').textContent = selectedSource ? `${{ tab: 'Browser tab', window: 'Window', screen: 'Screen' }[selectedSource.kind]}: ${selectedSource.name}` : 'Nothing picked yet';
  renderRunState();
  $<HTMLDivElement>('summary-blur').textContent = blurSummary();

  // The hotkeys: what they all start with is said once ("Ctrl + Alt +"), then one key per action in a compact grid.
  const keys = $<HTMLDivElement>('summary-keys');
  const prefix = $<HTMLDivElement>('summary-keys-prefix');
  keys.innerHTML = '';
  prefix.innerHTML = '';
  if (settings) {
    const hotkeys = settings.hotkeys;
    const guide = queue.some((c) => c.guide);
    // A guide ends with Done (the Pass hotkey) and has no Fail or Blocked.
    const actions = (Object.keys(HOTKEY_LABELS) as HotkeyAction[]).filter((action) => !(guide && (action === 'fail' || action === 'blocked')));
    const parts = actions.map((action) => acceleratorParts(hotkeys[action]));
    const set = parts.filter((p) => p.length);
    const lead = set.length ? set[0].slice(0, -1) : [];
    const shared = lead.length > 0 && set.every((p) => p.length === lead.length + 1 && lead.every((k, i) => p[i] === k));
    if (shared) {
      prefix.append('Hold ', ...lead.flatMap((k, i) => (i ? [' + ', el('kbd', '', k)] : [el('kbd', '', k)])), ' and press:');
    }
    prefix.hidden = !shared;
    actions.forEach((action, i) => {
      const row = el('div', 'key-row');
      const key = el('span', 'key');
      const caps = shared ? parts[i].slice(-1) : parts[i];
      if (caps.length) key.append(...caps.map((k) => el('kbd', '', k)));
      else key.append(el('span', 'dim', 'not set'));
      row.append(key, el('span', 'what', guide && action === 'pass' ? 'Guide done' : HOTKEY_LABELS[action]));
      keys.append(row);
    });
  }
}

function renderRunState(): void {
  const run = $<HTMLInputElement>('out-run').value.trim();
  const state = $<HTMLSpanElement>('out-run-state');
  const guide = queue.some((c) => c.guide);
  const id = /^R?\d+$/i.test(run) ? `R${run.replace(/^R/i, '')}` : run;
  // With a run, posting is a choice the person can see and turn off here, on by default.
  const post = $<HTMLInputElement>('out-post');
  $<HTMLLabelElement>('out-post-row').hidden = !run || guide;
  $<HTMLSpanElement>('out-post-label').textContent = `Post results to TestRail run ${id}`;
  state.textContent = guide
    ? 'A guide has no result to post.'
    : !run
      ? 'Optional. Without a run nothing is posted to TestRail.'
      : post.checked
        ? 'Each case\'s result is posted when the recording is saved, with its clip and logs.'
        : 'Nothing is posted. You can still post from the last screen.';
}

function fillDatalist(id: string, values: string[]): void {
  const list = $<HTMLDataListElement>(id);
  list.innerHTML = '';
  values.forEach((v) => {
    const option = el('option');
    option.value = v;
    list.appendChild(option);
  });
}

function caseToken(c: ActiveCase): string {
  return (c.row ? `${c.id}.${c.row.toLowerCase()}` : c.id).replace(/[^\w.@-]/g, '-');
}

function applyOutputPreview(preview: OutputPreview): void {
  $<HTMLInputElement>('out-subject').value = preview.output.subject;
  $<HTMLInputElement>('out-config').value = preview.output.config;
  $<HTMLElement>('out-root').textContent = preview.output.root;
  $<HTMLElement>('settings-root').textContent = preview.output.root;
  const number = String(preview.seq).padStart(2, '0');
  const guide = queue.find((c) => c.guide);
  const preview_ = $<HTMLElement>('file-preview');
  // The folder on its own line, so the file name (with the part the result fills in) is never cut off.
  $<HTMLDivElement>('file-preview-folder').textContent = `${preview.folder}/`;
  preview_.textContent = '';
  $<HTMLDivElement>('file-preview-help').hidden = true;
  if (!guide) {
    const cases = queue.map(caseToken).join('-');
    preview_.append(`${number}_`, cases || el('span', 'slot', 'cases'), '_', el('span', 'slot', 'result'), '.mp4');
    $<HTMLDivElement>('file-preview-help').hidden = false;
    return;
  }
  // A guide's name comes from main (output.ts), so the preview is exactly the name the file will get.
  void window.recorder.guideFileToken(guide.title).then((token) => (preview_.textContent = `${number}_${token}.mp4`));
}

async function saveOutput(): Promise<void> {
  applyOutputPreview(await window.recorder.setOutput({
    subject: $<HTMLInputElement>('out-subject').value,
    config: $<HTMLInputElement>('out-config').value,
  }));
}

async function changeRoot(): Promise<void> {
  const root = await window.recorder.chooseOutputRoot();
  if (root) applyOutputPreview(await window.recorder.setOutput({ root }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Banner + compositing

function fitText(text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) cut = cut.slice(0, -1);
  return `${cut}…`;
}

/**
 * Splits the text into lines no wider than maxWidth in the current font, breaking words that are too long on their own
 * (a URL, a path); past maxLines, the last line ends with an ellipsis.
 */
function wrapText(text: string, maxWidth: number, maxLines: number): string[] {
  const lines: string[] = [];
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines[lines.length - 1];
    if (last !== undefined && ctx.measureText(`${last} ${word}`).width <= maxWidth) {
      lines[lines.length - 1] = `${last} ${word}`;
      continue;
    }
    let rest = word;
    while (ctx.measureText(rest).width > maxWidth) {
      let cut = rest.length - 1;
      while (cut > 1 && ctx.measureText(rest.slice(0, cut)).width > maxWidth) cut -= 1;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    lines.push(rest);
  }
  if (lines.length <= maxLines) return lines;
  return [...lines.slice(0, maxLines - 1), fitText(`${lines.slice(maxLines - 1).join(' ')}`, maxWidth)];
}

/** The card for a step that starts a part ("Part 2 of 3" + its heading), or null. */
function partCard(c: ActiveCase, index: number): Pick<GuideCard, 'kicker' | 'title'> | null {
  const step = c.steps[index];
  if (!step?.part || c.steps[index - 1]?.partNumber === step.partNumber) return null;
  return { kicker: `Part ${step.partNumber} of ${step.partCount}`, title: step.part };
}

/** The guide card on screen now, if any. Cards run on recorded time, so a pause holds them. */
function currentCard(): GuideCard | null {
  const now = elapsedMs();
  return cards.find((card) => card.from <= now && now < card.until) ?? null;
}

/**
 * Shows the cards one after another, CARD_MS each. They replace any card still on screen, so a part card is never shown
 * late, under the steps of the part it introduces.
 */
function showCards(next: Pick<GuideCard, 'kicker' | 'title'>[]): void {
  let from = elapsedMs();
  cards = next.map((card) => {
    const shown = { ...card, from, until: from + CARD_MS };
    from += CARD_MS;
    return shown;
  });
  pushHud();
}

/** A guide's card over the whole frame (dimmed): a small kicker ("Guide", "Part 1 of 2") and the title, wrapped. */
function drawCard(width: number, height: number, card: GuideCard): void {
  ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
  ctx.fillRect(0, 0, width, height);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const titleFont = Math.round(Math.min(width, height) * 0.05);
  const kickerFont = Math.round(titleFont * 0.45);
  ctx.font = `700 ${titleFont}px ${BANNER_FONT}`;
  const lines = wrapText(card.title, width * 0.8, CARD_LINES);
  const top = height / 2 - ((lines.length - 1) * titleFont * 1.3) / 2;

  ctx.font = `700 ${kickerFont}px ${BANNER_FONT}`;
  ctx.fillStyle = GUIDE_BADGE_COLOR;
  ctx.fillText(card.kicker.toUpperCase(), width / 2, top - titleFont * 1.2);

  ctx.font = `700 ${titleFont}px ${BANNER_FONT}`;
  ctx.fillStyle = '#ffffff';
  lines.forEach((line, n) => ctx.fillText(line, width / 2, top + n * titleFont * 1.3));
  ctx.textAlign = 'left';
}

/** A guide's banner: the step number in a badge, the step, and "4/8 · Title" muted on the right. */
function drawGuideBanner(c: ActiveCase, index: number, y: number, width: number, barHeight: number): void {
  const step = c.steps[index];
  const pad = Math.round(barHeight * 0.35);
  const font = Math.round(barHeight * 0.42);
  const mid = y + barHeight / 2;
  const radius = Math.round(barHeight * 0.32);

  ctx.fillStyle = BANNER_BACKGROUND;
  ctx.fillRect(0, y, width, barHeight);

  ctx.fillStyle = GUIDE_BADGE_COLOR;
  ctx.beginPath();
  ctx.arc(pad + radius, mid, radius, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `700 ${Math.round(radius * 1.1)}px ${BANNER_FONT}`;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.fillText(String(index + 1), pad + radius, mid);
  ctx.textAlign = 'left';

  ctx.font = `500 ${font}px ${BANNER_FONT}`;
  const where = step.part ? `Part ${step.partNumber} · ${index + 1}/${c.steps.length}` : `${index + 1}/${c.steps.length} · ${c.title}`;
  const info = fitText(where, width * 0.3);
  const infoWidth = ctx.measureText(info).width;
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(info, width - pad - infoWidth, mid);

  const x = pad + radius * 2 + pad;
  ctx.font = `600 ${font}px ${BANNER_FONT}`;
  ctx.fillStyle = '#f8fafc';
  ctx.fillText(fitText(step.text, width - x - infoWidth - 3 * pad), x, mid);
}

function drawBanner(width: number, height: number): void {
  // Before recording, the preview shows the first step of the first queued case.
  const c = activeCase ?? queue[0] ?? currentCase();
  const index = activeCase ? stepIndex : 0;
  const step = c?.steps[index];
  if (!c || !step) return;

  const barHeight = Math.max(36, Math.round(height * 0.055));
  const y = height - barHeight;
  const pad = Math.round(barHeight * 0.35);
  const font = Math.round(barHeight * 0.42);
  const mid = y + barHeight / 2;
  ctx.textBaseline = 'middle';

  const card = currentCard();
  if (card) {
    drawCard(width, height, card);
    return;
  }

  if (c.guide && !(flash && Date.now() < flash.until)) {
    drawGuideBanner(c, index, y, width, barHeight);
    return;
  }
  drawStepCard(width, height, c, index);
}

/** A note, as a yellow chip just above the step card, in the same corner. */
function drawNoteChip(text: string, cardX: number, cardY: number, cardWidth: number, corner: 'left' | 'right', width: number, s: number, size: number): void {
  const font = Math.round(size * 1.15);
  const pad = 8 * s;
  const height = font * 1.9;
  ctx.font = `600 ${font}px ${BANNER_FONT}`;
  const shown = fitText(`Note · ${text}`, width * 0.46 - 2 * pad);
  const chipWidth = Math.min(width * 0.46, ctx.measureText(shown).width + 2 * pad);
  const x = corner === 'left' ? cardX : cardX + cardWidth - chipWidth;
  const y = cardY - 6 * s - height;
  ctx.fillStyle = '#fde68a';
  ctx.beginPath();
  ctx.roundRect(x, y, chipWidth, height, 8 * s);
  ctx.fill();
  ctx.fillStyle = '#422006';
  ctx.fillText(shown, x + pad, y + height / 2);
}

const CARD_MONO = 'ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace';

/** "2/3", or "Background 1/2" for a Background step. */
function shortPosition(c: ActiveCase, index: number): string {
  const { section, position, total } = stepPosition(c, index);
  return section === 'Step' ? `${position}/${total}` : `${section} ${position}/${total}`;
}

/**
 * The step card, in a bottom corner. Two lines: the case, its progress (one segment per step), the step number and the
 * last click or typing; then the step itself, big. On a result the card takes the result's colour and keeps the step it
 * happened on. Sized from the video's height (designed at 540 px), so it reads the same on any recording.
 */
function drawStepCard(width: number, height: number, c: ActiveCase, index: number): void {
  const s = height / 540;
  const pad = 12 * s;
  const margin = 16 * s;
  const small = Math.round(11 * s);
  let big = Math.round(18 * s);
  const gap = 5 * s;
  const maxWidth = width * 0.46;
  const result = flash && Date.now() < flash.until && flash.result ? flash : null;
  const step = result?.step ?? c.steps[index];
  const now = Date.now();
  const action = !result && tabStreaming && inputLabel && now < inputLabel.until ? inputLabel.text : '';

  // Line 1, measured first: [case] [progress | RESULT badge] [2/3 | at 3/3] [last action | next / end of run]
  ctx.textBaseline = 'middle';
  ctx.font = `700 ${small}px ${CARD_MONO}`;
  const label = result?.label ?? c.label;
  const labelWidth = ctx.measureText(label).width;
  const segmentsWidth = 64 * s;
  ctx.font = `800 ${small}px ${BANNER_FONT}`;
  const badgeText = result ? RESULT_STYLE[result.result as CaseResult].label : '';
  const badgeWidth = result ? ctx.measureText(badgeText).width + 10 * s : 0;
  ctx.font = `600 ${small}px ${BANNER_FONT}`;
  const position = result ? `at ${result.at}` : shortPosition(c, index);
  const positionWidth = ctx.measureText(position).width;
  const extra = result ? result.trailer ?? '' : action;
  const fixed = labelWidth + (result ? badgeWidth : segmentsWidth) + positionWidth + 3 * 8 * s;

  // Under it: the step, on two lines before anything is cut (a step is a sentence, not a title).
  // A step too long for two lines is set a size smaller before it is cut.
  const stepText = `${step.keyword} ${step.text}`.trim();
  ctx.font = `700 ${big}px ${BANNER_FONT}`;
  if (wrapText(stepText, maxWidth - 2 * pad - 2 * s, 3).length > 2) big = Math.round(15 * s);
  ctx.font = `700 ${big}px ${BANNER_FONT}`;
  const keywordWidth = step.keyword ? ctx.measureText(`${step.keyword} `).width : 0;
  const stepLines = wrapText(stepText, maxWidth - 2 * pad - 2 * s, 2);
  const fullTextWidth = Math.max(...stepLines.map((line) => ctx.measureText(line).width)) - keywordWidth;
  ctx.font = `400 ${small}px ${BANNER_FONT}`;
  const extraWidth = extra ? Math.min(ctx.measureText(extra).width + 10 * s + (result ? 0 : 14 * s), maxWidth) : 0;

  // A little slack: sized to exactly the text, rounding could make the text "not fit" and get cut.
  const cardWidth = Math.min(maxWidth, Math.ceil(Math.max(fixed + extraWidth, keywordWidth + fullTextWidth) + 2 * pad + 2 * s));
  const cardHeight = 2 * pad + small * 1.3 + gap + big * 1.25 * stepLines.length;
  const corner = cardCorner ?? settings?.preferences.labelCorner ?? 'left';
  const x0 = corner === 'left' ? margin : width - cardWidth - margin;
  const y0 = height - margin - cardHeight;
  cardRect = { x: x0, y: y0, w: cardWidth, h: cardHeight };

  ctx.fillStyle = result ? CARD_RESULT_COLORS[result.result as CaseResult] : 'rgba(15, 23, 42, 0.92)';
  ctx.beginPath();
  ctx.roundRect(x0, y0, cardWidth, cardHeight, 10 * s);
  ctx.fill();
  // A light edge, so the card stands out on a dark page as it does on a light one.
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
  ctx.lineWidth = Math.max(1, s);
  ctx.stroke();

  const mid1 = y0 + pad + (small * 1.3) / 2;
  let x = x0 + pad;
  ctx.font = `700 ${small}px ${CARD_MONO}`;
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, x, mid1);
  x += labelWidth + 8 * s;

  if (result) {
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.roundRect(x, mid1 - small * 0.75, badgeWidth, small * 1.5, 4 * s);
    ctx.fill();
    ctx.font = `800 ${small}px ${BANNER_FONT}`;
    ctx.fillStyle = CARD_RESULT_COLORS[result.result as CaseResult];
    ctx.fillText(badgeText, x + 5 * s, mid1);
    x += badgeWidth + 8 * s;
  } else {
    // One segment per step (done, now, next); a long case gets one bar that fills up.
    const count = c.steps.length;
    const h = 3 * s;
    if (count <= 16) {
      const each = (segmentsWidth - (count - 1) * 3 * s) / count;
      for (let i = 0; i < count; i++) {
        ctx.fillStyle = i < index ? '#64748b' : i === index ? '#ffffff' : '#334155';
        ctx.beginPath();
        ctx.roundRect(x + i * (each + 3 * s), mid1 - h / 2, each, h, h / 2);
        ctx.fill();
      }
    } else {
      ctx.fillStyle = '#334155';
      ctx.beginPath();
      ctx.roundRect(x, mid1 - h / 2, segmentsWidth, h, h / 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.roundRect(x, mid1 - h / 2, (segmentsWidth * (index + 1)) / count, h, h / 2);
      ctx.fill();
    }
    x += segmentsWidth + 8 * s;
  }

  ctx.font = `600 ${small}px ${BANNER_FONT}`;
  ctx.fillStyle = result ? '#fee2e2' : '#cbd5e1';
  ctx.fillText(position, x, mid1);
  x += positionWidth + 10 * s;

  if (extra) {
    ctx.font = `${result ? 400 : 500} ${small}px ${BANNER_FONT}`;
    ctx.fillStyle = result ? '#fee2e2' : '#fca5a5';
    if (!result) {
      // A small pointer before the last click or typing.
      ctx.beginPath();
      ctx.moveTo(x, mid1 - 5 * s);
      ctx.lineTo(x + 7 * s, mid1 + 1 * s);
      ctx.lineTo(x + 3.5 * s, mid1 + 1.5 * s);
      ctx.lineTo(x + 2 * s, mid1 + 5 * s);
      ctx.closePath();
      ctx.fill();
      x += 12 * s;
    }
    ctx.fillText(fitText(extra, x0 + cardWidth - pad - x), x, mid1);
  }

  if (!result && noteShown && now < noteShown.until) drawNoteChip(noteShown.text, x0, y0, cardWidth, corner, width, s, small);

  const mid2 = y0 + pad + small * 1.3 + gap + (big * 1.25) / 2;
  x = x0 + pad;
  ctx.font = `700 ${big}px ${BANNER_FONT}`;
  ctx.fillStyle = result ? 'rgba(255, 255, 255, 0.8)' : BANNER_KEYWORD_COLORS[step.keyword] ?? '#e2e8f0';
  ctx.fillText(step.keyword, x, mid2);
  x += keywordWidth;
  ctx.fillStyle = '#ffffff';
  // The first line starts with the keyword, drawn above in its colour.
  const firstLine = step.keyword ? stepLines[0].slice(step.keyword.length).trimStart() : stepLines[0];
  ctx.fillText(firstLine, x, mid2);
  if (stepLines[1]) ctx.fillText(stepLines[1], x0 + pad, mid2 + big * 1.25);
}

function drawFrame(): void {
  if (tabStreaming) {
    if (!tabFrame) return;
    ctx.drawImage(tabFrame, 0, 0, canvasEl.width, canvasEl.height);
    drawBlur(canvasEl.width, canvasEl.height);
    drawRipples(canvasEl.width, canvasEl.height);
  } else {
    if (sourceVideo.readyState < 2) return;
    sourceHasPicture = true;
    ctx.drawImage(sourceVideo, 0, 0, canvasEl.width, canvasEl.height);
  }
  drawBanner(canvasEl.width, canvasEl.height);
}

// ---------------------------------------------------------------------------------------------------------------------
// Recording

function renderRecording(): void {
  if (!activeCase) return;
  const step = activeCase.steps[stepIndex];
  const { section, position, total } = stepPosition(activeCase, stepIndex);
  $<HTMLSpanElement>('rec-case').textContent = shownId(activeCase.label);
  // A guide is one thing recorded on its own: "Case 1 of 1" says nothing there.
  $<HTMLSpanElement>('rec-progress').textContent = activeCase.guide ? '' : `Case ${runIndex + 1} of ${runCases.length}`;
  $<HTMLDivElement>('rec-position').textContent = `${section} ${position}/${total}`;
  const kw = $<HTMLSpanElement>('rec-keyword');
  kw.textContent = step?.keyword ?? '';
  kw.className = `kw kw-${step?.keyword ?? ''}`;
  $<HTMLSpanElement>('rec-text').textContent = step?.text ?? '';

  const list = $<HTMLDivElement>('rec-steps');
  const refocus = list.contains(document.activeElement);
  list.innerHTML = '';
  let lastGroup = '';
  activeCase.steps.forEach((s, i) => {
    const group = s.background ? 'Background' : activeCase?.guide ? 'Guide' : 'Scenario';
    if (group !== lastGroup) {
      list.appendChild(el('div', 'step-group', group));
      lastGroup = group;
    }
    list.appendChild(recStepLine(s, i));
  });
  list.querySelector('.current')?.scrollIntoView({ block: 'nearest' });
  if (refocus) list.querySelector<HTMLElement>('.current')?.focus();

  $<HTMLSpanElement>('res-pass-label').textContent = activeCase.guide ? 'Done' : 'Pass';
  $<HTMLButtonElement>('res-fail').hidden = activeCase.guide;
  $<HTMLButtonElement>('res-blocked').hidden = activeCase.guide;

  $<HTMLButtonElement>('step-prev').disabled = stepIndex === 0;
  $<HTMLButtonElement>('step-next').disabled = stepIndex >= activeCase.steps.length - 1;
  $<HTMLButtonElement>('pause').hidden = apiRun;
  $<HTMLElement>('rec-calls-box').hidden = !apiRun;
  renderRecordingState();
  if (apiRun) renderApiCalls();
}

/**
 * A step in the recording view's list: its mark (done, current, to come), at most two lines of text (all of it on
 * hover). The list is one Tab stop: the current step takes the focus, the arrow keys move through the steps.
 */
function recStepLine(step: Step, index: number): HTMLDivElement {
  const current = index === stepIndex;
  const done = index < stepIndex;
  const line = el('div', `step-line${current ? ' current' : done ? ' done' : ''}`);
  const mark = el('span', 'mark');
  mark.append(icon(done ? 'check' : current ? 'next' : 'dash'));
  const text = el('span', 'text');
  if (step.keyword) text.append(el('span', `kw kw-${step.keyword}`, step.keyword), ' ');
  text.append(step.text);
  line.append(mark, text);
  line.title = `${step.keyword} ${step.text}`.trim();
  line.setAttribute('role', 'option');
  line.setAttribute('aria-selected', String(current));
  line.setAttribute('aria-label', `${done ? 'Done: ' : current ? 'Current step: ' : ''}${line.title}`);
  line.tabIndex = current ? 0 : -1;
  line.addEventListener('click', () => goToStep(index));
  line.addEventListener('keydown', (event) => {
    const to = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1 : -1;
    if (to < 0) return;
    event.preventDefault();
    goToStep(to);
  });
  return line;
}

/**
 * What the recording view says about the run: the state chip (a mark and a word), what is being recorded, and the
 * buttons that follow from it. Paused takes the result buttons away, as the HUD does: a result needs a running recording.
 */
function renderRecordingState(): void {
  const state = apiRun ? 'api' : countdownUntil ? 'starting' : paused ? 'paused' : 'recording';
  const words = { api: 'API recording', starting: 'Starting', paused: 'Paused', recording: 'Recording' }[state];
  const marks = { api: 'api', starting: 'clock', paused: 'pause', recording: 'record' }[state];
  $<HTMLDivElement>('recording').dataset.state = state;
  $<HTMLSpanElement>('rec-state').dataset.state = state;
  $<HTMLSpanElement>('rec-state-text').textContent = words;
  $<HTMLElement>('rec-state-icon').setAttribute('href', `#i-${marks}`);
  $<HTMLDivElement>('rec-paused').hidden = state !== 'paused';

  const source = $<HTMLSpanElement>('rec-source');
  source.textContent = '';
  if (apiRun) source.append('No video: the calls of each step are the evidence');
  else if (selectedSource) source.append(`${{ tab: 'Browser tab', window: 'Window', screen: 'Screen' }[selectedSource.kind]}: `, el('b', '', selectedSource.name));
  source.title = source.textContent ?? '';

  for (const id of ['res-pass', 'res-fail', 'res-blocked']) {
    const button = $<HTMLButtonElement>(id);
    button.disabled = paused;
    button.title = paused ? 'Resume the recording first' : '';
  }
  $<HTMLSpanElement>('pause-label').textContent = paused ? 'Resume' : 'Pause';
  $<HTMLElement>('pause-icon').setAttribute('href', `#i-${paused ? 'play' : 'pause'}`);
}

/** A live call: no response, or a status not expected (with `expect`, not in it; without, 4xx / 5xx). A logged one: its flag. */
function callFailed(call: { status: number; error?: string; expect?: number[]; failed?: true }): boolean {
  if ('ms' in call) return !!call.failed;
  if (call.status === 0 || call.error) return true;
  return call.expect?.length ? !call.expect.includes(call.status) : call.status >= 400;
}

/** A call's row in the recording view: method, status (a mark and the code), address, time; then what was expected, the error, and for an earlier step's call where it was made. */
function callRow(call: ApiCall, where = ''): HTMLLIElement {
  const failed = callFailed(call);
  const li = el('li', failed ? 'failed' : '');
  const code = call.status ? String(call.status) : 'no response';
  const status = el('span', 'status');
  status.append(icon(failed ? 'x' : 'check'), code);
  const url = el('span', 'url', call.url);
  url.title = call.url;
  li.append(el('span', 'method', call.method), status, url, el('span', 'ms', `${call.timeMs} ms`));
  if (call.expect?.length) li.append(el('span', 'expect', expectedNote(call, failed)));
  if (call.error) li.append(el('span', 'error', call.error));
  if (where) li.append(el('span', 'where', where));
  li.setAttribute('aria-label', `${call.method} ${call.url}: ${failed ? 'failed, ' : ''}${code}${call.expect?.length ? `, ${expectedNote(call, failed)}` : ''}${call.error ? ` (${call.error})` : ''}, ${call.timeMs} milliseconds${where ? `, ${where}` : ''}`);
  return li;
}

/** "expected 404, as answered" / "expected 200, not what was answered" for a call made with `expect`, else ''. */
function expectedNote(call: { expect?: number[] }, failed: boolean): string {
  return call.expect?.length ? `expected ${call.expect.join(' or ')}, ${failed ? 'not what was answered' : 'as answered'}` : '';
}

/**
 * The calls of the step being run (this visit of it), newest last, and the recording's count. A call that failed in an
 * earlier step stays in the list, above them, with the step it was made in: a step change must not hide a failure.
 */
function renderApiCalls(): void {
  const step = loggedCases[loggedCases.length - 1]?.steps.at(-1);
  const calls = step?.exchanges ?? [];
  const list = $<HTMLOListElement>('rec-calls');
  list.textContent = '';
  const earlier: HTMLLIElement[] = [];
  for (const logged of loggedCases) {
    for (const s of logged.steps) {
      if (s === step) continue;
      for (const call of s.exchanges ?? []) {
        if (callFailed(call)) earlier.push(callRow(call, `in ${logged.id}, ${s.section} ${s.position}/${s.total}: ${`${s.keyword} ${s.text}`.trim()}`));
      }
    }
  }
  if (earlier.length) list.append(el('li', 'group', `Failed in earlier steps (${earlier.length})`), ...earlier, el('li', 'group', 'This step'));
  list.append(...calls.map((call) => callRow(call)));
  list.lastElementChild?.scrollIntoView({ block: 'nearest' });
  $<HTMLDivElement>('rec-calls-empty').hidden = calls.length > 0;
  const all = loggedCases.flatMap((c) => c.steps.flatMap((s) => s.exchanges ?? []));
  const failed = all.filter(callFailed).length;
  const total = $<HTMLSpanElement>('rec-calls-total');
  total.textContent = `${plural(all.length, 'call')} in this recording${failed ? `, ${failed} failed` : ''}`;
  total.classList.toggle('bad', failed > 0);
}

/**
 * An exchange main performed (rasto_request) or was sent (rasto_exchange), filed under the step being run: the place
 * main keeps it at for the .har. Refused when no API recording runs.
 */
function addExchange(args: Record<string, unknown>): Record<string, unknown> {
  if (!apiRun || !activeCase || finishing) return { ok: false, error: 'No API recording is running' };
  const timeMs = Math.max(0, Number(args.timeMs) || 0);
  // When it was sent, in recording time: from its start time, else from how long the response took.
  const wall = Date.parse(String(args.startedAt ?? ''));
  const sentMs = Math.max(0, elapsedMs() - (Number.isFinite(wall) ? Math.max(0, Date.now() - wall) : timeMs));
  // Filed under the step that was current when it was sent (a slow call answered after `next` stays where it began).
  let current: LoggedCase | undefined;
  let step: LoggedStep | undefined;
  for (let c = loggedCases.length - 1; c >= 0 && !step; c -= 1) {
    for (let s = loggedCases[c].steps.length - 1; s >= 0; s -= 1) {
      if (loggedCases[c].steps[s].atMs <= sentMs || (c === 0 && s === 0)) {
        current = loggedCases[c];
        step = loggedCases[c].steps[s];
        break;
      }
    }
  }
  if (!current || !step) return { ok: false, error: 'No step yet' };
  const atMs = Math.max(step.atMs, sentMs);
  const expect = Array.isArray(args.expect) ? { expect: (args.expect as unknown[]).map(Number) } : {};
  const call: ApiCall = { index: apiCallCount++, atMs, method: String(args.method), url: String(args.url), status: Number(args.status) || 0, timeMs, ...(args.error ? { error: String(args.error) } : {}), ...expect };
  (step.exchanges ??= []).push(call);
  renderApiCalls();
  if (callFailed(call)) announce(`Call failed: ${call.method} ${call.status || 'no response'}`);
  return {
    ok: true,
    index: call.index,
    atMs,
    case: current.row ? `${current.id} · ${current.row}` : current.id,
    step: `${step.section} ${step.position}/${step.total}: ${`${step.keyword} ${step.text}`.trim()}`,
  };
}

/** The HUD's flash: a result, or the guide card on screen ("Part 1 of 2: Check that the columns exist"). */
function hudFlash(): { text: string; color: string; until: number } | null {
  const card = currentCard();
  hudCardTitle = card?.title ?? null;
  // The HUD counts in wall-clock time; the card's end in recorded time is converted for it.
  if (card) return { text: `${card.kicker}: ${card.title}`, color: HUD_FLASH_COLORS.guide, until: Date.now() + card.until - elapsedMs() };
  return flash && flash.result ? { ...flash, color: HUD_FLASH_COLORS[flash.result] } : flash;
}

/** Sends what the floating HUD needs to show; called on every change while recording. */
function pushHud(): void {
  if (!activeCase) return;
  const step = activeCase.steps[stepIndex];
  const { section, position, total } = stepPosition(activeCase, stepIndex);
  window.recorder.hudState({
    guide: activeCase.guide,
    label: activeCase.guide ? activeCase.title : activeCase.label,
    section,
    position,
    total,
    keyword: step?.keyword ?? '',
    text: step?.text ?? '',
    caseIndex: runIndex,
    caseCount: runCases.length,
    paused,
    activeMs,
    segmentStart,
    flash: hudFlash(),
    canPrevious: stepIndex > 0,
    canNext: stepIndex < activeCase.steps.length - 1,
    finishing,
    countdownUntil,
    keys: settings ? Object.fromEntries((Object.keys(HOTKEY_LABELS) as HotkeyAction[]).map((a) => [a, acceleratorParts(settings?.hotkeys[a] ?? '')])) as Record<HotkeyAction, string[]> : undefined,
  });
}

function goToStep(index: number): void {
  if (!activeCase || countdownUntil) return;
  const target = Math.max(0, Math.min(activeCase.steps.length - 1, index));
  if (target === stepIndex) return;
  const forward = target > stepIndex;
  stepIndex = target;
  const card = forward && isRecording() && activeCase.guide ? partCard(activeCase, target) : null;
  const partNumber = activeCase.steps[target].partNumber;
  if (card && partNumber && !shownParts.has(partNumber)) {
    shownParts.add(partNumber);
    showCards([card]);
  }
  renderRecording();
  drawFrame();
  if (isRecording()) {
    logStep();
    // The calls shown are those of the step just logged; an earlier step's failed calls stay, under their own heading.
    if (apiRun) renderApiCalls();
    pushHud();
  }
}

function startCaseLog(): void {
  if (!activeCase) return;
  loggedCases.push({ id: activeCase.id, row: activeCase.row, title: activeCase.title, result: null, guide: activeCase.guide, steps: [] });
  logStep();
}

function logStep(): void {
  const current = loggedCases[loggedCases.length - 1];
  const step = activeCase?.steps[stepIndex];
  if (!current || !step || !activeCase) return;
  const { section, position, total } = stepPosition(activeCase, stepIndex);
  current.steps.push({ section, position, total, keyword: step.keyword, text: step.text, part: step.part, atMs: elapsedMs() });
}

/** A browser console entry goes under the step on screen (between cases: the last step of the case just closed). */
window.recorder.onConsoleEntry((entry) => {
  if (!isRecording()) return;
  const step = loggedCases[loggedCases.length - 1]?.steps.at(-1);
  if (!step) return;
  // While paused it isn't in the video: it is kept at the pause point and marked.
  (step.console ??= []).push({ ...entry, atMs: elapsedMs(), ...(paused ? { paused: true } : {}) });
});

/** Starts the browser console / network capture that ⚙ Settings asks for, and notes whether it worked. */
async function startBrowserCapture(): Promise<void> {
  const wanted = { console: !!settings?.preferences.browserConsole, network: !!settings?.preferences.browserNetwork };
  browserConsole = undefined;
  browserNetwork = undefined;
  if (!wanted.console && !wanted.network) return;
  const result = await window.recorder.browserStart(wanted);
  const state = result.ok ? 'captured' : `not captured: ${result.error}`;
  if (wanted.console) browserConsole = state;
  if (wanted.network) browserNetwork = state;
}

/**
 * The source went away or the capture can't be written. A frozen picture would otherwise keep recording while the timer
 * runs, so stop and save what there is, and say why on the Done screen.
 */
function recordingLost(reason: string): void {
  if (countdownUntil) {
    stopPreview();
    void cancelCountdown().then(() => setStatus(`${reason} Nothing was recorded.`, 'error'));
    return;
  }
  if (isRecording()) {
    stoppedEarly = reason;
    stopRecording();
    return;
  }
  // Stopping already, or nothing under way.
  if (mediaRecorder || !previewing()) return;
  stopPreview();
  setStatus(reason, 'error');
}

/**
 * Starts an API recording of the queue: the same cases, steps and results as a video, but no capture, no HUD and no
 * countdown. The main window shows it (step, the step's calls, Pass / Fail / Blocked / Next), so a person can drive it.
 */
async function startApiRecording(): Promise<void> {
  if (!queue.length) return;
  stoppedEarly = '';
  lastSave = null;
  lastError = null;
  await saveOutput();
  browserConsole = undefined;
  browserNetwork = undefined;
  runCases = queue.map((c) => ({ ...c, steps: c.steps.map((s) => ({ ...s })) }));
  runIndex = 0;
  activeCase = runCases[0];
  stepIndex = 0;
  loggedCases = [];
  finishing = false;
  flash = null;
  noteShown = null;
  paused = false;
  apiCallCount = 0;
  await window.recorder.apiBegin();
  apiRun = true;
  lastRunApi = true;
  activeMs = 0;
  segmentStart = Date.now();
  timeline = [{ wall: segmentStart, atMs: 0 }];
  runStartedAt = new Date().toISOString();
  showView('recording');
  startCaseLog();
  renderRecording();
  setStatus('');
  $<HTMLSpanElement>('rec-timer').textContent = '00:00';
  timerHandle = window.setInterval(() => {
    $<HTMLSpanElement>('rec-timer').textContent = formatDuration(elapsedMs());
  }, 250);
  announce('API recording started');
}

async function startRecording(): Promise<void> {
  if (!queue.length || !selectedSource) return;
  stoppedEarly = '';
  lastSave = null;
  lastError = null;
  lastRunApi = false;
  await saveOutput();
  if (!previewing()) await startPreview();
  if (!previewing()) return;
  if (selectedSource.kind !== 'tab' && !(await pictureArrives(PICTURE_TIMEOUT_MS))) {
    setStatus(noPicture(selectedSource.name), 'error');
    return;
  }
  await startBrowserCapture();
  // A browser tab is recorded without the HUD or a countdown: there's no window to switch to, and nothing on screen.
  const headless = selectedSource.kind === 'tab';

  runCases = queue.map((c) => ({ ...c, steps: c.steps.map((s) => ({ ...s })) }));
  runIndex = 0;
  activeCase = runCases[0];
  stepIndex = 0;
  loggedCases = [];
  finishing = false;
  flash = null;
  cardCorner = null;
  noteShown = null;
  paused = false;
  activeMs = 0;
  segmentStart = Date.now();

  showView('recording');
  renderRecording();
  setStatus('');
  $<HTMLSpanElement>('rec-timer').textContent = '00:00';

  // Count down on the HUD first, so the video doesn't open with you switching to the browser. Without a HUD (--no-hud,
  // an unattended run) there is nobody to count down for.
  const hud = headless ? false : await window.recorder.hudOpen(remoteHud);
  remoteHud = true;
  const countdownMs = hud ? Math.max(0, settings?.preferences.countdownSec ?? 3) * 1000 : 0;
  countdownUntil = countdownMs ? Date.now() + countdownMs + 400 : 0;
  // The HUD page needs a moment to load before it can receive its first state.
  window.setTimeout(pushHud, 400);
  renderRecordingState();
  if (countdownUntil) {
    countdownHandle = window.setTimeout(() => void beginCapture(), countdownUntil - Date.now());
  } else {
    await beginCapture();
  }
}

/** The step log as it stands, for the crash copy next to the capture and for saving. */
function currentMeta(): RecordingMeta {
  return { startedAt: runStartedAt, durationMs: elapsedMs(), cases: loggedCases, browserConsole, network: browserNetwork, timeline };
}

/** Starts the actual recording once the countdown is over. */
async function beginCapture(): Promise<void> {
  countdownUntil = 0;
  countdownHandle = undefined;
  // The capture file must exist before the first chunk (it carries the WebM header).
  await window.recorder.captureBegin();
  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp9') ? 'video/webm;codecs=vp9' : 'video/webm';
  mediaRecorder = new MediaRecorder(canvasEl.captureStream(CAPTURE_FPS), { mimeType });
  chunkWrites = Promise.resolve();
  capturedBytes = 0;
  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size === 0) return;
    capturedBytes += event.data.size;
    const data = event.data;
    chunkWrites = chunkWrites.then(async () => window.recorder.captureChunk(await data.arrayBuffer()));
  };
  mediaRecorder.onstop = () => void finishRecording();
  mediaRecorder.start(1000);
  // Chunks come every second: none after a few means the source stopped giving pictures. Stop rather than record nothing.
  window.clearTimeout(noDataHandle);
  noDataHandle = window.setTimeout(() => {
    if (isRecording() && !paused && capturedBytes === 0) void abortRecording(noPicture(selectedSource?.name ?? 'the source'));
  }, 6000);

  paused = false;
  activeMs = 0;
  segmentStart = Date.now();
  timeline = [{ wall: segmentStart, atMs: 0 }];
  runStartedAt = new Date().toISOString();
  startCaseLog();
  cards = [];
  shownParts = new Set();
  if (activeCase?.guide) {
    const firstPart = partCard(activeCase, 0);
    if (firstPart) shownParts.add(1);
    showCards([{ kicker: 'Guide', title: activeCase.title }, ...(firstPart ? [firstPart] : [])]);
  }

  timerHandle = window.setInterval(() => {
    $<HTMLSpanElement>('rec-timer').textContent = formatDuration(elapsedMs());
    if ((currentCard()?.title ?? null) !== hudCardTitle) pushHud();
  }, 250);
  // If Rasto crashes, the capture on disk is saved later with this step log (at most 2 s old).
  snapshotHandle = window.setInterval(() => window.recorder.captureSnapshot(currentMeta()), 2000);
  renderRecording();
  pushHud();
  announce('Recording started');
}

/** Stop during the countdown: nothing was recorded, go back to step ③. */
async function cancelCountdown(): Promise<void> {
  window.clearTimeout(countdownHandle);
  countdownHandle = undefined;
  countdownUntil = 0;
  activeCase = null;
  await window.recorder.browserStop();
  await window.recorder.hudClose();
  showView('save');
  setStatus('Recording cancelled before it started.');
}

function togglePause(): void {
  if (!isRecording() || !mediaRecorder || finishing) return;
  if (paused) {
    mediaRecorder.resume();
    segmentStart = Date.now();
    timeline.push({ wall: segmentStart, atMs: activeMs });
    paused = false;
    announce('Recording resumed');
  } else {
    mediaRecorder.pause();
    activeMs += Date.now() - segmentStart;
    timeline.push({ wall: Date.now(), atMs: activeMs, paused: true });
    paused = true;
    announce('Recording paused: resume it before giving the case its result');
  }
  renderRecordingState();
  pushHud();
}

function recordResult(result: CaseResult): void {
  if (!isRecording() || finishing || paused || !activeCase) return;
  // A guide only ends with Done (the Pass hotkey and button).
  if (activeCase.guide && result !== 'pass') return;
  const current = loggedCases[loggedCases.length - 1];
  if (!current) return;
  current.result = result;
  current.resultAtMs = elapsedMs();

  if (activeCase.guide) {
    // A guide ends on its last step: no closing card.
    finishing = true;
    pushHud();
    stopRecording();
    return;
  }

  const next = runCases[runIndex + 1];
  const step = activeCase.steps[stepIndex];
  const done = loggedCases.filter((c) => c.result);
  const tally = (['pass', 'fail', 'blocked'] as const)
    .map((r) => [done.filter((c) => c.result === r).length, { pass: 'passed', fail: 'failed', blocked: 'blocked' }[r]] as const)
    .filter(([n]) => n)
    .map(([n, word]) => `${n} ${word}`)
    .join(', ');
  flash = {
    text: `${activeCase.label} — ${RESULT_STYLE[result].label}${next ? `  →  next: ${next.label}` : '  ·  end of run'}`,
    color: RESULT_STYLE[result].color,
    until: Date.now() + FLASH_MS,
    result,
    label: activeCase.label,
    step: step ? { keyword: step.keyword, text: step.text } : undefined,
    at: shortPosition(activeCase, stepIndex),
    trailer: next ? `next: ${next.label}` : `end of run · ${tally}`,
  };

  if (apiRun) announce(`${activeCase.label} ${RESULT_STYLE[result].label.toLowerCase()}${next ? `, next: ${next.label}` : ''}`);
  if (next) {
    runIndex += 1;
    activeCase = next;
    stepIndex = 0;
    startCaseLog();
    renderRecording();
  } else {
    finishing = true;
    // Leave the flash in the video before stopping; an API recording has no video to leave it in.
    if (apiRun) stopRecording();
    else window.setTimeout(stopRecording, FLASH_MS);
  }
  if (!apiRun) pushHud();
}

/** Ends a recording that captured nothing: no video to save, back to ③ with why. */
async function abortRecording(message: string): Promise<void> {
  window.clearTimeout(noDataHandle);
  window.clearInterval(timerHandle);
  window.clearInterval(snapshotHandle);
  if (mediaRecorder) {
    mediaRecorder.onstop = null;
    if (mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  }
  mediaRecorder = null;
  activeCase = null;
  cards = [];
  paused = false;
  await chunkWrites;
  await window.recorder.captureAbort();
  await window.recorder.browserStop();
  await window.recorder.hudClose();
  stopPreview();
  showView('save');
  setStatus(message, 'error');
}

function stopRecording(): void {
  if (countdownUntil) {
    void cancelCountdown();
    return;
  }
  if (apiRun) {
    apiRun = false;
    // Main aborts the requests still in flight and refuses new ones; the calls wait there to be saved.
    void window.recorder.apiEnd();
    activeMs += Date.now() - segmentStart;
    window.clearInterval(timerHandle);
    announce('API recording stopped');
    void finishApiRecording();
    return;
  }
  if (!isRecording()) return;
  cards = [];
  if (!paused) activeMs += Date.now() - segmentStart;
  paused = false;
  window.clearInterval(timerHandle);
  window.clearInterval(snapshotHandle);
  mediaRecorder?.stop();
  announce('Recording stopped');
  renderRecordingState();
}

/** " · browser console: 3 errors, 1 warning" for the Done screen; empty when the console is off. */
function consoleSummary(meta: RecordingMeta): string {
  if (!meta.browserConsole) return '';
  if (meta.browserConsole !== 'captured') return ` · browser console ${meta.browserConsole}`;
  const entries = meta.cases.flatMap((c) => c.steps.flatMap((s) => s.console ?? []));
  const count = (level: string, word: string) => {
    const n = entries.filter((e) => e.level === level).length;
    return n ? `${n} ${word}${n === 1 ? '' : 's'}` : '';
  };
  const counts = [count('error', 'error'), count('warn', 'warning')].filter(Boolean).join(', ');
  return ` · browser console: ${counts || `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, no errors`}`;
}

/** " · network: 42 requests, 2 failed (01_….har)" for the Done screen; empty when the network is off. */
function networkSummary(meta: RecordingMeta, network?: { har: string; requests: number; failed: number }): string {
  if (!meta.network) return '';
  if (meta.network !== 'captured') return ` · network ${meta.network}`;
  if (!network) return ' · network: the .har could not be written';
  const requests = `${network.requests} request${network.requests === 1 ? '' : 's'}`;
  return ` · network: ${requests}${network.failed ? `, ${network.failed} failed` : ''} (.har)`;
}

async function finishRecording(): Promise<void> {
  window.clearTimeout(noDataHandle);
  await chunkWrites;
  if (capturedBytes === 0) {
    await abortRecording(noPicture(selectedSource?.name ?? 'the source'));
    return;
  }
  await window.recorder.browserStop();
  const meta: RecordingMeta = { ...currentMeta(), durationMs: activeMs };
  mediaRecorder = null;
  activeCase = null;
  stopPreview();
  await window.recorder.hudClose();

  compressing = true;
  showView('done');
  setStatus('');
  setDoneNotice('');
  retrySave = null;
  $<HTMLButtonElement>('retry-save').hidden = true;
  doneSaving('Saving…', `Compressing ${formatDuration(activeMs)} of video…`);
  const progress = $<HTMLProgressElement>('progress');
  progress.value = 0;
  progress.hidden = false;
  renderDoneCases();
  setDoneActions(false);

  testrailOutcome = null;
  renderTestRail();
  rumoOutcome = null;
  lastSaveOk = false;
  void renderRumo();
  $<HTMLButtonElement>('record-again').hidden = false;
  await chunkWrites;
  const result = await window.recorder.saveRecording(meta);
  setCompressing(false);
  await showSaveResult(result, meta);
  await postIfAsked(result);
}

/** Saves an API recording: nothing to compress, so the Done screen only waits for the files to be written. */
async function finishApiRecording(): Promise<void> {
  const meta: RecordingMeta = { ...currentMeta(), kind: 'api', durationMs: activeMs };
  activeCase = null;
  finishing = false;
  setCompressing(true);
  showView('done');
  setStatus('');
  setDoneNotice('');
  retrySave = null;
  $<HTMLButtonElement>('retry-save').hidden = true;
  doneSaving('Saving…', 'Writing the API recording…');
  $<HTMLProgressElement>('progress').hidden = true;
  renderDoneCases();
  setDoneActions(false);
  testrailOutcome = null;
  renderTestRail();
  rumoOutcome = null;
  lastSaveOk = false;
  void renderRumo();
  // "The same cases again" goes through ② What to record: an API recording is started again by its caller.
  $<HTMLButtonElement>('record-again').hidden = true;
  await saveApiRecording(meta);
}

async function saveApiRecording(meta: RecordingMeta): Promise<void> {
  const result = await window.recorder.saveApiRecording(meta);
  setCompressing(false);
  await showSaveResult(result, meta);
  if (!result.ok) {
    retrySave = async () => {
      setDoneActions(false);
      setCompressing(true);
      await saveApiRecording(meta);
    };
    $<HTMLButtonElement>('retry-save').hidden = false;
    return;
  }
  await postIfAsked(result);
}

async function postIfAsked(result: SaveResult): Promise<void> {
  const run = $<HTMLInputElement>('out-run').value.trim();
  if (!result.ok || !run) return;
  // A run was set: the Done screen always says what happened with it, also when nothing was posted.
  if (loggedCases.some((c) => c.guide)) testrailOutcome = { state: 'off', run, error: 'a guide has no result to post.' };
  else if (!$<HTMLInputElement>('out-post').checked) testrailOutcome = { state: 'off', run, error: 'posting was turned off on Save to.' };
  else return postToTestRail(run);
  renderTestRail();
}

function setDoneNotice(text: string): void {
  fillNotice($<HTMLDivElement>('done-notice'), text);
}

/** A notice on the Done screen: a warning mark and the text; hidden when there is nothing to say. */
function fillNotice(notice: HTMLElement, text: string): void {
  notice.textContent = '';
  if (text) notice.append(icon('warn'), el('span', '', text));
  notice.hidden = !text;
}

/** The Done screen's mark: the outcome picks its colours (styles.css .done-mark), the icon says it without colour. */
function setDoneMark(outcome: 'saving' | 'saved' | 'pass' | 'fail' | 'blocked' | 'stopped' | 'mixed' | 'notsaved', iconName: string): void {
  $<HTMLDivElement>('done-icon').dataset.outcome = outcome;
  $<HTMLElement>('done-icon-use').setAttribute('href', `#i-${iconName}`);
}

/** The Done screen while a recording is being saved: nothing about the file yet. */
function doneSaving(title: string, sub: string): void {
  setDoneMark('saving', 'clock');
  $<HTMLElement>('done-title').textContent = title;
  $<HTMLDivElement>('done-sub').textContent = sub;
  $<HTMLElement>('done-details').hidden = true;
  $<HTMLDivElement>('done-meta').hidden = true;
  $<HTMLElement>('done-raw').hidden = true;
  fillNotice($<HTMLDivElement>('done-error'), '');
  $<HTMLButtonElement>('open-report').hidden = true;
  lastLog = '';
}

/**
 * A case's id as a person reads it: a scenario without a @C tag is "Case 1", not "S1". The id itself stays S1 in file
 * names, the step log and what remote callers get.
 */
function shownId(text: string): string {
  return text.replace(/^S(\d+)(?= · |$)/, 'Case $1');
}

/** "1 passed, 1 failed, 1 blocked, 1 without a result": the counts in the one order used everywhere. */
function countsInWords(results: (string | null | undefined)[]): string {
  const count = (result: string) => results.filter((r) => (r ?? 'none') === result).length;
  const none = results.filter((r) => !['pass', 'fail', 'blocked', 'done'].includes(r ?? '')).length;
  return [count('pass') && `${count('pass')} passed`, count('fail') && `${count('fail')} failed`, count('blocked') && `${count('blocked')} blocked`, none && `${none} without a result`]
    .filter(Boolean).join(', ');
}

/** One chip per result that happened, each in its own colour: "1 passed" "1 failed". The same order as the words. */
function countChips(results: (string | null | undefined)[]): HTMLSpanElement[] {
  const count = (result: string) => results.filter((r) => r === result).length;
  const none = results.filter((r) => !['pass', 'fail', 'blocked', 'done'].includes(r ?? '')).length;
  return [
    count('pass') ? stateChip('pass', 'check', `${count('pass')} passed`, true) : null,
    count('fail') ? stateChip('fail', 'x', `${count('fail')} failed`, true) : null,
    count('blocked') ? stateChip('blocked', 'blocked', `${count('blocked')} blocked`, true) : null,
    none ? stateChip('stopped', 'dash', `${none} without a result`, true) : null,
  ].filter((c): c is HTMLSpanElement => !!c);
}

/**
 * How the run went, for the Done screen: one chip per result that happened ("1 passed", "1 failed"), each in its own
 * colour, and the big mark. The mark is red only when every case failed and green only when every case passed; a
 * mixed run is neutral, so one failure doesn't paint a saved recording as all bad.
 */
function runOutcome(): { chips: HTMLElement[]; outcome: 'pass' | 'fail' | 'blocked' | 'stopped' | 'mixed'; icon: string } {
  if (loggedCases.some((c) => c.guide)) {
    return loggedCases.every((c) => c.result)
      ? { chips: [stateChip('pass', 'check', 'Guide recorded', true)], outcome: 'pass', icon: 'check' }
      : { chips: [stateChip('stopped', 'dash', 'Guide not finished', true)], outcome: 'stopped', icon: 'warn' };
  }
  const count = (result: CaseResult | null) => loggedCases.filter((c) => c.result === result).length;
  const [passed, failed, blocked, none] = [count('pass'), count('fail'), count('blocked'), count(null)];
  const chips = countChips(loggedCases.map((c) => c.result));
  const total = loggedCases.length;
  if (passed === total) return { chips, outcome: 'pass', icon: 'check' };
  if (failed === total) return { chips, outcome: 'fail', icon: 'x' };
  if (blocked === total) return { chips, outcome: 'blocked', icon: 'blocked' };
  if (none === total) return { chips, outcome: 'stopped', icon: 'warn' };
  return { chips, outcome: 'mixed', icon: 'film' };
}

/**
 * A save error a person can act on: Node's "EACCES: permission denied, mkdir '/x'" says which folder and what is
 * wrong with it. Anything else stays as it is. The original is still shown, under Technical details.
 */
function readableError(message: string): string {
  const match = /\b(EACCES|EPERM|EROFS|ENOSPC|ENOENT|EMFILE|EBUSY)\b[^']*(?:'([^']+)')?/.exec(message);
  if (!match) return message.replace(/\.$/, '');
  const where = match[2] ? `"${match[2]}"` : 'the folder';
  return {
    EACCES: `Rasto is not allowed to write to ${where}. Change the folder's permissions, or choose another parent folder in Settings`,
    EPERM: `Rasto is not allowed to write to ${where}. Change the folder's permissions, or choose another parent folder in Settings`,
    EROFS: `${where} is on a read-only disk. Choose another parent folder in Settings`,
    ENOSPC: 'The disk is full. Free some space, then try again',
    ENOENT: `${where} does not exist (a disk that is not connected?)`,
    EMFILE: 'Too many files are open. Close some programs, then try again',
    EBUSY: `${where} is in use by another program. Close it, then try again`,
  }[match[1]] as string;
}

/** A fact in the Done screen's Evidence line; `tone` marks one that needs a look ("2 failed") in words and colour. */
function fact(text: string, tone: '' | 'bad' | 'warn' = ''): HTMLSpanElement {
  // Something that went wrong and something to look at are different marks, not only different colours.
  return tone ? chip(text, tone === 'bad' ? 'issue' : 'issue-warn') : el('span', 'fact', text);
}

/** The Done screen's lines about what was saved: File, Folder, Evidence, Report. */
function renderSaved(result: Extract<SaveResult, { ok: true }>, meta: RecordingMeta | null): void {
  const folder = result.path.replace(/[\\/][^\\/]+$/, '');
  $<HTMLElement>('done-details').hidden = false;
  $<HTMLElement>('done-file-label').textContent = 'File';
  $<HTMLElement>('done-file').textContent = result.path.split(/[\\/]/).pop() ?? result.path;
  const size = result.api ? '' : formatBytes(result.bytes);
  $<HTMLSpanElement>('done-file-meta').textContent = [size, meta ? formatAt(meta.durationMs / 1000) : ''].filter(Boolean).join(', ');
  $<HTMLElement>('done-row-folder').hidden = false;
  $<HTMLElement>('done-folder').textContent = folder;

  const evidence = $<HTMLElement>('done-evidence');
  evidence.textContent = '';
  const facts: HTMLSpanElement[] = [];
  if (result.api) {
    const net = result.network;
    facts.push(net ? fact(`${plural(net.requests, 'call')}${net.failed ? `, ${net.failed} failed` : ''} (.har)`, net.failed ? 'bad' : '') : fact('No calls', 'warn'));
    facts.push(fact('Step log'));
  } else {
    if (meta) facts.push(fact('Steps as chapters and subtitles'));
    facts.push(fact('Step log'));
    if (result.clips?.length) facts.push(fact(`${plural(result.clips.length, 'clip')} (a short video per case and before each Fail)`));
    if (meta) {
      const consoleText = consoleSummary(meta).replace(/^ · /, '');
      if (consoleText) facts.push(fact(`B${consoleText.slice(1)}`, /\d+ error/.test(consoleText) ? 'bad' : /warning|^browser console (?!:)/.test(consoleText) ? 'warn' : ''));
      const networkText = networkSummary(meta, result.network).replace(/^ · /, '');
      if (networkText) facts.push(fact(`N${networkText.slice(1)}`, /failed/.test(networkText) ? 'bad' : /could not|^network (?!:)/.test(networkText) ? 'warn' : ''));
    }
  }
  // What needs a look first, on its own line; then what else was saved, as plain items.
  const flagged = el('div', 'facts');
  // Said where it comes from: these are the tested app's errors, not Rasto's and not the verdict.
  flagged.append(el('span', 'found-label', result.api ? 'In the tested API:' : 'In the tested app:'), ...facts.filter((f) => f.classList.contains('chip')));
  const plain = el('div', 'facts plain');
  plain.append(...facts.filter((f) => !f.classList.contains('chip')));
  evidence.append(...[flagged, plain].filter((box) => box.querySelector('.chip, .fact')));

  const report = $<HTMLElement>('done-report');
  report.textContent = '';
  if (result.report) report.append(el('code', '', result.report.split(/[\\/]/).pop() ?? result.report), el('span', 'dim', 'every step with its evidence, in one page'));
  else report.append(fact('Not written: the step log is still there', 'warn'));
  $<HTMLElement>('done-row-evidence').hidden = false;
  $<HTMLElement>('done-row-report').hidden = false;
  lastLog = result.report ? result.log : '';
  $<HTMLButtonElement>('open-report').hidden = !result.report;
}

/** The Done screen when the save failed: what went wrong in plain words, what to do, and the raw message for a bug report. */
function renderNotSaved(error: string, hint: string, raw = ''): void {
  setDoneMark('notsaved', 'x');
  $<HTMLElement>('done-title').textContent = 'Not saved';
  fillNotice($<HTMLDivElement>('done-error'), `${readableError(error)}.`);
  const meta = $<HTMLDivElement>('done-meta');
  meta.textContent = hint;
  meta.hidden = false;
  $<HTMLElement>('done-raw-text').textContent = error;
  $<HTMLElement>('done-raw').hidden = readableError(error) === error.replace(/\.$/, '');
  $<HTMLElement>('done-details').hidden = !raw;
  if (!raw) return;
  $<HTMLElement>('done-file-label').textContent = 'Raw capture';
  $<HTMLElement>('done-file').textContent = raw;
  $<HTMLSpanElement>('done-file-meta').textContent = '';
  for (const id of ['done-row-folder', 'done-row-evidence', 'done-row-report']) $<HTMLElement>(id).hidden = true;
}

/** The Done screen once a recording is saved (or failed to): file, size, what else was saved. */
async function showSaveResult(result: SaveResult, meta: RecordingMeta | null): Promise<void> {
  lastSave = result.ok
    ? { ok: true, path: result.path, report: result.report ?? null, ...(result.api ? { api: true } : {}), ...(stoppedEarly ? { notice: stoppedEarly } : {}) }
    : { ok: false, error: result.error, raw: result.raw || null, id: result.id ?? null, ...(result.api ? { api: true } : {}), retry: 'rasto retry-save (POST /retry-save)' };
  $<HTMLProgressElement>('progress').hidden = true;
  setDoneActions(true);
  $<HTMLButtonElement>('retry-save').hidden = true;
  if (stoppedEarly) setDoneNotice(`Recording stopped early. ${stoppedEarly} Everything captured until then is kept.`);
  renderDoneCases();
  $<HTMLDivElement>('done-meta').hidden = true;
  $<HTMLElement>('done-raw').hidden = true;
  fillNotice($<HTMLDivElement>('done-error'), '');
  $<HTMLButtonElement>('open-report').hidden = true;
  if (result.ok) {
    lastSavedPath = result.path;
    const saved = result.api ? 'API recording saved' : 'Recording saved';
    if (loggedCases.length) {
      // The headline says it is saved; how the cases went is counted under it, each result in its own chip.
      const { outcome, icon: mark } = runOutcome();
      setDoneMark(outcome, outcome === 'mixed' && result.api ? 'api' : mark);
      $<HTMLElement>('done-title').textContent = saved;
      // In words: the rows under it say each case's result once, as chips.
      $<HTMLDivElement>('done-sub').textContent = loggedCases.some((c) => c.guide)
        ? (loggedCases.every((c) => c.result) ? 'Guide recorded' : 'Guide not finished')
        : countsInWords(loggedCases.map((c) => c.result));
    } else {
      // A recording left by a crash, saved from the Cases screen: its cases aren't loaded, so there is no outcome to give.
      setDoneMark('saved', 'check');
      $<HTMLElement>('done-title').textContent = saved;
      $<HTMLDivElement>('done-sub').textContent = '';
    }
    renderSaved(result, meta);
    settings = (await window.recorder.getSettings()).settings;
  } else if (result.api) {
    lastSavedPath = '';
    $<HTMLButtonElement>('show-folder').disabled = true;
    $<HTMLDivElement>('done-sub').textContent = 'The API recording is not saved yet.';
    renderNotSaved(result.error, 'Its calls are kept until the next recording starts or Rasto quits: try again.');
  } else if (!result.raw) {
    lastSavedPath = '';
    $<HTMLButtonElement>('show-folder').disabled = true;
    setDoneMark('notsaved', 'x');
    $<HTMLElement>('done-title').textContent = 'Nothing was recorded';
    $<HTMLDivElement>('done-sub').textContent = 'There is no video to save.';
    $<HTMLElement>('done-details').hidden = true;
  } else {
    lastSavedPath = result.raw;
    $<HTMLDivElement>('done-sub').textContent = 'The video is not saved yet. Your recording is safe.';
    renderNotSaved(result.error, 'Try again, or come back to it later: Rasto offers it on the Cases screen, also after a restart.', result.raw);
    const id = result.id;
    if (id) {
      retrySave = () => tryAgain(id, meta);
      $<HTMLButtonElement>('retry-save').hidden = false;
    }
  }
  lastSaveOk = result.ok;
  await renderRumo();
}

/** Saves again a capture whose save failed (the disk was full, say). */
async function tryAgain(id: string, meta: RecordingMeta | null): Promise<void> {
  doneSaving('Saving…', 'Saving the video again…');
  $<HTMLButtonElement>('retry-save').hidden = true;
  const progress = $<HTMLProgressElement>('progress');
  progress.value = 0;
  progress.hidden = false;
  setDoneActions(false);
  setCompressing(true);
  const result = await window.recorder.unsavedSave(id);
  setCompressing(false);
  await showSaveResult(result, meta);
  await renderUnsaved();
  if (meta) await postIfAsked(result);
}

/** Posts the recording just saved to a TestRail run, and shows how each case went. */
async function postToTestRail(run: string): Promise<void> {
  testrailOutcome = { state: 'posting', run };
  renderTestRail();
  const result = await window.recorder.testrailPost(run);
  testrailOutcome = result.ok
    ? { state: 'done', run: `R${result.run}`, cases: result.cases }
    : { state: 'error', run, error: result.error };
  renderTestRail();
}

function renderTestRail(): void {
  const box = $<HTMLDivElement>('done-testrail');
  box.innerHTML = '';
  $<HTMLElement>('done-row-testrail').hidden = !testrailOutcome;
  if (!testrailOutcome) return;
  const { state, run } = testrailOutcome;
  if (state === 'posting') {
    box.append(el('div', 'label', `Posting to TestRail ${run}…`));
    return;
  }
  if (state === 'off') {
    const now = el('button', 'link', 'Post now');
    now.type = 'button';
    now.addEventListener('click', () => void postToTestRail(run));
    box.append(el('div', 'label', `Not posted to ${run}: ${testrailOutcome.error ?? ''}`));
    if (!loggedCases.some((c) => c.guide)) box.append(now);
    return;
  }
  if (state === 'error') {
    const retry = el('button', 'link', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => void postToTestRail(run));
    box.append(chip(`Not posted to ${run}`, 'error'), el('div', 'error', testrailOutcome.error ?? ''), retry);
    return;
  }
  const cases = testrailOutcome.cases ?? [];
  const posted = cases.filter((c) => c.status === 'posted').length;
  box.append(chip(`Posted to ${run}: ${posted} of ${plural(cases.length, 'case')}`, posted === cases.length ? 'ok' : 'warn'));
  const list = el('ul');
  for (const c of cases) {
    const li = el('li', c.status);
    const name = el('b');
    name.append(icon(c.status === 'posted' ? 'check' : c.status === 'skipped' ? 'dash' : 'x'), ` ${c.case}`);
    li.append(name, document.createTextNode(` ${c.detail}`));
    list.appendChild(li);
  }
  box.appendChild(list);
  if (cases.some((c) => c.status === 'error')) {
    const retry = el('button', 'link', 'Try again');
    retry.type = 'button';
    retry.addEventListener('click', () => void postToTestRail(run));
    box.appendChild(retry);
  }
}

/** The recording just saved, sent to Rumo as a run: a button until it is sent, then how it went. */
async function renderRumo(): Promise<void> {
  const box = $<HTMLDivElement>('done-rumo');
  box.innerHTML = '';
  const info = await window.recorder.getRumo();
  const ready = !!(info.url && info.project && info.hasToken) && lastSaveOk && !loggedCases.some((c) => c.guide);
  $<HTMLElement>('done-row-rumo').hidden = !ready && !rumoOutcome;
  if (!ready && !rumoOutcome) return;

  if (!rumoOutcome || rumoOutcome.state === 'error') {
    const send = el('button', '', rumoOutcome ? 'Try again' : `Send to Rumo (${info.project})`);
    send.type = 'button';
    send.addEventListener('click', () => void sendToRumo());
    if (rumoOutcome) box.append(el('div', 'label', 'Rumo: not sent'), el('div', 'error', rumoOutcome.error));
    box.append(send);
    return;
  }
  if (rumoOutcome.state === 'posting') {
    box.append(el('div', 'label', 'Sending to Rumo…'));
    return;
  }
  const { recorded, unmatched, runUrl } = rumoOutcome;
  box.append(el('div', 'label', `Rumo: ${recorded} result${recorded === 1 ? '' : 's'} recorded`));
  if (unmatched.length) box.append(el('div', 'error', `No scenario in Rumo for: ${unmatched.join(', ')}`));
  const open = el('button', 'link', 'Open the run in Rumo');
  open.type = 'button';
  open.addEventListener('click', () => void window.recorder.openRumoRun(runUrl));
  box.append(open);
}

async function sendToRumo(): Promise<void> {
  rumoOutcome = { state: 'posting' };
  await renderRumo();
  const result = await window.recorder.rumoPost();
  rumoOutcome = result.ok ? { state: 'done', ...result } : { state: 'error', error: result.error };
  await renderRumo();
}

// ---------------------------------------------------------------------------------------------------------------------
// Recordings left by a crash (unsaved.ts): offered on the Cases screen, saved the usual way or discarded

async function renderUnsaved(): Promise<void> {
  const box = $<HTMLDivElement>('unsaved');
  const found = await window.recorder.unsavedList();
  box.innerHTML = '';
  box.hidden = !found.length;
  for (const u of found) {
    const row = el('div', 'unsaved-row');
    const when = u.startedAt ? formatWhen(new Date(u.startedAt)) : 'unknown time';
    const text = el('div', 'text');
    text.append(el('b', '', "A recording didn't finish saving"), `${u.cases.join(', ') || 'No cases'} · ${when} · ${formatDuration(u.durationMs)} · ${formatBytes(u.bytes)}`);
    const save = actionButton('Save it', () => void recoverUnsaved(u), 'strong');
    // Discarding can't be undone, so it is asked for twice, in place: no system dialog.
    const discard = actionButton('Discard', () => {
      const sure = actionButton('Discard for good', async () => {
        await window.recorder.unsavedDiscard(u.id);
        await renderUnsaved();
      }, 'outline-danger');
      const keep = actionButton('Keep', () => void renderUnsaved());
      text.lastChild?.replaceWith('Discard this recording? It cannot be recovered afterwards.');
      save.remove();
      discard.replaceWith(sure, keep);
      keep.focus();
    });
    row.append(icon('warn'), text, save, discard);
    box.appendChild(row);
  }
}

async function recoverUnsaved(u: UnsavedRecording): Promise<void> {
  loggedCases = [];
  testrailOutcome = null;
  renderTestRail();
  rumoOutcome = null;
  lastSaveOk = false;
  void renderRumo();
  stoppedEarly = '';
  lastSave = null;
  lastError = null;
  setDoneNotice('');
  compressing = true;
  showView('done');
  doneSaving('Saving…', `Saving the unfinished recording (${formatDuration(u.durationMs)}) into ${u.folder}`);
  $<HTMLOListElement>('done-cases').innerHTML = '';
  // Its cases aren't loaded: "the same cases again" would record whatever is queued.
  $<HTMLButtonElement>('record-again').hidden = true;
  const progress = $<HTMLProgressElement>('progress');
  progress.value = 0;
  progress.hidden = false;
  setDoneActions(false);
  const result = await window.recorder.unsavedSave(u.id);
  setCompressing(false);
  await showSaveResult(result, null);
  await renderUnsaved();
}

/** A case's result as shown: a guide that ended with Done shows 'done' (it is recorded as 'pass'). Same as output.ts. */
function shownResult(c: LoggedCase): string | null {
  return c.guide && c.result ? 'done' : c.result;
}

/** A case's result on the Done screen as a state chip: its colours, its mark, its word. */
const DONE_CHIPS: Record<string, [string, string, string]> = {
  pass: ['pass', 'check', 'Passed'],
  fail: ['fail', 'x', 'Failed'],
  blocked: ['blocked', 'blocked', 'Blocked'],
  done: ['pass', 'check', 'Done'],
};

function renderDoneCases(): void {
  const list = $<HTMLOListElement>('done-cases');
  list.innerHTML = '';
  loggedCases.forEach((c) => {
    const li = el('li');
    const result = shownResult(c);
    const [state, mark, word] = DONE_CHIPS[result ?? ''] ?? ['stopped', 'dash', 'No result'];
    const pill = stateChip(state, mark, word, true);
    const who = el('div', 'who');
    who.append(el('b', '', c.guide ? 'Guide' : shownId(c.row ? `${c.id} · ${c.row}` : c.id)), el('div', '', c.title));
    li.append(pill, who);
    list.appendChild(li);
  });
}

function setDoneActions(enabled: boolean): void {
  ['open-report', 'show-folder', 'record-again', 'new-run'].forEach((id) => ($<HTMLButtonElement>(id).disabled = !enabled));
}

// ---------------------------------------------------------------------------------------------------------------------
// History: past runs, read from the step logs; play a video and jump to any step

let historyEntries: HistoryEntry[] = [];
let selectedRun: HistoryEntry | null = null;
let runMarks: { seconds: number; el: HTMLButtonElement }[] = [];

/** A case's result as a state chip: a mark and a word, never the colour alone. */
function resultPill(result: string): HTMLSpanElement {
  const [state, mark, word] = DONE_CHIPS[result] ?? ['stopped', 'dash', 'No result'];
  return stateChip(state, mark, word, true);
}

/** "01:23.4" → 83.4 */
function parseAt(at: string): number {
  const [m, s] = at.split(':');
  return Number(m) * 60 + Number(s);
}

function fileUrl(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  return `file://${normalized.startsWith('/') ? '' : '/'}${normalized.split('/').map(encodeURIComponent).join('/')}`;
}

async function openHistory(): Promise<void> {
  if (isRecording() || countdownUntil) return;
  showView('history');
  setStatus('Reading recordings…');
  historyEntries = await window.recorder.historyList();
  setStatus(`${plural(historyEntries.length, 'recording')} in ${settings?.output.root ?? 'the parent folder'}.`);
  renderHistoryList();
  if (selectedRun) {
    const again = historyEntries.find((e) => e.log === selectedRun?.log);
    if (again) selectRun(again);
  }
}

function renderHistoryList(): void {
  const text = $<HTMLInputElement>('history-filter').value.trim().toLowerCase();
  const result = $<HTMLSelectElement>('history-result').value;
  const kind = $<HTMLSelectElement>('history-kind').value;
  const list = $<HTMLDivElement>('history-list');
  list.innerHTML = '';

  const shown = historyEntries.filter((e) => {
    const haystack = [e.subject, e.config, e.video, ...e.cases.map((c) => `${c.id} ${c.row ?? ''} ${c.title}`)].join(' ').toLowerCase();
    const kindOk = !kind || (kind === 'run' ? !e.kind : e.kind === kind);
    // "No result": the run's overall result, or any case that was not given one (older logs say 'not recorded').
    const decided = ['pass', 'fail', 'blocked', 'done'];
    const resultOk = !result || e.overall === result || e.cases.some((c) => c.result === result)
      || (result === 'no-result' && e.kind !== 'tutorial' && e.cases.some((c) => !decided.includes(c.result)));
    return (!text || haystack.includes(text)) && kindOk && resultOk;
  });
  if (!shown.length) {
    const empty = el('div', 'empty');
    empty.append(el('div', 'empty-title', historyEntries.length ? 'No recordings match' : 'No recordings yet'),
      el('div', '', historyEntries.length ? 'Change the filter.' : 'Recordings you make appear here.'));
    list.appendChild(empty);
    return;
  }

  let lastDay = '';
  for (const entry of shown) {
    const date = entry.startedAt ? new Date(entry.startedAt) : null;
    const day = date ? formatDay(date) : 'Unknown date';
    if (day !== lastDay) {
      list.appendChild(el('div', 'history-day', day));
      lastDay = day;
    }
    const card = el('button', `run${selectedRun?.log === entry.log ? ' selected' : ''}`);
    card.type = 'button';
    card.setAttribute('aria-pressed', String(selectedRun?.log === entry.log));
    // First how it went, in words; then which cases; then where and when. The file name is in the detail.
    const outcome = entryOutcome(entry);
    const top = el('div', 'run-top');
    if (entry.kind) top.append(stateChip(entry.kind === 'api' ? 'api' : 'kind', { api: 'api', guide: 'list', tutorial: 'film' }[entry.kind], { api: 'API', guide: 'Guide', tutorial: 'Tutorial' }[entry.kind], true));
    if (outcome) top.append(...outcomeChips(entry, outcome));
    top.append(el('span', 'when', date ? formatTime(date) : ''));
    const cases = el('div', 'run-cases');
    if (entry.kind === 'guide' || entry.kind === 'tutorial') cases.append(entry.cases[0]?.title ?? '');
    else {
      entry.cases.forEach((c, i) => cases.append(i ? ', ' : '', el('b', '', `${c.id}${c.row ? ` · ${c.row}` : ''}`)));
      if (entry.cases.length === 1) cases.append(` ${entry.cases[0].title}`);
    }
    const size = entry.kind === 'api' ? plural(entry.network?.requests ?? 0, 'call') : entry.videoExists ? formatBytes(entry.bytes) : 'video missing';
    const where = el('div', 'run-where', `${entry.subject} / ${entry.config} · ${entry.duration} · ${size}`);
    card.append(top, cases, where);
    card.setAttribute('aria-label', [
      entry.kind ? { api: 'API recording', guide: 'Guide', tutorial: 'Tutorial' }[entry.kind] : 'Test run',
      outcome?.text,
      cases.textContent,
      `${entry.subject} / ${entry.config}`,
      date ? formatWhen(date) : '',
      entry.duration,
    ].filter(Boolean).join(', '));
    card.addEventListener('click', () => selectRun(entry));
    list.appendChild(card);
  }
}

/** How a recording went, in words and with the colours of the worst result: "1 failed, 1 passed", "Passed", "No result". */
function entryOutcome(entry: HistoryEntry): { state: string; icon: string; text: string } | null {
  if (entry.kind === 'tutorial') return null;
  if (entry.kind === 'guide') return entry.overall === 'done' ? { state: 'pass', icon: 'check', text: 'Done' } : { state: 'stopped', icon: 'dash', text: 'Not finished' };
  const count = (result: string) => entry.cases.filter((c) => c.result === result).length;
  const [failed, blocked, passed] = [count('fail'), count('blocked'), count('pass')];
  const none = entry.cases.length - failed - blocked - passed;
  const one = entry.cases.length === 1;
  const text = one
    ? (failed ? 'Failed' : blocked ? 'Blocked' : passed ? 'Passed' : 'No result')
    : countsInWords(entry.cases.map((c) => c.result)) || 'No result';
  if (failed) return { state: 'fail', icon: 'x', text };
  if (blocked) return { state: 'blocked', icon: 'blocked', text };
  if (none) return { state: 'stopped', icon: 'dash', text };
  return { state: 'pass', icon: 'check', text };
}

/** A History entry's verdict as chips: one for a single case, a count per result for several (a mixed run is not all red). */
function outcomeChips(entry: HistoryEntry, outcome: { state: string; icon: string; text: string }): HTMLSpanElement[] {
  if (entry.kind === 'guide' || entry.cases.length < 2) return [stateChip(outcome.state, outcome.icon, outcome.text, true)];
  return countChips(entry.cases.map((c) => c.result));
}

/** The file a History entry is known by: its video, or for an API recording (no video) its step log. */
function recordingName(entry: HistoryEntry): string {
  const file = entry.kind === 'api' ? entry.log : entry.video;
  return file.split(/[\\/]/).pop() ?? file;
}

function selectRun(entry: HistoryEntry): void {
  selectedRun = entry;
  const api = entry.kind === 'api';
  renderHistoryList();
  $<HTMLDivElement>('history-empty').hidden = true;
  $<HTMLDivElement>('history-run').hidden = false;
  const outcome = entryOutcome(entry);
  const head = $<HTMLDivElement>('hr-outcome');
  head.textContent = '';
  const kindName = entry.kind ? { api: 'API recording', guide: 'Guide', tutorial: 'Tutorial' }[entry.kind] : '';
  // The header: what it is ("subject / config") with the verdict once, and one line of facts. The file name is in
  // Copy path's tooltip, not here.
  head.append(el('span', 'hr-title', `${entry.subject} / ${entry.config}`));
  if (outcome) head.append(...outcomeChips(entry, outcome));
  if (kindName) head.append(stateChip(api ? 'api' : 'kind', { api: 'api', guide: 'list', tutorial: 'film' }[entry.kind as 'api'], kindName, true));
  $<HTMLButtonElement>('hr-copy').title = recordingName(entry);
  const when = entry.startedAt ? formatWhen(new Date(entry.startedAt)) : '';
  $<HTMLDivElement>('hr-meta').textContent = [when, entry.duration, entry.videoExists ? formatBytes(entry.bytes) : ''].filter(Boolean).join(' · ');

  const video = $<HTMLVideoElement>('hr-video');
  video.hidden = !entry.videoExists;
  $<HTMLDivElement>('hr-player').hidden = !entry.videoExists;
  // An API recording has no video to miss.
  $<HTMLDivElement>('hr-missing').hidden = entry.videoExists || api;
  if (entry.videoExists) video.src = fileUrl(entry.video);
  else video.removeAttribute('src');
  $<HTMLButtonElement>('hr-show').disabled = !entry.videoExists && !api;
  $<HTMLButtonElement>('hr-report').disabled = !entry.videoExists && !api;
  $<HTMLDivElement>('hr-steps-label').textContent = api ? 'Steps and their calls (headers and bodies are in the report)' : 'Steps (click one to jump there)';
  // A guide's steps come from its .md file, not from TestRail; a tutorial from its script; an API recording is
  // started by its caller, not from this window.
  $<HTMLButtonElement>('hr-load').hidden = !!entry.kind;

  renderEvidence(entry, null);
  renderClips(entry);
  renderChapters(entry);
  showPlaying(entry, null);
  renderHistorySteps(entry, null);
  // The requests come from the .har: read it after the rest is shown, and only use it if this run is still selected.
  // An API recording's calls are in its step log already.
  if (entry.har && !api) {
    void window.recorder.historyNetwork(entry.har).then((result) => {
      if (selectedRun !== entry || !result.ok) return;
      renderEvidence(entry, result.requests);
      renderHistorySteps(entry, result.requests);
    });
  }
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** A small pill for the evidence row; `kind` colours it (error, warn, ok, muted). */
function chip(text: string, kind: 'error' | 'warn' | 'ok' | 'muted' | 'note' | 'issue' | 'issue-warn' | '' = ''): HTMLSpanElement {
  const node = el('span', `chip${kind ? ` ${kind}` : ''}`);
  // The mark says it without the colour. "issue" is evidence from the tested app that needs a look: a neutral chip
  // with a red (or amber) mark, so it can't be read as the Failed verdict.
  const mark = { error: 'error', warn: 'warn', ok: 'check', note: 'note', issue: 'error', 'issue-warn': 'warn' }[kind as 'error'];
  if (mark) node.append(icon(mark));
  node.append(text);
  return node;
}

/** What the recording holds besides the video: console, network, clicks and typing, clips. */
function renderEvidence(entry: HistoryEntry, requests: HistoryRequest[] | null): void {
  const box = $<HTMLDivElement>('hr-evidence');
  box.innerHTML = '';
  if (entry.browserConsole || entry.network) box.append(el('span', 'found-label', entry.kind === 'api' ? 'In the tested API:' : 'In the tested app:'));
  const steps = entry.cases.flatMap((c) => c.steps);
  if (entry.browserConsole === 'captured') {
    const entries = steps.flatMap((s) => s.console ?? []);
    const errors = entries.filter((e) => e.level === 'error').length;
    const warnings = entries.filter((e) => e.level === 'warn').length;
    box.append(errors || warnings
      ? chip(`Console: ${[errors && plural(errors, 'error'), warnings && plural(warnings, 'warning')].filter(Boolean).join(', ')}`, errors ? 'issue' : 'issue-warn')
      : chip('Console: no errors', 'ok'));
  } else if (entry.browserConsole) {
    box.append(chip(`Console ${entry.browserConsole}`, 'muted'));
  }
  if (entry.network) {
    const failed = requests ? requests.filter((r) => r.failed).length : entry.network.failed;
    const total = requests ? requests.length : entry.network.requests;
    box.append(entry.kind === 'api'
      ? chip(`Calls: ${plural(total, 'call')}${failed ? `, ${failed} failed` : ''}`, failed ? 'issue' : 'ok')
      : chip(`Network: ${plural(total, 'request')}${failed ? `, ${failed} failed` : ''}`, failed ? 'issue' : 'ok'));
    const show = el('button', 'link', 'Show .har');
    show.title = 'The .har file lists every request the page made. Browsers\' developer tools can open it.';
    show.type = 'button';
    show.addEventListener('click', () => entry.har && void window.recorder.reveal(entry.har));
    box.append(show);
  }
  const actions = steps.reduce((n, s) => n + (s.actions?.length ?? 0), 0);
  if (actions) box.append(chip(`${actions} ${actions === 1 ? 'click or typing' : 'clicks and typing'}`, 'muted'));
  const notes = steps.reduce((n, s) => n + (s.notes?.length ?? 0), 0);
  if (notes) box.append(chip(plural(notes, 'note'), 'note'));
  if (entry.clips.length) {
    // The clips are listed under the steps: this jumps there.
    const clips = el('button', 'link', plural(entry.clips.length, 'clip'));
    clips.type = 'button';
    clips.addEventListener('click', () => $<HTMLDivElement>('hr-clips-box').scrollIntoView({ block: 'nearest' }));
    box.append(clips);
  }
  box.hidden = !box.childElementCount;
}

function renderClips(entry: HistoryEntry): void {
  const list = $<HTMLDivElement>('hr-clips');
  list.innerHTML = '';
  $<HTMLDivElement>('hr-clips-box').hidden = !entry.clips.length;
  for (const clip of entry.clips) {
    const button = el('button', `hr-clip${clip.kind === 'failure' ? ' failure' : ''}`);
    button.type = 'button';
    button.title = clip.file;
    button.append(
      icon('play'),
      el('b', '', clip.case),
      el('span', '', clip.kind === 'failure' ? 'before Fail' : 'whole case'),
      el('span', 'hint', `${clip.from} to ${clip.to}`),
    );
    button.addEventListener('click', () => playClip(entry, clip));
    list.appendChild(button);
  }
}

/** A tutorial's chapters (its parts), each jumping the video there. */
function renderChapters(entry: HistoryEntry): void {
  const list = $<HTMLDivElement>('hr-chapters');
  list.innerHTML = '';
  const chapters = entry.chapters ?? [];
  $<HTMLDivElement>('hr-chapters-box').hidden = !chapters.length;
  for (const chapter of chapters) {
    const button = el('button', 'hr-chapter');
    button.type = 'button';
    const minutes = Math.floor(chapter.at / 60);
    const clock = `${minutes}:${String(Math.floor(chapter.at % 60)).padStart(2, '0')}`;
    button.append(el('span', 'at', clock), el('span', '', chapter.title));
    button.setAttribute('aria-label', `${chapter.title}, at ${clock}`);
    button.addEventListener('click', () => jumpTo(entry, chapter.at));
    list.appendChild(button);
  }
}

/** Says when a clip is playing instead of the whole recording, with the way back. */
function showPlaying(entry: HistoryEntry, clip: SavedClip | null): void {
  const box = $<HTMLDivElement>('hr-playing');
  box.innerHTML = '';
  box.hidden = !clip;
  if (!clip) return;
  box.append(document.createTextNode(`Playing the clip ${clip.file.split(/[\\/]/).pop()} (${clip.from} → ${clip.to} of the recording). `));
  const back = el('button', 'link', 'Back to the whole recording');
  back.type = 'button';
  back.addEventListener('click', () => jumpTo(entry, parseAt(clip.from), false));
  box.appendChild(back);
}

function playClip(entry: HistoryEntry, clip: SavedClip): void {
  const video = $<HTMLVideoElement>('hr-video');
  video.hidden = false;
  video.src = fileUrl(clip.file);
  showPlaying(entry, clip);
  void video.play();
}

/** Plays the whole recording from `seconds` (switching back from a clip if one is playing). */
function jumpTo(entry: HistoryEntry, seconds: number, play = true): void {
  if (!entry.videoExists) return;
  const video = $<HTMLVideoElement>('hr-video');
  const whole = fileUrl(entry.video);
  const seek = () => {
    video.currentTime = seconds;
    if (play) void video.play();
  };
  showPlaying(entry, null);
  if (video.src === whole) {
    seek();
    return;
  }
  video.src = whole;
  video.addEventListener('loadedmetadata', seek, { once: true });
}

function actionText(a: { kind: string; text: string; value?: string }): string {
  if (a.kind === 'click') return `Click · ${a.text}`;
  if (a.kind === 'type') return `Type · ${a.text}: ${a.value ?? ''}`;
  if (a.kind === 'select') return `Choose · ${a.text}: ${a.value ?? ''}`;
  return `Key · ${a.text}`;
}

/** The steps, each with what happened while it was on screen (folded, with a one-line summary). */
function renderHistorySteps(entry: HistoryEntry, requests: HistoryRequest[] | null): void {
  const steps = $<HTMLDivElement>('hr-steps');
  // Keep the steps that were unfolded unfolded when the requests arrive.
  const open = new Set([...steps.querySelectorAll<HTMLDetailsElement>('details[open]')].map((d) => d.dataset.key));
  steps.innerHTML = '';
  runMarks = [];
  const rows = entry.cases.flatMap((c, ci) => c.steps.map((step, si) => ({ c, step, key: `${ci}:${si}`, seconds: parseAt(step.at) })));
  // A request belongs to the step on screen when it was made: the last one shown at or before it.
  const byRow = new Map<string, HistoryRequest[]>();
  for (const request of requests ?? []) {
    const row = [...rows].reverse().find((r) => r.seconds <= request.at + 0.05) ?? rows[0];
    if (!row) continue;
    byRow.set(row.key, [...(byRow.get(row.key) ?? []), request]);
  }

  // The step a failed case was on when it was failed: its last one.
  const failedAt = new Set(entry.cases.filter((c) => c.result === 'fail' && c.steps.length).map((c) => c.steps[c.steps.length - 1]));
  const flag = () => {
    const mark = el('span', 'flag');
    mark.append(icon('x'), 'Failed here');
    return mark;
  };
  // Where a failed case's errors begin, when that is before the step it was failed on (the report says the same).
  const causeOf = new Map<HistoryStep, HistoryStep>();
  for (const c of entry.cases) {
    if (c.result !== 'fail' || !c.steps.length) continue;
    const first = c.steps.find((step, si) => {
      const key = `${entry.cases.indexOf(c)}:${si}`;
      return (step.console ?? []).some((e) => e.level === 'error') || (byRow.get(key) ?? []).some((r) => r.failed) || (step.exchanges ?? []).some((x) => callFailed(x));
    });
    const at = c.steps[c.steps.length - 1];
    if (first && first !== at) causeOf.set(at, first);
  }
  const cause = (step: HistoryStep) => {
    const first = causeOf.get(step);
    if (!first) return null;
    const line = el('div', 'hr-cause');
    line.append(icon('warn'), `${entry.kind === 'api' ? 'Failed calls' : 'Errors'} start earlier, in `, el('b', '', first.step), ` ${first.text}. Look there first.`);
    return line;
  };
  let lastCase: HistoryEntry['cases'][number] | null = null;
  for (const { c, step, key, seconds } of rows) {
    if (c !== lastCase) {
      lastCase = c;
      const head = el('div', 'hr-case');
      const label = entry.kind === 'guide' ? 'Guide' : entry.kind === 'tutorial' ? 'Tutorial' : `${c.id}${c.row ? ` · ${c.row}` : ''}`;
      head.append(resultPill(c.result), el('span', '', label), el('span', 'hint', c.title));
      steps.appendChild(head);
    }
    if (entry.kind === 'api') {
      // No video to jump in: the step is a plain line, its calls listed under it.
      const line = el('div', `hr-step static${failedAt.has(step) ? ' failed-here' : ''}`);
      line.append(el('span', 'at', step.at), el('span', 'pos', step.step), el('span', '', step.text));
      if (failedAt.has(step)) line.append(flag());
      steps.appendChild(line);
      const why = cause(step);
      if (why) steps.appendChild(why);
    } else {
      const row = el('button', `hr-step${failedAt.has(step) ? ' failed-here' : ''}`);
      row.type = 'button';
      row.append(el('span', 'at', step.at), el('span', 'pos', step.step), el('span', '', step.text));
      if (failedAt.has(step)) row.append(flag());
      row.addEventListener('click', () => jumpTo(entry, seconds));
      steps.appendChild(row);
      const why = cause(step);
      if (why) steps.appendChild(why);
      runMarks.push({ seconds, el: row });
    }

    const extras = stepExtras(entry, step, byRow.get(key) ?? [], c.result);
    if (!extras) continue;
    extras.dataset.key = key;
    if (open.has(key)) extras.open = true;
    steps.appendChild(extras);
  }
  if (!rows.length) {
    // Cases without steps still show their result.
    for (const c of entry.cases) {
      const head = el('div', 'hr-case');
      head.append(resultPill(c.result), el('span', '', `${c.id}${c.row ? ` · ${c.row}` : ''}`), el('span', 'hint', c.title));
      steps.appendChild(head);
    }
  }
}

/** The folded list under a step: console errors / warnings, failed requests, clicks and typing; null when none. */
function stepExtras(entry: HistoryEntry, step: HistoryStep, requests: HistoryRequest[], caseResult: string): HTMLDetailsElement | null {
  const problems = (step.console ?? []).filter((e) => e.level === 'error' || e.level === 'warn');
  const logs = (step.console ?? []).length - problems.length;
  const failed = requests.filter((r) => r.failed);
  const actions = step.actions ?? [];
  const notes = step.notes ?? [];
  if (entry.kind === 'api') return apiStepExtras(step, caseResult);
  if (!problems.length && !failed.length && !actions.length && !notes.length && !logs && !requests.length) return null;

  const errors = problems.filter((e) => e.level === 'error').length;
  const warnings = problems.length - errors;
  const parts = [
    errors && plural(errors, 'error'),
    warnings && plural(warnings, 'warning'),
    requests.length && (failed.length ? `${failed.length} of ${plural(requests.length, 'request')} failed` : plural(requests.length, 'request')),
    actions.length && `${actions.length} ${actions.length === 1 ? 'click or typing' : 'clicks and typing'}`,
    notes.length && plural(notes.length, 'note'),
    logs && plural(logs, 'log'),
  ].filter(Boolean) as string[];

  const details = el('details', `hr-extras${errors || failed.length ? ' bad' : warnings ? ' warn' : ''}`);
  details.appendChild(el('summary', '', parts.join(' · ')));
  const list = el('ul');
  type Item = { seconds: number; at: string; kind: string; text: string; detail?: string };
  const items: Item[] = [
    ...problems.map((e) => ({ seconds: parseAt(e.at), at: e.at, kind: e.level, text: e.text.split('\n')[0], detail: e.source })),
    ...failed.map((r) => ({
      seconds: r.at,
      at: formatAt(r.at),
      kind: 'request',
      text: `${r.method} ${r.status || r.error || 'failed'} ${r.url}`,
    })),
    ...actions.map((a) => ({ seconds: parseAt(a.at), at: a.at, kind: 'action', text: actionText(a) })),
    ...notes.map((n) => ({ seconds: parseAt(n.at), at: n.at, kind: 'note', text: `Note · ${n.text}` })),
  ].sort((a, b) => a.seconds - b.seconds);
  let lastAt = '';
  for (const item of items) {
    const li = el('li', item.kind);
    const at = el('button', 'at link', item.at);
    at.type = 'button';
    at.addEventListener('click', () => jumpTo(entry, item.seconds));
    // What happened at the same moment reads as one group: the time is shown on its first line only.
    if (item.at === lastAt) {
      li.classList.add('same');
      at.setAttribute('aria-label', item.at);
      at.textContent = '';
    }
    lastAt = item.at;
    li.append(at, el('span', 'text', item.text));
    if (item.detail) li.title = item.detail;
    list.appendChild(li);
  }
  if (logs) list.appendChild(el('li', 'muted', `${plural(logs, 'console.log')} more in the step log`));
  if (requests.length > failed.length) list.appendChild(el('li', 'muted', `${plural(requests.length - failed.length, 'request')} that worked, in the .har`));
  details.appendChild(list);
  return details;
}

/**
 * An API recording's step: its calls in the live view's columns (unfolded when one needs a look) and its notes.
 * "Failed" is kept for cases: a call that got an error status is red only when its case failed or was blocked; in a
 * passed case it is amber and says what was answered, since the tester saw it and passed the case.
 */
function apiStepExtras(step: HistoryStep, caseResult: string): HTMLDetailsElement | null {
  const calls = step.exchanges ?? [];
  const notes = step.notes ?? [];
  if (!calls.length && !notes.length) return null;
  const odd = calls.filter((c) => callFailed(c)).length;
  const red = odd > 0 && caseResult !== 'pass';
  const parts = [
    calls.length && (odd ? `${plural(calls.length, 'call')}, ${odd} with an error answer` : plural(calls.length, 'call')),
    notes.length && plural(notes.length, 'note'),
  ].filter(Boolean) as string[];
  const details = el('details', `hr-extras${red ? ' bad' : odd ? ' warn' : ''}`);
  details.open = odd > 0 || calls.length <= 3;
  details.appendChild(el('summary', '', parts.join(' · ')));
  const list = el('ul');
  const items = [
    ...calls.map((c) => ({ seconds: parseAt(c.at), call: c as typeof c | null, note: '', at: c.at })),
    ...notes.map((n) => ({ seconds: parseAt(n.at), call: null, note: n.text, at: n.at })),
  ].sort((a, b) => a.seconds - b.seconds);
  for (const item of items) {
    if (!item.call) {
      const li = el('li', 'note');
      li.append(el('span', 'at static', item.at), el('span', 'text', `Note · ${item.note}`));
      list.appendChild(li);
      continue;
    }
    const c = item.call;
    const bad = callFailed(c);
    const li = el('li', `call-row${bad ? (red ? ' failed' : ' odd') : ''}`);
    const status = el('span', 'status');
    status.append(icon(bad ? (red ? 'x' : 'warn') : 'check'), c.status ? String(c.status) : 'no response');
    li.append(el('span', 'at static', c.at), el('span', 'method', c.method), status, el('span', 'url', c.url), el('span', 'ms', `${c.ms} ms`));
    const more = [expectedNote(c, bad), c.error].filter(Boolean).join(' · ');
    if (more) li.append(el('span', 'more', more));
    list.appendChild(li);
  }
  details.appendChild(list);
  return details;
}

/** 83.4 → "01:23.4" */
function formatAt(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${String(m).padStart(2, '0')}:${(seconds - m * 60).toFixed(1).padStart(4, '0')}`;
}

/** Sizes the History video to its pane. */
function fitPlayer(): void {
  const video = $<HTMLVideoElement>('hr-video');
  const room = video.parentElement?.clientWidth ?? 0;
  if (!video.videoWidth || !room) return;
  const ratio = video.videoWidth / video.videoHeight;
  // As wide as the pane, unless that makes the picture taller than about a third of the window: the actions and the
  // first steps stay in view under it. The controls are a bar of their own under the picture, never over it.
  const pictureHeight = Math.min(room / ratio, Math.max(160, window.innerHeight * 0.32));
  video.style.width = `${Math.round(pictureHeight * ratio)}px`;
  video.style.height = `${Math.round(pictureHeight)}px`;
}

/** The player's own bar (as in the report): play, position, time, full screen. */
function paintPlayer(): void {
  const video = $<HTMLVideoElement>('hr-video');
  const seek = $<HTMLInputElement>('hr-seek');
  const total = isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
  const mmss = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  seek.max = String(total);
  seek.value = String(video.currentTime);
  $<HTMLSpanElement>('hr-time').textContent = `${mmss(video.currentTime)} / ${mmss(total)}`;
  $<HTMLElement>('hr-play-icon').setAttribute('href', video.paused ? '#i-play' : '#i-pause');
  $<HTMLSpanElement>('hr-play-label').textContent = video.paused ? 'Play' : 'Pause';
}
{
  const video = $<HTMLVideoElement>('hr-video');
  const toggle = () => {
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  };
  for (const name of ['loadedmetadata', 'durationchange', 'timeupdate', 'play', 'pause', 'emptied'] as const) video.addEventListener(name, paintPlayer);
  video.addEventListener('click', toggle);
  $<HTMLButtonElement>('hr-play').addEventListener('click', toggle);
  $<HTMLInputElement>('hr-seek').addEventListener('input', (event) => (video.currentTime = Number((event.target as HTMLInputElement).value)));
  $<HTMLButtonElement>('hr-full').addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void $<HTMLDivElement>('hr-player').requestFullscreen().catch(() => undefined);
  });
  // The steps' case headers stick under the action bar: its real height (it differs with the font and the width).
  const bar = $<HTMLDivElement>('hr-actions');
  new ResizeObserver(() => $<HTMLElement>('history-detail').style.setProperty('--hr-actions-h', `${Math.round(bar.getBoundingClientRect().height)}px`)).observe(bar);
}
$<HTMLVideoElement>('hr-video').addEventListener('loadedmetadata', fitPlayer);
window.addEventListener('resize', fitPlayer);

/** Highlights the step being shown while the video plays. */
$<HTMLVideoElement>('hr-video').addEventListener('timeupdate', (event) => {
  const t = (event.target as HTMLVideoElement).currentTime;
  let current: HTMLButtonElement | null = null;
  for (const mark of runMarks) if (mark.seconds <= t + 0.05) current = mark.el;
  runMarks.forEach((m) => m.el.classList.toggle('current', m.el === current));
});

/** Loads the run's cases again (from TestRail, same Examples row) into the queue. */
async function loadRunCases(entry: HistoryEntry): Promise<void> {
  const loadBtn = $<HTMLButtonElement>('hr-load');
  loadBtn.disabled = true;
  const withBg = settings?.preferences.includeBackground ?? true;
  const built: ActiveCase[] = [];
  const skipped: string[] = [];
  for (const c of entry.cases) {
    setStatus(`Loading ${c.id} from TestRail…`);
    const result = await window.recorder.testrailLoad(c.id);
    if (!result.ok || result.kind !== 'case') {
      skipped.push(c.id);
      continue;
    }
    const examples = result.feature.scenarios[0].examples;
    const rowIndex = c.row && examples ? Math.max(0, examples.rows.findIndex((r) => r[0] === c.row)) : 0;
    built.push(buildCase(result.feature, 0, rowIndex, withBg));
  }
  loadBtn.disabled = false;
  const added = addToQueue(built, `${built.length} case(s)`);
  showView('cases');
  setStatus(`${added}${skipped.length ? ` Not found in TestRail: ${skipped.join(', ')}.` : ''}`, skipped.length ? 'error' : 'ok');
}

// ---------------------------------------------------------------------------------------------------------------------
// Remote control (⚙ Settings → Allow remote control; see remote.ts). Each command goes through the same functions as
// the UI and the hotkeys, so a remote recording is identical to a manual one.

/** 'done' ends a guide; it is the Pass hotkey under the name a guide uses. */
const REMOTE_ACTIONS = ['next', 'previous', 'pause', 'pass', 'fail', 'blocked', 'done', 'stop'];

function runAction(action: HotkeyAction | 'stop'): void {
  if (view !== 'recording') return;
  if (action === 'next') goToStep(stepIndex + 1);
  else if (action === 'previous') goToStep(stepIndex - 1);
  else if (action === 'pause') togglePause();
  else if (action === 'stop') stopRecording();
  else if (action === 'note') window.recorder.noteOpen();
  else recordResult(action);
}

/**
 * A note on the step on screen (hotkey, HUD, the recording view, or remote control): kept in the step log under that
 * step, and shown above the step card in the video for a few seconds. One line, at most NOTE_MAX_LENGTH characters.
 */
function addNote(raw: string): { ok: true; note: string; step: string } | { ok: false; error: string } {
  const text = raw.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX_LENGTH);
  if (!text) return { ok: false, error: 'The note is empty' };
  if (!isRecording() || !activeCase) return { ok: false, error: 'Not recording' };
  const step = loggedCases[loggedCases.length - 1]?.steps.at(-1);
  if (!step) return { ok: false, error: 'No step on screen yet' };
  (step.notes ??= []).push({ text, atMs: elapsedMs() });
  noteShown = { text, until: Date.now() + NOTE_MS };
  return { ok: true, note: text, step: `${step.section} ${step.position}/${step.total}` };
}

function remoteStatus(): Record<string, unknown> {
  const step = activeCase?.steps[stepIndex];
  const guide = activeCase?.guide ?? (loggedCases[0]?.guide || queue.some((c) => c.guide));
  const saved = view === 'done' && !compressing ? lastSavedPath : null;
  return {
    ok: true,
    view,
    kind: guide ? 'guide' : 'cases',
    api: apiRun || (lastRunApi && !activeCase),
    recording: isRecording(),
    countdown: countdownUntil > 0,
    paused,
    compressing,
    case: activeCase ? { label: activeCase.label, title: activeCase.title, number: runIndex + 1, of: runCases.length } : null,
    step: activeCase && step ? { number: stepIndex + 1, of: activeCase.steps.length, keyword: step.keyword, text: step.text } : null,
    results: loggedCases.map((c) => ({ id: c.id, row: c.row, title: c.title, result: c.result })),
    saved,
    chapters: saved && guide ? saved.replace(/\.mp4$/, '.md') : null,
    card: currentCard()?.title ?? null,
    ...(apiRun ? { calls: { step: loggedCases[loggedCases.length - 1]?.steps.at(-1)?.exchanges?.length ?? 0, total: apiCallCount } } : {}),
    testrail: testrailOutcome,
    // What the Done screen and the status line would show someone looking at the window.
    lastSave,
    error: lastError,
  };
}

/**
 * Picks the window by title, then loads the feature, queues every scenario (every Examples row) and starts recording.
 * The window is checked first, so a call that fails leaves the loaded case and the queue as they were.
 */
async function remoteRecord(args: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (view === 'recording') return { ok: false, error: 'Already recording' };
  if (compressing) return { ok: false, error: 'The previous video is still being saved; check the status again in a moment' };
  const feature = args.feature as GherkinFeature;
  if (!feature.scenarios.length) return { ok: false, error: 'The feature has no Scenario' };
  if (args.api === true) return remoteApiRecord(feature, args);

  let source: CaptureSource | undefined;
  if (typeof args.tab === 'string') {
    // A browser tab (headless or not): only the tabs are listed, so no screen capture is involved at all.
    const wanted = args.tab.toLowerCase();
    const tabs = await window.recorder.listTabs();
    source = tabs.find((t) => t.name.toLowerCase().includes(wanted) || (t.url ?? '').toLowerCase().includes(wanted));
    if (!source) {
      return { ok: false, error: `No browser tab title or URL contains "${args.tab}" (debugging port ${settings?.preferences.browserPort})`, tabs: tabs.map((t) => `${t.name} · ${t.url}`) };
    }
  } else {
    // pick (Wayland, asked for on purpose): listing opens the system picker; what the person chose there is recorded.
    await loadSources(args.pick === true);
    const wanted = String(args.window ?? '').toLowerCase();
    const screens = allSources.filter((s) => s.kind !== 'tab');
    // sourceId: the one source the person allowed in Rasto's dialog (no HUD); nothing else may be recorded instead.
    source = typeof args.sourceId === 'string'
      ? allSources.find((s) => s.id === args.sourceId)
      : args.pick === true
        ? screens[0]
        : screens.find((s) => s.name.toLowerCase().includes(wanted));
    if (!source && args.pick === true) return { ok: false, error: 'Nothing was chosen in the system picker' };
    if (!source) {
      return { ok: false, error: `No window or screen title contains "${args.window}"`, windows: allSources.filter((s) => s.kind !== 'tab').map((s) => s.name) };
    }
  }
  selectedSource = source;
  // A preview of another source may still be running: capture this one.
  await startPreview();
  if (!previewing()) return { ok: false, error: `Could not capture "${source.name}"` };

  await queueForRemote(feature, args);
  remoteHud = args.hud !== false;
  await startRecording();
  remoteHud = true;
  if (!activeCase) return { ok: false, error: `Could not start recording "${source.name}"` };
  return { ok: true, cases: queue.map((c) => c.label), ...(source.kind === 'tab' ? { tab: source.name } : { window: source.name }) };
}

/** Queues every scenario (every Examples row) of `feature` and fills the ③ fields as asked, for a remote recording. */
async function queueForRemote(feature: GherkinFeature, args: Record<string, unknown>): Promise<void> {
  useFeature(feature, String(args.source));
  const withBackground = settings?.preferences.includeBackground ?? true;
  // Several features: cases loaded from TestRail (rasto record --testrail C101,C102 or R100), one feature each.
  const features = Array.isArray(args.features) ? (args.features as GherkinFeature[]) : [feature];
  autoQueued = false;
  queue = features.flatMap((f) => f.scenarios.flatMap((scenario, i) =>
    (scenario.examples?.rows.length ? scenario.examples.rows : [null]).map((_, row) => buildCase(f, i, row, withBackground)),
  ));
  renderQueue();
  // Starting saves what the ③ fields hold, so fill them: the current output, with the subject/config asked for.
  applyOutputPreview(await window.recorder.previewOutput());
  if (typeof args.subject === 'string') $<HTMLInputElement>('out-subject').value = args.subject;
  if (typeof args.config === 'string') $<HTMLInputElement>('out-config').value = args.config;
  // Posting to TestRail only when the caller asks: a remote run never inherits a run typed in the UI.
  $<HTMLInputElement>('out-run').value = typeof args.run === 'string' ? args.run : '';
  $<HTMLInputElement>('out-post').checked = true;
}

/** rasto_record { api: true }: no window or tab, it starts at once. */
async function remoteApiRecord(feature: GherkinFeature, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  stopPreview();
  await queueForRemote(feature, args);
  await startApiRecording();
  if (!apiRun) return { ok: false, error: 'Could not start the API recording' };
  return {
    ok: true,
    api: true,
    cases: queue.map((c) => c.label),
    step: activeCase ? `${activeCase.steps[0]?.keyword ?? ''} ${activeCase.steps[0]?.text ?? ''}`.trim() : null,
    hint: 'Send each request with rasto_request (logged under the current step), add notes with rasto_note, move on with rasto_control next, close each case with pass / fail / blocked.',
  };
}

/** Why an action would be ignored right now (the hotkeys ignore it silently; a remote caller gets told). */
function ignoredBecause(action: string): string | null {
  if (countdownUntil) return 'the countdown is still running';
  if (apiRun && action === 'pause') return 'an API recording has no video to pause';
  if (finishing) return 'the last case is closed and the video is being finished';
  if (paused && ['next', 'previous', 'pass', 'fail', 'blocked', 'done'].includes(action)) return 'the recording is paused';
  if (activeCase?.guide && (action === 'fail' || action === 'blocked')) return 'a guide ends with Done (done or pass), not Fail or Blocked';
  if (!activeCase?.guide && action === 'done') return 'done ends a guide; close a test case with pass, fail or blocked';
  if (action === 'next' && activeCase && stepIndex >= activeCase.steps.length - 1) return 'this is already the last step';
  if (action === 'previous' && stepIndex === 0) return 'this is already the first step';
  return null;
}

async function answerRemote(request: RemoteRequest): Promise<unknown> {
  if (request.command === 'status') return remoteStatus();
  if (request.command === 'record') return remoteRecord(request.args);
  if (request.command === 'note') {
    const noted = addNote(String(request.args.text ?? ''));
    return apiRun && noted.ok ? { ...apiAnswer(), note: noted.note } : noted;
  }
  if (request.command === 'exchange') return addExchange(request.args);
  if (request.command === 'retry-save') {
    if (!retrySave || view !== 'done' || compressing) return { ok: false, error: 'Nothing to try again: the last save did not fail (see lastSave in the status, or rasto unsaved)' };
    await retrySave();
    return { ...remoteStatus(), ok: lastSave?.ok === true };
  }
  if (request.command === 'post-testrail') {
    if (view === 'recording' || compressing) return { ok: false, error: 'Wait until the recording is saved' };
    if (loggedCases.some((c) => c.guide)) return { ok: false, error: 'A guide has no results to post' };
    await postToTestRail(String(request.args.run));
    return { ok: testrailOutcome?.state === 'done', testrail: testrailOutcome };
  }

  const action = String(request.args.action);
  if (!REMOTE_ACTIONS.includes(action)) return { ok: false, error: `Unknown action "${action}"; use ${REMOTE_ACTIONS.join(', ')}` };
  if (view !== 'recording') return { ok: false, error: 'Not recording', view };
  const ignored = action === 'stop' ? null : ignoredBecause(action);
  if (ignored) return { ...remoteStatus(), ok: false, error: `Ignored: ${ignored}` };
  const api = apiRun;
  const closing = activeCase && ['pass', 'fail', 'blocked'].includes(action) ? activeCase.label : null;
  runAction(action === 'done' ? 'pass' : (action as HotkeyAction | 'stop'));
  if (api) return apiAnswer(closing ? { case: closing, result: action } : undefined);
  return remoteStatus();
}

/**
 * rasto_control and rasto_note during an API recording: where it is now, in a line an agent can read between calls
 * (rasto_status has the rest). `result` is the case a pass / fail / blocked just closed; `ended` once the last one was.
 */
function apiAnswer(result?: { case: string; result: string }): Record<string, unknown> {
  const step = activeCase?.steps[stepIndex];
  return {
    ok: true,
    case: activeCase?.label ?? null,
    step: step ? `${step.keyword} ${step.text}`.trim() : null,
    stepIndex: activeCase ? stepIndex + 1 : null,
    steps: activeCase?.steps.length ?? null,
    ...(result ? { result } : {}),
    ...(apiRun ? {} : { ended: true }),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Settings dialog

function renderHotkeys(failed: HotkeyAction[] = []): void {
  if (!settings) return;
  const hotkeys = settings.hotkeys;
  const container = $<HTMLDivElement>('hotkeys');
  container.innerHTML = '';
  (Object.keys(HOTKEY_LABELS) as HotkeyAction[]).forEach((action) => {
    const capturing = capturingAction === action;
    const row = el('div', `hotkey${failed.includes(action) ? ' failed' : ''}`);
    const key = el('span', `keys-cell${capturing ? ' capturing' : ''}`);
    if (capturing) key.textContent = 'Press the keys…';
    else key.append(...keycaps(hotkeys[action]));
    const change = el('button', '', capturing ? 'Cancel' : 'Change');
    change.type = 'button';
    change.setAttribute('aria-label', capturing ? `Cancel changing the hotkey for ${HOTKEY_LABELS[action]}` : `Change the hotkey for ${HOTKEY_LABELS[action]}`);
    change.addEventListener('click', () => {
      capturingAction = capturing ? null : action;
      renderHotkeys();
    });
    row.append(el('span', '', HOTKEY_LABELS[action]), key, change);
    container.appendChild(row);
  });
}

function showTestRailInfo(info: TestRailInfo, message = '', kind: 'info' | 'ok' | 'error' = 'info'): void {
  $<HTMLInputElement>('tr-url').value = info.url;
  $<HTMLInputElement>('tr-user').value = info.user;
  const key = $<HTMLInputElement>('tr-key');
  key.value = '';
  key.placeholder = info.hasKey ? '•••••••• saved (type to replace)' : 'Paste your TestRail API key';
  const sourceText = {
    settings: 'Using the details saved here.',
    environment: 'Using the TESTRAIL_* environment variables (start-up terminal). Save details here to use them from the Dock too.',
    none: 'Not set up yet.',
  }[info.source];
  const state = $<HTMLSpanElement>('tr-state');
  state.textContent = message || (info.encryption ? sourceText : `${sourceText} The system keychain is unavailable, so the key can't be saved.`);
  state.dataset.kind = kind;
}

async function saveTestRail(): Promise<boolean> {
  const apiKey = $<HTMLInputElement>('tr-key').value.trim();
  const result = await window.recorder.setTestRail({
    url: $<HTMLInputElement>('tr-url').value,
    user: $<HTMLInputElement>('tr-user').value,
    // Empty field keeps the stored key.
    apiKey: apiKey || undefined,
  });
  if (result.ok) showTestRailInfo(result.info, 'Saved. The API key is stored encrypted in the system keychain.', 'ok');
  else showTestRailInfo(result.info, result.error, 'error');
  return result.ok;
}

function showRumoInfo(info: RumoInfo, message = '', kind: 'info' | 'ok' | 'error' = 'info'): void {
  $<HTMLInputElement>('rumo-url').value = info.url;
  $<HTMLInputElement>('rumo-project').value = info.project;
  const token = $<HTMLInputElement>('rumo-token');
  token.value = '';
  token.placeholder = info.hasToken ? '•••••••• saved (type to replace)' : 'A token from your Rumo account page';
  const state = $<HTMLSpanElement>('rumo-state');
  state.textContent =
    message ||
    (info.url && info.project && info.hasToken
      ? 'Saved recordings can be sent from the Done screen.'
      : info.encryption
        ? 'Not set up yet.'
        : "The system keychain is unavailable, so the token can't be saved.");
  state.dataset.kind = kind;
}

async function saveRumo(): Promise<boolean> {
  const token = $<HTMLInputElement>('rumo-token').value.trim();
  const result = await window.recorder.setRumo({
    url: $<HTMLInputElement>('rumo-url').value,
    project: $<HTMLInputElement>('rumo-project').value,
    // Empty field keeps the stored token.
    token: token || undefined,
  });
  if (result.ok) showRumoInfo(result.info, 'Saved. The token is stored encrypted in the system keychain.', 'ok');
  else showRumoInfo(result.info, result.error, 'error');
  return result.ok;
}

/** Opens Settings at the top, or at a section (set-testrail…). */
async function openSettings(section = 'set-hotkeys'): Promise<void> {
  const loaded = await window.recorder.getSettings();
  settings = loaded.settings;
  renderHotkeys(loaded.failed);
  $<HTMLElement>('settings-root').textContent = settings.output.root;
  $<HTMLInputElement>('max-mb').value = String(settings.preferences.maxMb);
  $<HTMLInputElement>('pref-bg').checked = settings.preferences.includeBackground;
  $<HTMLInputElement>('countdown').value = String(settings.preferences.countdownSec);
  $<HTMLSelectElement>('label-corner').value = settings.preferences.labelCorner;
  $<HTMLInputElement>('pref-remote').checked = settings.preferences.remoteControl;
  $<HTMLInputElement>('pref-console').checked = settings.preferences.browserConsole;
  $<HTMLInputElement>('pref-network').checked = settings.preferences.browserNetwork;
  $<HTMLInputElement>('pref-secrets').checked = settings.preferences.keepSecrets;
  $<HTMLInputElement>('browser-port').value = String(settings.preferences.browserPort);
  $<HTMLInputElement>('pref-clips').checked = settings.preferences.clips;
  $<HTMLInputElement>('pref-input').checked = settings.preferences.showInput;
  $<HTMLInputElement>('pref-blur').checked = settings.preferences.blurSensitive;
  $<HTMLInputElement>('failure-clip').value = String(settings.preferences.failureClipSec);
  showTestRailInfo(await window.recorder.getTestRail());
  showRumoInfo(await window.recorder.getRumo());
  const dialog = $<HTMLDialogElement>('settings');
  if (!dialog.open) dialog.showModal();
  showSettingsSection(section);
}

/** Scrolls Settings to a section and marks it in the list on the left. */
/** Settings shows one section at a time: the one named in the list on the left, which is marked there. */
function showSettingsSection(id: string): void {
  const body = $<HTMLDivElement>('settings-body');
  if (!document.getElementById(id)) return;
  body.querySelectorAll<HTMLElement>(':scope > section').forEach((section) => (section.hidden = section.id !== id));
  body.scrollTop = 0;
  document.querySelectorAll<HTMLButtonElement>('.settings-nav button').forEach((b) => {
    if (b.dataset.section === id) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
  });
}

document.querySelectorAll<HTMLButtonElement>('.settings-nav button').forEach((b) =>
  b.addEventListener('click', () => showSettingsSection(b.dataset.section ?? '')));

document.addEventListener('keydown', async (event) => {
  if (!capturingAction || !settings) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.key === 'Escape') {
    capturingAction = null;
    renderHotkeys();
    return;
  }
  const accelerator = acceleratorFromEvent(event);
  if (!accelerator) return;
  if (!/(Control|Alt|Command|Super)\+/.test(accelerator)) {
    setStatus('A hotkey needs Ctrl, Alt or Cmd, so it does not fire while you type.', 'error');
    return;
  }
  const action = capturingAction;
  capturingAction = null;
  const result = await window.recorder.setHotkey(action, accelerator);
  settings.hotkeys = result.settings.hotkeys;
  renderHotkeys();
  setStatus(
    result.ok ? `${HOTKEY_LABELS[action]}: ${prettyAccelerator(accelerator)}` : `${HOTKEY_LABELS[action]}: ${result.error}`,
    result.ok ? 'ok' : 'error',
  );
}, true);

// ---------------------------------------------------------------------------------------------------------------------
// Wiring

$<HTMLButtonElement>('next').addEventListener('click', goNext);
$<HTMLButtonElement>('back').addEventListener('click', goBack);
document.querySelectorAll<HTMLButtonElement>('.stepper-item').forEach((item) =>
  item.addEventListener('click', () => {
    const from = FLOW.indexOf(view);
    const to = FLOW.indexOf(item.dataset.goto as View);
    // Forward only through steps that are complete.
    for (let i = from; i < to; i++) {
      const problem = canLeave(FLOW[i]);
      if (problem) {
        setStatus(problem, 'error');
        return;
      }
    }
    if (view === 'cases' && to > 0) queueLoadedCaseIfEmpty();
    showView(FLOW[to]);
  }),
);

$<HTMLInputElement>('case-input').addEventListener('keydown', (event) => {
  if (event.key === 'Enter') void loadInput($<HTMLInputElement>('case-input').value);
});
$<HTMLButtonElement>('case-load').addEventListener('click', () => void loadInput($<HTMLInputElement>('case-input').value));
$<HTMLInputElement>('run-filter').addEventListener('input', renderRunTests);
$<HTMLButtonElement>('open-feature').addEventListener('click', async () => {
  const result = await window.recorder.openFeature();
  if (!result.ok) {
    if (result.error) setStatus(result.error, 'error');
    return;
  }
  useFeature(result.feature, result.path.split(/[\\/]/).pop() ?? 'Feature file');
});
$<HTMLButtonElement>('toggle-paste').addEventListener('click', () => {
  const box = $<HTMLDivElement>('paste-box');
  box.hidden = !box.hidden;
  showNotice('cases-notice', '');
  renderCaseCard();
  if (!box.hidden) $<HTMLTextAreaElement>('paste-text').focus();
});
$<HTMLButtonElement>('paste-use').addEventListener('click', async () => {
  // Text that isn't steps is refused here, next to it, and kept so it can be fixed.
  const text = $<HTMLTextAreaElement>('paste-text');
  const error = $<HTMLDivElement>('paste-error');
  const result = text.value.trim() ? await window.recorder.parseSteps(text.value) : null;
  const noSteps = result?.ok && featureProblem(result.feature);
  const problem = !result ? 'Nothing pasted yet.' : !result.ok ? result.error
    : noSteps ? `${noSteps} Start each line with Given, When, Then, And or But, or write a guide: a "# Title" and a numbered list.` : '';
  error.textContent = problem;
  error.hidden = !problem;
  if (problem) {
    setStatus('');
    text.setAttribute('aria-invalid', 'true');
    text.focus();
    return;
  }
  text.removeAttribute('aria-invalid');
  if (result?.ok) useFeature(result.feature, 'Pasted steps');
});
// The four ways to start, on the empty Cases screen, do what the controls above them do.
$<HTMLButtonElement>('start-testrail').addEventListener('click', async () => {
  const info = await window.recorder.getTestRail();
  if (info.source === 'none') void openSettings('set-testrail');
  else $<HTMLInputElement>('case-input').focus();
});
$<HTMLButtonElement>('start-feature').addEventListener('click', () => $<HTMLButtonElement>('open-feature').click());
$<HTMLButtonElement>('start-paste').addEventListener('click', () => $<HTMLButtonElement>('toggle-paste').click());
$<HTMLButtonElement>('start-tutorial').addEventListener('click', () => $<HTMLButtonElement>('open-tutorial').click());
$<HTMLButtonElement>('pick-system').addEventListener('click', () => {
  void loadSources(true);
});
$<HTMLButtonElement>('copy-chrome').addEventListener('click', async () => {
  await window.recorder.copyText($<HTMLElement>('chrome-command').textContent ?? '');
  setStatus('Command copied.', 'ok');
});
$<HTMLInputElement>('out-run').addEventListener('input', () => {
  // A new run starts with posting on: turning it off is said for one run, not remembered for the next.
  $<HTMLInputElement>('out-post').checked = true;
  renderRunState();
});
$<HTMLInputElement>('out-post').addEventListener('change', renderRunState);
$<HTMLSelectElement>('scenario-select').addEventListener('change', (event) => {
  scenarioIndex = Number((event.target as HTMLSelectElement).value);
  rowIndex = 0;
  renderCaseCard();
});
$<HTMLInputElement>('include-bg').addEventListener('change', renderCaseCard);
$<HTMLButtonElement>('add-queue').addEventListener('click', () => {
  const c = currentCase();
  if (!c) return;
  setStatus(addToQueue([c], c.guide ? c.title : shownId(c.label)), 'ok');
});
$<HTMLButtonElement>('add-all-rows').addEventListener('click', () => {
  const feature = loadedFeature;
  if (!feature) return;
  const rows = feature.scenarios[scenarioIndex].examples?.rows ?? [];
  const withBg = $<HTMLInputElement>('include-bg').checked;
  setStatus(addToQueue(rows.map((_, i) => buildCase(feature, scenarioIndex, i, withBg)), `${rows.length} rows`), 'ok');
});
$<HTMLButtonElement>('clear-queue').addEventListener('click', () => {
  queue = [];
  renderQueue();
});

$<HTMLInputElement>('source-filter').addEventListener('input', renderSources);
$<HTMLButtonElement>('refresh-sources').addEventListener('click', () => void loadSources());

$<HTMLInputElement>('out-subject').addEventListener('change', () => void saveOutput());
$<HTMLInputElement>('out-config').addEventListener('change', () => void saveOutput());
$<HTMLButtonElement>('change-root').addEventListener('click', () => void changeRoot());

$<HTMLButtonElement>('step-prev').addEventListener('click', () => goToStep(stepIndex - 1));
$<HTMLButtonElement>('step-next').addEventListener('click', () => goToStep(stepIndex + 1));
$<HTMLButtonElement>('res-pass').addEventListener('click', () => recordResult('pass'));
$<HTMLButtonElement>('res-fail').addEventListener('click', () => recordResult('fail'));
$<HTMLButtonElement>('res-blocked').addEventListener('click', () => recordResult('blocked'));
$<HTMLButtonElement>('pause').addEventListener('click', togglePause);
$<HTMLButtonElement>('stop').addEventListener('click', stopRecording);

$<HTMLButtonElement>('retry-save').addEventListener('click', () => void retrySave?.());
$<HTMLButtonElement>('show-folder').addEventListener('click', () => void window.recorder.reveal(lastSavedPath));
$<HTMLButtonElement>('open-report').addEventListener('click', async () => {
  if (!lastLog) return;
  const opened = await window.recorder.historyReport(lastLog);
  if (!opened.ok) setStatus(`Could not open the report: ${opened.error}`, 'error');
});
$<HTMLButtonElement>('record-again').addEventListener('click', () => {
  loggedCases = [];
  showView('source');
});
$<HTMLButtonElement>('new-run').addEventListener('click', () => {
  loggedCases = [];
  queue = [];
  renderQueue();
  showView('cases');
});

$<HTMLButtonElement>('open-settings').addEventListener('click', () => void openSettings());
$<HTMLButtonElement>('open-history').addEventListener('click', () => void openHistory());
$<HTMLInputElement>('history-filter').addEventListener('input', renderHistoryList);
$<HTMLSelectElement>('history-result').addEventListener('change', renderHistoryList);
$<HTMLSelectElement>('history-kind').addEventListener('change', renderHistoryList);
$<HTMLButtonElement>('history-refresh').addEventListener('click', () => void openHistory());
$<HTMLButtonElement>('hr-show').addEventListener('click', () => selectedRun && void window.recorder.reveal(selectedRun.video || selectedRun.log));
$<HTMLButtonElement>('hr-report').addEventListener('click', async () => {
  if (!selectedRun) return;
  const result = await window.recorder.historyReport(selectedRun.log);
  if (!result.ok) setStatus(`Could not open the report: ${result.error}`, 'error');
});
$<HTMLButtonElement>('hr-copy').addEventListener('click', async () => {
  if (!selectedRun) return;
  await window.recorder.copyText(selectedRun.video || selectedRun.log);
  setStatus('Path copied.', 'ok');
});
$<HTMLButtonElement>('hr-load').addEventListener('click', () => selectedRun && void loadRunCases(selectedRun));
$<HTMLButtonElement>('settings-change-root').addEventListener('click', () => void changeRoot());
$<HTMLInputElement>('max-mb').addEventListener('change', async (event) => {
  const value = Math.max(5, Math.min(500, Number((event.target as HTMLInputElement).value) || 50));
  settings = await window.recorder.setPreferences({ maxMb: value });
});
$<HTMLInputElement>('countdown').addEventListener('change', async (event) => {
  const value = Math.max(0, Math.min(10, Math.round(Number((event.target as HTMLInputElement).value) || 0)));
  (event.target as HTMLInputElement).value = String(value);
  settings = await window.recorder.setPreferences({ countdownSec: value });
});
$<HTMLSelectElement>('label-corner').addEventListener('change', async (event) => {
  const value = (event.target as HTMLSelectElement).value === 'right' ? 'right' : 'left';
  settings = await window.recorder.setPreferences({ labelCorner: value });
});
$<HTMLInputElement>('pref-bg').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ includeBackground: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('pref-remote').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ remoteControl: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('pref-console').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ browserConsole: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('pref-blur').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ blurSensitive: (event.target as HTMLInputElement).checked });
  // The tab being previewed picks it up when its stream restarts.
  if (tabStreaming && !isRecording()) void startPreview();
});
$<HTMLInputElement>('pref-input').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ showInput: (event.target as HTMLInputElement).checked });
  // The tab being previewed picks it up when its stream restarts.
  if (tabStreaming && !isRecording()) void startPreview();
});
$<HTMLInputElement>('pref-clips').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ clips: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('failure-clip').addEventListener('change', async (event) => {
  const value = Math.max(0, Math.min(300, Math.round(Number((event.target as HTMLInputElement).value) || 0)));
  (event.target as HTMLInputElement).value = String(value);
  settings = await window.recorder.setPreferences({ failureClipSec: value });
});
$<HTMLInputElement>('pref-network').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ browserNetwork: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('pref-secrets').addEventListener('change', async (event) => {
  settings = await window.recorder.setPreferences({ keepSecrets: (event.target as HTMLInputElement).checked });
});
$<HTMLInputElement>('browser-port').addEventListener('change', async (event) => {
  const value = Math.round(Number((event.target as HTMLInputElement).value));
  const port = value >= 1024 && value <= 65535 ? value : 9222;
  (event.target as HTMLInputElement).value = String(port);
  settings = await window.recorder.setPreferences({ browserPort: port });
  allSources = [];
});
$<HTMLButtonElement>('tr-save').addEventListener('click', () => void saveTestRail());
$<HTMLButtonElement>('rumo-save').addEventListener('click', () => void saveRumo());
$<HTMLButtonElement>('rumo-test').addEventListener('click', async () => {
  if (!(await saveRumo())) return;
  const result = await window.recorder.testRumo();
  if (result.ok) showRumoInfo(result.info, `Connected: ${result.project}.`, 'ok');
  else showRumoInfo(result.info, result.error, 'error');
});
$<HTMLButtonElement>('tr-test').addEventListener('click', async () => {
  // Test what is typed: save first if anything changed.
  if (!(await saveTestRail())) return;
  const state = $<HTMLSpanElement>('tr-state');
  state.textContent = 'Connecting…';
  state.dataset.kind = 'info';
  const result = await window.recorder.testTestRail();
  if (result.ok) showTestRailInfo(result.info, 'Connected to TestRail.', 'ok');
  else showTestRailInfo(result.info, result.error, 'error');
});
$<HTMLDialogElement>('settings').addEventListener('close', () => {
  capturingAction = null;
});

window.recorder.onHotkey(runAction);
window.recorder.onNoteFocus(() => $<HTMLInputElement>('note-text').focus());
window.recorder.onNoteAdd((text) => {
  const added = addNote(text);
  if (!added.ok) setStatus(`Note not added: ${added.error}`, 'error');
});
$<HTMLFormElement>('note-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = $<HTMLInputElement>('note-text');
  const added = addNote(input.value);
  if (added.ok) {
    input.value = '';
    input.blur();
    setStatus(`Note added to ${added.step}.`, 'ok');
  } else setStatus(`Note not added: ${added.error}`, 'error');
});

window.recorder.onRemoteCommand(async (request) => {
  let result: unknown;
  try {
    result = await answerRemote(request);
  } catch (error) {
    result = { ok: false, error: (error as Error).message };
  }
  window.recorder.remoteReply(request.id, result);
});

window.recorder.onRecordingLost(recordingLost);
// Changed by `rasto config` while Rasto runs: use the new values from now on.
window.recorder.onSettingsChanged((changed) => {
  settings = changed;
});

// ---------------------------------------------------------------------------------------------------------------------
// Tutorials: a script.json opened in ① Cases (Check, Render), and the progress line of a check or render, whether it
// was started here or by an agent over the remote API.

let tutorialScript: TutorialScriptInfo | null = null;

function renderTutorialCard(): void {
  const card = $<HTMLDivElement>('tutorial-card');
  card.hidden = !tutorialScript;
  renderCaseCard();
  if (!tutorialScript) return;
  $<HTMLDivElement>('tutorial-title').textContent = tutorialScript.title;
  $<HTMLDivElement>('tutorial-path').textContent = tutorialScript.script;
  const steps = tutorialScript.parts.reduce((sum, part) => sum + part.steps, 0);
  $<HTMLDivElement>('tutorial-parts').textContent = `${plural(tutorialScript.parts.length, 'part')}, ${plural(steps, 'step')}: ${tutorialScript.parts.map((p) => p.title).join(' · ')}`;
  $<HTMLInputElement>('tutorial-base').value = tutorialScript.baseUrl;
  $<HTMLDivElement>('tutorial-check-result').hidden = true;
}

function tutorialBase(): string | undefined {
  const value = $<HTMLInputElement>('tutorial-base').value.trim();
  return value && value !== tutorialScript?.baseUrl ? value : undefined;
}

function setTutorialBusy(busy: boolean): void {
  $<HTMLButtonElement>('tutorial-check').disabled = busy;
  $<HTMLButtonElement>('tutorial-render').disabled = busy;
}

$<HTMLButtonElement>('open-tutorial').addEventListener('click', async () => {
  const result = await window.recorder.tutorialOpen();
  if (!result.ok) {
    if ('error' in result && result.error) setStatus(result.error, 'error');
    return;
  }
  tutorialScript = result;
  renderTutorialCard();
  setStatus(`Opened the tutorial script "${result.title}". Check it, then render it.`, 'ok');
  $<HTMLButtonElement>('tutorial-check').focus();
});

$<HTMLButtonElement>('tutorial-check').addEventListener('click', async () => {
  if (!tutorialScript) return;
  const box = $<HTMLDivElement>('tutorial-check-result');
  setTutorialBusy(true);
  setStatus('Checking the script: every step in a hidden Chrome…');
  try {
    const result = await window.recorder.tutorialCheck(tutorialScript.script, tutorialBase());
    box.innerHTML = '';
    box.hidden = false;
    if (result.ok === false && !result.steps) {
      box.append(el('div', 'notice', result.error ?? 'The check failed.'));
      setStatus(`Check failed: ${result.error ?? ''}`, 'error');
      return;
    }
    box.append(el('b', '', result.summary ?? ''));
    if (result.setup?.status === 'error') box.append(el('div', 'notice', `Setup failed: ${result.setup.error}`));
    // Problems first, in full; the steps that ran fine folded away.
    const list = el('ol');
    const passed = el('ol');
    for (const step of result.steps ?? []) {
      const item = el('li');
      item.dataset.status = step.status;
      const mark = step.status === 'ok' ? '✓' : step.status === 'error' ? '✗' : '–';
      item.append(document.createTextNode(`${mark} ${step.id}${step.status === 'skipped' ? ' (skipped)' : ''}${step.error ? `: ${step.error}` : ''}`));
      for (const warning of step.warnings ?? []) item.append(el('div', 'warn', warning));
      if (step.status === 'skipped') continue;
      (step.status === 'ok' && !step.warnings?.length ? passed : list).append(item);
    }
    if (list.childElementCount) box.append(list);
    const skipped = (result.steps ?? []).filter((step) => step.status === 'skipped').length;
    if (skipped) box.append(el('div', 'hint', `${plural(skipped, 'step')} after it skipped: they depend on it.`));
    if (passed.childElementCount) {
      const fold = el('details');
      fold.append(el('summary', '', `${plural(passed.childElementCount, 'step')} ran without a problem`), passed);
      box.append(fold);
    }
    if (result.folder) box.append(el('div', 'hint', `Screenshots: ${result.folder}`));
    setStatus(result.ok ? `Check passed. ${result.summary ?? ''}` : `Check found a problem. ${result.summary ?? ''}`, result.ok ? 'ok' : 'error');
  } finally {
    setTutorialBusy(false);
  }
});

$<HTMLButtonElement>('tutorial-render').addEventListener('click', async () => {
  if (!tutorialScript) return;
  const result = await window.recorder.tutorialRender(tutorialScript.script, tutorialBase());
  if (!result.ok) setStatus(`Could not start the render: ${result.error}`, 'error');
  else setStatus('Rendering in the background; the line at the top shows how far it is.', 'ok');
});

const STAGE_LABEL: Record<string, string> = {
  queued: 'waiting for the job before it',
  check: 'checking the steps',
  capture: 'capturing the app',
  voice: 'recording the narration',
  compose: 'editing the video',
};

let lastJobAnnounced = '';
let finishedRender: TutorialJob | null = null;

window.recorder.onTutorialJob((job) => {
  const line = $<HTMLDivElement>('job-line');
  const percent = Math.round(job.progress * 100);
  const title = job.title ? `“${job.title}”` : 'the tutorial';
  line.hidden = false;
  const check = job.result?.check as { ok?: boolean; summary?: string } | undefined;
  const checkFailed = job.kind === 'check' && job.state === 'done' && check?.ok === false;
  line.dataset.state = checkFailed ? 'error' : job.state;
  let text: string;
  if (job.state === 'error') text = `${job.kind === 'check' ? 'Check' : 'Render'} of ${title} failed: ${job.error ?? ''}`;
  else if (job.state === 'done') {
    const length = job.result?.plan && typeof job.result.plan === 'object' ? (job.result.plan as { length?: number }).length : undefined;
    text = job.kind === 'check' ? (checkFailed ? `Check of ${title} found a problem: ${check?.summary ?? ''}` : `Checked ${title}: ${check?.summary ?? 'all steps ran'}`) : `Rendered ${title}${length ? ` (${Math.floor(length / 60)}:${String(Math.round(length % 60)).padStart(2, '0')})` : ''}.`;
  } else text = `${job.kind === 'check' ? 'Checking' : 'Rendering'} ${title}: ${STAGE_LABEL[job.stage] ?? job.stage}`;
  $<HTMLSpanElement>('job-text').textContent = text;
  const bar = $<HTMLProgressElement>('job-progress');
  bar.hidden = job.state === 'done' || job.state === 'error';
  bar.value = job.progress;
  $<HTMLSpanElement>('job-percent').textContent = bar.hidden ? '' : `${percent}%`;
  finishedRender = job.state === 'done' && job.kind === 'render' && job.result?.video ? job : null;
  $<HTMLButtonElement>('job-open').hidden = !finishedRender;
  $<HTMLButtonElement>('job-dismiss').hidden = job.state === 'running' || job.state === 'queued';
  // Screen readers hear the changes of stage and the end, not every percent.
  const said = `${job.job}:${job.state}:${job.stage}`;
  if (said !== lastJobAnnounced) {
    lastJobAnnounced = said;
    announce(text);
  }
});

$<HTMLButtonElement>('job-dismiss').addEventListener('click', () => {
  $<HTMLDivElement>('job-line').hidden = true;
});
$<HTMLButtonElement>('job-open').addEventListener('click', async () => {
  const video = finishedRender?.result?.video;
  await openHistory();
  const entry = historyEntries.find((e) => e.video === video);
  if (entry) selectRun(entry);
});
window.recorder.onHistoryChanged(() => {
  if (view === 'history') void openHistory();
});

window.recorder.onCompressProgress(({ fraction, preset }) => {
  $<HTMLProgressElement>('progress').value = fraction;
  if (preset === 'B') $<HTMLDivElement>('done-sub').textContent = 'Still above the size limit, re-encoding smaller…';
  if (preset === 'steps') $<HTMLDivElement>('done-sub').textContent = 'Adding the steps as chapters and subtitles…';
  if (preset === 'clips') $<HTMLDivElement>('done-sub').textContent = 'Cutting the clips…';
});

void (async () => {
  void renderUnsaved();
  const loaded = await window.recorder.getSettings();
  settings = loaded.settings;
  if (loaded.failed.length) {
    setStatus(
      `Some hotkeys could not be registered (${loaded.failed.map((a) => HOTKEY_LABELS[a]).join(', ')}). Change them in Settings.`,
      'error',
    );
  }
  renderQueue();
  renderCaseCard();
  showView('cases');
  // The first start says at once whether TestRail can be used, rather than after a failed Load.
  void window.recorder.getTestRail().then((info) => {
    if (info.source === 'none') $<HTMLSpanElement>('start-testrail-hint').textContent = 'Not set up yet: add its address and your API key in Settings.';
  });
  $<HTMLInputElement>('case-input').focus();
})();
