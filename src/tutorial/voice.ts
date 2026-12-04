/**
 * Voice: every `say` in the script becomes speech, one WAV per sentence. Sentence by sentence because the compose stage
 * needs to know when each sentence starts (to time the actions it talks about and the captions), and because an edit to
 * one sentence then re-renders only that sentence.
 *
 * The engine sits behind VoiceEngine, so a cloud voice can replace Piper by implementing `synthesize`. Clips are cached
 * under `<out>/voice/clips/` by engine id and text: re-running after a narration edit redoes only what changed.
 */
import { spawn } from 'child_process';
import { promises as fs, existsSync } from 'fs';
import os from 'os';
import path from 'path';
import { Script, hash } from './script';
import { onAbort } from './abort';

export interface VoiceEngine {
  /** Names the engine, voice and settings: a different id means different audio, so the cache key includes it. */
  readonly id: string;
  /** Writes `text` as speech to `outFile` (WAV, PCM 16-bit mono). */
  synthesize(text: string, outFile: string): Promise<void>;
}

export const PIPER_HOME = process.env.RASTO_PIPER_HOME || path.join(os.homedir(), 'apps', 'piper');
export const DEFAULT_VOICE = 'en_US-ryan-high';

/** Piper TTS (offline, free), run from its venv under ~/apps/piper with a model from ~/apps/piper/voices. */
export class PiperVoice implements VoiceEngine {
  readonly id: string;
  private readonly model: string;

  /** `lengthScale` > 1 speaks slower: a tutorial is easier to follow a little below conversational speed. */
  constructor(voice = DEFAULT_VOICE, private readonly lengthScale = 1.15) {
    // A voice is a name of a model in the voices folder, never a path (it comes from scripts and agents).
    const name = voice.replace(/\.onnx$/, '');
    if (!/^[\w.-]+$/.test(name) || name.startsWith('.')) throw new Error(`voice must be the name of a Piper voice in ${path.join(PIPER_HOME, 'voices')}, e.g. ${DEFAULT_VOICE}`);
    this.model = path.join(PIPER_HOME, 'voices', `${name}.onnx`);
    if (!existsSync(this.model)) throw new Error(`Piper voice not found: ${this.model}`);
    this.id = `piper:${path.basename(this.model, '.onnx')}:${lengthScale}`;
  }

  synthesize(text: string, outFile: string): Promise<void> {
    const bin = path.join(PIPER_HOME, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', 'piper');
    return new Promise((resolve, reject) => {
      const proc = spawn(bin, ['-m', this.model, '-f', outFile, '--length-scale', String(this.lengthScale)]);
      // Canceled: stop Piper and drop its half-written clip.
      const forget = onAbort(() => {
        proc.kill('SIGKILL');
        return fs.rm(outFile, { force: true });
      });
      proc.on('exit', forget);
      let stderr = '';
      proc.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-2000)));
      proc.on('error', reject);
      proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`piper exited with ${code}: ${stderr.trim()}`))));
      proc.stdin.end(text);
    });
  }
}

export interface Sentence {
  text: string;
  /** Relative to the voice folder. */
  file: string;
  duration: number;
}

export interface VoiceTrack {
  engine: string;
  /** Keyed by "intro", "outro" or a step id. */
  segments: Record<string, { text: string; sentences: Sentence[] }>;
}

/** Splits narration into sentences (keeps "e.g." and "1.5" together). */
export function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-Z"'“(])/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Duration of a PCM WAV file, from its header. */
export async function wavDuration(file: string): Promise<number> {
  const wav = await readWav(file);
  return wav.samples.length / wav.sampleRate;
}

export interface Wav {
  sampleRate: number;
  /** Mono, -1..1. */
  samples: Float32Array;
}

/** Reads a 16-bit PCM WAV (mono, or the first channel of several). */
export async function readWav(file: string): Promise<Wav> {
  const data = await fs.readFile(file);
  if (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${file} is not a WAV file`);
  let offset = 12;
  let sampleRate = 22050;
  let channels = 1;
  let bits = 16;
  while (offset + 8 <= data.length) {
    const id = data.toString('ascii', offset, offset + 4);
    let size = data.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      channels = data.readUInt16LE(body + 2);
      sampleRate = data.readUInt32LE(body + 4);
      bits = data.readUInt16LE(body + 14);
    } else if (id === 'data') {
      if (bits !== 16) throw new Error(`${file}: only 16-bit WAV is supported`);
      // Streamed WAVs leave the size at 0 or 0xFFFFFFFF.
      if (size === 0 || body + size > data.length) size = data.length - body;
      const frames = Math.floor(size / (2 * channels));
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++) samples[i] = data.readInt16LE(body + i * 2 * channels) / 32768;
      return { sampleRate, samples };
    }
    offset = body + size + (size % 2);
  }
  throw new Error(`${file} has no audio data`);
}

export function wavBytes(samples: Float32Array, sampleRate: number): Buffer {
  const out = Buffer.alloc(44 + samples.length * 2);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + samples.length * 2, 4);
  out.write('WAVEfmt ', 8, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20);
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), 44 + i * 2);
  }
  return out;
}

/** What the video says, segment by segment, in playing order: the script's narration plus each part's title card. */
export function narration(script: Script): { id: string; text: string }[] {
  return [
    { id: 'intro', text: script.intro.say },
    ...script.parts.flatMap((part, i) => [
      { id: `part-${i + 1}`, text: `Part ${i + 1}. ${part.title.replace(/[.!?]*$/, '')}.` },
      ...part.steps.map((step) => ({ id: step.id, text: step.say })),
    ]),
    { id: 'outro', text: script.outro.say },
  ];
}

export async function voice(
  script: Script,
  outDir: string,
  engine: VoiceEngine,
  options: { log?: (line: string) => void; progress?: (fraction: number) => void; concurrency?: number } = {},
): Promise<VoiceTrack> {
  const log = options.log ?? (() => undefined);
  const dir = path.join(outDir, 'voice');
  await fs.mkdir(path.join(dir, 'clips'), { recursive: true });

  const jobs: { text: string; file: string }[] = [];
  const track: VoiceTrack = { engine: engine.id, segments: {} };
  for (const segment of narration(script)) {
    const list: Sentence[] = sentences(segment.text).map((text) => ({
      text,
      file: path.join('clips', `${hash([engine.id, text])}.wav`),
      duration: 0,
    }));
    track.segments[segment.id] = { text: segment.text, sentences: list };
    for (const sentence of list) {
      if (!existsSync(path.join(dir, sentence.file)) && !jobs.some((job) => job.file === sentence.file)) {
        jobs.push({ text: sentence.text, file: sentence.file });
      }
    }
  }

  log(`voice: ${jobs.length} new sentence(s) to speak with ${engine.id}`);
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      const temp = path.join(dir, `${job.file}.part.wav`);
      await engine.synthesize(job.text, temp);
      await fs.rename(temp, path.join(dir, job.file));
      log(`voice: "${job.text.slice(0, 60)}"`);
      options.progress?.(++done / jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 3, jobs.length) }, worker));

  for (const segment of Object.values(track.segments)) {
    for (const sentence of segment.sentences) sentence.duration = await wavDuration(path.join(dir, sentence.file));
  }
  await fs.writeFile(path.join(dir, 'voice.json'), JSON.stringify(track, null, 2));
  return track;
}

export async function readVoiceTrack(outDir: string): Promise<VoiceTrack | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(outDir, 'voice', 'voice.json'), 'utf8')) as VoiceTrack;
  } catch {
    return null;
  }
}
