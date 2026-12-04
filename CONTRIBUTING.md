# Contributing

Thanks for helping. Rasto is a small project, so keep changes focused: one fix or feature per pull request.

## Set up

Follow [Run from source](docs/development.md#run-from-source): clone, `npm install`, `npm start`.

## Before you open a pull request

1. `npm run typecheck` and `npm run build` must pass (CI runs both).
2. Exercise what you changed in the real app: `npm start`, the remote API through `bin/rasto-remote.js`, or the pytest
   example in [`integrations/pytest/example/`](integrations/pytest/example). For a recording, open the saved files,
   not just the Done screen.
3. If you changed `skills/` or the MCP server, run `node bin/integration.js integration sync-plugin` and commit the
   refreshed `plugin/` copies.
4. If you changed something a user sees, update the README or the page in [`docs/`](docs), and say if a screenshot
   is now wrong (`npm run screenshots` regenerates them).

Say in the pull request what you ran and what it showed, and what you couldn't check (another OS, capture, hotkeys).

## Commits

A short subject that says what changed, in plain words, optionally with the area first (`Tutorial jobs: …`). A body
that says why, when it isn't obvious. No issue-tracker prefixes or emoji.

## Reporting bugs

Open an [issue](https://github.com/Nozeren/rasto/issues) with your OS, Rasto version and what you did. A recording's
`.html` report is the best evidence; check it for anything private first. Security problems: see
[SECURITY.md](SECURITY.md).
