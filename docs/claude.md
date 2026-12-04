# Using Rasto from Claude

Rasto has no AI of its own and needs no API key. A Claude agent drives it through its MCP server, and Rasto ships two
**skills** that teach the agent how to use it well.

- [What the agent can do](#what-the-agent-can-do)
- [Install](#install)
- [MCP tools](#mcp-tools)
- [Ask in plain words](#ask-in-plain-words)

## What the agent can do

- **rasto-testing**: record a test run with notes that say what is being checked, pass or fail with a reason; after a
  Fail, read the evidence and the frames around the failing step and draft a bug report; check a video for secrets and
  personal data before it is shared.
- **rasto-tutorials**: make a narrated how-to video of a web app. The agent explores the app, writes the lesson script
  (`script.json`), checks it, shows you the narration, has Rasto render it, then reviews the frames and tests the
  video on a sub-agent that learns the task from it alone. Needs Chrome and Piper: see
  [What you need](guides-and-tutorials.md#what-you-need).

Both need Rasto open with **⚙ Settings → Recording → Remote control** on.

## Install

**As a plugin**, without a checkout (Claude Code 2.1.275 or later):

```
/plugin install rasto --marketplace Nozeren/rasto
```

From a terminal, the same: `claude plugin install rasto --marketplace Nozeren/rasto`.

**From a checkout** of this repository (Claude Code, user scope):

```bash
alias rasto-remote="node path/to/rasto/bin/rasto-remote.js"
rasto-remote integration install claude     # registers the MCP server and copies the skills to ~/.claude/skills/rasto-*
rasto-remote integration status             # what is installed, and whether it is current
rasto-remote integration uninstall claude
rasto-remote skill                          # list the skills
rasto-remote skill testing                  # print one (any agent can read it)
```

Install again after updating Rasto: it changes only what is out of date and says what it did.

**Only the MCP server**, by hand:

```bash
claude mcp add rasto -- node path/to/rasto/bin/rasto-mcp.js
```

The skills live in [`skills/`](../skills); [`plugin/`](../plugin) holds copies of them and of the MCP server
(`node bin/integration.js integration sync-plugin` refreshes it; `--check` only reports).

## MCP tools

`bin/rasto-mcp.js` (stdio, no dependencies) gives an agent the [remote control](remote-control.md) as tools:

| Tool | Does |
|---|---|
| `rasto_windows`, `rasto_tabs` | The windows and browser tabs it can record |
| `rasto_record` | Records a `.feature` or guide in a `window` or `tab`, optionally posting to a TestRail `run` |
| `rasto_control` | next, previous, pause, pass, fail, blocked, done, stop |
| `rasto_note` | A note on the step on screen: what it is checking, or why it failed |
| `rasto_status` | What Rasto is doing |
| `rasto_recordings`, `rasto_evidence` | Recent recordings, and the evidence per step of one |
| `rasto_frames` | Frames of a recording or video, by time, step or interval, as JPEG paths the agent can look at |
| `rasto_tutorial_schema`, `_check`, `_render`, `_status`, `_cancel` | Tutorial scripts: format, dry run, render, progress |

`RASTO_USER_DATA=<folder>` points it at another profile (see [Remote control](remote-control.md#another-profile)).

## Ask in plain words

With Rasto open and remote control on:

- *"Record this test with Rasto: checkout.feature, in the localhost:3000 tab"*
- *"Why did the last run fail? Draft a bug report"*
- *"Is this video safe to share?"*
- *"Make a 4-minute tutorial of how a new user creates their first project in our app, running at localhost:8091"*
