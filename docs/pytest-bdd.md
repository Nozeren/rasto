[Rasto](../README.md) › [Docs](../README.md#docs)

# Recording pytest-bdd scenarios

[`integrations/pytest/pytest_rasto.py`](../integrations/pytest/pytest_rasto.py) is a pytest plugin that records every
pytest-bdd scenario as one Rasto recording of one case, with the current step following the step that is running and
the case closed as **pass**, **fail** (a step raised) or **blocked** (a step has no definition). The project under test
doesn't need to know about it.

- A scenario whose steps use a Playwright `page` is a **video recording** of that page.
- Any other scenario (a backend or API test) is an **API recording**: no video, and every HTTP call the test makes
  through `requests` or `httpx` is logged under the step that was running. See [API scenarios](#api-scenarios).

## Try the examples

[`integrations/pytest/example/`](../integrations/pytest/example) has a demo shop with three browser scenarios that
pass, fail and are blocked, and a notes API (`features/api.feature`) whose scenarios pass, run as an Outline and fail
on purpose:

```bash
cd integrations/pytest/example
pip install pytest-bdd pytest-playwright requests && playwright install chromium
PYTHONPATH=.. pytest -p pytest_rasto --rasto --slowmo 250
```

The API scenarios alone need no browser, and run offline (the notes service is a local server on a random port):

```bash
pip install pytest-bdd requests
PYTHONPATH=.. pytest -p pytest_rasto --rasto test_api.py
```

## In your project

The plugin is one file and isn't on PyPI: put its folder on `PYTHONPATH` (or copy `pytest_rasto.py` into your
project). With Rasto running with remote control on (`rasto start` does both, hidden; or **⚙ Settings → Recording →
Remote control** in the window):

```bash
PYTHONPATH=path/to/rasto/integrations/pytest \
  pytest -p pytest_rasto --rasto --rasto-subject checkout --rasto-config staging_chrome
```

To avoid retyping, put the options in `pytest.ini` and turn recording on with `--rasto` when you want it:

```ini
[pytest]
addopts = -p pytest_rasto --rasto-subject checkout --rasto-config staging_chrome
```

`PYTHONPATH` must still name the plugin's folder (or the file must be in your project) for `-p pytest_rasto` to find
it.

| Option | Does |
|---|---|
| `--rasto` | Record every scenario (video or API). Off, the plugin does nothing. |
| `--rasto-subject NAME` | The subject folder (default: what Rasto has in ③ Save to) |
| `--rasto-config NAME` | The config folder (default: what Rasto has in ③ Save to) |

- Chromium only. The plugin adds Rasto's **Debugging port** (⚙ Settings → Browser) to the browser Playwright launches,
  so it works headless too. A scenario's `@C<id>` tag names its video and posts to TestRail like a `.feature` would.
- Recording starts when the scenario opens its `page` (usually during its first step) and catches up to the step
  pytest-bdd is on. After the result, the plugin waits for Rasto to stop before the fixtures tear down, so the video
  ends with the result rather than the clean-up (logout, closing the page).
- One scenario at a time: with `-n` (pytest-xdist) it stops with an error.
- In CI on Linux, Rasto itself still needs a display server: run it under `xvfb-run`.
- It records the scenario's `page` tab only: popups and other tabs the scenario opens aren't in the video.
- Automated steps take a fraction of a second each; Playwright's `--slowmo 250` (pytest-playwright) makes the video
  easier to follow.

## API scenarios

A scenario is an API recording when none of its steps asks for `page`, directly or through the fixtures it needs. The
plugin decides before the first step, so the right kind of recording starts:

- The recording starts with the scenario (no countdown, no capture) and follows the steps like a video one.
- While it runs, `requests.Session.send`, `httpx.Client.send` and `httpx.AsyncClient.send` are wrapped: each call is
  sent to Rasto with its method, URL, headers and body, the response's status, headers and body, when it started and
  how long it took, or the error when the call failed (connection refused, timeout). The test gets the library's own
  response (or exception) untouched, even if the plugin itself fails to describe a call (it warns instead). The
  wrappers go in when the recording starts and come out when the case closes, so calls made by fixtures cleaning up
  afterwards aren't part of it. A test that patches `send` itself (`monkeypatch.setattr(requests.Session, "send", …)`)
  keeps its patch, and gets the library's original back afterwards.
- A call that followed redirects is logged as one exchange per hop.
- Rasto redacts secrets (authorization, cookies, tokens, passwords, card fields) before it stores anything; the plugin
  sends the calls only to Rasto on 127.0.0.1, with the password of a `user:password@` URL taken out. The error text of
  a failed call is cleaned before it leaves the test too: query strings and user:password are taken out of any URL in
  it (host, path and the kind of error stay), and it is cut at 1 KB.

What it leaves, next to your video recordings and numbered the same way: the step log (`.json`, `kind: "api"`, each
step with its calls), a `.har` with all of them, and the `.html` report, which opens on the failing step and its calls.
History shows it with an **API** pill, and TestRail posting attaches the same files (Rumo gets the results, without
attachments for now). With the example,
`Delete a note` fails because the service answers 405: its report shows the `DELETE` and the 405 under *When I delete
that note*.

Limits:

- Only `requests` and `httpx` (sync and async, including `httpx.get()` and friends) are captured. `urllib`, `aiohttp`,
  `http.client`, gRPC and others aren't, nor are calls made by another process (a server under test calling a third
  service).
- Bodies are sent as text, up to 1 MB each (larger ones are cut with a note). Binary bodies (images, archives) are
  noted by size only. A response read with `stream=True` (requests) or `client.stream()` (httpx), and a request body
  sent from a generator or file, show as *streamed body, not captured*: the plugin never reads a stream the test needs.
- Calls are sent to Rasto as they finish, while the test waits a few milliseconds; with `httpx.AsyncClient` that happens
  off the event loop, under asyncio or trio.
- Stopping the run with Ctrl-C stops the scenario's recording at the end of the session (the case gets no result), so
  the next run doesn't find Rasto busy. If Rasto stays busy anyway, the plugin waits up to 2 minutes once, then only
  5 s for each following scenario.
- In a video recording (a scenario that uses `page`), `requests` / `httpx` calls aren't logged, before or after the page
  opens: the browser's own traffic is in that recording's `.har`. A page opened behind the steps' back (for example
  `request.getfixturevalue("page")` inside a step) isn't seen in time: that scenario stays an API recording, with a
  warning, and has no video.

## Testing the plugin

[`integrations/pytest/tests/`](../integrations/pytest/tests) checks the plugin against a fake Rasto (a local server
that keeps the calls the plugin makes), so it needs neither Rasto nor a browser:

```bash
pip install pytest pytest-bdd requests httpx
pytest integrations/pytest/tests
```
