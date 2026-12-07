[Rasto](../README.md) › [Docs](../README.md#docs)

# From the terminal: the `rasto` command and the HTTP API

Everything Rasto does can be done from a terminal, a script or an AI agent, without ever opening its window: start it,
set it up, record (API, browser tab, window, screen), read History and evidence, post results, render tutorials, stop
it. It goes through exactly the same flow as the UI and the hotkeys. For agents, the [MCP server](claude.md) wraps the
same API.

- [Install the command](#install-the-command)
- [Rasto starts by itself](#rasto-starts-by-itself)
- [Settings](#settings)
- [Recording](#recording)
- [After a recording](#after-a-recording)
- [Without a display, without a HUD](#without-a-display-without-a-hud)
- [HTTP API](#http-api)
- [Another profile](#another-profile)

## Install the command

The `rasto` command is `bin/rasto.js` in a copy of this repository (`git clone https://github.com/Nozeren/rasto.git`):
plain Node, no dependencies; it isn't published on npm. Put it on your PATH:

```bash
node path/to/rasto/bin/rasto.js integration install cli   # a small `rasto` launcher in ~/.local/bin
                                                          # (%LOCALAPPDATA%\Rasto\bin on Windows)
rasto doctor                                              # checks everything, says what to fix
```

(`npm link` in the checkout works too.) `rasto-remote` is the old name of the same command and keeps working; there
`stop` still stops the recording. Every command prints Rasto's JSON answer and exits with 1 when it says
`"ok": false`; `rasto help` prints the usage. One change for scripts: `rasto status` (and `rasto-remote status`) used
to exit 1 when Rasto wasn't running; now it exits 0 with `"running": false`. Check that field instead.

## Rasto starts by itself

Any command that needs the app starts it when it isn't running: hidden (no window), with the remote control on for
that session only (**⚙ Settings → Recording → Remote control** keeps its saved value), detached, so it keeps running
after the command ends. Its output goes to `rasto.log` in the user-data folder. Two commands starting it at once get
one Rasto. `RASTO_NO_AUTOSTART=1` turns this off.

```bash
rasto status          # what Rasto is doing; { "running": false } when it isn't running (status never starts it)
rasto start           # start it now (hidden); --show to show the window, --no-hud for unattended video recordings
rasto show            # show the window (and leave hidden mode)
rasto stop            # quit; refused while recording: --force stops, saves, then quits
rasto doctor          # app found; when running: ffmpeg, keychain, display, browser port, Piper, TestRail, Rumo
                      # (it doesn't start Rasto: --start to check that it starts, then the rest)
```

`rasto <command> --help` (or `rasto help <command>`) prints that command's usage and an example, without running it.

It finds the app in this order: `RASTO_APP` (the executable, `Rasto.app`, or a source checkout), the checkout the
command belongs to when it is built (`npm run build`), then the installed app: an AppImage named `Rasto*.AppImage` in
`~/Applications`, `~/apps`, `~/.local/bin`, `/opt/Rasto` or `/opt/rasto` (Linux), `/Applications/Rasto.app` (macOS), `%LOCALAPPDATA%\Programs\Rasto`
(Windows). If Rasto already runs without remote control (started from its icon), `rasto start` turns the remote
control on for that session and leaves its window as it is. Settings changed with `rasto config set` then go through
it too (a running Rasto would otherwise write its own copy over the file). The user-data folder, `rasto.log` and
`settings.json` are private to you (0700 / 0600).

**Hidden means hidden.** Started hidden, nothing shows the window by itself: the Done screen, errors and "Stop and
save?" go to `rasto status` instead (`lastSave`: the saved file and report, or the error and how to retry; `error`:
the last error message). Quitting while recording (`rasto stop --force`, the system shutting down) stops and saves
first. A window or screen recording still shows its HUD, so the person being recorded sees it, unless `--no-hud`.

## Settings

```bash
rasto config                                  # the settings it can change, with their values
rasto config get browser.port
rasto config set output.root ~/recordings     # works with Rasto stopped (edits settings.json) or running (applies at once)
rasto config set browser.port 9333
rasto config set testrail.url https://example.testrail.io
rasto config set testrail.user me@example.com
rasto config set testrail.key -               # a secret: typed (not shown, Enter ends it), piped, or --from-env VAR
rasto config test testrail                    # the "Test connection" button (also rumo)
```

`rasto config keys` lists them with what each does: `output.root`, `output.subject`, `output.config`,
`recording.countdown`, `recording.hud`, `recording.maxMb`, `recording.clips`, `recording.failureClip`,
`recording.includeBackground`, `recording.labelCorner`, `recording.remoteControl`, `browser.port`, `browser.console`,
`browser.network`, `browser.keepSecrets`, `browser.showInput`, `browser.blurSensitive`, `testrail.url`,
`testrail.user`, `testrail.key`, `rumo.url`, `rumo.project`, `rumo.token`. Hotkeys stay in ⚙ Settings.

Secrets (`testrail.key`, `rumo.token`) are stored encrypted with the system keychain, as the Settings window does, so
setting one starts Rasto if needed; they are shown only as `set` / `not set`. Without a keychain (some Linux desktops)
they are refused; the `TESTRAIL_*` environment variables still work for TestRail.

Changing where a secret is sent clears it: a new `testrail.url` or `testrail.user` clears `testrail.key`, a new
`rumo.url` clears `rumo.token` (the answer says so; give it again with `rasto config set testrail.key -`). Otherwise
whoever can change a setting could point it at their own server and receive your key on the next post. Addresses must
be `https://` (`http://` only for `localhost`). Agents can read the TestRail and Rumo settings but not change them.

**Lowering privacy needs the person at the computer.** `browser.keepSecrets true`, `browser.blurSensitive false`,
`recording.hud false`, `rasto start --no-hud`, and `--no-hud` on a window or screen recording make Rasto open a small
confirm window naming that exact change (even when it is hidden), and only Allow applies it. It never takes focus, so
typing elsewhere can't answer it: no key works there but Escape (Cancel), Allow is disabled for its first 1.5 s and
must be clicked, and no answer in 60 s is a no. Nothing a command or an agent sends can confirm it; the answer is `"error": "declined"` or `"timed out"`.
Raising privacy, and `--no-hud` on tab and API recordings (they have no HUD), need no dialog. This is a guardrail
against agents using Rasto's API, not a sandbox: anything running as you can edit `settings.json` while Rasto is
stopped.

## Recording

**Wayland (Linux):** the system picker chooses which window or screen is recorded, and listing them would open it on
your screen. So `rasto windows` only explains this, a window recording needs `--pick` (it opens the picker and you
choose there), and a window or screen is always recorded with the HUD (`--no-hud`, `rasto start --no-hud` and
`recording.hud false` don't apply). Browser tabs (`--tab`) and API recordings (`--api`) work as everywhere else.

```bash
rasto windows                                           # titles of the windows/screens Rasto can record
rasto tabs                                              # tabs of the browser on the debugging port (headless too)
rasto record demo.feature --window Chrome --subject my-demo --config default
rasto record demo.feature --tab localhost:3000          # a tab, by title or URL: no screen, no countdown
rasto record --testrail C101,C102 --tab localhost:3000  # cases loaded from TestRail (or a run: --testrail R100)
rasto next                                              # next | previous | pause | pass | fail | blocked | done
rasto stop-recording                                    # end it and save
rasto note "Checking the total is 27.00"                # a note on the step on screen (video, step log, report)
rasto record demo.feature --tab localhost:3000 --run R100   # then post the results to TestRail run 100
rasto status                                            # view, case, step i/n, results, saved file, testrail, lastSave
```

`record` queues every Scenario of the file (every Examples row), or the guide of a `.md` file, and records the first
window or screen whose title contains `--window` (after the usual countdown), or the first browser tab whose title or
URL contains `--tab` (at once). `--subject` and `--config` default to the last ones used. `done` ends a guide;
`status` says which guide card is on screen (`card`), so a script can wait for it before acting. `--testrail R100`
queues every test of the run and posts the results back to it unless `--run` says otherwise.

With `--run`, `status` has a `testrail` object once the video is saved: wait while its `state` is `posting`; it then
holds each case's outcome. A remote recording only posts to TestRail when it passes `--run` (or `rasto post`).

An **API recording** has no video: the HTTP calls made during each step are the evidence (see
[Recordings](recordings.md#api-recordings)). Start one from a file or from Gherkin text, then send the requests through
Rasto, which logs each one under the current step and prints the real response:

```bash
rasto record --api --steps $'@C201\nScenario: Log in\n  When I log in\n  Then I get a token' --subject shop-api --config staging
rasto request POST https://staging.example.com/api/login --json '{"user":"alice","password":"…"}'
rasto request GET https://staging.example.com/api/items --header "Authorization: Bearer …"
rasto next                                              # then pass | fail | blocked, as for a video
```

`request` takes `--header "Name: value"` (repeatable), `--data <text>` or `--json <json>`, `--timeout <ms>` (30 s by
default, 120 s at most) and `--expect <status>[,<status>…]` (a negative test: `--expect 404` makes a 404 not a
failure). Only http and https; a URL with `user:password@` is refused (use an Authorization header).
Redirects come back as they are. What is stored is redacted like a `.har` (credential headers and secret-looking
fields and query values); the answer you get is not.

Recordings and evidence, for scripts that check a run afterwards:

```bash
rasto recordings --limit 20 --filter fail               # recent recordings, as History lists them
rasto evidence [recording id or path] --case C101       # per step: notes, console, failed requests, clips, report
rasto frames --recording <id> --case C101 --step 3      # JPEG frames of a moment (or --at 12,30.5, --every 10)
```

Tutorials (`rasto tutorial schema | check | render | status | cancel`) are in
[AI video tutorials](tutorials.md#from-an-agent-or-the-command-line), and `skill` / `integration` in
[Claude](claude.md).

## After a recording

What the Done screen and the Cases screen offer:

```bash
rasto post testrail R100          # post the recording just saved to a TestRail run (results, clips, step log, .har)
rasto post rumo [recording]       # send a recording (default: the one just saved) to Rumo as a run
rasto retry-save                  # the save failed (a full disk): try again
rasto unsaved                     # recordings that did not finish saving (Rasto crashed): save <id> or discard <id>
```

## Without a display, without a HUD

`--no-hud` (on `rasto start` for the session, or on `rasto record` for one recording; `rasto config set recording.hud
false` to keep it) records a window or screen with no HUD and no countdown: for unattended runs, where nobody is
being recorded. API recordings and browser-tab recordings never show one.

On a machine with no display at all (CI), API recordings and tab recordings of a headless browser work under a virtual
display: `xvfb-run -a rasto record …` (the first command starts Rasto inside it). Window and screen recordings need a
real desktop.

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
| `GET /ping` | | Answered without the window: `pid`, `version`, `hidden`, `visible`, `noHud`, `remote` (`session`, `saved`), `recording`, `saving` |
| `GET /status` | | What Rasto is doing: `view`, `recording`, `api`, `paused`, `case`, `step`, `results`, `saved`, `card`, `testrail`, `lastSave` (what the Done screen shows), `error` (the last error), and during an API recording `calls` |
| `POST /show` | | Shows the window, ends hidden mode |
| `POST /quit` | `force?` | Quits; refused while recording or saving, unless `force` (stops, saves, then quits). Answers `{ quitting, pid }` before it does |
| `POST /config` | `key?`, `value?` | No key: every setting of the allow-list; `key`: its value; `key` and `value`: sets it (secrets stored encrypted, shown as `set` / `not set`) |
| `POST /config/test` | `service`: `testrail` or `rumo` | Checks the connection |
| `GET /doctor` | | What Rasto needs and has: ffmpeg, keychain, display, browser port, Piper, TestRail, Rumo |
| `GET /unsaved` | | Recordings that did not finish saving |
| `POST /unsaved/save`, `/unsaved/discard` | `id` | Saves one where it was going, or deletes it |
| `POST /retry-save` | | Tries a failed save again |
| `POST /post/testrail` | `run` | Posts the recording just saved to a TestRail run; answers each case's outcome |
| `POST /post/rumo` | `recording?` (id or path, default the one just saved) | Sends a recording to Rumo as a run |
| `GET /windows` | | The windows and screens it can record |
| `GET /tabs` | | The tabs of the browser on the debugging port |
| `POST /record` | `feature` (absolute path of a `.feature` or `.md`), `steps` (Gherkin text) or `testrail` (`C101,C102` or `R100`), and `window`, `tab` or `api: true`; `subject?`, `config?`, `run?`, `hud?` (false: no HUD, no countdown) | Queues the cases and starts recording; with `api: true` an API recording, at once, with no video |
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

`curl` needs Rasto running with the remote control on (`rasto start`); the CLI and the MCP server start it themselves.

`GET /hello?nonce=<32-128 hex>` is the one route that needs no token: it answers `{ proof }`, HMAC-SHA256 of the nonce
keyed with the token. The CLI and the MCP server check it before sending the token, and trust `remote.json` only when
its `pid` is alive, so a `remote.json` left by a crash never hands the token (or a secret) to whatever listens on that
port now. Rasto removes a leftover `remote.json` when it starts.

## Another profile

`RASTO_USER_DATA=<folder>` gives Rasto another user-data folder (settings, `remote.json`, recordings in progress) and
points the CLI and the MCP server at it: a separate Rasto, e.g. for tests that must not touch your everyday one. Set
it for the command and the Rasto it starts uses it too.
