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

async function readSlug(script: string): Promise<{ slug: string; title: string }> {
  const data = JSON.parse(await fs.readFile(script, 'utf-8'));
  if (typeof data.slug !== 'string' || !/^[a-z0-9-]+$/.test(data.slug)) throw new Error('script.json needs a slug (lowercase letters, digits and dashes)');
  return { slug: data.slug, title: String(data.title ?? data.slug) };
}

function newJob(kind: JobKind, script: string, title: string): Job {
  const job: Job = { job: `${kind}-${++counter}`, kind, script, title, state: 'queued', stage: 'queued', progress: 0, startedAt: new Date().toISOString(), log: [] };
  jobs.push(job);
  ctx().changed(job);
  return job;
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
    ctx().changed(job);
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
    const finish = (state: 'done' | 'error', value: unknown) => {
      if (finished) return;
      finished = true;
      job.state = state;
      job.stage = state;
      job.finishedAt = new Date().toISOString();
      if (state === 'done') {
        job.progress = 1;
        job.result = value;
      } else job.error = canceled.has(job.job) ? 'Canceled' : String(value);
      ctx().changed(job);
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
        ctx().changed(job);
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
  const { slug, title } = await readSlug(script);
  const job = newJob('check', script, title);
  const outDir = path.join(ctx().userData(), 'tutorials', 'checks', `${slug}-${job.job}`);
  return new Promise((resolve) => {
    enqueue(async () => {
      await runWorker(job, { kind: 'check', script, baseUrl, strict, outDir }, ['check']);
      resolve(job);
    });
  });
}

/** Starts a render in the background and returns its job at once. */
export async function renderScript(options: RenderOptions): Promise<Job> {
  const { slug, title } = await readSlug(options.script);
  const stages = STAGES.filter((stage) => !options.stages?.length || options.stages.includes(stage));
  if (!stages.length) throw new Error('stages must name capture, voice and/or compose');
  const job = newJob('render', options.script, title);
  enqueue(async () => {
    let output = options.output;
    if (!output) {
      const folder = path.join(ctx().root(), 'tutorials', slug);
      await fs.mkdir(folder, { recursive: true });
      output = path.join(folder, `${String(await nextSeq(folder)).padStart(2, '0')}_${slug}.mp4`);
    }
    const request: WorkerRequest = {
      kind: 'render',
      script: options.script,
      baseUrl: options.baseUrl,
      stages,
      voice: options.voice,
      output: path.resolve(output),
      workDir: workDir(options.script, slug),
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
  });
  return job;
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
  await fs.writeFile(log, JSON.stringify(data, null, 2));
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
export function cancelJob(id?: string): Job | undefined {
  const job = id ? jobs.find((j) => j.job === id) : jobs.find((j) => j.state === 'running') ?? jobs.find((j) => j.state === 'queued');
  if (!job || job.state === 'done' || job.state === 'error') return job;
  canceled.add(job.job);
  const worker = workers.get(job.job);
  if (worker) worker.kill();
  else {
    job.state = 'error';
    job.stage = 'error';
    job.error = 'Canceled';
    job.finishedAt = new Date().toISOString();
    ctx().changed(job);
  }
  return job;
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
    log: job.log.slice(-tail),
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
