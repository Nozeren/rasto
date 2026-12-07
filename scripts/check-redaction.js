#!/usr/bin/env node
/**
 * Checks the redaction rules of what Rasto stores (har.ts, api.ts) against the built code: `npm run check:redaction`
 * (builds first). Plain node:assert, no test framework; exits 1 on the first failure.
 */
const assert = require('node:assert/strict');
const path = require('path');
const dist = path.join(__dirname, '..', 'dist');
const har = require(path.join(dist, 'har.js'));
const api = require(path.join(dist, 'api.js'));

const R = 'REDACTED';
let count = 0;
function check(name, fn) {
  fn();
  count += 1;
  console.log(`ok - ${name}`);
}
const noSecret = (text, label) => assert.ok(!/SECRET/.test(text), `${label} still has a secret: ${text.slice(0, 300)}`);

check('URL: secret query names, OAuth code, user and password', () => {
  const url = 'https://bob:PW-SECRET@h.example/cb?code=C-SECRET&key=K-SECRET&sig=S-SECRET&access_key=A-SECRET&api-key=B-SECRET&client_secret=X-SECRET&auth=U-SECRET&page=2';
  const out = har.redactUrl(url);
  noSecret(out, 'url');
  assert.match(out, /page=2/);
  assert.match(out, /^https:\/\/REDACTED:REDACTED@h\.example/);
});

check('headers: fixed set and any secret-looking name; URL headers keep their URL rules', () => {
  const out = har.headerList({ Authorization: 'Bearer A-SECRET', 'X-Api-Key': 'K-SECRET', 'X-Session-Id': 'S-SECRET', 'X-Custom-Token': 'T-SECRET', 'Content-Type': 'application/json', Location: '/next?token=L-SECRET' }, false);
  noSecret(JSON.stringify(out), 'headers');
  assert.deepEqual(out.find((h) => h.name === 'Content-Type'), { name: 'Content-Type', value: 'application/json' });
  assert.equal(out.find((h) => h.name === 'Location').value, `/next?token=${R}`);
});

check('JSON body: masked, and kept byte for byte when nothing is secret', () => {
  noSecret(har.redactBody('{"user":"a","password":"P-SECRET","nested":{"key":"K-SECRET","code":"NOT_FOUND"}}', 'application/json'), 'json');
  assert.match(har.redactBody('{"code":"NOT_FOUND"}', 'application/json'), /NOT_FOUND/);
  const original = '{ "total": 7.50,  "items": [1, 2] }';
  assert.equal(har.redactBody(original, 'application/json'), original);
});

check('form body: secret names and OAuth code', () => {
  const out = har.redactBody('grant_type=authorization_code&code=C-SECRET&client_secret=X-SECRET&user=a', 'application/x-www-form-urlencoded');
  noSecret(out, 'form');
  assert.match(out, /user=a/);
});

check('broken JSON (cut short) is masked by the scanner, not stored raw', () => {
  const out = har.redactBody('{"user":"a","access_token": 12345, "nested": {"api_key":"K-SECRET', 'application/json');
  noSecret(out, 'cut json');
  assert.match(out, /"user":"a"/);
  const arr = har.redactJsonText('[{"token":null,"list":[1,2],"secret":true,"ok":"fine","password":"P\\"SECRET"},{"pwd":"W-SECRET');
  noSecret(arr, 'cut array');
  assert.match(arr, /"ok":"fine"/);
});

check('the scanner stays linear on hostile bodies (under 100 ms each)', () => {
  for (const [label, text] of [
    ['unclosed string', '{"a":"' + 'x'.repeat(1e6)],
    ['escapes', '{"a":"' + '\\"'.repeat(5e5)],
    ['quotes', '"'.repeat(1e6)],
    ['keys', '"password":'.repeat(1e5)],
    ['nesting', '{"password":' + '['.repeat(5e5)],
  ]) {
    const start = performance.now();
    har.redactJsonText(text);
    const ms = performance.now() - start;
    assert.ok(ms < 100, `${label}: ${ms.toFixed(1)} ms`);
  }
});

check('exchange: redacted before it is cut at 1 MB', () => {
  const exchange = api.checkExchange({
    request: { method: 'POST', url: 'http://h/x', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pad: 'x'.repeat(1.1e6), password: 'END-SECRET' }) },
    response: { status: 200, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'HEAD-SECRET', pad: 'y'.repeat(1.1e6), refresh_token: 'TAIL-SECRET' }) },
  });
  const stored = api.redactExchange(exchange, false);
  noSecret(stored.request.body, 'request body');
  noSecret(stored.response.body, 'response body');
  assert.equal(stored.request.bodyTruncated, true);
  assert.equal(Buffer.byteLength(stored.response.body) <= api.STORED_BODY_MAX, true);
});

check('exchange: error text gets the URL rules and is capped at 1 KB', () => {
  const stored = api.redactExchange(api.checkExchange({
    request: { method: 'GET', url: 'http://127.0.0.1:9/x' },
    error: "ConnectionError: HTTPConnectionPool(host='127.0.0.1', port=9): Max retries exceeded with url: /x?token=Q-SECRET&page=2 (https://u:U-SECRET@h/y?key=K-SECRET) " + 'z'.repeat(5000),
  }), false);
  noSecret(stored.error, 'error');
  assert.match(stored.error, /page=2/);
  assert.ok(stored.error.length <= 1000);
});

check('exchange: any HTTP token method; rasto_request keeps its list and refuses userinfo', () => {
  assert.equal(api.checkExchange({ request: { method: 'propfind', url: 'http://h/' }, response: { status: 207 } }).request.method, 'PROPFIND');
  assert.throws(() => api.checkExchange({ request: { method: 'GET X', url: 'http://h/' }, response: { status: 200 } }));
  assert.throws(() => api.checkRequest({ method: 'PROPFIND', url: 'http://h/' }), /method/);
  assert.throws(() => api.checkRequest({ url: 'http://u:p@h/' }), /Authorization header/);
  assert.throws(() => api.checkRequest({ url: 'file:///etc/passwd' }), /http or https/);
});

check('JSON body: duplicate keys never keep a secret the parser dropped', () => {
  for (const body of ['{"password":"D-SECRET","password":null}', '{"token":"D-SECRET","token":7}', '{"a":{"secret":"D-SECRET","secret":false}}']) {
    const stored = api.redactExchange(api.checkExchange({ request: { method: 'POST', url: 'http://h/', body, headers: { 'content-type': 'application/json' } }, response: { status: 200 } }), false);
    noSecret(stored.request.body, body);
  }
});

const ex = (request, response, extra = {}) => api.redactExchange(api.checkExchange({ request: { method: 'POST', url: 'http://h/', ...request }, response: response ?? { status: 200 }, ...extra }), false);

check('arrays under a secret name are masked, in parsed and broken JSON', () => {
  const body = '{"password":["P-SECRET"],"refresh_tokens":["T1-SECRET","T2-SECRET"],"api_keys":[{"id":1,"secret":"S-SECRET"}],"ids":[1,2],"secrets":[[3,"N-SECRET"],true]}';
  const parsed = ex({ body, headers: { 'content-type': 'application/json' } }).request.body;
  noSecret(parsed, 'parsed');
  assert.match(parsed, /"ids":\[1,2\]/);
  assert.match(parsed, /"id":1/);
  const broken = har.redactJsonText(body.slice(0, -1) + ',"x":"cut');
  noSecret(broken, 'broken');
  assert.match(broken, /"ids":\[1,2\]/);
  assert.match(broken, /"id":1/);
});

check('the scanner decodes \\u escapes in key names', () => {
  const text = '{"\\u0070assword":"U-SECRET","pass\\u0077ord":{}, "b":';
  noSecret(har.redactJsonText(text), 'escaped key');
  noSecret(ex({ body: '{"\\u0070assword":"U-SECRET","password":{}}', headers: { 'content-type': 'application/json' } }).request.body, 'escaped duplicate');
});

check('headers: any name with authorization, token, secret, session, cookie or api-key in it', () => {
  const out = har.headerList({ 'X-Authorization': 'Bearer A-SECRET', 'X-Forwarded-Authorization': 'B-SECRET', 'X-Tokenish': 'C-SECRET', 'X-Sessionid-Hint': 'D-SECRET', 'X-Cookie-Jar': 'E-SECRET', 'X-Api-Key-V2': 'F-SECRET', 'X-Request-Id': 'keep' }, false);
  noSecret(JSON.stringify(out), 'headers');
  assert.ok(out.some((h) => h.value === 'keep'));
});

check('URL fragments with tokens (OAuth implicit), also in a stored Location', () => {
  noSecret(har.redactUrl('https://app.example/cb#access_token=A-SECRET&id_token=I-SECRET&state=ok'), 'url');
  assert.match(har.redactUrl('https://app.example/cb#access_token=A-SECRET&state=ok'), /state=ok/);
  assert.equal(har.redactUrl('https://app.example/docs#section-2'), 'https://app.example/docs#section-2');
  const stored = ex({ method: 'GET', url: 'http://h/auth' }, { status: 302, headers: { Location: 'https://app.example/cb#access_token=L-SECRET&state=1' } });
  noSecret(JSON.stringify(stored.response.headers), 'location');
});

check('multipart: secret-named parts masked, binary parts kept as their size', () => {
  const b = 'XyZ';
  const body = [`--${b}`, 'Content-Disposition: form-data; name="user"', '', 'bob', `--${b}`, 'Content-Disposition: form-data; name="password"', '', 'M-SECRET', `--${b}`, 'Content-Disposition: form-data; name="file"; filename="a.bin"', 'Content-Type: application/octet-stream', '', 'ab\u0000\u0001cd', `--${b}--`, ''].join('\r\n');
  const out = ex({ body, headers: { 'content-type': `multipart/form-data; boundary=${b}` } }).request.body;
  noSecret(out, 'multipart');
  assert.match(out, /bob/);
  assert.match(out, /\[binary, 6 bytes\]/);
  assert.ok(!out.includes('\u0000'));
});

check('a form body sent untyped or as text/plain; a JWT body', () => {
  noSecret(ex({ body: 'user=bob&password=F-SECRET' }).request.body, 'untyped form');
  noSecret(ex({ body: 'user=bob&password=F-SECRET', headers: { 'content-type': 'text/plain;charset=UTF-8' } }).request.body, 'text/plain form');
  assert.equal(ex({ body: 'just some words = fine' , headers: { 'content-type': 'text/plain' } }).request.body, 'just some words = fine');
  assert.equal(ex({ body: 'eyJ.J-SECRET.sig', headers: { 'content-type': 'application/jwt' } }).request.body, R);
});

check('error text: a bare password= and quoted credential headers', () => {
  const stored = ex({ method: 'GET', url: 'http://h/' }, null, { error: 'login failed for password=E-SECRET; sent Authorization: Bearer B-SECRET and x-api-key=K-SECRET (status=500)' });
  noSecret(stored.error, 'error');
  assert.match(stored.error, /status=500/);
  for (const text of ['a'.repeat(5000), 'a='.repeat(3000), ('token' + 'a'.repeat(50)).repeat(100)]) {
    const started = performance.now();
    api.redactErrorText(text, false);
    assert.ok(performance.now() - started < 100, 'error text redaction is slow');
  }
});

check('/exchange keeps the first 100 headers with a note; /request still refuses more', () => {
  const many = Object.fromEntries(Array.from({ length: 130 }, (_, i) => [`x-h${i}`, 'v']));
  const e = api.checkExchange({ request: { method: 'GET', url: 'http://h/', headers: many }, response: { status: 200, headers: many } });
  assert.equal(e.request.headers.length, 101);
  assert.match(e.request.headers[100].value, /30 more/);
  assert.throws(() => api.checkRequest({ method: 'GET', url: 'http://h/', headers: many }));
});

check('expect: a status or a list; failed means "not what was expected"', () => {
  assert.deepEqual(api.checkRequest({ method: 'GET', url: 'http://h/', expect: 404 }).expect, [404]);
  assert.deepEqual(api.checkRequest({ method: 'GET', url: 'http://h/', expect: [200, 204] }).expect, [200, 204]);
  assert.throws(() => api.checkRequest({ method: 'GET', url: 'http://h/', expect: 'x' }));
  assert.equal(api.failedExchange({ status: 404, expect: [404] }), false);
  assert.equal(api.failedExchange({ status: 200, expect: [404] }), true);
  assert.equal(api.failedExchange({ status: 404 }), true);
  assert.equal(api.failedExchange({ status: 0, expect: [404] }), true);
});

check('multipart part names: filename first, unquoted, name*, unparseable masked; boundary from the body', () => {
  const b = 'QQ';
  const part = (disposition, value) => [`--${b}`, `Content-Disposition: ${disposition}`, '', value].join('\r\n');
  const body = [
    part('form-data; filename="note.txt"; name="password"', 'A-SECRET'),
    part('form-data; name=password', 'B-SECRET'),
    part("form-data; name*=utf-8''pass%77ord", 'C-SECRET'),
    part('form-data; name="x;y"; name="token"', 'D-SECRET'),
    part('form-data; nonsense', 'E-SECRET'),
    part('form-data; name="api key"', 'F-SECRET'),
    part('form-data; name="user password"', 'G-SECRET'),
    [`--${b}`, 'Content-Disposition: form-data; name="user"', 'Content-Disposition: form-data; name="password"', '', 'H-SECRET'].join('\r\n'),
    part('form-data; name="user"', 'bob'),
    `--${b}--`, '',
  ].join('\r\n');
  const typed = ex({ body, headers: { 'content-type': `multipart/form-data; boundary=${b}` } }).request.body;
  noSecret(typed, 'typed multipart');
  assert.match(typed, /bob/);
  const untyped = ex({ body }).request.body;
  noSecret(untyped, 'untyped multipart');
  assert.match(untyped, /bob/);
  noSecret(ex({ body, headers: { 'content-type': 'multipart/form-data; boundary="QQ"' } }).request.body, 'quoted boundary');
});

check('an exchange with too many headers keeps the ones redaction reads', () => {
  const many = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`x-h${i}`, 'v']));
  const stored = ex({ body: '{"password":"H-SECRET"}', headers: { ...many, 'Content-Type': 'application/json' } }, { status: 302, headers: { ...many, Location: '/cb#access_token=L-SECRET', 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'token=R-SECRET' });
  noSecret(JSON.stringify(stored), 'cut headers');
  assert.ok(stored.request.headers.some((h) => h.name === 'Content-Type'));
  assert.ok(stored.response.headers.some((h) => h.name === 'Location'));
});

check('a body of unknown type is never stored raw on a guess', () => {
  noSecret(ex({ body: 'log: {"password": "U-SECRET", "ok": 1} and more' }).request.body, 'untyped text with JSON');
  noSecret(ex({ body: '{"token":"O-SECRET"}', headers: { 'content-type': 'application/octet-stream' } }).request.body, 'octet-stream JSON');
  assert.equal(ex({ body: 'hello world' }).request.body, 'hello world');
});

check('multipart: malformed parts fail closed, text parts by their own type, related/mixed too', () => {
  const store = (body, type) => api.redactExchange(api.checkExchange({ request: { method: 'POST', url: 'http://h/', body, headers: { 'content-type': type } }, response: { status: 200 } }), false).request.body;
  const b = 'XB';
  // 1. A part with no blank line after its headers.
  noSecret(store(`--${b}\r\nContent-Disposition: form-data; name="password"\r\nM-SECRET\r\n--${b}--\r\n`, `multipart/form-data; boundary=${b}`), 'malformed part');
  // 2. A JSON part named innocently, holding a password; a form part with a token.
  const typed = store(`--${b}\r\nContent-Disposition: form-data; name="data"\r\nContent-Type: application/json\r\n\r\n{"user":"ann","password":"J-SECRET"}\r\n--${b}\r\nContent-Disposition: form-data; name="meta"\r\nContent-Type: application/x-www-form-urlencoded\r\n\r\nx=1&token=F-SECRET\r\n--${b}\r\nContent-Disposition: form-data; name="title"\r\n\r\nhello world\r\n--${b}--\r\n`, `multipart/form-data; boundary=${b}`);
  noSecret(typed, 'typed parts');
  assert.match(typed, /"user":"ann"/);
  assert.match(typed, /hello world/);
  // 3. multipart/related and mixed: unnamed parts go by their type, secrets masked, the rest kept.
  for (const type of [`multipart/related; boundary=${b}`, `multipart/mixed; boundary=${b}`]) {
    const out = store(`--${b}\r\nContent-Type: application/json\r\n\r\n{"id":7,"client_secret":"R-SECRET"}\r\n--${b}\r\nContent-Type: text/plain\r\n\r\njust text\r\n--${b}--\r\n`, type);
    noSecret(out, type);
    assert.match(out, /"id":7/);
    assert.match(out, /just text/);
  }
});

check('multipart: deep nesting is masked, not recursed without end (typed and untyped)', () => {
  const nest = (n, typed) => {
    let body = 'password=N-SECRET';
    for (let i = 0; i < n; i += 1) {
      const b = `B${i}`;
      body = `--${b}\r\nContent-Disposition: form-data; name="p"\r\n${typed ? `Content-Type: multipart/mixed; boundary=B${i - 1}\r\n` : ''}\r\n${body}\r\n--${b}--\r\n`;
    }
    return body;
  };
  for (const typed of [true, false]) {
    const started = Date.now();
    const out = har.redactBody(nest(5000, typed), typed ? 'multipart/form-data; boundary=B4999' : '');
    noSecret(out, `nested ${typed ? 'typed' : 'untyped'}`);
    assert.ok(Date.now() - started < 2000, 'deep nesting took too long');
  }
});

check('Keep secrets on: stored as it was (still capped)', () => {
  const stored = api.redactExchange(api.checkExchange({ request: { method: 'GET', url: 'http://h/x?token=KEPT' }, response: { status: 200, body: '{"password":"KEPT"}', headers: { 'content-type': 'application/json' } } }), true);
  assert.match(stored.request.url, /KEPT/);
  assert.match(stored.response.body, /KEPT/);
});

console.log(`${count} checks passed`);
