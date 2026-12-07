#!/usr/bin/env node
/**
 * `rasto`: Rasto from the terminal, without opening the app (docs/design/headless.md, docs/remote-control.md). Every
 * command that needs the app starts it (hidden, remote control on for that session) when it isn't running;
 * RASTO_NO_AUTOSTART=1 turns that off. Prints Rasto's JSON answer and exits with 1 when it says ok: false.
 *
 * `rasto-remote` (bin/rasto-remote.js) is the same command under its old name; there `stop` still stops the recording.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const rasto = require('./remote-client');
const launcher = require('./launcher');
const configKeys = require('./config-keys');

/** Set by bin/rasto-remote.js: the old name, where `stop` stops the recording (as it always did) instead of Rasto. */
const legacy = !!process.env.RASTO_CLI_LEGACY_NAME;
const NAME = legacy ? 'rasto-remote' : 'rasto';

const USAGE = `Usage: ${NAME} <command>   (Rasto starts by itself, hidden, when a command needs it)

The app:
  ${NAME} start [--show] [--no-hud]     start Rasto hidden with remote control on (--no-hud: no HUD on video recordings)
  ${NAME} stop [--force]                quit Rasto (refused while recording; --force stops, saves, then quits)
  ${NAME} show                          show the window
  ${NAME} status                        what Rasto is doing ({ running: false } when it isn't running)
  ${NAME} doctor                        checks everything Rasto needs, and says what to fix

Settings (no window needed; secrets are never shown and are stored encrypted):
  ${NAME} config                        list the settings this command can change
  ${NAME} config get <key>
  ${NAME} config set <key> <value>
  ${NAME} config set testrail.key -     (a secret: from stdin, or --from-env <VAR>; also rumo.token)
  ${NAME} config test testrail|rumo     check the connection

Recording:
  ${NAME} windows                       windows and screens that can be recorded
  ${NAME} tabs                          tabs of the browser on the debugging port (recordable headless)
  ${NAME} record (<file.feature | guide.md> | --steps "<Gherkin>" | --testrail <C101,C102 | R100>)
                 (--window <title> | --tab <title or URL> | --api)
                 [--subject <name>] [--config <name>] [--run <R100>] [--no-hud]
                                   (--run: post results to that TestRail run once saved; --no-hud: no HUD, no countdown)
  ${NAME} next | previous | pause | pass | fail | blocked | done          (done ends a guide)
  ${NAME} ${legacy ? 'stop' : 'stop-recording'}                ends the recording and saves it
  ${NAME} note <text>                   a note on the step on screen
  ${NAME} request <METHOD> <url> [--header "Name: value"]… [--data <body> | --json <json>] [--timeout <ms>] [--expect <status>[,…]]
                                   (API recordings: performed by Rasto, logged under the current step)

After a recording (what the Done screen offers):
  ${NAME} post testrail <R100>          post the recording just saved to a TestRail run
  ${NAME} post rumo [recording]         send a recording (default: the one just saved) to Rumo
  ${NAME} retry-save                    try again after a failed save
  ${NAME} unsaved [save <id> | discard <id>]   recordings that did not finish saving (a crash, a full disk)

Evidence:
  ${NAME} recordings [--limit 20] [--filter <text | case id | fail | api>]
  ${NAME} evidence [recording id or path] [--case <C101>]
  ${NAME} frames (--video <file.mp4> | --recording <id or path>) (--at 12,30.5 | --every 10 [--from s] [--to s] | --case <C101> --step <n or id>) [--width 960]

Tutorials (a script.json rendered to a narrated video):
  ${NAME} tutorial schema | check <script.json> [--base-url <url>] [--not-strict]
  ${NAME} tutorial render <script.json> [--base-url <url>] [--stages capture,voice,compose] [--voice <name>] [--output <file.mp4>] [--display-host <host>]
  ${NAME} tutorial status [job] | cancel [job]

Agents and setup:
  ${NAME} skill [tutorials|testing]     print a skill's SKILL.md
  ${NAME} integration install cli       put \`rasto\` on your PATH
  ${NAME} integration install|status|uninstall claude

Environment: RASTO_NO_AUTOSTART=1 (never start Rasto), RASTO_APP (the app or a source checkout to start),
RASTO_USER_DATA (another user-data folder).`;

const ACTIONS = ['next', 'previous', 'pause', 'pass', 'fail', 'blocked', 'done'];

/** Lowering privacy is allowed in a dialog Rasto shows (not here): say where to look while the request waits. */
const confirmHint = (what) => process.stderr.write(`Confirm in the Rasto dialog: ${what} (Cancel or no answer in 60 s: not done)…\n`);

function option(args, name) {
  const index = args.indexOf(`--${name}`);
  return index === -1 ? undefined : args[index + 1];
}

function run(args) {
  const [command, ...rest] = args;
  if (command === 'start') {
    const noHud = rest.includes('--no-hud');
    if (noHud) confirmHint('no HUD for this session');
    return launcher.start({ show: rest.includes('--show'), noHud });
  }
  if (command === 'stop' && !legacy) return stop(rest.includes('--force'));
  if (command === 'show') return rasto.show();
  if (command === 'status') return rasto.status();
  if (command === 'config') return config(rest);
  if (command === 'windows') return rasto.windows();
  if (command === 'tabs') return rasto.tabs();
  if (ACTIONS.includes(command)) return rasto.control(command);
  if (command === 'stop-recording' || (legacy && command === 'stop')) return rasto.control('stop');
  if (command === 'control' && rest[0]) return rasto.control(rest[0]);
  if (command === 'note' && rest.length) return rasto.note(rest.join(' '));
  if (command === 'retry-save') return rasto.retrySave();
  if (command === 'unsaved') {
    if (!rest[0]) return rasto.unsaved();
    if (rest[0] === 'save' && rest[1]) return rasto.unsavedSave(rest[1]);
    if (rest[0] === 'discard' && rest[1]) return rasto.unsavedDiscard(rest[1]);
    return null;
  }
  if (command === 'post' && rest[0] === 'testrail' && rest[1]) return rasto.postTestRail(rest[1]);
  if (command === 'post' && rest[0] === 'rumo') return rasto.postRumo(rest[1] && !rest[1].startsWith('--') ? rest[1] : undefined);
  const feature = rest[0] && !rest[0].startsWith('--') ? rest[0] : undefined;
  const api = rest.includes('--api');
  if (command === 'record' && (feature || option(rest, 'steps') || option(rest, 'testrail')) && (api || option(rest, 'window') || option(rest, 'tab'))) {
    // No HUD on a window or screen: what is on screen is recorded without telling anyone there. A tab or an API
    // recording has no HUD anyway.
    if (rest.includes('--no-hud') && !api && !option(rest, 'tab')) confirmHint(`record "${option(rest, 'window')}" with no HUD`);
    return rasto.record({
      feature,
      steps: option(rest, 'steps'),
      testrail: option(rest, 'testrail'),
      api: api || undefined,
      window: option(rest, 'window'),
      tab: option(rest, 'tab'),
      subject: option(rest, 'subject'),
      config: option(rest, 'config'),
      run: option(rest, 'run'),
      hud: rest.includes('--no-hud') ? false : undefined,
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

/** rasto stop [--force]: quits Rasto and waits until it is gone. Not running is not an error. */
async function stop(force) {
  const answer = await rasto.quit(force);
  if (!answer) return { ok: true, running: false, stopped: false };
  if (!answer.ok) return answer;
  // With --force a recording is saved first: compressing a long video takes minutes.
  const gone = await launcher.waitGone(answer.pid, answer.savingFirst ? 30 * 60_000 : 30_000);
  return gone ? { ok: true, stopped: true, pid: answer.pid, savedFirst: !!answer.savingFirst } : { ok: false, error: `Rasto (pid ${answer.pid}) is still running`, pid: answer.pid };
}

// ---------- config ----------

const settingsFile = () => path.join(launcher.userDataFolder(), 'settings.json');

function readSettingsFile() {
  try {
    return JSON.parse(fs.readFileSync(settingsFile(), 'utf-8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`${settingsFile()} is not valid JSON (${error.message}): fix or remove it`);
  }
}

function readStdin() {
  if (process.stdin.isTTY) process.stderr.write('Type the secret, then Enter and Ctrl+D: ');
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf-8');
    process.stdin.on('data', (chunk) => (data += chunk));
    process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
    process.stdin.on('error', reject);
  });
}

/**
 * rasto config [get <key> | set <key> <value> | test <service>]. While Rasto runs, through it (applies at once). While
 * it is stopped, settings.json is edited here, except secrets: only the app can encrypt them, so it is started.
 */
async function config(args) {
  const [sub, key, ...rest] = args;
  if (sub === 'test' && (key === 'testrail' || key === 'rumo')) return rasto.configTest(key);
  if (sub && !['list', 'get', 'set', 'keys'].includes(sub)) return null;
  if (sub === 'keys') return { ok: true, keys: Object.fromEntries(Object.entries(configKeys.KEYS).map(([k, spec]) => [k, spec.doc])) };
  if ((sub === 'get' || sub === 'set') && !key) return null;
  if (key && !configKeys.KEYS[key]) return { ok: false, error: `Unknown setting "${key}". Settings: ${Object.keys(configKeys.KEYS).join(', ')}` };

  let value;
  if (sub === 'set') {
    const fromEnv = option(rest, 'from-env');
    if (configKeys.isSecret(key)) {
      if (fromEnv) value = process.env[fromEnv];
      else if (rest[0] === '-') value = await readStdin();
      else return { ok: false, error: `${key} is a secret: give it on stdin (${NAME} config set ${key} -) or from an environment variable (--from-env VAR), never as an argument (shell history)` };
      if (value === undefined) return { ok: false, error: `The environment variable ${fromEnv} is not set` };
    } else {
      if (rest[0] === undefined) return null;
      value = rest[0] === '-' ? await readStdin() : rest[0];
    }
    value = configKeys.parseValue(key, value, os.homedir());
  }

  const now = await launcher.running();
  // Lowering privacy needs the dialog of a running Rasto: never written to settings.json from here.
  const lowering = sub === 'set' && configKeys.LOWERS[key] && configKeys.LOWERS[key].when === value;
  if (now || (sub === 'set' && (configKeys.isSecret(key) || lowering))) {
    if (lowering) confirmHint(`${key} ${value}: ${configKeys.LOWERS[key].what}`);
    const body = sub === 'set' ? { key, value } : key ? { key } : {};
    return { ...(await rasto.config(body)), ...(now ? {} : { started: true }) };
  }
  // Stopped: settings.json, which Rasto reads when it starts.
  const stored = readSettingsFile();
  if (sub === 'set') {
    const cleared = configKeys.setValue(stored, key, value);
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify(stored, null, 2));
    const note = cleared.length ? { cleared, note: `${cleared.join(', ')} cleared: it was given for the old value. Give it again: ${NAME} config set ${cleared[0]} -` } : {};
    return { ok: true, key, value: configKeys.getValue(stored, key), ...note, running: false, file: settingsFile() };
  }
  if (key) return { ok: true, key, value: configKeys.getValue(stored, key), running: false };
  return { ok: true, settings: configKeys.listValues(stored), running: false, file: settingsFile() };
}

// ---------- doctor ----------

/** rasto doctor: is the app found, does it start and answer, and what it needs (ffmpeg, keychain, browser, Piper). */
async function doctor() {
  const lines = [];
  let failed = false;
  const check = (ok, text, fix) => {
    lines.push(`${ok === true ? '✓' : ok === null ? '·' : '✗'} ${text}${fix && ok !== true ? `\n    → ${fix}` : ''}`);
    if (ok === false) failed = true;
  };
  const print = () => console.log(lines.join('\n'));

  const app = launcher.findApp();
  check(!!app && !app.missing, app && !app.missing ? `App: ${app.kind}, ${app.where}` : 'App: not found', app?.missing || launcher.NOT_FOUND);
  check(true, `User data: ${launcher.userDataFolder()}${process.env.RASTO_USER_DATA ? ' (RASTO_USER_DATA)' : ''}`);
  if (!app || app.missing) return print(), 1;

  let started;
  const before = await launcher.running();
  try {
    started = await launcher.start();
    check(true, before ? `Running: pid ${started.pid}, version ${started.version}` : `Starts: pid ${started.pid}, version ${started.version} (started hidden now; ${NAME} stop quits it)`);
  } catch (error) {
    check(false, `Does not start: ${error.message.split('\n')[0]}`, `See ${launcher.logFile()}`);
    return print(), 1;
  }
  let info;
  try {
    info = await rasto.doctor();
  } catch (error) {
    info = { ok: false, error: error.message };
  }
  if (!info.ok) {
    check(false, `Remote control does not answer: ${info.error}`, 'An older Rasto? Update it, or point RASTO_APP at this version');
    return print(), 1;
  }
  check(true, `Remote control answers on port ${started.port}`);
  check(info.ffmpeg.ok, `ffmpeg (video recordings): ${info.ffmpeg.path || 'missing'}`, 'Reinstall Rasto (npm install from source: ffmpeg-static)');
  check(info.keychain ? true : null, `System keychain (stores the TestRail key / Rumo token encrypted): ${info.keychain ? 'available' : 'not available'}`, 'Linux: install and unlock a Secret Service keyring (gnome-keyring or KWallet); TESTRAIL_* environment variables also work');
  if (info.display) {
    const has = info.display.DISPLAY || info.display.WAYLAND_DISPLAY;
    check(has ? true : null, `Display: ${has ? [info.display.DISPLAY && `DISPLAY=${info.display.DISPLAY}`, info.display.WAYLAND_DISPLAY && `WAYLAND_DISPLAY=${info.display.WAYLAND_DISPLAY}`].filter(Boolean).join(' ') : 'none'}`, 'No display: run under xvfb-run for API and headless-browser recordings');
  }
  if (info.screenAccess !== 'granted') check(null, `Screen Recording permission: ${info.screenAccess} (window and screen recordings)`, 'System Settings → Privacy & Security → Screen Recording → Rasto');
  check(info.browser.reachable ? true : null, `Browser on debugging port ${info.browser.port}: ${info.browser.reachable ? `${info.browser.tabs} tab(s)` : 'none listening'} (tab recordings, console and network)`, `Start one, e.g. google-chrome --headless=new --remote-debugging-port=${info.browser.port} --user-data-dir=/tmp/rasto-chrome http://localhost:3000 (or ${NAME} config set browser.port <port>)`);
  check(info.piper.ok && info.piper.voiceOk ? true : null, `Piper voice (tutorials only): ${info.piper.ok ? 'found' : 'not found'} in ${info.piper.home}${info.piper.ok && !info.piper.voiceOk ? `, but no ${info.piper.voice} voice` : ''}`, 'See docs/tutorials.md → Setup (RASTO_PIPER_HOME points elsewhere)');
  check(info.recordings.exists ? true : null, `Recordings folder: ${info.recordings.folder}${info.recordings.exists ? '' : ' (made on the first recording)'}`);
  const tr = info.testrail;
  check(tr.url && (tr.hasKey || tr.source === 'environment') ? true : null, `TestRail: ${tr.url ? `${tr.url} as ${tr.user || '?'}, key ${tr.hasKey ? 'set' : tr.source === 'environment' ? 'from TESTRAIL_*' : 'not set'}` : 'not set up (optional)'}`, `${NAME} config set testrail.url … / testrail.user … / testrail.key -`);
  check(info.rumo.url && info.rumo.hasToken ? true : null, `Rumo: ${info.rumo.url ? `${info.rumo.url} project ${info.rumo.project || '?'}, token ${info.rumo.hasToken ? 'set' : 'not set'}` : 'not set up (optional)'}`, `${NAME} config set rumo.url … / rumo.project … / rumo.token -`);
  const onPath = (process.env.PATH || '').split(path.delimiter).some((dir) => ['rasto', 'rasto.cmd'].some((name) => fs.existsSync(path.join(dir, name))));
  check(onPath ? true : null, `\`rasto\` on PATH: ${onPath ? 'yes' : 'no'}`, 'node bin/rasto.js integration install cli');
  print();
  return failed ? 1 : 0;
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
if (argv[0] === 'doctor') {
  doctor()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
  return;
}
if (!argv.length || argv[0] === 'help' || argv[0] === '--help' || argv[0] === '-h') {
  console.log(USAGE);
  process.exit(argv.length ? 0 : 2);
}
let pending;
try {
  pending = run(argv);
} catch (error) {
  pending = Promise.reject(error);
}
if (!pending) {
  console.error(USAGE);
  process.exit(2);
}
Promise.resolve(pending)
  .then((answer) => {
    console.log(JSON.stringify(answer, null, 2));
    process.exit(answer && answer.ok === false ? 1 : 0);
  })
  .catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
