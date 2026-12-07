/**
 * Electron main process: owns the window, the global hotkeys and the settings, lists capturable screens/windows, loads
 * cases (TestRail, .feature, pasted text), saves + compresses recordings with their step log, keeps an API recording's
 * HTTP exchanges until it is saved (api.ts), and serves the optional remote control (see remote.ts).
 */
import { app, BrowserWindow, clipboard, desktopCapturer, dialog, globalShortcut, ipcMain, safeStorage, screen, shell, systemPreferences } from 'electron';
import { promises as fs, rmSync } from 'fs';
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
import { remoteInfoPath, startRemote, stopRemote } from './remote';
import { postRun, SavedRecording } from './report';
import { startScreencast, stopScreencast, tabThumbnail } from './screencast';
import { HotkeyAction, loadSettings, OutputSettings, Preferences, remember, saveSettings, Settings } from './settings';
import { credentialSource, loadCase, loadRun, parseCaseId, parseRunId, setCredentials, testConnection } from './testrail';
import { postRecording, RumoConfig, testConnection as testRumoConnection } from './rumo';
import { evidence, frames, listRecordings } from './evidence';
import { cancelJob, checkScript, describeJob, findJob, Job, prune, recentJobs, renderedLogs, renderScript, setupTutorialJobs, stopAllJobs } from './tutorialjobs';
import { EXAMPLE, FORMAT } from './tutorial/schema';
import { appendChunk, beginCapture, discardUnsaved, endCapture, isCapturing, listUnsaved, writeSnapshot } from './unsaved';


let mainWindow: BrowserWindow | null = null;
let hudWindow: BrowserWindow | null = null;
let settings: Settings;
/** `--hidden` (or RASTO_HIDDEN=1): never show the main window by itself, e.g. for an agent recording a headless browser. */
const startHidden = process.argv.includes('--hidden') || process.env.RASTO_HIDDEN === '1';
/** Nobody is there to answer a question: an agent's run, or the development snapshot below. */
const unattended = startHidden || !!process.env.RASTO_SNAPSHOT;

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
  if (unattended || !recordingInProgress()) return;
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
  if (!startHidden) mainWindow?.show();
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 820,
    title: 'Rasto',
    show: !startHidden,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // The banner is composited in this window while you work in the browser; without this, Chromium throttles the
      // hidden window's timers and the recording freezes.
      backgroundThrottling: false,
    },
  });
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

const HUD_WIDTH = 660;
const HUD_HEIGHT = 124;

function openHud(): void {
  if (hudWindow) return;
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
}

function closeHud(): void {
  if (!hudWindow) return;
  hudWindow.destroy();
  hudWindow = null;
  if (startHidden) return;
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
  mainWindow?.show();
  mainWindow?.focus();
  mainWindow?.webContents.send('note-focus');
});
ipcMain.on('hud-note', (_event, text: string | null) => {
  hudWindow?.setSize(HUD_WIDTH, HUD_HEIGHT);
  hudWindow?.blur();
  if (text) mainWindow?.webContents.send('note-add', text);
});

ipcMain.handle('hud-open', async () => openHud());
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
    return { ok: true, ...result, log, network, clips, report };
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
ipcMain.handle('save-api-recording', async (_event, meta: RecordingMeta) => saveApiRecording(meta));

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

ipcMain.handle('save-recording', async (_event, meta: RecordingMeta) => {
  // The final step log, in case this save fails and is tried again.
  await writeSnapshot(meta).catch((error: Error) => console.error(`[unsaved] snapshot: ${error.message}`));
  const capture = await endCapture();
  if (!capture) return { ok: false, error: 'Nothing was recorded', raw: '' };
  const requests = capturedRequests;
  capturedRequests = null;
  const result = await saveRecording(capture.webm, meta, settings.output, requests);
  // Saved: the capture and its crash copy of the step log go. Not saved: both stay, offered again on the next start.
  if ((result as { ok: boolean }).ok) {
    await discardUnsaved(capture.id);
    return result;
  }
  unsavedRequests = { id: capture.id, requests };
  return { ...(result as object), id: capture.id };
});

ipcMain.handle('unsaved-list', async () => (await listUnsaved()).map((u) => ({
  id: u.id,
  bytes: u.bytes,
  startedAt: u.meta.startedAt,
  durationMs: u.meta.durationMs,
  cases: u.meta.cases.map((c) => (c.guide ? c.title : c.row ? `${c.id} · ${c.row}` : c.id)),
  folder: outputFolder(u.output),
})));

/** Saves a capture left by a crash, where it was going to be saved, with the step log as it was last written. */
ipcMain.handle('unsaved-save', async (_event, id: string) => {
  const found = (await listUnsaved()).find((u) => u.id === id);
  if (!found) return { ok: false, error: 'That recording is gone', raw: '' };
  const requests = unsavedRequests?.id === id ? unsavedRequests.requests : null;
  const result = await saveRecording(found.webm, found.meta, found.output, requests);
  if ((result as { ok: boolean }).ok) {
    await discardUnsaved(id);
    return result;
  }
  return { ...(result as object), id };
});

ipcMain.handle('unsaved-discard', async (_event, id: string) => discardUnsaved(id));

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

function askRenderer(command: string, args: unknown = {}): Promise<unknown> {
  if (!mainWindow || mainWindow.isDestroyed()) return Promise.resolve({ ok: false, error: 'The Rasto window is closed' });
  const id = nextRequestId++;
  mainWindow.webContents.send('remote-command', { id, command, args });
  return new Promise((resolve) => {
    pendingReplies.set(id, resolve);
    setTimeout(() => {
      if (pendingReplies.delete(id)) resolve({ ok: false, error: 'Rasto did not answer within 30 s; check the status before retrying' });
    }, RENDERER_TIMEOUT_MS);
  });
}

ipcMain.on('remote-reply', (_event, id: number, result: unknown) => {
  pendingReplies.get(id)?.(result);
  pendingReplies.delete(id);
});

async function remoteWindows(): Promise<unknown> {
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
  const given = (value: unknown) => value !== undefined && value !== null && value !== '';
  if (given(body.api) && typeof body.api !== 'boolean') return { ok: false, error: 'api must be true or false' };
  const api = body.api === true;
  if (given(body.steps) && typeof body.steps !== 'string') return { ok: false, error: 'steps must be text: a Feature / Scenario, or Given / When / Then lines' };
  const steps = typeof body.steps === 'string' && body.steps.trim() ? body.steps : '';
  if (given(body.feature) === !!steps) return { ok: false, error: 'give feature (the absolute path of a .feature file or a .md guide) or steps (Gherkin text), not both' };
  if (steps.length > MAX_STEPS_TEXT) return { ok: false, error: 'steps is longer than 256 KB' };
  const featurePath = String(body.feature ?? '');
  if (!steps && !path.isAbsolute(featurePath)) return { ok: false, error: 'feature must be an absolute path to a .feature file or a .md guide' };
  if (api && (body.window || body.tab)) return { ok: false, error: 'an API recording has no window or tab: give api: true, or window / tab for a video' };
  if (!api && !body.window && !body.tab) return { ok: false, error: 'window (part of a window or screen title) or tab (part of a browser tab title or URL) is required, or api: true for an API recording' };
  try {
    const feature = parseSteps(steps || (await fs.readFile(featurePath, 'utf-8')));
    if (api && feature.kind === 'guide') return { ok: false, error: 'a guide is a how-to video, not an API test: give Gherkin steps for an API recording' };
    const target = api ? { api: true } : body.tab ? { tab: String(body.tab) } : { window: String(body.window) };
    return await askRenderer('record', { feature, source: steps ? 'Steps' : path.basename(featurePath), ...target, subject: body.subject, config: body.config, run: body.run });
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

let remoteChange: Promise<void> = Promise.resolve();

/** Starts or stops the API to match the setting, one change at a time; if it can't start, the setting goes back off. */
function applyRemoteControl(): Promise<void> {
  remoteChange = remoteChange.then(async () => {
    if (!settings.preferences.remoteControl) {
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
      });
    } catch (error) {
      console.error(`[remote] could not start: ${(error as Error).message}`);
      await stopRemote();
      settings.preferences.remoteControl = false;
      await saveSettings(settings);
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
  if (!config) return { ok: false, error: 'Rumo is not set up (⚙ Settings → Rumo)' };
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

// One Rasto at a time: launching it again (Dock, `open -a Rasto`, a launcher) focuses the running one.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', bringToFront);

  app.whenReady().then(async () => {
    settings = await loadSettings();
    // Writes the file under the new app name on first run, so settings migrated from test-recorder stick.
    await saveSettings(settings);
    applyTestRailCredentials();
    createWindow();
    await applyRemoteControl();
    // macOS: clicking the Dock icon or `open -a Rasto` while it runs.
    app.on('activate', bringToFront);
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
