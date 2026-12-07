/**
 * Remote control: a small HTTP API on 127.0.0.1 so a script or an agent can do what the UI and the hotkeys do: list the
 * windows, start a recording from a feature file, move between steps, add notes, close cases and read the state.
 *
 * Off unless ⚙ Settings → "Allow remote control" is on, or Rasto was started with --remote (`rasto start`, and every
 * CLI command or MCP tool that starts it: on for that session only). While it runs, its port and a random token are
 * written to remote.json in the user-data folder, readable only by the user; every request must send the token.
 * bin/rasto.js (CLI) and bin/rasto-mcp.js (MCP server) read that file.
 */
import { app } from 'electron';
import { createHmac, randomBytes, timingSafeEqual } from 'crypto';
import { promises as fs } from 'fs';
import http from 'http';
import path from 'path';

export interface RemoteHandlers {
  /** GET /windows */
  windows(): Promise<unknown>;
  /** GET /tabs: the tabs of the browser on the debugging port (recordable headless) */
  tabs(): Promise<unknown>;
  /** POST /record { feature | steps, window | tab | api, subject?, config?, run? } */
  record(body: Record<string, unknown>): Promise<unknown>;
  /** POST /request { method, url, headers?, body? | json?, timeoutMs? }: performed and logged in the API recording */
  request(body: Record<string, unknown>): Promise<unknown>;
  /** POST /exchange { request, response | error, startedAt, timeMs }: one made elsewhere, logged in the API recording */
  exchange(body: Record<string, unknown>): Promise<unknown>;
  /** POST /control { action } */
  control(action: string): Promise<unknown>;
  /** POST /note { text }: a note on the step on screen */
  note(text: string): Promise<unknown>;
  /** GET /status */
  status(): Promise<unknown>;
  /** GET /tutorial/schema: the script.json format and an example */
  tutorialSchema(): Promise<unknown>;
  /** POST /tutorial/check { script, baseUrl? }: a dry run; answers when it is done */
  tutorialCheck(body: Record<string, unknown>): Promise<unknown>;
  /** POST /tutorial/render { script, baseUrl?, stages?, voice?, output?, displayHost? }: answers { job } at once */
  tutorialRender(body: Record<string, unknown>): Promise<unknown>;
  /** GET /tutorial/status?job= */
  tutorialStatus(job?: string): Promise<unknown>;
  /** POST /tutorial/cancel { job? } */
  tutorialCancel(job?: string): Promise<unknown>;
  /** POST /frames { video | recording, at | every | step, width? } */
  frames(body: Record<string, unknown>): Promise<unknown>;
  /** GET /recordings?limit=&filter= */
  recordings(limit?: number, filter?: string): Promise<unknown>;
  /** POST /evidence { recording?, case? } */
  evidence(body: Record<string, unknown>): Promise<unknown>;
  /** GET /ping: answered without the page: pid, version, hidden, visible, recording… */
  ping(): Promise<unknown>;
  /** POST /show: shows the window (ends hidden mode) */
  show(): Promise<unknown>;
  /** POST /quit { force? }: quits; refused while recording unless force (stop, save, quit) */
  quit(body: Record<string, unknown>): Promise<unknown>;
  /** POST /config { key?, value? }: lists, reads or sets a setting of the allow-list (bin/config-keys.js) */
  config(body: Record<string, unknown>): Promise<unknown>;
  /** POST /config/test { service: testrail | rumo } */
  configTest(body: Record<string, unknown>): Promise<unknown>;
  /** GET /doctor */
  doctor(): Promise<unknown>;
  /** GET /unsaved: recordings that did not finish saving (a crash, a failed save) */
  unsaved(): Promise<unknown>;
  /** POST /unsaved/save { id } */
  unsavedSave(id: string): Promise<unknown>;
  /** POST /unsaved/discard { id } */
  unsavedDiscard(id: string): Promise<unknown>;
  /** POST /retry-save: the Done screen's "Try again" after a failed save */
  retrySave(): Promise<unknown>;
  /** POST /post/testrail { run }: the recording just saved, to a TestRail run */
  postTestRail(body: Record<string, unknown>): Promise<unknown>;
  /** POST /post/rumo { recording? }: a recording (default: the one just saved) to Rumo */
  postRumo(body: Record<string, unknown>): Promise<unknown>;
}

const MAX_BODY_BYTES = 64 * 1024;
/** /request and /exchange carry bodies of up to 1 MB each (request and response): room for both, JSON-escaped. */
const MAX_EXCHANGE_BYTES = 6 * 1024 * 1024;

let server: http.Server | null = null;
let token = '';

export function remoteInfoPath(): string {
  return path.join(app.getPath('userData'), 'remote.json');
}

function authorized(request: http.IncomingMessage): boolean {
  const sent = Buffer.from(request.headers.authorization?.replace(/^Bearer /, '') ?? '');
  const expected = Buffer.from(token);
  return sent.length === expected.length && timingSafeEqual(sent, expected);
}

async function readBody(request: http.IncomingMessage, max = MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    length += (chunk as Buffer).length;
    if (length > max) throw new Error('Request body too large');
    chunks.push(chunk as Buffer);
  }
  if (!length) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The request body must be a JSON object');
  return parsed as Record<string, unknown>;
}

async function route(request: http.IncomingMessage, handlers: RemoteHandlers): Promise<[number, unknown]> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1');
  const key = `${request.method} ${url.pathname}`;
  const query = (name: string) => url.searchParams.get(name) ?? undefined;
  if (key === 'GET /status') return [200, await handlers.status()];
  if (key === 'GET /windows') return [200, await handlers.windows()];
  if (key === 'GET /tabs') return [200, await handlers.tabs()];
  // Room for `steps` text (up to 256 KB).
  if (key === 'POST /record') return [200, await handlers.record(await readBody(request, 512 * 1024))];
  if (key === 'POST /request') return [200, await handlers.request(await readBody(request, MAX_EXCHANGE_BYTES))];
  if (key === 'POST /exchange') return [200, await handlers.exchange(await readBody(request, MAX_EXCHANGE_BYTES))];
  if (key === 'POST /control') return [200, await handlers.control(String((await readBody(request)).action ?? ''))];
  if (key === 'POST /note') return [200, await handlers.note(String((await readBody(request)).text ?? ''))];
  if (key === 'GET /tutorial/schema') return [200, await handlers.tutorialSchema()];
  if (key === 'POST /tutorial/check') return [200, await handlers.tutorialCheck(await readBody(request))];
  if (key === 'POST /tutorial/render') return [200, await handlers.tutorialRender(await readBody(request))];
  if (key === 'GET /tutorial/status') return [200, await handlers.tutorialStatus(query('job'))];
  if (key === 'POST /tutorial/cancel') {
    const job = (await readBody(request)).job;
    return [200, await handlers.tutorialCancel(job ? String(job) : undefined)];
  }
  if (key === 'POST /frames') return [200, await handlers.frames(await readBody(request))];
  if (key === 'GET /recordings') {
    const limit = query('limit');
    return [200, await handlers.recordings(limit ? Number(limit) : undefined, query('filter'))];
  }
  if (key === 'POST /evidence') return [200, await handlers.evidence(await readBody(request))];
  if (key === 'GET /ping') return [200, await handlers.ping()];
  if (key === 'POST /show') return [200, await handlers.show()];
  if (key === 'POST /quit') return [200, await handlers.quit(await readBody(request))];
  if (key === 'POST /config') return [200, await handlers.config(await readBody(request))];
  if (key === 'POST /config/test') return [200, await handlers.configTest(await readBody(request))];
  if (key === 'GET /doctor') return [200, await handlers.doctor()];
  if (key === 'GET /unsaved') return [200, await handlers.unsaved()];
  if (key === 'POST /unsaved/save') return [200, await handlers.unsavedSave(String((await readBody(request)).id ?? ''))];
  if (key === 'POST /unsaved/discard') return [200, await handlers.unsavedDiscard(String((await readBody(request)).id ?? ''))];
  if (key === 'POST /retry-save') return [200, await handlers.retrySave()];
  if (key === 'POST /post/testrail') return [200, await handlers.postTestRail(await readBody(request))];
  if (key === 'POST /post/rumo') return [200, await handlers.postRumo(await readBody(request))];
  return [404, { ok: false, error: `Unknown request: ${key}` }];
}

/**
 * Removes a remote.json left by a Rasto that didn't quit cleanly; called at start, while this one holds the
 * single-instance lock, so no other Rasto of this user-data folder can be serving it.
 */
export async function removeStaleRemoteInfo(): Promise<void> {
  if (!server) await fs.rm(remoteInfoPath(), { force: true });
}

export async function startRemote(handlers: RemoteHandlers): Promise<void> {
  if (server) return;
  token = randomBytes(24).toString('hex');

  const created = http.createServer((request, response) => {
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(body));
    };
    // GET /hello?nonce=: proves this is the Rasto of remote.json without the client sending the token first (a
    // remote.json left by a crash could point at someone else's port): HMAC-SHA256(token, nonce), nothing else.
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (request.method === 'GET' && url.pathname === '/hello') {
      const nonce = url.searchParams.get('nonce') ?? '';
      if (!/^[0-9a-f]{32,128}$/.test(nonce)) {
        reply(400, { ok: false, error: 'nonce must be 32 to 128 hex characters' });
        return;
      }
      reply(200, { ok: true, proof: createHmac('sha256', token).update(nonce).digest('hex') });
      return;
    }
    if (!authorized(request)) {
      reply(401, { ok: false, error: 'Missing or wrong token' });
      return;
    }
    route(request, handlers)
      .then(([status, body]) => reply(status, body))
      .catch((error: Error) => reply(500, { ok: false, error: error.message }));
  });

  // Port 0: the OS picks a free one; only this machine can connect.
  await new Promise<void>((resolve, reject) => {
    created.once('error', reject);
    created.listen(0, '127.0.0.1', resolve);
  });
  server = created;
  await writeRemoteInfo();
}

async function writeRemoteInfo(): Promise<void> {
  if (!server) return;
  const { port } = server.address() as { port: number };
  await fs.writeFile(remoteInfoPath(), JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
  // The mode above only applies to a new file; a leftover one keeps its permissions otherwise.
  await fs.chmod(remoteInfoPath(), 0o600);
}

/** Serving, but remote.json is gone (removed by hand, or by an old client): writes it again. Safe to call any time. */
export async function ensureRemoteInfo(): Promise<void> {
  if (!server) return;
  try {
    const info = JSON.parse(await fs.readFile(remoteInfoPath(), 'utf-8')) as { token?: string; pid?: number };
    if (info.token === token && info.pid === process.pid) return;
  } catch {
    // missing or unreadable
  }
  await writeRemoteInfo();
}

export async function stopRemote(): Promise<void> {
  const closing = server;
  if (!closing) return;
  // Cleared first, so a start that comes while requests are still finishing creates a new server.
  server = null;
  token = '';
  await fs.rm(remoteInfoPath(), { force: true });
  await new Promise<void>((resolve) => closing.close(() => resolve()));
}
