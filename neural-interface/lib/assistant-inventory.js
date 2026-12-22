// Brain launches only. Keep the registry's worker defaults intact: an absent
// switch permits worker selection but does not opt a server into every brain.
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { agentAccessFrom } from './mcp-agent-servers.js';
import { externalServerInventory, referenceClaudeMap, projectOpenCodeConfigs } from './mcp-external-servers.js';
import { parseJsonc, opencodeConfigDir, permissionRulesOf, effectFor, readOpencodeConfigDocument, agentOf, setAgent, mcpServersOf, setMcpServer } from './opencode-config.js';
import { readSettingsFile } from './skills/runtime-checks.js';

const ownSkills = ['synabun', 'skill-forge', 'agent-forge'];
const names = value => Array.isArray(value) ? value.filter(name => typeof name === 'string' && name.trim()) : [];

export function assistantInventory(config = {}, registry = {}, tools = []) {
  config ??= {};
  const access = agentAccessFrom(registry);
  const servers = new Set([
    ...Object.keys(access).filter(name => access[name] === true),
    ...names(config.servers),
    ...names(tools).filter(id => id.startsWith('mcp:')).map(id => id.slice(4)),
  ].filter(name => name !== 'SynaBun' && name !== '*' && access[name] !== false));
  // null = inherit. An explicit empty array means no skills, including bundled ones.
  const selected = names(config.skills);
  const skills = config.skills === 'inherit' ? null : [...new Set(
    (Array.isArray(config.skills) && !config.skills.length ? [] : [...ownSkills, ...selected])
      .filter(name => /^[\w.-]+(?::[\w.-]+)*$/.test(name) && name !== '.' && name !== '..')
  )];
  return { skills, servers, plugins: new Set(names(config.plugins)) };
}

/** Keep the broker grant separate from the direct native inventory. */
export function managedBrainInventory(config, registry, tools, off) {
  const inventory = assistantInventory(config, registry, tools);
  // Native plugins can register servers independently of the registry veto.
  const skills = Array.isArray(config?.skills)
    ? inventory.skills.filter(name => config.skills.includes(name) && !off.has(name.toLowerCase()))
    : [];
  return { skills, brokerServers: inventory.servers, servers: new Set(), plugins: new Set() };
}

// The bridges can expand a typed /skill before the provider applies its own filter.
export function selectedSlashSkill(prompt, inventory) {
  const name = /^\/(\S+)/.exec(prompt)?.[1]?.toLowerCase();
  return !inventory?.skills || inventory.skills.includes(name);
}

// A selected name might itself be a built-in (for example Codex openai-docs).
// In that case let the per-skill filter decide instead of hiding the entire bundle.
function omitBundle(skills) {
  return skills !== null && skills.every(name => ownSkills.includes(name));
}

function settings(path) {
  const file = readSettingsFile(path, { maxBytes: 8 * 1024 * 1024 });
  if (file.state === 'absent') return {};
  if (file.state !== 'ok') throw new Error('Could not read Claude Assistant plugin settings');
  return parseJsonc(file.text) || {};
}

function entriesIn(path) {
  try { return readdirSync(path, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
}

export function applyClaudeInventory(options, inventory, discover = externalServerInventory) {
  const { skills, plugins, servers } = inventory;
  const env = options.env || {};
  const home = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const keys = new Set([
    ...Object.keys(settings(join(home, 'settings.json')).enabledPlugins || {}),
    ...Object.keys(settings(join(home, 'plugins', 'installed_plugins.json')).plugins || {}),
  ]);
  options.strictMcpConfig = true;
  options.settings = {
    ...options.settings, disableClaudeAiConnectors: true,
    ...(skills?.every(name => ownSkills.includes(name) || name.includes(':')
      || existsSync(join(home, 'skills', name, 'SKILL.md'))
      || existsSync(join(home, 'commands', name + '.md'))) ? { disableBundledSkills: true } : {}),
    enabledPlugins: Object.fromEntries([...keys].filter(key => !plugins.has(key)).map(key => [key, false])),
  };
  if (skills !== null) {
    options.skills = [...skills];
    // The SDK allowlist restricts model invocation. The CLI still advertises
    // those slash commands to clients unless their listing is switched off too.
    const off = Object.create(null);
    for (const name of ['doctor', 'plugin-authoring']) if (!skills.includes(name)) off[name] = 'off';
    for (const folder of ['skills', 'commands']) {
      for (const entry of entriesIn(join(home, folder))) {
        if (folder === 'commands' && !entry.name.endsWith('.md')) continue;
        const name = folder === 'commands' ? entry.name.slice(0, -3) : entry.name;
        if (!skills.includes(name)) off[name] = 'off';
      }
    }
    // Claude lists account skills under qualified names. Recent clients
    // place them one level deeper, in a directory per account.
    const synced = join(home, 'skills', 'synced');
    for (const entry of entriesIn(synced)) {
      if (!entry.isDirectory()) continue;
      const dir = join(synced, entry.name);
      const folders = existsSync(join(dir, 'SKILL.md')) ? [entry] : entriesIn(dir);
      for (const child of folders) {
        const name = 'anthropic-skills:' + child.name;
        if (child.isDirectory() && !skills.includes(name)) off[name] = 'off';
      }
    }
    options.settings.skillOverrides = off;
  }
  options.disallowedTools = [...new Set([...(options.disallowedTools || []),
    'Agent', 'ListAgents', 'Workflow', 'ScheduleWakeup', 'ReportFindings'])];
  if (!servers.size) return;
  const source = discover({ provider: 'claude-code', cwd: options.cwd, env });
  const selected = source.servers.filter(row => servers.has(row.name) && row.deliverable && !row.blocked);
  const refs = referenceClaudeMap(Object.fromEntries(selected.map(row => [row.name, source.definitionFor(row.name)])));
  options.mcpServers = { ...refs.mcpServers, ...options.mcpServers };
  options.env = { ...env, ...refs.env };
}

// Applied before initialize, only on the in-process Assistant socket's own app-server.
export function codexAssistantFlags(inventory, cwd, codexHome) {
  const flags = ['agents.enabled=false', 'features.multi_agent=false', 'features.multi_agent_v2=false'];
  // Codex starts this account-wide connector separately from mcp_servers,
  // even when there are no plugins. Leave an explicit choice to Codex.
  if (!inventory.servers.has('codex_apps')) flags.push('features.apps=false');
  if (!inventory.plugins.size) flags.push('features.plugins=false');
  if (omitBundle(inventory.skills)) flags.push('skills.bundled.enabled=false');
  const { servers } = externalServerInventory({ provider: 'codex', cwd, codexHome });
  // A table with quoted keys also covers names with dots. Dotted CLI
  // overrides would split those names, even inside quotes.
  const disabled = servers.filter(({ name }) => !inventory.servers.has(name))
    .map(({ name }) => `${JSON.stringify(name)}={enabled=false}`);
  if (disabled.length) flags.push(`mcp_servers={${disabled.join(',')}}`);
  return flags.flatMap(flag => ['-c', flag]);
}

// Ask the actual account and project what Codex found. Only add denials,
// never turn a disabled skill on or write the user's config.
export async function codexAssistantConfig(request, cwd, inventory) {
  const { config = {} } = await request('config/read', { cwd }, 10000);
  const overrides = {};
  const disabled = Object.keys(config.mcp_servers || {}).filter(name =>
    name !== 'SynaBun' && !inventory.servers.has(name) && config.mcp_servers[name]?.enabled !== false);
  if (disabled.length) overrides.mcp_servers = Object.fromEntries(disabled.map(name => [name, { enabled: false }]));
  if (inventory.plugins.size) {
    overrides.plugins = Object.fromEntries(Object.entries(config.plugins || {}).map(([name, entry]) =>
      [name, inventory.plugins.has(name) ? entry : { ...entry, enabled: false }]));
  }
  if (inventory.skills !== null) {
    const result = await request('skills/list', { cwds: [cwd] }, 10000);
    const rules = [...(config.skills?.config || [])];
    for (const { skills } of result.data) {
      for (const skill of skills) {
        if (skill.path && skill.enabled !== false && !inventory.skills.includes(skill.name)) {
          rules.push({ path: skill.path, enabled: false });
        }
      }
    }
    overrides['skills.config'] = rules;
  }
  return overrides;
}

export const assistantOpenCodeEnv = {
  OPENCODE_CONFIG_DIR: null, OPENCODE_CONFIG: null,
  OPENCODE_CONFIG_PROJECT_DISABLE: '1', OPENCODE_DISABLE_PROJECT_CONFIG: '1',
};

export function filterOpenCodeInventory(config, inventory, cwd) {
  const { plugins, skills } = inventory;
  for (const field of ['plugin', 'plugins']) {
    if (Array.isArray(config[field])) config[field] = config[field].filter(entry =>
      plugins.has(typeof entry === 'string' ? entry : Array.isArray(entry) ? entry[0] : entry?.package));
  }
  // Project discovery would also run project plugins and unselected servers.
  // Carry forward the project's restrictions and native instruction file explicitly.
  if (cwd) {
    const restricted = rules => rules.filter(r => ['deny', 'ask'].includes(r.effect));
    const projectFiles = projectOpenCodeConfigs(cwd);
    const instructions = new Set(config.instructions || []);
    for (const path of projectFiles) {
      const project = readOpencodeConfigDocument(path);
      if (project.error) throw new Error(`Cannot read OpenCode project rules in ${path}`);
      if (!project.exists) continue;
      const source = project.config;
      const rules = restricted(permissionRulesOf(source));
      if (rules.length) config.permissions = [...(config.permissions || []), ...rules];
      for (const name of new Set([...Object.keys(source.agents || {}), ...Object.keys(source.agent || {})])) {
        const agent = agentOf(config, name);
        const restrictions = restricted(agentOf(source, name).permissions || []);
        if (restrictions.length) setAgent(config, name, { ...agent, permissions: [...(agent.permissions || []), ...restrictions] });
      }
      for (const [name, entry] of Object.entries(mcpServersOf(source))) {
        if (inventory.servers.has(name)) setMcpServer(config, name, entry);
      }
    }
    const nearest = projectFiles.map(path => join(dirname(path), 'AGENTS.md')).findLast(path => existsSync(path));
    if (nearest) instructions.add(nearest);
    if (instructions.size) config.instructions = [...instructions];
  }
  if (skills === null) return;
  const dir = opencodeConfigDir();
  config.skills = [join(dir, 'skills'), join(dir, 'skill'), join(homedir(), '.agents', 'skills'),
    ...(cwd ? [join(cwd, '.opencode', 'skills'), join(cwd, '.agents', 'skills')] : [])];
}

// Narrow existing skill permissions, including per-agent denials and asks.
export function openCodeSkillRules(config, agent, skills) {
  if (skills === null) return [];
  const rules = [...permissionRulesOf(config), ...(agent.permissions || [])];
  return [{ action: 'skill', resource: '*', effect: 'deny' }, ...skills.map(resource => ({
    action: 'skill', resource, effect: effectFor(rules, 'skill', { resource }) || 'allow',
  }))];
}
