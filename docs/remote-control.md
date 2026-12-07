[Rasto](../README.md) › [Docs](../README.md#docs)

# Remote control: CLI and HTTP API

Rasto can be driven from a script or an AI agent, through exactly the same flow as the UI and the hotkeys. For agents,
the [MCP server](claude.md) wraps the same API.

The CLI needs a copy of this repository (`git clone https://github.com/Nozeren/rasto.git`); it isn't published on
npm. The HTTP API needs nothing but Rasto.

- [Turn it on](#turn-it-on)
- [CLI](#cli)
- [HTTP API](#http-api)
- [Another profile](#another-profile)

## Turn it on

**⚙ Settings → Recording → Remote control**. Rasto then serves a small HTTP API on `127.0.0.1` (a random port, only
this computer can connect) and writes the port and a random token to `remote.json` in its user-data folder, readable
only by you. Every request must send that token. It stops, and `remote.json` is removed, when the setting is off or
Rasto quits.

The user-data folder for each OS is in [Platform notes](platforms.md).

## CLI

`bin/rasto-remote.js` is plain Node with no dependencies, in a checkout of this repository. It prints Rasto's JSON
answer and exits with 1 when it says `"ok": false`; with no arguments it prints its usage.

```bash
alias rasto-remote="node path/to/rasto/bin/rasto-remote.js"

rasto-remote windows                                    # titles of the windows/screens Rasto can record
rasto-remote tabs                                       # tabs of the browser on the debugging port (headless too)
rasto-remote record demo.feature --window Chrome --subject my-demo --config default
rasto-remote record demo.feature --tab localhost:3000   # a tab, by title or URL: no screen, no countdown
rasto-remote next                                       # next | previous | pause | pass | fail | blocked | done | stop
rasto-remote note "Checking the total is 27.00"         # a note on the step on screen (video, step log, report)
rasto-remote record demo.feature --tab localhost:3000 --run R100   # then post the results to TestRail run 100
rasto-remote status                                     # view, case, step i/n, results, saved file, testrail
```

`record` queues every Scenario of the file (every Examples row), or the guide of a `.md` file, and records the first
window or screen whose title contains `--window` (after the usual countdown), or the first browser tab whose title or
URL contains `--tab` (at once). `--subject` and `--config` default to the last ones used. `done` ends a guide;
`status` says which guide card is on screen (`card`), so a script can wait for it before acting.

With `--run`, `status` has a `testrail` object once the video is saved: wait while its `state` is `posting`; it then
holds each case's outcome. A remote recording only posts to TestRail when it passes `--run`.

An **API recording** has no video: the HTTP calls made during each step are the evidence (see
[Recordings](recordings.md#api-recordings)). Start one from a file or from Gherkin text, then send the requests through
Rasto, which logs each one under the current step and prints the real response:

```bash
rasto-remote record --api --steps $'@C201\nScenario: Log in\n  When I log in\n  Then I get a token' --subject shop-api --config staging
rasto-remote request POST https://staging.example.com/api/login --json '{"user":"alice","password":"…"}'
rasto-remote request GET https://staging.example.com/api/items --header "Authorization: Bearer …"
rasto-remote next                                       # then pass | fail | blocked, as for a video
```

`request` takes `--header "Name: value"` (repeatable), `--data <text>` or `--json <json>`, `--timeout <ms>` (30 s by
default, 120 s at most) and `--expect <status>[,<status>…]` (a negative test: `--expect 404` makes a 404 not a
failure). Only http and https; a URL with `user:password@` is refused (use an Authorization header).
Redirects come back as they are. What is stored is redacted like a `.har` (credential headers and secret-looking
fields and query values); the answer you get is not.

Recordings and evidence, for scripts that check a run afterwards:

```bash
rasto-remote recordings --limit 20 --filter fail        # recent recordings, as History lists them
rasto-remote evidence [recording id or path] --case C101   # per step: notes, console, failed requests, clips, report
rasto-remote frames --recording <id> --case C101 --step 3  # JPEG frames of a moment (or --at 12,30.5, --every 10)
```

Tutorials (`rasto-remote tutorial schema | check | render | status | cancel`) are in
[AI video tutorials](tutorials.md#from-an-agent-or-the-command-line), and `skill` / `integration` in
[Claude](claude.md).

## HTTP API

Every request sends `Authorization: Bearer <token>` (from `remote.json`) and, with a body, JSON. Every answer is JSON
with `ok` (`true`, or `false` and an `error`). A wrong token gets 401, an unknown route 404.

```bash
REMOTE=~/.config/Rasto/remote.json      # Linux; for macOS and Windows see Platform notes
PORT=$(node -p "require('$REMOTE').port"); TOKEN=$(node -p "require('$REMOTE').token")
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:$PORT/status
curl -s -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"next"}' http://127.0.0.1:$PORT/control
```

| Route | Body or query | Does |
|---|---|---|
| `GET /status` | | What Rasto is doing: `view`, `recording`, `api`, `paused`, `case`, `step`, `results`, `saved`, `card`, `testrail`, and during an API recording `calls` |
| `GET /windows` | | The windows and screens it can record |
| `GET /tabs` | | The tabs of the browser on the debugging port |
| `POST /record` | `feature` (absolute path of a `.feature` or `.md`) or `steps` (Gherkin text), and `window`, `tab` or `api: true`; `subject?`, `config?`, `run?` | Queues the cases and starts recording; with `api: true` an API recording, at once, with no video |
| `POST /request` | `method?` (GET), `url`, `headers?`, `body?` (text) or `json?`, `timeoutMs?` (30000, at most 120000), `expect?` (a status or a list) | During an API recording: performs the request, logs it under the step current when it was sent, answers the real response: `status`, `statusText`, `headers`, `body` (cut at 64 KB: `truncated`), `bodySize`, `timeMs`, `failed` (4xx/5xx, or with `expect` a status not in it), `expected`, `logged` (index, case, step). No response: `ok: false` with `error`; a body that didn't finish keeps `status` and `headers`, with `error` |
| `POST /exchange` | `request { method, url, headers?, body? }`, `response { status, statusText?, headers?, body? }` or `error`, `startedAt`, `timeMs`, `expect?` | During an API recording: logs a call made elsewhere (the [pytest plugin](pytest-bdd.md) does) under the step current at `startedAt`. Over 100 headers, the first 100 are kept (and always the ones redaction reads, like Content-Type) with a note |
| `POST /control` | `action`: `next`, `previous`, `pause`, `pass`, `fail`, `blocked`, `done` or `stop` | What the hotkeys do |
| `POST /note` | `text` | A note on the step on screen |
| `GET /recordings` | `?limit=&filter=` (text, case id or `fail`) | Recent recordings: id, path, time, subject/config, cases with results |
| `POST /evidence` | `recording?` (id or path, default the latest), `case?` | Per case and step: time, result, notes, console errors and warnings, failed requests, clips, report path |
| `POST /frames` | `video` or `recording`, and `at` (seconds[]) or `step` (`{ case, step }`) or `every` (with `from?`, `to?`), `width?` (960) | Paths of extracted JPEGs, each with its time; at most 60 a call (200 at width ≤ 480), then `next.from` to page on |
| `GET /tutorial/schema` | | The tutorial `script.json` format and an example |
| `POST /tutorial/check` | `script` (absolute path), `baseUrl?`, `strict?` (default true) | A dry run; answers when it is done, with each step's result and screenshot |
| `POST /tutorial/render` | `script`, `baseUrl?`, `stages?`, `voice?`, `output?`, `displayHost?` | Starts a render; answers `{ job }` at once |
| `GET /tutorial/status` | `?job=` (default the latest) | Stage, progress 0-1, log tail, and the video, captions and chapters when done |
| `POST /tutorial/cancel` | `job?` | Stops a running or queued job |

`frames` and `evidence` read only recordings in the recordings folder and tutorials Rasto rendered; `frames` refuses an
API recording (it has no video). `/request` and `/exchange` are refused when no API recording runs, also once it is
stopped or its window has crashed; stopping aborts the `/request` calls still in flight. `/request` refuses a request
body over 1 MB; `/exchange` stores bodies over 1 MB cut, with a note. During an API recording `/control` and `/note`
answer in short: `{ ok, case, step, stepIndex, steps, result?, ended? }` (`/status` has the rest). The bodies are the
parameters of the matching [MCP tools](claude.md#mcp-tools).

## Another profile

`RASTO_USER_DATA=<folder>` points the CLI and the MCP server at another user-data folder, e.g. a development Rasto
started with `npx electron . --user-data-dir=<folder>`.
