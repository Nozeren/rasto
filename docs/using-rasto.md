[Rasto](../README.md) › [Docs](../README.md#docs)

# Using Rasto

The full flow, from loading a case to History. For a first recording, the [Quick start](../README.md#quick-start) is
shorter.

- [Words used here](#words-used-here)
- [The three steps and the recording](#the-three-steps-and-the-recording)
- [Loading a case](#loading-a-case)
- [Running several cases](#running-several-cases)
- [The step label](#the-step-label)
- [Hotkeys](#hotkeys)
- [The HUD](#the-hud)
- [Notes](#notes)
- [When a recording goes wrong](#when-a-recording-goes-wrong)
- [History](#history)
- [Settings](#settings)

## Words used here

- **Case:** one test, written as steps. In a `.feature` file a case is a **Scenario**, and `@C101` above it is its id.
  Steps are written in [Gherkin](https://cucumber.io/docs/gherkin/reference/): Given (the starting point), When (what
  you do), Then (what you should see).
- **Scenario Outline** and **Examples row:** a scenario with placeholders (`<method>`) and an Examples table; each row
  is one case. Rasto records one row at a time and shows it on the step label (`C101 · Guest`).
- **Background:** steps every scenario of a file starts with, such as signing in. You can leave them out of the video
  when that setup happens off camera.
- **Recording:** one video and its files. It can hold several cases, recorded one after another from the **queue**.
- **TestRail run:** TestRail's list of tests to work through; Rasto can post each case's result to one. (The Done
  screen's **New run** just starts a new recording.)
- **Subject** and **Config:** the two folder levels recordings are saved under: what you tested and where or how
  (`checkout/staging_chrome`).
- **HUD:** the small bar that stays on top while recording, with the timer, the step and the buttons.
- **Guide:** not a test but a how-to video, from a Markdown file with numbered steps ([Guides](guides.md)).

## The three steps and the recording

The app walks you through three steps (top bar), then records:

1. **① Cases.** Type a TestRail case (`C1234`) or run (`R100`) and press Enter, or *open a .feature file* /
   *paste steps*. For a TestRail run, filter and click a test. On the case card pick the **Examples row** (or **+ Add
   all rows**), untick **Include Background steps** if the setup happens off camera, and **+ Add to queue**. The queue
   on the right is the recording order (↑ ↓ ✕).

   ![Cases: a scenario outline loaded, both Examples rows in the queue](screenshots/cases.png)
2. **② What to record.** Click the card of the window, screen or browser tab to record (filter by name). The
   **Preview** shows exactly what the video will look like, step label included. Which to pick:
   [window or browser tab](browser.md#window-or-browser-tab).

   ![What to record: a browser tab picked, the preview with the step label](screenshots/source.png)
3. **③ Save to.** Set **Subject** and **Config** (recent values are suggested); the full file name is shown. Optionally
   a **TestRail run** to post the results to (see [TestRail](testrail-and-rumo.md)). Click **● Start recording**.

   ![Save to: subject, config, folder, TestRail run and the file name](screenshots/save.png)
4. **Recording.** After a short countdown, the main window hides and a small [HUD](#the-hud) stays on top. Switch to
   the app you are testing and step through with the [hotkeys](#hotkeys) or the HUD buttons. Close each case with
   Pass, Fail or Blocked: the result flashes in the video for 2 s and the next case starts at step 1. After the last
   one the recording stops by itself (or press **Stop** any time).
5. **Done.** The file name, size, console and network counts and per-case results are shown. **Show in folder** shows
   the `.mp4` with its `.json` step log, `.html` report and clips folder next to it (see
   [Recordings](recordings.md)). With a **TestRail run** set in ③, each case's result is then posted to it; the
   Done screen lists how each case went, with **Try again** if some failed. **Send to Rumo** appears when Rumo is set
   up (see [Rumo](testrail-and-rumo.md#rumo)). **Record the same cases again** (e.g. in another config) or **New run**.

   ![Done: the saved file, console and network counts, and each case's result](screenshots/done.png)

Keep the address bar in a window recording: it is usually the evidence (`staging.example.com` vs `example.com`). A
browser tab recording shows the page only, without the address bar; the URLs are then in the network `.har` and the
report instead.

## Loading a case

**① Cases** has one box and three links under it:

- **The box:** type a TestRail case (`C1234` or `1234`) or run (`R100`) and press Enter or **Load**. A run lists its
  tests with their status; filter and click one. Needs TestRail access (see [TestRail](testrail-and-rumo.md)).
- **open a .feature file or a guide (.md):** pick the scenario. The case id comes from its `@C<id>` tag (`@C103`).
- **paste steps:** paste a Scenario, just `Given` / `When` / `Then` lines, or a Markdown [guide](guides.md), then
  **Use these steps**. Each step line must start with Given, When, Then, And or But.
- **open a tutorial script (.json):** see [AI video tutorials](tutorials.md#from-the-app).

A **Scenario Outline** shows its Examples table: pick the row to record; placeholders are filled in and the step label
shows the row (`C101 · Guest`). **Include Background steps** adds the Background as its own section above the
Scenario, numbered separately in the list and on the step label (`Background 2/4`, then `Step 1/10`). Its default is in
⚙ Settings → Recording. The case can't be changed while recording.

How TestRail cases become steps: [TestRail](testrail-and-rumo.md#loading-cases-from-testrail).

## Running several cases

1. Load a case, pick its Examples row, **+ Add to queue**. Repeat for every case (reorder with ↑ ↓, ✕ removes). With
   an empty queue, the loaded case is recorded on its own.
2. **Start recording**, step through, and close each case with **Pass / Fail / Blocked** (buttons or hotkeys).
3. After the last result the recording stops by itself.

The whole queue becomes one recording: one video, one step log, one report, plus a clip per case
([Recordings](recordings.md)).

## The step label

The screen is drawn onto a canvas with the **step label** on it, and the canvas is what gets recorded, so the current
step is part of the video. The label is a small card in a bottom corner, sized to the video so it reads the same at
any resolution:

- first line: the case (`C101 · Guest`), its progress (one segment per step: done, now, next), the step number (`2/3`,
  or `Background 1/2`) and, in a tab recording, the last click or typing;
- second line: the step itself, big (`When I open the second login page`).

On **Pass / Fail / Blocked** the card turns green, red or amber for 2 s and keeps the step it happened on (`FAILED at
3/3 · Then I see the order confirmation`), with what comes next (`next: C102` or `end of run · 1 passed, 1 failed`).

**⚙ Settings → Recording → Step label** picks its corner (bottom left or right); in a tab recording, a click that lands
under the card moves it to the other corner, so it doesn't hide what's being used. A guide keeps its own bar (see
[Guides](guides.md)). The step list in the app highlights the current step; clicking a step jumps to it.

## Hotkeys

| Do | macOS | Windows / Linux |
|---|---|---|
| Next / previous step | ⌃⌥→ / ⌃⌥← | Ctrl+Alt+Right / Left |
| Pause / resume (paused time isn't recorded) | ⌃⌥P | Ctrl+Alt+P |
| Close the case: Pass / Fail / Blocked | ⌃⌥1 / ⌃⌥2 / ⌃⌥3 | Ctrl+Alt+1 / 2 / 3 |
| Add a note to the step on screen | ⌃⌥N | Ctrl+Alt+N |

The hotkeys are global: they work while the browser has focus. Change them in **⚙ Settings → Hotkeys**: **Change**,
then press the new combination (it must include Ctrl, Alt or Cmd; Esc cancels). A combination already taken by another
app is refused and the old one kept; if one can't be registered at start, Rasto says which. They are saved in
`settings.json` in the app's user-data folder.

## The HUD

Recording starts after a countdown on the HUD (3 s by default, set in ⚙ Settings → Recording; 0 starts at once; ■
cancels it). The HUD shows the timer, the case, the current step and the buttons. Drag it anywhere; ⤢ brings the main
window back. It is kept out of the recording on macOS and Windows; on Linux, record a window rather than the whole
screen. A browser tab recording has no HUD and no countdown: use the hotkeys.

![The recording HUD: timer, case, current step and the Pass / Fail / Blocked buttons](screenshots/hud.png)

Rasto runs as a single instance: launching it again focuses the running one, or its HUD while recording.

## Notes

⌃⌥N / Ctrl+Alt+N (or ✎ on the HUD, or the box under the step list) adds a note to the step on screen: "button
misaligned", "retried, it worked the second time". The HUD grows a text box (Enter adds, Esc cancels); click back into
the browser afterwards. A note shows above the step label for 4 s and is kept under its step in the step log
(`"notes": [{ "at": "00:12.3", "text": "…" }]`), in History, the HTML report and the TestRail comment. Scripts and
agents add them through [remote control](remote-control.md) (`rasto-remote note`, MCP `rasto_note`).

## When a recording goes wrong

- **The window or tab goes away**, or the capture can't be written: Rasto stops, saves what it has and says why on
  the Done screen.
- **Closing a window or quitting while recording** asks first: **Keep recording** or **Stop and save**.
- **A window that gives no picture** (on Linux with Wayland, screen sharing can deliver nothing) is detected within a
  few seconds of picking it, instead of recording nothing; record the browser tab instead.
- **A failed save** says the recording is safe and offers **Try again**, keeping the final step log and the `.har`.
- **A crash**: the capture is written to disk as it is recorded, so nothing is lost if Rasto crashes or is killed; on
  the next start the Cases screen offers to **Save it** or **Discard** it (see
  [How a recording is saved](recordings.md#how-a-recording-is-saved)).

## History

**🕘 History** (top right) lists every recording under the parent folder, newest first and grouped by day, with the
result of each case. Filter by case, subject, config, file or result (guides and tutorials have their own filters).
Pick one to **play it inside Rasto**; click any step to jump the video to that moment. **Open report** opens its
`.html` report (and writes one for recordings made before reports existed). **Load these cases** reloads the
recording's cases from TestRail (same Examples row) into the queue to record them again, e.g. in another config.

Above the video, the recording's evidence: console errors and warnings, requests and how many failed (**Show .har**
opens it), clicks and typing, clips. **Clips** play in the same player (**Back to the whole recording** returns).
Under each step, a folded line sums up what happened while it was on screen (`2 errors · 1 of 7 requests failed ·
3 click / typings`); unfold it for each console error and warning, failed request and action, with its time: click the
time to jump the video there.

![History: a recording with its evidence, the video and its clips](screenshots/history.png)

![History: the steps of a failed case, unfolded to its clicks, typing, console errors and the failed request](screenshots/history-steps.png)

Guides show a **GUIDE** pill and rendered tutorials a **TUTORIAL** pill; a tutorial plays with its chapters.

## Settings

**⚙ Settings** (top right):

- **Hotkeys** ([above](#hotkeys)).
- **TestRail**: URL, user and API key, **Test connection** ([TestRail](testrail-and-rumo.md)).
- **Rumo**: address, project and API token ([Rumo](testrail-and-rumo.md#rumo)).
- **Recording**: the parent folder (default `~/Desktop`), the size limit (50 MB), the countdown (3 s), the step label
  corner, the Background default, clips and the failure clip, and **Remote control** for scripts and agents.
- **Browser**: the debugging port (9222), sensitive fields, clicks and typing, console, network and secrets
  ([Browser](browser.md)).

![Settings: recording and browser options](screenshots/settings.png)

The app follows the system's light or dark theme, works from the keyboard (a visible focus outline, focus moves into
each view that opens), announces recording state and errors to screen readers, and respects reduced motion.
