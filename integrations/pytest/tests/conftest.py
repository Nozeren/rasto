"""
A fake Rasto for the plugin's tests: its remote-control API on a random port, keeping every call the plugin makes, and
a user-data folder with the remote.json that points the plugin at it. Nothing else is needed (no Electron, no browser).
"""
import hashlib
import hmac
import json
import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

pytest_plugins = ["pytester"]

PLUGIN_FOLDER = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(PLUGIN_FOLDER))  # for tests that use the plugin's helpers directly
TOKEN = "test-token"


class FakeRasto:
    def __init__(self, user_data: Path) -> None:
        self.user_data = user_data
        self.calls: list[tuple[str, str, dict | None]] = []
        self.lock = threading.Lock()
        self.recording: dict | None = None  # {"api", "step", "body"}
        self.recordings: list[dict] = []  # each: the /record body, "steps" visited, "exchanges", "result"
        self.refuse_exchanges = False
        self.lose_recordings = False  # a recording ends by itself right after it starts (like the no-picture abort)
        self.proves = True  # False: an impostor on remote.json's port, which can't answer /hello with the token
        self.paths_seen: list[tuple[str, str | None]] = []  # every request: path and Authorization header

    # What the tests look at.
    def exchanges(self, index: int | None = None) -> list[dict]:
        items = self.recordings if index is None else [self.recordings[index]]
        return [exchange for recording in items for exchange in recording["exchanges"]]

    def handle(self, method: str, path: str, body: dict | None) -> tuple[int, dict]:
        with self.lock:
            self.calls.append((method, path, body))
            current = self.recording
            if (method, path) == ("GET", "/status"):
                if not current:
                    return 200, {"recording": False, "compressing": False}
                return 200, {"recording": True, "compressing": False, "step": {"number": current["step"]}}
            if (method, path) == ("POST", "/record"):
                if current:
                    return 409, {"ok": False, "error": "already recording"}
                feature = Path(body["feature"]).read_text(encoding="utf-8")
                self.recording = {"step": 1, "body": body, "feature": feature, "exchanges": [], "result": None}
                self.recordings.append(self.recording)
                if self.lose_recordings:
                    self.recording = None
                return 200, {"ok": True}
            if (method, path) == ("POST", "/control"):
                if not current:
                    return 409, {"ok": False, "error": "Not recording", "view": "save"}
                action = body["action"]
                if action == "next":
                    current["step"] += 1
                elif action in ("pass", "fail", "blocked", "stop"):
                    current["result"] = action
                    self.recording = None
                return 200, {"ok": True}
            if (method, path) == ("POST", "/exchange"):
                if not current or not current["body"].get("api") or self.refuse_exchanges:
                    return 409, {"ok": False, "error": "no API recording is running"}
                current["exchanges"].append({**body, "step": current["step"]})
                return 200, {"ok": True}
            return 404, {"ok": False, "error": f"no route {method} {path}"}


@pytest.fixture
def fake_rasto(tmp_path, monkeypatch):
    user_data = tmp_path / "rasto-user-data"
    user_data.mkdir()
    rasto = FakeRasto(user_data)

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args) -> None:
            pass

        def _serve(self, method: str) -> None:
            rasto.paths_seen.append((self.path, self.headers.get("Authorization")))
            if method == "GET" and self.path.startswith("/hello?nonce="):
                nonce = self.path.split("=", 1)[1]
                secret = TOKEN if rasto.proves else "someone-else"
                status, answer = 200, {"ok": True, "proof": hmac.new(secret.encode(), nonce.encode(), hashlib.sha256).hexdigest()}
            elif self.headers.get("Authorization") != f"Bearer {TOKEN}":
                status, answer = 401, {"ok": False, "error": "bad token"}
            else:
                length = int(self.headers.get("Content-Length") or 0)
                body = json.loads(self.rfile.read(length)) if length else None
                status, answer = rasto.handle(method, self.path, body)
            data = json.dumps(answer).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self) -> None:
            self._serve("GET")

        def do_POST(self) -> None:
            self._serve("POST")

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    (user_data / "remote.json").write_text(json.dumps({"port": server.server_port, "token": TOKEN, "pid": os.getpid()}))
    monkeypatch.setenv("RASTO_USER_DATA", str(user_data))
    monkeypatch.setenv("PYTHONPATH", str(PLUGIN_FOLDER))
    yield rasto
    server.shutdown()
