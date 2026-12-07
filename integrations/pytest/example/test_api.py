"""
Steps for features/api.feature, against a tiny notes service started on a random port (standard library only, so the
example runs offline). The steps never open a browser page, so with --rasto each scenario is an API recording and every
call made through ``requests`` lands under its step. "Delete a note" fails on purpose: the service doesn't support
DELETE yet (it answers 405).
"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
import requests
from pytest_bdd import given, parsers, scenarios, then, when

scenarios("features/api.feature")


class NotesHandler(BaseHTTPRequestHandler):
    notes: dict[int, str] = {}

    def log_message(self, *args) -> None:  # quiet
        pass

    def answer(self, status: int, body=None) -> None:
        data = json.dumps(body).encode() if body is not None else b""
        self.send_response(status)
        if body is not None:
            self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if self.path == "/notes":
            return self.answer(200, [{"id": key, "text": text} for key, text in sorted(self.notes.items())])
        self.answer(404, {"error": "not found"})

    def do_POST(self) -> None:
        if self.path != "/notes":
            return self.answer(404, {"error": "not found"})
        length = int(self.headers.get("Content-Length") or 0)
        try:
            text = str(json.loads(self.rfile.read(length) or b"{}").get("text", ""))
        except (ValueError, AttributeError):
            return self.answer(400, {"error": "the body must be a JSON object"})
        if not text.strip():
            return self.answer(400, {"error": "a note needs some text"})
        key = max(self.notes, default=0) + 1
        self.notes[key] = text
        self.answer(201, {"id": key, "text": text})

    def do_DELETE(self) -> None:
        self.answer(405, {"error": "notes can't be deleted yet"})


@pytest.fixture(scope="session")
def service_url():
    server = ThreadingHTTPServer(("127.0.0.1", 0), NotesHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}"
    server.shutdown()


@pytest.fixture
def api(service_url):
    """A requests session on the notes service, which starts empty for each scenario."""
    NotesHandler.notes = {}
    with requests.Session() as session:
        session.headers["Authorization"] = "Bearer example-token"  # Rasto redacts it in what it keeps
        yield session


@given("the notes service is running")
def service_is_running(api, service_url):
    assert api.get(f"{service_url}/notes").status_code == 200


@given(parsers.parse('the note "{text}"'), target_fixture="note")
def a_note(api, service_url, text):
    response = api.post(f"{service_url}/notes", json={"text": text})
    response.raise_for_status()
    return response.json()


@when(parsers.re(r'I add the note "(?P<text>[^"]*)"'), target_fixture="response")
def add_note(api, service_url, text):
    return api.post(f"{service_url}/notes", json={"text": text})


@when("I delete that note", target_fixture="response")
def delete_note(api, service_url, note):
    return api.delete(f"{service_url}/notes/{note['id']}")


@then(parsers.parse("the service answers {status:d}"))
def service_answers(response, status):
    assert response.status_code == status, f"{response.status_code}: {response.text}"


@then(parsers.parse('the notes are "{text}"'))
def notes_are(api, service_url, text):
    assert [note["text"] for note in api.get(f"{service_url}/notes").json()] == [text]


@then("there are no notes")
def no_notes(api, service_url):
    assert api.get(f"{service_url}/notes").json() == []
