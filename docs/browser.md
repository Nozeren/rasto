[Rasto](../README.md) › [Docs](../README.md#docs)

# Browser: console, network, tab recording and privacy

Rasto can read the browser you test in through the DevTools protocol (Chrome or Edge), for:

- **Console:** what the page logged (`console.*` calls, uncaught exceptions, the browser's own messages such as failed
  requests), each under the step that was on screen, in the `.json` step log.
- **Network:** every request (headers, timings, text bodies up to 1 MB) as a `.har` file next to the video, with
  secrets redacted. A `.har` (HTTP Archive) opens in the browser's DevTools.
- **Tab recording:** record a tab straight from the browser, even a headless one, with no window on screen.
- **Clicks and typing** and **sensitive-field blur**, in tab recordings.

None of this is needed for a first recording: a plain window recording works with any browser.

## Window or browser tab

| | Window or screen | Browser tab |
|---|---|---|
| Works with | any browser or desktop app | Chrome or Edge started with a debugging port |
| Address bar in the video | yes | no, the page only (URLs are in the `.har`) |
| Clicks and typing shown on the label | no | yes |
| Password and card fields blurred | no | yes, best effort |
| Console errors and network `.har` | yes, when the browser has a debugging port | yes |
| HUD and countdown | yes | no: use the hotkeys |
| Headless browser, nothing on screen | no | yes |
| Linux with Wayland | can give no picture | works |

- [Window or browser tab](#window-or-browser-tab)
- [Start the browser with a debugging port](#start-the-browser-with-a-debugging-port)
- [Console](#console)
- [Network](#network)
- [Tab and headless recording](#tab-and-headless-recording)
- [Sensitive fields](#sensitive-fields)
- [Clicks and typing](#clicks-and-typing)

## Start the browser with a debugging port

Start Chrome (or Edge) with a debugging port and its own profile. Chrome ignores the port on your everyday profile:

```bash
# macOS
open -na "Google Chrome" --args --remote-debugging-port=9222 --user-data-dir="$HOME/.rasto-chrome"
# Linux
google-chrome --remote-debugging-port=9222 --user-data-dir="$HOME/.rasto-chrome"
# Windows
"C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="%USERPROFILE%\.rasto-chrome"
# Headless (add to any of the above)
--headless=new --window-size=1280,800
```

Then, in **⚙ Settings → Browser**, set the **Debugging port** if you didn't use 9222 and turn on what you want
(Console and Network are off by default). Every tab of that browser is captured, including tabs opened during the
recording. If no browser is listening, the recording goes ahead without console and network, and the step log says
why (`"browserConsole": "not captured: …"`, same for `"network"`).

Any program on this computer can control a browser started with a debugging port, so use that profile for testing
only.

## Console

In the step log a step gets a `console` list (debug messages are left out):

```json
{ "at": "00:03.2", "step": "Scenario 2/4", "text": "When I submit the form",
  "console": [{ "at": "00:04.1", "level": "error", "text": "Failed to load resource: the server responded with a status of 500 ()", "source": "https://staging.example.com/api/orders" }] }
```

What is logged while the recording is paused is kept at the pause point with `"paused": true` (it isn't in the video).
**Done** counts the errors and warnings.

## Network

`<seq>_….har` opens in Chrome or Firefox DevTools (Network → import) and HAR viewers. Only requests made while
recording are kept; each entry also has `_videoTime`, `_case` and `_step` (and `_paused`), so a request can be matched
to the moment in the video. The step log gets `"network": { "har": "….har", "requests": 42, "failed": 2 }` (failed:
HTTP 4xx / 5xx or no response), and **Done** shows the same counts. Images, fonts and media are listed without their
bodies.

By default secrets are replaced with `REDACTED`:

- the `Cookie`, `Set-Cookie`, `Authorization`, API-key and CSRF headers;
- in URLs (also in `Location` / `Referer`), form bodies and JSON bodies, any value whose name looks like a password,
  token, secret, API key or session (`password`, `access_token`, `apiKey`, `sessionId`, …), and the same card, IBAN,
  social security, tax and account-number names the blur recognises.

Other text (HTML, plain text) is kept as is. **⚙ Settings → Browser → Secrets** keeps them instead, e.g. to replay
requests; don't share those files.

## Tab and headless recording

The tabs of the browser on the debugging port are listed in **② What to record** next to the windows (marked
**TAB**). A tab is recorded from the browser itself (its page only, without the address bar), so the browser can be
headless and nothing needs to be on screen: no Screen Recording permission, no HUD, no countdown. Step through it with
the hotkeys.

For a recording driven entirely by a script or agent, start Rasto hidden too: `Rasto --hidden` (or
`npm start -- --hidden`, or `RASTO_HIDDEN=1`); launching it again shows the window. The agent drives the same browser
(e.g. Playwright's `connectOverCDP("http://127.0.0.1:9222")`) and Rasto through [remote control](remote-control.md),
with `--tab` instead of `--window`. Linux still needs a display server for Rasto itself (on a server, run it under
`xvfb-run`).


## Sensitive fields

In a tab recording, **⚙ Settings → Browser → Sensitive fields** (on by default) pixelates, in the video itself, every
field it recognises as secret by its name, id, `autocomplete`, placeholder or label (linked, or right before it):

- passwords, card number, CVC and PIN, IBAN and account numbers, social security and tax numbers, tokens, one-time
  codes (the same rule that masks their typing), and every card field (`autocomplete="cc-…"`);
- anything the page marks with `data-rasto-blur` or `class="rasto-blur"`, such as a profile block or an email.

The page reports where those fields are as it scrolls and changes (checked every 200 ms), and each area is drawn as
12 px blocks with a margin, so no original pixels reach the video. **③ Save to** says what will be blurred before you
start.

It's best effort:

- a field with a neutral name and label isn't recognised;
- anything inside an embedded frame, such as a hosted payment form, isn't blurred;
- a field that jumps (a fast scroll) can show for a frame before the blur catches up;
- window and screen recordings can't see the page's fields and aren't blurred.

So record test accounts and test cards, and check the video before sharing it.

## Clicks and typing

A tab has no mouse pointer in the video, so with **⚙ Settings → Browser → Clicks and typing** (on by default) Rasto
shows them: a red ripple where each click lands, and what was clicked or typed on the step label (`Click · Sign in`,
`Type · Email: bob@example.test`, `Choose · Plan: Team`, `Key · Enter`). Typing in one field counts as one action
holding its final value. Password fields and fields that look secret (PIN, card number, CVC, one-time code, token, API
key) always show `••••••`, so not even their length is in the video or the log. The actions are also listed per step
in the step log (`"actions": [{ "at": "00:01.2", "kind": "click", "text": "Email" }]`), in History and in the report.

It works the same for a person or an agent clicking, because it reads the page's own events. It runs in an isolated
world, like a browser extension: the page's scripts can't see it, and nothing is added to the page's DOM. It follows
the tab to new pages; input inside iframes isn't shown.
