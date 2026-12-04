# Recording a test run

## Before

1. `rasto_status`: Rasto reachable, nothing recording.
2. Get the cases. `rasto_record` takes a `.feature` file (every Scenario and every Examples row is queued, in order)
   or a `.md` guide. A scenario tagged `@C123` is TestRail case 123: its result can be posted to a run. If the user
   only has the steps in prose or in a ticket, write a small `.feature` first and show it to them.
3. Choose what to record:
   - **A browser tab** (`rasto_tabs`, then `tab`: part of its title or URL). Needs Chrome or Edge started with a debugging
     port and its own profile (see the README's "Browser: console, network and headless recording"; the port is set
     in ⚙ Settings → Browser). Works headless, starts at once, captures the console
     and network, shows clicks and typing on the step label, and blurs recognised sensitive fields. Prefer this when
     you drive the browser yourself.
   - **A window or screen** (`rasto_windows`, then `window`: part of its title). For desktop apps or when the user
     performs the test. There is a countdown; everything in that window is in the video.
4. `subject` and `config` name the output folders (what was tested, and where: `checkout` / `staging_chrome`).
   Ask if the user cares; otherwise Rasto reuses the last ones.
5. `run` (e.g. `R100`) posts each case's result, clip, step log and `.har` to that TestRail run once the video is
   saved. Only pass it when the user asked for TestRail.

## During

`rasto_record` starts on the first step of the first case. Then, for each step:

1. Perform the step in the app (your browser tools, or wait for the user to do it).
2. Check what the step says should happen. When the step checks something, add a `rasto_note` that says what and
   why: "Checking the total is 27.00 after the 10% voucher", "Retrying: the first login timed out". One line, up to
   500 characters. Notes are for a reader of the report, not a diary: one or two per case is typical.
3. `rasto_control` `next` to move to the next step, or end the case:
   - `pass` after the last step when every check held;
   - `fail` on the step where the app did the wrong thing, after a note with expected vs actual;
   - `blocked` when the test can't go on for a reason that isn't the feature failing (the environment is down, test
     data missing, a previous step's bug prevents reaching this one), after a note saying why.

   A result closes the case at the current step and the next case starts. After the last case the video is saved.
4. Use `pause` (toggles) while you do something that shouldn't be in the video, `previous` to go back a step, `stop`
   to end early (the video is saved; cases without a result count as incomplete).

`rasto_control` returns the status; read it to confirm where you are. With a guide (`.md`), wait while the status has
a `card` before acting, and end with `done`.

## After

1. `rasto_status` until it shows the saved file (compression takes a moment). With `run`, wait while
   `testrail.state` is `posting`, then report each case's outcome.
2. Tell the user: the video path, the HTML report path, each case's result with its reason, and, for any Fail, offer
   the bug report (see bug-reports.md). If the video will be shared, offer the privacy check first.

## Automated tests

pytest-bdd scenarios can be recorded without you driving each step: see the README's "Recording pytest-bdd scenarios"
(`pytest -p pytest_rasto --rasto`). Afterwards the recordings are in `rasto_recordings` like any other, and the
triage below works the same.
