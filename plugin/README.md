# Rasto plugin for Claude Code

The rasto MCP server and the `rasto-tutorials` and `rasto-testing` skills, packaged as a plugin.

**Don't edit `skills/` or `server/` here.** They are copies, because an installed plugin is copied on its own and
can't reach files outside this folder. Edit `../skills/` and `../bin/rasto-mcp.js` / `../bin/remote-client.js`, then
refresh the copies:

```bash
node bin/integration.js integration sync-plugin           # copy
node bin/integration.js integration sync-plugin --check   # exit 1 when out of date (for CI)
```

Install:

```bash
claude plugin marketplace add Nozeren/rasto
claude plugin install rasto@rasto
```

(in a Claude Code session: `/plugin marketplace add Nozeren/rasto`, then `/plugin install rasto@rasto`).

More in [docs/claude.md](https://github.com/Nozeren/rasto/blob/main/docs/claude.md).
