/**
 * API recordings: the HTTP exchanges of a backend test, logged under the step that was current, with no video.
 *
 * Two ways in, one format: `/request` (rasto_request) performs a request from here and logs it, `/exchange`
 * (rasto_exchange, the pytest plugin) logs one made elsewhere. Both are checked here (http/https only, sizes, timeout),
 * redacted with the .har rules (har.ts) before anything is kept, and stored in memory until the recording is saved as
 * a .har next to its step log. The caller of `/request` gets the real response, not the redacted one.
 */
import { formatTime } from './output';
import { header, headerList, isSecretParam, REDACTED, redactBody, redactUrl } from './har';

/** Bodies kept up to this size, like the browser .har; the rest is cut with a note. */
export const STORED_BODY_MAX = 1024 * 1024;
/** What rasto_request hands back to the caller: enough to judge a response without flooding an agent's context. */
export const RETURNED_BODY_MAX = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const MAX_URL_LENGTH = 8 * 1024;
const MAX_HEADERS = 100;
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export interface Header {
  name: string;
  value: string;
}

/** One request and its response (or the error instead), as stored: redacted, bodies cut at STORED_BODY_MAX. */
export interface Exchange {
  startedAt: string;
  timeMs: number;
  request: { method: string; url: string; headers: Header[]; body?: string; bodyTruncated?: boolean };
  response: { status: number; statusText: string; headers: Header[]; body?: string; encoding?: 'base64'; bodyTruncated?: boolean; bodySize: number } | null;
  /** No response (connection refused, DNS, timeout…), or a response whose body did not finish. */
  error?: string;
  /** The statuses the caller expected (rasto_request `expect`): then failing means "not one of these". */
  expect?: number[];
}

/** Where an exchange was logged: its number in the recording, the case and step, and the time since the start. */
export interface ExchangePlace {
  index: number;
  atMs: number;
  case: string;
  step: string;
}

/** What the step log keeps of an exchange, under its step (the full one is in the .har, by `index`). */
export interface ExchangeSummary {
  index: number;
  atMs: number;
  method: string;
  url: string;
  status: number;
  timeMs: number;
  error?: string;
  expect?: number[];
}

/**
 * Whether a call failed: with `expect`, its status isn't one of those (a negative test expects a 404); without, an
 * HTTP 4xx / 5xx. No response, or a body that didn't finish, always fails.
 */
export function failedExchange(e: { status: number; error?: string; expect?: number[] }): boolean {
  if (e.status === 0 || e.error) return true;
  return e.expect?.length ? !e.expect.includes(e.status) : e.status >= 400;
}

export function summarize(exchange: Exchange, place: Pick<ExchangePlace, 'index' | 'atMs'>): ExchangeSummary {
  return {
    index: place.index,
    atMs: place.atMs,
    method: exchange.request.method,
    url: exchange.request.url,
    status: exchange.response?.status ?? 0,
    timeMs: exchange.timeMs,
    ...(exchange.error ? { error: exchange.error } : {}),
    ...(exchange.expect?.length ? { expect: exchange.expect } : {}),
  };
}

/** `expect`: a status or a list of them (at most 20), each 100-599. */
function expected(value: unknown): number[] | undefined {
  if (value === undefined || value === null) return undefined;
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || list.length > 20) throw new Error('expect must be a status or a list of 1 to 20 statuses');
  return list.map((v) => {
    const status = Number(v);
    if (typeof v === 'boolean' || !Number.isInteger(status) || status < 100 || status > 599) throw new Error('expect must hold HTTP statuses (100-599)');
    return status;
  });
}

// ---------------------------------------------------------------------------------------------------------------------
// Checking what callers send

function httpUrl(value: unknown, name: string, userinfo = true): string {
  const url = String(value ?? '');
  if (!url) throw new Error(`${name} is required`);
  if (url.length > MAX_URL_LENGTH) throw new Error(`${name} is longer than ${MAX_URL_LENGTH} characters`);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`${name} is not a valid URL: ${url.slice(0, 200)}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error(`${name} must be http or https, not ${parsed.protocol.replace(/:$/, '')}`);
  if (!userinfo && (parsed.username || parsed.password)) throw new Error(`${name} has a user and password in it: send them in an Authorization header instead (it is masked in what is stored)`);
  return url;
}

/** An exchange made elsewhere may use any HTTP method (PROPFIND, TRACE…): an RFC 7230 token. */
function anyMethod(value: unknown): string {
  const name = String(value ?? 'GET').toUpperCase();
  if (!/^[!#$%&'*+.^_`|~0-9A-Z-]{1,32}$/.test(name)) throw new Error('request.method must be an HTTP method (a token of up to 32 characters)');
  return name;
}

function method(value: unknown): string {
  const name = String(value ?? 'GET').toUpperCase();
  if (!METHODS.includes(name)) throw new Error(`method must be one of ${METHODS.join(', ')}`);
  return name;
}

/** Headers as { name: value } or [{ name, value }] / [[name, value]]; names are HTTP tokens, values one line. */
const REDACTION_HEADERS = new Set(['content-type', 'content-disposition', 'content-encoding', 'location', 'content-location', 'referer']);

/** Headers as checked; `lenient` (an exchange made elsewhere) keeps the first MAX_HEADERS instead of refusing. */
function headers(value: unknown, name: string, lenient = false): Header[] {
  if (value === undefined || value === null) return [];
  let list: Header[];
  if (Array.isArray(value)) {
    list = value.map((item, i) => {
      if (Array.isArray(item) && item.length === 2) return { name: String(item[0]), value: String(item[1]) };
      if (item && typeof item === 'object' && 'name' in item) return { name: String(item.name), value: String((item as Header).value ?? '') };
      throw new Error(`${name}[${i}] must be { name, value } or [name, value]`);
    });
  } else if (typeof value === 'object') {
    list = Object.entries(value as Record<string, unknown>).flatMap(([key, v]) => (Array.isArray(v) ? v : [v]).map((one) => ({ name: key, value: String(one) })));
  } else {
    throw new Error(`${name} must be an object of name: value`);
  }
  if (list.length > MAX_HEADERS) {
    if (!lenient) throw new Error(`${name}: at most ${MAX_HEADERS} headers`);
    const dropped = list.length - MAX_HEADERS;
    // The headers redaction reads (a body's type, a redirect) are always kept; the rest in order, up to the cap.
    const kept = new Set(list.filter((h) => REDACTION_HEADERS.has(h.name.toLowerCase())));
    for (const h of list) if (kept.size < MAX_HEADERS) kept.add(h);
    list = list.filter((h) => kept.has(h));
    list.push({ name: 'x-rasto-note', value: `${dropped} more headers not kept` });
  }
  for (const h of list) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(h.name)) throw new Error(`${name}: "${h.name.slice(0, 60)}" is not a valid header name`);
    if (/[\r\n\0]/.test(h.value)) throw new Error(`${name}: the value of ${h.name} has a line break`);
  }
  return list;
}

/** A body as stored: text cut at STORED_BODY_MAX (on a character boundary). */
function cut(text: string, max = STORED_BODY_MAX): { body: string; bodyTruncated?: true } {
  if (Buffer.byteLength(text) <= max) return { body: text };
  return { body: Buffer.from(text).subarray(0, max).toString('utf-8').replace(/�$/, ''), bodyTruncated: true };
}

export interface RequestInput {
  method: string;
  url: string;
  headers: Header[];
  body?: string;
  timeoutMs: number;
  expect?: number[];
}

/** rasto_request's input: method, url, headers?, body? (text) or json?, timeoutMs? (default 30 s, at most 120 s). */
export function checkRequest(input: Record<string, unknown>): RequestInput {
  const url = httpUrl(input.url, 'url', false);
  const verb = method(input.method);
  const list = headers(input.headers, 'headers');
  if (input.body !== undefined && input.json !== undefined) throw new Error('give body (text) or json, not both');
  let body: string | undefined;
  if (input.body !== undefined && input.body !== null) {
    if (typeof input.body !== 'string') throw new Error('body must be a string (use json for a JSON value)');
    body = input.body;
  } else if (input.json !== undefined) {
    body = JSON.stringify(input.json);
    if (!header(Object.fromEntries(list.map((h) => [h.name, h.value])), 'content-type')) list.push({ name: 'Content-Type', value: 'application/json' });
  }
  if (body !== undefined && Buffer.byteLength(body) > STORED_BODY_MAX) throw new Error('the request body is larger than 1 MB');
  if (body !== undefined && (verb === 'GET' || verb === 'HEAD')) throw new Error(`a ${verb} request has no body`);
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (input.timeoutMs !== undefined && input.timeoutMs !== null) {
    timeoutMs = Number(input.timeoutMs);
    if (typeof input.timeoutMs === 'boolean' || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
      throw new Error(`timeoutMs must be a number from 1 to ${MAX_TIMEOUT_MS}`);
    }
  }
  return { method: verb, url, headers: list, body, timeoutMs: Math.round(timeoutMs), expect: expected(input.expect) };
}

/** rasto_exchange's input: one exchange made elsewhere (the pytest plugin), as it was, bodies as text. */
export function checkExchange(input: Record<string, unknown>): Exchange {
  const request = input.request as Record<string, unknown> | undefined;
  if (!request || typeof request !== 'object') throw new Error('request { method, url, headers?, body? } is required');
  const response = input.response as Record<string, unknown> | undefined | null;
  const error = input.error === undefined || input.error === null || input.error === '' ? undefined : String(input.error);
  if (!response && !error) throw new Error('give response { status, headers?, body? }, or error when there was none');
  const text = (value: unknown, name: string) => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw new Error(`${name} must be a string`);
    return value;
  };
  const requestBody = text(request.body, 'request.body');
  const expect = expected(input.expect);
  let stored: Exchange['response'] = null;
  if (response) {
    if (typeof response !== 'object') throw new Error('response must be { status, headers?, body? }');
    const status = Number(response.status);
    if (!Number.isInteger(status) || status < 100 || status > 999) throw new Error('response.status must be an HTTP status (100-999)');
    const body = text(response.body, 'response.body');
    stored = {
      status,
      statusText: String(response.statusText ?? response.reason ?? '').slice(0, 200),
      headers: headers(response.headers, 'response.headers', true),
      // Cut after redaction (redactExchange): a cut JSON body would no longer parse.
      ...(body !== undefined ? { body } : {}),
      bodySize: body !== undefined ? Buffer.byteLength(body) : 0,
    };
  }
  const started = input.startedAt ? new Date(String(input.startedAt)) : new Date();
  if (isNaN(started.getTime())) throw new Error('startedAt must be an ISO date and time');
  const timeMs = input.timeMs === undefined || input.timeMs === null ? 0 : Number(input.timeMs);
  if (!Number.isFinite(timeMs) || timeMs < 0) throw new Error('timeMs must be a number of milliseconds');
  return {
    startedAt: started.toISOString(),
    timeMs: Math.round(timeMs),
    request: {
      method: anyMethod(request.method),
      url: httpUrl(request.url, 'request.url'),
      headers: headers(request.headers, 'request.headers', true),
      ...(requestBody !== undefined ? { body: requestBody } : {}),
    },
    response: stored,
    ...(error ? { error } : {}),
    ...(expect ? { expect } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Performing a request (rasto_request)

const TEXT_TYPES = /^text\/|json|xml|javascript|x-www-form-urlencoded|graphql|yaml|csv|jwt/i;

/** Reads at most `max` bytes of a body (the rest is dropped, the stream cancelled), with its full size when known. */
async function readCapped(body: ReadableStream<Uint8Array> | null, max: number, signal?: AbortSignal): Promise<{ data: Buffer; truncated: boolean; size: number; error?: unknown }> {
  if (!body) return { data: Buffer.alloc(0), truncated: false, size: 0 };
  const reader = body.getReader();
  // A read waits for the server: the signal ends the wait itself, whether or not the stream notices.
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(signal?.reason ?? new DOMException('aborted', 'AbortError'));
    if (signal?.aborted) fail();
    signal?.addEventListener('abort', fail, { once: true });
  });
  aborted.catch(() => undefined);
  const chunks: Buffer[] = [];
  let size = 0;
  let truncated = false;
  for (;;) {
    let next: ReadableStreamReadResult<Uint8Array>;
    try {
      next = await (signal ? Promise.race([reader.read(), aborted]) : reader.read());
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      // Timed out or aborted while the body came: what arrived is kept, with why it stopped.
      return { data: Buffer.concat(chunks), truncated: true, size, error };
    }
    const { done, value } = next;
    if (done) break;
    size += value.length;
    if (size > max) {
      chunks.push(Buffer.from(value.subarray(0, value.length - (size - max))));
      truncated = true;
      await reader.cancel().catch(() => undefined);
      break;
    }
    chunks.push(Buffer.from(value));
  }
  return { data: Buffer.concat(chunks), truncated, size };
}

/** Why a request got no response, in a line: "connect ECONNREFUSED 127.0.0.1:9", "timed out after 30000 ms"… */
function networkError(error: unknown, timeoutMs: number, abort?: AbortSignal): string {
  const e = error as Error & { cause?: Error & { code?: string } };
  if (abort?.aborted) return 'stopped: the API recording ended while this request was running';
  if (e.name === 'TimeoutError' || e.name === 'AbortError') return `timed out after ${timeoutMs} ms`;
  // fetch refuses the ports browsers block (9, 25, 6000…), before connecting.
  if (e.cause?.message === 'bad port') return 'bad port: fetch refuses this port (one browsers block, like 9, 25 or 6000)';
  const cause = e.cause;
  if (cause?.message) return cause.code && !cause.message.includes(cause.code) ? `${cause.code}: ${cause.message}` : cause.message;
  return e.message || 'the request failed';
}

/** What rasto_request answers: the real response (not redacted), the body cut at RETURNED_BODY_MAX. */
export interface RequestAnswer {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
  bodyEncoding?: 'base64';
  truncated: boolean;
  bodySize: number;
  timeMs: number;
  error?: string;
}

/**
 * Performs the request from Rasto's main process (like curl: redirects are returned, not followed) and returns both the
 * exchange to store (not yet redacted) and the answer for the caller.
 */
export async function perform(input: RequestInput, abort?: AbortSignal): Promise<{ exchange: Exchange; answer: RequestAnswer }> {
  const startedAt = new Date();
  const started = performance.now();
  const expect = input.expect?.length ? { expect: input.expect } : {};
  // One controller for the timeout and the recording's stop, with a plain timer (a signal made by AbortSignal.any or
  // AbortSignal.timeout can be collected mid-request in Electron, and then never fires).
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(new DOMException(`timed out after ${input.timeoutMs} ms`, 'TimeoutError')), input.timeoutMs);
  const stop = () => control.abort(new DOMException('stopped', 'AbortError'));
  if (abort?.aborted) stop();
  abort?.addEventListener('abort', stop, { once: true });
  const signal = control.signal;
  const requestPart: Exchange['request'] = { method: input.method, url: input.url, headers: input.headers, ...(input.body !== undefined ? { body: input.body } : {}) };
  const sent = new Headers();
  for (const h of input.headers) sent.append(h.name, h.value);
  try {
    const response = await fetch(input.url, {
      method: input.method,
      headers: sent,
      body: input.body,
      redirect: 'manual',
      signal,
    });
    const { data, truncated, size: read, error: bodyError } = await readCapped(response.body, STORED_BODY_MAX, signal);
    // The full size when the server said it (a body cut at 1 MB, or one that didn't finish), else what was read.
    const length = Number(response.headers.get('content-length'));
    const size = truncated && Number.isFinite(length) && length > read ? length : read;
    const unfinished = bodyError ? { error: `the body did not finish: ${networkError(bodyError, input.timeoutMs, abort)}` } : {};
    const timeMs = Math.round(performance.now() - started);
    const list: Header[] = [];
    response.headers.forEach((value, name) => {
      if (name !== 'set-cookie') list.push({ name, value });
    });
    for (const cookie of response.headers.getSetCookie()) list.push({ name: 'set-cookie', value: cookie });
    const type = response.headers.get('content-type') ?? '';
    const text = TEXT_TYPES.test(type) || (!type && !data.includes(0));
    const body = text ? data.toString('utf-8') : data.toString('base64');
    const exchange: Exchange = {
      startedAt: startedAt.toISOString(),
      timeMs,
      request: requestPart,
      response: { status: response.status, statusText: response.statusText, headers: list, body, ...(text ? {} : { encoding: 'base64' as const }), ...(truncated ? { bodyTruncated: true } : {}), bodySize: size },
      ...unfinished,
      ...expect,
    };
    const returned = text ? cut(body, RETURNED_BODY_MAX) : { body: data.subarray(0, RETURNED_BODY_MAX).toString('base64'), bodyTruncated: data.length > RETURNED_BODY_MAX || undefined };
    const answer: RequestAnswer = {
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(list.map((h) => [h.name, h.value])),
      body: returned.body,
      ...(text ? {} : { bodyEncoding: 'base64' as const }),
      truncated: !!returned.bodyTruncated || truncated,
      bodySize: size,
      timeMs,
      ...unfinished,
    };
    // Repeated headers (Set-Cookie) are joined for the caller, as fetch does for the others.
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 1) answer.headers['set-cookie'] = cookies.join('\n');
    return { exchange, answer };
  } catch (error) {
    const timeMs = Math.round(performance.now() - started);
    const message = networkError(error, input.timeoutMs, abort);
    return {
      exchange: { startedAt: startedAt.toISOString(), timeMs, request: requestPart, response: null, error: message, ...expect },
      answer: { status: 0, statusText: '', headers: {}, body: '', truncated: false, bodySize: 0, timeMs, error: message },
    };
  } finally {
    clearTimeout(timer);
    abort?.removeEventListener('abort', stop);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Redaction and the .har

function redactHeaders(list: Header[], keepSecrets: boolean): Header[] {
  return list.flatMap((h) => headerList({ [h.name]: h.value }, keepSecrets));
}

const MAX_ERROR_LENGTH = 1000;

/**
 * An error message as it may be stored: client libraries quote the URL in it ("Max retries exceeded with url:
 * /x?token=abc"), so every URL gets the .har rules, and so does any query-like `name=value` whose name looks secret.
 * Cut at MAX_ERROR_LENGTH.
 */
export function redactErrorText(text: string, keepSecrets: boolean): string {
  if (keepSecrets) return text.slice(0, MAX_ERROR_LENGTH);
  // Redacted on a longer start than is kept, so a URL cut by the cap is still masked as a whole; then capped.
  return text
    .slice(0, MAX_ERROR_LENGTH * 4)
    .replace(/https?:\/\/[^\s'"<>)\]]+/gi, (url) => redactUrl(url))
    // Credentials quoted as a header: "Authorization: Bearer abc", "x-api-key=abc".
    .replace(/\b([\w-]*(?:authoriz|token|secret|session|cookie|api-?key)[\w-]*)(\s*[:=]\s*)(?:(?:bearer|basic|token)\s+)?[^\s'",;&#)\]}]+/gi, (_, name: string, sep: string) => `${name}${sep}${REDACTED}`)
    // Any name=value whose name looks secret: after ? & ; # or on its own ("password=hunter2").
    .replace(/(^|[\s?&;#,('"])([\w.-]{1,64})=([^&;\s'"<>#)\]]*)/g, (whole, sep: string, name: string) => (isSecretParam(name) ? `${sep}${name}=${REDACTED}` : whole))
    .slice(0, MAX_ERROR_LENGTH);
}

const typeOf = (list: Header[]) => list.find((h) => h.name.toLowerCase() === 'content-type')?.value ?? '';

/**
 * The exchange as it may be stored: the .har rules (credential headers, user and password in URLs, secret-looking
 * names in URLs, bodies and error text), then bodies cut at STORED_BODY_MAX (after, so JSON still parses when masked).
 */
export function redactExchange(exchange: Exchange, keepSecrets: boolean): Exchange {
  const { request, response } = exchange;
  const body = (text: string, type: string, before?: boolean) => {
    const kept = cut(keepSecrets ? text : redactBody(text, type));
    return { body: kept.body, ...(kept.bodyTruncated || before ? { bodyTruncated: true } : {}) };
  };
  return {
    ...exchange,
    ...(exchange.error !== undefined ? { error: redactErrorText(exchange.error, keepSecrets) } : {}),
    request: {
      ...request,
      url: keepSecrets ? request.url : redactUrl(request.url),
      headers: redactHeaders(request.headers, keepSecrets),
      ...(request.body !== undefined ? body(request.body, typeOf(request.headers), request.bodyTruncated) : {}),
    },
    response: response
      ? {
          ...response,
          headers: redactHeaders(response.headers, keepSecrets),
          ...(response.body !== undefined && !response.encoding ? body(response.body, typeOf(response.headers), response.bodyTruncated) : {}),
        }
      : null,
  };
}

/** A HAR 1.2 file of the recording's exchanges, in order; each says its index, case, step and time since the start. */
export function buildApiHar(stored: { exchange: Exchange; place: ExchangePlace }[], version: string): { har: unknown; summary: { requests: number; failed: number } } {
  const entries = [...stored].sort((a, b) => a.place.index - b.place.index).map(({ exchange: e, place }) => {
    const url = (() => {
      try {
        return new URL(e.request.url);
      } catch {
        return null;
      }
    })();
    return {
      startedDateTime: e.startedAt,
      time: e.timeMs,
      request: {
        method: e.request.method,
        url: e.request.url,
        httpVersion: 'HTTP/1.1',
        cookies: [],
        headers: e.request.headers,
        queryString: url ? [...url.searchParams].map(([name, value]) => ({ name, value })) : [],
        ...(e.request.body !== undefined ? { postData: { mimeType: typeOf(e.request.headers), text: e.request.body } } : {}),
        headersSize: -1,
        bodySize: e.request.body !== undefined ? Buffer.byteLength(e.request.body) : 0,
        ...(e.request.bodyTruncated ? { _truncated: true } : {}),
      },
      response: {
        status: e.response?.status ?? 0,
        statusText: e.response?.statusText ?? '',
        httpVersion: e.response ? 'HTTP/1.1' : '',
        cookies: [],
        headers: e.response?.headers ?? [],
        content: {
          size: e.response?.bodySize ?? 0,
          mimeType: (e.response && typeOf(e.response.headers)) || 'x-unknown',
          ...(e.response?.body !== undefined ? { text: e.response.body, ...(e.response.encoding ? { encoding: e.response.encoding } : {}) } : {}),
          ...(e.response?.bodyTruncated ? { _truncated: true } : {}),
        },
        redirectURL: e.response?.headers.find((h) => h.name.toLowerCase() === 'location')?.value ?? '',
        headersSize: -1,
        bodySize: e.response?.bodySize ?? -1,
        ...(e.error ? { _error: e.error } : {}),
      },
      cache: {},
      timings: { send: 0, wait: e.timeMs, receive: 0 },
      _index: place.index,
      ...(e.expect?.length ? { _expect: e.expect } : {}),
      _videoTime: formatTime(place.atMs),
      _case: place.case,
      _step: place.step,
    };
  });
  const failed = stored.filter(({ exchange }) => failedExchange({ status: exchange.response?.status ?? 0, error: exchange.error, expect: exchange.expect })).length;
  return { har: { log: { version: '1.2', creator: { name: 'Rasto', version }, pages: [], entries } }, summary: { requests: entries.length, failed } };
}
