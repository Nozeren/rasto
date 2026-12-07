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

check('Keep secrets on: stored as it was (still capped)', () => {
  const stored = api.redactExchange(api.checkExchange({ request: { method: 'GET', url: 'http://h/x?token=KEPT' }, response: { status: 200, body: '{"password":"KEPT"}', headers: { 'content-type': 'application/json' } } }), true);
  assert.match(stored.request.url, /KEPT/);
  assert.match(stored.response.body, /KEPT/);
});

console.log(`${count} checks passed`);
