# Testing an API

An **API recording** is a Rasto recording without a video: the same cases, steps, Pass / Fail / Blocked, notes, step
log, HTML report, History entry and TestRail posting, but the evidence under each step is the HTTP calls made while
that step was current (method, URL, status, time, headers and bodies, secrets masked). Use it when the user asks you
to test a backend, an endpoint or a service, with or without a `.feature`.

## How it moves (read this first)

- **The recording starts ON step 1** of the first case. A request you send right after `rasto_record` belongs to
  step 1, so write step 1 so it can take a call: "Given I am signed in" (the login call), "Given a note exists" (the
  create call). Don't make step 1 something nothing is sent for.
- A call is filed under the step that was current **when it was sent**. Any step can take calls, or none (a
  "Then …" step may only judge what came back). A one-step case is fine.
- `rasto_control next` moves to the next step of the same case. It refuses on the last step.
- `pass`, `fail` and `blocked` **close the case at the step it is on** and start the next case on its step 1. So fail
  on the step where it broke: send the call, see it is wrong, `rasto_note` why, then `fail`. Do not `next` first, or
  the failure is put on the wrong step. Closing the last case ends the recording and saves it.
- `rasto_control` and `rasto_note` answer in short:
  `{ ok, case, step, stepIndex, steps, result?, ended? }`. `result` is the case you just closed; `case` / `step` are
  where you are now; `ended: true` after the last case. `rasto_status` has everything else.
- Tag each scenario `@C123` when the user has case ids. Untagged scenarios are named `S1`, `S2`… by their order.

## Run it

1. `rasto_status`: nothing may be recording.
2. `rasto_record` with `api: true` and `feature` (absolute path of a `.feature`) or `steps` (Gherkin text you write
   from what the user asked). Add `subject` / `config` (the service and the environment) and `run` (a TestRail run)
   when the user gave them.
3. Per step: `rasto_note` what it checks, send its calls with `rasto_request`, judge the response, then `next`, or
   close the case.
4. After the last case: `rasto_evidence` (no arguments: the latest) and report per case. The useful part is
   `cases[].result` and `cases[].steps[]` (`notes`, `calls[]` with `status`, `expected`, `failed` and the cut,
   redacted bodies). Quote bodies from there in a bug report.

## Sending requests

`rasto_request { method, url, headers?, body? | json?, timeoutMs?, expect? }`. Rasto performs it, logs it, and gives
you the real response: `status`, `headers`, `body` (cut at 64 KB, `truncated`), `bodySize`, `timeMs`, `failed`,
`logged { index, case, step }`. `ok: false` with `error` means there was no response.

- **Always pass `expect`**, also on the happy path (`expect: 201` for a create, `200` for a read), so the report
  shows each check: "expected 201 ✓".
- **Negative tests:** pass `expect` with the status you expect (`404`, or a list such as `[200, 204]`). `failed` then
  means "not what was expected": a 404 with `expect: 404` is not a failure. The evidence and the report show
  "expected 404 ✓". Without `expect`, any 4xx / 5xx is `failed`.
- **Asserting on bodies:** read `body` from the answer (JSON comes as text: parse it) and compare the fields the step
  is about. Say what you compared in a `rasto_note` ("total is 7.50 as expected"), never the whole body. A body that
  didn't finish (a timeout mid-body) still gives `status` and `headers`, with `error` and `failed: true`.
- Credentials go in headers (`Authorization`), never in the URL: Rasto refuses `user:password@` URLs. What Rasto
  stores is redacted (credential headers, password / token / key fields, secret query or `#fragment` values, secret
  multipart parts); what you get back is not, so don't repeat secrets in notes or in your answer.
- Only http and https. Redirects come back as they are (3xx with `location`), not followed. Request bodies up to
  1 MB.
- Every request goes through `rasto_request`, or it isn't evidence. If you must use your own client, log each
  exchange with `rasto_exchange` (request, response or error, startedAt, timeMs).
- Stopping (`stop`, or closing the last case) aborts the calls still in flight; they are not logged.

## Worked example: two cases, one failing

The user: "Test the notes API on http://127.0.0.1:8765 with token T: creating and reading a note, and that deleting
works."

```gherkin
Feature: Notes API
  @C301
  Scenario: Create and read a note
    Given I create a note "Buy milk"
    Then I can read it back

  @C302
  Scenario: Delete a note
    Given a note exists
    When I delete it
    Then it is gone
```

The calls, in order (H is `{ "Authorization": "Bearer T" }`):

1. `rasto_record { api: true, steps: "<the Gherkin above>", subject: "notes-api", config: "local" }`. You are now on
   C301, step 1.
2. `rasto_request { method: "POST", url: ".../notes", headers: H, json: { "text": "Buy milk" }, expect: 201 }`. The
   answer is 201 with `{"id": 7}`.
3. `rasto_control { action: "next" }` answers `{ case: "C301", step: "Then I can read it back", stepIndex: 2 }`.
4. `rasto_request { method: "GET", url: ".../notes/7", headers: H }` answers 200 with `"text": "Buy milk"`.
5. `rasto_note { text: "Read back: same text" }`, then `rasto_control { action: "pass" }`. It answers
   `{ result: { case: "C301", result: "pass" }, case: "C302", stepIndex: 1 }`.
6. `rasto_request { method: "POST", url: ".../notes", headers: H, json: { "text": "temp" }, expect: 201 }` answers 201
   with `{"id": 8}`. Then `rasto_control next`.
7. `rasto_request { method: "DELETE", url: ".../notes/8", headers: H, expect: [200, 204] }` answers 405 with
   `{"error": "notes can't be deleted yet"}` and `failed: true`.
8. `rasto_note { text: "DELETE answered 405: notes can't be deleted yet" }`, then `rasto_control { action: "fail" }`
   on this step, with no `next`. It answers `{ result: { case: "C302", result: "fail" }, ended: true }`.
9. `rasto_evidence {}`: C301 passed; C302 failed at step 2 with the DELETE call, its request and response bodies, and
   "expected 200 or 204 ✗".

The answer to the user: one line per case (result, the failing step, the call with its status and the error from the
body), then the report path. For a bug report, follow the API section of [bug-reports.md](bug-reports.md).

## Also

- An API recording has no video: `rasto_frames` refuses it. `rasto_recordings` lists it with `kind: "api"`.
- `pause` is refused ("an API recording has no video to pause").
- If saving fails, the Done screen offers Try again. The calls are kept until the next recording starts or Rasto
  quits.
