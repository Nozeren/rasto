# Tutorial video production (how the pipeline works)

Companion to [video-tutorials.md](video-tutorials.md). Code: `src/tutorial/`. Runs under plain Node (no Electron).

```bash
npm run tutorial -- tutorials/rumo-first-run/script.json \
  [--stage capture|voice|compose|all] [--base-url http://127.0.0.1:8092] [--output video.mp4] [--force] [--from 30 --to 60]
```

Work folder: `tutorial-output/<slug>/` (git-ignored). The video gets a `.srt` and a `.chapters.md` next to it;
`plan.json` in the work folder holds the timing of everything, to check the pacing without watching.
Rumo needs a fresh instance per recording: `tools/tutorial/fresh-rumo.sh 8092`.

## Stages

| Stage | Module | Input → output | Redone when |
|---|---|---|---|
| Capture | `capture.ts` | script → `capture/frames/*.png`, `capture/timeline.json` | an action, callout target, viewport or base URL changes (`--force` to redo anyway) |
| Voice | `voice.ts` | each sentence of every `say` → `voice/clips/<hash>.wav`, `voice/voice.json` | only the sentences whose text changed |
| Plan | `plan.ts` | script + timeline + voice durations → `plan.json` | every compose (pure computation, instant) |
| Compose | `compose.ts`, `raster.ts`, `graphics.ts` | plan → MP4, `.srt`, `.chapters.md` | every run |

## Choices, and why

**Capture stills of settled states, not a live recording.** After each action the runner waits until no request is
in flight and the DOM has been still for 250 ms, then takes a screenshot at 2x (3840x2160). Typing gets one still
per character. The edit then decides how long each state stays on screen. Loading never shows, a slow machine gives
the same video as a fast one, and a zoomed-in shot stays sharp. The cost: animations inside the app (a menu sliding
open) become a short cross-fade.

**Render frames in Node, not with an ffmpeg filter graph.** The camera needs sub-pixel eased zoom and pan.
ffmpeg's `zoompan` filter works in whole pixels and jitters. The cursor follows a curve, and every moment depends on
the plan's timings. Here that is ordinary TypeScript: each frame is the page through a camera (bilinear sampling
from whichever of three pre-filtered sizes of the still is closest to the zoom), then the spotlight and ring, the
label, the cursor and click ripple, a key cap, and the caption. Raw RGBA frames go to ffmpeg (`ffmpeg-static`, reused
from `compress.ts`) for H.264 CRF 18 in BT.709 at 30 fps. Deterministic: the same inputs give the same frames.

**Text and cards are laid out by Chrome.** Title cards, part cards, the recap, captions, callout labels, key caps,
the window frame with its address bar, and the cursor are HTML/CSS screenshots (transparent where needed), cached by
a hash of their HTML. That gives real typography (Inter, the font Rumo uses, from `@fontsource/inter`) and soft
shadows, in Rasto's look: calm greys, the `--accent` blue, rounded cards.

**Pacing comes from the narration.** Each sentence is voiced separately, so the time of every word is known
(proportionally within its sentence). An action lands just after the narration says its verb ("click", "type",
"press") or the name in its locator. Actions the narration doesn't mention are spread across it. Actions wait for each
other. A step lasts `max(narration, actions)` plus beats: 0.45 s before the voice, about 1 s to see the result of the
last action, and a short tail. An action followed by `waitFor` goes straight to the loaded state. The camera zooms
(about 1 s, eased, zoom interpolated in log space) to what the step uses: it stays put when the next target is
already in view, pulls out when the page changes, and ends each part on the whole page. A zoom never goes past 1.8x
and shows at least 1.6x the target's width and 2.4x its height, so the target is never cropped.

**Voice: Piper `en_US-lessac-high`, length scale 1.15.** We compared five voices on the same tutorial paragraph:
lessac-high, ryan-high, cori-high (en_GB), hfc_female-medium and northern_english_male-medium. Samples are in
`~/projects/rasto-video-preview/production/voices/`. All five were checked with a speech recogniser (faster-whisper
small.en) as an objective intelligibility measure: every voice was transcribed word for word, and lessac-high had the
highest mean word confidence (0.90). It is also the "high" quality model trained on expressive read speech, and the
voice most often recommended as Piper's most natural. A person still has to listen and choose: ryan-high (male US)
and cori-high (female UK) are close. Use `--voice en_US-ryan-high` to switch. The narration is mixed onto one track
and normalised to -16 LUFS / -1.5 dBTP with two-pass `loudnorm`. To use a cloud voice, implement `VoiceEngine`
(`id` and `synthesize(text, wav)`) in `voice.ts`.

## Layout

The app is shown in a window (title bar with the page's address) at 1600x900 on a soft background, so the burned-in
captions sit in the band below it and never cover the UI. Cards use the full frame. Chapters are embedded in the MP4
and written to `<name>.chapters.md` for the YouTube description.
