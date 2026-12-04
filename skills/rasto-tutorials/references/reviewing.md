# Checking, rendering and reviewing

## Check (before showing the narration)

1. Reset the app to its fresh state.
2. `rasto_tutorial_check` with `script` (absolute path) and, if the app isn't at `app.baseUrl`, `baseUrl`.
   It answers when done (a minute or two for 30 steps) and stops at the first error.
3. For every step: `ok`, `error` or `skipped`; the screenshot after it; warnings for ambiguous locators (a locator
   that matched more than one element: fix it, the render may pick the wrong one); whether the callout target was
   exactly one visible element, with a screenshot outlining it. **Read the screenshots**, at least one per part and every step whose narration describes the screen ("the list
   shrinks to two scenarios"). A step can be `ok` and still show the wrong thing.
4. Fix and repeat until the whole lesson passes. Then reset and check once more: a pass that depends on leftover state
   will fail in the render.

Common failures: a locator that matches twice (scope it), a `role` name that isn't exact (key-hint glyphs, counts in
the name), a list that updates after a delay (add a `waitFor` on its new content), a callout on something that
disappeared because the step's own action changed the page (split the step).

## Show the user the narration

Before rendering, give the user the whole spoken text in reading order: intro, each part title with its steps'
`say`, outro, recap. Mention any staged content (an invented failure) and anything you routed around. Their edits to
`say` only re-voice; edits to actions or callout targets mean a new capture.

## Render

1. Reset the app.
2. `rasto_tutorial_render` with `script`, and `baseUrl` / `voice` / `output` / `displayHost` if needed. It answers at
   once with a `job`.
3. Poll `rasto_tutorial_status` (with that `job`) every 15-30 s until `state` is `done` or `error` (then read the
   log tail). Report the stage and progress to the user if it
   takes long; don't start a second render meanwhile.
4. After editing only narration, render with `stages: ["voice", "compose"]`: the capture is reused.

When it's done, the status gives the video, `srt`, `chaptersMd`, and the `plan`: total length, chapters, each step's
start and end, and every pause in the voice over 1.2 s. Without `output`, the video is filed under the recordings
folder in `tutorials/<slug>/` and shows in Rasto's History. Long pauses usually mean a step whose actions take longer than its narration (lots of typing,
many clicks): add a sentence that explains what is happening, or split the step.

## Review the frames

`rasto_frames` with `video` and either `at` (seconds, from the plan's step times) or `step: { "step": "p3s13" }`
(a tutorial step id: frames at its start and end) gives you JPEGs to read. Look at:

- each part's first frame and the intro and end cards;
- every step with a callout: is the ring on the right element, is the label readable and not covering what it points
  at;
- every typed value: readable when it matters;
- the final state: does it show the result the narration claims.

Check the length against the target and that captions match what is said.

## The learner test

The strongest check: can someone who has never seen the app do the task from the video alone?

1. Extract the video's content for the learner: `rasto_frames` with `at` each step's start and end from the plan
   (`every` is capped at 60 frames, too few for a 4-minute video at 3 s), plus the `.srt`.
2. Start a sub-agent that has **not** seen the app, the script or your notes. Give it only: the task ("you've just
   been given access; do what the video teaches"), the captions with times, the frame paths, a fresh instance of the
   app, and a browser. Ask it to complete the task, screenshot each step, and report every place it hesitated,
   guessed, clicked the wrong thing or found the video unclear, with the time in the video.
3. Read its report and screenshots. Each wrong click or hesitation is a script fix: name the control better, add or
   move a callout, add a narrated moment, explain what appears.
4. Fix, check twice from fresh, re-render, and if the fixes were large, run the learner again with a new sub-agent.

On the Rumo sample the learner clicked the right-hand **Failed** pill instead of the step's **Fail** button, and
the reviewers found that marking a step was never taught (three ticks in a silent gap), that "type at smoke" could be
typed as words, and that "tick your own name" didn't say where to find it. All were narration and callout fixes.
