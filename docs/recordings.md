[Rasto](../README.md) › [Docs](../README.md#docs)

# Recordings: what Rasto saves

- [File names](#file-names)
- [What a recording leaves](#what-a-recording-leaves)
- [The step log](#the-step-log)
- [Chapters and subtitles](#chapters-and-subtitles)
- [The report](#the-report)
- [Clips](#clips)
- [How a recording is saved](#how-a-recording-is-saved)
- [API recordings](#api-recordings)

## File names

Recordings are saved under the parent folder (⚙ Settings → Recording, `~/Desktop` by default), in two levels of
folders you set in **③ Save to** and that are remembered between runs:

```
<parent>/<subject>/<config>/<seq>_<cases>_<overall>.mp4
~/Desktop/checkout/staging_chrome/04_C101.guest-C102_fail.mp4
```

| Part | Rule |
|---|---|
| `subject` | What you tested, e.g. `checkout` |
| `config` | Where or how, e.g. `staging_chrome` |
| `seq` | One more than the highest `NN_` already in the folder (`03a_…` counts as 3) |
| `cases` | Case ids joined with `-`; an Examples row is added after a `.` (`C101.guest`) |
| `overall` | `fail` if any case failed, else `incomplete` if stopped before a case got its result, else `blocked` if any was blocked, else `pass`; `no-result` when the run was stopped before any case got one (`result` in recordings made up to 0.4, which still open) |

A guide is saved as `<seq>_<title>.mp4` (see [Guides](guides.md)).

## What a recording leaves

```
03_C101-C102-C103_fail.mp4          the video, with the steps as chapters and subtitles
03_C101-C102-C103_fail.json         the step log (console per step, clips, network summary)
03_C101-C102-C103_fail.html         the report, to share (below)
03_C101-C102-C103_fail.har          the network, when ⚙ Settings → Browser → Network is on
03_C101-C102-C103_fail/             the clips
  C101_pass.mp4                     one per case (runs with several cases)
  C102_fail.mp4
  C102_fail_last-20s.mp4            the last 20 s before Fail
  C103_blocked.mp4
```

## The step log

The `.json` lists every case with its result and each step with its time in the video (`"at": "01:23.4"`), so a
reviewer can jump straight to a step. Depending on what was on, a step also holds its notes, console messages and
clicks and typing (see [Browser](browser.md)), and the log has a `network` summary and the `clips`:

```json
{ "at": "00:03.2", "step": "Scenario 2/4", "text": "When I submit the form",
  "notes": [{ "at": "00:03.9", "text": "Retried, it worked the second time" }],
  "console": [{ "at": "00:04.1", "level": "error", "text": "Failed to load resource: the server responded with a status of 500 ()", "source": "https://staging.example.com/api/orders" }],
  "actions": [{ "at": "00:01.2", "kind": "click", "text": "Email" }] }
```

## Chapters and subtitles

Every step is a chapter of the MP4 (`C102 · Step 2/3: When I enter a voucher`; a guide's are its numbered steps), so
VLC, QuickTime, IINA, mpv and video sites list the steps and jump to them, and the same text is a subtitle track
(`Steps`) that can be turned on in any player. The file explains itself without Rasto.

## The report

![The report: what went wrong first, then the video beside the steps](screenshots/report.png)

The `.html` is the one file to send to a developer: it opens offline in any browser, no Rasto needed. It starts with
**what went wrong**: each failed or blocked case, the step that was on screen when it was marked, the earlier step the
errors start in when there is one (the cause often shows a step or two before the check that fails), and the console
errors and failed requests, with **Watch the failure** to play the moments before it. An **Environment** block lists
the subject, config, date, length, what was recorded and the Rasto version. A run stopped before its results says so
("Stopped early: no result"), never "passed".

Below, the video sits beside the steps (passed cases folded): click any time to jump the video there. Its controls are
under the picture, so the step label in the frame is never covered. Under each step are its clicks and typing, console
errors and warnings and failed requests. **Next failure** scrolls to the next step with an error or a failure.
**Copy summary** copies the cases, steps and errors as Markdown for a ticket. **Files** has the step log and the `.har`
inside the report, to download. The report follows the system's light or dark look and prints with everything unfolded.

Size limits: the video is embedded up to 25 MB; a longer one plays from the `.mp4`, so send that too. A `.har` over
15 MB stays next to the video instead of inside the report.

It shows only what the step log and the `.har` hold, so secrets masked there stay masked, and text from the page under
test can't run in it. History's **Open report** writes one for recordings made before reports existed.

## Clips

With several cases in a recording, each case also gets its own MP4, from its first step to its result (the 2-second
result flash included). Every failed case also gets the last seconds before **Fail** as its own clip, the part a bug
report needs (when the case is longer than that). Clips carry their own step subtitles.

Both are set in ⚙ Settings → Recording: **Clips** (on by default) and **Failure clip** (20 s by default; 0 turns it
off). The step log lists them under `clips` with where they are in the video. A guide gets no clips.

## How a recording is saved

1. The chosen screen, window or tab is captured at 15 fps into a WebM that is written to disk as it is recorded (a
   chunk a second, in `unsaved/` in the app's user-data folder), next to a copy of the step log updated every 2 s. A
   long recording costs no memory, and nothing is lost if Rasto crashes or is killed: on the next start the Cases
   screen offers to **Save it** (into the folder it was going to, with the step log as it was) or **Discard** it.
2. On **Stop**, it is compressed with ffmpeg (bundled with Rasto, nothing to install) to H.264 at 10 fps, at most
   1600 px wide; if that is above the size limit (⚙ Settings → Recording, 50 MB by default), again smaller. A real
   4.5-minute 2560×1440 screen recording at 60 fps became 3.2 MB (from 87.7 MB).

   <details><summary>The two presets</summary>

   | Preset | Max width | fps | H.264 CRF | Used when |
   |---|---|---|---|---|
   | A | 1600 px | 10 | 28 | always first |
   | B | 1280 px | 10 | 32 | only if A is above the size limit |

   </details>
3. The MP4 is written to the output folder, then a quick copy pass (no re-encoding) adds the steps as chapters and as
   a subtitle track, the clips are cut and the report is written. The WebM is deleted once everything is saved. If
   compression fails, the WebM is kept (and offered again on the next start), and the Done screen offers **Try
   again**.

Where the user-data folder is: [Platform notes](platforms.md).

## API recordings

An API recording is the evidence of a backend test: the same cases, steps, Pass / Fail / Blocked and notes as a video,
but no video. Under each step are the HTTP calls made while it was current: method, URL, status, time, request and
response headers and bodies. An agent starts one with `rasto_record` and `api: true` and sends its requests with
`rasto_request` ([Claude](claude.md)); the [pytest plugin](pytest-bdd.md) records scenarios that never open a browser
this way; a script uses [`/record`, `/request` and `/exchange`](remote-control.md#http-api). While it runs, the main
window shows the case, the step, the step's calls as they come and the Pass / Fail / Blocked / Next buttons, so a
person can drive it too.

It is named like any recording and leaves:

```
05_C201-C202_fail.json              the step log, "kind": "api": each step with its calls (index, time, status, ms)
05_C201-C202_fail.har               every call with headers and bodies (up to 1 MB each), by index
05_C201-C202_fail.html              the report: each step's calls, failed ones open, JSON pretty-printed
```

```json
{ "at": "00:06.9", "step": "Step 2/3", "text": "When I ask for an item that does not exist",
  "notes": [{ "at": "00:06.9", "text": "Item 404 should answer 404 with an error message" }],
  "exchanges": [{ "index": 4, "at": "00:06.9", "method": "GET", "url": "https://staging.example.com/api/items/404",
                  "status": 404, "ms": 31, "failed": true }] }
```

Times are from the start of the recording; a call is under the step that was current when it was sent. A call fails
when its status is 400 or more, or when there was no response (`status` 0 and an `error`) or its body didn't finish.
A call sent with `expect` (a negative test, `expect: 404`) fails when its status isn't one of those instead; the log
keeps `"expect": [404]` and the report shows "expected 404" with a check mark (a cross when it wasn't met). Scenarios without a `@C` tag are named `S1`, `S2`… by
their order in the feature.

Secrets are masked before anything is stored, with the `.har` rules:

- credential headers: Authorization, Cookie, API keys, and any header whose name has authorization, token, secret,
  session, cookie or api-key in it (`X-Authorization`, `X-Forwarded-Authorization`…);
- a user and password in a URL;
- values, or arrays of values, whose name looks like a password, token, secret or key (`key`, `api_key`, `sig`,
  `client_secret`…) in query strings, `#k=v` fragments (OAuth implicit tokens, also in a `Location`), form,
  multipart and JSON bodies (also in a body cut at 1 MB, and with `\u`-escaped names) and error messages;
- an OAuth `code` in query strings and form bodies;
- whole: a multipart part whose name can't be read for sure, and an `application/jwt` body. Binary multipart parts
  are kept as their size only. A body with no type, or `text/plain` / `octet-stream`, is checked as a form,
  multipart or JSON rather than kept as it is.

⚙ Settings → Browser → Secrets ("Keep cookies, tokens and passwords") turns that off, as for a `.har`.

If saving fails, the Done screen offers Try again; the calls are kept until the next recording starts or Rasto quits.
If the window crashes during an API recording, its calls so far are saved as `NN_api-unsaved.har` in the output
folder (there are no steps left to put them under).

History shows it with an **API** pill and the calls under each step. Posting to TestRail attaches the step log, the
`.har` and the report (no clips); the result's comment lists each step's calls. Sending to Rumo sends the results; Rumo
attaches only the files the step log names, and an API step log names none, so the step log, the `.har` and the report
stay with the recording.
