# Guides and AI video tutorials

Besides test runs, Rasto makes two kinds of how-to video:

- a **guide**: you perform the steps of a Markdown how-to while Rasto records, with each numbered step on screen;
- an **AI video tutorial**: an agent writes a lesson script, and Rasto performs it in a hidden browser, voices it and
  edits a narrated video with zoom, cursor, callouts, captions and chapters.

- [Guides](#guides)
- [AI video tutorials](#ai-video-tutorials)
  - [What you need](#what-you-need)
  - [The script](#the-script)
  - [From the app](#from-the-app)
  - [From an agent or the command line](#from-an-agent-or-the-command-line)
  - [What a render leaves](#what-a-render-leaves)

## Guides

A guide is a Markdown file: the `# ` heading is the title, each `## ` heading starts a part, each numbered line is a
step, and anything under a step (indented sub-steps, bullets, text, code blocks) is shown with it in the step list.

```markdown
# Export a report as CSV

## Find the report
1. Open Reports from the main menu
2. Filter the list by date and pick the report

## Export it
3. Click "Export", then choose CSV
4. Open the downloaded file to check the columns
```

Open it like a `.feature` (or paste it) in **① Cases**. A guide is recorded on its own: queuing one replaces the
queue. The video opens with a 3-second title card, and each part starts with a 3-second card ("Part 1 of 2" and its
heading). The banner shows the step number in a badge and the step, with `Part 2 · 5/7` (or `5/7 · title`) on the
right.

**Done** (the Pass hotkey ⌃⌥1 / Ctrl+Alt+1, or the HUD button) stops the recording on the last step; there is no Fail
or Blocked. It is saved as `<seq>_<title>.mp4` with its `.json` step log and a `.md` of chapters (the parts as
headings, each step with the time it first appears), ready to paste as video chapters. A guide gets no clips. History
marks it with a **GUIDE** pill and has a Guides filter.

From a script: `rasto-remote record guide.md --window <title>`, then `rasto-remote done` to end it; `status` says
which guide card is on screen (`card`), so a script can wait for it before acting.

## AI video tutorials

Rasto has no AI of its own. A Claude agent with the [`rasto-tutorials` skill](claude.md) plans the lesson and writes
the script; Rasto is the camera crew:

1. **Capture**: drives a headless Chrome through the script at 1920×1080 and records every action and where its
   target is on the page.
2. **Voice**: speaks each sentence of narration with [Piper](https://github.com/OHF-Voice/piper1-gpl), a free,
   offline text-to-speech engine. Each step lasts as long as its narration.
3. **Compose**: edits the MP4 (1080p, H.264 + AAC): camera zoom and pan to what each step uses, a drawn cursor with
   click ripples, callouts on the exact element, captions, intro, part, recap and end cards, chapters, and loading
   time cut.

![A frame of a rendered tutorial: a callout on the Background step, the cursor and the caption](screenshots/tutorial-callout.jpg)

Stages are cached: editing narration redoes only the voice of the sentences that changed and the edit, not the
capture.

Tutorials are for web apps, and the agent performs the steps; a human-performed mode doesn't exist yet. The sample
script in [`tutorials/rumo-first-run/`](../tutorials/rumo-first-run) is a full 4-minute lesson.

### What you need

- **Google Chrome** installed. Rasto looks in the usual places (and `/usr/bin/chromium` on Linux); set `RASTO_CHROME`
  to its path if it is elsewhere.
- **Piper** in a Python virtual environment, with at least the default voice `en_US-ryan-high`, laid out like this:

  ```
  ~/apps/piper/venv/bin/piper            (on Windows: venv\Scripts\piper)
  ~/apps/piper/voices/en_US-ryan-high.onnx
  ~/apps/piper/voices/en_US-ryan-high.onnx.json
  ```

  To install it there:

  ```bash
  python3 -m venv ~/apps/piper/venv
  ~/apps/piper/venv/bin/pip install piper-tts
  ~/apps/piper/venv/bin/python -m piper_tts.download_voices en_US-ryan-high --download-dir ~/apps/piper/voices
  ```

  `RASTO_PIPER_HOME` points Rasto at another folder with the same `venv/` and `voices/` inside. Other voices go in
  `voices/` and are picked by name (`--voice en_GB-cori-high`).
- **A throwaway copy of the app** to film: Check and Render click through it and change its data, so start each from
  a fresh instance. Never record against production.

### The script

A tutorial is one `script.json`: title, the app's address and size, off-camera setup, an intro, parts of steps (what
the narrator says, what the browser does, an optional callout) and an outro. `rasto-remote tutorial schema` (MCP
`rasto_tutorial_schema`) prints the full format with an example. A small step:

```json
{
  "id": "p1s2",
  "say": "Type what you need to do in the New task box, and press Enter.",
  "do": [{ "fill": "role=textbox[name=\"New task\"]", "text": "Buy milk" }, { "press": "Enter" }, { "waitFor": "text=Buy milk" }],
  "callout": { "target": "role=textbox[name=\"New task\"]", "text": "New task" }
}
```

A script may drive only the app it names: the app URL must be http(s), `goto` and `api` stay on its origin, api
requests don't follow redirects, and a page that ends up on another site stops the job after that action. Only render
scripts you would let click through your app. Never put real credentials or personal data in a script: it is voiced
and shown.

### From the app

In **① Cases**, **open a tutorial script (.json)**. The card shows its parts and steps and the **App URL** (change it
to film another instance without editing the script).

- **Check** runs the setup and every step in a hidden Chrome and lists each step's result: it stops at the first
  error, and every element a click, fill, hover or select uses must be exactly one visible element.
- **Render video** captures, voices and edits it in the background. A line under the top bar shows the stage and
  percent (also for renders an agent started) and offers **Open in History** when it is done.

Checks and renders run one at a time; others wait in a queue. Quitting Rasto stops a running job.

### From an agent or the command line

The [`rasto-tutorials` skill](claude.md) walks an agent through the whole job: agree the lesson, explore the app like
a beginner, write the script, check it twice from a fresh app, show you the narration, render, review frames, and test
the video on a sub-agent that learns the task from it alone.

The same steps by hand, with Rasto running and remote control on (see [Remote control](remote-control.md)):

```bash
rasto-remote tutorial check script.json --base-url http://127.0.0.1:3000
rasto-remote tutorial render script.json --voice en_US-ryan-high
rasto-remote tutorial status            # stage, progress, and the video when done
rasto-remote tutorial cancel
```

Without the app, from a checkout (plain Node; the work folder defaults to `tutorial-output/<slug>/`):

```bash
npm run tutorial -- tutorials/rumo-first-run/script.json --base-url http://127.0.0.1:8091
npm run tutorial -- script.json --stage voice        # capture | voice | compose | all (default)
npm run tutorial -- script.json --stage compose --from 60 --to 90   # render part of it, to check a moment
```

Other options: `--out <dir>`, `--output <file.mp4>`, `--force` (capture again), `--display-host app.example.com` (the
host shown in the video's address bar), `--eyebrow` and `--next` (lines on the intro and end cards). `npm run
tutorial` with no script prints the usage.

### What a render leaves

A render from the app or an agent is saved under the parent folder as
`<parent>/tutorials/<slug>/<seq>_<slug>.mp4` (or the `output` you give), with:

```
01_add-a-task.mp4             the video, with chapters and captions
01_add-a-task.srt             the captions, to upload with it
01_add-a-task.chapters.md     the chapters, for a video description
01_add-a-task.json            its step log: History lists it with a TUTORIAL pill
```

Files are written under temporary names and renamed only when the render succeeds, and an existing video that isn't an
earlier render of the same tutorial is never overwritten. The work folders (capture, voice clips) live in the app's
user-data folder under `tutorials/`; old checks (newest 10 kept), frame sets (newest 30) and work folders unused for
30 days are pruned.
