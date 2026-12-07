/**
 * Rasto's own confirmation window for privacy-lowering changes. Built so that only a deliberate click can allow:
 * - shown with showInactive(): it never takes focus, so keys typed elsewhere don't reach it;
 * - no default button, and no key does anything but Escape (Cancel): Enter, Space and Tab are stopped in main before
 *   the page sees them (before-input-event), so even a focused window can't be answered from the keyboard;
 * - Allow is disabled for its first ARM_MS and must be clicked with the mouse (main checks the time too);
 * - closing it, or no answer in time, cancels.
 */
import { app, BrowserWindow, ipcMain, nativeTheme, screen } from 'electron';
import path from 'path';

export const ARM_MS = 1500;

/**
 * Tests only, and only from a source checkout: the window renders offscreen (never on a display) so a test can drive it
 * through DevTools without putting anything on the screen of the person at the computer. It can then only time out or
 * be answered by that test; a packaged Rasto ignores it.
 */
const OFFSCREEN = process.env.RASTO_TEST_OFFSCREEN_CONFIRM === '1' && !app.isPackaged;

export type ConfirmAnswer = 'allowed' | 'declined' | 'timed out';

interface Asking {
  window: BrowserWindow;
  what: string;
  who: string;
  seconds: number;
  shownAt: number;
  finish: (answer: ConfirmAnswer) => void;
}

let asking: Asking | null = null;

/** The window asking now (tests drive it through DevTools: keys must not allow, a click after ARM_MS does). */
export function confirmWindow(): BrowserWindow | null {
  return asking?.window ?? null;
}

ipcMain.handle('confirm-request', (event) => {
  if (!asking || event.sender !== asking.window.webContents) return null;
  return { what: asking.what, who: asking.who, seconds: asking.seconds, armMs: ARM_MS };
});

ipcMain.on('confirm-answer', (event, allow: unknown) => {
  if (!asking || event.sender !== asking.window.webContents) return;
  if (allow === true) {
    // Too early: the page keeps Allow disabled meanwhile; this is the same rule, held here.
    if (!asking.shownAt || Date.now() - asking.shownAt < ARM_MS) return;
    asking.finish('allowed');
  } else {
    asking.finish('declined');
  }
});

/** Asks once; resolves with the person's answer. The caller queues them (one window at a time). */
export function confirmInWindow(what: string, who: string, timeoutMs: number): Promise<ConfirmAnswer> {
  return new Promise((resolve) => {
    const area = screen.getPrimaryDisplay().workArea;
    const width = 500;
    const height = 230;
    const window = new BrowserWindow({
      width,
      height,
      x: Math.round(area.x + (area.width - width) / 2),
      y: Math.round(area.y + (area.height - height) / 3),
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      show: false,
      title: 'Rasto: allow lowering privacy?',
      // The page follows the theme (confirm.css --bg): the window's own colour matches, so it doesn't flash.
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1e' : '#f5f5f7',
      webPreferences: {
        preload: path.join(__dirname, 'confirm-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        offscreen: OFFSCREEN,
      },
    });
    window.setAlwaysOnTop(true, 'floating');
    window.setMenu(null);

    let done = false;
    const timer = setTimeout(() => finish('timed out'), timeoutMs);
    function finish(answer: ConfirmAnswer): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      asking = null;
      if (!window.isDestroyed()) window.destroy();
      resolve(answer);
    }
    asking = { window, what, who, seconds: Math.round(timeoutMs / 1000), shownAt: 0, finish };
    const mine = asking;

    // Keys: only Escape does something (Cancel). Everything else is dropped before the page sees it.
    window.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') finish('declined');
      event.preventDefault();
    });
    // Nothing else is ever loaded in it.
    window.webContents.on('will-navigate', (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    window.on('closed', () => finish('declined'));
    window.once('ready-to-show', () => {
      if (done) return;
      // Offscreen (tests): rendered, never mapped on a display.
      if (!OFFSCREEN) window.showInactive();
      mine.shownAt = Date.now();
    });
    void window.loadFile(path.join(__dirname, '..', 'static', 'confirm.html'));
  });
}
