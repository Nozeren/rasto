<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/wordmark-dark.png">
    <img src="docs/wordmark-light.png" alt="Rasto" width="300">
  </picture>
</h1>

**Rasto records your manual tests as evidence: a short video with the current test step on screen, a log of every
step, and one report file to send to a developer. No video editing.**

For manual testers and QA leads who need to show what they tested, where, and what happened. A free desktop app for
macOS, Windows and Linux; it runs on your computer and sends nothing anywhere unless you set up TestRail or Rumo.
*Rasto* is Portuguese for "trail".

[![CI](https://github.com/Nozeren/rasto/actions/workflows/ci.yml/badge.svg)](https://github.com/Nozeren/rasto/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/Nozeren/rasto)](https://github.com/Nozeren/rasto/releases)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Install](#install) · [Quick start](#quick-start) · [What you get back](#what-you-get-back) ·
[Developers and AI agents](#for-developers-and-ai-agents) · [Docs](#docs)

![A recording made by Rasto: the current step on the label, clicks and typing shown, then PASSED and FAILED](docs/demo.gif)

## What you get

- **The step in the video.** Rasto records a window, a screen or a browser tab with the current test step on a label
  in the corner, so anyone watching knows what was being tested at every moment.
- **Pass, Fail or Blocked with one hotkey.** Queue several test cases and record them in one go; each result flashes
  in the video and the next case starts. Add notes to a step as you go.
- **A step log** with the time of every step. The steps are also chapters and subtitles of the MP4.
- **One report to send.** An `.html` file that opens with what went wrong and the errors just before it, then the
  video beside every step. It opens offline in any browser.
- **What the browser saw** (Chrome or Edge): console errors under each step, the network as a `.har` file with secrets
  removed, clicks and typing in the video, password and card fields blurred.
- **Cases from where you keep them:** pasted steps, a `.feature` file, or TestRail, with results posted back.

![The report: what went wrong first, then the video beside the steps](docs/screenshots/report.png)

## Install

Download the file for your computer from the [latest release](https://github.com/Nozeren/rasto/releases/latest).
There is nothing else to install.

| OS | File | First launch |
|---|---|---|
| macOS (Apple silicon) | `Rasto-0.2.0-arm64.dmg` | Drag **Rasto** into **Applications**. macOS blocks it once: right-click Rasto → **Open** → **Open** (or System Settings → Privacy & Security → **Open Anyway**). |
| Windows | `Rasto.Setup.0.2.0.exe` | Run the installer. If SmartScreen warns, **More info** → **Run anyway**. Start Rasto from the Start menu. |
| Linux | `Rasto-0.2.0.AppImage` | `chmod +x Rasto-0.2.0.AppImage && ./Rasto-0.2.0.AppImage` |

The builds are not signed with a paid developer certificate, which is why each OS warns once. There is no Intel Mac
build yet; on an Intel Mac, [run from source](docs/development.md).

On macOS, the first recording asks for **Screen Recording** permission (step ② in the app links to the setting); allow
it, then quit and reopen Rasto. Windows and Linux ask for nothing. More in [Platform notes](#platform-notes).

**Newer than the release:** 0.2.0 (October 2026) doesn't have Send to Rumo, AI video tutorials, the Claude skills and
plugin, the accessibility work or the improved blur yet. For those,
[run from source](docs/development.md#run-from-source) until the next release.

## Quick start

Your first recording, in about two minutes. You need only Rasto and the app you want to test, open in any browser.

1. **Load a test case.** In **① Cases**, click **paste steps** and paste a test, then **Use these steps**:

   ```gherkin
   Given I open the sign-in page
   When I sign in with a test account
   Then I see my home page
   ```

   This is [Gherkin](https://cucumber.io/docs/gherkin/reference/), plain sentences that start with Given (the
   starting point), When (what you do) and Then (what you should see). Write your own the same way, one step per line.
   The same test is in [`examples/first-test.feature`](examples/first-test.feature), and a full `.feature` file or a
   TestRail case loads here too. Click **Next**.
2. **Pick what to record.** In **② What to record**, click the card of your browser window. The **Preview** shows
   exactly what the video will look like, step label included. Click **Next**.
3. **Name it.** In **③ Save to**, set **Subject** (what you test, e.g. `login`) and **Config** (where, e.g.
   `staging_chrome`). The video goes to `~/Desktop/<subject>/<config>/` and the full file name is shown. Click
   **● Start recording**.
4. **Test.** After a 3-second countdown the main window hides and a small bar, the HUD, stays on top (it isn't in the
   video). Switch to your browser, do the first step, then press the hotkey for **Next step**. At the end, press
   **Pass** or **Fail**: the recording stops by itself.

   | Do | macOS | Windows / Linux |
   |---|---|---|
   | Next / previous step | ⌃⌥→ / ⌃⌥← | Ctrl+Alt+Right / Left |
   | Pause / resume (paused time isn't recorded) | ⌃⌥P | Ctrl+Alt+P |
   | Close the case: Pass / Fail / Blocked | ⌃⌥1 / ⌃⌥2 / ⌃⌥3 | Ctrl+Alt+1 / 2 / 3 |
   | Add a note to the step on screen | ⌃⌥N | Ctrl+Alt+N |

   ![The recording HUD: timer, case, current step and the Pass / Fail / Blocked buttons](docs/screenshots/hud.png)
5. **Send it.** The Done screen shows the result. **Show in folder** shows the files; send the `.html` report.

The whole flow, with queues, Examples rows, Background steps and History, is in [Using Rasto](docs/using-rasto.md).

## Words used here

- **Case:** one test, written as steps. In a `.feature` file a case is a **Scenario**, and `@C101` above it is its id.
- **Scenario Outline** and **Examples row:** a scenario with placeholders and a table; each row is one case
  (`C101 · Guest`).
- **Background:** steps every scenario of a file starts with, such as signing in. You can leave them out of the video.
- **Recording:** one video and its files. It can hold several cases, recorded one after another from the **queue**.
- **TestRail run:** TestRail's list of tests to work through; Rasto can post each case's result to one.
- **Subject** and **Config:** the two folder levels recordings are saved under (`checkout/staging_chrome`).
- **Guide:** not a test but a how-to video, from a Markdown file with numbered steps.

## What you get back

```
~/Desktop/checkout/staging_chrome/
  03_C101-C102_fail.mp4       the video: steps as chapters and subtitles
  03_C101-C102_fail.html      the report: send this one
  03_C101-C102_fail.json      the step log: each step with its time, notes, console errors
  03_C101-C102_fail.har       the network, when that option is on
  03_C101-C102_fail/          a clip per case, and the last 20 s before each Fail
```

The report holds the video (up to 25 MB; send the `.mp4` with a longer one), the step log and the `.har`. Nothing is
lost if Rasto crashes: the video is written to disk as it is recorded and offered on the next start.

**🕘 History** (top right) lists every recording, with each case's result. Play one inside Rasto, click a step to jump
to it, and unfold a step for the clicks, console errors and failed requests during it.

![History: the steps of a failed case, unfolded to its clicks, typing, console errors and the failed request](docs/screenshots/history-steps.png)

File names, the step log, clips, the report and compression: [Recordings](docs/recordings.md).

## Window or browser tab

Rasto records a **window** (or a whole screen) of any app, or a **browser tab** read straight from Chrome or Edge.
Start with a window; switch to a tab when you want the extras.

| | Window or screen | Browser tab |
|---|---|---|
| Works with | any browser or desktop app | Chrome or Edge started with a debugging port |
| Address bar in the video | yes | no, the page only (URLs are in the `.har`) |
| Clicks and typing shown on the label | no | yes |
| Password and card fields blurred | no | yes, best effort |
| Console errors and network `.har` | yes, when the browser has a debugging port | yes |
| HUD and countdown | yes | no: use the hotkeys |
| Headless browser, nothing on screen | no | yes |

How to start the browser with a debugging port, and what each option does: [Browser](docs/browser.md).

## Optional extras

- **TestRail:** load cases and runs, and post each result with its clip, step log and `.har`
  ([TestRail](docs/testrail.md)).
- **Rumo:** send a saved recording to a Rumo project as a run, from the Done screen ([Rumo](docs/testrail.md#rumo)).
- **Guides:** how-to videos from a Markdown list of steps, with title and part cards
  ([Guides](docs/guides-and-tutorials.md#guides)).
- **Scripts and AI agents:** below.

## For developers and AI agents

Everything the app does can be driven from a script or an agent. Setup, once:

1. Clone this repository: the CLI, the MCP server and the skills live in it (the Claude plugin needs no clone).
   Tutorials, evidence and frames need Rasto [from source](docs/development.md#run-from-source) until the next
   release.
2. In Rasto, turn on **⚙ Settings → Recording → Remote control** and keep Rasto open.

**CLI.** `bin/rasto-remote.js`, plain Node:

```bash
alias rasto-remote="node path/to/rasto/bin/rasto-remote.js"
rasto-remote record checkout.feature --tab localhost:3000   # record a tab, no screen needed
rasto-remote next                                           # next | previous | pause | pass | fail | blocked | stop
rasto-remote status
```

**HTTP API.** The CLI's API on `127.0.0.1`, with a token from Rasto's `remote.json`: routes and a `curl` example in
[Remote control](docs/remote-control.md).

**Claude.** Rasto has no AI of its own; a Claude agent drives it through the MCP server, and two skills teach it to
record test runs, turn a failure into a bug report, check a video for secrets before it is shared, and make tutorials:

```bash
rasto-remote integration install claude     # MCP server + skills for Claude Code
```

Or as a plugin: `/plugin install rasto --marketplace Nozeren/rasto`. Then ask *"Record this test with Rasto:
checkout.feature, in the localhost:3000 tab"* ([Claude](docs/claude.md)).

**AI video tutorials.** An agent writes a lesson script; Rasto performs it in a hidden Chrome, voices it with an
offline voice (Piper) and edits a narrated video with zoom, cursor, callouts, captions and chapters. Check and render
from **① Cases** too ([Guides and tutorials](docs/guides-and-tutorials.md#ai-video-tutorials)).

![A frame of a rendered tutorial: a callout on the Background step, the cursor and the caption](docs/screenshots/tutorial-callout.jpg)

**pytest-bdd.** A pytest plugin records every browser scenario, the step label following the running step, closed as
pass, fail or blocked ([pytest-bdd](docs/pytest-bdd.md)):

```bash
PYTHONPATH=path/to/rasto/integrations/pytest pytest -p pytest_rasto --rasto
```

## Privacy and safety

- **Local.** Rasto runs on your computer, has no account and no telemetry. It sends data only to the TestRail or Rumo
  you set up, when you post to them.
- **Secrets in the network log** (cookies, tokens, passwords, API keys, card numbers by name) are replaced with
  `REDACTED` unless you choose to keep them.
- **Blur is best effort.** In tab recordings, fields Rasto recognises (passwords, card, bank and ID numbers) and
  anything marked `data-rasto-blur` are pixelated in the video. Fields with neutral names, embedded payment forms and
  window recordings are not. Record test accounts and test cards, and watch a video before you share it.
- **Typing** in password and secret-looking fields shows as `••••••` on the label and in the log.
- **Remote control** is off by default, listens only on this computer, and needs a token only your user can read.
- **Credentials** for TestRail and Rumo are stored encrypted with the system keychain.

Details: [Browser](docs/browser.md#sensitive-fields).

## Platform notes

| | macOS | Windows | Linux |
|---|---|---|---|
| Download | `.dmg`, Apple silicon | installer `.exe` | `.AppImage` |
| Permission | Screen Recording, then reopen Rasto | none | none |
| HUD kept out of the video | yes | yes | no: record a window, not the whole screen |
| Window recording | yes | yes | under Wayland a window can give no picture; Rasto says so, record a browser tab instead |
| Saved credentials | Keychain | system keychain | needs a secret service (GNOME Keyring, KWallet) |

Hotkeys are global, so they work while your browser has focus; change them in ⚙ Settings → Hotkeys. Without a saved
TestRail login, Rasto started from a terminal uses the `TESTRAIL_URL`, `TESTRAIL_USERNAME` (or `TESTRAIL_EMAIL`) and
`TESTRAIL_API_KEY` variables. Rasto runs as a single instance: opening it again brings the running one forward. The
app follows the system's light or dark theme, works from the keyboard and with screen readers, and respects reduced
motion.

## Docs

| Doc | For |
|---|---|
| [Using Rasto](docs/using-rasto.md) | The full flow: cases, queue, step label, hotkeys, HUD, notes, History, Settings |
| [Recordings](docs/recordings.md) | File names, step log, chapters, the report, clips, how a video is saved |
| [Browser](docs/browser.md) | Debugging port, console, network, tab and headless recording, blur, clicks and typing |
| [TestRail and Rumo](docs/testrail.md) | Access, loading cases, posting results, sending to Rumo |
| [Guides and tutorials](docs/guides-and-tutorials.md) | Markdown guides, AI video tutorials, Piper setup, `npm run tutorial` |
| [Remote control](docs/remote-control.md) | CLI and HTTP API |
| [Claude](docs/claude.md) | MCP tools, skills, plugin |
| [pytest-bdd](docs/pytest-bdd.md) | Recording automated scenarios |
| [Development](docs/development.md) | Running from source, builds, screenshots, CI and releases |

Rasto can also be opened from [thumbdeck](thumbdeck/README.md).

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/Nozeren/rasto/issues); attach the recording's report
if you have one, after checking it for anything private. To work on the code, start with
[Development](docs/development.md).

## License

[MIT](LICENSE)
