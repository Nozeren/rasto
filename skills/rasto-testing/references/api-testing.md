# Testing an API

An **API recording** is a Rasto recording without a video: the same cases, steps, Pass / Fail / Blocked, notes, step
log, HTML report, History entry and TestRail posting, but the evidence under each step is the HTTP calls made while
that step was current (method, URL, status, time, headers and bodies, secrets masked). Use it when the user asks you
to test a backend, an endpoint or a service, with or without a `.feature`.

## Run it

1. `rasto_status`: nothing may be recording.
2. Start: `rasto_record` with `api: true` and either `feature` (absolute path of a `.feature`) or `steps` (Gherkin
   text you write from what the user asked: a `Feature` with `Scenario`s, or plain `Given` / `When` / `Then` lines).
   A `@C123` tag above a scenario names its case (for TestRail and Rumo). Add `subject` / `config` (e.g. the service
   and the environment) and `run` (a TestRail run) when the user gave them. It starts at once on the first step.
3. For each step:
   - `rasto_note` what this step checks ("Login with a valid password should answer 200 and a token").
   - Send every request with `rasto_request` (`method`, `url`, `headers`, `body` or `json`, `timeoutMs`). Rasto
     performs it and logs it under the current step; you get the real response back (`status`, `headers`, `body`,
     `timeMs`, `failed` for 4xx/5xx; `ok: false` with `error` when there was no response).
   - Judge the step from the response: status, the fields that matter, error messages.
   - `rasto_control next` to move on. A call logged before `next` belongs to the step before.
4. Close each case: `pass`, or a note with the reason, then `fail` (the check didn't hold) or `blocked` (you couldn't
   check: the service is down, a precondition failed). Fail on the step where it went wrong. After the last case the
   recording is saved; `rasto_status` then shows `saved` (the step log) once it is written.
5. `rasto_evidence` (no arguments: the latest) for the summary: each step's notes and calls, failed ones flagged. Report
   to the user per case: result, the failing step, the failed call (method, URL, status, the error from the body), and
   the report path. For a bug report follow [bug-reports.md](bug-reports.md), quoting calls instead of frames.

## Rules

- Every request goes through `rasto_request`, or it isn't evidence. If you must use your own client, log each exchange
  with `rasto_exchange` (request, response or error, startedAt, timeMs).
- Credentials go in headers (`Authorization`), never in the URL: Rasto refuses `user:password@` URLs. What Rasto
  stores is redacted (credential headers, password / token / key fields, secret query values); what you get back is
  not, so don't repeat secrets in notes or in your answer.
- Only http and https. Redirects come back as they are (3xx with `location`), not followed. Bodies are stored up to
  1 MB; the body you get back is cut at 64 KB (`truncated: true`).
- An API recording has no video: `rasto_frames` refuses it. `rasto_recordings` lists it with `kind: "api"`.
- `pause` does nothing in an API recording.
