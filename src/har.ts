/**
 * Turns the requests capture.ts collected into a HAR 1.2 file (opens in Chrome / Firefox DevTools and HAR viewers).
 * Only what happened while recording is kept. Each entry also says where it is in the video: `_videoTime`, `_case`,
 * `_step` (and `_paused` when it happened while paused, so it isn't in the video).
 *
 * Unless ⚙ Settings → "Keep secrets" is on, secrets are replaced with REDACTED: credential headers (Cookie,
 * Set-Cookie, Authorization, and any header whose name has authorization, token, secret, session, cookie or api-key in
 * it), the user and password of a URL, and, in URL queries and `#k=v` fragments, form and multipart bodies and JSON
 * bodies, any value (or array of values) whose name looks like a password, token, secret, API key or session. A JSON
 * body that doesn't parse (cut short, say) is masked by a scanner rather than kept as it is; a JWT body is masked whole.
 */
import type { RawRequest } from './capture';
import { formatTime, LoggedCase } from './output';

/** Where the recording was at a moment of wall-clock time: sent by the renderer at start, each pause and each resume. */
export interface TimelineMark {
  /** Epoch ms. */
  wall: number;
  /** Video time at that moment. */
  atMs: number;
  /** The recording was paused from this mark on. */
  paused?: boolean;
}

export const REDACTED = 'REDACTED';

const SECRET_HEADERS = new Set([
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-api-key', 'api-key', 'x-auth-token', 'x-csrf-token', 'x-xsrf-token',
]);

/** "access_token", "X-Session-Id", "newPassword", "client_secret", "access_key", "key", "sig", … */
export function isSecretName(name: string): boolean {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /password|passwd|secret|token|apikey|accesskey|privatekey|secretkey|credential|cardnumber|ccnum|cvv|cvc|iban/.test(key)
    || /(pwd|auth|session|sessionid|sid|otp|signature|ssn)$/.test(key)
    || /^(key|sig)$/.test(key);
}

/**
 * In a query string or a form body also an OAuth authorization `code`. Not in JSON or headers, where "code" is
 * usually an error code worth keeping.
 */
export function isSecretParam(name: string): boolean {
  return isSecretName(name) || name.toLowerCase() === 'code';
}

/** Masks the secret-named pairs of a `k=v&…` text (a query, a fragment, a form body); null when nothing changed. */
function redactPairs(text: string): string | null {
  const params = new URLSearchParams(text);
  let changed = false;
  for (const name of [...new Set(params.keys())]) {
    if (!isSecretParam(name)) continue;
    params.set(name, REDACTED);
    changed = true;
  }
  return changed ? params.toString() : null;
}

/** Absolute or relative (a redirect's Location often is). The query, a `#k=v&…` fragment (OAuth) and user:password. */
export function redactUrl(url: string): string {
  try {
    const relative = !/^[a-z][a-z0-9+.-]*:/i.test(url);
    const parsed = new URL(url, 'http://relative.invalid');
    let changed = false;
    if (parsed.username || parsed.password) {
      parsed.username = REDACTED;
      parsed.password = parsed.password ? REDACTED : '';
      changed = true;
    }
    for (const name of [...new Set(parsed.searchParams.keys())]) {
      if (!isSecretParam(name)) continue;
      parsed.searchParams.set(name, REDACTED);
      changed = true;
    }
    if (parsed.hash.includes('=')) {
      const hash = redactPairs(parsed.hash.slice(1));
      if (hash !== null) {
        parsed.hash = hash;
        changed = true;
      }
    }
    if (!changed) return url;
    return relative ? `${parsed.pathname}${parsed.search}${parsed.hash}` : parsed.toString();
  } catch {
    return url;
  }
}

/** Headers whose value is a URL that can carry secrets in its query. */
const URL_HEADERS = new Set(['location', 'referer', 'content-location']);

/** Every primitive in it masked, objects inside it redacted by their own names: the value of a secret-named key. */
function maskAll(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskAll);
  if (value && typeof value === 'object') return redactJson(value);
  return REDACTED;
}

function redactJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, isSecretName(key) ? maskAll(inner) : redactJson(inner)]),
    );
  }
  return value;
}

/**
 * A body whose type says nothing (none, text/plain, octet-stream…): never stored raw on a guess. A multipart body (by
 * its first line), a form, JSON, else the JSON scanner over it ("password": "x" in any text).
 */
function redactUnknown(text: string, depth = 0): string {
  if (/^--[^\r\n]{1,200}\r?\n[\s\S]*content-disposition/i.test(text.slice(0, 4096))) return redactMultipart(text, '', depth);
  if (FORM_LIKE.test(text.trim())) return redactPairs(text) ?? text;
  if (/^\s*[[{]/.test(text)) return redactBody(text, 'application/json', depth);
  return redactJsonText(text);
}

/** A body sent as text/plain (or untyped) that is really a form: `a=1&password=x`. */
const FORM_LIKE = /^[\w.%[\]~-]+=[^&\s]*(?:&[\w.%[\]~-]+=[^&\s]*)*$/;

/**
 * The `name` of a multipart part, from its Content-Disposition: parameters split on `;` outside quotes, the one named
 * exactly `name` (quoted or not) or `name*` (RFC 5987, `utf-8''pass%77ord`); every one found. Null when it can't be
 * told for sure: no Content-Disposition, more than one, an unclosed quote, a bad `name*`, or no name at all.
 */
function partNames(head: string): string[] | null {
  const lines = [...head.matchAll(/^content-disposition:(.*)$/gim)];
  if (lines.length !== 1) return null;
  const line = lines[0][1];
  const params: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted && ch === '\\') {
      current += line.slice(i, i + 2);
      i += 1;
    } else if (ch === '"') {
      quoted = !quoted;
      current += ch;
    } else if (ch === ';' && !quoted) {
      params.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (quoted) return null;
  params.push(current);
  const names: string[] = [];
  for (const param of params.slice(1)) {
    const eq = param.indexOf('=');
    if (eq < 0) continue;
    const key = param.slice(0, eq).trim().toLowerCase();
    let value = param.slice(eq + 1).trim();
    if (key === 'name') {
      if (value.startsWith('"')) value = value.slice(1, -1).replace(/\\(.)/g, '$1');
      names.push(value);
    } else if (key === 'name*') {
      const encoded = /^[^']*'[^']*'(.*)$/.exec(value)?.[1];
      if (encoded === undefined) return null;
      try {
        names.push(decodeURIComponent(encoded));
      } catch {
        return null;
      }
    }
  }
  return names.length ? names : null;
}

/**
 * multipart/*: the parts named like a secret are masked, and so is a form-data part whose name can't be told for sure
 * or any part without a blank line after its headers (fail closed). Other text parts are redacted by their own
 * Content-Type (a JSON part's password, a form part's token); binary parts (files) are kept as their size only. The
 * boundary comes from the type, or from the body's first line when the type is missing. Without one, the text goes to
 * the other rules (redactUnknown).
 */
function redactMultipart(text: string, mimeType: string, depth: number): string {
  // Parts nest (a multipart part inside a multipart body): past a few levels the whole thing is masked, so a crafted
  // body can't recurse without end.
  if (depth >= MAX_MULTIPART_DEPTH) return REDACTED;
  const formData = !/^\s*multipart\/(?!form-data)/i.test(mimeType);
  const boundary = /boundary=(?:"([^"]+)"|([^\s;]+))/i.exec(mimeType)?.slice(1).find(Boolean) ?? /^--([^\r\n]{1,200})\r?\n/.exec(text)?.[1];
  if (!boundary || !text.includes(`--${boundary}`)) return redactUnknown(text, depth);
  const parts = text.split(`--${boundary}`);
  return parts.map((part, i) => {
    if (i === 0 || part.startsWith('--')) return part;
    const split = part.indexOf('\r\n\r\n') >= 0 ? part.indexOf('\r\n\r\n') + 4 : part.indexOf('\n\n') >= 0 ? part.indexOf('\n\n') + 2 : -1;
    if (split < 0) return `${REDACTED}${part.endsWith('\r\n') ? '\r\n' : part.endsWith('\n') ? '\n' : ''}`;
    const head = part.slice(0, split);
    const end = part.endsWith('\r\n') ? part.length - 2 : part.endsWith('\n') ? part.length - 1 : part.length;
    const content = part.slice(split, end);
    const names = partNames(head);
    // A form-data part must have a name we can read; in multipart/related or mixed a part without Content-Disposition
    // is normal and goes by its type. Each full name is checked, and the words of one with spaces in it too.
    const unnamedOk = !formData && !/^content-disposition:/im.test(head);
    if ((names === null && !unnamedOk) || names?.some((name) => isSecretParam(name) || name.split(/\s+/).some(isSecretParam))) return `${head}${REDACTED}${part.slice(end)}`;
    if (/[\0\uFFFD]/.test(content)) return `${head}[binary, ${Buffer.byteLength(content)} bytes]${part.slice(end)}`;
    const partType = /^content-type:(.*)$/im.exec(head)?.[1].trim() ?? '';
    return `${head}${redactBody(content, partType, depth + 1)}${part.slice(end)}`;
  }).join(`--${boundary}`);
}

/**
 * Redacts a text body by its type: form fields (also an untyped or text/plain body shaped like a form), multipart
 * parts and JSON values with secret names; a JWT body whole. Other text is kept as is.
 */
export function redactBody(text: string, mimeType: string, depth = 0): string {
  if (/jwt/i.test(mimeType)) return REDACTED;
  if (/multipart\//i.test(mimeType)) return redactMultipart(text, mimeType, depth);
  if (/x-www-form-urlencoded/i.test(mimeType)) return redactPairs(text) ?? text;
  if (!mimeType.trim() || /^(text\/plain|application\/octet-stream|binary\/octet-stream)/i.test(mimeType)) return redactUnknown(text, depth);
  if (/json/i.test(mimeType) || /^\s*[[{]/.test(text)) {
    try {
      const parsed = JSON.parse(text) as unknown;
      const masked = JSON.stringify(redactJson(parsed));
      // Nothing masked: keep the text byte for byte (spacing, key order, number formats). The raw text must also be
      // clean to the scanner: JSON.parse keeps only the last of duplicate keys, so {"password":"x","password":null}
      // parses clean while the text still holds the secret.
      return masked === JSON.stringify(parsed) && redactJsonText(text) === text ? text : masked;
    } catch {
      return redactJsonText(text);
    }
  }
  return text;
}

/** How deep multipart parts may nest before the part is masked whole. */
const MAX_MULTIPART_DEPTH = 4;

/** A key as JSON spells it, `\uXXXX` escapes decoded (so "password" is seen as "password"). */
function decodeKey(raw: string): string {
  if (!raw.includes('\\')) return raw;
  return raw.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

const OBJECT = 0;
const ARRAY = 1;
/** An array under a secret-named key: everything in it is masked (objects inside it by their own names). */
const MASKED_ARRAY = 2;

/**
 * JSON that doesn't parse (cut short, or not quite JSON): every value under a key whose name looks secret is replaced
 * (a string, a bare value, or each element of an array), so a broken body never goes out as it was. One pass over the
 * text, tracking strings, escapes and nesting, so a hostile body (unclosed quotes, endless escapes) stays linear. A
 * secret-named object is not masked whole: its own secret-named keys are.
 */
export function redactJsonText(text: string): string {
  const n = text.length;
  let out = '';
  let flushed = 0;
  let key: string | null = null;
  let mask = false;
  const stack: number[] = [];
  let i = 0;
  const masking = () => mask || stack[stack.length - 1] === MASKED_ARRAY;
  while (i < n) {
    const ch = text.charCodeAt(i);
    if (ch === 34 /* " */) {
      let j = i + 1;
      while (j < n) {
        const c = text.charCodeAt(j);
        if (c === 92 /* \ */) j += 2;
        else if (c === 34) break;
        else j += 1;
      }
      const close = Math.min(n, j + 1);
      if (masking()) {
        out += `${text.slice(flushed, i)}"${REDACTED}"`;
        flushed = close;
        mask = false;
        key = null;
      } else {
        // A name is short; only its start is needed to tell (and a huge string costs nothing more).
        key = decodeKey(text.slice(i + 1, Math.min(j, i + 1 + 256)));
      }
      i = close;
      continue;
    }
    if (ch === 58 /* : */) {
      mask = key !== null && isSecretName(key);
      key = null;
      i += 1;
      continue;
    }
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i += 1;
      continue;
    }
    if (ch === 123 /* { */ || ch === 91 /* [ */) {
      stack.push(ch === 123 ? OBJECT : masking() ? MASKED_ARRAY : ARRAY);
      mask = false;
      key = null;
      i += 1;
      continue;
    }
    if (ch === 125 /* } */ || ch === 93 /* ] */ || ch === 44 /* , */) {
      if (ch !== 44) stack.pop();
      mask = false;
      key = null;
      i += 1;
      continue;
    }
    if (masking()) {
      let j = i;
      while (j < n && !',{}[] \t\n\r'.includes(text[j])) j += 1;
      out += `${text.slice(flushed, i)}"${REDACTED}"`;
      flushed = j;
      mask = false;
      i = j;
      continue;
    }
    key = null;
    i += 1;
  }
  return out + text.slice(flushed);
}

/** A header that carries a credential: the fixed set, a secret-looking name, or a name with one of these words in it. */
export function isSecretHeader(name: string): boolean {
  const key = name.toLowerCase();
  return SECRET_HEADERS.has(key) || isSecretName(key) || /authoriz|token|secret|session|cookie|api-?key/.test(key);
}

export function headerList(headers: Record<string, string>, keepSecrets: boolean): { name: string; value: string }[] {
  // The browser joins repeated headers (Set-Cookie) with newlines.
  return Object.entries(headers).flatMap(([name, value]) =>
    String(value).split('\n').map((line) => {
      const key = name.toLowerCase();
      if (keepSecrets) return { name, value: line };
      if (isSecretHeader(key)) return { name, value: REDACTED };
      return { name, value: URL_HEADERS.has(key) ? redactUrl(line) : line };
    }),
  );
}

export function header(headers: Record<string, string>, name: string): string | undefined {
  return Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
}

function httpVersion(protocol?: string): string {
  if (!protocol) return '';
  if (protocol === 'h2') return 'HTTP/2';
  if (protocol === 'h3' || protocol.startsWith('h3-')) return 'HTTP/3';
  return protocol.toUpperCase();
}

/** HAR timings (ms; -1 for a phase that didn't happen), from the browser's ResourceTiming when it has one. */
function timings(r: RawRequest): Record<string, number> {
  const ms = (seconds?: number) => (seconds === undefined ? undefined : seconds * 1000);
  const start = ms(r.startTs)!;
  const responseAt = ms(r.responseTs);
  const end = ms(r.finishedTs) ?? responseAt ?? start;
  const t = r.response?.timing;
  if (!t || t.requestTime === undefined) {
    const wait = Math.max(0, (responseAt ?? end) - start);
    return { blocked: -1, dns: -1, connect: -1, ssl: -1, send: 0, wait, receive: Math.max(0, end - (responseAt ?? end)) };
  }
  const base = t.requestTime * 1000;
  const phase = (from: number, to: number) => (from >= 0 && to >= 0 ? Math.max(0, to - from) : -1);
  const firstActivity = [t.dnsStart, t.connectStart, t.sendStart].find((v) => v >= 0) ?? 0;
  return {
    blocked: Math.max(0, base - start + firstActivity),
    dns: phase(t.dnsStart, t.dnsEnd),
    connect: phase(t.connectStart, t.connectEnd),
    ssl: phase(t.sslStart, t.sslEnd),
    send: Math.max(0, t.sendEnd - t.sendStart),
    wait: Math.max(0, t.receiveHeadersEnd - t.sendEnd),
    receive: Math.max(0, end - (base + t.receiveHeadersEnd)),
  };
}

/** Video time of a wall-clock moment, or null before the recording started. */
export function videoTime(marks: TimelineMark[], durationMs: number, wallMs: number): { atMs: number; paused: boolean } | null {
  const mark = [...marks].reverse().find((m) => m.wall <= wallMs);
  if (!mark) return null;
  if (mark.paused) return { atMs: mark.atMs, paused: true };
  return { atMs: Math.min(durationMs, mark.atMs + wallMs - mark.wall), paused: false };
}

/** The case and step on screen at a video time: the last step shown at or before it. */
function stepAt(cases: LoggedCase[], atMs: number): { caseId: string; step: string } | null {
  let found: { caseId: string; step: string } | null = null;
  for (const c of cases) {
    for (const s of c.steps) {
      if (s.atMs > atMs) return found;
      found = { caseId: c.row ? `${c.id} · ${c.row}` : c.id, step: `${s.section} ${s.position}/${s.total}: ${`${s.keyword} ${s.text}`.trim()}` };
    }
  }
  return found;
}

export interface HarSummary {
  requests: number;
  /** HTTP 4xx / 5xx, or no response (network error, blocked). Canceled requests don't count. */
  failed: number;
}

export function buildHar(
  raw: RawRequest[],
  marks: TimelineMark[],
  meta: { durationMs: number; cases: LoggedCase[] },
  keepSecrets: boolean,
  version: string,
): { har: unknown; summary: HarSummary } {
  const summary: HarSummary = { requests: 0, failed: 0 };
  const entries = raw.flatMap((r) => {
    const at = videoTime(marks, meta.durationMs, r.wallMs);
    if (!at) return [];
    summary.requests += 1;
    const response = r.response;
    if ((response && response.status >= 400) || (!response && r.failed !== 'canceled')) summary.failed += 1;

    const clean = (url: string) => (keepSecrets ? url : redactUrl(url));
    const url = clean(r.request.url);
    const requestHeaders = r.wireRequestHeaders ?? r.request.headers;
    const requestType = header(requestHeaders, 'content-type') ?? '';
    const postData = r.request.postData;
    const responseHeaders = r.wireResponseHeaders ?? response?.headers ?? {};
    const time = timings(r);
    const cookieHeader = header(requestHeaders, 'cookie');
    const location = header(responseHeaders, 'location');
    const step = stepAt(meta.cases, at.atMs);

    return [{
      startedDateTime: new Date(r.wallMs).toISOString(),
      time: Object.entries(time).filter(([name, v]) => name !== 'ssl' && v > 0).reduce((sum, [, v]) => sum + v, 0),
      request: {
        method: r.request.method,
        url,
        httpVersion: httpVersion(response?.protocol),
        cookies: keepSecrets && cookieHeader
          ? cookieHeader.split(/;\s*/).filter(Boolean).map((pair) => ({ name: pair.split('=')[0], value: pair.slice(pair.indexOf('=') + 1) }))
          : [],
        headers: headerList(requestHeaders, keepSecrets),
        queryString: [...new URL(url, 'http://x').searchParams].map(([name, value]) => ({ name, value })),
        ...(postData !== undefined
          ? { postData: { mimeType: requestType, text: keepSecrets ? postData : redactBody(postData, requestType) } }
          : {}),
        headersSize: -1,
        bodySize: postData !== undefined ? Buffer.byteLength(postData) : 0,
      },
      response: {
        status: response?.status ?? 0,
        statusText: response?.statusText ?? '',
        httpVersion: httpVersion(response?.protocol),
        cookies: [],
        headers: headerList(responseHeaders, keepSecrets),
        content: {
          size: r.body ? (r.body.base64 ? Buffer.from(r.body.text, 'base64').length : Buffer.byteLength(r.body.text)) : r.encodedLength ?? 0,
          mimeType: response?.mimeType || 'x-unknown',
          ...(r.body
            ? r.body.base64
              ? { text: r.body.text, encoding: 'base64' }
              : { text: keepSecrets ? r.body.text : redactBody(r.body.text, response?.mimeType ?? '') }
            : {}),
        },
        redirectURL: location ? clean(location) : '',
        headersSize: -1,
        bodySize: r.encodedLength ?? -1,
        ...(r.failed ? { _error: r.failed } : {}),
      },
      cache: {},
      timings: time,
      ...(response?.remoteIPAddress ? { serverIPAddress: response.remoteIPAddress } : {}),
      ...(response?.fromCache ? { _fromCache: true } : {}),
      _resourceType: r.resourceType?.toLowerCase(),
      _videoTime: formatTime(at.atMs),
      ...(step ? { _case: step.caseId, _step: step.step } : {}),
      ...(at.paused ? { _paused: true } : {}),
    }];
  });

  return {
    har: { log: { version: '1.2', creator: { name: 'Rasto', version }, pages: [], entries } },
    summary,
  };
}
