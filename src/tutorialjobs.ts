/**
 * Tutorial jobs in the app: checks and renders of a tutorial script.json (src/tutorial/), started from ① Cases or by an
 * agent over the remote API. Each job runs in a child Node process (tutorial/worker.js), one at a time (each drives a
 * headless Chrome), and reports its stage and progress here; the window shows a progress line. A finished render gets a
 * step log next to its video (kind "tutorial", its steps and chapters), so it appears in History like a recording.
 */
import { fork } from 'child_process';
import { promises as fs } from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import type { PlanSummary } from './tutorial/compose';
import type { Stage, WorkerMessage, WorkerRequest } from './tutorial/worker';
import { formatTime, nextSeq } from './output';
import { checkBaseUrl, loadScript } from './tutorial/script';
import { PiperVoice } from './tutorial/voice';

export type JobKind = 'check' | 'render';

export interface Job {
  job: string;
  kind: JobKind;
  script: string;
  title?: string;
  state: 'queued' | 'running' | 'done' | 'error';
  stage: Stage | 'check' | 'queued' | 'done' | 'error';
  /** 0-1 over the whole job. */
  progress: number;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  log: string[];
  result?: unknown;
}

/** The worker of a running job, to cancel it; canceled ids, so a queued job is skipped. */
const workers = new Map<string, ReturnType<typeof fork>>();
const canceled = new Set<string>();

export interface RenderOptions {
  script: string;
  baseUrl?: string;
  stages?: Stage[];
  voice?: string;
  output?: string;
  displayHost?: string;
}

interface Context {
  /** <userData>: work folders, check screenshots and the list of tutorials rendered outside the recordings folder. */
  userData: () => string;
  /** The recordings folder: renders go to <root>/tutorials/<slug>/NN_<slug>.mp4 unless an output is given. */
  root: () => string;
  /** Called on every change of a job (for the progress line). */
  changed: (job: Job) => void;
  /** Called when a render has finished and has a step log (to refresh History). */
  rendered: (log: string) => void;
}

const LOG_LINES = 200;
/** How much of a render each stage is, roughly (a full render of a 4-minute video: ~3 min capture, ~2 voice, ~8 compose). */
const WEIGHT: Record<Stage, number> = { capture: 0.3, voice: 0.15, compose: 0.55 };
const STAGES: Stage[] = ['capture', 'voice', 'compose'];

const jobs: Job[] = [];
let queue: Promise<void> = Promise.resolve();
let counter = 0;
let context: Context | null = null;

export function setupTutorialJobs(ctx: Context): void {
  context = ctx;
}

function ctx(): Context {
  if (!context) throw new Error('Tutorial jobs are not set up');
  return context;
}

/** Work folder of a script: per script file, so its cached capture and voice are reused by the next render. */
function workDir(script: string, slug: string): string {
  return path.join(ctx().userData(), 'tutorials', `${slug}-${createHash('sha256').update(path.resolve(script)).digest('hex').slice(0, 8)}`);
}

/** Loads and checks the script (and the app URL override) before a job is queued, so a mistake is answered at once. */
async function readSlug(script: string, baseUrl?: string): Promise<{ slug: string; title: string }> {
  const loaded = await loadScript(script);
  if (baseUrl) checkBaseUrl(baseUrl);
  return { slug: loaded.slug, title: loaded.title };
}

/** Tells the window; never throws (the window may be gone, e.g. closed on macOS while the app keeps running). */
function notify(job: Job): void {
  try {
    ctx().changed(job);
  } catch (error) {
    console.error(`[tutorial] could not show the job: ${(error as Error).message}`);
  }
}

function newJob(kind: JobKind, script: string, title: string): Job {
  const job: Job = { job: `${kind}-${++counter}`, kind, script, title, state: 'queued', stage: 'queued', progress: 0, startedAt: new Date().toISOString(), log: [] };
  jobs.push(job);
  notify(job);
  return job;
}

function fail(job: Job, error: string): void {
  job.state = 'error';
  job.stage = 'error';
  job.error = error;
  job.finishedAt = new Date().toISOString();
  notify(job);
}

/** Runs the worker for `job`; resolves when it ends (never rejects: the job records the error). */
function runWorker(job: Job, request: WorkerRequest, stages: (Stage | 'check')[]): Promise<void> {
  return new Promise((resolve) => {
    if (canceled.has(job.job)) {
      resolve();
      return;
    }
    job.state = 'running';
    job.stage = stages[0];
    notify(job);
    const child = fork(path.join(__dirname, 'tutorial', 'worker.js'), [], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    });
    const append = (line: string) => {
      job.log.push(line);
      if (job.log.length > LOG_LINES) job.log.splice(0, job.log.length - LOG_LINES);
    };
    for (const stream of [child.stdout, child.stderr]) stream?.on('data', (chunk: Buffer) => chunk.toString().split('\n').filter(Boolean).forEach(append));
    let finished = false;
    const finish = (outcome: 'done' | 'error', value: unknown) => {
      if (finished) return;
      finished = true;
      // A canceled job is canceled, whatever the worker managed to say before it stopped.
      const state = canceled.has(job.job) ? 'error' : outcome;
      job.state = state;
      job.stage = state;
      job.finishedAt = new Date().toISOString();
      if (state === 'done') {
        job.progress = 1;
        job.result = value;
      } else job.error = canceled.has(job.job) ? 'Canceled' : String(value);
      notify(job);
      resolve();
    };
    child.on('message', (message: WorkerMessage) => {
      if (message.type === 'log') append(message.line);
      else if (message.type === 'progress') {
        job.stage = message.stage;
        if (message.stage === 'check') job.progress = message.fraction;
        else {
          const total = stages.reduce((sum, stage) => sum + WEIGHT[stage as Stage], 0);
          const before = stages.slice(0, stages.indexOf(message.stage)).reduce((sum, stage) => sum + WEIGHT[stage as Stage], 0);
          job.progress = Math.min(0.999, (before + WEIGHT[message.stage] * message.fraction) / total);
        }
        notify(job);
      } else if (message.type === 'done') finish('done', message.result);
      else if (message.type === 'error') finish('error', message.error);
    });
    workers.set(job.job, child);
    child.on('error', (error) => finish('error', error.message));
    child.on('exit', (code) => {
      workers.delete(job.job);
      finish('error', canceled.has(job.job) ? 'Canceled' : `The tutorial engine stopped (exit code ${code})${job.log.length ? `: ${job.log[job.log.length - 1]}` : ''}`);
    });
    child.send(request);
  });
}

function enqueue(work: () => Promise<void>): void {
  queue = queue.then(work, work);
}

/** A dry run of the script; resolves with the check's result when it is done (it waits for jobs before it). */
export async function checkScript(script: string, baseUrl?: string, strict?: boolean): Promise<Job> {
  const { slug, title } = await readSlug(script, baseUrl);
  const job = newJob('check', script, title);
  const outDir = path.join(ctx().userData(), 'tutorials', 'checks', `${slug}-${job.job}`);
  return new Promise((resolve) => {
    enqueue(async () => {
      await prune().catch(() => undefined);
      await runWorker(job, { kind: 'check', script, baseUrl, strict, outDir }, ['check']);
      resolve(job);
    });
  });
}

/**
 * A chosen output must not replace files that aren't this tutorial's: the render writes <name>.mp4, .json, .srt and
 * .chapters.md. They may exist only as an earlier render of the same tutorial (its .json says kind "tutorial" and
 * this slug); e.g. an output of package.mp4 next to a package.json is refused.
 */
export async function checkOutput(output: string, slug: string): Promise<void> {
  const base = output.replace(/\.mp4$/i, '');
  const log = `${base}.json`;
  const siblings = [output, log, `${base}.srt`, `${base}.chapters.md`];
  const existing = [];
  for (const file of siblings) if (await fs.stat(file).catch(() => null)) existing.push(file);
  if (!existing.length) return;
  const earlier = await fs.readFile(log, 'utf-8').then((text) => JSON.parse(text), () => null);
  if (earlier?.kind === 'tutorial' && earlier.config === slug) return;
  throw new Error(`output would replace ${existing.map((file) => path.basename(file)).join(', ')}, which ${existing.length === 1 ? 'is' : 'are'} not an earlier render of this tutorial: choose another name`);
}

/** Starts a render in the background and returns its job at once. */
export async function renderScript(options: RenderOptions): Promise<Job> {
  const { slug, title } = await readSlug(options.script, options.baseUrl);
  // The voice must exist (a name in the Piper voices folder) before minutes of capture are spent.
  if (options.voice || !options.stages?.length || options.stages.includes('voice')) new PiperVoice(options.voice || undefined);
  const stages = STAGES.filter((stage) => !options.stages?.length || options.stages.includes(stage));
  if (!stages.length) throw new Error('stages must name capture, voice and/or compose');
  if (options.output) await checkOutput(path.resolve(options.output), slug);
  const job = newJob('render', options.script, title);
  const work = workDir(options.script, slug);
  busyWork.set(work, (busyWork.get(work) ?? 0) + 1);
  enqueue(async () => {
    try {
      await renderQueued(job, options, slug, stages, work);
    } finally {
      const left = (busyWork.get(work) ?? 1) - 1;
      if (left > 0) busyWork.set(work, left);
      else busyWork.delete(work);
    }
  });
  return job;
}

async function renderQueued(job: Job, options: RenderOptions, slug: string, stages: Stage[], work: string): Promise<void> {
  if (canceled.has(job.job)) return;
  let output = options.output;
  try {
    // Marks the work folder as used now: prune ages work folders by this, not by when they were captured.
    await fs.mkdir(work, { recursive: true });
    await fs.writeFile(path.join(work, USED_MARKER), new Date().toISOString());
    if (!output) {
      const folder = path.join(ctx().root(), 'tutorials', slug);
      await fs.mkdir(folder, { recursive: true });
      output = path.join(folder, `${String(await nextSeq(folder)).padStart(2, '0')}_${slug}.mp4`);
    } else await checkOutput(path.resolve(output), slug); // again: something may have appeared while queued
    await prune();
  } catch (error) {
    fail(job, (error as Error).message);
    return;
  }
  const request: WorkerRequest = {
    kind: 'render',
    script: options.script,
    baseUrl: options.baseUrl,
    stages,
    voice: options.voice,
    output: path.resolve(output),
    workDir: work,
    displayHost: options.displayHost,
  };
  await runWorker(job, request, stages);
  if (job.state === 'done' && stages.includes('compose')) {
    try {
      const log = await writeTutorialLog(job.result as RenderResult);
      (job.result as RenderResult).log = log;
      ctx().rendered(log);
    } catch (error) {
      job.log.push(`History entry not written: ${(error as Error).message}`);
    }
  }
}

interface RenderResult {
  title: string;
  slug: string;
  video: string;
  srt: string;
  chapters: string;
  duration: number;
  seconds: number;
  workDir: string;
  summary: PlanSummary;
  narration: { id: string; say: string }[];
  log?: string;
}

/** The render's step log, next to its video: what History, rasto_recordings and rasto_frames read. */
async function writeTutorialLog(result: RenderResult): Promise<string> {
  const log = result.video.replace(/\.mp4$/i, '') + '.json';
  const { summary } = result;
  // Steps as History shows them: the step id and its narration, at its time in the video.
  const steps = summary.steps.map((step) => ({
    at: formatTime(step.start * 1000),
    step: step.id,
    text: result.narration.find((said) => said.id === step.id)?.say ?? step.id,
    id: step.id,
  }));
  const data = {
    kind: 'tutorial',
    video: path.basename(result.video),
    subject: 'tutorials',
    config: result.slug,
    startedAt: new Date().toISOString(),
    duration: formatTime(summary.length * 1000),
    overall: 'done',
    chapters: summary.chapters,
    pauses: summary.pauses,
    srt: path.basename(result.srt),
    chaptersMd: path.basename(result.chapters),
    cases: [{ id: result.slug, row: null, title: result.title, result: 'done', steps }],
  };
  await fs.writeFile(`${log}.part`, JSON.stringify(data, null, 2));
  await fs.rename(`${log}.part`, log);
  const index = path.join(ctx().userData(), 'tutorials', 'rendered.json');
  const known: string[] = JSON.parse(await fs.readFile(index, 'utf-8').catch(() => '[]'));
  if (!known.includes(log)) await fs.writeFile(index, JSON.stringify([...known, log], null, 2));
  return log;
}

/** Tutorials rendered so far (their step logs), for History when they are outside the recordings folder. */
export async function renderedLogs(): Promise<string[]> {
  if (!context) return [];
  const index = path.join(context.userData(), 'tutorials', 'rendered.json');
  return JSON.parse(await fs.readFile(index, 'utf-8').catch(() => '[]'));
}

/**
 * Stops a job: a running one's worker is killed (its Chrome and ffmpeg with it), a queued one never starts. Cached
 * stages that finished stay cached. Default: the running job.
 */
export function cancelJob(id?: string): { job?: Job; finished?: boolean } {
  const job = id ? jobs.find((j) => j.job === id) : jobs.find((j) => j.state === 'running') ?? jobs.find((j) => j.state === 'queued');
  if (!job) return {};
  if (job.state === 'done' || job.state === 'error') return { job, finished: true };
  canceled.add(job.job);
  const worker = workers.get(job.job);
  if (worker) worker.kill('SIGTERM');
  else fail(job, 'Canceled');
  return { job };
}

/** The app is quitting: stop every job (each worker cleans up its half-written files). */
export function stopAllJobs(): void {
  for (const job of jobs) if (job.state === 'running' || job.state === 'queued') canceled.add(job.job);
  for (const worker of workers.values()) worker.kill('SIGTERM');
}

const KEEP_CHECKS = 10;
/** Written into a work folder each time a render starts: the folder's last use, for prune. */
const USED_MARKER = 'used';
/** Work folders of queued and running renders (with how many), which prune must leave alone. */
const busyWork = new Map<string, number>();
const KEEP_FRAME_SETS = 30;
const WORK_MAX_AGE_DAYS = 30;

/** Removes all but the newest `keep` folders in `dir` (by modification time). */
async function keepNewest(dir: string, keep: number, olderThanMs = 0): Promise<void> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const folders = await Promise.all(
    entries.filter((entry) => entry.isDirectory()).map(async (entry) => {
      const full = path.join(dir, entry.name);
      return { full, name: entry.name, mtime: (await fs.stat(full)).mtimeMs };
    }),
  );
  folders.sort((a, b) => b.mtime - a.mtime);
  const now = Date.now();
  for (const [index, folder] of folders.entries()) {
    if (index >= keep || (olderThanMs && now - folder.mtime > olderThanMs)) await fs.rm(folder.full, { recursive: true, force: true });
  }
}

/**
 * Keeps the user-data folder from growing forever: the last 10 check folders, the last 30 frame sets, and work
 * folders (cached capture and voice) used in the last 30 days.
 */
export async function prune(): Promise<void> {
  const data = ctx().userData();
  await keepNewest(path.join(data, 'tutorials', 'checks'), KEEP_CHECKS);
  await keepNewest(path.join(data, 'frames'), KEEP_FRAME_SETS);
  const tutorials = path.join(data, 'tutorials');
  const entries = await fs.readdir(tutorials, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'checks') continue;
    const full = path.join(tutorials, entry.name);
    if (busyWork.has(full)) continue; // a queued or running render needs it
    const used = (await fs.stat(path.join(full, USED_MARKER)).catch(() => fs.stat(path.join(full, 'capture', 'timeline.json'))).catch(() => fs.stat(full))).mtimeMs;
    if (Date.now() - used > WORK_MAX_AGE_DAYS * 86_400_000) await fs.rm(full, { recursive: true, force: true });
  }
}

/** The recent jobs, newest first, in short. */
export function recentJobs(limit = 10): Record<string, unknown>[] {
  return jobs.slice(-limit).reverse().map((job) => ({ job: job.job, kind: job.kind, title: job.title, script: job.script, state: job.state, stage: job.stage, progress: Math.round(job.progress * 1000) / 1000, startedAt: job.startedAt, ...(job.error ? { error: job.error } : {}) }));
}

export function findJob(id?: string): Job | undefined {
  return id ? jobs.find((job) => job.job === id) : jobs[jobs.length - 1];
}

/** The job as the status answers it: when a render is done, its files and the plan summary. */
export function describeJob(job: Job, tail = 20): Record<string, unknown> {
  const base = {
    job: job.job,
    kind: job.kind,
    script: job.script,
    title: job.title,
    state: job.state,
    stage: job.stage,
    progress: Math.round(job.progress * 1000) / 1000,
    startedAt: job.startedAt,
    ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
    ...(job.error ? { error: job.error } : {}),
    log: tail > 0 ? job.log.slice(-tail) : [],
  };
  if (job.state !== 'done' || !job.result) return base;
  if (job.kind === 'check') return { ...base, check: job.result };
  const result = job.result as Partial<RenderResult>;
  return {
    ...base,
    ...(result.video
      ? {
          video: result.video,
          srt: result.srt,
          chaptersMd: result.chapters,
          historyLog: result.log,
          renderSeconds: Math.round(result.seconds ?? 0),
          plan: result.summary,
        }
      : { note: 'Done without compose: run again with stages including "compose" for the video.' }),
    workDir: result.workDir,
  };
}

/** The job that is running, if any (the progress line). */
export function runningJob(): Job | undefined {
  return jobs.find((job) => job.state === 'running');
}
