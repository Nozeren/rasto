"""
pytest-bdd plugin: records every scenario with Rasto, with the current step following the step that is running.

    PYTHONPATH=path/to/rasto/integrations/pytest pytest -p pytest_rasto --rasto [--rasto-subject X] [--rasto-config Y]

Each scenario becomes one recording of one case, closed as pass, fail (a step raised) or blocked (a step has no
definition):

- A scenario whose steps use a Playwright ``page`` is a video recording: Rasto records that browser tab (headless too)
  from the moment the page opens and steps along with pytest-bdd.
- Any other scenario is an API recording (no video): it starts with the scenario, and every HTTP call made through
  ``requests`` or ``httpx`` (sync or async) while it runs is sent to Rasto, which logs it under the current step.

Nothing in the project under test needs to change. Needs Rasto running with remote control on (``rasto start``, or
⚙ Settings → Remote control), and for
video recordings Chromium (Playwright launches it with Rasto's debugging port added). It only uses Rasto's
remote-control API (see the README, "Remote control") and the standard library; requests and httpx are patched only if
the project has them, and only while an API recording runs.
"""
from __future__ import annotations

import contextvars
import hashlib
import hmac
import json
import os
import re
import secrets
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from datetime import datetime, timezone
from pathlib import Path

import pytest

# The Rasto state of each test item, by node id.
_cases: dict[str, "_Case"] = {}


def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("rasto", "Record pytest-bdd scenarios with Rasto")
    group.addoption("--rasto", action="store_true", help="Record every pytest-bdd scenario with Rasto (video or API).")
    group.addoption("--rasto-subject", metavar="NAME", help="Rasto subject folder (default: what Rasto has in ③ Save to).")
    group.addoption("--rasto-config", metavar="NAME", help="Rasto config folder (default: what Rasto has in ③ Save to).")


# --- Rasto's remote control --------------------------------------------------------------------------------------------


def _user_data() -> Path:
    """Rasto's user-data folder, as Electron names it; RASTO_USER_DATA overrides it (like bin/remote-client.js)."""
    if os.environ.get("RASTO_USER_DATA"):
        return Path(os.environ["RASTO_USER_DATA"])
    home = Path.home()
    if sys.platform == "darwin":
        return home / "Library" / "Application Support" / "Rasto"
    if sys.platform == "win32":
        return Path(os.environ.get("APPDATA", home / "AppData" / "Roaming")) / "Rasto"
    return Path(os.environ.get("XDG_CONFIG_HOME", home / ".config")) / "Rasto"


def _alive(pid: object) -> bool:
    """Whether a process with this pid exists (another user's counts). A bad pid is not alive."""
    if not isinstance(pid, int) or pid <= 0:
        return False
    if sys.platform == "win32":
        return True  # os.kill(pid, 0) would end it on Windows; the /hello proof decides there
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class _Rasto:
    def __init__(self) -> None:
        folder = _user_data()
        try:
            remote = json.loads((folder / "remote.json").read_text(encoding="utf-8"))
        except FileNotFoundError:
            raise pytest.UsageError(
                f"--rasto: Rasto isn't running with remote control on (no remote.json in {folder}). "
                "Run `rasto start` (hidden, remote control on), or open Rasto and turn on ⚙ Settings → Remote control."
            ) from None
        self.url = f"http://127.0.0.1:{remote['port']}"
        self.token = remote["token"]
        # remote.json may be left by a Rasto that crashed, its port now someone else's: nothing (the token, the
        # requests of the API under test) is sent until the port proves it holds the token.
        if not _alive(remote.get("pid")) or not self._proves_token():
            raise pytest.UsageError(
                f"--rasto: Rasto isn't running (remote.json in {folder} is left from an earlier run). "
                "Run `rasto start`, or open Rasto and turn on ⚙ Settings → Remote control."
            )
        try:
            preferences = json.loads((folder / "settings.json").read_text(encoding="utf-8")).get("preferences", {})
        except (FileNotFoundError, json.JSONDecodeError):
            preferences = {}
        self.port = int(preferences.get("browserPort", 9222))
        self.include_background = bool(preferences.get("includeBackground", True))

    def _proves_token(self) -> bool:
        """GET /hello?nonce=: Rasto answers HMAC-SHA256(token, nonce); the token itself is never sent here."""
        nonce = secrets.token_hex(32)
        try:
            with urllib.request.urlopen(f"{self.url}/hello?nonce={nonce}", timeout=5) as response:
                proof = json.loads(response.read()).get("proof", "")
        except (OSError, ValueError):
            return False
        expected = hmac.new(self.token.encode(), nonce.encode(), hashlib.sha256).hexdigest()
        return isinstance(proof, str) and hmac.compare_digest(proof, expected)

    def _call(self, method: str, path: str, body: dict | None = None) -> dict:
        request = urllib.request.Request(
            self.url + path,
            method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            return json.loads(error.read() or b"{}") or {"ok": False, "error": str(error)}
        except OSError as error:
            return {"ok": False, "error": f"Rasto can't be reached ({error})"}

    def status(self) -> dict:
        return self._call("GET", "/status")

    def record(self, feature: Path, tab: str | None, subject: str | None, config: str | None) -> dict:
        """Starts a video recording of ``tab``, or an API recording when ``tab`` is None."""
        body: dict = {"feature": str(feature)}
        if tab is None:
            body["api"] = True
        else:
            body["tab"] = tab
        if subject:
            body["subject"] = subject
        if config:
            body["config"] = config
        return self._call("POST", "/record", body)

    def control(self, action: str) -> dict:
        return self._call("POST", "/control", {"action": action})

    def exchange(self, exchange: dict) -> dict:
        return self._call("POST", "/exchange", exchange)

    busy = False  # Rasto stayed busy for a whole wait once: don't wait 2 minutes again for each scenario

    def wait(self, until, timeout: float = 120) -> dict:
        """Polls the status until ``until(status)`` holds (or the timeout passes) and returns the last status."""
        deadline = time.monotonic() + timeout
        status = self.status()
        while not until(status) and time.monotonic() < deadline:
            time.sleep(0.2)
            status = self.status()
        return status


def _idle(status: dict) -> bool:
    return not status.get("recording") and not status.get("compressing")


def _wait_idle(rasto: _Rasto) -> bool:
    """Waits for Rasto to be free for the next recording: up to 2 minutes, or 5 s once it has been busy that long."""
    status = rasto.wait(_idle, timeout=5 if rasto.busy else 120)
    if _idle(status):
        rasto.busy = False
        return True
    rasto.busy = True
    return False


def _warn(message: str) -> None:
    sys.stderr.write(f"\n[rasto] {message}\n")


# --- One scenario = one case ---------------------------------------------------------------------------------------------


class _Case:
    def __init__(self, feature, scenario) -> None:
        self.feature = feature
        self.scenario = scenario
        # The feature's Background (and its Rule's) come first in scenario.steps.
        self.steps = list(scenario.steps)
        backgrounds = (feature.background, getattr(getattr(scenario, "rule", None), "background", None))
        self.background = sum(len(background.steps) for background in backgrounds if background is not None)
        self.started = -1  # index in self.steps of the step pytest-bdd is running
        self.finished = 0  # steps that ran to the end
        self.api = False  # an API recording (no page) rather than a video one
        self.recording = False
        self.closed = False
        self.capturing = False
        self.refused = False  # Rasto refused an exchange (warned once)

    def feature_text(self) -> str:
        """The scenario alone, as a .feature Rasto can load: its tags (the @C<id> case id), Background and steps."""
        def step_line(step) -> str:
            keyword = (getattr(step, "keyword", "") or step.type).strip()
            return f"    {keyword} {step.name}"

        lines = [f"Feature: {self.feature.name}", ""]
        if self.background:
            lines += ["  Background:", *map(step_line, self.steps[: self.background]), ""]
        tags = sorted(set(self.feature.tags) | set(self.scenario.tags))
        if tags:
            lines.append("  " + " ".join("@" + tag for tag in tags))
        lines += [f"  Scenario: {self.scenario.name}", *map(step_line, self.steps[self.background :]), ""]
        return "\n".join(lines)

    def rasto_step(self, rasto: _Rasto, index: int) -> int | None:
        """Rasto's step number (1-based) for pytest-bdd's step ``index``; None while in a Background Rasto leaves out."""
        if rasto.include_background:
            return index + 1
        return index - self.background + 1 if index >= self.background else None


def _sync(rasto: _Rasto, case: _Case) -> None:
    """Moves Rasto to the step pytest-bdd is running, whatever step it is on now."""
    target = case.rasto_step(rasto, case.started)
    if target is None:
        return
    for _ in range(len(case.steps)):
        step = (rasto.status().get("step") or {}).get("number")
        if step is None or step >= target:
            return
        rasto.control("next")


def _close(rasto: _Rasto, case: _Case, result: str) -> None:
    if case.recording and not case.closed:
        case.closed = True
        # Calls made after the result (fixture clean-up) aren't part of the case.
        _stop_capture(case)
        answer = rasto.control(result)
        if not answer.get("ok"):
            view = f" (Rasto's view: {answer['view']})" if answer.get("view") else ""
            _warn(f"could not close the case as {result}: {answer.get('error')}{view}")


def _record_feature(rasto: _Rasto, case: _Case, tab: str | None, request) -> dict:
    with tempfile.TemporaryDirectory(prefix="rasto-") as folder:
        # Rasto reads the file before it answers, so it can go right after.
        feature = Path(folder) / (Path(case.feature.filename).stem + ".feature")
        feature.write_text(case.feature_text(), encoding="utf-8")
        return rasto.record(feature, tab, request.config.getoption("rasto_subject"), request.config.getoption("rasto_config"))


# --- Does the scenario open a page? -------------------------------------------------------------------------------------


def _fixture_closure(request, names) -> set[str]:
    """``names`` and every fixture they depend on, as pytest would resolve them for this test."""
    manager, seen, todo = request._fixturemanager, set(), list(names)
    while todo:
        name = todo.pop()
        if name in seen:
            continue
        seen.add(name)
        try:
            definitions = manager.getfixturedefs(name, request.node)
        except TypeError:  # pytest < 8.1 takes the node id
            definitions = manager.getfixturedefs(name, request.node.nodeid)
        if definitions:
            todo.extend(definitions[-1].argnames)
    return seen


def _uses_page(request, scenario) -> bool:
    """Whether a step of the scenario (or a fixture it needs) asks for Playwright's ``page``.

    Decided before the first step so the right kind of recording starts. A page opened another way (e.g.
    ``request.getfixturevalue("page")`` in a step) isn't seen: that scenario stays an API recording.
    """
    if "page" in request.fixturenames:
        return True
    try:
        from pytest_bdd.scenario import get_step_function
        from pytest_bdd.utils import get_required_args
    except ImportError:
        return False
    names: set[str] = set()
    for step in scenario.steps:
        try:
            context = get_step_function(request=request, step=step)
        except Exception:
            context = None
        if context is not None:
            names.update(get_required_args(context.step_func))
    try:
        return "page" in _fixture_closure(request, names)
    except Exception:
        return "page" in names


# --- HTTP calls made through requests and httpx -------------------------------------------------------------------------

_MAX_BODY = 1_000_000  # bytes of a body sent to Rasto; it keeps up to 1 MB too
_TEXT_TYPES = ("json", "xml", "html", "javascript", "x-www-form-urlencoded", "csv", "yaml", "graphql")


def _iso(seconds: float) -> str:
    return datetime.fromtimestamp(seconds, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _body(data, content_type: str | None = None) -> str | None:
    """A body as text for Rasto: decoded, capped at _MAX_BODY, or a note when it is binary or not available."""
    if data is None:
        return None
    if isinstance(data, str):
        data = data.encode("utf-8", "surrogatepass")
    if not isinstance(data, (bytes, bytearray, memoryview)):
        return "[streamed body, not captured]"
    data = bytes(data)
    size = len(data)
    part = data[:_MAX_BODY]
    content_type = (content_type or "").lower()
    charset = "utf-8"
    if "charset=" in content_type:
        charset = content_type.split("charset=", 1)[1].split(";")[0].strip().strip('"') or "utf-8"
    try:
        # A cut can split a character: ignore a broken one at the end only.
        text = part.decode(charset, "strict" if size <= _MAX_BODY else "ignore")
    except (UnicodeDecodeError, LookupError):
        textual = content_type.startswith("text/") or any(kind in content_type for kind in _TEXT_TYPES)
        if not textual:
            return f"[binary body, {size} bytes, not captured]"
        text = part.decode("utf-8", "replace")
    if size > _MAX_BODY:
        text += f"\n[… truncated by pytest_rasto: {size} bytes in all]"
    return text


def _headers(headers) -> list[list[str]]:
    """Headers as [name, value] pairs, a repeated one (Set-Cookie) once per value, as Rasto takes them."""
    if headers is None:
        return []
    if hasattr(headers, "multi_items"):  # httpx
        return [[str(name), str(value)] for name, value in headers.multi_items()]
    return [[str(name), str(value)] for name, value in headers.items()]


def _requests_response_headers(response) -> list[list[str]]:
    # requests folds repeated headers into one; urllib3's own (response.raw) keeps them apart.
    raw = getattr(getattr(response, "raw", None), "headers", None)
    if raw is not None and hasattr(raw, "getlist"):
        try:
            return [[str(name), str(value)] for name in dict.fromkeys(raw.keys()) for value in raw.getlist(name)]
        except Exception:
            pass
    return _headers(response.headers)


# The lookbehind makes a scheme start only where a word starts, so a long run of letters is scanned once (linear).
_URL = re.compile(r"(?<![a-z0-9+.-])(?P<start>[a-z][a-z0-9+.-]{0,30}://)(?P<user>[^\s/@'\"]+@)?(?P<rest>[^\s?#'\"]*)(?P<query>\?(?!\[query removed\])[^\s#'\"]*)?", re.I)
_MAX_ERROR = 1000


def _error(error: BaseException, url: str | None = None) -> str:
    """The exception's type and message, without what may hold secrets: query strings (``?token=…``) and user:password
    in URLs, whether the message has the whole URL or, like urllib3, only its path. Host, path and the kind of error
    stay, and it is capped at about 1 KB."""
    try:
        message = f"{type(error).__name__}: {error}"
    except Exception:  # an exception whose str() fails
        message = type(error).__name__
    # Cut before cleaning, so a huge message (a quoted body, a long path) costs nothing; cut again after.
    message = message[: _MAX_ERROR * 4]
    if url:
        parts = urllib.parse.urlsplit(str(url))
        if parts.username or parts.password:
            message = message.replace(parts.netloc, parts.netloc.rsplit("@", 1)[1])
        if parts.query:
            message = message.replace("?" + parts.query, "?[query removed]")
    # Any other URL in the message (a redirect's target, a proxy): no user:password, no query.
    message = _URL.sub(lambda m: m["start"] + m["rest"] + ("?[query removed]" if m["query"] else ""), message)
    return message if len(message) <= _MAX_ERROR else message[: _MAX_ERROR - 1] + "…"


def _url(url) -> str:
    """The URL without the password of a ``user:password@`` part (Rasto redacts query and body secrets itself)."""
    url = str(url)
    parts = urllib.parse.urlsplit(url)
    if parts.password is None:
        return url
    host = parts.netloc.rsplit("@", 1)[1]
    return urllib.parse.urlunsplit(parts._replace(netloc=f"{parts.username}:REDACTED@{host}"))


def _requests_request(prepared) -> dict:
    return {
        "method": prepared.method,
        "url": _url(prepared.url),
        "headers": _headers(prepared.headers),
        "body": _body(prepared.body, prepared.headers.get("Content-Type")),
    }


def _requests_response(response) -> dict:
    # A streamed response (stream=True) the test hasn't read yet is left for the test to read.
    content = response._content if response._content is not False else None
    body = _body(content, response.headers.get("Content-Type")) if content is not None else "[streamed body, not captured]"
    return {"status": response.status_code, "statusText": response.reason or "",
            "headers": _requests_response_headers(response), "body": body}


def _httpx_request(request) -> dict:
    try:
        content = request.content
    except Exception:  # httpx.RequestNotRead: a streamed upload
        content = object()
    return {
        "method": request.method,
        "url": _url(request.url),
        "headers": _headers(request.headers),
        "body": _body(content, request.headers.get("content-type")) if content != b"" else None,
    }


def _httpx_response(response) -> dict:
    try:
        content = response.content
        body = _body(content, response.headers.get("content-type"))
    except Exception:  # httpx.ResponseNotRead: stream=True and not read yet
        body = "[streamed body, not captured]"
    return {"status": response.status_code, "statusText": response.reason_phrase or "",
            "headers": _headers(response.headers), "body": body}


def _elapsed_ms(response) -> float:
    try:
        return response.elapsed.total_seconds() * 1000
    except Exception:  # httpx before the response is closed
        return 0.0


def _exchanges(hops, started: float, total_ms: float, describe_request, describe_response) -> list[dict]:
    """One exchange per hop of a call that followed redirects: the earlier hops (``history``), then the last one,
    which gets the rest of the call's time."""
    exchanges, at = [], started
    for index, hop in enumerate(hops):
        last = index == len(hops) - 1
        ms = max(total_ms - (at - started) * 1000, 0.0) if last else _elapsed_ms(hop)
        exchanges.append({
            "request": describe_request(hop.request),
            "response": describe_response(hop),
            "startedAt": _iso(at),
            "timeMs": round(ms, 1),
        })
        at += ms / 1000
    return exchanges


# The wrapper of each patched send, found by its ``_rasto`` mark. A wrapper only captures while ``_sink`` holds the
# open case's sink; otherwise (between scenarios, or left in place by a test's own monkeypatch) it just calls the
# original. ``_INSIDE`` stops a call from being captured twice (requests' redirects call send again; a test's patch may
# wrap ours).
_INSIDE: contextvars.ContextVar = contextvars.ContextVar("rasto_inside", default=False)
_sink = None  # the open case's sink, or None
_warned: set[str] = set()


def _warn_once(key: str, message: str) -> None:
    if key not in _warned:
        _warned.add(key)
        _warn(message)


def _deliver(exchanges) -> None:
    """Sends the exchanges built by ``exchanges()`` to the open case; never raises (the evidence must not break the
    test)."""
    sink = _sink
    if sink is None:
        return
    try:
        built = exchanges()
    except Exception as error:
        _warn_once(f"describe {type(error).__name__}", f"could not describe an HTTP call for Rasto: {_error(error)}")
        return
    for exchange in built:
        try:
            sink(exchange)
        except Exception as error:
            _warn_once("send", f"could not send an HTTP call to Rasto: {_error(error)}")


async def _deliver_async(exchanges) -> None:
    """``_deliver`` off the event loop (anyio's worker thread, so asyncio and trio both work), or inline if that fails."""
    if _sink is None:
        return
    try:
        import anyio.to_thread
        await anyio.to_thread.run_sync(_deliver, exchanges)
    except Exception:
        _deliver(exchanges)


def _requests_wrapper(original):
    def send(session, request, **kwargs):
        if _sink is None or _INSIDE.get():
            return original(session, request, **kwargs)
        token = _INSIDE.set(True)
        started, clock = time.time(), time.perf_counter()
        try:
            response = original(session, request, **kwargs)
        except BaseException as error:
            if isinstance(error, Exception):
                _deliver(lambda error=error: [{
                    "request": _requests_request(request), "startedAt": _iso(started),
                    "timeMs": round((time.perf_counter() - clock) * 1000, 1), "error": _error(error, request.url),
                }])
            raise
        finally:
            _INSIDE.reset(token)
        total = (time.perf_counter() - clock) * 1000
        _deliver(lambda: _exchanges([*(response.history or []), response], started, total, _requests_request,
                                    _requests_response))
        return response

    return send


def _httpx_exchanges(request, response, started, clock, error=None) -> list[dict]:
    total = (time.perf_counter() - clock) * 1000
    if error is not None:
        return [{"request": _httpx_request(request), "startedAt": _iso(started), "timeMs": round(total, 1),
                 "error": _error(error, str(request.url))}]
    return _exchanges([*(response.history or []), response], started, total, _httpx_request, _httpx_response)


def _httpx_wrapper(original):
    def send(client, request, *args, **kwargs):
        if _sink is None or _INSIDE.get():
            return original(client, request, *args, **kwargs)
        token = _INSIDE.set(True)
        started, clock = time.time(), time.perf_counter()
        try:
            response = original(client, request, *args, **kwargs)
        except Exception as error:
            _deliver(lambda error=error: _httpx_exchanges(request, None, started, clock, error))
            raise
        finally:
            _INSIDE.reset(token)
        _deliver(lambda: _httpx_exchanges(request, response, started, clock))
        return response

    return send


def _httpx_async_wrapper(original):
    async def send(client, request, *args, **kwargs):
        if _sink is None or _INSIDE.get():
            return await original(client, request, *args, **kwargs)
        token = _INSIDE.set(True)
        started, clock = time.time(), time.perf_counter()
        try:
            response = await original(client, request, *args, **kwargs)
        except Exception as error:
            _INSIDE.reset(token)
            token = None
            # Before the test gets the exception or the response, so the call lands under its step.
            await _deliver_async(lambda error=error: _httpx_exchanges(request, None, started, clock, error))
            raise
        finally:
            if token is not None:
                _INSIDE.reset(token)
        await _deliver_async(lambda: _httpx_exchanges(request, response, started, clock))
        return response

    return send


def _targets():
    """(class, attribute, wrapper factory) of each send to wrap, for the libraries the project has."""
    targets = []
    try:
        import requests
        targets.append((requests.Session, "send", _requests_wrapper))
    except ImportError:
        pass
    try:
        import httpx
        targets += [(httpx.Client, "send", _httpx_wrapper), (httpx.AsyncClient, "send", _httpx_async_wrapper)]
    except ImportError:
        pass
    return targets


def _install() -> None:
    for owner, name, factory in _targets():
        current = owner.__dict__.get(name)
        if getattr(current, "_rasto", False):
            continue  # ours already (e.g. put back by a test's monkeypatch): it captures again now
        wrapper = factory(current)
        wrapper._rasto = True
        wrapper._rasto_original = current
        setattr(owner, name, wrapper)


def _uninstall() -> None:
    """Puts each original back where our wrapper is still in place. Where a test has put its own patch over ours, the
    test's patch is left alone; our wrapper (if the test puts it back) passes calls through, and is removed at the end
    of the session."""
    global _sink
    _sink = None
    for owner, name, _ in _targets():
        current = owner.__dict__.get(name)
        if getattr(current, "_rasto", False):
            setattr(owner, name, current._rasto_original)


def _start_capture(rasto: _Rasto, case: _Case) -> None:
    global _sink

    def sink(exchange: dict) -> None:
        if case.closed:
            return
        answer = rasto.exchange(exchange)
        if not answer.get("ok") and not case.refused:
            case.refused = True
            _warn(f"Rasto refused an HTTP call of {case.scenario.name!r}: {answer.get('error')}")

    _install()
    _sink = sink
    case.capturing = True


def _stop_capture(case: _Case) -> None:
    if getattr(case, "capturing", False):
        case.capturing = False
        _uninstall()


# --- Hooks ----------------------------------------------------------------------------------------------------------------

_RASTO = pytest.StashKey[_Rasto]()


def pytest_configure(config: pytest.Config) -> None:
    if not config.getoption("rasto"):
        return
    if getattr(config.option, "numprocesses", None) or hasattr(config, "workerinput"):
        raise pytest.UsageError("--rasto records one scenario at a time: run without -n (pytest-xdist).")
    rasto = _Rasto()
    config.stash[_RASTO] = rasto
    _add_debugging_port(rasto.port)


def _rasto(request: pytest.FixtureRequest) -> _Rasto | None:
    return request.config.stash.get(_RASTO, None)


def _add_debugging_port(port: int) -> None:
    """Chromium launched by Playwright also listens on Rasto's debugging port, so Rasto can record its tabs."""
    try:
        from playwright.sync_api import BrowserType
    except ImportError:
        return
    if getattr(BrowserType.launch, "_rasto", False):
        return
    launch = BrowserType.launch

    def launch_with_port(self, *args, **kwargs):
        if self.name == "chromium":
            flags = list(kwargs.get("args") or [])
            if not any(flag.startswith("--remote-debugging-port") for flag in flags):
                flags.append(f"--remote-debugging-port={port}")
            kwargs["args"] = flags
        return launch(self, *args, **kwargs)

    launch_with_port._rasto = True
    BrowserType.launch = launch_with_port


def pytest_bdd_before_scenario(request, feature, scenario) -> None:
    rasto = _rasto(request)
    if not rasto:
        return
    case = _cases[request.node.nodeid] = _Case(feature, scenario)
    if not _uses_page(request, scenario):
        case.api = True
        _start_api(rasto, case, request)


def _start_api(rasto: _Rasto, case: _Case, request) -> None:
    """A scenario without a page: an API recording from its first step, with its HTTP calls."""
    if not _wait_idle(rasto):
        _warn(f"Rasto is still busy with the previous recording; {case.scenario.name!r} is not recorded")
        return
    answer = _record_feature(rasto, case, None, request)
    if not answer.get("ok"):
        _warn(f"{case.scenario.name!r} is not recorded: {answer.get('error')}")
        return
    case.recording = True
    _start_capture(rasto, case)


def pytest_bdd_before_step(request, feature, scenario, step, step_func) -> None:
    rasto, case = _rasto(request), _cases.get(request.node.nodeid)
    if not rasto or not case:
        return
    case.started += 1
    if case.recording and not case.closed:
        _sync(rasto, case)


@pytest.hookimpl(wrapper=True)
def pytest_fixture_setup(fixturedef, request):
    page = yield
    rasto, case = _rasto(request), _cases.get(request.node.nodeid)
    if fixturedef.argname == "page" and rasto and case:
        if case.api:
            _warn(f"{case.scenario.name!r} opened a page its steps don't ask for; it stays an API recording (no video)")
        elif not case.recording:
            _start(rasto, case, page, request)
    return page


def _start(rasto: _Rasto, case: _Case, page, request) -> None:
    """The page exists (usually in the middle of the first UI step): record its tab, then catch up with pytest-bdd."""
    # A title no other tab has, so Rasto picks this one; the page replaces it as soon as it loads something.
    title = f"rasto-{uuid.uuid4().hex[:12]}"
    page.evaluate("title => { document.title = title; }", title)

    if not _wait_idle(rasto):
        _warn(f"Rasto is still busy with the previous recording; {case.scenario.name!r} is not recorded")
        return

    answer = _record_feature(rasto, case, title, request)
    if not answer.get("ok"):
        _warn(f"{case.scenario.name!r} is not recorded: {answer.get('error')}")
        return
    case.recording = True
    if case.started > 0:
        _sync(rasto, case)


def pytest_bdd_step_error(request, feature, scenario, step, step_func, step_func_args, exception) -> None:
    rasto, case = _rasto(request), _cases.get(request.node.nodeid)
    if rasto and case:
        _close(rasto, case, "fail")


def pytest_bdd_step_func_lookup_error(request, feature, scenario, step, exception) -> None:
    rasto, case = _rasto(request), _cases.get(request.node.nodeid)
    if rasto and case:
        case.started += 1
        if case.recording and not case.closed:
            _sync(rasto, case)
        _close(rasto, case, "blocked")


def pytest_bdd_after_step(request, feature, scenario, step, step_func, step_func_args) -> None:
    case = _cases.get(request.node.nodeid)
    if case:
        case.finished += 1


def pytest_bdd_after_scenario(request, feature, scenario) -> None:
    # Called after a failure or an interruption too (pytest-bdd calls it in a finally): the case passed only if every
    # step ran to the end. Ctrl-C leaves it open, for the session's end to stop.
    rasto, case = _rasto(request), _cases.get(request.node.nodeid)
    if rasto and case and case.finished == len(case.steps):
        _close(rasto, case, "pass")


@pytest.hookimpl(wrapper=True)
def pytest_runtest_teardown(item, nextitem):
    rasto, case = item.config.stash.get(_RASTO, None), _cases.pop(item.nodeid, None)
    if case:
        _stop_capture(case)
    if rasto and case and case.recording:
        # Something stopped the scenario before any result (e.g. a fixture failed): it can't be called passed.
        _close(rasto, case, "blocked")
        # The result shows for 2 s, then Rasto stops: wait for that before the fixtures tear down (logout, closing
        # the page), so the video ends with the result rather than the clean-up.
        rasto.wait(lambda status: not status.get("recording"), timeout=30)
    return (yield)


def pytest_sessionfinish(session: pytest.Session) -> None:
    rasto = session.config.stash.get(_RASTO, None)
    # A scenario interrupted (Ctrl-C) never reaches its teardown: stop its recording, so the next run doesn't find
    # Rasto busy with it.
    for case in list(_cases.values()):
        _stop_capture(case)
        if rasto and case.recording and not case.closed:
            case.closed = True
            answer = rasto.control("stop")
            if not answer.get("ok"):
                _warn(f"could not stop the recording of {case.scenario.name!r}: {answer.get('error')}")
    _cases.clear()
    _uninstall()  # a wrapper a test's monkeypatch put back after the case closed
    if rasto:
        # Rasto compresses the last video after it stops; don't let the run end (and maybe Rasto quit) before that.
        rasto.wait(lambda status: not status.get("compressing"), timeout=300)
