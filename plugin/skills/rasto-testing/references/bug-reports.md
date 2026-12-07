# Triage after a Fail: a bug report from the evidence

## Find the recording

- Just recorded: the saved file from `rasto_status`.
- Otherwise `rasto_recordings` with `filter: "fail"` (or a case id, or text from the subject), and pick by time and
  subject. Ask the user if more than one fits.

## Read the evidence

`rasto_evidence` with `recording` (and `case` to narrow it). For the failed case you get, per step: the step text,
its time in the video, the result, notes, console errors and warnings, failed requests (method, URL, status), plus the
case's clips and the report `.html` path.

Look at the failing step **and the one or two before it**: the cause often shows earlier (a 500 on the request the
previous step made, a console error when the page loaded).

## Look at it

`rasto_frames` with `recording` and `step: { "case": "C101", "step": 4 }` (the case id and step number as
`rasto_evidence` lists them; frames at the step's start and end), and `at` a few seconds before and after the
failure for what led up to it. Read the frames. Confirm with your own eyes what the screen showed at the
failure: an error message, an empty page, a wrong value. Note the times of the frames you rely on.

## Draft the report

```markdown
**Title:** <what is wrong, where, in under 80 characters: "Paying with PayPal shows a blank page instead of the order confirmation">

**Environment:** <config / URL / browser, from the recording's subject and config and the step log>

**Steps to reproduce**
1. <the case's steps, made concrete with the Examples row values>
2. …

**Expected:** <what the failing step says should happen>
**Actual:** <what the frames and the tester's note show>

**Evidence**
- Video: <path> at <mm:ss> (step N: "<step text>"); failure clip: <path>
- Report: <report .html path> (send this one file to a developer)
- Console at <mm:ss>: <error text>
- Request: <METHOD URL → status> at <mm:ss>

**Notes:** <only if useful: frequency, what was tried, what is suspected, marked as a suspicion>
```

Rules (for API recordings too):

- Every statement is backed by a note, a frame, a console line or a request. If you didn't see it, don't write it.
- "Suspected cause" is allowed only when labelled as such and tied to evidence ("the POST /api/pay returned 502 one
  second before; possibly the cause").
- Use the app's own words for controls and messages.
- Times as `mm:ss` in the video; paths absolute.
- Keep personal data out: if the frames show an email or name, describe it ("the test user's email") rather than
  copying it. Secrets never go in a report.
- Show the draft to the user. Don't file it anywhere unless they ask.

## An API recording

There is no video and there are no frames: the calls are the evidence. `rasto_evidence` gives, per step, each call's
index, method, URL, status, `expected` (when it was sent with `expect`), `failed`, `error`, and the first 2 KB of its
`requestBody` and `responseBody` as stored, secrets masked (`responseBodyCut` when there is more). Look at the failing
call **and the calls before it**: a 201 that returned an unexpected id, or a token that was never set, often explains
the failure.

```markdown
**Title:** <the call and what is wrong: "DELETE /notes/<id> answers 405 instead of deleting the note">

**Environment:** <service / environment from subject and config, the base URL>

**Steps to reproduce**
1. <METHOD path with the body that matters, e.g. POST /notes {"text": "temp"} → 201 {"id": 8}>
2. <the failing call>

**Expected:** <the status and the fields the step expects>
**Actual:** <the status and the error from the response body, quoted>

**Evidence**
- Call #<index> at <mm:ss>: <METHOD URL → status> (case <id>, step N: "<step text>")
- Report: <report .html path> (each call with its headers and bodies); HAR: <.har path>
- Note: <the tester's note on that step, if any>

**Notes:** <what was not checked, e.g. whether the note is still readable after the failed DELETE>
```

The same rules apply: only what a call, a note or a body shows; bodies as stored (masked), never a secret from your
own answers; tokens and passwords are never quoted, even masked ones.

## When it isn't a bug

If the evidence shows the test itself was wrong (the step expects old behaviour, the test data was missing, the
tester clicked the wrong thing), say so and suggest fixing the case, or re-recording it as `blocked` with a reason.
