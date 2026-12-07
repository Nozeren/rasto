/**
 * The shareable report: one self-contained .html next to the recording, made from its step log and .har, so it can be
 * sent to someone without Rasto and opened offline. It holds the video (embedded up to EMBED_MAX_BYTES, else played from
 * the .mp4 next to it), the cases and their results, and every step with its time (click to jump the video there), the
 * clicks and typing, the console errors and warnings, and the failed requests while it was on screen. It opens with what
 * a developer wants first: what failed, where, and the errors before it. The step log and the .har ride inside it as
 * downloads, so the one file is all there is to send. Its look is the app's (the tokens of static/styles.css, copied in),
 * in light and dark, and it prints.
 *
 * It only shows what the step log and the .har already hold, where secrets are already masked. Everything from the page
 * under test (console text, URLs, typed values) is escaped, so nothing in it can run in the report.
 *
 * An API recording (kind "api") has no video: its report lists each step's HTTP calls instead (from the .har, by
 * index), failed ones unfolded, JSON bodies pretty-printed and long bodies cut (the whole ones are in the .har).
 */
import { promises as fs } from 'fs';
import path from 'path';
import { HistoryRequest, readHarRequests } from './output';

/** Bigger videos aren't embedded (the report would get unwieldy to send): the report plays the .mp4 next to it. */
const EMBED_MAX_BYTES = 25 * 1024 * 1024;
/** A bigger .har stays out of the report (it's next to the video). */
const ATTACH_MAX_BYTES = 15 * 1024 * 1024;

export interface LogStep {
  at: string;
  step: string;
  text: string;
  console?: { at: string; level: string; text: string; source?: string; paused?: boolean }[];
  actions?: { at: string; kind: string; text: string; value?: string }[];
  notes?: { at: string; text: string }[];
  /** An API recording's calls during this step (output.ts LoggedExchange). */
  exchanges?: { index: number; at: string; method: string; url: string; status: number; ms: number; failed?: boolean; error?: string; expect?: number[] }[];
}

export interface LogCase {
  id: string;
  row: string | null;
  title: string;
  result: string;
  steps: LogStep[];
}

interface StepLog {
  kind?: string;
  /** Absent for an API recording. */
  video?: string;
  subject: string;
  config: string;
  startedAt: string;
  duration: string;
  overall: string;
  /** 'captured' when the browser console was recorded, else why not; absent when it was off. */
  browserConsole?: string;
  /** The Rasto version that made the recording (logs before 0.5 don't have it). */
  rasto?: string;
  network?: { har: string; requests: number; failed: number } | string;
  clips?: { case: string; kind: string; file: string; from: string; to: string }[];
  cases: LogCase[];
}

const escape = (value: unknown): string =>
  String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] as string);

/** "01:23.4" → 83.4 */
export function seconds(at: string): number {
  return at.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

const FILE_INFO: Record<string, string> = {
  '.har': 'every request with headers and timings, secrets masked: open in Chrome DevTools → Network → Import',
  '.json': 'the step log: each step with its time, console and actions',
};

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

// ---------------------------------------------------------------------------------------------------------------------
// The look: the app's tokens (static/styles.css), copied in because the report is one file that opens anywhere.

/** Icons, as in the app's sprite (static/index.html) plus a few the report needs; drawn in the text colour. */
const ICONS: Record<string, string> = {
  record: '<circle cx="8" cy="8" r="5" fill="currentColor" stroke="none"/>',
  pause: '<rect x="4" y="3" width="3" height="10" rx="0.75" fill="currentColor" stroke="none"/><rect x="9" y="3" width="3" height="10" rx="0.75" fill="currentColor" stroke="none"/>',
  play: '<path d="M5 3.2v9.6L13 8z" fill="currentColor" stroke="none"/>',
  check: '<path d="M3 8.5l3.2 3.2L13 4.8"/>',
  x: '<path d="M4 4l8 8M12 4l-8 8"/>',
  blocked: '<circle cx="8" cy="8" r="5.5"/><path d="M4.2 11.8l7.6-7.6"/>',
  dash: '<path d="M4 8h8"/>',
  warn: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 6.5v3M8 11.2v.1"/>',
  error: '<circle cx="8" cy="8" r="5.8"/><path d="M8 4.8v3.8M8 11v.1"/>',
  note: '<path d="M3 13l.6-3 7.2-7.2a1.4 1.4 0 0 1 2 0l.4.4a1.4 1.4 0 0 1 0 2L6 12.4z"/>',
  api: '<path d="M3 6h9L9.5 3.5M13 10H4l2.5 2.5"/>',
  right: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  down: '<path d="M3.5 6L8 10.5 12.5 6"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M3 10.5v-7a1 1 0 0 1 1-1h6.5"/>',
  download: '<path d="M8 2.5v8M4.5 7.5L8 11l3.5-3.5M3 13.5h10"/>',
  expand: '<path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3"/>',
};

const SPRITE = `<svg class="sprite" aria-hidden="true">${Object.entries(ICONS).map(([name, shape]) => `<symbol id="i-${name}" viewBox="0 0 16 16">${shape}</symbol>`).join('')}</svg>`;

const icon = (name: string) => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;

/** A result as a word and a mark (the app's state chip), never by colour alone. */
const RESULT: Record<string, { label: string; icon: string; state: string }> = {
  pass: { label: 'Passed', icon: 'check', state: 'pass' },
  fail: { label: 'Failed', icon: 'x', state: 'fail' },
  blocked: { label: 'Blocked', icon: 'blocked', state: 'blocked' },
  done: { label: 'Done', icon: 'check', state: 'pass' },
  incomplete: { label: 'Incomplete', icon: 'dash', state: 'stopped' },
  'not recorded': { label: 'No result', icon: 'dash', state: 'stopped' },
};

const resultLabel = (result: string) => RESULT[result]?.label ?? result;

function chip(state: string, mark: string, text: string): string {
  return `<span class="state-chip" data-state="${escape(state)}">${icon(mark)}${escape(text)}</span>`;
}

const resultChip = (result: string) => chip(RESULT[result]?.state ?? 'none', RESULT[result]?.icon ?? 'dash', resultLabel(result));

function caseName(c: LogCase): string {
  return c.row ? `${c.id} · ${c.row}` : c.id;
}

/** Which requests happened while each step was on screen: from its time to the next step's (in any case). */
export function requestsByStep(cases: LogCase[], requests: HistoryRequest[]): Map<LogStep, HistoryRequest[]> {
  const steps = cases.flatMap((c) => c.steps).sort((a, b) => seconds(a.at) - seconds(b.at));
  const byStep = new Map<LogStep, HistoryRequest[]>(steps.map((s) => [s, []]));
  for (const request of requests) {
    let owner: LogStep | undefined;
    for (const step of steps) {
      if (seconds(step.at) <= request.at) owner = step;
      else break;
    }
    if (owner) byStep.get(owner)?.push(request);
  }
  return byStep;
}

const clock = (t: number) => `${String(Math.floor(t / 60)).padStart(2, '0')}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** A time that jumps the video there when clicked. */
const timeButton = (at: string | number, label?: string) => {
  const t = typeof at === 'number' ? at : seconds(at);
  const shown = label ?? (typeof at === 'number' ? clock(at) : at);
  return `<button class="t" type="button" data-t="${t}" title="Play the video from ${escape(shown)}">${escape(shown)}</button>`;
};

interface StepEvidence {
  errors: NonNullable<LogStep['console']>;
  warnings: NonNullable<LogStep['console']>;
  requests: HistoryRequest[];
  failed: HistoryRequest[];
}

function evidence(step: LogStep, requests: HistoryRequest[]): StepEvidence {
  return {
    errors: step.console?.filter((e) => e.level === 'error') ?? [],
    warnings: step.console?.filter((e) => e.level === 'warn') ?? [],
    requests,
    failed: requests.filter((r) => r.failed),
  };
}

const isProblem = (c: LogCase) => c.result === 'fail' || c.result === 'blocked';

/**
 * The step that was on screen when the case was given Fail or Blocked: its last logged step. That is where the tester
 * saw it go wrong, which is often a check after the step that broke: see firstErrorStep.
 */
const failingStep = (c: LogCase): LogStep | undefined => (isProblem(c) ? c.steps[c.steps.length - 1] : undefined);

/** The first step of a failed case with a console error or a failed request / call: where a developer should look first. */
function firstErrorStep(c: LogCase, byStep?: Map<LogStep, HistoryRequest[]>): LogStep | undefined {
  if (!isProblem(c)) return undefined;
  return c.steps.find((step) => {
    const e = evidence(step, byStep?.get(step) ?? []);
    return e.errors.length || e.failed.length || step.exchanges?.some((x) => x.failed);
  });
}

/** A case's notes, with the step each was made on. */
const notesOf = (c: LogCase) => c.steps.flatMap((s) => (s.notes ?? []).map((n) => ({ ...n, step: s.step })));

const requestText = (r: HistoryRequest) => `${r.method} ${r.status || r.error || 'failed'} ${r.url}`;

/**
 * The console errors and failed requests of a failed case, up to the failure, newest first: the cause often shows a
 * step or two before the check that fails. Each with its time and step.
 */
function problemLines(c: LogCase, byStep: Map<LogStep, HistoryRequest[]>, max = 6): string[] {
  const lines = c.steps.flatMap((step) => {
    const e = evidence(step, byStep.get(step) ?? []);
    const where = `<span class="label">${escape(step.step)}</span>`;
    return [
      ...e.errors.map((x) => ({ at: seconds(x.at), html: `${timeButton(x.at)}${where}<span class="err">${icon('x')}<span class="vh">Console error: </span>${escape(x.text)}</span>` })),
      ...e.failed.map((r) => ({ at: r.at, html: `${timeButton(r.at)}${where}<span class="err">${icon('x')}<span class="vh">Request failed: </span>${escape(requestText(r))}</span>` })),
    ];
  });
  // Lines of the same moment are one group: the time is shown on the first only.
  return lines.sort((a, b) => b.at - a.at).slice(0, max).map((l, i, all) =>
    i > 0 && all[i - 1].at === l.at ? l.html.replace(/^<button class="t"[^>]*>[^<]*<\/button>/, '<span class="t same"></span>') : l.html);
}

/** What the run came to, in the words of the app's Done screen. */
interface Outcome {
  headline: string;
  /** For the mark beside the headline. */
  state: 'pass' | 'fail' | 'blocked' | 'stopped' | 'none';
  mark: string;
  passed: number;
  failed: number;
  blocked: number;
  /** Cases the recording stopped before: no Pass, Fail or Blocked. */
  none: number;
}

function outcomeOf(log: StepLog, empty: string): Outcome {
  const count = (...results: string[]) => log.cases.filter((c) => results.includes(c.result)).length;
  const total = log.cases.length;
  const failed = count('fail');
  const blocked = count('blocked');
  const passed = count('pass', 'done');
  const counts = { passed, failed, blocked, none: total - failed - blocked - passed };
  if (!total) return { headline: empty, state: 'none', mark: 'record', ...counts };
  if (log.kind === 'guide') {
    return passed === total ? { headline: 'Guide recorded', state: 'pass', mark: 'check', ...counts } : { headline: 'Guide stopped early', state: 'stopped', mark: 'warn', ...counts };
  }
  if (failed && blocked) return { headline: `${failed} failed, ${blocked} blocked, of ${plural(total, 'case')}`, state: 'fail', mark: 'x', ...counts };
  if (failed) return { headline: `${failed} of ${plural(total, 'case')} failed`, state: 'fail', mark: 'x', ...counts };
  if (blocked) return { headline: `${blocked} of ${plural(total, 'case')} blocked`, state: 'blocked', mark: 'blocked', ...counts };
  // A run that was stopped before its results never reads as passed.
  if (counts.none === total) return { headline: 'Stopped early: no result', state: 'stopped', mark: 'warn', ...counts };
  if (counts.none) return { headline: `${passed} passed, ${counts.none} without a result`, state: 'stopped', mark: 'warn', ...counts };
  return { headline: total === 1 ? 'The case passed' : `All ${total} cases passed`, state: 'pass', mark: 'check', ...counts };
}

/** The cases by result, each as a word and a mark. */
function countChips(o: Outcome): string {
  return [
    // The app's order everywhere: passed, failed, blocked, without a result.
    o.passed ? chip('pass', 'check', `${o.passed} passed`) : '',
    o.failed ? chip('fail', 'x', `${o.failed} failed`) : '',
    o.blocked ? chip('blocked', 'blocked', `${o.blocked} blocked`) : '',
    o.none ? chip('stopped', 'dash', `${o.none} without a result`) : '',
  ].join('');
}

/** Evidence counted (console, network, calls): the warning mark and colour only when something in it failed. */
const evidenceChip = (text: string, bad: boolean) =>
  bad ? `<span class="state-chip found" data-state="none">${icon('error')}${escape(text)}</span>` : `<span class="state-chip" data-state="none">${escape(text)}</span>`;
/** Before the evidence chips: they count what the tested app did, they are not the verdict. */
const FOUND = '<span class="found-label">In the tested app:</span>';

function whenOf(log: StepLog): string {
  const started = new Date(log.startedAt);
  return isNaN(started.getTime()) ? log.startedAt : started.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

/** Where and how the run was made, as labelled lines: what a bug ticket asks for. */
function environmentHtml(rows: [string, string | undefined][]): string {
  return `<section class="env" aria-label="Environment"><h2>Environment</h2><dl>${rows
    .filter(([, value]) => value)
    .map(([name, value]) => `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`)
    .join('')}</dl></section>`;
}

function filesHtml(attachments: Attachment[], info: (name: string) => string): string {
  if (!attachments.length) return '';
  return `<section class="files"><h2>Files</h2><ul>${attachments
    .map((a) => `<li><a download="${escape(a.name)}" href="data:${a.type};base64,${a.data.toString('base64')}">${icon('download')}${escape(a.name)}</a> <small>${escape(info(a.name))} · ${escape(size(a.data.length))}</small></li>`)
    .join('')}</ul></section>`;
}

function stepHtml(step: LogStep, requests: HistoryRequest[], tags: { failedHere: string | null; firstError: boolean }): string {
  const e = evidence(step, requests);
  const summary = [
    e.errors.length && plural(e.errors.length, 'error'),
    e.warnings.length && plural(e.warnings.length, 'warning'),
    e.requests.length && (e.failed.length ? `${e.failed.length} of ${plural(e.requests.length, 'request')} failed` : plural(e.requests.length, 'request')),
    step.actions?.length && plural(step.actions.length, 'action'),
    step.notes?.length && plural(step.notes.length, 'note'),
  ].filter(Boolean);

  const events = [
    ...(step.actions ?? []).map((a) => ({ at: seconds(a.at), html: `${timeButton(a.at)}<span>${escape(a.kind[0].toUpperCase() + a.kind.slice(1))} · ${escape(a.text)}${a.value !== undefined ? `: ${escape(a.value)}` : ''}</span>` })),
    ...e.errors.map((x) => ({ at: seconds(x.at), html: `${timeButton(x.at)}<span class="err">${icon('x')}<b>Console error</b> · ${escape(x.text)}${x.source ? ` <small>${escape(x.source)}</small>` : ''}</span>` })),
    ...e.warnings.map((x) => ({ at: seconds(x.at), html: `${timeButton(x.at)}<span class="warn">${icon('warn')}<b>Console warning</b> · ${escape(x.text)}${x.source ? ` <small>${escape(x.source)}</small>` : ''}</span>` })),
    ...e.failed.map((r) => ({ at: r.at, html: `${timeButton(r.at)}<span class="err">${icon('x')}<b>Request failed</b> · ${escape(requestText(r))}</span>` })),
    ...(step.notes ?? []).map((n) => ({ at: seconds(n.at), html: `${timeButton(n.at)}<span class="note">${icon('note')}<b>Note</b> · ${escape(n.text)}</span>` })),
  ].sort((a, b) => a.at - b.at);

  const problem = !!(e.errors.length || e.failed.length);
  // Notes are what the tester (or the agent) wanted a reader to see: always open.
  const open = problem || tags.failedHere || step.notes?.length;
  const marks = `${tags.failedHere ? ` ${chip('fail', 'x', tags.failedHere)}` : ''}${tags.firstError ? ` ${chip('fail', 'warn', 'Errors start here')}` : ''}`;
  return `<li class="step${tags.failedHere ? ' failed-here' : ''}"${problem || tags.failedHere ? ' data-fail tabindex="-1"' : ''}>
    <div class="row">${timeButton(step.at)}<span class="label">${escape(step.step)}</span><span class="text"><span class="words">${escape(step.text)}</span>${marks}</span></div>
    ${summary.length ? `<details class="ev"${open ? ' open' : ''}><summary${problem ? ' class="err"' : ''}>${problem ? icon('warn') : ''}${summary.join(' · ')}</summary>
      <ul class="events">${events.map((x) => `<li>${x.html}</li>`).join('')}</ul></details>` : ''}
  </li>`;
}

/** Markdown of the run, for "Copy summary" (to paste into a bug ticket or a chat): failed cases in full, passed ones as a line. */
function summaryMarkdown(log: StepLog, o: Outcome, when: string, byStep: Map<LogStep, HistoryRequest[]> | null): string {
  const api = !byStep;
  const lines = [`## Rasto ${api ? 'API ' : ''}report: ${o.headline}`, '', [`${log.subject} / ${log.config}`, when, log.duration, log.video, log.rasto && `Rasto ${log.rasto}`].filter(Boolean).join(' · '), ''];
  for (const c of log.cases) {
    const calls = c.steps.flatMap((s) => s.exchanges ?? []);
    const detail = isProblem(c) || c.result === 'not recorded';
    lines.push(`### ${resultLabel(c.result)}: ${caseName(c)}: ${c.title}${detail ? '' : ` (${plural(c.steps.length, 'step')}${api ? `, ${plural(calls.length, 'call')}` : ''})`}`);
    const at = failingStep(c);
    const first = firstErrorStep(c, byStep ?? undefined);
    if (at) lines.push(`- Marked ${resultLabel(c.result)} on ${at.step} (on screen from ${at.at}): ${at.text}`);
    if (at && first && first !== at) lines.push(`- Errors start earlier, in ${first.step}: ${first.text}`);
    for (const step of c.steps) {
      const e = evidence(step, byStep?.get(step) ?? []);
      if (at) for (const x of e.errors) lines.push(`- ${x.at} console error (${step.step}): ${x.text}`);
      if (at) for (const r of e.failed) lines.push(`- ${clock(r.at)} request failed (${step.step}): ${requestText(r)}`);
      if (at) for (const call of (step.exchanges ?? []).filter((x) => x.failed)) lines.push(`- ${call.at} call failed (${step.step}): ${callText(call)}`);
      for (const n of step.notes ?? []) lines.push(`- ${n.at} note (${step.step}): ${n.text}`);
    }
    if (detail) {
      lines.push('', 'Steps:', '');
      for (const step of c.steps) {
        lines.push(`    ${step.at}  ${step.step.padEnd(15)} ${step.text}`);
        for (const call of step.exchanges ?? []) lines.push(`        ${call.at}  ${call.failed ? 'FAILED' : 'ok    '} ${callText(call)}`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

/** Files carried inside the report, for the "Files" downloads: name and contents. */
export interface Attachment {
  name: string;
  data: Buffer;
  type: string;
}

const LIGHT = '--bg:#f5f5f7;--surface:#fff;--surface-2:#f0f0f3;--text:#1d1d1f;--muted:#5f5f64;--border:#e3e3e8;--control-border:#86868b;--accent:#0060c0;--accent-soft:rgba(10,132,255,.12);--c-pass:#11703a;--c-pass-tint:#dff3e6;--c-fail:#b3212a;--c-fail-tint:#fde7e7;--c-warn:#8a4b00;--c-warn-tint:#fdefd8;--c-info:#5b2bc4;--c-info-tint:#ece5fb;--c-record:#c4261c;--c-neutral-tint:#e9e9ee;color-scheme:light';
const DARK = '--bg:#1c1c1e;--surface:#2c2c2e;--surface-2:#3a3a3c;--text:#f5f5f7;--muted:#b4b4b9;--border:#3a3a3c;--control-border:#85858b;--accent:#66b0ff;--accent-soft:rgba(10,132,255,.22);--c-pass:#4cd98b;--c-pass-tint:#17382a;--c-fail:#ff8a8d;--c-fail-tint:#45222a;--c-warn:#f5ab4a;--c-warn-tint:#43301a;--c-info:#c4b5fd;--c-info-tint:#33294f;--c-record:#ff8078;--c-neutral-tint:#3a3a3c;color-scheme:dark';

/** The report's look, shared by the video report and the API one: the app's tokens, type sizes and state chip. */
const STYLE = `  :root{${LIGHT};--accent-fill:#0060c0;--fs-caption:12px;--fs-body:13px;--fs-row:14px;--fs-card:16px;--fs-outcome:28px;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace}
  @media (prefers-color-scheme:dark){:root{${DARK}}}
  *{box-sizing:border-box} [hidden]{display:none!important}
  body{margin:0;background:var(--bg);color:var(--text);font:var(--fs-row)/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif}
  main{max-width:1280px;margin:0 auto;padding:24px 16px 48px} main.api{max-width:1200px}
  .sprite{position:absolute;width:0;height:0;overflow:hidden}
  .icon{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round;vertical-align:-3px}
  .vh{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
  :focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
  h1{font-size:var(--fs-outcome);font-weight:700;line-height:1.2;margin:0} h2{font-size:var(--fs-card);font-weight:600;margin:0 0 8px}
  ul{list-style:none;margin:0;padding:0} small,.small{font-size:var(--fs-caption)} small,.muted{color:var(--muted)}
  .mono,.problem-head b,.case-head b{font-family:var(--font-mono);font-size:var(--fs-body)}
  /* The head: what the run came to, then what to do with it. */
  .brand{display:flex;align-items:center;gap:4px;color:var(--muted);font-size:var(--fs-caption);font-weight:600;margin-bottom:8px} .brand .icon{color:var(--c-record);width:12px;height:12px}
  .outcome{display:flex;align-items:center;gap:12px}
  .outcome .mark{display:grid;place-items:center;width:44px;height:44px;flex:none;border-radius:999px;background:var(--c-neutral-tint)} .outcome .mark .icon{width:24px;height:24px;stroke-width:2}
  .outcome[data-state="pass"] .mark{background:var(--c-pass-tint);color:var(--c-pass)} .outcome[data-state="fail"] .mark{background:var(--c-fail-tint);color:var(--c-fail)}
  .outcome[data-state="blocked"] .mark,.outcome[data-state="stopped"] .mark{background:var(--c-warn-tint);color:var(--c-warn)}
  .meta{color:var(--muted);font-size:var(--fs-body);overflow-wrap:anywhere}
  .bar{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 16px;align-items:start;margin:16px 0}
  .chips{display:flex;flex-wrap:wrap;gap:8px} .actions{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:flex-end}
  .copy-hint{grid-column:1 / -1;text-align:right;color:var(--muted);font-size:var(--fs-caption)} .copy-hint:empty{display:none}
  /* A state, always as a mark and a word (the app's state chip). */
  .state-chip{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:2px 8px 2px 6px;border-radius:4px;font-size:var(--fs-caption);font-weight:700;white-space:nowrap;background:var(--c-neutral-tint);color:var(--text)}
  .state-chip[data-state="none"]{padding-left:8px;font-weight:600} .state-chip .icon{width:14px;height:14px}
  /* Evidence that needs a look: a neutral chip with a red mark, so it can't be read as the Failed verdict. */
  .state-chip.found{padding-left:6px} .state-chip.found .icon{color:var(--c-fail)} .found-label{align-self:center;font-size:var(--fs-caption);color:var(--muted);margin-left:8px}
  .state-chip[data-state="pass"]{background:var(--c-pass-tint);color:var(--c-pass)} .state-chip[data-state="fail"]{background:var(--c-fail-tint);color:var(--c-fail)}
  .state-chip[data-state="blocked"],.state-chip[data-state="stopped"]{background:var(--c-warn-tint);color:var(--c-warn)}
  /* Buttons: one filled (blue) action; a time is a link into the video. */
  .btn{display:inline-flex;align-items:center;gap:6px;min-height:36px;padding:0 12px;border-radius:6px;border:1px solid var(--control-border);background:var(--surface);color:var(--text);font:inherit;font-size:var(--fs-body);font-weight:600;cursor:pointer;white-space:nowrap}
  .btn:hover{background:var(--surface-2)} .btn.primary{background:var(--accent-fill);border-color:var(--accent);color:#fff} .btn.primary:hover{filter:brightness(1.1)}
  .btn.compact{min-height:28px;padding:0 8px}
  button.t{font:600 var(--fs-caption)/1 var(--font-mono);color:var(--accent);background:none;border:0;padding:0;cursor:pointer;min-width:58px;min-height:24px;text-align:left;flex:none}
  button.t:hover{text-decoration:underline} .where button.t,.help button.t{min-width:0}
  /* What went wrong: body text in the text colour on the tint, only the error lines in the fail colour. */
  .panel{border-radius:10px;padding:16px;margin:0 0 16px;border:1px solid var(--border)}
  .panel.bad{background:color-mix(in srgb,var(--c-fail-tint) 40%,var(--surface));border-left:4px solid var(--c-fail)} .panel.good{background:var(--c-pass-tint);border-color:var(--c-pass)} .panel.stopped{background:var(--c-warn-tint);border-color:var(--c-warn)}
  .panel .state-chip[data-state="fail"],.panel .state-chip[data-state="blocked"]{background:var(--surface)}
  .problem+.problem{border-top:1px solid var(--border);margin-top:16px;padding-top:16px}
  .problem-head,.case-head{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
  .where{margin:8px 0 4px} .cause{margin:4px 0} .cause .icon{margin-right:6px;color:var(--c-warn)} span.t.same{display:inline-block;min-width:58px;flex:none}
  .where .label,.cause .label,.lines .label{min-width:0;margin:0 4px}
  .sub{font-size:var(--fs-body);margin:12px 0 4px;font-weight:600}
  .lines{font-size:var(--fs-body)} .lines li{display:flex;gap:8px;align-items:baseline;padding:1px 0;overflow-wrap:anywhere} .lines .label{min-width:92px;margin:0;flex:none}
  .problem .actions{justify-content:flex-start;margin-top:12px}
  /* One compact block of labelled facts: it must not push the video down. */
  .env{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 16px;background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:8px 16px;margin:0 0 16px;font-size:var(--fs-caption)}
  .env h2{font-size:var(--fs-caption);font-weight:700;color:var(--text);margin:0}
  .env dl{display:flex;flex-wrap:wrap;gap:2px 16px;margin:0;min-width:0} .env dl div{display:flex;gap:4px;min-width:0} .env dt{color:var(--muted)} .env dt::after{content:":"} .env dd{margin:0;overflow-wrap:anywhere}
  .help{color:var(--muted);font-size:var(--fs-body);margin:0 0 12px}
  /* The video stays in view while the steps scroll: beside them on a wide screen, above them (capped) on a narrow one.
     Its controls are under the picture, never over it: the step label is at the bottom of the frame. */
  .layout{display:grid;grid-template-columns:minmax(0,1fr);gap:0 24px;align-items:start}
  .player{position:sticky;top:0;z-index:1;background:var(--bg);padding:8px 0}
  video{width:100%;max-height:34vh;border-radius:10px 10px 0 0;background:#000;display:block;cursor:pointer}
  .controls{display:flex;align-items:center;gap:8px;padding:4px 8px;background:var(--surface);border:1px solid var(--border);border-top:0;border-radius:0 0 10px 10px}
  .controls input[type=range]{flex:1;min-width:60px;height:24px;margin:0;accent-color:var(--accent)} .controls .time{font:600 var(--fs-caption) var(--font-mono);color:var(--muted);white-space:nowrap}
  .now{font-size:var(--fs-body);margin:8px 0 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden} .now .label{margin-right:8px}
  .video-missing{margin:8px 0 0;padding:8px 12px;border-radius:6px;background:var(--c-warn-tint);color:var(--c-warn);font-size:var(--fs-body);font-weight:600}
  .player:fullscreen{display:flex;flex-direction:column;padding:0;background:#000} .player:fullscreen video{flex:1;min-height:0;max-height:none;border-radius:0} .player:fullscreen .controls{border-radius:0} .player:fullscreen .now{display:none}
  @media (min-width:1100px){.layout{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr)} .player{top:16px;padding:0} video{max-height:calc(100vh - 150px)}}
  section.case{background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:12px 16px;margin:0 0 12px}
  .case-head{margin-bottom:4px;font-size:var(--fs-row)} .case-head .title{font-weight:600}
  summary{cursor:pointer} summary::-webkit-details-marker{display:none} summary{list-style:none}
  summary::before{content:"";display:inline-block;width:6px;height:6px;margin:0 8px 1px 2px;border:solid currentColor;border-width:0 1.75px 1.75px 0;transform:rotate(-45deg);flex:none} details[open]>summary::before{transform:rotate(45deg)}
  details.fold>summary .muted{font-size:var(--fs-caption);margin-left:auto} details.fold>summary{margin:0}
  .step{border-top:1px solid var(--border);padding:8px 0;scroll-margin-top:16px} .case-head+ul>.step:first-child,details.fold>ul>.step:first-child{border-top:0}
  .step.failed-here{border-left:3px solid var(--c-fail);padding-left:10px;margin-left:-13px;background:var(--c-fail-tint)}
  .step.failed-here .state-chip{background:var(--surface)}
  .step.current>.row{box-shadow:-9px 0 0 var(--accent-soft),-12px 0 0 var(--accent);background:var(--accent-soft)} .step.current>.row .words{font-weight:700}
  .step.flash{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
  .row{display:flex;gap:12px;align-items:baseline} .label{color:var(--muted);font-size:var(--fs-caption);min-width:92px;flex:none} .text{flex:1;overflow-wrap:anywhere} .text .state-chip{margin-left:6px;vertical-align:1px}
  details.ev{margin:4px 0 0 70px} details.ev>summary{color:var(--muted);font-size:var(--fs-body);min-height:24px;display:flex;align-items:center} details.ev>summary .icon{margin-right:6px}
  details.ev>summary.err{color:var(--c-fail);font-weight:600}
  .events li{display:flex;gap:8px;align-items:baseline;font-size:var(--fs-body);padding:1px 0} .events span{overflow-wrap:anywhere;min-width:0}
  .err{color:var(--c-fail)} .warn{color:var(--c-warn)} .note{color:var(--c-warn)} .err>.icon,.warn>.icon,.note>.icon{width:14px;height:14px;margin-right:6px}
  .clips,.files{margin-top:24px} .clips li,.files li{padding:4px 0;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:baseline;font-size:var(--fs-body)}
  .files a{color:var(--accent);font-weight:600;text-decoration:none;display:inline-flex;gap:6px;align-items:center;min-height:24px} .files a:hover{text-decoration:underline}
  footer{color:var(--muted);font-size:var(--fs-caption);margin-top:32px}
  @media (max-width:700px){details.ev{margin-left:0} .label,.lines .label{min-width:0} .row{flex-wrap:wrap;gap:4px 8px} .row .text{flex-basis:100%} .bar{grid-template-columns:minmax(0,1fr)} .copy-hint{text-align:left} .actions{justify-content:flex-start}}
  /* On paper: light, no video or buttons, nothing cut or folded (the script opens the folds before printing). */
  @media print{:root{${LIGHT}} body{background:#fff;font-size:12px} main,main.api{max-width:none;padding:0}
    .player,.actions,.copy-hint,.help,.files a .icon{display:none!important} .layout{display:block}
    *{-webkit-print-color-adjust:exact;print-color-adjust:exact} button.t{color:var(--text);min-width:52px}
    .step,.problem,.env,.lines li,details.call{break-inside:avoid} h2,.case-head{break-after:avoid}
    section.case{border-color:var(--control-border)} summary::before{display:none} pre.body{max-height:none!important;overflow:visible!important}}
`;

/** Shared by both reports: Copy summary, Next failure, and unfolding for print. */
const SHARED_SCRIPT = `
  const copy = document.getElementById('copy');
  const hint = document.getElementById('copy-hint');
  copy.addEventListener('click', async () => {
    const area = document.getElementById('summary-text');
    try { await navigator.clipboard.writeText(area.value); }
    catch { area.hidden = false; area.select(); document.execCommand('copy'); area.hidden = true; }
    hint.textContent = 'Copied. Paste it into a ticket or a chat.';
    setTimeout(() => (hint.textContent = hint.dataset.idle), 2500);
  });
  // Next failure: each step with an error (or failed call) and each step a case failed on, in page order, round and round.
  const fails = [...document.querySelectorAll('[data-fail]')];
  const next = document.getElementById('next-fail');
  let failAt = -1;
  // With a single stop there is nowhere "next" to go: "Watch the failure" already leads there.
  if (next && fails.length < 2) next.hidden = true;
  if (next) next.addEventListener('click', () => {
    failAt = (failAt + 1) % fails.length;
    const target = fails[failAt];
    for (let fold = target.closest('details'); fold; fold = fold.parentElement.closest('details')) fold.open = true;
    // On a narrow screen the video sticks to the top: stop below it.
    const player = document.getElementById('player');
    const above = player && !matchMedia('(min-width:1100px)').matches ? player.getBoundingClientRect().height + 12 : 16;
    window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY - above, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
    for (const f of fails) f.classList.toggle('flash', f === target);
    setTimeout(() => target.classList.remove('flash'), 1600);
    document.getElementById('next-fail-n').textContent = fails.length > 1 ? ' (' + (failAt + 1) + ' of ' + fails.length + ')' : '';
  });
  // Paper shows what is folded on screen (passed cases, a step's evidence); the calls stay as rows.
  let unfolded = [];
  addEventListener('beforeprint', () => { unfolded = [...document.querySelectorAll('details.fold:not([open]), details.ev:not([open])')]; for (const d of unfolded) d.open = true; });
  addEventListener('afterprint', () => { for (const d of unfolded) d.open = false; unfolded = []; });
`;

/** The page both reports share: head, outcome, actions, then `body`. */
function pageHtml(p: { title: string; brand: string; api: boolean; outcome: Outcome; meta: string; chips: string; copies: string; failures: number; body: string; summary: string; style: string; script: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark">
<title>${escape(p.title)}</title>
<style>
${p.style}</style></head>
<body>${SPRITE}<main${p.api ? ' class="api"' : ''}>
<header><div class="brand">${icon('record')}${escape(p.brand)}</div>
<div class="outcome" data-state="${p.outcome.state}"><span class="mark">${icon(p.outcome.mark)}</span><div><h1>${escape(p.outcome.headline)}</h1><div class="meta">${p.meta}</div></div></div>
<div class="bar"><div class="chips">${p.chips}</div>
<div class="actions">${p.failures ? `<button class="btn" id="next-fail" type="button" title="Scroll to the next step with an error or a failure">${icon('down')}<span>Next failure<span id="next-fail-n"></span></span></button>` : ''}<button class="btn" id="copy" type="button" title="${escape(p.copies)}">${icon('copy')}Copy summary</button></div>
<div class="copy-hint" id="copy-hint" role="status" data-idle=""></div></div></header>
${p.body}
<textarea id="summary-text" hidden readonly>${escape(p.summary)}</textarea>
</main>
<script>${p.script}${SHARED_SCRIPT}</script>
</body></html>
`;
}

/** The panel under the head when nothing failed: passed, or stopped before the results. */
function calmPanel(log: StepLog, o: Outcome): string {
  if (!log.cases.length || log.kind === 'guide') return '';
  if (o.none) {
    return `<section class="panel stopped"><h2>Stopped before ${o.none === log.cases.length ? 'any result' : 'every case had a result'}</h2><div>${plural(o.none, 'case')} got no Pass, Fail or Blocked: the recording was stopped first.${o.passed ? ` ${plural(o.passed, 'case')} passed.` : ''}</div></section>`;
  }
  return `<section class="panel good"><h2>Everything passed</h2><div>${plural(log.cases.length, 'case')}, no failures.</div></section>`;
}

const VIDEO_SCRIPT = `
  const video = document.getElementById('video');
  const play = document.getElementById('play');
  const seek = document.getElementById('seek');
  const time = document.getElementById('time');
  const now = document.getElementById('now');
  const player = document.getElementById('player');
  const mmss = (t) => String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(Math.floor(t % 60)).padStart(2, '0');
  let total = Number(seek.max) || 0;
  let end = null;
  const paintTime = () => { seek.value = video.currentTime; time.textContent = mmss(video.currentTime) + ' / ' + mmss(total); };
  video.addEventListener('loadedmetadata', () => { if (isFinite(video.duration) && video.duration > 0) { total = video.duration; seek.max = total; } paintTime(); });
  video.addEventListener('error', () => { document.getElementById('video-missing').hidden = false; });
  const paintPlay = () => {
    play.querySelector('use').setAttribute('href', video.paused ? '#i-play' : '#i-pause');
    play.querySelector('span').textContent = video.paused ? 'Play' : 'Pause';
  };
  video.addEventListener('play', paintPlay);
  video.addEventListener('pause', paintPlay);
  const toggle = () => { if (video.paused) video.play().catch(() => {}); else video.pause(); };
  play.addEventListener('click', toggle);
  video.addEventListener('click', toggle);
  seek.addEventListener('input', () => { end = null; video.currentTime = Number(seek.value); });
  const speeds = [1, 1.5, 2, 0.5];
  const rate = document.getElementById('rate');
  rate.addEventListener('click', () => { video.playbackRate = speeds[(speeds.indexOf(video.playbackRate) + 1) % speeds.length]; rate.textContent = video.playbackRate + '×'; });
  document.getElementById('full').addEventListener('click', () => { if (document.fullscreenElement) document.exitFullscreen(); else player.requestFullscreen().catch(() => {}); });
  // A time anywhere in the report plays the video from there.
  document.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-t]');
    if (!button) return;
    video.currentTime = Number(button.dataset.t);
    end = button.dataset.end ? Number(button.dataset.end) : null;
    // The video stays in view while the page scrolls, so only bring it back when it's above (narrow screens, at the top).
    if (video.getBoundingClientRect().bottom < 0) video.scrollIntoView({ block: 'nearest' });
    video.play().catch(() => {});
  });
  // A clip plays from its start to its end; the current step is marked, and named under the video, as it plays.
  const steps = [...document.querySelectorAll('li.step')].map((li) => ({ li, t: Number(li.querySelector('button.t').dataset.t) })).sort((a, b) => a.t - b.t);
  let shown = null;
  video.addEventListener('timeupdate', () => {
    if (end !== null && video.currentTime >= end) { video.pause(); end = null; }
    paintTime();
    let current = null;
    for (const s of steps) if (s.t <= video.currentTime + 0.05) current = s;
    if (current === shown) return;
    shown = current;
    for (const s of steps) { s.li.classList.toggle('current', s === current); if (s === current) s.li.setAttribute('aria-current', 'step'); else s.li.removeAttribute('aria-current'); }
    now.replaceChildren();
    if (current) {
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = current.li.querySelector('.label').textContent;
      now.append(label, current.li.querySelector('.words').textContent);
    }
  });
  paintTime();
`;

export function reportHtml(log: StepLog & { video: string }, videoSrc: string, requests: HistoryRequest[], attachments: Attachment[] = []): string {
  const byStep = requestsByStep(log.cases, requests);
  const consoleOf = (level: string) => log.cases.flatMap((c) => c.steps.flatMap((s) => s.console ?? [])).filter((e) => e.level === level).length;
  const network = typeof log.network === 'object' ? log.network : null;
  const when = whenOf(log);
  const problems = log.cases.filter(failingStep);
  const o = outcomeOf(log, 'Recording');

  const chips = [
    countChips(o),
    (consoleOf('error') || consoleOf('warn') || network) ? FOUND : '',
    consoleOf('error') || consoleOf('warn') ? evidenceChip(`Console: ${plural(consoleOf('error'), 'error')}, ${plural(consoleOf('warn'), 'warning')}`, consoleOf('error') > 0) : '',
    network ? evidenceChip(`Network: ${plural(network.requests, 'request')}${network.failed ? `, ${network.failed} failed` : ''}`, network.failed > 0) : '',
  ].join('');

  // What a developer wants first: what broke, where, and the evidence, one click from the moment in the video. The
  // case is marked failed on the step that was on screen then; the errors often start a step earlier, so both are said.
  const panel = problems.length
    ? `<section class="panel bad"><h2>What went wrong</h2>${problems.map((c) => {
        const at = failingStep(c) as LogStep;
        const first = firstErrorStep(c, byStep);
        const lines = problemLines(c, byStep);
        const word = resultLabel(c.result);
        return `<div class="problem">
          <div class="problem-head">${resultChip(c.result)}<b>${escape(caseName(c))}</b><span>${escape(c.title)}</span></div>
          <div class="where">Marked ${escape(word)} while this step was on screen: ${timeButton(at.at)}<span class="label">${escape(at.step)}</span><b>${escape(at.text)}</b></div>
          ${first && first !== at ? `<div class="cause">${icon('warn')}Errors start earlier, in <span class="label">${escape(first.step)}</span>${escape(first.text)}. Look there first.</div>` : ''}
          ${lines.length ? `<div class="sub">Console errors and failed requests in this case, latest first</div><ul class="lines">${lines.map((l) => `<li>${l}</li>`).join('')}</ul>` : '<div class="sub">No console error or failed request in this case: the video shows what was on screen.</div>'}
          ${notesOf(c).length ? `<div class="sub">Notes</div><ul class="lines">${notesOf(c).map((n) => `<li>${timeButton(n.at)}<span class="label">${escape(n.step)}</span><span>${escape(n.text)}</span></li>`).join('')}</ul>` : ''}
          <div class="actions"><button class="btn primary" type="button" data-t="${Math.max(0, seconds(at.at) - 4)}">${icon('play')}Watch the failure</button></div>
        </div>`;
      }).join('')}</section>`
    : calmPanel(log, o);

  const recorded = ['Video with the steps', log.browserConsole === 'captured' && 'browser console', network && 'network (.har)'].filter(Boolean).join(', ');
  const env = environmentHtml([['Subject', log.subject], ['Config', log.config], ['Recorded', when], ['Length', log.duration], ['What was recorded', recorded], ['Video file', log.video], ['Rasto', log.rasto]]);

  const clips = log.clips?.length
    ? `<section class="clips"><h2>Clips</h2><ul>${log.clips.map((c) => `<li><button class="t" type="button" data-t="${seconds(c.from)}" data-end="${seconds(c.to)}">${escape(c.from)} → ${escape(c.to)}</button> ${escape(c.case)} <small>${c.kind === 'failure' ? 'the seconds before Fail' : 'the whole case'}</small></li>`).join('')}</ul></section>`
    : '';
  const caseHtml = (c: LogCase) => {
    const failing = failingStep(c);
    const first = firstErrorStep(c, byStep);
    const steps = `<ul>${c.steps.map((s) => stepHtml(s, byStep.get(s) ?? [], { failedHere: s === failing ? `${resultLabel(c.result)} here` : null, firstError: s === first && s !== failing })).join('')}</ul>`;
    const head = `${resultChip(c.result)}<b>${escape(caseName(c))}</b><span class="title">${escape(c.title)}</span>`;
    // Passed cases fold to one line, so the failure is what stands out.
    return c.result === 'pass'
      ? `<section class="case"><details class="fold"><summary class="case-head">${head}<span class="muted">${plural(c.steps.length, 'step')}</span></summary>${steps}</details></section>`
      : `<section class="case"><div class="case-head">${head}</div>${steps}</section>`;
  };
  const failures = log.cases.reduce((n, c) => n + c.steps.filter((s) => s === failingStep(c) || evidence(s, byStep.get(s) ?? []).errors.length || evidence(s, byStep.get(s) ?? []).failed.length).length, 0);

  const body = `${panel}
${env}
<p class="help">Every step with its time: click a time (like ${timeButton(log.cases[0]?.steps[0]?.at ?? 0)}) to play the video from there.${problems.length && o.passed ? ' Passed cases are folded: click one to see its steps.' : ''}</p>
<div class="layout">
<div class="player" id="player"><video id="video" preload="metadata" playsinline src="${escape(videoSrc)}"></video>
<div class="controls"><button class="btn compact" id="play" type="button">${icon('play')}<span>Play</span></button><input id="seek" type="range" min="0" max="${seconds(log.duration) || 0}" step="0.1" value="0" aria-label="Position in the video"><span class="time" id="time"></span><button class="btn compact" id="rate" type="button" title="Playback speed" aria-label="Playback speed">1×</button><button class="btn compact" id="full" type="button" title="Full screen" aria-label="Full screen">${icon('expand')}</button></div>
<div class="video-missing" id="video-missing" hidden>${icon('warn')} The video can't be played here. Keep ${escape(log.video)} in the same folder as this report.</div>
<div class="now" id="now"></div></div>
<div class="steps">${log.cases.map(caseHtml).join('')}${clips}</div>
</div>
${filesHtml(attachments, (name) => FILE_INFO[path.extname(name)] ?? '')}
<footer>Recorded with Rasto${log.rasto ? ` ${escape(log.rasto)}` : ''}${network && !attachments.some((a) => a.name.endsWith('.har')) ? `. Every request, with headers and timings, is in <b>${escape(network.har)}</b>, next to the video` : ''}.</footer>`;

  return pageHtml({
    title: `${o.headline} · ${log.video} · Rasto report`,
    brand: 'Rasto report',
    api: false,
    outcome: o,
    meta: `${escape(log.subject)} / ${escape(log.config)} · ${escape(when)} · ${escape(log.duration)}`,
    chips,
    copies: 'Copies the cases, steps and errors as Markdown, to paste into a ticket.',
    failures,
    body,
    summary: summaryMarkdown(log, o, when, byStep),
    style: STYLE,
    script: VIDEO_SCRIPT,
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// API recordings

/** A body longer than this is cut in the report (the .har has it up to 1 MB). */
const REPORT_BODY_MAX = 32 * 1024;

/** A .har entry as the API report reads it (api.ts buildApiHar). */
interface HarEntry {
  _index?: number;
  request: { method: string; url: string; headers: { name: string; value: string }[]; postData?: { mimeType: string; text: string }; _truncated?: boolean };
  response: { status: number; statusText: string; headers: { name: string; value: string }[]; content: { mimeType: string; text?: string; encoding?: string; size: number; _truncated?: boolean }; _error?: string };
}

/** JSON pretty-printed, other text as it is; cut at REPORT_BODY_MAX with a note. */
function bodyHtml(text: string | undefined, mimeType: string, truncatedBefore = false, encoding?: string): string {
  if (text === undefined || text === '') return '<div class="muted small">No body</div>';
  if (encoding === 'base64') return `<div class="muted small">Binary body (${escape(mimeType || 'unknown type')}, ${size(Buffer.from(text, 'base64').length)}): in the .har</div>`;
  let shown = text;
  if (/json/i.test(mimeType) || /^\s*[[{]/.test(text)) {
    try {
      shown = JSON.stringify(JSON.parse(text), null, 2);
    } catch {
      // Not JSON after all (or cut): as it is.
    }
  }
  const cutHere = shown.length > REPORT_BODY_MAX;
  if (cutHere) shown = shown.slice(0, REPORT_BODY_MAX);
  const notes = [cutHere && `cut at ${size(REPORT_BODY_MAX)} here`, truncatedBefore && 'stored up to 1 MB'].filter(Boolean);
  return `<pre class="body">${escape(shown)}</pre>${notes.length ? `<div class="muted small">Body ${notes.join(', ')}: the .har has ${truncatedBefore ? 'the first 1 MB' : 'all of it'}.</div>` : ''}`;
}

const headersHtml = (list: { name: string; value: string }[]) =>
  list.length ? `<table class="headers">${list.map((h) => `<tr><th>${escape(h.name)}</th><td>${escape(h.value)}</td></tr>`).join('')}</table>` : '<div class="muted small">No headers</div>';

type LoggedCall = NonNullable<LogStep['exchanges']>[number];

/** The log says: a 4xx / 5xx, or with `expect` a status not in it, or no response. */
const callFailed = (c: LoggedCall) => !!c.failed;

/** "expected 404 ✓", "expected 200 or 201 ✗", or nothing when the call had no `expect`. */
export function expectedText(c: { status: number; expect?: number[]; failed?: boolean }): string {
  if (!c.expect?.length) return '';
  return `expected ${c.expect.join(' or ')} ${c.failed ? '✗' : '✓'}`;
}

/** A call in words, for the summary: method, status, URL, then why it failed or what was expected. */
function callText(c: LoggedCall): string {
  return `${c.method} ${c.status || 'no response'} ${c.url}${c.error ? ` (${c.error})` : ''}${c.expect?.length ? ` (expected ${c.expect.join(' or ')}: ${c.failed ? 'not met' : 'met'})` : ''} (${c.ms} ms)`;
}

/** The status with its mark, and the expectation with its own: columns of a call row. */
function callCells(call: LoggedCall): string {
  const failed = callFailed(call);
  const status = `<span class="status${failed ? ' bad' : ''}">${icon(failed ? 'x' : 'check')}<span class="vh">${failed ? 'Failed: ' : 'OK: '}</span>${call.status ? call.status : 'no response'}</span>`;
  const expect = call.expect?.length
    ? `<span class="expect${failed ? ' bad' : ''}">${icon(failed ? 'x' : 'check')}expected ${escape(call.expect.join(' or '))}<span class="vh">${failed ? ', not met' : ', met'}</span></span>`
    : '<span class="expect"></span>';
  return `<span class="method">${escape(call.method)}</span>${status}<span class="url">${escape(call.url)}</span>${expect}`;
}

/** One call: an aligned row (method, status, URL, expectation, time taken, when) that unfolds to the request and the response. */
function callHtml(call: LoggedCall, entry: HarEntry | undefined): string {
  const failed = callFailed(call);
  const head = `<summary>${callCells(call)}<span class="ms">${call.ms} ms</span><span class="at">${escape(call.at)}</span></summary>`;
  const error = call.error ? `<div class="call-error err">${icon('x')}${escape(call.error)}</div>` : '';
  const detail = entry
    ? `<div class="exchange"><div><h4>Request</h4>${headersHtml(entry.request.headers)}${entry.request.postData ? bodyHtml(entry.request.postData.text, entry.request.postData.mimeType, entry.request._truncated) : ''}</div>
       <div><h4>Response${entry.response.status ? ` · ${entry.response.status} ${escape(entry.response.statusText)}` : ''}</h4>${entry.response.status ? `${headersHtml(entry.response.headers)}${bodyHtml(entry.response.content.text, entry.response.content.mimeType, entry.response.content._truncated, entry.response.content.encoding)}` : '<div class="muted small">No response</div>'}</div></div>`
    : '<div class="muted small pad">Not in the .har.</div>';
  return `<li><details class="call${failed ? ' failed' : ''}"${failed ? ' open data-fail tabindex="-1"' : ''}>${head}${error}${detail}</details></li>`;
}

function apiStepHtml(step: LogStep, entries: Map<number, HarEntry>, tags: { failedHere: string | null; firstError: boolean }): string {
  const calls = step.exchanges ?? [];
  const failed = calls.filter(callFailed).length;
  const marks = `${tags.failedHere ? ` ${chip('fail', 'x', tags.failedHere)}` : ''}${tags.firstError ? ` ${chip('fail', 'warn', 'Failed calls start here')}` : ''}`;
  // A step a case failed on with no failed call of its own is a stop for "Next failure" too.
  return `<li class="step${tags.failedHere ? ' failed-here' : ''}"${tags.failedHere && !failed ? ' data-fail tabindex="-1"' : ''}>
    <div class="row"><span class="t plain">${escape(step.at)}</span><span class="label">${escape(step.step)}</span><span class="text"><span class="words">${escape(step.text)}</span>${marks}</span></div>
    ${step.notes?.length ? `<ul class="notes">${step.notes.map((n) => `<li><span class="t plain">${escape(n.at)}</span><span class="note">${icon('note')}<b>Note</b> · ${escape(n.text)}</span></li>`).join('')}</ul>` : ''}
    ${calls.length ? `<div class="calls-head${failed ? ' err' : ''}">${failed ? `${icon('warn')}${failed} of ${plural(calls.length, 'call')} failed` : plural(calls.length, 'call')}</div><ul class="calls">${calls.map((c) => callHtml(c, entries.get(c.index))).join('')}</ul>` : '<div class="calls-head muted">No calls</div>'}
  </li>`;
}

const API_STYLE = `
  .t.plain{font:600 var(--fs-caption) var(--font-mono);color:var(--muted);min-width:58px;display:inline-block;flex:none}
  .notes{margin:4px 0 0 70px;font-size:var(--fs-body)} .notes li{display:flex;gap:8px;align-items:baseline}
  .calls-head{margin:8px 0 4px 70px;font-size:var(--fs-body);color:var(--muted)} .calls-head.err{color:var(--c-fail);font-weight:600} .calls-head .icon{margin-right:6px}
  .calls{margin:0 0 4px 70px} details.call{margin:4px 0;border:1px solid var(--border);border-radius:6px;background:var(--bg);scroll-margin-top:16px}
  details.call.failed{border-color:var(--c-fail);background:var(--c-fail-tint)} details.call.flash{outline:2px solid var(--accent);outline-offset:2px}
  .step.failed-here details.call{background:var(--surface)}
  /* A call is a row of columns, the same in every row: method, status, URL, expectation, time taken, when. */
  details.call>summary,.lines li.callrow{display:grid;grid-template-columns:14px 52px 104px minmax(0,1fr) 132px 60px 56px;gap:2px 8px;align-items:baseline;padding:6px 10px;color:var(--text);font-size:var(--fs-body)}
  details.call>summary::before{margin:0;align-self:center}
  .lines li.callrow{grid-template-columns:56px 92px 52px 104px minmax(0,1fr) 132px;padding:2px 0}
  .method,.status{font:700 var(--fs-caption) var(--font-mono)} .status{color:var(--c-pass);white-space:nowrap} .status.bad{color:var(--c-fail)}
  .status .icon,.expect .icon{width:14px;height:14px;margin-right:4px}
  .url{overflow-wrap:anywhere;font-family:var(--font-mono);font-size:var(--fs-caption)}
  .ms,.at{color:var(--muted);font-size:var(--fs-caption);white-space:nowrap;text-align:right;font-variant-numeric:tabular-nums} details.call.failed .ms,details.call.failed .at{color:var(--text)}
  .expect{font-size:var(--fs-caption);font-weight:600;color:var(--c-pass);white-space:nowrap} .expect.bad{color:var(--c-fail)}
  .call-error{padding:0 10px 6px 32px;font-size:var(--fs-body);font-weight:600} .lines .call-error{grid-column:5 / -1;padding:0;font-weight:400}
  .pad{padding:0 10px 8px 32px}
  .exchange{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;padding:4px 10px 10px;border-top:1px solid var(--border);background:var(--bg);border-radius:0 0 6px 6px}
  .exchange h4{margin:6px 0 4px;font-size:var(--fs-body)}
  table.headers{border-collapse:collapse;font-size:var(--fs-caption);width:100%;margin-bottom:6px} table.headers th{text-align:left;color:var(--muted);font-weight:600;padding:1px 8px 1px 0;vertical-align:top;white-space:nowrap}
  table.headers td{font-family:var(--font-mono);overflow-wrap:anywhere;padding:1px 0}
  pre.body{margin:0;padding:8px;border-radius:6px;background:var(--surface);border:1px solid var(--border);font:var(--fs-caption)/1.45 var(--font-mono);max-height:420px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}
  @media (max-width:900px){.exchange{grid-template-columns:minmax(0,1fr)}
    details.call>summary{grid-template-columns:14px 52px 104px minmax(0,1fr) 60px} details.call>summary .expect{grid-row:2;grid-column:3 / 5} details.call>summary .at{grid-row:2;grid-column:5}
    .lines li.callrow{grid-template-columns:56px 52px 104px minmax(0,1fr)} .lines li.callrow .label{display:none} .lines li.callrow .expect{grid-column:3 / -1} .lines .call-error{grid-column:3 / -1}}
  @media (max-width:700px){.calls,.calls-head,.notes{margin-left:0}}
`;

export function apiReportHtml(log: StepLog, entries: Map<number, HarEntry>, attachments: Attachment[] = []): string {
  const name = path.basename(attachments[0]?.name ?? 'recording.json', '.json');
  const when = whenOf(log);
  const problems = log.cases.filter(failingStep);
  const calls = log.cases.flatMap((c) => c.steps.flatMap((s) => s.exchanges ?? []));
  const failedCalls = calls.filter(callFailed);
  const o = outcomeOf(log, 'API recording');
  const chips = `${countChips(o)}${FOUND}${evidenceChip(`Calls: ${plural(calls.length, 'call')}${failedCalls.length ? `, ${failedCalls.length} failed` : ''}`, failedCalls.length > 0)}`;

  const panel = problems.length
    ? `<section class="panel bad"><h2>What went wrong</h2>${problems.map((c) => {
        const at = failingStep(c) as LogStep;
        const first = firstErrorStep(c);
        const failed = c.steps.flatMap((s) => (s.exchanges ?? []).filter(callFailed).map((call) => ({ call, step: s }))).reverse().slice(0, 6);
        return `<div class="problem">
          <div class="problem-head">${resultChip(c.result)}<b>${escape(caseName(c))}</b><span>${escape(c.title)}</span></div>
          <div class="where">Marked ${escape(resultLabel(c.result))} on this step: <span class="label">${escape(at.step)}</span><b>${escape(at.text)}</b></div>
          ${first && first !== at ? `<div class="cause">${icon('warn')}Failed calls start earlier, in <span class="label">${escape(first.step)}</span>${escape(first.text)}. Look there first.</div>` : ''}
          ${failed.length ? `<div class="sub">Failed calls in this case, latest first</div><ul class="lines">${failed.map(({ call, step }) => `<li class="callrow"><span class="t plain">${escape(call.at)}</span><span class="label">${escape(step.step)}</span>${callCells(call)}${call.error ? `<span class="call-error err">${escape(call.error)}</span>` : ''}</li>`).join('')}</ul>` : '<div class="sub">No call failed in this case: the check itself failed (see the notes and the responses below).</div>'}
          ${notesOf(c).length ? `<div class="sub">Notes</div><ul class="lines">${notesOf(c).map((n) => `<li><span class="t plain">${escape(n.at)}</span><span class="label">${escape(n.step)}</span><span>${escape(n.text)}</span></li>`).join('')}</ul>` : ''}
        </div>`;
      }).join('')}</section>`
    : calmPanel(log, o);

  const env = environmentHtml([['Subject', log.subject], ['Config', log.config], ['Recorded', when], ['Length', log.duration], ['What was recorded', 'API calls sent through Rasto (no video)'], ['Recording', name], ['Rasto', log.rasto]]);

  const caseHtml = (c: LogCase) => {
    const failing = failingStep(c);
    const first = firstErrorStep(c);
    const steps = `<ul>${c.steps.map((s) => apiStepHtml(s, entries, { failedHere: s === failing ? `${resultLabel(c.result)} here` : null, firstError: s === first && s !== failing })).join('')}</ul>`;
    const count = c.steps.reduce((n, s) => n + (s.exchanges?.length ?? 0), 0);
    const head = `${resultChip(c.result)}<b>${escape(caseName(c))}</b><span class="title">${escape(c.title)}</span>`;
    return c.result === 'pass'
      ? `<section class="case"><details class="fold"><summary class="case-head">${head}<span class="muted">${plural(c.steps.length, 'step')}, ${plural(count, 'call')}</span></summary>${steps}</details></section>`
      : `<section class="case"><div class="case-head">${head}</div>${steps}</section>`;
  };
  const failures = failedCalls.length + log.cases.filter((c) => { const at = failingStep(c); return at && !(at.exchanges ?? []).some(callFailed); }).length;

  const body = `${panel}
${env}
<p class="help">Each step with the HTTP calls made while it was current (times since the start). Click a call to see its request and response; failed ones are open.${problems.length && o.passed ? ' Passed cases are folded: click one to see its steps.' : ''} Secrets (credential headers, password and token fields) are masked.</p>
<div class="steps api">${log.cases.map(caseHtml).join('')}</div>
${filesHtml(attachments, (file) => (file.endsWith('.har') ? 'every call with headers and bodies, secrets masked: open in Chrome DevTools → Network → Import' : 'the step log: each step with its time, notes and calls'))}
<footer>Recorded with Rasto${log.rasto ? ` ${escape(log.rasto)}` : ''}.</footer>`;

  return pageHtml({
    title: `${o.headline} · ${name} · Rasto API report`,
    brand: 'Rasto API report',
    api: true,
    outcome: o,
    meta: `${escape(log.subject)} / ${escape(log.config)} · ${escape(when)} · ${escape(log.duration)}`,
    chips,
    copies: 'Copies the cases, steps and calls as Markdown, to paste into a ticket.',
    failures,
    body,
    summary: summaryMarkdown(log, o, when, null),
    style: STYLE + API_STYLE,
    script: '',
  });
}

/** Writes an API recording's report: its step log and .har (both also attached). */
async function writeApiReport(logFile: string, log: StepLog): Promise<string> {
  const folder = path.dirname(logFile);
  const har = typeof log.network === 'object' ? path.join(folder, log.network.har) : null;
  const data = har ? await fs.readFile(har).catch(() => null) : null;
  const entries = new Map<number, HarEntry>();
  if (data) {
    try {
      for (const entry of (JSON.parse(data.toString('utf-8')) as { log: { entries: HarEntry[] } }).log.entries) {
        if (typeof entry._index === 'number') entries.set(entry._index, entry);
      }
    } catch {
      // A damaged .har: the calls are still listed from the step log.
    }
  }
  const attachments: Attachment[] = [{ name: path.basename(logFile), data: await fs.readFile(logFile), type: 'application/json' }];
  if (har && data && data.length <= ATTACH_MAX_BYTES) attachments.push({ name: path.basename(har), data, type: 'application/json' });
  const file = logFile.replace(/\.json$/, '.html');
  await fs.writeFile(file, apiReportHtml(log, entries, attachments));
  return file;
}

/** Writes <recording>.html next to the step log `logFile` and returns its path. */
export async function writeReport(logFile: string): Promise<string> {
  const folder = path.dirname(logFile);
  const log = JSON.parse(await fs.readFile(logFile, 'utf-8')) as StepLog;
  if (log.kind === 'api' || typeof log.video !== 'string') return writeApiReport(logFile, log);
  const video = path.join(folder, log.video);
  const size = (await fs.stat(video).catch(() => null))?.size ?? Infinity;
  const videoSrc = size <= EMBED_MAX_BYTES ? `data:video/mp4;base64,${(await fs.readFile(video)).toString('base64')}` : encodeURI(log.video);
  const har = typeof log.network === 'object' ? path.join(folder, log.network.har) : null;
  const requests = har ? await readHarRequests(har).catch(() => []) : [];
  // The step log and the .har ride inside the report (downloads), so one file is enough to send.
  const attachments: Attachment[] = [{ name: path.basename(logFile), data: await fs.readFile(logFile), type: 'application/json' }];
  if (har) {
    const data = await fs.readFile(har).catch(() => null);
    if (data && data.length <= ATTACH_MAX_BYTES) attachments.push({ name: path.basename(har), data, type: 'application/json' });
  }
  const file = logFile.replace(/\.json$/, '.html');
  await fs.writeFile(file, reportHtml(log as StepLog & { video: string }, videoSrc, requests, attachments));
  return file;
}
