# Your first test run in Rumo

Sample tutorial for the AI video pipeline (see `docs/design/video-tutorials.md`). `script.json` is the lesson; the
owner reviews and edits its `say` text before the final render.

**Audience:** a tester who has just been given a Rumo account and has never used it. No BDD or Gherkin knowledge.
**Length:** 28 steps, about 620 spoken words: roughly 4 to 4.5 minutes with intro and outro cards.

## Lesson outline

| Part | Steps | What it teaches |
|---|---|---|
| Intro | | What the video covers, and the four "you'll learn" points |
| 1. Sign in and look around | p1s1-p1s8 | Signing in; **project** (one product the team tests); **feature** (one area of the product, a plain-language file); **scenario** (a test told in Given/When/Then steps); **tag** (`@smoke`, a label that groups scenarios); **Examples rows** (each row becomes its own test) |
| 2. Start a run | p2s1-p2s6 | **Run** (one round of testing: a named list of tests you work through); naming it; picking tests with a tag; assigning yourself; checking the test count before starting; the run page and its progress bar |
| 3. Record your results | p3s1-p3s11 | Marking steps one by one; saving a **result** (Passed); moving on with the next-test panel; recording a failure on the step where it happened and writing what happened; why a fail needs a note |
| 4. Check where the run stands | p4s1-p4s3 | Reading the finished run (2 passed, 1 failed) and filtering to the failures, where the team starts |
| Outro | | Recap in four lines |

The run is `@smoke` on Demo Shop: C201 Log in with the right password (passes), C101 Pay for an order with credit
card (passes), C101 with PayPal (fails at "Then I see the order confirmation", with a note).

## Format notes and optional fields

The script follows the format in the builder's brief. Additions and conventions:

- **`select` action** (used only in `app.setup`): `{"select": LOC, "option": "visible label"}`, run as
  `locator.selectOption({ label: option })`. Needed to add Sam to the project off camera, because the API route for
  that takes a user id that the script cannot know in advance.
- **`api` action** runs through the browser context's request API (`page.request.fetch(baseUrl + path, { method,
  data: body })`), so it shares cookies with the page. The setup relies on that: `POST /api/setup` signs the context
  in as the admin, later calls use that session, and `DELETE /api/session` signs out again.
- **`zoom: "target"` on a step with no click/fill** means "zoom to the callout target" (p1s4, p1s6, p1s7, p1s8, p2s6,
  p3s2, p4s2).
- **`waitFor` inside `do`** marks the end of a step whose action loads something (a page, a debounced preview, a saved
  result). The capture should treat time spent there as loading time to cut or speed up.
- **Locators** are Playwright selector strings. `label=` is not a Playwright engine (it fails with *Unknown engine
  "label"*), so the script uses `role=…`, `text=…` and CSS. In `role=` selectors, `name="…"` is an exact match:
  buttons whose text ends in a key hint (`Continue: next test ↵`, `Start ↵`, `Back to the run ↵`) use a regex,
  `name=/^Start/`.

## Setup (off camera)

Rumo in demo mode with a fresh in-memory database has the Demo Shop project and no users. The setup creates the admin
(Ada Admin) through `/api/setup`, creates the tester Sam Rivera (`sam@example.test`, password `a long password`),
adds Sam to Demo Shop as a tester on the project's Settings > Members tab, signs out, and leaves the browser on the
sign-in page. The video opens there, signed out, as Sam would see it.

The lesson needs a **fresh** instance each time: it starts a run called Smoke check, and a second recording against
the same database would find an existing run and saved results.

## How the dry run was done

Scratch tools in `~/projects/rasto-video-preview/script/tools/` (not in this repo):

- `fresh.sh` stops whatever listens on :8091 (by port), deletes the scratch data dir and starts Rumo:
  `RUMO_DEMO=1 RUMO_WEB_DIR=web/dist PORT=8091 HOST=127.0.0.1 PGLITE_DIR=memory RUMO_DATA_DIR=<scratch> node server/dist/index.js`
  from `~/rumo`, then waits for `/api/health`.
- `dryrun.mjs <script.json> <out-dir>` uses `playwright-core` with `/usr/bin/google-chrome-stable` headless at
  1920×1080: runs `app.setup`, then every step's `do` in order (Playwright strict mode, so every locator must match
  exactly one element), checks that each callout target is one visible element, and screenshots after each step.

Result: two consecutive runs, each from a fresh instance, completed all 28 steps with no failure
(`~/projects/rasto-video-preview/script/dryrun-pass1.log`, `dryrun-pass2.log`; screenshots of the last run in
`~/projects/rasto-video-preview/script/dryrun/`).

## Where a beginner could trip, and what the narration does about it

- **The home page lists projects, not tests.** p1s3 explains what a project is before opening it.
- **Feature files look like code.** p1s5-p1s6 say they are plain language and explain Given/When/Then.
- **Tests vs scenarios:** Pay for an order is one scenario but two tests, because of its Examples table. p1s8 sets
  this up, and p2s3 pays it off when the count reads "3 tests" for 2 scenarios.
- **The tag preview updates after a short delay**, so the list still shows all 7 tests for a moment after typing
  `@smoke`. The step waits for the filtered list before the callout.
- **Forgetting to tick yourself under Testers** leaves the tests unassigned, so they don't appear under "Mine".
  p2s4 says why to tick it.
- **Steps must be marked before saving**: the save button reads "Mark the steps" and is disabled until then. p3s2-p3s3
  show marking step by step.
- **The Background step** ("Given I am logged in as a customer") appears above the scenario's own steps, which is why
  p3s6 says five steps for a four-line scenario.
- **Where to write about a failure:** failing a step opens a "What happened" box under that step; the general Note
  field on the right is separate. The lesson uses the step's box, which shows up next to the failed step afterwards.
- **"Undo · 10 s"** after saving looks as if the result is pending; it is saved straight away, and the run page counts
  it. Not mentioned in the narration, to keep the pace.
- **Unsaved marks are restored**: if you reload a test page after marking steps, Rumo restores the marks with a
  Discard link. Not hit in the lesson.
