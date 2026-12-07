# Rasto from the terminal or an agent, without opening the app (design)

Status: building · Branch: `api-recording` (on top of API recordings) · Asked for by the owner 2026-12-07: "a way to
use rasto only by terminal or agent, currently i have to open the app to use it right"

## Goal

Everything a tester or an agent needs works without ever showing Rasto's window or touching ⚙ Settings: start it,
configure it, record (API, browser tab, window, screen), read History and evidence, post results, render tutorials,
stop it. The window stays available (`rasto show`) but is never required. Video recordings still show the HUD by
default (the person being recorded must see it), with `--no-hud` for unattended runs.

## The pieces

1. **A `rasto` command.** `bin/rasto.js` (the existing `rasto-remote` CLI, renamed in spirit; `rasto-remote` keeps
   working as an alias). Installed on PATH by `rasto integration install cli` (a small launcher in `~/.local/bin` on
   Linux/macOS, `%LOCALAPPDATA%\Rasto\bin` on Windows, or `npm link` from source), and offered by the existing
   `integration install claude`. It finds the app: `RASTO_APP` env, then the installed app (AppImage under ~/Applications
   or ~/apps, /Applications/Rasto.app, %LOCALAPPDATA%\Programs\Rasto), then a source checkout (electron + dist).
2. **Start and stop.**
   - `rasto start [--show] [--no-hud]` launches the app detached and hidden (`--hidden`) with remote control on **for
     this session** (`--remote`: the API starts whatever the saved setting is; the saved setting is not changed),
     waits until `remote.json` answers, prints `{ ok, pid, port, version }`. If it is already running: makes sure
     remote control is on for the session (a second-instance message carrying the args) and returns.
   - `rasto stop` (graceful quit; refuses while recording unless `--force`, which stops and saves first),
     `rasto show` (shows the window), `rasto status` (as today, plus `running: false` when not started).
   - **Auto-start:** every CLI command and every MCP tool that needs the app starts it the same way when it isn't
     running (so an agent never has to know). `RASTO_NO_AUTOSTART=1` turns it off.
3. **Settings without the window.** `rasto config` (list), `rasto config get <key>`, `rasto config set <key> <value>`
   over a documented allow-list of preferences (recordings folder, default subject/config, browser debugging port,
   countdown, failure clip length, capture console/network, keep secrets, HUD, Rumo URL, TestRail URL and user...).
   Secrets (TestRail API key, Rumo token) only from stdin or an env var (`rasto config set testrail.key -` reads stdin),
   stored the way the window stores them (encrypted), never echoed. MCP: `rasto_config` (get/list; set only for
   non-secret keys — an agent can't set credentials). Works whether or not the app is running (writes settings.json
   when stopped, goes through the app when running so it applies at once).
4. **Everything the window does, reachable.** Audit the renderer's features against the remote API and add what is
   missing for a terminal-only user, e.g.: pick the window/tab/screen to record by title or id (exists? check),
   History: list, show one, delete, re-post to TestRail / Rumo, open/print the report path; retry a failed save;
   guides if they have actions. Keep each addition small and documented in docs/remote-control.md.
5. **Hidden means hidden.** With `--hidden`, nothing pops the main window by itself (today closeHud and note-open
   show it): the Done screen, errors and "Stop and save?" go to the API/CLI instead (status carries them). Quitting
   while hidden and recording: stop and save, no dialog.
6. **Agents.** The MCP server auto-starts the app; the skills say "Rasto starts by itself; you never need to open it";
   `rasto doctor` checks the app is found, starts, remote answers, browser port reachable, Piper/ffmpeg for tutorials,
   and prints what to fix.

## Out of scope

A Rasto without Electron (a pure Node daemon): window/screen capture needs Electron, and one process is simpler.
Running on a machine with no display at all (CI): API recordings and browser-tab recordings of a headless browser
should work under `xvfb-run`; document it, don't build more.
