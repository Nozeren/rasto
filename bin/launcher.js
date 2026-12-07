/**
 * Finds, starts and stops Rasto for the CLI (rasto.js) and the MCP server (rasto-mcp.js), so neither a person in a
 * terminal nor an agent has to open the app first (docs/design/headless.md). Plain Node, no dependencies.
 *
 * Starting: the app is launched detached (it outlives the command that started it), hidden (--hidden), with the remote
 * control on for this session (--remote; the saved preference is not changed), its output appended to rasto.log in
 * the user-data folder. Then we wait until remote.json answers. Two commands starting it at once are fine: Electron's
 * single-instance lock keeps one app, the second launch hands its arguments to the first and quits, and both wait for
 * the same remote.json.
 */
const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const START_TIMEOUT_MS = Number(process.env.RASTO_START_TIMEOUT_MS) || 45_000;
const LOG_MAX_BYTES = 5 * 1024 * 1024;

/** Rasto's user-data folder, as Electron names it (app data folder + product name); RASTO_USER_DATA overrides it. */
function userDataFolder() {
  if (process.env.RASTO_USER_DATA) return path.resolve(process.env.RASTO_USER_DATA);
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Rasto');
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Rasto');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'Rasto');
}

const logFile = () => path.join(userDataFolder(), 'rasto.log');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: it exists, it just isn't ours to signal.
    return error.code === 'EPERM';
  }
}

/**
 * remote.json ({ port, token, pid }), or null when Rasto isn't serving the remote control. Never trusted by itself: a
 * Rasto that crashed leaves it, and its port may belong to another program by now, so running() sends the token only
 * after the port proves it holds it (verify). Never deleted here either: a Rasto starting meanwhile may just have
 * written it, and from another PID namespace (a container, a sandbox) a live Rasto's pid looks dead. Rasto removes a
 * stale one when it starts. `pidAlive` is false when the pid looks gone.
 */
function readConnection() {
  const file = path.join(userDataFolder(), 'remote.json');
  let connection;
  try {
    connection = JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return null;
  }
  if (!connection || !connection.port || !connection.token) return null;
  return { ...connection, pidAlive: Number.isInteger(connection.pid) && alive(connection.pid) };
}

/** The user-data folder, made private (0700) if this makes it: it holds settings, the log and captures in progress. */
function ensurePrivateFolder() {
  const folder = userDataFolder();
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  // An existing folder is tightened too: it is Rasto's own (Electron makes it 0700 itself).
  if (process.platform !== 'win32') fs.chmodSync(folder, 0o700);
  return folder;
}

/**
 * Checks, without sending the token, that the port is the Rasto of remote.json: it must answer HMAC-SHA256(token,
 * nonce) for a fresh random nonce. Only then is anything sent with the token (or a secret).
 */
function verify(connection) {
  const nonce = crypto.randomBytes(32).toString('hex');
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: connection.port, path: `/hello?nonce=${nonce}`, timeout: 2000 }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const proof = Buffer.from(String(JSON.parse(data).proof || ''), 'hex');
          const expected = crypto.createHmac('sha256', connection.token).update(nonce).digest();
          resolve(proof.length === expected.length && crypto.timingSafeEqual(proof, expected));
        } catch {
          resolve(false);
        }
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
  });
}

/** One request to the running Rasto; rejects when it can't be reached. */
function call(connection, method, route, body, timeoutMs = 0) {
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: connection.port,
        method,
        path: route,
        headers: { Authorization: `Bearer ${connection.token}`, 'Content-Type': 'application/json' },
        // Not the global agent: its idle-socket timeout would end a request that waits on purpose (a render check, the
        // person answering a dialog).
        agent: false,
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch {
            reject(new Error(`Unexpected answer from Rasto (HTTP ${res.statusCode})`));
          }
        });
      },
    );
    if (timeoutMs) req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (error) => reject(Object.assign(new Error('Rasto is not reachable: did it quit?'), { cause: error })));
    req.end(payload);
  });
}

/**
 * { connection, info } when Rasto runs and answers (info: pid, version, hidden, remote, windows…), else null. A
 * remote.json left by a Rasto that was killed points at a dead port (or someone else's), so only an answer counts.
 */
async function running() {
  const connection = readConnection();
  if (!connection) return null;
  if (!(await verify(connection))) return null;
  try {
    const info = await call(connection, 'GET', '/ping', undefined, 2000);
    return info && info.ok ? { connection, info } : null;
  } catch {
    return null;
  }
}

/**
 * The pid of a Rasto holding the single-instance lock of this user-data folder, whether or not it serves the remote
 * control; null when none (or not knowable: on Windows the lock is not a file we can read). Electron's lock on Linux
 * and macOS is a SingletonLock symlink to "<host>-<pid>".
 */
function lockHolder() {
  try {
    const target = fs.readlinkSync(path.join(userDataFolder(), 'SingletonLock'));
    const match = /-(\d+)$/.exec(target);
    if (!match || target.slice(0, -match[0].length) !== os.hostname()) return null;
    const pid = Number(match[1]);
    process.kill(pid, 0);
    return pid;
  } catch {
    return null;
  }
}

// ---------- finding the app ----------

/** A source checkout of Rasto that is built: package.json named rasto, dist/main.js, and Electron installed. */
function sourceCheckout(folder) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf-8'));
    if (pkg.name !== 'rasto' || !fs.existsSync(path.join(folder, 'dist', 'main.js'))) return null;
    // electron's index.js answers the path of its binary when required from Node.
    const electron = require(path.join(folder, 'node_modules', 'electron'));
    return typeof electron === 'string' && fs.existsSync(electron) ? { command: electron, args: [folder], kind: 'source', where: folder } : null;
  } catch {
    return null;
  }
}

/** The newest file in `folder` whose name matches `pattern`. */
function newest(folder, pattern) {
  try {
    return fs
      .readdirSync(folder)
      .filter((name) => pattern.test(name))
      .map((name) => path.join(folder, name))
      .map((file) => ({ file, mtime: fs.statSync(file).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0]?.file;
  } catch {
    return undefined;
  }
}

/** The installed app's executable on this OS, or null. */
function installedApp() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    for (const bundle of ['/Applications/Rasto.app', path.join(home, 'Applications', 'Rasto.app')]) {
      const exe = path.join(bundle, 'Contents', 'MacOS', 'Rasto');
      if (fs.existsSync(exe)) return { command: exe, args: [], kind: 'installed', where: bundle };
    }
    return null;
  }
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const candidates = [
      path.join(local, 'Programs', 'Rasto', 'Rasto.exe'),
      path.join(local, 'Programs', 'rasto', 'Rasto.exe'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Rasto', 'Rasto.exe'),
    ].filter(Boolean);
    const exe = candidates.find((file) => fs.existsSync(file));
    return exe ? { command: exe, args: [], kind: 'installed', where: exe } : null;
  }
  // Linux: the AppImage electron-builder makes (Rasto-0.3.0.AppImage), where people keep AppImages.
  for (const folder of [path.join(home, 'Applications'), path.join(home, 'apps'), path.join(home, '.local', 'bin'), '/opt/Rasto', '/opt/rasto']) {
    const image = newest(folder, /^rasto.*\.appimage$/i);
    if (image) return { command: image, args: [], kind: 'installed', where: image };
  }
  return null;
}

/**
 * How to launch Rasto: { command, args, kind, where }, or null with nothing found. Order: RASTO_APP (an executable, a
 * .app bundle or a source checkout), the checkout this CLI belongs to when it is built (so a CLI from source drives the
 * same version of the app), then the installed app.
 */
function findApp() {
  const given = process.env.RASTO_APP;
  if (given) {
    const target = path.resolve(given);
    const checkout = sourceCheckout(target);
    if (checkout) return { ...checkout, kind: 'RASTO_APP (source)' };
    if (target.endsWith('.app') && fs.existsSync(path.join(target, 'Contents', 'MacOS', 'Rasto'))) {
      return { command: path.join(target, 'Contents', 'MacOS', 'Rasto'), args: [], kind: 'RASTO_APP', where: target };
    }
    if (fs.existsSync(target) && fs.statSync(target).isFile()) return { command: target, args: [], kind: 'RASTO_APP', where: target };
    return { missing: `RASTO_APP is set to ${given}, which is not Rasto (an executable, Rasto.app, or a built source checkout)` };
  }
  return sourceCheckout(path.resolve(__dirname, '..')) || installedApp();
}

const NOT_FOUND =
  'Rasto was not found. Install it (an AppImage in ~/Applications, /Applications/Rasto.app, or the Windows installer), ' +
  'or point RASTO_APP at it (or at a source checkout after `npm run build`).';

// ---------- starting ----------

/** Appends the app's output to rasto.log; started over when it gets big. */
function openLog() {
  ensurePrivateFolder();
  try {
    if (fs.statSync(logFile()).size > LOG_MAX_BYTES) fs.truncateSync(logFile(), 0);
  } catch {
    // no log yet
  }
  const fd = fs.openSync(logFile(), 'a', 0o600);
  // The mode above only applies to a new file.
  if (process.platform !== 'win32') fs.fchmodSync(fd, 0o600);
  fs.writeSync(fd, `\n--- ${new Date().toISOString()} rasto start (pid ${process.pid}) ---\n`);
  return fd;
}

function logTail(lines = 15) {
  try {
    return fs.readFileSync(logFile(), 'utf-8').trimEnd().split('\n').slice(-lines).join('\n');
  } catch {
    return '';
  }
}

/** Launches the app detached with these flags; it outlives us, its output goes to rasto.log. */
function launch(app, flags) {
  const env = { ...process.env };
  // Set when this CLI itself runs inside Electron as Node: the app must start as an app.
  delete env.ELECTRON_RUN_AS_NODE;
  const fd = openLog();
  try {
    const child = spawn(app.command, [...app.args, ...flags], {
      detached: true,
      stdio: ['ignore', fd, fd],
      env,
      windowsHide: true,
    });
    child.unref();
    return child;
  } finally {
    fs.closeSync(fd);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Starts Rasto (or reaches the one running) and answers { ok, started, pid, port, version, hidden, … }. With show the
 * window is shown; with noHud video recordings show no HUD for this session. A running Rasto gets the flags through a
 * second launch, which the single-instance lock hands to it.
 */
async function start({ show = false, noHud = false, timeoutMs = START_TIMEOUT_MS } = {}) {
  const before = await running();
  if (before && !show && !noHud) return summary(before, false);
  // Shown during a recording, the window would be in the video (or hide the HUD's place): after it.
  if (before && show && before.info.recording) {
    return { ...summary(before, false), ok: false, error: 'Rasto is recording: the window would be in the video. Show it after the recording ends (rasto show).' };
  }
  // A Rasto without remote control (started from its icon) is running, not started by us.
  const holder = before ? null : lockHolder();

  const app = findApp();
  if (!app || app.missing) throw new Error(app?.missing || NOT_FOUND);
  // --hidden only applies to a Rasto this starts; a running one keeps its window as it is unless --show.
  // --no-hud waits for the person to allow it in a dialog; the request id says which answer is ours.
  const noHudRequest = noHud ? crypto.randomBytes(8).toString('hex') : null;
  const flags = ['--hidden', '--remote', ...(noHud ? ['--no-hud', `--no-hud-request=${noHudRequest}`] : []), ...(show ? ['--show'] : [])];
  if (noHud) timeoutMs = Math.max(timeoutMs, 75_000);
  const child = launch(app, flags);
  let exited = null;
  child.on('exit', (code, signal) => (exited = { code, signal, at: Date.now() }));
  child.on('error', (error) => (exited = { error }));

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await sleep(250);
    const now = await running();
    // A Rasto that was already running counts once it has taken the flags (a new pid, or the same one re-answering).
    const noHudAnswer = noHudRequest && now?.info.noHudAnswers ? now.info.noHudAnswers[noHudRequest] : undefined;
    if (now && noHudRequest && noHudAnswer && noHudAnswer !== 'pending' && noHudAnswer !== 'allowed') {
      return { ...summary(now, !before && now.info.pid !== holder), ok: false, error: `No HUD was not allowed (${noHudAnswer}): Rasto runs with the HUD` };
    }
    if (now && (!noHudRequest || noHudAnswer === 'allowed') && (!before || now.info.pid !== before.info.pid || (!show && !noHud) || flagsTaken(now.info, { show, noHud }))) {
      return summary(now, !before && now.info.pid !== holder);
    }
    // Exit 0 is a hand-off to a running Rasto; one that still doesn't answer 10 s later didn't understand it.
    if (exited && exited.code === 0 && holder && !now && Date.now() - exited.at > 10_000) {
      throw new Error(`A running Rasto (pid ${holder}) did not turn on remote control: an older version? Quit it, or update it, and try again.`);
    }
    if (exited && (exited.error || (exited.code !== 0 && exited.code !== null))) {
      const why = exited.error ? exited.error.message : `exit code ${exited.code}`;
      throw new Error(`Rasto (${app.where}) quit at start (${why}). From ${logFile()}:\n${logTail()}`);
    }
  }
  throw new Error(`Rasto (${app.where}) did not answer within ${Math.round(timeoutMs / 1000)} s. From ${logFile()}:\n${logTail()}`);
}

const flagsTaken = (info, { show, noHud }) => (!show || !info.hidden) && (!noHud || info.noHud);

function summary({ connection, info }, started) {
  return { ok: true, started, pid: info.pid, port: connection.port, version: info.version, hidden: info.hidden, visible: info.visible, noHud: info.noHud, userData: userDataFolder(), log: logFile() };
}

/**
 * The connection to a running Rasto, starting it when it isn't (unless RASTO_NO_AUTOSTART=1). Every CLI command and
 * MCP tool that needs the app goes through here.
 */
async function ensure() {
  const now = await running();
  if (now) return now.connection;
  if (/^(1|true|yes)$/i.test(process.env.RASTO_NO_AUTOSTART || '')) {
    throw new Error('Rasto is not running (RASTO_NO_AUTOSTART is set): start it with `rasto start`.');
  }
  await start();
  const after = await running();
  if (!after) throw new Error('Rasto started but its remote control does not answer.');
  return after.connection;
}

/** Waits for the Rasto with this pid to be gone (remote.json removed and the process ended). */
async function waitGone(pid, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    if (!alive) return true;
    await sleep(250);
  }
  return false;
}

module.exports = { userDataFolder, ensurePrivateFolder, logFile, readConnection, call, running, lockHolder, findApp, installedApp, start, ensure, waitGone, NOT_FOUND };
