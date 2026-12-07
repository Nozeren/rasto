/**
 * Electron main process: owns the window, the global hotkeys and the settings, lists capturable screens/windows, loads
 * cases (TestRail, .feature, pasted text), saves + compresses recordings with their step log, keeps an API recording's
 * HTTP exchanges until it is saved (api.ts), and serves the optional remote control (see remote.ts).
 */
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, safeStorage, screen, shell, systemPreferences } from 'electron';
import { existsSync, promises as fs, rmSync } from 'fs';
import path from 'path';
import { buildApiHar, checkExchange, checkRequest, Exchange, ExchangePlace, failedExchange, perform, redactExchange } from './api';
import { compress } from './compress';
import { RawRequest, startBrowserCapture, stopBrowserCapture } from './capture';
import { listTabs } from './devtools';
import { addStepTracks, planClips, saveClips } from './clips';
import { buildHar } from './har';
import { writeReport } from './htmlreport';
import { Feature, hasGherkinStructure, parseGherkin } from './gherkin';
import { parseGuide } from './guide';
import { baseName, guideToken, isGuideRun, listHistory, NetworkSummary, nextSeq, outputFolder, readHarRequests, RecordingMeta, writeChapters, writeStepLog } from './output';
import { remoteInfoPath, removeStaleRemoteInfo, ensureRemoteInfo, startRemote, stopRemote } from './remote';
import { ffmpegPath } from './compress';
import { confirmInWindow } from './confirm';
import { dialogText, suspiciousWindowText } from './dialogtext';
import { postRun, SavedRecording } from './report';
import { startScreencast, stopScreencast, tabThumbnail } from './screencast';
import { HotkeyAction, loadSettings, OutputSettings, Preferences, remember, saveSettings, Settings } from './settings';
import { credentialSource, loadCase, loadRun, parseCaseId, parseRunId, setCredentials, testConnection } from './testrail';
import { postRecording, RumoConfig, testConnection as testRumoConnection } from './rumo';
import { evidence, findRecording, frames, listRecordings } from './evidence';
import { DEFAULT_VOICE, PIPER_HOME } from './tutorial/voice';
import { cancelJob, checkScript, describeJob, findJob, Job, prune, recentJobs, renderedLogs, renderScript, setupTutorialJobs, stopAllJobs } from './tutorialjobs';
import { EXAMPLE, FORMAT } from './tutorial/schema';
import { appendChunk, beginCapture, discardUnsaved, endCapture, isCapturing, listUnsaved, writeSnapshot } from './unsaved';

// RASTO_USER_DATA: another user-data folder (settings, remote.json, the single-instance lock), e.g. for tests that must
// not touch the everyday Rasto. Before anything reads a path, and before the lock is taken.
if (process.env.RASTO_USER_DATA) app.setPath('userData', path.resolve(process.env.RASTO_USER_DATA));

/** The allow-list of `rasto config` (bin/config-keys.js), shared with the CLI, which edits settings.json while Rasto is stopped. */
const configKeys = require(path.join(__dirname, '..', 'bin', 'config-keys.js')) as {
  KEYS: Record<string, { secret?: boolean; at: string[] }>;
  isSecret(key: string): boolean;
  parseValue(key: string, raw: unknown, home?: string): unknown;
  getValue(settings: unknown, key: string): unknown;
  /** Answers the secrets it cleared: changing where a secret is sent clears it. */
  setValue(settings: unknown, key: string, value: unknown): string[];
  listValues(settings: unknown): Record<string, unknown>;
  lowersPrivacy(settings: unknown, key: string, value: unknown): string | null;
};

/** Who asks, in the confirmation dialog: an API client can't prove it is a person, so it is named as what it is. */
const VIA_REMOTE = 'A program using Rasto\'s remote control (the rasto command, or an agent)';

let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let settings: Settings;
/**
 * `--hidden` (or RASTO_HIDDEN=1): nothing shows the main window by itself (Done, errors and "Stop and save?" go to the
 * remote status instead), e.g. started by `rasto start` or an agent. `--show` (or `rasto show`) ends it.
 */
let hidden = (process.argv.includes('--hidden') || process.env.RASTO_HIDDEN === '1') && !process.argv.includes('--show');
/** `--remote`: serve the remote control for this session, whatever ⚙ Settings says (the saved setting is not changed). */
let sessionRemote = process.argv.includes('--remote');
/** `--no-hud`: window and screen recordings show no HUD this session (unattended runs). */
let sessionNoHud = false;
/** Asked for at launch: it lowers privacy, so it waits for the person to allow it (askPerson) once Rasto is ready. */
const launchedNoHud = process.argv.includes('--no-hud');
/** Nobody is there to answer a question: hidden, or the development snapshot below. */
const unattended = () => hidden || !!process.env.RASTO_SNAPSHOT;

type StoredExchange = { exchange: Exchange; place: ExchangePlace };

/**
 * The API recording that runs (api.ts): its exchanges, redacted, with where each was logged, and what aborts its
 * requests still in flight. Set when the window starts one and cleared when it stops (or the window dies); while null,
 * /request and /exchange are refused.
 */
let apiRun: { exchanges: StoredExchange[]; abort: AbortController } | null = null;

/** An API recording that ended but isn't saved yet (saving, or a save that failed and can be tried again). */
let unsavedApi: StoredExchange[] | null = null;

/** Ends the running API recording: requests in flight are aborted, its exchanges wait to be saved. */
function endApiRun(): void {
  if (!apiRun) return;
  apiRun.abort.abort();
  unsavedApi = apiRun.exchanges;
  apiRun = null;
}

/**
 * The API recording, if it still runs: the window that has its steps must be alive too (render-process-gone can come
 * late, and a call accepted meanwhile would hit the server and never be logged).
 */
function liveApiRun(): typeof apiRun {
  if (apiRun && (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed())) endApiRun();
  return apiRun;
}

/** A recording is under way: the HUD is up (also during the countdown), a capture is being written, or an API recording runs. */
function recordingInProgress(): boolean {
  return hudWindow !== null || isCapturing() || apiRun !== null;
}

let askingToStop = false;

/**
 * Closing a window or quitting while recording: the main window owns the recorder, so ask first rather than end the
 * capture and leave the HUD looking live. Stopping goes the usual way, so the video is saved.
 */
function guardRecording(event: Electron.Event): void {
  if (unattended() || !recordingInProgress()) return;
  event.preventDefault();
  if (askingToStop) return;
  askingToStop = true;
  void dialog.showMessageBox({
    type: 'warning',
    title: 'Rasto',
    message: 'Stop and save this recording?',
    detail: 'Rasto is still recording. Closing it would end the recording.',
    buttons: ['Keep recording', 'Stop and save'],
    defaultId: 0,
    cancelId: 0,
  }).then(({ response }) => {
    askingToStop = false;
    if (response === 1) mainWindow?.webContents.send('hotkey', 'stop');
  });
}

/** The page that owns the recorder died: end the recording and reload, which offers what was captured on the Cases screen. */
async function recorderCrashed(reason: string): Promise<void> {
  console.error(`[renderer] gone during a recording: ${reason}`);
  // At once: from here /request and /exchange are refused, and requests in flight are aborted.
  const api = apiRun !== null;
  endApiRun();
  hudWindow?.destroy();
  hudWindow = null;
  stopScreencast();
  await endCapture();
  capturedRequests = await stopBrowserCapture().catch(() => null);
  if (api) {
    // The page that had the steps is gone; its calls are kept as a .har on their own.
    await saveCrashedApi().catch((error: Error) => console.error(`[save] API calls after a crash: ${error.message}`));
  }
  mainWindow?.webContents.reload();
  if (!hidden) mainWindow?.show();
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    title: 'Rasto',
    show: !hidden,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The banner is composited in this window while you work in the browser; without this, Chromium throttles the
      // hidden window's timers and the recording freezes.
      backgroundThrottling: false,
    },
  });
  const loaded = mainWindow.webContents;
  rendererReady = new Promise((resolve) => loaded.once('did-finish-load', () => resolve()));
  mainWindow.loadFile(path.join(__dirname, '..', 'static', 'index.html'));
  mainWindow.on('close', guardRecording);
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    if (recordingInProgress()) void recorderCrashed(details.reason);
  });

  // Surface renderer and preload errors in the terminal that ran `npm start`.
  mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[renderer] ${message} (${path.basename(sourceId)}:${line})`);
  });
  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error(`[preload] ${path.basename(preloadPath)}: ${error.message}`);
  });

  // Development aid: RASTO_SNAPSHOT=<file.png> renders this window (only this window) to a PNG and quits.
  const snapshot = process.env.RASTO_SNAPSHOT;
  if (snapshot) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        // RASTO_SNAPSHOT_JS runs in the page first (e.g. to load a case), then waits RASTO_SNAPSHOT_DELAY again.
        if (process.env.RASTO_SNAPSHOT_JS) {
          await mainWindow?.webContents.executeJavaScript(process.env.RASTO_SNAPSHOT_JS);
          await new Promise((resolve) => setTimeout(resolve, Number(process.env.RASTO_SNAPSHOT_DELAY ?? 1500)));
        }
        // RASTO_SNAPSHOT_TARGET=hud captures the recording HUD instead of the main window.
        const target = process.env.RASTO_SNAPSHOT_TARGET === 'hud' ? hudWindow : mainWindow;
        const image = await target?.webContents.capturePage();
        if (image) await fs.writeFile(snapshot, image.toPNG());
        app.quit();
      }, Number(process.env.RASTO_SNAPSHOT_DELAY ?? 1500));
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Recording HUD: a small always-on-top bar shown while recording, kept out of screen captures. The main window keeps
// compositing and recording while hidden (backgroundThrottling is off); the HUD only displays state and sends actions.

const HUD_WIDTH = 760;
/** Two rows of controls and the step, which is two lines high (hud.css .step). */
const HUD_HEIGHT = 146;

/** The main window was hidden for a recording without a HUD (closeHud brings it back, as with a HUD). */
let hidMainForRecording = false;

/** No HUD this session (`--no-hud`) or by the saved preference (`rasto config set recording.hud false`). */
/**
 * Wayland: windows and screens are chosen in the system's picker (the portal), which getSources opens on the person's
 * screen. So nothing here lists sources on Wayland by itself, and the picker opens only when asked for (record --pick).
 */
const WAYLAND = process.platform === 'linux'
  && (process.env.XDG_SESSION_TYPE === 'wayland' || (!!process.env.WAYLAND_DISPLAY && !process.env.DISPLAY));
const WAYLAND_PICKER = 'On Wayland the system picker chooses the window or screen, so Rasto can\'t list them without opening it. '
  + 'Use rasto record --window <title> --pick to open the picker on purpose (you choose there), or record a browser tab (rasto tabs, record --tab) or an API recording (--api).';

/** No HUD on window / screen recordings. Never on Wayland: the picker can't be tied to a source the person allowed. */
const noHud = () => !WAYLAND && (sessionNoHud || settings?.preferences.hud === false);

/**
 * Opens the HUD for a window or screen recording; answers whether it is shown. Without it (`wanted` false: the
 * recording asked for none, or noHud()) the main window still steps aside, so it isn't in the video.
 */
function openHud(wanted = true): boolean {
  if (hudWindow) return true;
  if (!wanted || noHud()) {
    hidMainForRecording = !!mainWindow?.isVisible();
    mainWindow?.hide();
    return false;
  }
  const area = screen.getPrimaryDisplay().workArea;
  hudWindow = new BrowserWindow({
    width: HUD_WIDTH,
    height: HUD_HEIGHT,
    x: Math.round(area.x + (area.width - HUD_WIDTH) / 2),
    y: area.y + 12,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#1c1c1e',
    title: 'Rasto HUD',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Above normal windows, on every Desktop, and excluded from screen capture (macOS / Windows).
  hudWindow.setAlwaysOnTop(true, 'floating');
  hudWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  hudWindow.setContentProtection(true);
  hudWindow.loadFile(path.join(__dirname, '..', 'static', 'hud.html'));
  // showInactive: appear without taking focus away from the browser being tested.
  hudWindow.once('ready-to-show', () => hudWindow?.showInactive());
  // closeHud destroys it, which skips this: only a user's close (Alt+F4) or quitting ends up here.
  hudWindow.on('close', guardRecording);
  hudWindow.on('closed', () => {
    hudWindow = null;
  });
  hudWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
    if (level >= 2) console.error(`[hud] ${message} (${path.basename(sourceId)}:${line})`);
  });
  mainWindow?.hide();
  return true;
}

function closeHud(): void {
  if (!hudWindow && !hidMainForRecording) return;
  hudWindow?.destroy();
  hudWindow = null;
  hidMainForRecording = false;
  if (hidden) return;
  mainWindow?.show();
  mainWindow?.focus();
}

const HUD_NOTE_HEIGHT = 52;

ipcMain.on('note-open', () => {
  if (hudWindow) {
    hudWindow.setSize(HUD_WIDTH, HUD_HEIGHT + HUD_NOTE_HEIGHT);
    hudWindow.focus();
    hudWindow.webContents.send('hud-note-open');
    return;
  }
  // Hidden: notes come through the remote control (rasto note); nothing pops up.
  if (hidden) return;
  mainWindow?.show();
  mainWindow?.focus();
  mainWindow?.webContents.send('note-focus');
});
ipcMain.on('hud-note', (_event, text: string | null) => {
  hudWindow?.setSize(HUD_WIDTH, HUD_HEIGHT);
  hudWindow?.blur();
  if (text) mainWindow?.webContents.send('note-add', text);
});

ipcMain.handle('hud-open', async (_event, wanted?: boolean) => openHud(wanted !== false));
ipcMain.handle('hud-close', async () => closeHud());
ipcMain.on('hud-state', (_event, state: unknown) => hudWindow?.webContents.send('hud-state', state));
ipcMain.on('hud-action', (_event, action: string) => {
  if (action === 'show-main') {
    mainWindow?.show();
    mainWindow?.focus();
    return;
  }
  // Buttons behave exactly like the hotkeys (plus "stop").
  mainWindow?.webContents.send('hotkey', action);
});

ipcMain.handle('is-wayland', () => WAYLAND);

ipcMain.handle('list-sources', async () => {
  const sources = await desktopCapturer.getSources({
    types: ['screen', 'window'],
    thumbnailSize: { width: 320, height: 200 },
  });
  return sources.map((s) => ({
    id: s.id,
    name: s.name,
    kind: s.id.startsWith('screen') ? 'screen' : 'window',
    thumbnail: s.thumbnail.toDataURL(),
  }));
});

/** The tabs of the browser on the debugging port, as sources; [] when no browser is listening. */
async function tabSources(thumbnails = true) {
  const tabs = await listTabs(settings.preferences.browserPort).catch(() => []);
  return Promise.all(tabs.map(async (tab) => ({
    id: `tab:${tab.id}`,
    name: tab.title || tab.url,
    url: tab.url,
    kind: 'tab' as const,
    thumbnail: thumbnails ? await tabThumbnail(tab.webSocketDebuggerUrl) : '',
  })));
}

ipcMain.handle('list-tabs', async () => tabSources());

ipcMain.handle('screencast-start', async (_event, tabId: string) => {
  try {
    await startScreencast(
      settings.preferences.browserPort,
      tabId,
      (frame) => mainWindow?.webContents.send('browser-frame', frame),
      settings.preferences.showInput ? (event) => mainWindow?.webContents.send('browser-input', event) : undefined,
      settings.preferences.blurSensitive ? (rects) => mainWindow?.webContents.send('browser-blur', rects) : undefined,
      () => mainWindow?.webContents.send('recording-lost', 'The browser tab was closed, crashed, or its browser quit.'),
    );
    return { ok: true };
  } catch (error) {
    stopScreencast();
    return failure(error);
  }
});
ipcMain.handle('screencast-stop', async () => stopScreencast());

/** The last recording saved, for posting it to TestRail from the Done screen. */
let lastSaved: SavedRecording | null = null;

function progress(fraction: number, stage: string): void {
  mainWindow?.webContents.send('compress-progress', { fraction, preset: stage });
}

/**
 * Turns a finished capture into the saved recording: compressed MP4 with the steps as chapters and subtitles, the
 * .har, the step log, the clips and (for a guide) the chapters .md. On failure the capture is kept for a later try.
 */
async function saveRecording(webm: string, meta: RecordingMeta, output: OutputSettings, requests: RawRequest[] | null): Promise<unknown> {
  // Until this one is saved there is nothing to post: never the recording before it.
  lastSaved = null;
  try {
    const folder = outputFolder(output);
    await fs.mkdir(folder, { recursive: true });
    const base = baseName(await nextSeq(folder), meta.cases);
    const video = path.join(folder, `${base}.mp4`);
    const maxBytes = settings.preferences.maxMb * 1024 * 1024;
    const result = await compress(webm, video, meta.durationMs / 1000, maxBytes, progress);

    // Everything after the MP4 is extra: a step that fails is logged and skipped, the recording is still saved.
    progress(1, 'steps');
    await addStepTracks(video, meta, base).catch((error: Error) => console.error(`[save] chapters / subtitles: ${error.message}`));

    let network: NetworkSummary | undefined;
    let har: string | undefined;
    if (meta.network === 'captured' && requests) {
      const built = buildHar(requests, meta.timeline, meta, settings.preferences.keepSecrets, app.getVersion());
      har = path.join(folder, `${base}.har`);
      await fs.writeFile(har, JSON.stringify(built.har, null, 1))
        .then(() => (network = { har: path.basename(har as string), ...built.summary }))
        .catch((error: Error) => {
          har = undefined;
          console.error(`[save] har: ${error.message}`);
        });
    }

    const plans = planClips(meta, settings.preferences.clips, settings.preferences.failureClipSec);
    if (plans.length) progress(0, 'clips');
    const clips = await saveClips(video, base, plans, meta);

    const log = path.join(folder, `${base}.json`);
    await writeStepLog(log, video, output, meta, { network, clips });
    const report = await writeReport(log).catch((error: Error) => {
      console.error(`[save] report: ${error.message}`);
      return undefined;
    });
    if (isGuideRun(meta.cases)) {
      await writeChapters(path.join(folder, `${base}.md`), meta).catch((error: Error) => console.error(`[save] chapters: ${error.message}`));
    }
    settings.recent = {
      subjects: remember(settings.recent.subjects, output.subject),
      configs: remember(settings.recent.configs, output.config),
    };
    await saveSettings(settings);
    lastSaved = { video, log, har, clips, meta, subject: output.subject, config: output.config, network };
    // The size of the file as it is now: the chapters and subtitles were added after compress measured it.
    const bytes = await fs.stat(video).then((s) => s.size).catch(() => result.bytes);
    return { ok: true, ...result, bytes, log, network, clips, report };
  } catch (error) {
    // Keep the raw capture so nothing is lost; tell the user where it is.
    return { ok: false, error: (error as Error).message, raw: webm };
  }
}

/**
 * Saves an API recording: the .har of its exchanges, the step log (kind "api", the exchanges under their steps) and the
 * HTML report. No video, so nothing to compress. On failure the exchanges stay, so saving can be tried again.
 */
async function saveApiRecording(meta: RecordingMeta): Promise<unknown> {
  lastSaved = null;
  endApiRun();
  const stored = unsavedApi ?? [];
  const output = settings.output;
  try {
    const folder = outputFolder(output);
    await fs.mkdir(folder, { recursive: true });
    const base = baseName(await nextSeq(folder), meta.cases);
    const built = buildApiHar(stored, app.getVersion());
    const har = path.join(folder, `${base}.har`);
    await fs.writeFile(har, JSON.stringify(built.har, null, 1));
    const network: NetworkSummary = { har: path.basename(har), ...built.summary };
    const log = path.join(folder, `${base}.json`);
    await writeStepLog(log, null, output, { ...meta, kind: 'api' }, { network });
    const report = await writeReport(log).catch((error: Error) => {
      console.error(`[save] report: ${error.message}`);
      return undefined;
    });
    unsavedApi = null;
    settings.recent = {
      subjects: remember(settings.recent.subjects, output.subject),
      configs: remember(settings.recent.configs, output.config),
    };
    await saveSettings(settings);
    lastSaved = { kind: 'api', video: '', log, har, report, clips: [], meta, subject: output.subject, config: output.config, network };
    return { ok: true, api: true, path: log, bytes: 0, preset: '', log, network, report };
  } catch (error) {
    return { ok: false, api: true, error: (error as Error).message, raw: '' };
  }
}

/** The calls of an API recording whose window crashed: a .har only ("NN_api-unsaved.har"), no steps to log them under. */
async function saveCrashedApi(): Promise<void> {
  const stored = unsavedApi;
  unsavedApi = null;
  if (!stored?.length) return;
  const folder = outputFolder(settings.output);
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, `${String(await nextSeq(folder)).padStart(2, '0')}_api-unsaved.har`);
  await fs.writeFile(file, JSON.stringify(buildApiHar(stored, app.getVersion()).har, null, 1));
  console.error(`[save] the window crashed during an API recording; its calls are in ${file}`);
}

ipcMain.handle('api-begin', async () => {
  // A failed save's calls are dropped now: the Done screen said they're kept until the next recording.
  endApiRun();
  unsavedApi = null;
  apiRun = { exchanges: [], abort: new AbortController() };
});
ipcMain.handle('api-end', async () => endApiRun());
ipcMain.handle('save-api-recording', async (_event, meta: RecordingMeta) => whileSaving(() => saveApiRecording(meta)));

// Recording in progress: the capture goes to disk as it comes (unsaved.ts).
ipcMain.handle('capture-begin', async () => beginCapture(settings.output, (error) => {
  mainWindow?.webContents.send('recording-lost', `The recording could not be written to disk: ${error.message}.`);
}));
ipcMain.on('capture-chunk', (_event, data: ArrayBuffer) => appendChunk(data));
ipcMain.handle('capture-abort', async () => {
  const capture = await endCapture();
  if (capture) await discardUnsaved(capture.id);
});
ipcMain.on('capture-snapshot', (_event, meta: RecordingMeta) => {
  writeSnapshot(meta).catch((error: Error) => console.error(`[unsaved] snapshot: ${error.message}`));
});

/** The network log of a capture that couldn't be saved, so that trying again still writes its .har. */
let unsavedRequests: { id: string; requests: RawRequest[] | null } | null = null;

/** Saves under way (a video being compressed, an API recording being written): quitting waits for them. */
let saving = 0;
/** Captures being saved right now: not "unsaved", and nothing else may save or delete them meanwhile. */
const savingIds = new Set<string>();

async function whileSaving<T>(work: () => Promise<T>): Promise<T> {
  saving += 1;
  try {
    return await work();
  } finally {
    saving -= 1;
  }
}

ipcMain.handle('save-recording', async (_event, meta: RecordingMeta) => whileSaving(async () => {
  // The final step log, in case this save fails and is tried again.
  await writeSnapshot(meta).catch((error: Error) => console.error(`[unsaved] snapshot: ${error.message}`));
  const capture = await endCapture();
  if (!capture) return { ok: false, error: 'Nothing was recorded', raw: '' };
  const requests = capturedRequests;
  capturedRequests = null;
  savingIds.add(capture.id);
  const result = await saveRecording(capture.webm, meta, settings.output, requests).finally(() => savingIds.delete(capture.id));
  // Saved: the capture and its crash copy of the step log go. Not saved: both stay, offered again on the next start.
  if ((result as { ok: boolean }).ok) {
    await discardUnsaved(capture.id);
    return result;
  }
  unsavedRequests = { id: capture.id, requests };
  return { ...(result as object), id: capture.id };
}));

async function unsavedList() {
  return (await listUnsaved()).filter((u) => !savingIds.has(u.id)).map((u) => ({
    id: u.id,
    bytes: u.bytes,
    startedAt: u.meta.startedAt,
    durationMs: u.meta.durationMs,
    cases: u.meta.cases.map((c) => (c.guide ? c.title : c.row ? `${c.id} · ${c.row}` : c.id)),
    folder: outputFolder(u.output),
  }));
}

ipcMain.handle('unsaved-list', async () => unsavedList());

/** Saves a capture left by a crash (or a failed save), where it was going, with the step log as last written. */
async function unsavedSave(id: string): Promise<unknown> {
  if (savingIds.has(id)) return { ok: false, error: 'That recording is being saved right now', raw: '' };
  const found = (await listUnsaved()).find((u) => u.id === id);
  if (!found) return { ok: false, error: 'That recording is gone', raw: '' };
  const requests = unsavedRequests?.id === id ? unsavedRequests.requests : null;
  savingIds.add(id);
  const result = await saveRecording(found.webm, found.meta, found.output, requests).finally(() => savingIds.delete(id));
  if ((result as { ok: boolean }).ok) {
    await discardUnsaved(id);
    return result;
  }
  return { ...(result as object), id };
}

ipcMain.handle('unsaved-save', async (_event, id: string) => whileSaving(() => unsavedSave(id)));

ipcMain.handle('unsaved-discard', async (_event, id: string) => (savingIds.has(id) ? undefined : discardUnsaved(id)));

ipcMain.handle('testrail-post', async (_event, run: string) => {
  const runId = parseRunId(run);
  if (runId === null) return { ok: false, error: `"${run}" is not a TestRail run (R100 or 100)` };
  if (!lastSaved) return { ok: false, error: 'No recording saved yet' };
  return { ok: true, run: runId, cases: await postRun(runId, lastSaved) };
});

// Browser console and network (⚙ Settings → Browser): console entries go to the renderer, which files them under the
// current step; requests stay here until the recording is saved as a .har.
let capturedRequests: RawRequest[] | null = null;

ipcMain.handle('browser-start', async (_event, options: { console: boolean; network: boolean }) => {
  capturedRequests = null;
  try {
    await startBrowserCapture(settings.preferences.browserPort, options, (entry) => mainWindow?.webContents.send('console-entry', entry));
    return { ok: true };
  } catch (error) {
    return failure(error);
  }
});
ipcMain.handle('browser-stop', async () => {
  capturedRequests = await stopBrowserCapture();
});

ipcMain.handle('guide-file-token', async (_event, title: string) => guideToken(title));

ipcMain.handle('preview-output', async () => {
  const folder = outputFolder(settings.output);
  return { folder, seq: await nextSeq(folder), output: settings.output };
});

ipcMain.handle('set-output', async (_event, output: Partial<OutputSettings>) => {
  settings.output = { ...settings.output, ...output };
  await saveSettings(settings);
  const folder = outputFolder(settings.output);
  return { folder, seq: await nextSeq(folder), output: settings.output };
});

ipcMain.handle('set-preferences', async (_event, preferences: Partial<Preferences>) => {
  settings.preferences = { ...settings.preferences, ...preferences };
  await saveSettings(settings);
  await applyRemoteControl();
  return settings;
});

ipcMain.handle('choose-output-root', async () => {
  if (!mainWindow) return null;
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: 'Where should recordings be saved?',
    defaultPath: settings.output.root,
    properties: ['openDirectory', 'createDirectory'],
  });
  return picked.canceled || !picked.filePaths.length ? null : picked.filePaths[0];
});

// macOS hides other apps' windows from desktopCapturer until Screen Recording is granted; other OSes need nothing.
ipcMain.handle('screen-access', async () => {
  if (process.platform !== 'darwin') return 'granted';
  return systemPreferences.getMediaAccessStatus('screen');
});

ipcMain.handle('open-screen-settings', async () => {
  await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
});

ipcMain.handle('history-list', async () => listHistory(settings.output.root, await renderedLogs()));

/** A recording's requests, for History. Only a .har inside the recordings folder is read. */
ipcMain.handle('history-network', async (_event, har: string) => {
  const root = path.resolve(settings.output.root);
  const file = path.resolve(har);
  if (!file.endsWith('.har') || !file.startsWith(root + path.sep)) return { ok: false, error: 'Not a recording in the parent folder' };
  try {
    return { ok: true, requests: await readHarRequests(file) };
  } catch (error) {
    return failure(error);
  }
});

/** Opens a recording's HTML report, writing it first for a recording made before reports existed (or without one). */
ipcMain.handle('history-report', async (_event, log: string) => {
  const root = path.resolve(settings.output.root);
  const file = path.resolve(log);
  if (!file.endsWith('.json') || !file.startsWith(root + path.sep)) return { ok: false, error: 'Not a recording in the parent folder' };
  try {
    const report = file.replace(/\.json$/, '.html');
    const fresh = await fs.stat(report).then((r) => fs.stat(file).then((l) => r.mtimeMs >= l.mtimeMs)).catch(() => false);
    if (!fresh) await writeReport(file);
    const error = await shell.openPath(report);
    return error ? { ok: false, error } : { ok: true, report };
  } catch (error) {
    return failure(error);
  }
});

ipcMain.handle('copy-text', async (_event, text: string) => clipboard.writeText(text));

ipcMain.handle('reveal', async (_event, filePath: string) => {
  shell.showItemInFolder(filePath);
});

/**
 * (Re)registers every global hotkey from `settings`. Returns the actions whose accelerator could not be registered
 * (invalid, or already taken by another app).
 */
function registerHotkeys(): HotkeyAction[] {
  globalShortcut.unregisterAll();
  const failed: HotkeyAction[] = [];

  for (const [action, accelerator] of Object.entries(settings.hotkeys) as [HotkeyAction, string][]) {
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => mainWindow?.webContents.send('hotkey', action));
    } catch {
      ok = false;
    }
    if (!ok) failed.push(action);
  }
  return failed;
}

ipcMain.handle('get-settings', async () => ({ settings, failed: registerHotkeys() }));

// ---------------------------------------------------------------------------------------------------------------------
// Case sources. Each handler returns { ok, ... } instead of throwing, so the renderer can show the message.

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: (error as Error).message };
}

/** A Markdown guide, Gherkin, or bare steps (wrapped in a Scenario): the content decides, not the file name. */
function parseSteps(text: string): Feature {
  return parseGuide(text) ?? parseGherkin(hasGherkinStructure(text) ? text : `Scenario: Pasted steps\n${text}`);
}

ipcMain.handle('parse-steps', async (_event, text: string) => {
  try {
    return { ok: true, feature: parseSteps(text) };
  } catch (error) {
    return failure(error);
  }
});

ipcMain.handle('open-feature', async () => {
  if (!mainWindow) return { ok: false, error: 'No window' };
  const picked = await dialog.showOpenDialog(mainWindow, {
    title: 'Open a feature file or a guide',
    properties: ['openFile'],
    filters: [
      { name: 'Feature file or guide', extensions: ['feature', 'md', 'markdown'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (picked.canceled || !picked.filePaths.length) return { ok: false, error: '' };

  try {
    const filePath = picked.filePaths[0];
    return { ok: true, path: filePath, feature: parseSteps(await fs.readFile(filePath, 'utf-8')) };
  } catch (error) {
    return failure(error);
  }
});

ipcMain.handle('testrail-load', async (_event, input: string) => {
  try {
    const value = input.trim();
    // "R100" / "run 100" / "100 run" load a run; anything that looks like a case id loads a case.
    const runMatch = /^(?:r|run)\s*(\d+)$/i.exec(value);
    if (runMatch) {
      return { ok: true, kind: 'run', run: await loadRun(Number(runMatch[1])) };
    }
    const caseId = parseCaseId(value);
    if (caseId === null) {
      return { ok: false, error: 'Type a case (C1234) or a run (R100)' };
    }
    return { ok: true, kind: 'case', feature: await loadCase(caseId) };
  } catch (error) {
    return failure(error);
  }
});

ipcMain.handle('set-hotkey', async (_event, action: HotkeyAction, accelerator: string) => {
  const inUse = (Object.entries(settings.hotkeys) as [HotkeyAction, string][])
    .find(([other, value]) => other !== action && value === accelerator);
  if (inUse) {
    return { ok: false, error: `Already used for "${inUse[0]}"`, settings };
  }

  const previous = settings.hotkeys[action];
  settings.hotkeys[action] = accelerator;
  const failed = registerHotkeys();

  if (failed.includes(action)) {
    // Taken by another app or not a valid combination: keep the old one.
    settings.hotkeys[action] = previous;
    registerHotkeys();
    return { ok: false, error: `${accelerator} could not be registered (used by another app, or not allowed)`, settings };
  }

  await saveSettings(settings);
  return { ok: true, settings };
});

// ---------------------------------------------------------------------------------------------------------------------
// Remote control (⚙ Settings → Allow remote control). Listing windows happens here; everything else is asked of the
// renderer, which owns the flow, so a remote recording goes through exactly the same code as a manual one.

const RENDERER_TIMEOUT_MS = 30_000;
const pendingReplies = new Map<number, (result: unknown) => void>();
let nextRequestId = 1;

/** Resolved once the page has loaded: a command sent before would be lost (the remote control answers from the start). */
let rendererReady: Promise<void> = Promise.resolve();

async function askRenderer(command: string, args: unknown = {}, timeoutMs = RENDERER_TIMEOUT_MS): Promise<unknown> {
  await Promise.race([rendererReady, new Promise((resolve) => setTimeout(resolve, RENDERER_TIMEOUT_MS))]);
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: 'The Rasto window is closed' };
  const id = nextRequestId++;
  mainWindow.webContents.send('remote-command', { id, command, args });
  return new Promise((resolve) => {
    pendingReplies.set(id, resolve);
    setTimeout(() => {
      if (pendingReplies.delete(id)) resolve({ ok: false, error: `Rasto did not answer within ${Math.round(timeoutMs / 1000)} s; check the status before retrying` });
    }, timeoutMs);
  });
}

ipcMain.on('remote-reply', (_event, id: number, result: unknown) => {
  pendingReplies.get(id)?.(result);
  pendingReplies.delete(id);
});

async function remoteWindows(): Promise<unknown> {
  if (WAYLAND) return { ok: true, wayland: true, windows: [], note: WAYLAND_PICKER };
  const sources = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } });
  return { ok: true, windows: sources.map((s) => ({ name: s.name, kind: s.id.startsWith('screen') ? 'screen' : 'window' })) };
}

async function remoteTabs(): Promise<unknown> {
  const port = settings.preferences.browserPort;
  try {
    const tabs = await listTabs(port);
    return { ok: true, port, tabs: tabs.map((t) => ({ title: t.title, url: t.url })) };
  } catch (error) {
    return { ok: false, error: `${(error as Error).message} (start it with --remote-debugging-port=${port}, e.g. headless)` };
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Tutorials (tutorialjobs.ts) and evidence for agents (evidence.ts).

/** What the window shows of a job: the progress line in the main window. */
function jobLine(job: Job) {
  return { job: job.job, kind: job.kind, title: job.title, script: job.script, state: job.state, stage: job.stage, progress: job.progress, error: job.error, result: job.state === 'done' ? describeJob(job, 0) : undefined };
}

setupTutorialJobs({
  userData: () => app.getPath('userData'),
  root: () => settings.output.root,
  // The window may be closed while the app runs on (macOS): then there is no one to tell.
  changed: (job) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tutorial-job', jobLine(job));
  },
  rendered: () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('history-changed');
  },
});

const STAGE_NAMES = ['capture', 'voice', 'compose'] as const;

/** A script path from an agent or the window: absolute, a .json that exists. */
async function scriptPath(value: unknown): Promise<string> {
  const file = String(value ?? '');
  if (!path.isAbsolute(file) || !file.endsWith('.json')) throw new Error('script must be the absolute path of a tutorial script.json');
  await fs.access(file).catch(() => {
    throw new Error(`No script at ${file}`);
  });
  return file;
}

async function tutorialCheck(body: Record<string, unknown>): Promise<unknown> {
  try {
    const job = await checkScript(await scriptPath(body.script), body.baseUrl ? String(body.baseUrl) : undefined, body.strict === false ? false : undefined);
    if (job.state === 'error') return { ok: false, error: job.error, log: job.log.slice(-10) };
    return { ...(job.result as object), job: job.job };
  } catch (error) {
    return failure(error);
  }
}

async function tutorialRender(body: Record<string, unknown>): Promise<unknown> {
  try {
    const stages = Array.isArray(body.stages) ? body.stages.map(String) : undefined;
    const unknown = stages?.filter((stage) => !(STAGE_NAMES as readonly string[]).includes(stage));
    if (unknown?.length) return { ok: false, error: `Unknown stage ${unknown.join(', ')}: use capture, voice, compose` };
    const output = body.output ? String(body.output) : undefined;
    if (output && (!path.isAbsolute(output) || !output.toLowerCase().endsWith('.mp4'))) return { ok: false, error: 'output must be an absolute path ending in .mp4' };
    const job = await renderScript({
      script: await scriptPath(body.script),
      baseUrl: body.baseUrl ? String(body.baseUrl) : undefined,
      stages: stages as (typeof STAGE_NAMES)[number][] | undefined,
      voice: body.voice ? String(body.voice) : undefined,
      output,
      displayHost: body.displayHost ? String(body.displayHost) : undefined,
    });
    return { ok: true, job: job.job, state: job.state, hint: 'Poll rasto_tutorial_status with this job; a full render of a 4-minute video takes about 10 minutes.' };
  } catch (error) {
    return failure(error);
  }
}

async function tutorialStatus(id?: string): Promise<unknown> {
  const job = findJob(id);
  if (!job) return { ok: false, error: id ? `No job ${id} (jobs are kept until Rasto quits)` : 'No tutorial job yet' };
  // Without a job: the latest one in full, and the recent ones in short.
  return { ok: job.state !== 'error', ...describeJob(job), ...(id ? {} : { jobs: recentJobs() }) };
}

async function tutorialCancel(id?: string): Promise<unknown> {
  const { job, finished } = cancelJob(id);
  if (!job) return { ok: false, error: id ? `No job ${id}` : 'No job is running or queued' };
  if (finished) return { ok: false, error: `Job ${job.job} has already finished (${job.state === 'done' ? 'done' : job.error ?? 'error'})` };
  return { ok: true, job: job.job, state: job.state, note: 'Stages that finished before the cancel stay cached.' };
}

/** A number field of a request: absent, or a finite number (else the request is refused, not silently ignored). */
function numberField(body: Record<string, unknown>, name: string): number | undefined {
  if (body[name] === undefined || body[name] === null) return undefined;
  const value = Number(body[name]);
  if (typeof body[name] === 'boolean' || body[name] === '' || !Number.isFinite(value)) throw new Error(`${name} must be a number`);
  return value;
}

async function remoteFrames(body: Record<string, unknown>): Promise<unknown> {
  try {
    const at = Array.isArray(body.at) ? body.at.map((value, i) => numberField({ [`at[${i}]`]: value }, `at[${i}]`) as number) : body.at !== undefined ? [numberField(body, 'at') as number] : undefined;
    let step: { case?: string; step: number | string } | undefined;
    if (body.step !== undefined) {
      const given = body.step as { case?: unknown; step?: unknown };
      if (!given || typeof given !== 'object' || (typeof given.step !== 'number' && typeof given.step !== 'string') || given.step === '') {
        throw new Error('step must be { case?, step }: step is a step number (as rasto_evidence lists it) or a tutorial step id');
      }
      step = { case: given.case !== undefined ? String(given.case) : undefined, step: given.step };
    }
    await prune().catch(() => undefined);
    const result = await frames(path.join(app.getPath('userData'), 'frames'), settings.output.root, await renderedLogs(), {
      video: body.video ? String(body.video) : undefined,
      recording: body.recording ? String(body.recording) : undefined,
      at,
      every: numberField(body, 'every'),
      from: numberField(body, 'from'),
      to: numberField(body, 'to'),
      step,
      width: numberField(body, 'width'),
    });
    return { ok: true, ...result };
  } catch (error) {
    return failure(error);
  }
}

async function remoteRecordings(limit?: number, filter?: string): Promise<unknown> {
  try {
    return { ok: true, folder: settings.output.root, recordings: await listRecordings(settings.output.root, await renderedLogs(), { limit, filter }) };
  } catch (error) {
    return failure(error);
  }
}

async function remoteEvidence(body: Record<string, unknown>): Promise<unknown> {
  try {
    return { ok: true, ...(await evidence(settings.output.root, await renderedLogs(), body.recording ? String(body.recording) : undefined, body.case ? String(body.case) : undefined)) };
  } catch (error) {
    return failure(error);
  }
}

/** ① Cases: a tutorial script picked in the window. */
ipcMain.handle('tutorial-open', async () => {
  const picked = await dialog.showOpenDialog(mainWindow!, { title: 'Open a tutorial script', filters: [{ name: 'Tutorial script', extensions: ['json'] }], properties: ['openFile'] });
  const file = picked.filePaths[0];
  if (picked.canceled || !file) return { ok: false, canceled: true };
  try {
    const data = JSON.parse(await fs.readFile(file, 'utf-8'));
    if (!data.parts || !data.app) return { ok: false, error: 'This JSON is not a tutorial script (it has no app and parts)' };
    const steps = (data.parts as { title: string; steps: unknown[] }[]).map((part) => ({ title: part.title, steps: part.steps.length }));
    return { ok: true, script: file, title: String(data.title ?? ''), slug: String(data.slug ?? ''), baseUrl: String(data.app.baseUrl ?? ''), parts: steps };
  } catch (error) {
    return failure(error);
  }
});
ipcMain.handle('tutorial-check', async (_event, script: string, baseUrl?: string) => tutorialCheck({ script, baseUrl }));
ipcMain.handle('tutorial-render', async (_event, script: string, baseUrl?: string) => tutorialRender({ script, baseUrl }));

const MAX_STEPS_TEXT = 256 * 1024;

/**
 * POST /record: a feature file (absolute path) or `steps` (Gherkin text, or bare Given/When/Then lines), recorded from a
 * window or a browser tab, or with `api: true` as an API recording (no video: the calls sent through /request or
 * /exchange are the evidence).
 */
async function remoteRecord(body: Record<string, unknown>): Promise<unknown> {
  // Only set here, after the person allowed recording that one source with no HUD.
  delete body.sourceId;
  const given = (value: unknown) => value !== undefined && value !== null && value !== '';
  if (given(body.api) && typeof body.api !== 'boolean') return { ok: false, error: 'api must be true or false' };
  if (given(body.hud) && typeof body.hud !== 'boolean') return { ok: false, error: 'hud must be true or false' };
  const api = body.api === true;
  if (given(body.steps) && typeof body.steps !== 'string') return { ok: false, error: 'steps must be text: a Feature / Scenario, or Given / When / Then lines' };
  const steps = typeof body.steps === 'string' && body.steps.trim() ? body.steps : '';
  if ([given(body.feature), !!steps, given(body.testrail)].filter(Boolean).length !== 1) {
    return { ok: false, error: 'give one of feature (the absolute path of a .feature file or a .md guide), steps (Gherkin text) or testrail (C101,C102 or R100)' };
  }
  if (given(body.pick) && typeof body.pick !== 'boolean') return { ok: false, error: 'pick must be true or false' };
  if (WAYLAND && !api && !body.tab) {
    // The picker can't be bound to a source allowed beforehand, so no recording of the screen without the HUD here.
    if (body.hud === false || sessionNoHud) return { ok: false, wayland: true, error: 'On Wayland a window or screen is always recorded with the HUD: the system picker chooses the source, so a no-HUD recording can\'t be tied to one you allowed. Record a browser tab or an API recording without a HUD instead.' };
    if (body.pick !== true) return { ok: false, wayland: true, error: WAYLAND_PICKER };
  }
  // No HUD on a window or screen capture records whatever is on screen without telling the person there; a tab or an
  // API recording has no HUD anyway.
  if (body.hud === false && !api && !body.tab) {
    // The dialog names the source Rasto will record, by its own title, never the caller's text (which could say
    // anything), and the Allow applies to that one source: its id goes to the page instead of the text to match.
    if (suspiciousWindowText(String(body.window ?? ''))) return { ok: false, error: 'window must be plain text from a title (no control characters, at most 200 characters)' };
    const wanted = String(body.window ?? '').toLowerCase();
    const sources = (await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } }))
      .filter((s) => wanted && s.name.toLowerCase().includes(wanted));
    if (sources.length !== 1) {
      return { ok: false, error: sources.length ? `${sources.length} windows or screens match: give a part of the title that matches one (rasto windows)` : 'No window or screen title contains that text (rasto windows)', windows: sources.map((s) => dialogText(s.name)) };
    }
    const source = sources[0];
    const what = `record the ${source.id.startsWith('screen') ? 'screen' : 'window'} "${dialogText(source.name)}" with no HUD (nobody on screen is told)`;
    const answer = await askPerson(what, VIA_REMOTE);
    if (!answer.ok) return { ok: false, lowersPrivacy: what, error: answer.error };
    body = { ...body, sourceId: source.id };
  }
  if (given(body.testrail)) return remoteRecordTestRail(body, api);
  if (steps.length > MAX_STEPS_TEXT) return { ok: false, error: 'steps is longer than 256 KB' };
  const featurePath = String(body.feature ?? '');
  if (!steps && !path.isAbsolute(featurePath)) return { ok: false, error: 'feature must be an absolute path to a .feature file or a .md guide' };
  if (api && (body.window || body.tab)) return { ok: false, error: 'an API recording has no window or tab: give api: true, or window / tab for a video' };
  if (!api && !body.window && !body.tab && !(WAYLAND && body.pick === true)) return { ok: false, error: 'window (part of a window or screen title) or tab (part of a browser tab title or URL) is required, or api: true for an API recording' };
  try {
    const feature = parseSteps(steps || (await fs.readFile(featurePath, 'utf-8')));
    if (api && feature.kind === 'guide') return { ok: false, error: 'a guide is a how-to video, not an API test: give Gherkin steps for an API recording' };
    const target = api ? { api: true } : body.tab ? { tab: String(body.tab) } : { window: String(body.window ?? ''), pick: WAYLAND && body.pick === true };
    return await askRenderer('record', { feature, source: steps ? 'Steps' : path.basename(featurePath), ...target, sourceId: body.sourceId, subject: body.subject, config: body.config, run: body.run, hud: body.hud });
  } catch (error) {
    return failure(error);
  }
}

/** The window, tab or API target of a recording, checked as remoteRecord does. */
function recordTarget(body: Record<string, unknown>, api: boolean): Record<string, unknown> | string {
  if (api && (body.window || body.tab)) return 'an API recording has no window or tab: give api: true, or window / tab for a video';
  if (!api && !body.window && !body.tab) return 'window (part of a window or screen title) or tab (part of a browser tab title or URL) is required, or api: true for an API recording';
  return api ? { api: true } : body.tab ? { tab: String(body.tab) } : { window: String(body.window) };
}

const MAX_TESTRAIL_CASES = 200;

/**
 * POST /record { testrail: "C101,C102" | "R100" }: the cases loaded from TestRail, as ① Cases does when you type them.
 * A run queues all its tests and, unless `run` says otherwise, posts the results back to it once saved (as the
 * window fills ③ Run when a run is loaded).
 */
async function remoteRecordTestRail(body: Record<string, unknown>, api: boolean): Promise<unknown> {
  const target = recordTarget(body, api);
  if (typeof target === 'string') return { ok: false, error: target };
  const value = String(body.testrail).trim();
  try {
    const runMatch = /^(?:r|run)\s*(\d+)$/i.exec(value);
    let ids: number[];
    let run = body.run;
    if (runMatch) {
      const loaded = await loadRun(Number(runMatch[1]));
      ids = loaded.tests.map((t) => parseCaseId(t.caseId)).filter((id): id is number => id !== null);
      if (!ids.length) return { ok: false, error: `Run R${loaded.id} has no tests` };
      run ??= `R${loaded.id}`;
    } else {
      const parts = value.split(/[\s,]+/).filter(Boolean);
      ids = parts.map((part) => parseCaseId(part)).filter((id): id is number => id !== null);
      if (ids.length !== parts.length || !ids.length) return { ok: false, error: `testrail must be case ids (C101,C102) or one run (R100), got "${value}"` };
    }
    if (ids.length > MAX_TESTRAIL_CASES) return { ok: false, error: `At most ${MAX_TESTRAIL_CASES} cases at a time` };
    const features: Feature[] = [];
    for (const id of ids) features.push(await loadCase(id));
    if (api && features.some((f) => f.kind === 'guide')) return { ok: false, error: 'a guide is not an API test' };
    return await askRenderer('record', { feature: features[0], features, source: value, ...target, sourceId: body.sourceId, subject: body.subject, config: body.config, run, hud: body.hud });
  } catch (error) {
    return failure(error);
  }
}

const NO_API_RECORDING = 'No API recording is running: start one with rasto_record { api: true, steps | feature } (POST /record).';

/**
 * Files an exchange (already redacted for storage) under the step the window has current, and keeps it for the .har.
 * Answers where it went, or why it wasn't logged (the recording ended meanwhile).
 */
async function logExchange(exchange: Exchange, run = apiRun): Promise<{ ok: true; logged: ExchangePlace } | { ok: false; error: string }> {
  const stored = redactExchange(exchange, settings.preferences.keepSecrets);
  if (!run || run !== apiRun) return { ok: false, error: 'The API recording ended before this call finished: it was not logged' };
  const answer = (await askRenderer('exchange', {
    method: stored.request.method,
    url: stored.request.url,
    status: stored.response?.status ?? 0,
    timeMs: stored.timeMs,
    startedAt: stored.startedAt,
    ...(stored.error ? { error: stored.error } : {}),
    ...(stored.expect ? { expect: stored.expect } : {}),
  })) as { ok: boolean; error?: string } & ExchangePlace;
  if (!answer.ok) return { ok: false, error: answer.error ?? 'Not logged' };
  const place: ExchangePlace = { index: answer.index, atMs: answer.atMs, case: answer.case, step: answer.step };
  run.exchanges.push({ exchange: stored, place });
  return { ok: true, logged: place };
}

/** POST /request: performs the request, logs it (redacted) under the current step, answers the real response. */
async function remoteRequest(body: Record<string, unknown>): Promise<unknown> {
  const run = liveApiRun();
  if (!run) return { ok: false, error: NO_API_RECORDING };
  try {
    const input = checkRequest(body);
    // Filed under the step that was current when it was sent; aborted if the recording stops meanwhile.
    const { exchange, answer } = await perform(input, run.abort.signal);
    const logged = await logExchange(exchange, run);
    const where = logged.ok ? { logged: logged.logged } : { logged: null, warning: logged.error };
    const expected = input.expect ? { expected: input.expect } : {};
    if (answer.error && !answer.status) return { ...answer, ok: false, error: `No response: ${answer.error}`, ...expected, ...where };
    return { ok: true, ...answer, failed: failedExchange({ status: answer.status, error: answer.error, expect: input.expect }), ...expected, ...where };
  } catch (error) {
    return failure(error);
  }
}

/** POST /exchange: logs an exchange made elsewhere (the pytest plugin) under the current step. */
async function remoteExchange(body: Record<string, unknown>): Promise<unknown> {
  if (!liveApiRun()) return { ok: false, error: NO_API_RECORDING };
  try {
    return await logExchange(checkExchange(body));
  } catch (error) {
    return failure(error);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Rasto without the window (docs/design/headless.md): ping, show, quit, settings, doctor, and the Done screen's actions.

/** GET /ping: answered here, without the page, so `rasto start` knows the app is up; also what the CLI shows. */
async function remotePing(): Promise<unknown> {
  return {
    ok: true,
    pid: process.pid,
    version: app.getVersion(),
    hidden,
    visible: !!mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible(),
    hud: !!hudWindow && hudWindow.isVisible(),
    noHud: noHud(),
    remote: { session: sessionRemote, saved: settings.preferences.remoteControl },
    recording: recordingInProgress(),
    saving: saving > 0,
    confirming,
    noHudAnswers,
    userData: app.getPath('userData'),
  };
}

/** Shows the window and ends hidden mode: someone is looking now. */
function showMain(): void {
  hidden = false;
  if (process.platform === 'darwin') void app.dock?.show();
  if (app.isReady() && settings) bringToFront();
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Busy saving: a recording that runs or is being saved, or results being posted to TestRail. */
async function busy(): Promise<boolean> {
  if (recordingInProgress() || saving > 0) return true;
  const status = (await askRenderer('status').catch(() => null)) as { testrail?: { state?: string } | null; compressing?: boolean } | null;
  return status?.testrail?.state === 'posting' || !!status?.compressing;
}

/**
 * Stops a recording that runs and waits until it is saved (and posted, when asked), then quits. Quiet for a second
 * counts as done: between the stop and the save the page makes a few calls, each of which keeps it "busy".
 */
let quitting = false;
/** Set just before quitAfterSaving's own app.quit(): every other quit meanwhile (a second SIGTERM, Cmd+Q) waits. */
let finalQuit = false;
async function quitAfterSaving(): Promise<void> {
  if (quitting) return;
  quitting = true;
  if (recordingInProgress()) mainWindow?.webContents.send('hotkey', 'stop');
  const deadline = Date.now() + 30 * 60_000;
  let quietSince = 0;
  while (Date.now() < deadline) {
    await sleep(250);
    if (await busy()) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince >= 1000) break;
  }
  finalQuit = true;
  app.quit();
}

/** POST /quit { force }: refuses while recording, unless force (stop, save, then quit). Answers before quitting. */
async function remoteQuit(body: Record<string, unknown>): Promise<unknown> {
  const recording = recordingInProgress();
  if ((recording || saving > 0) && body.force !== true) {
    return {
      ok: false,
      recording,
      saving: saving > 0,
      error: recording
        ? 'Rasto is recording: end it first (rasto stop-recording, or pass / fail the last case), or rasto stop --force to stop, save and quit'
        : 'Rasto is saving a recording: wait for it, or rasto stop --force to quit once it is saved',
    };
  }
  // busy() also counts results being posted to TestRail, which quitAfterSaving waits for.
  const savingFirst = await busy();
  setTimeout(() => void quitAfterSaving(), 50);
  return { ok: true, quitting: true, pid: process.pid, savingFirst };
}

// ---------------------------------------------------------------------------------------------------------------------
// Lowering privacy (bin/config-keys.js LOWERS, a window recorded with no HUD, --no-hud) needs the person at the
// computer: a native dialog, the one thing that shows even when Rasto is hidden. Whatever asks through the API can't
// confirm it itself. A guardrail against agents using the API, not a sandbox: settings.json can be edited while Rasto
// is stopped.

/** At most 60 s; RASTO_CONFIRM_TIMEOUT_MS can only shorten it (tests), which only declines sooner. */
const CONFIRM_TIMEOUT_MS = Math.min(60_000, Number(process.env.RASTO_CONFIRM_TIMEOUT_MS) || 60_000);

/** The question on screen, for /ping (so a caller, or a test, can see what is being asked). */
let confirming: { what: string; who: string; since: string } | null = null;
let confirmQueue: Promise<unknown> = Promise.resolve();

/** Asks the person to allow one change in Rasto's confirm window; no answer in time is a no. One at a time. */
function askPerson(what: string, who: string): Promise<{ ok: true } | { ok: false; error: 'declined' | 'timed out' }> {
  const asked = confirmQueue.then(async () => {
    confirming = { what, who, since: new Date().toISOString() };
    try {
      // Rasto's own window, not a system dialog: never takes focus, no key but Escape works, Allow must be clicked.
      const answer = await confirmInWindow(what, who, CONFIRM_TIMEOUT_MS);
      return answer === 'allowed' ? { ok: true as const } : { ok: false as const, error: answer };
    } finally {
      confirming = null;
    }
  });
  confirmQueue = asked.catch(() => undefined);
  return asked;
}

/** The answers to --no-hud launches, by the request id the launcher passes (--no-hud-request=<id>), for /ping. */
const noHudAnswers: Record<string, string> = {};

/** --no-hud (at launch, or handed over by a second launch): no HUD this session, if the person allows it. */
async function allowNoHud(args: string[]): Promise<void> {
  const request = args.find((arg) => arg.startsWith('--no-hud-request='))?.slice('--no-hud-request='.length).slice(0, 64);
  if (sessionNoHud) {
    if (request) noHudAnswers[request] = 'allowed';
    return;
  }
  if (WAYLAND) {
    console.error('[remote] --no-hud refused: on Wayland window and screen recordings always show the HUD');
    if (request) noHudAnswers[request] = 'refused on Wayland: window and screen recordings always show the HUD there';
    return;
  }
  if (request) noHudAnswers[request] = 'pending';
  const answer = await askPerson('record windows and screens with no HUD for the rest of this session (nobody on screen is told)', 'A launch of Rasto with --no-hud (e.g. rasto start --no-hud)');
  if (answer.ok) sessionNoHud = true;
  if (request) noHudAnswers[request] = answer.ok ? 'allowed' : answer.error;
}

/** Tells the page the settings changed outside its dialog (rasto config), so it uses the new ones. */
function settingsChanged(): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('settings-changed', settings);
}

/**
 * POST /config: {} lists, { key } reads, { key, value } sets (bin/config-keys.js has the keys). A secret is encrypted
 * with the OS keychain as the Settings window does, and never answered back.
 */
async function remoteConfig(body: Record<string, unknown>): Promise<unknown> {
  try {
    if (body.key === undefined) return { ok: true, settings: configKeys.listValues(settings), file: path.join(app.getPath('userData'), 'settings.json') };
    const key = String(body.key);
    if (!('value' in body)) return { ok: true, key, value: configKeys.getValue(settings, key) };
    const value = configKeys.parseValue(key, body.value, app.getPath('home'));
    const lowers = configKeys.lowersPrivacy(settings, key, value);
    if (lowers) {
      // The dialog names this exact change, and only this change is applied; an Allow is never kept for later.
      // Key and value are the allow-list's own (parseValue refuses anything else); the sentence is its description.
      const answer = await askPerson(`set ${dialogText(key)} to ${dialogText(String(value))}: ${lowers}`, VIA_REMOTE);
      if (!answer.ok) return { ok: false, lowersPrivacy: lowers, error: answer.error };
    }
    let cleared: string[] = [];
    if (configKeys.isSecret(key)) {
      const secret = String(value);
      if (secret && !safeStorage.isEncryptionAvailable()) return { ok: false, error: 'The system keychain is not available, so the secret cannot be stored safely.' };
      const encrypted = secret ? safeStorage.encryptString(secret).toString('base64') : '';
      if (key === 'testrail.key') settings.testrail.apiKeyEncrypted = encrypted;
      else settings.rumo.tokenEncrypted = encrypted;
    } else {
      cleared = configKeys.setValue(settings, key, value);
    }
    await saveSettings(settings);
    if (key.startsWith('testrail.')) applyTestRailCredentials();
    if (key === 'recording.remoteControl') await applyRemoteControl();
    settingsChanged();
    return { ok: true, key, value: configKeys.getValue(settings, key), ...clearedNote(cleared) };
  } catch (error) {
    return failure(error);
  }
}

/** The answer's note when changing an address or user cleared the secret that was sent there. */
function clearedNote(cleared: string[]): Record<string, unknown> {
  if (!cleared.length) return {};
  return { cleared, note: `${cleared.join(', ')} cleared: it was given for the old value. Give it again in a terminal: rasto config set ${cleared[0]} -` };
}

/** POST /config/test { service: testrail | rumo }: the "Test connection" buttons of ⚙ Settings. */
async function remoteConfigTest(body: Record<string, unknown>): Promise<unknown> {
  try {
    if (body.service === 'testrail') {
      await testConnection();
      return { ok: true, service: 'testrail', info: testRailInfo() };
    }
    if (body.service === 'rumo') {
      const config = rumoConfig();
      if (!config) return { ok: false, error: 'Rumo is not set up: rasto config set rumo.url / rumo.project / rumo.token', info: rumoInfo() };
      return { ok: true, service: 'rumo', project: await testRumoConnection(config), info: rumoInfo() };
    }
    return { ok: false, error: 'service must be testrail or rumo' };
  } catch (error) {
    return { ...failure(error), service: body.service };
  }
}

/** GET /doctor: what this Rasto needs and has, for `rasto doctor` to print with what to fix. */
async function remoteDoctor(): Promise<unknown> {
  const exists = (file: string | null) => !!file && existsSync(file);
  const port = settings.preferences.browserPort;
  const tabs = await listTabs(port).catch(() => null);
  const piperBin = path.join(PIPER_HOME, 'venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'piper.exe' : 'piper');
  const voice = path.join(PIPER_HOME, 'voices', `${DEFAULT_VOICE}.onnx`);
  return {
    ok: true,
    version: app.getVersion(),
    platform: process.platform,
    userData: app.getPath('userData'),
    recordings: { folder: settings.output.root, exists: exists(settings.output.root) },
    ffmpeg: { path: ffmpegPath, ok: exists(ffmpegPath) },
    keychain: safeStorage.isEncryptionAvailable(),
    screenAccess: process.platform === 'darwin' ? systemPreferences.getMediaAccessStatus('screen') : 'granted',
    display: process.platform === 'linux' ? { DISPLAY: process.env.DISPLAY ?? null, WAYLAND_DISPLAY: process.env.WAYLAND_DISPLAY ?? null } : undefined,
    browser: { port, reachable: tabs !== null, tabs: tabs?.length ?? 0 },
    piper: { home: PIPER_HOME, ok: exists(piperBin), voice: DEFAULT_VOICE, voiceOk: exists(voice) },
    testrail: testRailInfo(),
    rumo: rumoInfo(),
    remote: { session: sessionRemote, saved: settings.preferences.remoteControl },
    hidden,
    noHud: noHud(),
  };
}

/** POST /post/testrail { run }: the Done screen's "Post to TestRail", for the recording just saved. */
async function remotePostTestRail(body: Record<string, unknown>): Promise<unknown> {
  if (parseRunId(String(body.run ?? '')) === null) return { ok: false, error: `run must be a TestRail run (R100 or 100), got "${body.run ?? ''}"` };
  if (!lastSaved) return { ok: false, error: 'No recording saved since Rasto started: TestRail gets the one just saved (record with run to post as it saves)' };
  return askRenderer('post-testrail', { run: String(body.run) }, 10 * 60_000);
}

/** POST /post/rumo { recording? }: sends a recording to Rumo (default: the one just saved), like "Send to Rumo". */
async function remotePostRumo(body: Record<string, unknown>): Promise<unknown> {
  const config = rumoConfig();
  if (!config) return { ok: false, error: 'Rumo is not set up: rasto config set rumo.url / rumo.project / rumo.token' };
  try {
    let recording: SavedRecording | null = lastSaved;
    if (body.recording) {
      const entry = await findRecording(settings.output.root, await renderedLogs(), String(body.recording));
      if (entry.kind === 'guide' || entry.kind === 'tutorial') return { ok: false, error: 'Guides and tutorials are not test runs: Rumo takes test recordings' };
      const report = entry.log.replace(/\.json$/, '.html');
      recording = {
        ...(entry.kind === 'api' ? { kind: 'api' as const } : {}),
        video: entry.video,
        log: entry.log,
        har: entry.har,
        report: existsSync(report) ? report : undefined,
        clips: entry.clips.map((clip) => ({ ...clip, file: path.relative(path.dirname(entry.log), clip.file) })),
        meta: { startedAt: entry.startedAt, durationMs: 0, cases: [], timeline: [] } as unknown as RecordingMeta,
        subject: entry.subject,
        config: entry.config,
        network: entry.network,
      };
    }
    if (!recording) return { ok: false, error: 'No recording saved since Rasto started: give one (an id from rasto recordings)' };
    return { ok: true, log: recording.log, ...(await postRecording(config, recording)) };
  } catch (error) {
    return failure(error);
  }
}

let remoteChange: Promise<void> = Promise.resolve();

/**
 * Starts or stops the API to match the setting (or `--remote` for this session), one change at a time; if it can't
 * start, the saved setting goes back off.
 */
function applyRemoteControl(): Promise<void> {
  remoteChange = remoteChange.then(async () => {
    if (!settings.preferences.remoteControl && !sessionRemote) {
      await stopRemote();
      return;
    }
    try {
      await startRemote({
        windows: remoteWindows,
        tabs: remoteTabs,
        record: remoteRecord,
        request: remoteRequest,
        exchange: remoteExchange,
        control: (action) => askRenderer('control', { action }),
        note: (text) => askRenderer('note', { text }),
        status: () => askRenderer('status'),
        tutorialSchema: async () => ({ ok: true, format: FORMAT, example: EXAMPLE }),
        tutorialCheck,
        tutorialRender,
        tutorialStatus,
        tutorialCancel,
        frames: remoteFrames,
        recordings: remoteRecordings,
        evidence: remoteEvidence,
        ping: remotePing,
        show: async () => {
          showMain();
          return remotePing();
        },
        quit: remoteQuit,
        config: remoteConfig,
        configTest: remoteConfigTest,
        doctor: remoteDoctor,
        unsaved: async () => ({ ok: true, unsaved: await unsavedList() }),
        unsavedSave: async (id) => {
          if (recordingInProgress()) return { ok: false, error: 'Not while recording' };
          return whileSaving(() => unsavedSave(id));
        },
        unsavedDiscard: async (id) => {
          if (savingIds.has(id)) return { ok: false, error: 'That recording is being saved right now' };
          if (!(await listUnsaved()).some((u) => u.id === id)) return { ok: false, error: `No unsaved recording ${id}` };
          await discardUnsaved(id);
          return { ok: true, discarded: id };
        },
        retrySave: () => askRenderer('retry-save'),
        postTestRail: remotePostTestRail,
        postRumo: remotePostRumo,
      });
    } catch (error) {
      console.error(`[remote] could not start: ${(error as Error).message}`);
      await stopRemote();
      if (!sessionRemote) {
        settings.preferences.remoteControl = false;
        await saveSettings(settings);
      }
    }
  });
  return remoteChange;
}

// ---------------------------------------------------------------------------------------------------------------------
// TestRail credentials (Settings). The API key never leaves main in plain text and is stored encrypted.

function decryptKey(): string {
  const encrypted = settings.testrail.apiKeyEncrypted;
  if (!encrypted || !safeStorage.isEncryptionAvailable()) return '';
  try {
    return safeStorage.decryptString(Buffer.from(encrypted, 'base64'));
  } catch {
    return '';
  }
}

function applyTestRailCredentials(): void {
  setCredentials({ url: settings.testrail.url, user: settings.testrail.user, apiKey: decryptKey() });
}

function testRailInfo() {
  return {
    url: settings.testrail.url,
    user: settings.testrail.user,
    hasKey: !!settings.testrail.apiKeyEncrypted,
    source: credentialSource(),
    encryption: safeStorage.isEncryptionAvailable(),
  };
}

ipcMain.handle('get-testrail', async () => testRailInfo());

/** `apiKey` undefined keeps the stored key, '' removes it. */
ipcMain.handle('set-testrail', async (_event, input: { url: string; user: string; apiKey?: string }) => {
  if (input.apiKey !== undefined && input.apiKey !== '' && !safeStorage.isEncryptionAvailable()) {
    return { ok: false, error: 'The system keychain is not available, so the API key cannot be stored safely.', info: testRailInfo() };
  }
  settings.testrail.url = input.url.trim();
  settings.testrail.user = input.user.trim();
  if (input.apiKey !== undefined) {
    settings.testrail.apiKeyEncrypted = input.apiKey
      ? safeStorage.encryptString(input.apiKey.trim()).toString('base64')
      : '';
  }
  await saveSettings(settings);
  applyTestRailCredentials();
  return { ok: true, info: testRailInfo() };
});

ipcMain.handle('test-testrail', async () => {
  try {
    await testConnection();
    return { ok: true, info: testRailInfo() };
  } catch (error) {
    return { ok: false, error: (error as Error).message, info: testRailInfo() };
  }
});

// ---------------------------------------------------------------------------------------------------------------------
// Rumo (Settings): where recordings can be sent. The token is stored encrypted, like the TestRail key.

function rumoConfig(): RumoConfig | null {
  const { url, project, tokenEncrypted } = settings.rumo;
  if (!url || !project || !tokenEncrypted || !safeStorage.isEncryptionAvailable()) return null;
  try {
    return { url, project, token: safeStorage.decryptString(Buffer.from(tokenEncrypted, 'base64')) };
  } catch {
    return null;
  }
}

function rumoInfo() {
  return {
    url: settings.rumo.url,
    project: settings.rumo.project,
    hasToken: !!settings.rumo.tokenEncrypted,
    encryption: safeStorage.isEncryptionAvailable(),
  };
}

ipcMain.handle('get-rumo', async () => rumoInfo());

/** `token` undefined keeps the stored one, '' removes it. */
ipcMain.handle('set-rumo', async (_event, input: { url: string; project: string; token?: string }) => {
  if (input.token && !safeStorage.isEncryptionAvailable()) {
    return { ok: false, error: 'The system keychain is not available, so the token cannot be stored safely.', info: rumoInfo() };
  }
  settings.rumo.url = input.url.trim();
  settings.rumo.project = input.project.trim();
  if (input.token !== undefined) {
    settings.rumo.tokenEncrypted = input.token ? safeStorage.encryptString(input.token.trim()).toString('base64') : '';
  }
  await saveSettings(settings);
  return { ok: true, info: rumoInfo() };
});

ipcMain.handle('test-rumo', async () => {
  const config = rumoConfig();
  if (!config) return { ok: false, error: 'Fill in the address, the project and a token first', info: rumoInfo() };
  try {
    return { ok: true, project: await testRumoConnection(config), info: rumoInfo() };
  } catch (error) {
    return { ok: false, error: (error as Error).message, info: rumoInfo() };
  }
});

// Only the run pages of the Rumo set up here: the renderer must not open arbitrary addresses.
ipcMain.handle('open-rumo-run', async (_event, url: string) => {
  const rumoBase = settings.rumo.url.replace(/\/+$/, '');
  if (/^https?:\/\//.test(rumoBase) && url.startsWith(`${rumoBase}/p/`)) await shell.openExternal(url);
});

ipcMain.handle('rumo-post', async () => {
  const config = rumoConfig();
  if (!config) return { ok: false, error: 'Rumo is not set up: rasto config set rumo.url … / rumo.project … / rumo.token - (or ⚙ Settings → Rumo in the window)' };
  if (!lastSaved) return { ok: false, error: 'No recording saved yet' };
  try {
    return { ok: true, ...(await postRecording(config, lastSaved)) };
  } catch (error) {
    return failure(error);
  }
});

/**
 * Brings Rasto forward: while recording, the HUD (the main window stays hidden so it isn't in the way); otherwise the
 * main window, restored if it was minimized and recreated if it was closed.
 */
function bringToFront(): void {
  if (hudWindow) {
    hudWindow.showInactive();
    hudWindow.moveTop();
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/**
 * Rasto launched again while it runs (Dock, `open -a Rasto`, a launcher, or `rasto start`): a plain launch brings it
 * forward; `rasto start` sends --hidden --remote [--no-hud] [--show], which turn on what they name without showing it.
 */
function secondLaunch(args: string[]): void {
  const ours = ['--hidden', '--remote', '--no-hud', '--show'];
  if (args.includes('--no-hud')) void app.whenReady().then(() => allowNoHud(args));
  if (args.includes('--remote')) {
    sessionRemote = true;
    // Before ready, whenReady applies it. Already serving: remote.json may have been removed meanwhile (by hand, an
    // old client), so it is written again.
    if (settings) {
      void applyRemoteControl()
        .then(() => ensureRemoteInfo())
        .catch((error: Error) => console.error(`[remote] remote.json: ${error.message}`));
    }
  }
  if (args.includes('--show') || !args.some((arg) => ours.includes(arg))) showMain();
}

// One Rasto at a time: launching it again hands its arguments to the running one (secondLaunch) and quits. The lock
// lives in the user-data folder, so a RASTO_USER_DATA instance is separate.
if (!app.requestSingleInstanceLock({ argv: process.argv })) {
  app.quit();
} else {
  // additionalData carries our argv as given; Chromium may rewrite the argv it passes.
  app.on('second-instance', (_event, argv, _cwd, data) => {
    const sent = (data as { argv?: unknown } | null)?.argv;
    secondLaunch(Array.isArray(sent) ? sent.map(String) : argv);
  });

  // Hidden, quitting while recording (rasto stop --force, the OS logging out): stop and save first, no dialog.
  app.on('before-quit', (event) => {
    if (finalQuit) return;
    // Already saving before quitting: any other quit (a second SIGTERM, Cmd+Q) waits for it.
    if (quitting) {
      event.preventDefault();
      return;
    }
    if (!hidden || !(recordingInProgress() || saving > 0)) return;
    event.preventDefault();
    void quitAfterSaving();
  });

  app.whenReady().then(async () => {
    // macOS: hidden means no Dock icon either, until `rasto show`.
    if (hidden && process.platform === 'darwin') app.dock?.hide();
    settings = await loadSettings();
    await removeStaleRemoteInfo();
    // Writes the file under the new app name on first run, so settings migrated from test-recorder stick.
    await saveSettings(settings);
    applyTestRailCredentials();
    createWindow();
    await applyRemoteControl();
    if (launchedNoHud) void allowNoHud(process.argv);
    // macOS: clicking the Dock icon or `open -a Rasto` while it runs.
    app.on('activate', showMain);
  });
}

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  // A render or check still running: its worker stops, closing its Chrome and removing its half-written files.
  stopAllJobs();
  // Synchronous: the app exits before an async clean-up would finish, and a stale file points the CLI at a dead port.
  rmSync(remoteInfoPath(), { force: true });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
