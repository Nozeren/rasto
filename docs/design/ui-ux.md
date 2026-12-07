# UI/UX improvement (design brief)

Status: sample being built · Branch: `ui-ux` · Asked for by the owner 2026-12-07

## Where we are

Three audits of v0.4.0 (reports in `~/projects/rasto-ui-preview/audit/`): the designer with code access
(`designer-audit.md`, 21 findings, 113 captured states), a blind first-time tester (`critic-tester.md`: 5/10 first
recording without help, 5/10 trustworthy), and a blind visual-design critic (`critic-design.md`: 5.5/10 overall).

## Keep

The three-step wizard with Back / Next, the density, the system light/dark look, the Gherkin keyword colours, the
compact HUD layout, the step log with console and network folded under each step, the report's "What went wrong"
block. No new dependencies, no framework.

## Change (the direction)

1. **Tokens** shared by the main window, HUD, confirm window and HTML report: 5 type sizes (12 caption, 13 body,
   14/600 row title, 16/600 card title, 20/600 screen title; 28/700 only for an outcome headline), spacing
   4/8/12/16/24/32, radii 4/6/10/pill, control heights 28/36/44, named colour roles (bg, surface, border, text,
   muted, accent; pass, fail, warn, info, record, each with a tint) for both themes, ~14 inline SVG icons instead of
   font-dependent glyphs and emoji.
2. **State is a word plus a mark**, never colour or a dot alone: one state chip (Recording · Paused · API recording ·
   Passed · Failed · Blocked · Stopped · Saved · Not saved) reused in the recording view, HUD, Done, History, report.
3. **One filled primary per screen.** Blue means "you can click this"; status colours mean outcomes only. Start
   recording is the record colour. Stepper states: done = check, active = filled, upcoming = outline.
4. **Honest starts and ends:** the first screen offers its sources equally (TestRail, .feature, paste steps, tutorial),
   step 2 has an empty state, Done states the outcome ("1 passed, 1 failed", "Stopped early: no result") and leads
   with Open report; details as labelled lines.
5. **Messages where they are caused:** field errors under fields, notices at the top of the pane; the footer line
   only for short confirmations. Terminal jargon never shown to someone using the window.
6. **History leads with outcome**: results as word+mark, one scroll per pane, failing step marked red (blue =
   selection only), Open report primary, the video's step label never under the player controls.
7. **The step is always readable:** two lines in the video label and the HUD before any cut, full text on hover.
8. **Settings**: sections with a nav, one helper style, a Done button, danger treatment for "keep secrets".
9. **Accessibility**: targets ≥ 24 px, icon buttons with real names, focus ring never clipped, the step list not a
   Tab stop per row, results never by colour alone.
10. **Bugs found by the audit** (fix in the rollout): the unsaved-recording offer not shown after a failed save until
    restart; non-step text pasted loads as a 0-step case; the live API view forgets failed calls on step change;
    paused state lets Pass/Fail look active; a stopped run's file is named `…_result`.

## Sample for the owner's approval (before any rollout)

"The run and its outcome": the main window's **recording view** (recording a tab, paused, API recording with a
failed call), the **HUD** beside it, and the **Done screen** (all passed, one failed, stopped early, save failed).
It settles the tokens, the state chip, the state colours, the icons and the call row that every other screen reuses.
Built for real in the worktree (not a mock-up), with before/after images side by side in
`~/projects/rasto-ui-preview/sample/`.

## After approval

Rollout by screen (Cases, Source, Save, History, Settings, report, confirm window), the bugs above, then fresh blind
critics on new screenshots (same two briefs, for comparable scores), a code review, regenerated README screenshots,
and merge with the owner's OK.

## Rules for everyone working on this

Render only offscreen (the `scripts/screenshots.js` approach; `~/projects/rasto-ui-preview/audit/capture.js`); never
show a window, dialog or system picker on the owner's desktop; one Electron at a time; no GPU flags; never push; no
attribution lines in commits.
