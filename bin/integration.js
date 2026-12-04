#!/usr/bin/env node
/**
 * Rasto's skills and its wiring into agents (docs/design/agent-integration.md). Plain Node, no dependencies.
 *
 *   integration.js skill                         lists the skills
 *   integration.js skill tutorials|testing       prints that skill's SKILL.md
 *   integration.js integration install claude    registers the MCP server with Claude Code (user scope) and
 *                                                copies the skills into ~/.claude/skills/rasto-*
 *   integration.js integration status            what is installed, and whether it is current
 *   integration.js integration uninstall claude  undoes install
 *   integration.js integration sync-plugin [--check]
 *                                                (development) copies skills/ and the MCP server into plugin/;
 *                                                --check only reports, and exits 1 when plugin/ is out of date
 *
 * rasto-remote.js dispatches its `skill` and `integration` commands here: `require('./integration').main(args)`
 * returns the exit code. Every command prints what it did; running install twice changes nothing the second time.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKILLS = path.join(ROOT, 'skills');
const PLUGIN = path.join(ROOT, 'plugin');
const MCP_SERVER = path.join(ROOT, 'bin', 'rasto-mcp.js');
/** Files the MCP server needs at run time; the plugin carries copies, since an installed plugin is copied alone. */
const SERVER_FILES = ['rasto-mcp.js', 'remote-client.js'];
const MCP_NAME = 'rasto';
/** Written into each installed skill folder, so uninstall only removes folders this tool made. */
const MARKER = '.installed-by-rasto';

const USAGE = `Usage:
  rasto-remote skill [tutorials | testing]       (no name: list the skills)
  rasto-remote integration install claude        (MCP server + skills for Claude Code, user scope)
  rasto-remote integration status
  rasto-remote integration uninstall claude
  rasto-remote integration sync-plugin [--check] (development: refresh plugin/ from skills/ and bin/)`;

// ---------- skills ----------

/** The skills shipped in skills/: folder name, frontmatter name and description. */
function listSkills() {
  return fs
    .readdirSync(SKILLS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(SKILLS, entry.name, 'SKILL.md')))
    .map((entry) => {
      const text = fs.readFileSync(path.join(SKILLS, entry.name, 'SKILL.md'), 'utf8');
      const field = (key) => (text.match(new RegExp(`^${key}:\\s*(.*)$`, 'm')) || [])[1] || '';
      return { folder: entry.name, name: field('name') || entry.name, description: field('description') };
    })
    .sort((a, b) => a.folder.localeCompare(b.folder));
}

function findSkill(name) {
  const wanted = name.startsWith('rasto-') ? name : `rasto-${name}`;
  return listSkills().find((skill) => skill.folder === wanted || skill.name === wanted);
}

function skillCommand(args) {
  if (!args[0]) {
    console.log('Rasto skills (print one with: rasto-remote skill <name>):\n');
    for (const skill of listSkills()) console.log(`  ${skill.folder.replace(/^rasto-/, '').padEnd(12)}${skill.description}\n`);
    return 0;
  }
  const skill = findSkill(args[0]);
  if (!skill) {
    console.error(`No skill "${args[0]}". Skills: ${listSkills().map((s) => s.folder.replace(/^rasto-/, '')).join(', ')}`);
    return 2;
  }
  process.stdout.write(fs.readFileSync(path.join(SKILLS, skill.folder, 'SKILL.md'), 'utf8'));
  return 0;
}

// ---------- files ----------

/** Every file under a folder, as relative paths, sorted; ignores the install marker. */
function filesUnder(folder) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name !== MARKER) out.push(path.relative(folder, full));
    }
  };
  if (fs.existsSync(folder)) walk(folder);
  return out.sort();
}

function sameTree(a, b) {
  const filesA = filesUnder(a);
  const filesB = filesUnder(b);
  if (filesA.join('\n') !== filesB.join('\n')) return false;
  return filesA.every((file) => fs.readFileSync(path.join(a, file)).equals(fs.readFileSync(path.join(b, file))));
}

/** Makes `to` an exact copy of `from` (files not in `from` are removed). */
function copyTree(from, to) {
  fs.rmSync(to, { recursive: true, force: true });
  fs.mkdirSync(to, { recursive: true });
  for (const file of filesUnder(from)) {
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.copyFileSync(path.join(from, file), path.join(to, file));
  }
}

// ---------- Claude Code ----------

function claudeSkillsFolder() {
  return path.join(os.homedir(), '.claude', 'skills');
}

/**
 * Runs `claude`. On Windows it is claude.cmd, which Node only starts through a shell: the arguments are then quoted
 * for cmd.exe (ours are fixed words and the server's path; anything cmd.exe would interpret is refused).
 */
function runClaude(args) {
  if (process.platform !== 'win32') return spawnSync('claude', args, { encoding: 'utf8' });
  const quote = (arg) => {
    if (/^[\w@.:\\/=+-]+$/.test(arg)) return arg;
    if (/["%^&|<>!\r\n]/.test(arg)) throw new Error(`cannot pass ${arg} to claude.cmd safely`);
    return `"${arg}"`;
  };
  return spawnSync(['claude', ...args].map(quote).join(' '), { encoding: 'utf8', shell: true });
}

function claudeAvailable() {
  const probe = runClaude(['--version']);
  return !probe.error && probe.status === 0;
}

function claude(args) {
  const result = runClaude(args);
  if (result.error) throw new Error(`could not run claude: ${result.error.message}`);
  return result;
}

/**
 * The user-scope MCP registration of "rasto": { path } when it runs a script, {} when registered some other way,
 * null when not registered. Read from ~/.claude.json, where Claude Code keeps user-scope servers; when that file
 * can't be read, asks `claude mcp get`.
 */
function registeredServer() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.claude.json'), 'utf8'));
    const entry = config.mcpServers && config.mcpServers[MCP_NAME];
    if (!entry) return null;
    const script = (entry.args || []).find((arg) => arg.endsWith('.js'));
    return script ? { path: script } : {};
  } catch {
    // Only a user-scope "rasto" counts: one in a project's .mcp.json or local scope is not ours to replace.
    const found = claude(['mcp', 'get', MCP_NAME]);
    return found.status === 0 && /Scope:\s*User config/i.test(found.stdout || '') ? {} : null;
  }
}

function install(target) {
  if (target !== 'claude') {
    console.error('Only "claude" (Claude Code) can be installed into for now: rasto-remote integration install claude');
    return 2;
  }
  if (!claudeAvailable()) {
    console.error('The claude command was not found. Install Claude Code first: https://claude.com/claude-code');
    return 1;
  }

  const server = registeredServer();
  if (server && server.path === MCP_SERVER) {
    console.log(`MCP server "${MCP_NAME}": already registered (${MCP_SERVER})`);
  } else {
    if (server) {
      const removed = claude(['mcp', 'remove', '--scope', 'user', MCP_NAME]);
      if (removed.status !== 0) {
        console.error(`Could not replace the existing "${MCP_NAME}" MCP server: ${removed.stderr.trim()}`);
        return 1;
      }
    }
    const added = claude(['mcp', 'add', '--scope', 'user', MCP_NAME, '--', 'node', MCP_SERVER]);
    if (added.status !== 0) {
      console.error(`claude mcp add failed: ${(added.stderr || added.stdout).trim()}`);
      return 1;
    }
    console.log(`MCP server "${MCP_NAME}": ${server ? `re-registered (was ${server.path || 'another command'})` : 'registered'} → node ${MCP_SERVER}`);
  }

  for (const skill of listSkills()) {
    const from = path.join(SKILLS, skill.folder);
    const to = path.join(claudeSkillsFolder(), skill.folder);
    const existed = fs.existsSync(to);
    if (existed && !fs.existsSync(path.join(to, MARKER))) {
      console.log(`Skill ${skill.folder}: left alone (${to} exists and was not installed by Rasto)`);
      continue;
    }
    if (existed && sameTree(from, to)) {
      console.log(`Skill ${skill.folder}: up to date (${to})`);
      continue;
    }
    copyTree(from, to);
    fs.writeFileSync(path.join(to, MARKER), `Installed by rasto-remote integration install claude from ${from}\n`);
    console.log(`Skill ${skill.folder}: ${existed ? 'updated' : 'installed'} (${to})`);
  }
  console.log('\nRestart Claude Code (or run /mcp) to pick up the server. Rasto must be running with ⚙ Settings → Recording → Remote control on.');
  return 0;
}

function uninstall(target) {
  if (target !== 'claude') {
    console.error('Usage: rasto-remote integration uninstall claude');
    return 2;
  }
  if (!claudeAvailable()) {
    console.log(`MCP server "${MCP_NAME}": unknown (the claude command was not found, so it can't be checked or removed)`);
  } else if (registeredServer()) {
    const removed = claude(['mcp', 'remove', '--scope', 'user', MCP_NAME]);
    console.log(removed.status === 0 ? `MCP server "${MCP_NAME}": removed` : `MCP server "${MCP_NAME}": could not remove: ${removed.stderr.trim()}`);
  } else {
    console.log(`MCP server "${MCP_NAME}": not registered`);
  }
  for (const skill of listSkills()) {
    const to = path.join(claudeSkillsFolder(), skill.folder);
    if (!fs.existsSync(to)) console.log(`Skill ${skill.folder}: not installed`);
    else if (!fs.existsSync(path.join(to, MARKER))) console.log(`Skill ${skill.folder}: left alone (not installed by Rasto)`);
    else {
      fs.rmSync(to, { recursive: true, force: true });
      console.log(`Skill ${skill.folder}: removed (${to})`);
    }
  }
  return 0;
}

function status() {
  console.log(`Rasto checkout: ${ROOT}`);
  if (!claudeAvailable()) {
    console.log('Claude Code: the claude command was not found');
  } else {
    const server = registeredServer();
    if (!server) console.log(`MCP server "${MCP_NAME}": not registered (run: rasto-remote integration install claude)`);
    else if (server.path === MCP_SERVER) console.log(`MCP server "${MCP_NAME}": registered (${MCP_SERVER})`);
    else console.log(`MCP server "${MCP_NAME}": registered, but runs ${server.path || 'another command'}, not ${MCP_SERVER} (install fixes it)`);
  }
  for (const skill of listSkills()) {
    const to = path.join(claudeSkillsFolder(), skill.folder);
    let state = 'not installed';
    if (fs.existsSync(to)) {
      if (!fs.existsSync(path.join(to, MARKER))) state = 'present, not installed by Rasto';
      else state = sameTree(path.join(SKILLS, skill.folder), to) ? 'installed, up to date' : 'installed, out of date (install updates it)';
    }
    console.log(`Skill ${skill.folder}: ${state} (${to})`);
  }
  const plugin = pluginDifferences();
  console.log(`Plugin folder: ${plugin.length ? `out of date (${plugin.join(', ')})` : 'in sync with skills/ and bin/'}`);
  return 0;
}

// ---------- plugin/ ----------

/** What in plugin/ differs from skills/ and the MCP server files. */
function pluginDifferences() {
  const differences = [];
  for (const skill of listSkills()) {
    if (!sameTree(path.join(SKILLS, skill.folder), path.join(PLUGIN, 'skills', skill.folder))) differences.push(`skills/${skill.folder}`);
  }
  const shipped = fs.existsSync(path.join(PLUGIN, 'skills')) ? fs.readdirSync(path.join(PLUGIN, 'skills')) : [];
  for (const extra of shipped) if (!listSkills().some((skill) => skill.folder === extra)) differences.push(`skills/${extra} (removed upstream)`);
  for (const file of SERVER_FILES) {
    const copy = path.join(PLUGIN, 'server', file);
    if (!fs.existsSync(copy) || !fs.readFileSync(copy).equals(fs.readFileSync(path.join(ROOT, 'bin', file)))) differences.push(`server/${file}`);
  }
  return differences;
}

function syncPlugin(args) {
  const differences = pluginDifferences();
  if (args.includes('--check')) {
    console.log(differences.length ? `plugin/ is out of date: ${differences.join(', ')}` : 'plugin/ is in sync');
    return differences.length ? 1 : 0;
  }
  if (!differences.length) {
    console.log('plugin/ is already in sync');
    return 0;
  }
  copyTree(SKILLS, path.join(PLUGIN, 'skills'));
  fs.mkdirSync(path.join(PLUGIN, 'server'), { recursive: true });
  for (const file of SERVER_FILES) fs.copyFileSync(path.join(ROOT, 'bin', file), path.join(PLUGIN, 'server', file));
  console.log(`plugin/ updated: ${differences.join(', ')}`);
  return 0;
}

// ---------- entry ----------

function main(args) {
  const [command, sub, ...rest] = args;
  try {
    if (command === 'skill') return skillCommand([sub, ...rest].filter(Boolean));
    if (command === 'integration') {
      if (sub === 'install') return install(rest[0]);
      if (sub === 'uninstall') return uninstall(rest[0]);
      if (sub === 'status') return status();
      if (sub === 'sync-plugin') return syncPlugin(rest);
    }
  } catch (error) {
    console.error(error.message);
    return 1;
  }
  console.error(USAGE);
  return 2;
}

module.exports = { main, listSkills };

if (require.main === module) process.exitCode = main(process.argv.slice(2));
