/**
 * The settings `rasto config` can read and change, without the window (docs/design/headless.md). One list, used by the
 * CLI when Rasto is stopped (it edits settings.json itself) and by the app when it runs (src/main.ts requires this
 * file, so a change applies at once). Anything not listed here is left to ⚙ Settings.
 *
 * Secrets (secret: true) are never shown and never written in plain text: the app encrypts them with the OS keychain
 * (Electron safeStorage) as the Settings window does, so setting one always goes through the running app.
 */

/** key → where it lives in settings.json, its type, its default (as src/settings.ts DEFAULT_SETTINGS) and what it does. */
const KEYS = {
  'output.root': { at: ['output', 'root'], type: 'path', default: '~/Desktop', doc: 'Parent folder of the recordings (<root>/<subject>/<config>/)' },
  'output.subject': { at: ['output', 'subject'], type: 'name', default: 'rasto', doc: 'Default subject folder' },
  'output.config': { at: ['output', 'config'], type: 'name', default: 'default', doc: 'Default config folder' },
  'recording.countdown': { at: ['preferences', 'countdownSec'], type: 'int', min: 0, max: 30, default: 3, doc: 'Seconds counted down on the HUD before a window or screen recording starts' },
  'recording.hud': { at: ['preferences', 'hud'], type: 'bool', default: true, doc: 'Show the HUD while recording a window or screen (false: unattended runs; same as `rasto start --no-hud`)' },
  'recording.maxMb': { at: ['preferences', 'maxMb'], type: 'int', min: 1, max: 100000, default: 50, doc: 'Re-encode smaller when the video is bigger than this (MB)' },
  'recording.clips': { at: ['preferences', 'clips'], type: 'bool', default: true, doc: 'With several cases, also save a clip per case' },
  'recording.failureClip': { at: ['preferences', 'failureClipSec'], type: 'int', min: 0, max: 600, default: 20, doc: 'Seconds before each Fail saved as a clip (0: off)' },
  'recording.includeBackground': { at: ['preferences', 'includeBackground'], type: 'bool', default: true, doc: 'Include Background steps in loaded cases' },
  'recording.labelCorner': { at: ['preferences', 'labelCorner'], type: 'enum', values: ['left', 'right'], default: 'left', doc: 'Bottom corner of the step label in the video' },
  'recording.remoteControl': { at: ['preferences', 'remoteControl'], type: 'bool', default: false, doc: 'Serve the remote control whenever Rasto runs (`rasto start` turns it on for its session anyway)' },
  'browser.port': { at: ['preferences', 'browserPort'], type: 'int', min: 1, max: 65535, default: 9222, doc: 'The browser\'s --remote-debugging-port (console, network, tab recordings)' },
  'browser.console': { at: ['preferences', 'browserConsole'], type: 'bool', default: false, doc: 'Save the browser console in the step log' },
  'browser.network': { at: ['preferences', 'browserNetwork'], type: 'bool', default: false, doc: 'Save the browser network as a .har' },
  'browser.keepSecrets': { at: ['preferences', 'keepSecrets'], type: 'bool', default: false, doc: 'Keep cookies, credential headers and secret values in the .har (off: masked)' },
  'browser.showInput': { at: ['preferences', 'showInput'], type: 'bool', default: true, doc: 'Tab recordings: show clicks and typing in the video' },
  'browser.blurSensitive': { at: ['preferences', 'blurSensitive'], type: 'bool', default: true, doc: 'Tab recordings: pixelate password, card and other secret fields' },
  'testrail.url': { at: ['testrail', 'url'], type: 'url', default: '', doc: 'TestRail address, as https://example.testrail.io' },
  'testrail.user': { at: ['testrail', 'user'], type: 'text', default: '', doc: 'TestRail user (e-mail)' },
  'testrail.key': { at: ['testrail', 'apiKeyEncrypted'], type: 'secret', default: '', secret: true, doc: 'TestRail API key (secret: from stdin with -, or --from-env VAR)' },
  'rumo.url': { at: ['rumo', 'url'], type: 'url', default: '', doc: 'Rumo address, as https://rumo.example.com' },
  'rumo.project': { at: ['rumo', 'project'], type: 'name', default: '', doc: 'Rumo project short name (/p/<project>)' },
  'rumo.token': { at: ['rumo', 'tokenEncrypted'], type: 'secret', default: '', secret: true, doc: 'Rumo API token (secret: from stdin with -, or --from-env VAR)' },
};

/**
 * Changing where a stored secret is sent (the address, or the TestRail user it belongs to) clears that secret: the
 * person gives it again (`rasto config set testrail.key -`). Otherwise whoever can change settings (an agent, a script)
 * could point the address at their own server and receive the key on the next post.
 */
const CLEARS = { 'testrail.url': 'testrail.key', 'testrail.user': 'testrail.key', 'rumo.url': 'rumo.token' };

/** TestRail and Rumo settings: only a person in a terminal changes them, never an agent (rasto_config reads them). */
const isCredential = (key) => /^(testrail|rumo)\./.test(key);

/** https, or http only to this computer (a local test server). */
function safeAddress(text) {
  if (/^https:\/\//i.test(text)) return true;
  const match = /^http:\/\/([^/:?#]+|\[[^\]]+\])(?::\d+)?(?:[/?#]|$)/i.exec(text);
  return !!match && ['localhost', '127.0.0.1', '[::1]'].includes(match[1].toLowerCase());
}

function known(key) {
  const spec = KEYS[key];
  if (!spec) throw new Error(`Unknown setting "${key}". Settings: ${Object.keys(KEYS).join(', ')}`);
  return spec;
}

const isSecret = (key) => !!(KEYS[key] && KEYS[key].secret);

/**
 * Checks a value given as text (CLI) or JSON (API, MCP) and returns it as stored. `home` expands a leading ~ in paths.
 * Secrets are only checked for being non-empty text ('' removes one); the app encrypts them.
 */
function parseValue(key, raw, home) {
  const spec = known(key);
  const text = typeof raw === 'string' ? raw.trim() : raw;
  const fail = (what) => {
    // A secret's value is never repeated (terminal scrollback, CI logs, the API answer).
    throw new Error(spec.secret ? `${key} must be ${what}` : `${key} must be ${what}, got ${JSON.stringify(raw)}`);
  };
  switch (spec.type) {
    case 'bool':
      if (typeof text === 'boolean') return text;
      if (/^(true|on|yes|1)$/i.test(String(text))) return true;
      if (/^(false|off|no|0)$/i.test(String(text))) return false;
      return fail('true or false');
    case 'int': {
      const n = typeof text === 'number' ? text : /^-?\d+$/.test(String(text)) ? Number(text) : NaN;
      if (!Number.isInteger(n) || n < spec.min || n > spec.max) return fail(`a whole number from ${spec.min} to ${spec.max}`);
      return n;
    }
    case 'enum':
      if (!spec.values.includes(text)) return fail(`one of ${spec.values.join(', ')}`);
      return text;
    case 'path': {
      if (typeof text !== 'string' || !text) return fail('a folder');
      const expanded = home && /^~(?=$|[\\/])/.test(text) ? home + text.slice(1) : text;
      // Relative to where the command runs would surprise later: only absolute folders.
      if (!/^([\\/]|[A-Za-z]:[\\/])/.test(expanded)) return fail('an absolute folder');
      return expanded;
    }
    case 'url':
      if (typeof text !== 'string') return fail('an address');
      if (text && (!/^https?:\/\/[^\s]+$/i.test(text) || !safeAddress(text))) return fail('an https:// address (http:// only for localhost), or "" to clear it');
      return text.replace(/\/+$/, '');
    case 'name':
      if (typeof text !== 'string' || /[\\/]/.test(text) || text === '.' || text === '..') return fail('a name without / or \\');
      if (!text && key.startsWith('output.')) return fail('a non-empty name');
      return text;
    case 'secret':
    case 'text':
      if (typeof text !== 'string' || text.length > 4096 || /[\r\n]/.test(text)) return fail('one line of text');
      return text;
    default:
      return fail('a known type');
  }
}

/** The value in `settings` (as settings.json holds it), or the default; a secret answers whether one is set, never it. */
function getValue(settings, key) {
  const spec = known(key);
  let value = settings;
  for (const part of spec.at) value = value && typeof value === 'object' ? value[part] : undefined;
  if (spec.secret) return value ? 'set' : 'not set';
  return value === undefined ? spec.default : value;
}

/**
 * Sets a non-secret value in a settings object (settings.json's shape), creating the sections it needs. Answers the
 * secrets it cleared (CLEARS), when the value changed where a stored secret is sent.
 */
function setValue(settings, key, value) {
  const spec = known(key);
  if (spec.secret) throw new Error(`${key} is a secret: it is stored encrypted by the running app`);
  const before = getValue(settings, key);
  let node = settings;
  for (const part of spec.at.slice(0, -1)) {
    if (!node[part] || typeof node[part] !== 'object') node[part] = {};
    node = node[part];
  }
  node[spec.at[spec.at.length - 1]] = value;
  const secret = CLEARS[key];
  if (!secret || before === value || getValue(settings, secret) !== 'set') return [];
  const at = KEYS[secret].at;
  settings[at[0]][at[1]] = '';
  return [secret];
}

/**
 * Changes that lower privacy: the .har keeps secrets, tab recordings stop blurring secret fields, window and screen
 * recordings run without the HUD (so nobody on screen sees they are being recorded). Only a person may make them: the
 * app shows a dialog naming the change and applies it only on Allow (src/main.ts askPerson); nothing an API client sends
 * can confirm it. So the CLI never writes these to settings.json itself, it goes through the app. Raising privacy is
 * always allowed. A guardrail for agents, not a sandbox: anything running as the user can edit settings.json while
 * Rasto is stopped.
 */
const LOWERS = {
  'browser.keepSecrets': { when: true, what: 'keep cookies, credential headers and secret values in the .har (no masking)' },
  'browser.blurSensitive': { when: false, what: 'stop blurring password, card and other secret fields in tab recordings' },
  'recording.hud': { when: false, what: 'record windows and screens with no HUD (the person on screen is not told)' },
};

/** What a change would lower, as a sentence, or null when it doesn't lower privacy (or the value doesn't change). */
function lowersPrivacy(settings, key, value) {
  const rule = LOWERS[key];
  if (!rule || value !== rule.when || getValue(settings, key) === value) return null;
  return rule.what;
}

/** Every key with its value, for `rasto config` (secrets as set / not set). */
function listValues(settings) {
  return Object.fromEntries(Object.keys(KEYS).map((key) => [key, getValue(settings, key)]));
}

module.exports = { KEYS, CLEARS, LOWERS, isSecret, isCredential, lowersPrivacy, parseValue, getValue, setValue, listValues };
