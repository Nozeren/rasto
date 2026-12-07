# Security

## Reporting a problem

Please don't describe a security problem in a public issue. Report it privately instead:
[Report a vulnerability](https://github.com/Nozeren/rasto/security/advisories/new) (the repository's **Security** tab
→ **Report a vulnerability**). Only the maintainer sees the report.

## What Rasto exposes

Rasto is a desktop app with no account, no server and no telemetry. What it opens on your computer:

- **Remote control** (off by default; ⚙ Settings → Recording → Remote control). An HTTP API on `127.0.0.1` only, on
  a random port. Every request needs a random token that Rasto writes, with the port, to `remote.json` in its
  user-data folder with permissions for your user only, and removes when remote control is turned off or Rasto quits.
  Anything that runs as your user can read that file and drive Rasto: start recordings, read recordings and their
  evidence, and render tutorial scripts. Tutorial scripts can drive only the web app they name, but they click
  through it like a user, so render only scripts you trust. See [Remote control](docs/remote-control.md).
- **The browser's debugging port.** The browser extras need Chrome or Edge started with `--remote-debugging-port`.
  While it runs, any program on your computer can control that browser. Use a separate profile for testing, never
  your everyday one. See [Browser](docs/browser.md).

## What Rasto stores

- Recordings, step logs, reports and `.har` files go to the folder you choose. The `.har` has cookies, tokens,
  passwords and secret-looking values replaced with `REDACTED` unless you turn that off. The blur of sensitive fields
  in the video is best effort: check a video before sharing it.
- TestRail and Rumo credentials are encrypted with the system keychain (Electron safeStorage).
