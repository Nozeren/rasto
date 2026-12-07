[Rasto](../README.md) › [Docs](../README.md#docs)

# Using Rasto from Claude and other MCP clients

Rasto has no AI of its own and needs no API key. An agent drives it through Rasto's MCP server (a small program that
gives the agent Rasto's actions as tools), and Rasto ships two **skills**: instructions that teach a Claude agent how
to use those tools well.

- [What the agent can do](#what-the-agent-can-do)
- [Install in Claude Code](#install-in-claude-code)
- [Other MCP clients](#other-mcp-clients)
- [MCP tools](#mcp-tools)
- [Ask in plain words](#ask-in-plain-words)

## What the agent can do

- **rasto-testing**: record a test run with notes that say what is being checked, pass or fail with a reason; test an
  API by sending its requests through Rasto (an API recording: the calls of each step are the evidence, no video);
  after a Fail, read the evidence and the frames around the failing step and draft a bug report; check a video for
  secrets and personal data before it is shared.
- **rasto-tutorials**: make a narrated how-to video of a web app. The agent explores the app, writes the lesson script
  (`script.json`), checks it, shows you the narration, has Rasto render it, then reviews the frames and tests the
  video on a sub-agent that learns the task from it alone. Needs Chrome and Piper: see
  [What you need](tutorials.md#what-you-need).

Both need the Rasto app ([Install](../README.md#install)) and [Node.js](https://nodejs.org) on the computer: the MCP
server is a Node program, whichever way you install it. You never need to open Rasto: the first tool that needs it
starts it, hidden, with remote control on for that session (see
[Rasto starts by itself](remote-control.md#rasto-starts-by-itself)); `RASTO_NO_AUTOSTART=1` in the server's
environment turns that off.

## Install in Claude Code

Install the plugin: it holds the MCP server and both skills, and needs no copy of this repository. From a terminal:

```bash
claude plugin marketplace add Nozeren/rasto     # this repository is the plugin's marketplace
claude plugin install rasto@rasto
```

or the same inside a Claude Code session: `/plugin marketplace add Nozeren/rasto`, then `/plugin install rasto@rasto`.
`claude plugin list` (or `/plugin`) shows it, and `claude plugin update rasto@rasto` updates it.
If a command is missing, update Claude Code: `claude --version` shows yours, `claude update` updates it.

**From a checkout instead**, e.g. to try changes to the skills:

```bash
node path/to/rasto/bin/rasto.js integration install claude   # registers the MCP server and copies the skills to
                                                             # ~/.claude/skills/rasto-*; offers the rasto command too
rasto integration status             # what is installed, and whether it is current
rasto integration uninstall claude
```

Install again after updating the checkout: it changes only what is out of date and says what it did. The skills live
in [`skills/`](../skills); [`plugin/`](../plugin) holds copies of them and of the MCP server (see
[Development](development.md#checking-a-change)).

## Other MCP clients

The MCP server is `bin/rasto-mcp.js` in this repository: plain Node, stdio, no dependencies. Most clients take a
config like this (Claude Desktop, Cursor and others; the file's name and place depend on the client):

```json
{
  "mcpServers": {
    "rasto": { "command": "node", "args": ["/absolute/path/to/rasto/bin/rasto-mcp.js"] }
  }
}
```

In Claude Code, the same by hand: `claude mcp add rasto -- node /absolute/path/to/rasto/bin/rasto-mcp.js`.

The skills are plain Markdown, so any agent can read them: `rasto skill` lists them, and
`rasto skill testing` (or `tutorials`) prints one.

`RASTO_USER_DATA=<folder>` in the server's environment points it at another Rasto profile (see
[Remote control](remote-control.md#another-profile)).

## MCP tools

Every tool answers JSON with `ok`. Paths are absolute. `?` marks an optional parameter.

| Tool | Parameters | Does |
|---|---|---|
| `rasto_windows` | | The windows and screens Rasto can record (on Wayland: an explanation; the system picker chooses there) |
| `rasto_tabs` | | The tabs of the browser on the debugging port |
| `rasto_record` | `feature`, `steps` or `testrail` (`C101,C102` or `R100`), `window?`, `tab?` or `api?`, `pick?`, `subject?`, `config?`, `run?`, `hud?` | Records a `.feature`, a `.md` guide, Gherkin text or TestRail cases in the window or tab whose title (or URL) contains the text, or with `api: true` as an API recording (no video); `run` posts the results to that TestRail run; `hud: false` records a window with no HUD or countdown (unattended; refused on Wayland); `pick: true` (Wayland) opens the system picker for the person to choose |
| `rasto_request` | `method?`, `url`, `headers?`, `body?` or `json?`, `timeoutMs?`, `expect?` | During an API recording: sends the request, logs it (redacted) under the step current when sent, answers the real response (body cut at 64 KB). With `expect` (e.g. 404), `failed` means "not that status" |
| `rasto_exchange` | `request`, `response` or `error`, `startedAt`, `timeMs` | During an API recording: logs a call made with another client |
| `rasto_control` | `action`: `next`, `previous`, `pause`, `pass`, `fail`, `blocked`, `done`, `stop` | What the hotkeys do. During an API recording it answers in short: `{ ok, case, step, stepIndex, steps, result?, ended? }` |
| `rasto_note` | `text` | A note on the step on screen: what it is checking, or why it failed (in short during an API recording, like `rasto_control`) |
| `rasto_status` | | What Rasto is doing: view, case, step, results, saved file, TestRail outcome, `lastSave` (the Done screen), `error`; `running: false` when it isn't running (it doesn't start it) |
| `rasto_recordings` | `limit?` (20), `filter?` (text, case id or `fail`) | Recent recordings, as History lists them |
| `rasto_evidence` | `recording?` (id or path, default the latest), `case?` | Per step: time, result, notes, console errors and warnings, failed requests, clips, report path; for an API recording each step's calls (failed ones flagged, `expected` when sent with `expect`) with the first 2 KB of their request and response bodies |
| `rasto_frames` | `video?` or `recording?`; `at?` (seconds[]), `every?` with `from?`/`to?`, or `step?` (`{ case, step }`); `width?` (960) | JPEG frames to look at, each with its time; at most 60 a call (200 at width ≤ 480), then `next.from`. Not for API recordings |
| `rasto_tutorial_schema` | | The `script.json` format and an example |
| `rasto_tutorial_check` | `script`, `baseUrl?`, `strict?` (true) | A dry run with a screenshot after each step |
| `rasto_tutorial_render` | `script`, `baseUrl?`, `stages?` (`capture`, `voice`, `compose`), `voice?`, `output?`, `displayHost?` | Starts a render in the background; answers a job id |
| `rasto_tutorial_status` | `job?` (default the latest) | Stage, progress, and the video, captions and chapters when done |
| `rasto_tutorial_cancel` | `job?` | Stops a running or queued job |
| `rasto_config` | `key?`, `value?` | Lists the settings, reads one, or sets one (applies at once). TestRail and Rumo settings are read only (secrets as `set` / `not set`): the person changes them in a terminal, `rasto config set testrail.key -`. A change that lowers privacy (keepSecrets, blurSensitive off, no HUD) waits for the person to Allow it in a Rasto dialog |
| `rasto_post` | `to` (`testrail` or `rumo`), `run?`, `recording?` | Posts the recording just saved to a TestRail run, or sends a recording to Rumo |
| `rasto_unsaved` | `action?` (`list`, `save`, `discard`, `retry`), `id?` | Recordings that did not finish saving; `retry` tries the last failed save again |

An agent can't lower privacy by itself: keeping secrets in the `.har`, turning off blurring, or recording a window or
screen with no HUD (`rasto_record` with `hud: false`) shows the person a dialog in Rasto, and only their Allow applies
it ([details](remote-control.md#settings); a guardrail, not a sandbox).

## Ask in plain words

Rasto doesn't need to be open:

- *"Record this test with Rasto: checkout.feature, in the localhost:3000 tab"*
- *"Why did the last run fail? Draft a bug report"*
- *"Is this video safe to share?"*
- *"Make a 4-minute tutorial of how a new user creates their first project in our app, running at localhost:8091"*
