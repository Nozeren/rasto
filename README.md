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
  file with secrets removed, clicks and typing in the video, password and card fields blurred.
- **Cases from where you keep them:** pasted steps, a `.feature` file, or TestRail, with results posted back.

![The report: what went wrong first, then the video beside the steps](docs/screenshots/report.png)

## Privacy

- **Local.** Rasto runs on your computer, has no account and no telemetry. It sends data only to the TestRail or Rumo
  (a BDD test management app) you set up, when you post to them.
- **Secrets in the network log** (cookies, tokens, passwords, API keys, card numbers) are replaced with `REDACTED`.
- **Blur is best effort.** In browser-tab recordings, the password, card, bank and ID fields Rasto recognises are
  pixelated. Fields with neutral names, embedded payment forms and window recordings are not. Record test accounts
  and test cards, and watch a video before you share it.
- **The browser's debugging port**, needed only for the browser extras, lets any program on your computer control
  that browser. Use a separate browser profile for testing.
- **Remote control** for scripts is off by default and listens only on your computer, with a token only you can read.

Details: [Browser](docs/browser.md#sensitive-fields), [Security](SECURITY.md).

## Install

Download the file for your computer from the [latest release](https://github.com/Nozeren/rasto/releases/latest).
There is nothing else to install.

- **Windows:** the `.exe`. Run the installer; if SmartScreen warns, **More info** → **Run anyway**. Start Rasto from
  the Start menu.
- **macOS** (Apple silicon): the `.dmg`. Drag **Rasto** into **Applications**. macOS blocks it once: right-click Rasto
  → **Open** → **Open**. Your first recording asks for **Screen Recording** permission; allow it, then quit and reopen
  Rasto.
- **Linux:** the `.AppImage`. `chmod +x` it and run it. Under Wayland, recording a window can give no picture; Rasto
  says so, and recording a [browser tab](docs/browser.md#window-or-browser-tab) works instead.

The builds aren't signed with a paid developer certificate, which is why macOS and Windows warn once.

## Quick start

Your first recording, in about two minutes. To try it without your own app, open
`https://the-internet.herokuapp.com/login` in your browser, a public practice site for testers.

1. **Load a test.** In Rasto's first screen, **① Cases**, click **paste steps**, paste these three lines and click
   **Use these steps**:

   ```gherkin
   Given I open the-internet.herokuapp.com/login
   When I sign in as tomsmith with the password SuperSecretPassword!
   Then I see "You logged into a secure area!"
   ```

   Each line is a step: Given (the starting point), When (what you do), Then (what you should see). Write your own
   tests the same way; the words don't have to match anything. Click **Next** (bottom right).

   <img src="docs/screenshots/cases.png" width="640" alt="① Cases: a test loaded, with its steps, and the queue">
2. **Pick what to record.** In **② What to record**, click the card of your browser window. The preview shows the
   video as it will look, step label included. Click **Next**.
3. **Save to.** In **③ Save to**, the defaults are fine for a first try. The video goes to your Desktop folder
   (`C:\Users\<you>\Desktop` on Windows, `~/Desktop` on macOS and Linux), in two folders named by **Subject** and
   **Config**. Click **● Start recording**.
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
   It holds videos up to 25 MB; with a longer one, send the `.mp4` too.

   <img src="docs/screenshots/done.png" width="640" alt="Done: the saved file and each case's result; the warning sign means a case failed">

Next: [record several cases and post them to TestRail](docs/testrail-and-rumo.md#recipe-record-several-cases-and-post-them-to-testrail),
or read [Using Rasto](docs/using-rasto.md) for queues, Examples rows, Background steps, notes and History.

## What you get back

```
Desktop/checkout/staging_chrome/
  03_C101-C102_fail.mp4       the video: steps as chapters and subtitles
  03_C101-C102_fail.html      the report: send this one
  03_C101-C102_fail.json      the step log: each step with its time, notes, console errors
  03_C101-C102_fail.har       the network log, when that option is on
  03_C101-C102_fail/          a clip per case, and the last 20 s before each Fail
```

Files are named by number, case ids (from `@C101` tags or TestRail) and overall result. **🕘 History** (top right)
lists every recording; play one inside Rasto and jump to any step. More: [Recordings](docs/recordings.md).

## Optional extras

- **TestRail:** load cases and runs, and post each result with its clip and logs
  ([TestRail and Rumo](docs/testrail-and-rumo.md)).
- **Rumo**, a BDD test management app: send a saved recording to a Rumo project as a run
  ([TestRail and Rumo](docs/testrail-and-rumo.md#rumo)).
- **Browser extras:** console, network, clicks and blur, by recording a Chrome or Edge tab ([Browser](docs/browser.md)).
- **Guides:** how-to videos from a Markdown list of steps ([Guides](docs/guides.md)).

## For developers and AI agents

Everything the app does can be driven from a script or an agent, with Rasto open and **⚙ Settings → Recording →
Remote control** on.

- **Claude:** two skills teach a Claude agent to record test runs, turn a failure into a bug report, check a video for
  secrets before it is shared, and make tutorials. Install them with the MCP server as a plugin, no clone needed:
  `/plugin install rasto --marketplace Nozeren/rasto` ([Claude and other MCP clients](docs/claude.md)).
- **AI video tutorials:** an agent writes a lesson script; Rasto performs it in a hidden Chrome, voices it with an
  offline voice and edits a narrated video with zoom, cursor, callouts and captions ([Tutorials](docs/tutorials.md)).
- **CLI and HTTP API** for scripts, in this repository ([Remote control](docs/remote-control.md)).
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
| [Remote control](docs/remote-control.md) | CLI and HTTP API |
| [Claude and MCP](docs/claude.md) | Plugin, skills, MCP tools and their parameters |
| [pytest-bdd](docs/pytest-bdd.md) | Recording automated scenarios |
| [Development](docs/development.md) | Running from source, builds, screenshots, releases |

## Contributing and security

Bug reports and ideas are welcome in [Issues](https://github.com/Nozeren/rasto/issues); attach the recording's report
if you have one, after checking it for anything private. To work on the code, see [CONTRIBUTING.md](CONTRIBUTING.md).
For a security problem, see [SECURITY.md](SECURITY.md).

*Rasto* is Portuguese for "trail". [MIT](LICENSE) licensed.
