/**
 * The tutorial pipeline from the command line (plain Node, no Electron):
 *
 *   npm run tutorial -- <script.json> [--stage capture|voice|compose|all] [--out <dir>] [--base-url <url>]
 *                       [--voice <piper voice name>] [--output <file.mp4>] [--force] [--from <s>] [--to <s>]
 *                       [--display-host rumo.example.com] [--eyebrow "For new testers"] [--next "Report a bug"]
 *
 * Stages are cached in the work folder (default tutorial-output/<slug>/): capture is reused while the actions stay the
 * same, voice re-renders only sentences whose text changed, compose always re-renders from what is saved.
 * --base-url points the script at another instance of the app without editing it; --from/--to render a part of the
 * video (for checking a moment quickly).
 */
import path from 'path';
import { capture } from './capture';
import { compose } from './compose';
import { loadScript } from './script';
import { DEFAULT_VOICE, PiperVoice, voice } from './voice';

interface Args {
  script: string;
  stage: 'capture' | 'voice' | 'compose' | 'all';
  out?: string;
  baseUrl?: string;
  voice: string;
  output?: string;
  force: boolean;
  from?: number;
  to?: number;
  displayHost?: string;
  eyebrow?: string;
  next?: string;
}

function parse(argv: string[]): Args {
  const args: Args = { script: '', stage: 'all', voice: DEFAULT_VOICE, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Error(`${arg} needs a value`);
      return next;
    };
    if (arg === '--stage') {
      const stage = value();
      if (!['capture', 'voice', 'compose', 'all'].includes(stage)) throw new Error(`unknown stage "${stage}"`);
      args.stage = stage as Args['stage'];
    } else if (arg === '--out') args.out = value();
    else if (arg === '--base-url') args.baseUrl = value();
    else if (arg === '--voice') args.voice = value();
    else if (arg === '--output') args.output = value();
    else if (arg === '--from') args.from = Number(value());
    else if (arg === '--to') args.to = Number(value());
    else if (arg === '--force') args.force = true;
    else if (arg === '--display-host') args.displayHost = value();
    else if (arg === '--eyebrow') args.eyebrow = value();
    else if (arg === '--next') args.next = value();
    else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}`);
    else args.script = arg;
  }
  if (!args.script) throw new Error('usage: npm run tutorial -- <script.json> [--stage capture|voice|compose|all] [--out dir] [--base-url url] [--voice name] [--output file.mp4] [--force]');
  return args;
}

async function main(): Promise<void> {
  const args = parse(process.argv.slice(2));
  const script = await loadScript(args.script);
  const out = path.resolve(args.out ?? path.join('tutorial-output', script.slug));
  const baseUrl = args.baseUrl ?? script.app.baseUrl;
  const log = (line: string) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
  log(`"${script.title}" -> ${out}`);

  if (args.stage === 'capture' || args.stage === 'all') await capture(script, out, baseUrl, { force: args.force, log });
  if (args.stage === 'voice' || args.stage === 'all') await voice(script, out, new PiperVoice(args.voice), { log });
  if (args.stage === 'compose' || args.stage === 'all') {
    const result = await compose(script, out, { output: args.output, baseUrl, log, from: args.from, to: args.to, displayHost: args.displayHost, eyebrow: args.eyebrow, next: args.next });
    log(`video ${result.video} (${result.duration.toFixed(1)} s, rendered in ${result.seconds.toFixed(0)} s)`);
    log(`captions ${result.srt}`);
    log(`chapters ${result.chapters}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
