[Rasto](../README.md) › [Docs](../README.md#docs)

# Recording pytest-bdd scenarios

[`integrations/pytest/pytest_rasto.py`](../integrations/pytest/pytest_rasto.py) is a pytest plugin that records every
pytest-bdd scenario that opens a Playwright `page`: one video per scenario, with the step label following the step
that is running and the case closed as **pass**, **fail** (a step raised) or **blocked** (a step has no definition).
The project under test doesn't need to know about it, and scenarios that never open a browser (API tests) are left
alone.

## Try the example

[`integrations/pytest/example/`](../integrations/pytest/example) has a demo shop and three scenarios that pass, fail
and are blocked, plus one that never opens a browser:

```bash
cd integrations/pytest/example
pip install pytest-bdd pytest-playwright && playwright install chromium
PYTHONPATH=.. pytest -p pytest_rasto --rasto --slowmo 250
```

## In your project

The plugin is one file and isn't on PyPI: put its folder on `PYTHONPATH` (or copy `pytest_rasto.py` into your
project). With Rasto running and **⚙ Settings → Recording → Remote control** on:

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
| `--rasto` | Record every scenario that opens a browser page. Off, the plugin does nothing. |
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
