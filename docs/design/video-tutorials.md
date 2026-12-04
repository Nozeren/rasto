# AI video tutorials (design brief)

Status: prototype phase · Branch: `video-guides` (worktree `~/rasto-wt-video`) · Started 2026-12-04

## Goal

Rasto makes **YouTube-quality how-to videos** that a beginner can follow to learn a tool, with AI doing most of the
work: planning the lesson, performing it in the app, narrating, and editing. Not a screen recording with step labels:
a tutorial someone would choose to watch.

The first deliverable is **one finished sample**: *"Your first test run in Rumo"* (Rumo is the owner's BDD test
management app, `~/rumo`, run in demo mode). If the sample looks and sounds like a good tutorial, the pipeline becomes
a Rasto feature. If not, we learn which part falls short before building the rest.

## Decisions already made (owner)

- **The AI agent performs the steps** (drives the browser), the human only reviews. A human-performed mode comes later
  and must reuse the same production stage.
- **Voice: Piper TTS**, free and offline, for the prototype. Keep the voice step behind one small interface so a cloud
  voice can be swapped in later.
- Web apps first (Rasto can read the page: element positions are known).
- The owner reviews and edits the **script** (text) before the final render. Editing narration text must re-render
  the voice without re-recording.

## What a good tutorial has, and how we do it

| Quality | Mechanism |
|---|---|
| A voice that says what to do and why | Script with narration per step; Piper TTS; subtitles from the same text |
| Eyes go where the action is | Smooth zoom and pan to the target element (its box is known from the page) |
| A visible cursor | Drawn in post: glides along an eased path to each target, click ripple |
| Callouts | Highlight box / short label on the element being used, placed from its box |
| Pacing | Each step lasts as long as its narration; loading time cut or sped up; a beat before key moments |
| Structure | Intro card + "what you'll learn", parts as chapters, recap at the end, chapters file for YouTube |
| Teaching | Concepts explained the first time they appear, in plain words for a beginner |

## Pipeline (prototype)

1. **Script** (`tutorials/<slug>/script.json`, written by the lesson agent, reviewed by the owner):
   title, audience, intro, parts → steps. Each step: `say` (narration), `do` (actions as Playwright-style locator
   operations: goto, click, fill, press, hover, wait), optional `callout`, optional `zoom` hint.
2. **Perform & capture**: a runner drives Chrome (system `google-chrome-stable`, via `playwright-core` or CDP) at a
   fixed 1920×1080 viewport, captures frames, and writes a **timeline**: every action with its time and the target
   element's bounding box. No cursor is drawn by the browser.
3. **Voice**: Piper renders each `say` to WAV; durations drive the pacing of the edit.
4. **Compose**: frames + timeline + audio → final MP4 (1080p, H.264 + AAC) with zoom/pan, cursor, callouts, captions,
   intro/outro cards, chapters (`.md` and embedded), subtitles (`.srt`). Re-runnable from saved capture + script.

The implementation choices inside each stage are the builder's, as long as the stages stay separable (re-voice
without re-recording; re-compose without re-capturing) and the code can later move into Rasto proper
(TypeScript, runs under Node/Electron, reuse `src/` modules such as `compress.ts`, `devtools.ts`, `screencast.ts`
where they fit).

## Ground rules for agents

- Work only in `~/rasto-wt-video`. Commit on `video-guides`; **never push**. No Claude attribution in commits.
- Rumo: run your **own** demo instance on your assigned port with a scratch data dir (see the `rumo-dev` skill, *Run
  and look*: `RUMO_DEMO=1 … PGLITE_DIR=memory`). Never touch the owner's instance on :8080 or `~/rumo/data`, never
  edit `~/rumo`. Bind to 127.0.0.1. Kill by port, not by `pkill -f`.
- This laptop has one Intel iGPU shared with the desktop: run Chrome headless **without** GPU flags (software
  rendering), one Chrome at a time per agent, and close it when done.
- Install tools without sudo, under `~/apps/` (e.g. a Python venv for Piper and its voice model).
- Keep evidence (sample frames, renders, audio) in `~/projects/rasto-video-preview/<your-area>/`, not the
  scratchpad, which may be wiped.
- Verify by looking: extract frames from your output and read them; check audio durations with ffprobe. Never report
  something as working without having seen the evidence.
