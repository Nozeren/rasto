[Rasto](../README.md) › [Docs](../README.md#docs)

# Development

Rasto is an Electron app written in TypeScript: `src/main.ts` (the main process), `src/renderer.ts` (the window),
`src/tutorial/` (the tutorial engine), `bin/` (CLI, MCP server, agent integration) and `static/` (HTML and CSS).

- [Run from source](#run-from-source)
- [Build the installers](#build-the-installers)
- [Checking a change](#checking-a-change)
- [README images](#readme-images)
- [thumbdeck](#thumbdeck)
- [CI and releases](#ci-and-releases)
- [Design notes](#design-notes)

## Run from source

Needs Node.js and npm, and Git.

```bash
git clone https://github.com/Nozeren/rasto.git && cd rasto
npm install          # npm 11: the electron and ffmpeg-static install scripts are approved in package.json
npm start            # builds TypeScript into dist/ and opens the app
```

**"Electron failed to install correctly"** on `npm start`: on Node 26, Electron's installer exits halfway through
unzipping (exit code 0, no `path.txt`). Run `npm run fix-electron`, which re-extracts the cached download with the
system `unzip` and writes `path.txt`.

Started from a terminal, it inherits the `TESTRAIL_*` variables (see
[TestRail](testrail-and-rumo.md#testrail-access)). Permissions per OS: [Platform notes](platforms.md).

`npm start -- --hidden` (or `RASTO_HIDDEN=1`) starts it without the main window, `--remote` with the remote control on
for that run, `--no-hud` without the recording HUD; `node bin/rasto.js start` does the first two, detached.
`RASTO_USER_DATA=<folder>` gives it (and the CLI and MCP server) another profile, e.g. for tests that must not touch
your everyday Rasto (see [From the terminal](remote-control.md#another-profile)).

## Build the installers

The builds are not signed. Each runs on its own OS (ffmpeg-static downloads the ffmpeg of the OS it is installed on):

```bash
npm run dist         # macOS: release/Rasto-<version>-arm64.dmg (Apple silicon)
npm run dist:win     # Windows: an NSIS installer, release/Rasto Setup <version>.exe
npm run dist:linux   # Linux: release/Rasto-<version>.AppImage
```

## Checking a change

`npm run typecheck` and `npm run build` show that it compiles, not that it works. Exercise the real thing: `npm start`,
the remote API through `bin/rasto.js`, or the pytest example in
[`integrations/pytest/example/`](../integrations/pytest/example). For a recording, check the output file itself.

`RASTO_SNAPSHOT=/tmp/ui.png npm start` renders the app window (only that window, no screen permission needed) to a
PNG and quits. Before that, `RASTO_SNAPSHOT_JS='…'` runs a script in the page (e.g. load a case, switch view),
`RASTO_SNAPSHOT_DELAY=<ms>` sets the waits, and `RASTO_SNAPSHOT_TARGET=hud` captures the recording HUD instead. Handy
to check layout changes.

`npm run check:redaction` checks what Rasto masks before it stores a `.har` or an API recording (headers, URLs, JSON
and form bodies, cut bodies, error text) against the built code.

After editing [`skills/`](../skills) or the MCP server, refresh the plugin's copies with
`node bin/integration.js integration sync-plugin` (`--check` exits 1 when they are out of date).

## README images

`npm run screenshots` regenerates `docs/screenshots/*.png` and `docs/demo.gif`: it records a real run of a demo shop
in a headless Chrome (set `CHROME_PATH` if it isn't found) with a throwaway profile, so nothing of your settings,
recordings or desktop appears. It doesn't register the global hotkeys, so it can run while you have Rasto open. The
shop and its cases are in [`scripts/screenshots/`](../scripts/screenshots). `docs/screenshots/tutorial-callout.jpg` is
a frame of a rendered tutorial, taken by hand.

`npm run icon` re-renders `build/icon.png` from `build/icon.svg`. The README wordmark (`docs/wordmark-dark.png`,
`docs/wordmark-light.png`) is drawn by `build/wordmark.html`, one screenshot per theme.

<details><summary>Rendering the wordmark</summary>

```bash
google-chrome --headless=new --hide-scrollbars --default-background-color=00000000 --force-device-scale-factor=2 \
  --window-size=640,400 --screenshot=wordmark.png "file://$PWD/build/wordmark.html?theme=dark"   # then trim the margins
```

</details>

## thumbdeck

[`thumbdeck/`](../thumbdeck) is a plugin for the thumbdeck app: a Rasto entry that opens Rasto or brings it to the
front. See its [README](../thumbdeck/README.md).

## CI and releases

Every pull request and every push to `main` is typechecked and built (`.github/workflows/ci.yml`).

To publish a release, set the version in `package.json`, commit, and push a tag that matches it:

```bash
npm version X.Y.Z -m "Rasto %s"   # updates package.json, commits "Rasto X.Y.Z" and tags vX.Y.Z
git push --follow-tags
```

`.github/workflows/release.yml` then builds the macOS `.dmg`, the Windows installer and the Linux AppImage on their
own runners and publishes them as a GitHub Release with generated notes.

## Design notes

[`docs/design/`](design) holds the design records behind the agent integration and the AI video tutorials: why
they work the way they do. They are history, not a reference; the user-facing pages are in [`docs/`](.).
