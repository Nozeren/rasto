# Tutorial video production (how the pipeline works)

Companion to [video-tutorials.md](video-tutorials.md). Code: `src/tutorial/`. Runs under plain Node (no Electron).

```bash
npm run tutorial -- tutorials/rumo-first-run/script.json \
  [--stage capture|voice|compose|all] [--base-url http://127.0.0.1:8092] [--output video.mp4] [--force] [--from 30 --to 60] \
  [--voice en_US-lessac-high] [--display-host rumo.example.com] [--eyebrow "…"] [--next "…"]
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
in flight, the DOM has been still for 250 ms and the page shows content (some text, no spinner or `aria-busy`, the same
layout twice in a row), then takes a screenshot at 2x (3840x2160). With each still it records where the page's
content is and the boxes of its visible text, for the camera and for placing labels. Typing gets one still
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
(proportionally within its sentence). An action lands just after the narration says its verb ("click", "tick",
"type", "press") or the name in its locator. Actions the narration doesn't mention are spread across it. Actions wait for each
other, also across steps, so the next step can start talking while the last result settles. A step lasts until both its
voice and its actions are done, plus short beats (0.4 s lead, 0.5 s to see a result). Typing takes at most 1.3 s,
with a "Sped up" chip when that is faster than real typing. An action followed by `waitFor` goes straight to the loaded
state. `plan.json` lists every pause in the voice over 1.2 s.

**The camera always frames a subject.** It never sits on the whole app at its smallest. In order of preference the
subject is:
1. what the step is about to use (all its targets together when they fit a real zoom);
2. the step's callout;
3. what the last action made appear;
4. the page's content (the text and controls in its main area), at 1.15x to 1.5x.

The camera moves there (eased, 0.85 s, zoom interpolated in log space) just before the narration starts, again when the
page changes, and stays put while the next target is already well in view. The whole subject plus a margin is kept
inside the frame and above the captions. When it can't fit, the camera zooms less: a subject is never cropped. Zoom
tops out at 1.8x.

**Voice: Piper `en_US-ryan-high` (the owner's choice), length scale 1.15.** We compared five voices on the same
tutorial paragraph: lessac-high, ryan-high, cori-high (en_GB), hfc_female-medium and northern_english_male-medium.
Samples are in `~/projects/rasto-video-preview/production/voices/`. As an objective intelligibility measure, a speech
recogniser (faster-whisper small.en) transcribed all five word for word. Mean word confidence: lessac 0.90, ryan 0.90,
cori 0.88. Use `--voice` to switch: only the voice is redone, the capture is kept. The narration is mixed with quiet,
synthesised click and key sounds, then normalised to -16 LUFS / -1.5 dBTP with two-pass `loudnorm`. To use a cloud
voice, implement `VoiceEngine` (`id` and `synthesize(text, wav)`) in `voice.ts`.

## Layout

- **App window:** 1792x1008 with a slim title bar, filling most of the 1920x1080 frame.
- **Address bar:** shows `app.displayHost` (or `--display-host`, else `app.example.com` for a local server), with long
  ids shortened.
- **Captions:** over the bottom of the window, one sentence per cue on a dark backing, 44 px. The camera keeps its
  subject above them.
- **Callout labels:** go where they cover the least text and never the element itself.
- **Clicks:** a 1.5x cursor, a ripple, and a brief light on the clicked element.
- **Cards:** intro and recap in two columns (title left, list right, items appearing as they are spoken), a part card
  per chapter, and a 5 s end card with `next`.
- **Chapters:** embedded in the MP4 and written to `<name>.chapters.md` for the YouTube description.
