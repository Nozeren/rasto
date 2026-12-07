<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/wordmark-dark.png">
    <img src="docs/wordmark-light.png" alt="Rasto" width="300">
  </picture>
</h1>

**Rasto records your manual tests as evidence: a short video with the current test step on screen, a log of every
step, and one report file to send to a developer. No video editing.**

For manual testers and QA leads who need to show what they tested, where, and what happened. Unlike a plain screen
recorder, Rasto knows which step of the test you are on: the step is in the video, its time is in the log, and a
failure comes with the errors just before it. A free desktop app for macOS, Windows and Linux.

**Status:** early (version 0.x). Known limits: the builds are unsigned, there is no Intel Mac build,
and on Linux the recording bar isn't hidden from whole-screen recordings ([platform notes](docs/platforms.md)).

[Install](#install) · [Quick start](#quick-start) · [Privacy](#privacy) ·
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
- **What the browser saw** (Chrome or Edge, optional): console errors under each step, the network log as a `.har`
  file with secrets removed and, in browser-tab recordings, clicks and typing in the video and password and card
  fields blurred ([Browser](docs/browser.md)).
- **Backend tests leave evidence too.** An API recording has the same cases, steps and results with no video: each
  step lists the HTTP calls made during it, secrets masked, from the pytest plugin or an agent sending its requests
  through Rasto ([API recordings](docs/recordings.md#api-recordings)).
- **Cases from where you keep them:** pasted steps, a `.feature` file, or TestRail, with results posted back
  ([TestRail](docs/testrail-and-rumo.md)). Recordings can also go to Rumo, a BDD test management app
  ([Rumo](docs/testrail-and-rumo.md#rumo)), and Markdown how-tos become [guides](docs/guides.md).

![The report: what went wrong first, then the video beside the steps](docs/screenshots/report.png)

## Privacy

- **Local.** Rasto runs on your computer, has no account and no telemetry. It sends data only to the TestRail or Rumo
  (a BDD test management app) you set up, when you post to them.
- **A window recording blurs nothing.** Everything on screen, typed text included, is in the video and in the report
  that embeds it. Use test accounts and test data, or record a browser tab instead.
- **Blur is best effort.** In browser-tab recordings, the password, card, bank and ID fields Rasto recognises are
  pixelated. Fields with neutral names and embedded payment forms are not. Watch a video before you share it.
- **Secrets in the network log** (cookies, tokens, passwords, API keys, card numbers), when you turn that log on, and
  in API recordings, are replaced with `REDACTED`.
- **The browser's debugging port**, needed only for the browser extras, lets any program on your computer control
  that browser. Use a separate browser profile for testing.
- **Remote control** for scripts is off by default and listens only on your computer, with a token only you can read.

Details: [Browser](docs/browser.md#sensitive-fields), [Security](SECURITY.md).

## Install

Download the file for your computer from the [latest release](https://github.com/Nozeren/rasto/releases/latest).
There is nothing else to install.

- **Windows:** `Rasto.Setup.<version>.exe`. Run the installer; if SmartScreen warns, **More info** → **Run anyway**.
  Start Rasto from the Start menu.
- **macOS** (Apple silicon): `Rasto-<version>-arm64.dmg`. Drag **Rasto** into **Applications**. macOS blocks it once:
  right-click Rasto → **Open** → **Open**. Your first recording asks for **Screen Recording** permission; allow it,
  then quit and reopen Rasto.
- **Linux:** `Rasto-<version>.AppImage`. `chmod +x` it and run it. Under Wayland, recording a window can give no
  picture; Rasto says so, and recording a [browser tab](docs/browser.md#window-or-browser-tab) works instead.

The builds aren't signed with a paid developer certificate, which is why macOS and Windows warn once. A work computer
that blocks unsigned installers needs IT to allow it, or [run from source](docs/development.md#run-from-source).

## Quick start

Your first recording, in about two minutes. To try it without your own app, open
`https://the-internet.herokuapp.com/login` in your browser, a public practice site for testers, and leave it open. If
it is down, any web page will do: the steps are only labels.

1. **Load a test.** In Rasto's first screen, **① Cases**, click **paste steps**, paste these three lines and click
   **Use these steps**:

   ```gherkin
   Given I open the-internet.herokuapp.com/login
   When I sign in as tomsmith with the password SuperSecretPassword!
   Then I see "You logged into a secure area!"
   ```

   Each line is a step: Given (the starting point), When (what you do), Then (what you should see). Write your own
   tests the same way; the words don't have to match anything. The test is now loaded: with nothing in the queue,
   Rasto records it on its own, so you don't need **+ Add to queue** (that is for recording several tests in one go).
   Click **Next** (bottom right).

   <img src="docs/screenshots/first-test.png" width="640" alt="① Cases: the three pasted steps loaded as a test">
2. **Pick what to record.** In **② What to record**, click the card of your browser window; each card shows the
   window's title and a picture of it. The preview shows the video as it will look, step label included. This records
   everything in that window and blurs nothing, so use test data. Click **Next**.
3. **Save to.** In **③ Save to**, the defaults are fine for a first try. **Subject** (what you test) and **Config**
   (where or how) name two folders inside your Desktop folder: `C:\Users\<you>\Desktop` on Windows (or your OneDrive
   Desktop, if Windows keeps it there), `~/Desktop` on macOS and Linux. The full path is shown. Click
   **● Start recording**.
4. **Test.** After a 3-second countdown, Rasto's window hides and a small bar stays on top (it isn't in the video).
   Step 1 is on the label. Switch to your browser and do it, then press **Next step** to move to step 2, and so on.
   On the last step, once you've checked it, press **Pass** or **Fail**: that closes the test and, as it is the only
   one, stops the recording.

   | | Windows / Linux | macOS |
   |---|---|---|
   | Next step | Ctrl+Alt+Right | ⌃⌥→ |
   | Pass / Fail | Ctrl+Alt+1 / Ctrl+Alt+2 | ⌃⌥1 / ⌃⌥2 |

   The bar has the same buttons. All hotkeys: [Using Rasto](docs/using-rasto.md#hotkeys).
5. **Send the report.** The Done screen shows the result. **Show in folder** opens the folder with the files. The
   `.html` report is one file: attach it to the bug ticket, an email or a chat message, and it opens in any browser.
   A video up to 25 MB is inside it. A longer one stays in the `.mp4`, which the report plays from the same folder:
   send both files together (a zip, or a shared folder).

   <img src="docs/screenshots/done.png" width="640" alt="Done: the saved file and each case's result; the warning sign means a case failed">

   This Done screen is from a two-test recording where one test failed, hence the warning sign and three clips.

Next:
[record several cases and post them to TestRail](docs/testrail-and-rumo.md#recipe-record-several-cases-and-post-them-to-testrail),
or read [Using Rasto](docs/using-rasto.md) for queues, Examples rows, Background steps, notes and History.

## After recording

A recording like the one in the Done screen above leaves these files (with the default 20-second failure clip):

```
Desktop/checkout/staging_chrome/
  01_C1042.2-C1042.3_fail.mp4     the video: steps as chapters and subtitles
  01_C1042.2-C1042.3_fail.html    the report: send this one
  01_C1042.2-C1042.3_fail.json    the step log: each step with its time, notes, console errors
  01_C1042.2-C1042.3_fail.har     the network log, when that option is on
  01_C1042.2-C1042.3_fail/        the clips:
    C1042.2_pass.mp4                one per test
    C1042.3_fail.mp4
    C1042.3_fail_last-20s.mp4       and the last 20 s before each Fail
```

Files are named by a number, the case ids (from `@C1042` tags or TestRail, `.2` for an Examples row) and the overall
result. **🕘 History** (top right)
lists every recording; play one inside Rasto and jump to any step. More: [Recordings](docs/recordings.md).

## For developers and AI agents

Everything the app does can be driven from a terminal, a script or an agent, without opening its window: Rasto starts
by itself, hidden, when a command or tool needs it.

- **Claude:** two skills teach a Claude agent to record test runs, turn a failure into a bug report, check a video for
  secrets before it is shared, and make tutorials. Install them with the MCP server as a plugin, no clone needed:
  `claude plugin marketplace add Nozeren/rasto` and `claude plugin install rasto@rasto`
  ([Claude and other MCP clients](docs/claude.md)).
- **AI video tutorials:** an agent writes a lesson script; Rasto performs it in a hidden Chrome, voices it with an
  offline voice and edits a narrated video with zoom, cursor, callouts and captions ([Tutorials](docs/tutorials.md)).
- **From the terminal:** `rasto record --api --steps …`, `rasto request`, `rasto config set …`, `rasto stop`: the
  `rasto` command and an HTTP API, in this repository ([From the terminal](docs/remote-control.md)).
- **pytest-bdd:** a plugin records every browser scenario with the step label following the test
  ([pytest-bdd](docs/pytest-bdd.md)).

Rasto has no AI of its own; the agent brings it.

## Docs

| Doc | For |
|---|---|
| [Using Rasto](docs/using-rasto.md) | Words used, the full flow, queue, step label, hotkeys, notes, History, Settings |
| [Recordings](docs/recordings.md) | File names, step log, chapters, the report, clips, how a video is saved |
| [Browser](docs/browser.md) | Window or tab, debugging port, console, network, headless, blur, clicks and typing |
| [Platform notes](docs/platforms.md) | macOS, Windows and Linux differences |
| [TestRail and Rumo](docs/testrail-and-rumo.md) | Access, a recipe, loading cases, posting results, sending to Rumo |
| [Guides](docs/guides.md) | How-to videos from Markdown |
| [Tutorials](docs/tutorials.md) | AI video tutorials, Piper and Chrome setup, `npm run tutorial` |
| [From the terminal](docs/remote-control.md) | The `rasto` command (start, config, record, evidence) and the HTTP API |
| [Claude and MCP](docs/claude.md) | Plugin, skills, MCP tools and their parameters |
| [pytest-bdd](docs/pytest-bdd.md) | Recording automated scenarios |
| [Development](docs/development.md) | Running from source, builds, screenshots, releases |

## Contributing and security

Bug reports and ideas are welcome in [Issues](https://github.com/Nozeren/rasto/issues); attach the recording's report
if you have one, after checking it for anything private. To work on the code, see [CONTRIBUTING.md](CONTRIBUTING.md).
For a security problem, see [SECURITY.md](SECURITY.md).

*Rasto* is Portuguese for "trail". [MIT](LICENSE) licensed.
