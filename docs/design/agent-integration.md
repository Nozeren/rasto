# Rasto for Claude agents: MCP tools + skills (design)

Status: built and merged into main (after 0.2.0) · Decided by the owner 2026-12-04. This is the design record; the
user-facing reference is [docs/remote-control.md](../remote-control.md) and [docs/claude.md](../claude.md).

## Decision

Rasto has **no AI of its own and no API key**. The intelligence comes from whatever Claude agent drives it. Rasto
provides the hands and eyes (recording, browser driving, rendering, evidence) through its **MCP server**, and ships
**skills** that teach any agent how to use them well. Modelled on herdr: `herdr --skill` prints a skill, `herdr
integration install` wires it into an agent.

- `rasto-remote skill [tutorials|testing]` prints a skill's SKILL.md to stdout.
- `rasto-remote integration install claude` registers the MCP server with Claude Code (`claude mcp add rasto -- node
  <abs path>/bin/rasto-mcp.js`, user scope) and installs the skills into `~/.claude/skills/rasto-*/`.
  `integration status` and `integration uninstall claude` exist too. Idempotent; prints what it changed.
- The same skills + MCP config are also packaged as a Claude Code plugin under `plugin/` (`.claude-plugin/plugin.json`,
  `skills/`, `.mcp.json`) for installing from the repo as a marketplace.

## MCP tools (and matching remote API routes and CLI commands)

Existing: `rasto_windows`, `rasto_tabs`, `rasto_record`, `rasto_control`, `rasto_note`, `rasto_status`.

New, tutorials (the engine in `src/tutorial/`, run by the Rasto app, not by the agent):

| Tool | Route | Input | Output |
|---|---|---|---|
| `rasto_tutorial_schema` | `GET /tutorial/schema` | – | The script.json format with every field documented, and one small complete example |
| `rasto_tutorial_check` | `POST /tutorial/check` | `script` (path), `baseUrl?`, `strict?` (default true) | Dry run: setup + every step headless; per step `ok`/`error`/`skipped` (stops at the first error), the screenshot path after it, and whether each callout target was found exactly once. Strict: every element a click, fill, hover or select uses must be exactly one visible element, else the step fails; `strict: false` makes that a warning |
| `rasto_tutorial_render` | `POST /tutorial/render` | `script`, `baseUrl?`, `stages?` (`capture`,`voice`,`compose`; default all, cached stages reused), `voice?` (a voice name in the Piper voices folder), `output?`, `displayHost?` | `{ job }` at once; the render runs in the background. Script, app URL and voice are checked first. An `output` is refused when its `.mp4`/`.json`/`.srt`/`.chapters.md` exist and are not an earlier render of the same tutorial; files are written under temporary names and renamed only when the render succeeds. `stages` without `capture` is refused when the script's actions changed since the capture |
| `rasto_tutorial_status` | `GET /tutorial/status?job=` | `job?` (default latest) | state, stage, progress 0-1, log tail, and when done: video, `.srt`, chapters `.md`, plan summary (length, chapters, each step's start/end and voice span, pauses > 1.2 s). Without `job`: also `jobs`, the recent jobs in short |
| `rasto_tutorial_cancel` | `POST /tutorial/cancel` | `job?` (default the running one, else the next queued) | Stops it (its Chrome and ffmpeg too, and removes its half-written files); stages finished before stay cached; the job then reads `error: "Canceled"`. A job that already finished answers `ok: false`. Quitting Rasto stops running jobs the same way |

New, shared by tutorials and testing (an agent's eyes on any recording or tutorial video):

| Tool | Route | Input | Output |
|---|---|---|---|
| `rasto_frames` | `POST /frames` | `video` (path) or `recording` (id/path from `rasto_recordings`), and `at` (seconds[]) or `step` (case + step number, or a tutorial step id) or `every` (seconds, with `from?`/`to?`), `width?` (default 960) | Paths of extracted JPEGs (under the user-data cache), each with its time. At most 60 per call, 200 at `width` ≤ 480; beyond that `truncated: true` and `next.from` to page on |

New, testing evidence:

| Tool | Route | Input | Output |
|---|---|---|---|
| `rasto_recordings` | `GET /recordings?limit=&filter=` | `limit?`, `filter?` (text, case id, `fail`) | Recent recordings (as History lists them): id, path, time, subject/config, cases with results |
| `rasto_evidence` | `POST /evidence` | `recording` (default latest), `case?` | Per case and step: text, time in the video, result, notes, console errors/warnings, failed requests (method, URL, status, from the `.har`), clips, report `.html` path |

All tools answer JSON with `ok`, like the existing ones. Paths are absolute. Remote control must be on (⚙ Settings).

**Trust.** `rasto_frames` and `rasto_evidence` read only recordings in the recordings folder and tutorials Rasto
rendered (any other path or `../` id is "not found"), and write a report only inside the recordings folder. Number
inputs that aren't numbers, and a `step` without a step, are refused. Tutorial scripts may drive only the app they
name: `app.baseUrl` (and a `baseUrl` override) must be http(s), `goto` and `api` must stay on its origin, step ids use
`[A-Za-z0-9_-]`, and a voice is a name, never a path. api requests don't follow redirects; a page that ends up on
another site (a redirect, or a click on an external link) stops the job after that action, so clicks can still leave
the app briefly. Old check folders (newest 10 kept), frame sets (newest 30) and
work folders unused for 30 days are pruned.

## In the app

- A render started from an agent shows in the main window as a progress line (stage + percent), and the finished
  tutorial appears in **History** with a **TUTORIAL** pill, playable with its chapters.
- **① Cases** can open a tutorial `script.json` too: **Check** and **Render** buttons, same engine, same progress.

## Skills (in `skills/`, copied into the plugin and by `integration install`)

- **`rasto-tutorials`**: making a YouTube-quality tutorial of a web app. The workflow we proved on the Rumo sample:
  get the app running in a throwaway state; explore it like a beginner; write the script (lesson-writing guidance:
  audience, concepts at first use, what + why, short sentences, callouts on the exact element, 3-5 min); check it twice
  from fresh; show the owner the narration before rendering; render; review frames at key moments; run the **learner
  test** (a sub-agent that completes the task from the video's captions and frames only) and fix what it trips on.
  References: `script-format.md`, `writing-lessons.md`, `reviewing.md`.
- **`rasto-testing`**: recording manual and agent-driven tests with Rasto (cases from `.feature`/TestRail, notes that
  say what is being checked, pass/fail with a reason) and **triage after a Fail**: read `rasto_evidence` +
  `rasto_frames` around the failing step and draft a bug report (title, steps to reproduce, expected vs actual,
  evidence with times and paths), and a **privacy check** of frames before a video is shared (unblurred secrets,
  personal data). References: `recording.md`, `bug-reports.md`, `privacy-check.md`.

Skill descriptions must trigger on what users actually say ("make a tutorial/how-to video of…", "record this test",
"why did this test fail", "is this video safe to share"), and say Rasto must be running with remote control on.

## Ownership while building

- Engine/API builder: `src/` (main, remote, preload, renderer, tutorial), `bin/rasto-mcp.js`, `bin/rasto-remote.js`
  tool commands, `static/`. Adds a dispatch in `bin/rasto-remote.js` for `skill` and `integration` that calls
  `bin/integration.js`.
- Skills builder: `skills/`, `plugin/`, `bin/integration.js`, the README section on agents. Codes against the tables
  above; if a tool must differ, the engine builder updates this doc and says so.
