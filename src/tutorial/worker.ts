/**
 * Runs one tutorial job (a check or a render) in a Node child process that the Rasto app forks (tutorialjobs.ts), so a
 * render's minutes of CPU never block the app. It gets the job as its first IPC message and reports back over IPC:
 *   { type: 'log', line } · { type: 'progress', stage, fraction } · { type: 'done', result } · { type: 'error', error }
 */
import path from 'path';
import { abortAll } from './abort';
import { capture } from './capture';
import { check } from './check';
import { compose } from './compose';
import { allSteps, loadScript } from './script';
import { DEFAULT_VOICE, PiperVoice, voice } from './voice';

export type Stage = 'capture' | 'voice' | 'compose';

export type WorkerRequest =
  | { kind: 'check'; script: string; baseUrl?: string; strict?: boolean; outDir: string }
  | { kind: 'render'; script: string; baseUrl?: string; stages: Stage[]; voice?: string; output: string; workDir: string; displayHost?: string };

export type WorkerMessage =
  | { type: 'log'; line: string }
  | { type: 'progress'; stage: Stage | 'check'; fraction: number }
  | { type: 'done'; result: unknown }
  | { type: 'error'; error: string };

const send = (message: WorkerMessage) => process.send?.(message);
const log = (line: string) => send({ type: 'log', line });

async function run(request: WorkerRequest): Promise<unknown> {
  if (request.kind === 'check') {
    return check(request.script, request.outDir, { baseUrl: request.baseUrl, strict: request.strict, log, progress: (fraction) => send({ type: 'progress', stage: 'check', fraction }) });
  }
  const script = await loadScript(request.script);
  const baseUrl = request.baseUrl ?? script.app.baseUrl;
  const progress = (stage: Stage) => (fraction: number) => send({ type: 'progress', stage, fraction });
  log(`"${script.title}" -> ${request.workDir}`);
  if (request.stages.includes('capture')) {
    progress('capture')(0);
    await capture(script, request.workDir, baseUrl, { log, progress: progress('capture') });
  }
  if (request.stages.includes('voice')) {
    progress('voice')(0);
    await voice(script, request.workDir, new PiperVoice(request.voice || DEFAULT_VOICE), { log, progress: progress('voice') });
  }
  if (!request.stages.includes('compose')) return { title: script.title, slug: script.slug, workDir: path.resolve(request.workDir) };
  progress('compose')(0);
  const result = await compose(script, request.workDir, { output: request.output, baseUrl, log, progress: progress('compose'), displayHost: request.displayHost });
  const narration = allSteps(script).map((step) => ({ id: step.id, say: step.say }));
  return { title: script.title, slug: script.slug, ...result, workDir: path.resolve(request.workDir), narration };
}

// Canceled (or the app quits): close the browser, stop ffmpeg, remove half-written files, then leave. Nothing is
// reported: the app knows it canceled the job.
let stopping = false;
const stop = () => {
  if (stopping) return;
  stopping = true;
  void abortAll().finally(() => process.exit(143));
};
process.on('SIGTERM', stop);
// The app went away without telling us (crash, kill): don't keep rendering for nobody.
process.on('disconnect', stop);

process.once('message', (request: WorkerRequest) => {
  run(request)
    .then((result) => !stopping && send({ type: 'done', result }))
    .catch((error: unknown) => !stopping && send({ type: 'error', error: error instanceof Error ? error.message : String(error) }))
    // Let the last message reach the parent before leaving.
    .finally(() => setTimeout(() => process.exit(0), 50));
});
