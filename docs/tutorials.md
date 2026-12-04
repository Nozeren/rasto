[Rasto](../README.md) › [Docs](../README.md#docs)

# AI video tutorials

An agent writes a lesson script; Rasto performs it in a hidden browser, voices it and edits a narrated video with
zoom, cursor, callouts, captions and chapters. For a how-to video you perform yourself, see [Guides](guides.md).

- [How it works](#how-it-works)
- [What you need](#what-you-need)
- [The script](#the-script)
- [From the app](#from-the-app)
- [From an agent or the command line](#from-an-agent-or-the-command-line)
- [What a render leaves](#what-a-render-leaves)

## How it works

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

## What you need

- **Google Chrome** installed. Rasto looks in the usual places (and `/usr/bin/chromium` on Linux); set `RASTO_CHROME`
  to its path if it is elsewhere.
- **Piper** in a Python virtual environment, with at least the default voice `en_US-ryan-high`. Rasto looks for it in
  the folder `RASTO_PIPER_HOME` names, by default `~/apps/piper`, laid out like this:

  ```
  <folder>/venv/bin/piper            (on Windows: venv\Scripts\piper)
  <folder>/voices/en_US-ryan-high.onnx
  <folder>/voices/en_US-ryan-high.onnx.json
  ```

  To install it in the default folder:

  ```bash
  python3 -m venv ~/apps/piper/venv
  ~/apps/piper/venv/bin/pip install piper-tts
  ~/apps/piper/venv/bin/python -m piper_tts.download_voices en_US-ryan-high --download-dir ~/apps/piper/voices
  ```

  Other voices go in `voices/` and are picked by name (`--voice en_GB-cori-high`). Set `RASTO_PIPER_HOME` where Rasto
  starts (its environment), not in the script.
- **A throwaway copy of the app** to film: Check and Render click through it and change its data, so start each from
  a fresh instance. Never record against production.

## The script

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

## From the app

In **① Cases**, **open a tutorial script (.json)**. The card shows its parts and steps and the **App URL** (change it
to film another instance without editing the script).

- **Check** runs the setup and every step in a hidden Chrome and lists each step's result: it stops at the first
  error, and every element a click, fill, hover or select uses must be exactly one visible element.
- **Render video** captures, voices and edits it in the background. A line under the top bar shows the stage and
  percent (also for renders an agent started) and offers **Open in History** when it is done.

Checks and renders run one at a time; others wait in a queue. Quitting Rasto stops a running job.

## From an agent or the command line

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

## What a render leaves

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
