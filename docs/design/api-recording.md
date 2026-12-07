# API recordings: evidence for backend tests (design)

Status: building · Branch: `api-recording` · Decided by the owner 2026-12-07

## Goal

Backend tests leave evidence too. An **API recording** is a Rasto recording with no video: the same cases, steps,
Pass / Fail / Blocked, notes, step log, HTML report, History entry and TestRail / Rumo posting as any recording, but the
evidence under each step is the **HTTP exchanges** made while that step was current (method, URL, status, time,
request and response headers and bodies, secrets redacted). A failure opens the report on the failing step and its calls.

Two producers, one format:

1. **pytest-bdd** (`integrations/pytest/pytest_rasto.py`): scenarios that never open a browser page, which are skipped
   today, become API recordings. The plugin follows the steps as it does for UI scenarios and reports every HTTP call
   made through `requests` or `httpx` to Rasto.
2. **Claude (or any script) testing an API by itself**, without pytest: it starts an API recording, sends its requests
   **through Rasto** (`rasto_request`), which performs them and logs them under the current step, and closes each case
   with a reason.

Not in scope now: a local HTTP proxy for Postman / curl (may come later and would feed the same format).

## Remote API, MCP tools and CLI

| Tool | Route | Input | Output |
|---|---|---|---|
| `rasto_record` (extended) | `POST /record` | as today, plus `api: true` instead of `window`/`tab`; and `steps` (Gherkin text: a Feature/Scenario or plain Given/When/Then lines) as an alternative to `feature` (a file path) | starts an API recording at once (no countdown, no HUD, no capture) |
| `rasto_request` (new) | `POST /request` | `method`, `url`, `headers?`, `body?` (string) or `json?`, `timeoutMs?` (default 30 s, max 120 s) | performs the request from Rasto's main process, logs the exchange under the current step, returns `{ status, headers, body (text, truncated at 64 KB with a flag), timeMs, ok }`; refused when no API recording is running |
| `rasto_exchange` (new) | `POST /exchange` | one exchange already made elsewhere: `request {method,url,headers,body}`, `response {status,headers,body}`, `startedAt`, `timeMs`, `error?` | logs it under the current step (used by the pytest plugin); refused when no API recording is running |

`rasto_control` (next, previous, pass, fail, blocked, stop), `rasto_note` and `rasto_status` work unchanged on an API
recording. `rasto_recordings` lists it (`kind: "api"`), `rasto_evidence` returns its exchanges per step (failed ones
flagged: status ≥ 400 or a network error), `rasto_frames` refuses it (no video) with a clear message.

CLI: `rasto-remote record <feature> --api`, `rasto-remote record --steps "<text>" --api`, `rasto-remote request <METHOD>
<url> [--header k:v]… [--data <body> | --json <json>]`.

## What an API recording leaves

`<parent>/<subject>/<config>/<seq>_<cases>_<overall>.json` (step log, `kind: "api"`, each step with its exchanges by
index and time), `.har` (all exchanges, redacted with the existing `har.ts` rules), and the `.html` report (no video
section; each step shows its calls, failed ones expanded; request/response bodies pretty-printed when JSON, truncated
at a sane size). Same naming and numbering as video recordings. History shows it with an **API** pill and the calls
under each step. TestRail / Rumo posting attach the step log, `.har` and report (no clips).

## Limits and safety

- Exchanges are redacted before they are stored (authorization, cookies, tokens, passwords, card fields: `har.ts`).
- Bodies stored up to 1 MB each (like the browser `.har`); larger ones truncated with a note.
- `rasto_request` only http/https; no file:// or other schemes. It runs with the user's network access, like curl.
- Only one recording at a time, video or API, as today.

## The app

A running API recording shows in the main window (not a HUD): case, current step, a live list of the step's calls,
and Pass / Fail / Blocked / Next buttons, so a person can also drive one by hand.

## Skill

`rasto-testing` gains "Testing an API": start an API recording from the scenario (or steps text), send every request
with `rasto_request`, write a note saying what each check is about, judge each step from the response, close with
pass/fail and a reason, then `rasto_evidence` for the summary or a bug report draft.

## Ownership while building

- App builder: `src/`, `static/`, `bin/` (MCP, CLI), `docs/` pages for the app side, `skills/` and `plugin/` sync.
- pytest builder: `integrations/pytest/` (plugin, an API example with a tiny local test server using only the
  standard library, tests), `docs/pytest-bdd.md`. Codes against the table above; runs against the app builder's work
  once `/exchange` and `api: true` exist (poll `git log`), and asks me for contract changes.

## Decided while building

- `rasto_request` answers `ok: true` whenever a response arrived (any status), with `failed: true` for 4xx/5xx and
  `logged { index, case, step }`; `ok: false` with `error` means no response (refused, DNS, timeout), and the call is
  still logged. Also `statusText`, `truncated`, `bodySize`, `bodyEncoding: "base64"` for a binary body. Redirects are
  returned, not followed (like curl). A URL with `user:password@` is refused (use an Authorization header).
- `/exchange` takes any HTTP token method (PROPFIND…); `rasto_request` only GET, POST, PUT, PATCH, DELETE, HEAD,
  OPTIONS. Headers may be an object or a list of pairs (repeated Set-Cookie kept). Bodies are redacted, then cut at
  1 MB; error text is redacted, then cut at 1 KB.
- Secrets: the `.har` rules, extended for both producers: any header whose name looks secret, URL userinfo, `key`,
  `sig`, `access_key` and the like, an OAuth `code` in query strings and form bodies; broken JSON masked by a linear
  scanner. The "Keep secrets" setting applies as for a browser `.har`. `npm run check:redaction` checks them.
- The step log's per-step `exchanges` are `{ index, at, method, url, status, ms, failed?, error? }`; the `.har` entries
  carry `_index`, `_case`, `_step` and `_videoTime` (time since the start). `rasto_status` has `api` and, while one
  runs, `calls { step, total }`. `pause` is refused in an API recording.
- Rumo: the step log, `.har` and report are sent, but Rumo attaches only files the step log names (clips, `video`), so
  an API run's results arrive without attachments until Rumo learns to attach them.

### Fix round 1 (after review 1 and the blind skill test)

- Main separates the run (`apiRun`, while the window records) from its calls waiting to be saved (`unsavedApi`). The
  window ends the run when it stops (`api-end`); a crash ends it at once and writes `NN_api-unsaved.har`. Only a
  running recording holds the window open or lets `/request` and `/exchange` in. Stopping aborts calls in flight.
- A call is filed under the step current when it was sent (from `startedAt`), not when its answer came.
- `rasto_request` / `/exchange` take `expect` (a status or a list): stored on the exchange (`_expect` in the .har,
  `expect` in the step log), and `failed` means "not one of these". The report shows "expected 404 ✓".
- `rasto_evidence` on an API recording gives each call's request and response body, as stored, cut at 2 KB with
  `requestBodyCut` / `responseBodyCut`.
- Untagged scenarios are `S1`, `S2`… (their order in the feature) instead of all being `CASE`; this applies to video
  recordings too.
- During an API recording `rasto_control` and `rasto_note` answer `{ ok, case, step, stepIndex, steps, result?,
  ended? }`; `rasto_status` is unchanged.
- `/exchange` keeps the first 100 headers (always those redaction reads) with an `x-rasto-note` instead of refusing.
- A response whose body times out keeps its status and headers, with `error`; `bodySize` is the Content-Length when
  the body was cut.
