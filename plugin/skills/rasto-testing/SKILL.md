---
name: rasto-testing
description: Record manual or agent-driven test runs with Rasto (a step-labelled video, step log, console and network evidence, TestRail results), or test an API with recorded HTTP calls as evidence, and work with what they leave behind. Use when the user asks to "record this test", "record a run of this .feature", "test this with Rasto", "test this API / endpoint with Rasto", "why did this test fail", "write a bug report from this recording", "what went wrong in the last run", or "is this video safe to share". Requires the Rasto app installed (it starts by itself, hidden; nobody needs to open it) and the rasto MCP tools.
---

# Rasto testing

Rasto records a test run the way a tester does with its hotkeys: the current Gherkin step is burned into the video,
each case ends Passed, Failed or Blocked, and the recording leaves an MP4, a step log, an HTML report, clips and
(with a debugging-port browser) the console and a `.har`. You drive it through the rasto MCP tools; the recording,
evidence and frames come back as JSON with absolute paths.

Rasto starts by itself: you never need to open it or ask the user to. The first tool that needs it starts it, hidden,
with remote control on (a few seconds). `rasto_status` doesn't start it: `running: false` just means the next tool
will. If a tool fails saying Rasto was not found or did not start, tell the user to run `rasto doctor` in a terminal,
then stop. Don't start a recording while `rasto_status` says one is running.

Nothing pops up while Rasto is hidden: read the outcome from `rasto_status` (`lastSave`: the saved file and report, or
the error and how to retry; `error`: the last error message). A window or screen recording shows the HUD to the person
being recorded; pass `hud: false` only when nobody is (an unattended run).

## What the user may want

- **Record a test** (you perform it, or the user does while you narrate with notes): follow
  [references/recording.md](references/recording.md).
- **Test an API** (no browser: requests sent through Rasto are the evidence): follow
  [references/api-testing.md](references/api-testing.md).
- **Find out why a test failed and draft a bug report**: follow [references/bug-reports.md](references/bug-reports.md).
- **Check a video before it is shared**: follow [references/privacy-check.md](references/privacy-check.md).

## Tools

| Tool | Use |
|---|---|
| `rasto_windows`, `rasto_tabs` | What can be recorded: window/screen titles, or tabs of the browser on Rasto's debugging port (headless works) |
| `rasto_record` | Start: `feature` (`.feature` or `.md` guide), `steps` (Gherkin text) or `testrail` (`C101,C102` or `R100`), and `window`, `tab` or `api: true`; optional `subject`, `config`, `run` (TestRail), `hud: false` (unattended) |
| `rasto_request` | API recording: send a request through Rasto, logged under the step current when sent; returns the real response; `expect` a status for negative tests |
| `rasto_exchange` | API recording: log a call you made yourself |
| `rasto_note` | A one-line note on the step on screen: in the video, step log, report and TestRail |
| `rasto_control` | `next`, `previous`, `pause`, `pass`, `fail`, `blocked`, `done` (guides), `stop` |
| `rasto_status` | Current case and step, results, the saved file, TestRail posting state, `lastSave`, `error` |
| `rasto_config` | Read or change settings (e.g. `browser.port`, `output.root`); TestRail and Rumo settings are read only: the user sets them with `rasto config set …` in a terminal |
| `rasto_post` | After saving: post the recording to a TestRail run, or send it to Rumo |
| `rasto_unsaved` | Recordings that did not finish saving; `retry` after a failed save |
| `rasto_recordings` | Recent recordings (`limit`, `filter`: text, case id or `fail`) |
| `rasto_evidence` | Per case and step of a recording: time, result, notes, console errors, failed requests (an API recording: its calls with the start of their bodies), clips, report path |
| `rasto_frames` | JPEGs from a video or recording, `at` seconds, around a `step`, or `every` N seconds (not for API recordings) |

## Rules

- A result always has a reason: before `fail` or `blocked`, add a `rasto_note` that says what you saw ("Expected the
  order confirmation; got a blank page"). Before `pass` on a step that checks something, note what you checked.
- Fail on the step where it went wrong: move there with `next` first, so the video and report point at it.
- Bug reports state only what the evidence shows. Separate what you observed from what you suspect.
- Never put secrets, passwords or personal data in notes: they go into the video and TestRail.
- You can't lower privacy (keep secrets in the .har, stop blurring, record a window or screen with no HUD): Rasto asks
  the person in a confirm window. Don't ask them to allow it unless they asked for it.
- On Wayland, record a browser tab (`tab`) or an API recording. A window needs `pick: true`, which opens the system
  picker on the person's screen: only when they asked for a window recording.
- Check a video's frames before telling the user it is safe to share. Blurring is best effort.
