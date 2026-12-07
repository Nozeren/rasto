"""
Tests of the plugin's API recordings against a fake Rasto (see conftest.py): each test writes a small pytest-bdd project,
runs it in a subprocess with ``-p pytest_rasto --rasto``, and checks the calls the plugin made.

    pip install pytest pytest-bdd requests httpx
    pytest integrations/pytest/tests
"""
import textwrap

import pytest

# The project under test: a local HTTP server (random port) the steps call, and a fake Playwright ``page`` fixture.
SERVER = r'''
import json, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import pytest

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def send(self, status, data=b"", content_type="application/json", headers=()):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        for name, value in headers:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/json":
            self.send(200, b'{"hello": "world"}', headers=[("Set-Cookie", "a=1"), ("Set-Cookie", "b=2")])
        elif self.path == "/missing":
            self.send(404, b'{"error": "missing"}')
        elif self.path == "/redirect":
            self.send(302, b"", "text/plain", [("Location", "/json")])
        elif self.path == "/big":
            self.send(200, b"x" * 1_500_000, "text/plain")
        elif self.path == "/binary":
            self.send(200, bytes(range(256)) * 4, "image/png")
        elif self.path == "/slow":
            time.sleep(0.2)
            self.send(200, b"done", "text/plain")
        else:
            self.send(404)

    def do_POST(self):
        data = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.send(201, data, self.headers.get("Content-Type") or "application/octet-stream")

@pytest.fixture(scope="session")
def server():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{httpd.server_port}"
    httpd.shutdown()

class FakePage:
    def evaluate(self, script, argument=None):
        self.title = argument

@pytest.fixture
def page():
    return FakePage()
'''


def run(pytester, feature: str, steps: str, *args: str):
    pytester.makeconftest(SERVER)
    pytester.makefile(".feature", api=textwrap.dedent(feature))
    pytester.makepyfile(test_steps="from pytest_bdd import scenarios, given, when, then, parsers\n"
                        "import pytest\nscenarios('api.feature')\n" + textwrap.dedent(steps))
    pytester.makeini("[pytest]\nmarkers =\n    C1\n    C2\n")
    return pytester.runpytest_subprocess("-p", "pytest_rasto", "--rasto", "-p", "no:cacheprovider", *args)


def test_a_scenario_without_a_page_is_an_api_recording_with_its_calls_under_their_steps(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Hello
          @C1
          Scenario: Say hello
            Given nothing
            When I ask for JSON
            Then I post "hi"
        """, """
        import requests
        @given("nothing")
        def nothing():
            pass
        @when("I ask for JSON", target_fixture="answer")
        def ask(server):
            return requests.get(server + "/json", headers={"Authorization": "Bearer s3cret"})
        @then(parsers.parse('I post "{text}"'))
        def post(server, answer, text):
            assert answer.json() == {"hello": "world"}
            assert requests.post(server + "/echo", json={"text": text}).json() == {"text": text}
        """)
    result.assert_outcomes(passed=1)
    [recording] = fake_rasto.recordings
    assert recording["body"]["api"] is True and "tab" not in recording["body"]
    assert "@C1" in recording["feature"] and "Scenario: Say hello" in recording["feature"]
    assert recording["result"] == "pass"
    get, post = recording["exchanges"]
    assert get["step"] == 2 and post["step"] == 3
    assert get["request"]["method"] == "GET" and get["request"]["url"].endswith("/json")
    assert ["Authorization", "Bearer s3cret"] in get["request"]["headers"]  # Rasto redacts it, not the plugin
    assert get["request"]["body"] is None
    assert get["response"]["status"] == 200
    assert get["response"]["body"] == '{"hello": "world"}'
    assert ["Content-Type", "application/json"] in get["response"]["headers"]
    assert [value for name, value in get["response"]["headers"] if name == "Set-Cookie"] == ["a=1", "b=2"]
    assert get["response"]["statusText"] == "OK"
    assert get["startedAt"].endswith("Z") and get["timeMs"] >= 0 and "error" not in get
    assert post["request"]["method"] == "POST" and post["request"]["body"] == '{"text": "hi"}'
    assert post["response"]["status"] == 201 and post["response"]["body"] == '{"text": "hi"}'


def test_fail_blocked_and_outline_rows(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Results
          Background:
            Given the server

          Scenario: Fails
            When I fetch a missing page
            Then it is found

          Scenario: Blocked
            When I do something nobody wrote

          @C2
          Scenario Outline: Rows
            When I ask for <path>

            Examples:
              | path    |
              | json    |
              | missing |
        """, """
        import requests
        @given("the server")
        def the_server(server):
            pass
        @when("I fetch a missing page", target_fixture="answer")
        def missing(server):
            return requests.get(server + "/missing")
        @then("it is found")
        def found(answer):
            assert answer.ok
        @when(parsers.parse("I ask for {path}"))
        def ask(server, path):
            requests.get(server + "/" + path)
        """)
    result.assert_outcomes(passed=2, failed=2)
    fails, blocked, row1, row2 = fake_rasto.recordings
    assert fails["result"] == "fail" and [e["step"] for e in fails["exchanges"]] == [2]
    assert fails["exchanges"][0]["response"]["status"] == 404
    assert blocked["result"] == "blocked" and blocked["exchanges"] == []
    assert row1["result"] == row2["result"] == "pass"
    assert "When I ask for json" in row1["feature"] and "When I ask for missing" in row2["feature"]
    assert "Background:" in row1["feature"] and "@C2" in row1["feature"]
    assert [e["request"]["url"].rsplit("/", 1)[1] for e in fake_rasto.exchanges()] == ["missing", "json", "missing"]


def test_redirects_network_errors_big_binary_and_streamed_bodies(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Edges
          Scenario: Edges
            When I call the edges
        """, """
        import requests
        @when("I call the edges")
        def edges(server):
            assert requests.get(server + "/redirect").json() == {"hello": "world"}
            with pytest.raises(requests.ConnectionError):
                requests.get("http://bob:pw@127.0.0.1:9/nothing-listens-here?token=s3cret", timeout=2)
            assert len(requests.get(server + "/big").text) == 1_500_000
            assert len(requests.get(server + "/binary").content) == 1024
            streamed = requests.get(server + "/big", stream=True)
            assert sum(len(chunk) for chunk in streamed.iter_content(65536)) == 1_500_000
            assert requests.post(server + "/echo", data=iter([b"a", b"b"])).status_code == 201
        """)
    result.assert_outcomes(passed=1)
    redirect, final, failure, big, binary, streamed, upload = fake_rasto.exchanges()
    assert redirect["response"]["status"] == 302 and redirect["request"]["url"].endswith("/redirect")
    assert final["response"]["status"] == 200 and final["request"]["url"].endswith("/json")
    assert final["startedAt"] >= redirect["startedAt"]
    assert "response" not in failure and failure["error"].startswith("ConnectionError")
    assert "/nothing-listens-here?[query removed]" in failure["error"] and "s3cret" not in failure["error"]
    assert "pw" not in failure["error"] and len(failure["error"]) <= 1000
    assert failure["request"]["url"] == "http://bob:REDACTED@127.0.0.1:9/nothing-listens-here?token=s3cret"
    assert big["response"]["body"].startswith("x" * 1000)
    assert big["response"]["body"].endswith("[… truncated by pytest_rasto: 1500000 bytes in all]")
    assert binary["response"]["body"] == "[binary body, 1024 bytes, not captured]"
    assert streamed["response"]["body"] == "[streamed body, not captured]"
    assert upload["request"]["body"] == "[streamed body, not captured]"


def test_httpx_sync_and_async(pytester, fake_rasto):
    pytest.importorskip("httpx")
    result = run(pytester, """
        Feature: httpx
          Scenario: Both clients
            When I call with httpx
            And I call with httpx asynchronously
        """, """
        import asyncio, httpx
        @when("I call with httpx")
        def sync_call(server):
            with httpx.Client(follow_redirects=True) as client:
                assert client.get(server + "/redirect").json() == {"hello": "world"}
                with client.stream("GET", server + "/big") as streamed:
                    assert sum(len(chunk) for chunk in streamed.iter_bytes()) == 1_500_000
            with pytest.raises(httpx.ConnectError):
                httpx.get("http://127.0.0.1:9/nothing?key=s3cret")
        @when("I call with httpx asynchronously")
        def async_call(server):
            async def calls():
                async with httpx.AsyncClient() as client:
                    answers = await asyncio.gather(client.get(server + "/slow"), client.post(server + "/echo", json=[1]))
                    assert [answer.status_code for answer in answers] == [200, 201]
            asyncio.run(calls())
        """)
    result.assert_outcomes(passed=1)
    redirect, final, streamed, failure, *concurrent = fake_rasto.exchanges()
    assert (redirect["response"]["status"], final["response"]["status"]) == (302, 200)
    assert [value for name, value in final["response"]["headers"] if name == "set-cookie"] == ["a=1", "b=2"]
    assert streamed["response"]["body"] == "[streamed body, not captured]"
    assert failure["error"].startswith("ConnectError") and failure["step"] == 1 and "s3cret" not in failure["error"]
    assert sorted((e["request"]["method"], e["response"]["status"], e["step"]) for e in concurrent) == [
        ("GET", 200, 2), ("POST", 201, 2)]
    slow = next(e for e in concurrent if e["request"]["method"] == "GET")
    assert slow["timeMs"] >= 150 and slow["response"]["body"] == "done"


def test_a_scenario_with_a_page_stays_a_video_recording_and_sends_no_calls(pytester, fake_rasto):
    result = run(pytester, """
        Feature: UI
          Scenario: Shop
            Given I call the API first
            When I open the shop
        """, """
        import requests
        @given("I call the API first")
        def api_first(server):
            requests.get(server + "/json")
        @when("I open the shop")
        def open_shop(page, server):
            requests.get(server + "/json")
        """)
    result.assert_outcomes(passed=1)
    [recording] = fake_rasto.recordings
    assert recording["body"]["tab"].startswith("rasto-") and "api" not in recording["body"]
    assert recording["result"] == "pass" and recording["exchanges"] == []
    assert not any(path == "/exchange" for _, path, _ in fake_rasto.calls)


def test_patches_only_while_recording_and_restored_after(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Restore
          Scenario: One call
            When I call
        """, """
        import requests, httpx
        ORIGINAL = (requests.Session.send, httpx.Client.send, httpx.AsyncClient.send)
        @pytest.fixture
        def cleanup(server):
            yield
            requests.get(server + "/json?cleanup")  # after the result: not part of the case
        @when("I call")
        def call(server, cleanup):
            assert requests.Session.send is not ORIGINAL[0]
            requests.get(server + "/json?step")
        def test_after(server):
            assert (requests.Session.send, httpx.Client.send, httpx.AsyncClient.send) == ORIGINAL
            requests.get(server + "/json?outside")
        """)
    result.assert_outcomes(passed=2)
    assert [e["request"]["url"].rsplit("?", 1)[1] for e in fake_rasto.exchanges()] == ["step"]


def test_a_refused_exchange_warns_once_and_the_test_still_passes(pytester, fake_rasto):
    fake_rasto.refuse_exchanges = True
    result = run(pytester, """
        Feature: Refused
          Scenario: Two calls
            When I call twice
        """, """
        import requests
        @when("I call twice")
        def twice(server):
            assert requests.get(server + "/json").ok and requests.get(server + "/json").ok
        """, "-s")
    result.assert_outcomes(passed=1)
    assert result.stderr.str().count("Rasto refused an HTTP call") == 1


def test_without_rasto_the_plugin_does_nothing(pytester, fake_rasto):
    pytester.makeconftest(SERVER)
    pytester.makefile(".feature", api="Feature: F\n  Scenario: S\n    When I call\n")
    pytester.makepyfile(test_steps="""
        import requests
        from pytest_bdd import scenarios, when
        scenarios('api.feature')
        @when("I call")
        def call(server):
            requests.get(server + "/json")
        """)
    pytester.runpytest_subprocess("-p", "pytest_rasto").assert_outcomes(passed=1)
    assert fake_rasto.calls == []


def test_a_page_opened_behind_the_steps_back_stays_an_api_recording(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Sneaky
          Scenario: Page by name
            When I open a page by name
        """, """
        import requests
        @when("I open a page by name")
        def by_name(request, server):
            request.getfixturevalue("page")
            requests.get(server + "/json")
        """, "-s")
    result.assert_outcomes(passed=1)
    [recording] = fake_rasto.recordings
    assert recording["body"]["api"] is True and len(recording["exchanges"]) == 1
    assert "it stays an API recording (no video)" in result.stderr.str()


def test_error_text_keeps_host_path_and_kind_but_not_secrets():
    import pytest_rasto
    url = "https://bob:pw@api.example/v1/users?token=s3cret&page=2"
    message = ("HTTPSConnectionPool(host='api.example', port=443): Max retries exceeded with url: "
               "/v1/users?token=s3cret&page=2 (Caused by NameResolutionError) while redirected to "
               "https://other.example/login?session=abc")
    text = pytest_rasto._error(ConnectionError(message), url)
    assert text.startswith("ConnectionError: HTTPSConnectionPool(host='api.example', port=443)")
    assert "/v1/users?[query removed] (Caused by NameResolutionError)" in text
    assert "https://other.example/login?[query removed]" in text
    assert "s3cret" not in text and "session=abc" not in text
    assert pytest_rasto._error(OSError(f"at {url}"), url) == "OSError: at https://api.example/v1/users?[query removed]"
    assert len(pytest_rasto._error(OSError("x" * 5000))) == 1000


def test_error_cleaning_is_fast_on_huge_messages():
    import time
    import pytest_rasto
    for message in ("a" * 80_000, "http://" + "a" * 80_000 + "?q=1", ("x" * 50 + " ") * 2000, "a1+.-" * 20_000):
        started = time.perf_counter()
        text = pytest_rasto._error(OSError(message), "http://h/p?q=1")
        assert time.perf_counter() - started < 0.5 and len(text) <= 1000


def test_a_test_patching_send_keeps_its_patch_and_gets_the_original_back(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Patched
          Scenario: Patched
            When I patch send
          Scenario: Not patched
            When I call
        """, """
        import requests, httpx
        ORIGINAL = requests.Session.send
        @when("I patch send")
        def patch(monkeypatch, server):
            fake = lambda session, request, **kwargs: "fake"
            monkeypatch.setattr(requests.Session, "send", fake)
            assert requests.get(server + "/json") == "fake"
        @when("I call")
        def call(server):
            requests.get(server + "/json?second")
        def test_after(server):
            assert requests.Session.send is ORIGINAL
            requests.get(server + "/json?outside")
        """)
    result.assert_outcomes(passed=3)
    patched, second = fake_rasto.recordings
    assert patched["exchanges"] == [] and patched["result"] == "pass"
    # Captured once, not twice (no stacked wrappers), and nothing outside a scenario.
    assert [e["request"]["url"].rsplit("?", 1)[-1] for e in second["exchanges"]] == ["second"]


def test_the_library_s_own_exception_reaches_the_test_even_when_describing_the_call_fails(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Errors
          Scenario: Errors
            When I misuse the libraries
        """, """
        import requests, httpx, pytest_rasto
        @when("I misuse the libraries")
        def misuse(server, monkeypatch):
            with pytest.raises(ValueError, match="PreparedRequests"):
                requests.Session().send(requests.Request("GET", server + "/json"))
            def broken(*args):
                raise RuntimeError("describing failed")
            monkeypatch.setattr(pytest_rasto, "_requests_request", broken)
            monkeypatch.setattr(pytest_rasto, "_httpx_request", broken)
            with pytest.raises(requests.ConnectionError):
                requests.get("http://127.0.0.1:9/x", timeout=2)
            with pytest.raises(httpx.ConnectError):
                httpx.get("http://127.0.0.1:9/x")
            assert requests.get(server + "/json").json() == {"hello": "world"}
            assert httpx.get(server + "/json").json() == {"hello": "world"}
        """, "-s")
    result.assert_outcomes(passed=1)
    assert result.stderr.str().count("could not describe an HTTP call") >= 1


def test_httpx_async_under_trio(pytester, fake_rasto):
    pytest.importorskip("trio")
    result = run(pytester, """
        Feature: Trio
          Scenario: Trio
            When I call under trio
        """, """
        import httpx, trio
        @when("I call under trio")
        def under_trio(server):
            async def calls():
                async with httpx.AsyncClient() as client:
                    assert (await client.get(server + "/json")).status_code == 200
                    with pytest.raises(httpx.ConnectError):
                        await client.get("http://127.0.0.1:9/x")
            trio.run(calls)
        """, "-s")
    result.assert_outcomes(passed=1)
    good, bad = fake_rasto.exchanges()
    assert good["response"]["status"] == 200 and bad["error"].startswith("ConnectError")
    assert "could not" not in result.stderr.str()


def test_ctrl_c_mid_scenario_stops_the_recording(pytester, fake_rasto):
    result = run(pytester, """
        Feature: Interrupted
          Scenario: Interrupted
            When I call
            And the user presses Ctrl-C
            Then nothing
        """, """
        import requests
        @when("I call")
        def call(server):
            requests.get(server + "/json")
        @when("the user presses Ctrl-C")
        def interrupt():
            raise KeyboardInterrupt
        @then("nothing")
        def nothing():
            pass
        """)
    assert "KeyboardInterrupt" in result.stdout.str()
    [recording] = fake_rasto.recordings
    assert recording["result"] == "stop" and len(recording["exchanges"]) == 1
    assert fake_rasto.recording is None


def test_a_recording_that_ended_by_itself_says_which_view_rasto_is_in(pytester, fake_rasto):
    fake_rasto.lose_recordings = True
    result = run(pytester, """
        Feature: Lost
          Scenario: Lost
            Then it fails
        """, """
        @then("it fails")
        def fails():
            assert False
        """, "-s")
    result.assert_outcomes(failed=1)
    assert "could not close the case as fail: Not recording (Rasto's view: save)" in result.stderr.str()


def test_a_port_that_cannot_prove_it_is_rasto_never_gets_the_token_or_the_calls(pytester, fake_rasto):
    # remote.json left by a Rasto that crashed; another program now listens on its port.
    fake_rasto.proves = False
    result = run(
        pytester,
        "Feature: F\n  Scenario: S\n    Given a call\n",
        "@given('a call')\ndef _():\n    pass\n",
    )
    assert "Rasto isn't running" in result.stderr.str() + result.stdout.str()
    assert [path for path, _ in fake_rasto.paths_seen if not path.startswith("/hello?nonce=")] == []
    assert all(auth is None for _, auth in fake_rasto.paths_seen)
