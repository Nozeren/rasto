/**
 * Client for Rasto's remote control (src/remote.ts), shared by the CLI (rasto.js) and the MCP server (rasto-mcp.js).
 * Reads the port and token Rasto writes to remote.json, and starts Rasto first when it isn't running (launcher.js;
 * RASTO_NO_AUTOSTART=1 turns that off), so nobody has to open the app.
 */
const fs = require('fs');
const path = require('path');
const launcher = require('./launcher');

const absolute = (file) => (file ? path.resolve(file) : file);

/** A recording given as a file (.mp4/.json/.html that exists here) becomes absolute; an id from `recordings` stays. */
function maybePath(value) {
  if (path.isAbsolute(value) || !/\.(mp4|json|html)$/i.test(value)) return value;
  return fs.existsSync(value) ? path.resolve(value) : value;
}

/** Sends one request to Rasto (started first if needed) and resolves with its JSON answer. */
async function request(method, route, body) {
  const connection = await launcher.ensure();
  return launcher.call(connection, method, route, body);
}

/** Like request, but never starts Rasto: null when it isn't running. */
async function requestIfRunning(method, route, body) {
  const now = await launcher.running();
  return now ? launcher.call(now.connection, method, route, body) : null;
}

module.exports = {
  /** Not started by asking: { ok, running: false } when Rasto isn't running. */
  status: async () => {
    const answer = await requestIfRunning('GET', '/status');
    if (!answer) {
      const pid = launcher.lockHolder();
      if (pid) return { ok: true, running: true, remote: false, pid, hint: 'Rasto runs without remote control: rasto start turns it on for this session' };
      return { ok: true, running: false, userData: launcher.userDataFolder() };
    }
    return { running: true, ...answer };
  },
  ping: () => requestIfRunning('GET', '/ping'),
  show: () => request('POST', '/show'),
  quit: (force) => requestIfRunning('POST', '/quit', { force: !!force }),
  doctor: () => request('GET', '/doctor'),
  config: (body) => request('POST', '/config', body),
  configTest: (service) => request('POST', '/config/test', { service }),
  unsaved: () => request('GET', '/unsaved'),
  unsavedSave: (id) => request('POST', '/unsaved/save', { id }),
  unsavedDiscard: (id) => request('POST', '/unsaved/discard', { id }),
  retrySave: () => request('POST', '/retry-save'),
  postTestRail: (run) => request('POST', '/post/testrail', { run }),
  postRumo: (recording) => request('POST', '/post/rumo', { recording: recording && maybePath(recording) }),
  windows: () => request('GET', '/windows'),
  tabs: () => request('GET', '/tabs'),
  record: ({ feature, steps, testrail, api, window, tab, pick, subject, config, run, hud }) =>
    request('POST', '/record', { feature: feature ? path.resolve(feature) : undefined, steps, testrail, api, window, tab, pick, subject, config, run, hud }),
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
