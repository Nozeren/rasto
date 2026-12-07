/**
 * Client for Rasto's remote control (src/remote.ts), shared by the CLI (rasto-remote.js) and the MCP server
 * (rasto-mcp.js). Reads the port and token that Rasto writes to remote.json while ⚙ Settings → Recording → Remote control is on.
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

/** Rasto's user-data folder, as Electron names it (app data folder + product name); RASTO_USER_DATA overrides it. */
function userDataFolder() {
  if (process.env.RASTO_USER_DATA) return process.env.RASTO_USER_DATA;
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Rasto');
  if (process.platform === 'win32') return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'Rasto');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'Rasto');
}

function readConnection() {
  try {
    return JSON.parse(fs.readFileSync(path.join(userDataFolder(), 'remote.json'), 'utf-8'));
  } catch {
    throw new Error('Rasto is not reachable: open Rasto and turn on ⚙ Settings → Recording → Remote control.');
  }
}

const absolute = (file) => (file ? path.resolve(file) : file);

/** A recording given as a file (.mp4/.json/.html that exists here) becomes absolute; an id from `recordings` stays. */
function maybePath(value) {
  if (path.isAbsolute(value) || !/\.(mp4|json|html)$/i.test(value)) return value;
  return fs.existsSync(value) ? path.resolve(value) : value;
}

/** Sends one request to the running Rasto and resolves with its JSON answer. */
function request(method, route, body) {
  const { port, token } = readConnection();
  const payload = body === undefined ? '' : JSON.stringify(body);

  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: route, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } },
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
    req.on('error', () => reject(new Error('Rasto is not reachable: is it still running with remote control on?')));
    req.end(payload);
  });
}

module.exports = {
  status: () => request('GET', '/status'),
  windows: () => request('GET', '/windows'),
  tabs: () => request('GET', '/tabs'),
  record: ({ feature, steps, api, window, tab, subject, config, run }) =>
    request('POST', '/record', { feature: feature ? path.resolve(feature) : undefined, steps, api, window, tab, subject, config, run }),
  request: ({ method, url, headers, body, json, timeoutMs, expect }) => request('POST', '/request', { method, url, headers, body, json, timeoutMs, expect }),
  exchange: (exchange) => request('POST', '/exchange', exchange),
  control: (action) => request('POST', '/control', { action }),
  note: (text) => request('POST', '/note', { text }),
  tutorialSchema: () => request('GET', '/tutorial/schema'),
  tutorialCheck: ({ script, baseUrl, strict }) => request('POST', '/tutorial/check', { script: absolute(script), baseUrl, strict }),
  tutorialCancel: (job) => request('POST', '/tutorial/cancel', { job }),
  tutorialRender: ({ script, baseUrl, stages, voice, output, displayHost }) =>
    request('POST', '/tutorial/render', { script: absolute(script), baseUrl, stages, voice, output: output && absolute(output), displayHost }),
  tutorialStatus: (job) => request('GET', `/tutorial/status${job ? `?job=${encodeURIComponent(job)}` : ''}`),
  frames: ({ video, recording, at, every, from, to, step, width }) =>
    request('POST', '/frames', { video: video && absolute(video), recording: recording && maybePath(recording), at, every, from, to, step, width }),
  recordings: ({ limit, filter } = {}) => {
    const query = new URLSearchParams();
    if (limit) query.set('limit', String(limit));
    if (filter) query.set('filter', filter);
    return request('GET', `/recordings${query.size ? `?${query}` : ''}`);
  },
  evidence: ({ recording, case: caseId } = {}) => request('POST', '/evidence', { recording: recording && maybePath(recording), case: caseId }),
};
