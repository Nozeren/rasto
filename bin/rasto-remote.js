#!/usr/bin/env node
/**
 * Command line for Rasto's remote control. Prints Rasto's JSON answer; exits with 1 when it says ok: false.
 *
 *   rasto-remote status
 *   rasto-remote windows
 *   rasto-remote tabs
 *   rasto-remote record <file.feature | guide.md> (--window <title> | --tab <title or URL>) [--subject <name>] [--config <name>] [--run <R100>]
 *   rasto-remote record (<file.feature> | --steps "<Gherkin>") --api      (an API recording: no video)
 *   rasto-remote request <METHOD> <url> [--header k:v]… [--data <body> | --json <json>] [--timeout <ms>] [--expect <status>[,<status>…]]
 *   rasto-remote next | previous | pause | pass | fail | blocked | done | stop     (done ends a guide)
 *   rasto-remote tutorial schema | check <script.json> | render <script.json> | status [job]
 *   rasto-remote frames | recordings | evidence …
 *   rasto-remote skill [tutorials|testing] · rasto-remote integration install|status|uninstall claude   (bin/integration.js)
 */
const rasto = require('./remote-client');

const USAGE = `Usage:
  rasto-remote status
  rasto-remote windows
  rasto-remote tabs                (tabs of the browser on the debugging port, recordable headless)
  rasto-remote record <file.feature | guide.md> (--window <title> | --tab <title or URL>) [--subject <name>] [--config <name>] [--run <R100>]
                                   (--run: post the results, clips and logs to that TestRail run once saved)
  rasto-remote next | previous | pause | pass | fail | blocked | done | stop     (done ends a guide)
  rasto-remote note <text>         (a note on the step on screen: in the video, step log, report and TestRail)

API recordings (no video: the HTTP calls of each step are the evidence):
  rasto-remote record (<file.feature> | --steps "<Gherkin text>") --api [--subject <name>] [--config <name>] [--run <R100>]
  rasto-remote request <METHOD> <url> [--header "Name: value"]… [--data <body> | --json <json>] [--timeout <ms>] [--expect <status>[,<status>…]]
                                   (performed by Rasto, logged under the current step; prints the real response)

Tutorials (a script.json rendered to a narrated video, inside Rasto):
  rasto-remote tutorial schema                       (the script.json format and an example)
  rasto-remote tutorial check <script.json> [--base-url <url>] [--not-strict]
  rasto-remote tutorial render <script.json> [--base-url <url>] [--stages capture,voice,compose] [--voice <name>]
                                             [--output <file.mp4>] [--display-host <host>]
  rasto-remote tutorial status [job]                 (no job: the latest, and the recent jobs)
  rasto-remote tutorial cancel [job]

Evidence (recordings and tutorial videos):
  rasto-remote recordings [--limit 20] [--filter <text | case id | fail>]
  rasto-remote evidence [recording id or path] [--case <C101>]
  rasto-remote frames (--video <file.mp4> | --recording <id or path>) (--at 12,30.5 | --every 10 [--from s] [--to s] | --case <C101> --step <n or id>) [--width 960]

Agents:
  rasto-remote skill [tutorials|testing]             (prints a skill's SKILL.md)
  rasto-remote integration install|status|uninstall claude`;

const ACTIONS = ['next', 'previous', 'pause', 'pass', 'fail', 'blocked', 'done', 'stop'];

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function run(args) {
  const [command, ...rest] = args;
  if (command === 'status') return rasto.status();
  if (command === 'windows') return rasto.windows();
  if (command === 'tabs') return rasto.tabs();
  if (ACTIONS.includes(command)) return rasto.control(command);
  if (command === 'note' && rest.length) return rasto.note(rest.join(' '));
  const feature = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
  const api = rest.includes('--api');
  if (command === 'record' && (feature || option(rest, 'steps')) && (api || option(rest, 'window') || option(rest, 'tab'))) {
    return rasto.record({
      feature,
      steps: option(rest, 'steps'),
      api: api || undefined,
      window: option(rest, 'window'),
      tab: option(rest, 'tab'),
      subject: option(rest, 'subject'),
      config: option(rest, 'config'),
      run: option(rest, 'run'),
    });
  }
  if (command === 'request' && rest[0] && rest[1] && !rest[1].startsWith('--')) {
    try {
      return request(rest);
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (command === 'tutorial') return tutorial(rest);
  if (command === 'recordings') return rasto.recordings({ limit: option(rest, 'limit') && Number(option(rest, 'limit')), filter: option(rest, 'filter') });
  if (command === 'evidence') return rasto.evidence({ recording: rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined, case: option(rest, 'case') });
  if (command === 'frames' && (option(rest, 'video') || option(rest, 'recording') || option(rest, 'at') || option(rest, 'every') || option(rest, 'step'))) {
    const at = option(rest, 'at');
    const step = option(rest, 'step');
    return rasto.frames({
      video: option(rest, 'video'),
      recording: option(rest, 'recording'),
      at: at ? at.split(',').map(Number) : undefined,
      every: option(rest, 'every') ? Number(option(rest, 'every')) : undefined,
      from: option(rest, 'from') ? Number(option(rest, 'from')) : undefined,
      to: option(rest, 'to') ? Number(option(rest, 'to')) : undefined,
      step: step ? { case: option(rest, 'case'), step: /^\d+$/.test(step) ? Number(step) : step } : undefined,
      width: option(rest, 'width') ? Number(option(rest, 'width')) : undefined,
    });
  }
  return null;
}

/** request <METHOD> <url> [--header k:v]… [--data <body> | --json <json>] [--timeout <ms>] [--expect <status>[,<status>…]] */
function request([method, url, ...rest]) {
  const headers = {};
  rest.forEach((arg, i) => {
    if (arg !== '--header' && arg !== '-H') return;
    const value = rest[i + 1] ?? '';
    const colon = value.indexOf(':');
    if (colon < 1) throw new Error(`--header needs "Name: value", got "${value}"`);
    headers[value.slice(0, colon).trim()] = value.slice(colon + 1).trim();
  });
  const json = option(rest, 'json');
  let parsed;
  if (json !== undefined) {
    try {
      parsed = JSON.parse(json);
    } catch (error) {
      throw new Error(`--json is not valid JSON: ${error.message}`);
    }
  }
  const timeout = option(rest, 'timeout');
  const expect = option(rest, 'expect');
  return rasto.request({
    method: method.toUpperCase(),
    url,
    headers,
    body: option(rest, 'data'),
    json: parsed,
    timeoutMs: timeout ? Number(timeout) : undefined,
    expect: expect ? expect.split(',').map((s) => Number(s.trim())) : undefined,
  });
}

function tutorial([sub, ...rest]) {
  if (sub === 'schema') return rasto.tutorialSchema();
  if (sub === 'status') return rasto.tutorialStatus(rest[0]);
  const script = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
  if (sub === 'cancel') return rasto.tutorialCancel(rest[0]);
  if (sub === 'check' && script) return rasto.tutorialCheck({ script, baseUrl: option(rest, 'base-url'), strict: rest.includes('--not-strict') ? false : undefined });
  if (sub === 'render' && script) {
    const stages = option(rest, 'stages');
    return rasto.tutorialRender({
      script,
      baseUrl: option(rest, 'base-url'),
      stages: stages ? stages.split(',') : undefined,
      voice: option(rest, 'voice'),
      output: option(rest, 'output'),
      displayHost: option(rest, 'display-host'),
    });
  }
  return null;
}

/** `skill` and `integration` are served by bin/integration.js (skills and the Claude Code setup), without Rasto running. */
function integration(args) {
  let module;
  try {
    module = require('./integration.js');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || !String(error.message).includes('integration.js')) throw error;
    console.error('This Rasto has no agent integration yet (bin/integration.js is missing).');
    process.exit(1);
  }
  const run = module.main ?? module.run ?? module;
  if (typeof run !== 'function') {
    console.error('bin/integration.js does not export a function to run.');
    process.exit(1);
  }
  return Promise.resolve(run(args));
}

const argv = process.argv.slice(2);
if (argv[0] === 'skill' || argv[0] === 'integration') {
  integration(argv)
    .then((code) => process.exit(typeof code === 'number' ? code : 0))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
  return;
}
const pending = run(argv);
if (!pending) {
  console.error(USAGE);
  process.exit(2);
}
pending
  .then((answer) => {
    console.log(JSON.stringify(answer, null, 2));
    process.exit(answer.ok === false ? 1 : 0);
  })
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
