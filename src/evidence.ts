/**
 * An agent's eyes on what Rasto recorded (remote API → rasto_recordings, rasto_evidence, rasto_frames). Nothing new is
 * computed here: recordings are History's list (output.ts), per-step console and failed requests are what the HTML
 * report shows (htmlreport.ts, from the step log and the .har), and the report itself is written the same way. An API
 * recording (kind "api") has no video: its evidence is the calls under each step, and frames are refused.
 */
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { ffmpegPath, runFfmpeg } from './compress';
import { requestsByStep, seconds, writeReport } from './htmlreport';
import { HistoryEntry, listHistory, readHarRequests, readHistoryEntry } from './output';

/** A recording's id: its step log's path under the recordings folder without ".json" (absolute when elsewhere). */
export function recordingId(root: string, log: string): string {
  const relative = path.relative(path.resolve(root), log);
  const inside = !relative.startsWith('..') && !path.isAbsolute(relative);
  return (inside ? relative : log).replace(/\.json$/, '').split(path.sep).join('/');
}

export async function listRecordings(root: string, extra: string[], options: { limit?: number; filter?: string } = {}): Promise<Record<string, unknown>[]> {
  const filter = options.filter?.trim().toLowerCase();
  const entries = (await listHistory(root, extra)).filter((entry) => {
    if (!filter) return true;
    if (filter === 'fail') return entry.overall === 'fail' || entry.cases.some((c) => c.result === 'fail');
    const text = [entry.subject, entry.config, entry.overall, entry.kind ?? '', ...entry.cases.flatMap((c) => [c.id, c.title, c.row ?? ''])].join(' ').toLowerCase();
    return text.includes(filter);
  });
  return entries.slice(0, Math.max(1, Math.min(200, options.limit ?? 20))).map((entry) => ({
    id: recordingId(root, entry.log),
    kind: entry.kind ?? 'test',
    ...(entry.kind === 'api'
      ? { har: entry.har, calls: entry.network?.requests ?? 0, failedCalls: entry.network?.failed ?? 0 }
      : { video: entry.video, videoExists: entry.videoExists }),
    log: entry.log,
    startedAt: entry.startedAt,
    duration: entry.duration,
    subject: entry.subject,
    config: entry.config,
    overall: entry.overall,
    cases: entry.cases.map((c) => ({ id: c.id, row: c.row, title: c.title, result: c.result, steps: c.steps.length })),
  }));
}

/** The real path (symlinks followed), or null when it doesn't exist. */
const real = (file: string) => fs.realpath(file).catch(() => null);

/**
 * A step log where History keeps them: <root>/<subject>/<config>/<name>.json, also after following symlinks (a link
 * inside the recordings folder must not reach files elsewhere).
 */
async function inRoot(root: string, log: string): Promise<boolean> {
  const [realRoot, realLog] = await Promise.all([real(root), real(log)]);
  if (!realRoot || !realLog) return false;
  const relative = path.relative(realRoot, realLog);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false;
  return relative.split(path.sep).length === 3 && path.relative(path.resolve(root), path.resolve(log)).split(path.sep).length === 3;
}

/**
 * Only Rasto's own recordings are read: step logs in the recordings folder (root) at the place History lists them, or
 * tutorials Rasto rendered (`extra`, from its list). Nothing else on disk is reachable through an id or a path.
 */
async function allowedLog(root: string, extra: string[], log: string): Promise<boolean> {
  if (await inRoot(root, log)) return true;
  const realLog = await real(log);
  if (!realLog) return false;
  for (const known of extra) if ((await real(known)) === realLog) return true;
  return false;
}

/** An allowed log whose video sits next to it (symlinks followed); an API recording has no video. */
async function allowedEntry(root: string, extra: string[], entry: HistoryEntry | null): Promise<boolean> {
  if (!entry || !(await allowedLog(root, extra, entry.log))) return false;
  if (entry.kind === 'api') return true;
  const [video, log] = await Promise.all([real(entry.video), real(entry.log)]);
  return !!video && !!log && path.dirname(video) === path.dirname(log);
}

/**
 * Finds a recording by id (from listRecordings), by the path of its .json, .mp4 or .html, or the latest one when
 * `recording` is empty.
 */
export async function findRecording(root: string, extra: string[], recording?: string): Promise<HistoryEntry> {
  if (!recording) {
    const [latest] = await listHistory(root, extra);
    if (!latest) throw new Error('No recordings yet');
    return latest;
  }
  const candidates = path.isAbsolute(recording)
    ? [recording.replace(/\.(mp4|html|har)$/i, '.json')]
    : [path.join(root, `${recording}.json`), path.join(root, recording.replace(/\.(mp4|json|har|html)$/i, '') + '.json')];
  for (const candidate of candidates) {
    const log = candidate.endsWith('.json') ? candidate : `${candidate}.json`;
    if (!(await allowedLog(root, extra, log))) continue;
    const entry = await readHistoryEntry(log);
    if (entry && (await allowedEntry(root, extra, entry))) return entry;
  }
  throw new Error(`No recording "${recording}": use an id from rasto_recordings, or the path of its .mp4, .json or .har`);
}

const cases = (entry: HistoryEntry, wanted?: string) => {
  const list = wanted
    ? entry.cases.filter((c) => [c.id, c.row ? `${c.id}.${c.row}` : '', c.row ? `${c.id} · ${c.row}` : ''].some((name) => name.toLowerCase() === wanted.toLowerCase()))
    : entry.cases;
  if (wanted && !list.length) throw new Error(`No case "${wanted}" in this recording (cases: ${entry.cases.map((c) => c.id + (c.row ? `.${c.row}` : '')).join(', ')})`);
  return list;
};

/** Per case and step: what happened, from the step log and the .har, plus the clips and the report. */
export async function evidence(root: string, extra: string[], recording?: string, caseId?: string): Promise<Record<string, unknown>> {
  const entry = await findRecording(root, extra, recording);
  const requests = entry.har ? await readHarRequests(entry.har).catch(() => []) : [];
  const byStep = requestsByStep(entry.cases, requests);
  let report: string | undefined;
  // The report is written next to the log: only inside the recordings folder.
  if (entry.kind !== 'tutorial' && (await inRoot(root, entry.log)) && !(await fs.lstat(entry.log.replace(/\.json$/, '.html')).then((s) => s.isSymbolicLink(), () => false))) {
    report = entry.log.replace(/\.json$/, '.html');
    const fresh = await fs.stat(report).then((r) => fs.stat(entry.log).then((l) => r.mtimeMs >= l.mtimeMs)).catch(() => false);
    if (!fresh) report = await writeReport(entry.log).catch(() => undefined);
  }
  const selected = cases(entry, caseId);
  if (entry.kind === 'api') return apiEvidence(root, entry, selected, report, entry.har ? await apiBodies(entry.har).catch(() => new Map()) : new Map());
  return {
    id: recordingId(root, entry.log),
    kind: entry.kind ?? 'test',
    video: entry.video,
    log: entry.log,
    ...(report ? { report } : {}),
    ...(entry.har ? { har: entry.har } : {}),
    duration: entry.duration,
    overall: entry.overall,
    ...(entry.browserConsole ? { browserConsole: entry.browserConsole } : {}),
    cases: selected.map((c) => ({
      id: c.id,
      row: c.row,
      title: c.title,
      result: c.result,
      clips: entry.clips.filter((clip) => clip.case === (c.row ? `${c.id} · ${c.row}` : c.id) || clip.case === c.title).map((clip) => ({ kind: clip.kind, file: clip.file, from: clip.from, to: clip.to })),
      steps: c.steps.map((step, index) => {
        const stepRequests = byStep.get(step) ?? [];
        const failed = stepRequests.filter((r) => r.failed);
        const errors = step.console?.filter((e) => e.level === 'error') ?? [];
        const warnings = step.console?.filter((e) => e.level === 'warn') ?? [];
        return {
          n: index + 1,
          step: step.step,
          text: step.text,
          at: seconds(step.at),
          ...(step.notes?.length ? { notes: step.notes } : {}),
          ...(step.actions?.length ? { actions: step.actions } : {}),
          ...(errors.length ? { consoleErrors: errors } : {}),
          ...(warnings.length ? { consoleWarnings: warnings } : {}),
          requests: stepRequests.length,
          ...(failed.length ? { failedRequests: failed.map((r) => ({ at: r.at, method: r.method, url: r.url, status: r.status, ...(r.error ? { error: r.error } : {}) })) } : {}),
        };
      }),
    })),
  };
}

/** What rasto_evidence shows of a body: its start, so an agent can assert on it without opening the .har. */
const EVIDENCE_BODY_MAX = 2048;

type CallBodies = { requestBody?: string; requestBodyCut?: true; responseBody?: string; responseBodyCut?: true; responseEncoding?: 'base64' };

/** The request and response bodies of an API recording's .har (already redacted), by call index, cut at EVIDENCE_BODY_MAX. */
async function apiBodies(har: string): Promise<Map<number, CallBodies>> {
  const parsed = JSON.parse(await fs.readFile(har, 'utf-8')) as {
    log?: { entries?: { _index?: number; request?: { postData?: { text?: string }; _truncated?: boolean }; response?: { content?: { text?: string; encoding?: string; _truncated?: boolean } } }[] };
  };
  const cut = (text: string, before = false) => {
    const over = text.length > EVIDENCE_BODY_MAX;
    return { text: over ? text.slice(0, EVIDENCE_BODY_MAX) : text, cut: over || before };
  };
  const bodies = new Map<number, CallBodies>();
  for (const e of parsed.log?.entries ?? []) {
    if (typeof e._index !== 'number') continue;
    const one: CallBodies = {};
    const sent = e.request?.postData?.text;
    if (sent) {
      const c = cut(sent, !!e.request?._truncated);
      one.requestBody = c.text;
      if (c.cut) one.requestBodyCut = true;
    }
    const got = e.response?.content?.text;
    if (got) {
      const c = cut(got, !!e.response?.content?._truncated);
      one.responseBody = c.text;
      if (c.cut) one.responseBodyCut = true;
      if (e.response?.content?.encoding === 'base64') one.responseEncoding = 'base64';
    }
    bodies.set(e._index, one);
  }
  return bodies;
}

/**
 * An API recording's evidence: per step its notes and calls, failed ones flagged (a 4xx / 5xx, or with `expect` a status
 * not in it, or no response), with the start of their bodies.
 */
function apiEvidence(root: string, entry: HistoryEntry, selected: HistoryEntry['cases'], report: string | undefined, bodies: Map<number, CallBodies>): Record<string, unknown> {
  const all = entry.cases.flatMap((c) => c.steps.flatMap((s) => s.exchanges ?? []));
  return {
    id: recordingId(root, entry.log),
    kind: 'api',
    log: entry.log,
    ...(report ? { report } : {}),
    ...(entry.har ? { har: entry.har } : {}),
    duration: entry.duration,
    overall: entry.overall,
    calls: all.length,
    failedCalls: all.filter((e) => e.failed).length,
    note: `Times are seconds since the start of the recording. Bodies are as stored (secrets masked), their first ${EVIDENCE_BODY_MAX / 1024} KB; requestBodyCut / responseBodyCut say there is more. Each call's headers and whole bodies are in the .har, by index, and in the report.`,
    cases: selected.map((c) => ({
      id: c.id,
      row: c.row,
      title: c.title,
      result: c.result,
      steps: c.steps.map((step, index) => {
        const calls = step.exchanges ?? [];
        const failed = calls.filter((e) => e.failed).length;
        return {
          n: index + 1,
          step: step.step,
          text: step.text,
          at: seconds(step.at),
          ...(step.notes?.length ? { notes: step.notes } : {}),
          calls: calls.map((e) => ({
            index: e.index,
            at: seconds(e.at),
            method: e.method,
            url: e.url,
            status: e.status,
            ms: e.ms,
            ...(e.expect ? { expected: e.expect } : {}),
            ...(e.failed ? { failed: true } : {}),
            ...(e.error ? { error: e.error } : {}),
            ...bodies.get(e.index),
          })),
          ...(failed ? { failedCalls: failed } : {}),
        };
      }),
    })),
  };
}

/** Frames per call: 60, or 200 at a width of 480 or less (a privacy sweep of a whole video at a glance). */
const MAX_FRAMES = 60;
const MAX_SMALL_FRAMES = 200;

export interface FramesRequest {
  video?: string;
  recording?: string;
  at?: number[];
  every?: number;
  /** With every: only from / to these seconds (to page through a long video). */
  from?: number;
  to?: number;
  /** A case (id, or id.row) and a step: its number (1-based, as rasto_evidence lists them) or, for a tutorial, its id. */
  step?: { case?: string; step: number | string };
  width?: number;
}

function videoLength(video: string): Promise<number> {
  // ffmpeg prints "Duration: 00:04:09.93" for its input; asked for no output, it then exits with an error.
  return new Promise((resolve) => {
    if (!ffmpegPath) return resolve(0);
    const proc = spawn(ffmpegPath, ['-nostdin', '-i', video]);
    let stderr = '';
    proc.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    proc.on('error', () => resolve(0));
    proc.on('close', () => {
      const match = /Duration: (\d+):(\d+):(\d+\.\d+)/.exec(stderr);
      resolve(match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0);
    });
  });
}

/** Extracts JPEGs at the asked times into `<cache>/<video hash>/`; returns them with their times (seconds). */
export async function frames(cache: string, root: string, extra: string[], request: FramesRequest): Promise<Record<string, unknown>> {
  if (request.video && request.recording) throw new Error('give either video or recording, not both');
  let video = request.video ? path.resolve(request.video) : '';
  let entry: HistoryEntry | null = null;
  if (!video) {
    entry = await findRecording(root, extra, request.recording);
    if (entry?.kind === 'api') {
      throw new Error('This is an API recording: it has no video, so there are no frames. Use rasto_evidence for its calls per step (failed ones flagged), or open its .html report.');
    }
    if (entry) video = entry.video;
  } else {
    // A video path must be a recording's or a rendered tutorial's: the one next to its step log.
    const log = video.replace(/\.mp4$/i, '.json');
    const found = (await allowedLog(root, extra, log)) ? await readHistoryEntry(log) : null;
    if (!found || !(await allowedEntry(root, extra, found)) || path.resolve(found.video) !== video) {
      throw new Error('video must be a recording in the recordings folder or a tutorial Rasto rendered (see rasto_recordings)');
    }
    entry = found;
  }
  const stat = await fs.stat(video).catch(() => null);
  if (!stat) throw new Error(`No video at ${video}`);
  const width = Math.max(160, Math.min(3840, Math.round(request.width ?? 960)));
  const cap = width <= 480 ? MAX_SMALL_FRAMES : MAX_FRAMES;
  let truncated = false;

  let times: { at: number; label?: string }[] = [];
  if (request.at?.length) times = request.at.map((at) => ({ at: Number(at) }));
  else if (request.every) {
    const length = await videoLength(video);
    if (!length) throw new Error(`Could not read the length of ${video}`);
    const from = Math.max(0, request.from ?? 0);
    const to = Math.min(length, request.to ?? length);
    const every = Math.max(0.5, Number(request.every));
    for (let at = from; at < to; at += every) times.push({ at: Math.round(at * 10) / 10 });
  } else if (request.step) {
    if (!entry) throw new Error('step needs a recording (or a video with its step log next to it)');
    const list = cases(entry, request.step.case);
    const wanted = request.step.step;
    const all = entry.cases.flatMap((c) => c.steps).map((s) => seconds(s.at)).sort((a, b) => a - b);
    for (const c of list) {
      const index = typeof wanted === 'number' || /^\d+$/.test(String(wanted))
        ? Number(wanted) - 1
        : c.steps.findIndex((s) => (s as { id?: string }).id === wanted);
      const step = c.steps[index];
      if (!step) throw new Error(`No step ${wanted} in case ${c.id} (it has ${c.steps.length})`);
      const start = seconds(step.at);
      const end = all.find((t) => t > start + 0.05) ?? start + 3;
      times.push({ at: Math.round((start + Math.min(0.8, (end - start) / 2)) * 10) / 10, label: `start of ${c.id} step ${wanted}` });
      times.push({ at: Math.round(Math.max(start, end - 0.3) * 10) / 10, label: `end of ${c.id} step ${wanted}` });
      if (!request.step.case) break;
    }
  } else throw new Error('Give at (seconds), every (seconds) or step ({ case, step })');
  times = times.filter((t) => Number.isFinite(t.at) && t.at >= 0);
  let next: number | undefined;
  if (times.length > cap) {
    truncated = true;
    next = times[cap].at;
    times = times.slice(0, cap);
  }

  const folder = path.join(cache, createHash('sha256').update(`${video}:${stat.mtimeMs}`).digest('hex').slice(0, 16));
  await fs.mkdir(folder, { recursive: true });
  const out: { at: number; file: string; label?: string }[] = [];
  for (const time of times) {
    const file = path.join(folder, `t${time.at.toFixed(1).padStart(6, '0')}_w${width}.jpg`);
    if (!(await fs.stat(file).catch(() => null))) {
      await runFfmpeg(['-ss', String(time.at), '-i', video, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '3', file]);
      if (!(await fs.stat(file).catch(() => null))) continue; // past the end
    }
    out.push({ at: time.at, file, ...(time.label ? { label: time.label } : {}) });
  }
  return { video, frames: out, ...(truncated ? { truncated: true, next: { from: next }, note: `Capped at ${cap} frames: call again with from ${next}${width > 480 ? ', or a width of 480 or less for up to 200' : ''}` } : {}) };
}
