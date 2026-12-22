import { markdownAgentLayers, validOpenCodeLayer } from './opencode-agent-policy.js';
// Only the host supplies a caller and the inventory. No config, secrets, grant or cwd from tool arguments.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { readFileSync } from 'node:fs';
import { MCP_SERVER_WRITE_TOOLS } from './mcp-agent-servers.js';
import { openCodeWorkerNames, externalServerName, reservedBrokerName, externalServerInventory, managedRegistry, projectOpenCodeConfigs, parseCodexMcpServers } from './mcp-external-servers.js';
import { effectFor, mcpServersOf, opencodeAction, opencodeConfigDir, permissionRulesOf, readOpencodeConfigDocument, readOpencodeConfigDocuments } from './opencode-config.js';
import { browserToolDenial } from './browser-tool-policy.js';
import { workerToolDecision, teamSliceFor } from './worker-confinement.js';
import { claudeManagedDir } from './skills/roots.js';

export function check(value) { if (!value) throw Error('Broker access denied'); }
// Guarded workers keep the provider's own connector in their existing sandbox.
// Never move it into the unsandboxed Neural Interface process.
function eligibleWorker(state) {
  return !state.confinement && !state.team && !teamSliceFor(state.cwd) && state.capability === 'full' && ['auto','ask'].includes(state.permissionPolicy);
}
export function brokerWorker(state) {
  if (state.runMode !== 'task') return false;
  if (state.tools?.some(item => item.startsWith('mcp:'))) {
    check(['read-only','workspace','full'].includes(state.capability));
    check(['auto','ask','restricted'].includes(state.permissionPolicy));
  }
  return eligibleWorker(state);
}

export function canList(ctx) {
  return !!ctx && !ctx.plan && !ctx.remote && (ctx.role === 'assistant' ? ctx.routed === true :
    ctx.role === 'worker' && eligibleWorker(ctx));
}
// An optional settings file can be absent on first use. Once it contributes
// policy, losing it must not silently expose a less restrictive layer.
// Track paths across turns and worker restarts in this server. A turn's
// generation changes for ticket isolation and cannot own this history.
const loadedPolicies = new Set();
function requirePolicy(path, exists) {
  if (exists) loadedPolicies.add(path);
  else check(!loadedPolicies.has(path));
}
function read(path, missing = '{}') {
  try { return readFileSync(path,'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return missing; throw error; }
}
function config(path) {
  const text = read(path, null);
  requirePolicy(path, text !== null);
  const doc = JSON.parse(text ?? '{}');
  check(doc && typeof doc === 'object' && !Array.isArray(doc));
  return doc;
}
function matches(pattern, text) {
  check(typeof pattern === 'string' && pattern.length <= 512);
  // Some providers append an argument constraint. Never infer an allow from such a rule.
  const parts = pattern.split('*');
  if (parts.length === 1) return pattern === text;
  if (!text.startsWith(parts[0]) || !text.endsWith(parts.at(-1))) return false;
  let pos = parts[0].length;
  for (const part of parts.slice(1,-1)) {
    pos = text.indexOf(part, pos);
    if (pos < 0) return false;
    pos += part.length;
  }
  return pos <= text.length - parts.at(-1).length;
}

const claudeName = name => name.replace(/[^a-zA-Z0-9_-]/g, '_');

const claudePrefix = name => 'mcp__' + claudeName(name) + '__';
function claudeConflict(name, inventory) {
  const key = claudePrefix(name);
  return ['SynaBun', ...inventory.servers.map(row => row.name)].find(other => other !== name &&
    (key.startsWith(claudePrefix(other)) || claudePrefix(other).startsWith(key)));
}

// Claude sends the normalized name to PreToolUse, even for a plugin. Build
// the reverse lookup only from the strict map this worker will receive.
export function claudeWorkerNames(names, inventory) {
  const servers = new Map([[claudePrefix('SynaBun'), 'SynaBun']]);
  for (const name of names) {
    const key = claudePrefix(name);
    const conflict = claudeConflict(name, inventory);
    if (conflict) throw Error('Ambiguous Claude MCP server names: ' + name + ' and ' + conflict);
    servers.set(key, name);
  }
  return toolName => {
    for (const [key, server] of servers) {
      if (toolName.startsWith(key) && toolName.length > key.length) return { server, tool: toolName.slice(key.length) };
    }
    return null;
  };
}

function permissionEffects(doc, server, tool, provider, normalizedGrant) {
  const rules = 'permissions' in doc ? doc.permissions : {};
  check(rules && typeof rules === 'object' && !Array.isArray(rules));
  const results = [];
  const grants = provider === 'claude-code'
    ? [...new Set([server, claudeName(server)])].filter(name => normalizedGrant || name !== claudeName(server)).flatMap(name => [`mcp__${name}`, `mcp__${name}__${tool}`])
    : [`mcp(${server})`, `mcp(${server}:${tool})`];
  const names = ['mcp__' + claudeName(server), server, 'mcp', 'mcp(' + server + '/' + tool + ')', 'mcp(' + server + '__' + tool + ')', 'mcp__' + claudeName(server) + '__' + tool, server + '_' + tool, 'mcp__' + server, 'mcp__' + server + '__' + tool,
    'mcp(' + server + ')', 'mcp(' + server + ':' + tool + ')', 'mcp(' + server + '.' + tool + ')'];
  for (const effect of ['deny','ask','allow']) {
    const list = effect in rules ? rules[effect] : [];
    check(Array.isArray(list));
    for (const rule of list) {
      check(typeof rule === 'string');
      // An unrelated host's shorthand (or a normalized name collision) cannot grant access.
      const candidates = effect === 'allow' ? grants : names;
      if (candidates.some(n => matches(rule,n)) || (effect !== 'allow' && rule.startsWith('mcp__') && names.some(n => matches(rule.split('(')[0],n)))) results.push(effect);
    }
  }
  return results;
}

function openCodePolicySources(ctx, home, env) {
  const docs = readOpencodeConfigDocuments(opencodeConfigDir({ home, env }));
  const project = projectOpenCodeConfigs(ctx.cwd).map(path => readOpencodeConfigDocument(path));
  if (env.OPENCODE_CONFIG) {
    const override = readOpencodeConfigDocument(env.OPENCODE_CONFIG);
    check(override.exists);
    docs.push(override);
  }
  check(!env.OPENCODE_CONFIG_CONTENT);
  const name = ctx.agent || (ctx.role === 'worker' ? 'build' : 'assistant');
  // Markdown contributes vetoes only. Never import a command or grant from an agent file.
  const markdown = markdownAgentLayers(opencodeConfigDir({ home, env }), ctx.cwd, name);
  const sources = [...docs, ...project, ...markdown];
  return { docs, sources, name };
}

function openCodePolicyLayers(doc, name) {
  check(!doc.error);
  requirePolicy(doc.path, doc.exists);
  if (!doc.exists) return [];
  const c = doc.config;
  // Validate raw layers. agentOf normalizes away legacy tools and invalid rules.
  const layers = [c];
  const map = v => v && typeof v === 'object' && !Array.isArray(v);
  for (const field of ['agent','agents']) {
    if (!(field in c)) continue;
    check(map(c[field]));
    if (Object.hasOwn(c[field],name)) layers.push(c[field][name]);
  }
  return layers;
}

// A worker's session rules can mask a child agent's own restrictions. Apply
// those vetoes before using the parent's confinement decision for a built-in.
export function openCodeChildToolAllowed({ cwd, agent, home = homedir(), env = process.env }, event) {
  const action = event.permission || event.type;
  if (!action) return false;
  const { sources } = openCodePolicySources({ cwd, agent }, home, env);
  const resources = [...(event.patterns || []), event.metadata?.command, event.pattern].filter(v => typeof v === 'string' && v);
  for (const doc of sources) {
    for (const layer of openCodePolicyLayers(doc, agent)) {
      check(validOpenCodeLayer(layer));
      for (const [pattern, enabled] of Object.entries(layer.tools || {})) {
        if (!enabled && matches(opencodeAction(pattern), opencodeAction(action))) return false;
      }
      for (const rule of permissionRulesOf(layer)) {
        if (rule.effect === 'allow' || !matches(opencodeAction(rule.action), opencodeAction(action))) continue;
        if (!resources.length || resources.some(resource => matches(rule.resource, resource))) return false;
      }
    }
  }
  return true;
}

function policyFor({ ctx, server, tool, home, env, entry, claudeHome, vetoes, gemini = join(home,'.gemini') }) {
  const effects = [];
  for (const key of ['disabled_tools','excludeTools','disabledTools']) {
    if (key in entry) check(Array.isArray(entry[key]) && entry[key].every(item => typeof item === 'string') && !entry[key].some(r => matches(r,tool)));
  }
  for (const key of ['enabled_tools','includeTools','enabledTools']) {
    if (key in entry) check(Array.isArray(entry[key]) && entry[key].every(item => typeof item === 'string') && entry[key].includes(tool));
  }
  if (ctx.provider === 'codex') {
    if ('tools' in entry) check(entry.tools && typeof entry.tools === 'object' && !Array.isArray(entry.tools)
      && Object.values(entry.tools).every(rule => rule && typeof rule === 'object' && !Array.isArray(rule)
        && (!('approval_mode' in rule) || typeof rule.approval_mode === 'string')));
    const decision = Object.hasOwn(entry.tools || {},tool) ? entry.tools[tool]?.approval_mode ?? entry.default_tools_approval_mode : entry.default_tools_approval_mode;
    if (decision != null) {
      check(['approve','prompt','ask','allow','auto'].includes(decision));
      effects.push(decision === 'approve' || decision === 'allow' ? 'allow' : 'ask');
    }
    // App-server policy and organization requirements are not part of config.toml.
    effects.push('ask');
  } else if (ctx.provider === 'opencode') {
    const { docs, sources, name } = openCodePolicySources(ctx, home, env);
    const configured = new Set([server, ...(ctx.servers || [])]);
    for (const doc of sources) {
      if (doc.exists && !doc.error) for (const name of Object.keys(mcpServersOf(doc.config))) configured.add(name);
    }
    for (const doc of sources) {
      const layers = openCodePolicyLayers(doc, name);
      for (const layer of layers) {
        check(validOpenCodeLayer(layer));
        for (const [pattern, enabled] of Object.entries(layer.tools || {})) {
          if (!enabled) vetoes?.add(pattern);
          if (matches(pattern, server + '_' + tool)) check(enabled);
        }
      }
      for (const rule of layers.flatMap(permissionRulesOf)) {
        if (rule.effect === 'deny') vetoes?.add(rule.action);
        const effect = effectFor([{ ...rule, resource:'*' }], server + '_' + tool);
        // A grant written for demo_* must not authorize demo_x. Conversely,
        // demo_x_echo cannot grant demo's x_echo. Vetoes remain conservative.
        if (effect === 'allow') {
          const prefixes = [...configured].filter(name => rule.action.startsWith(name + '_'));
          if (prefixes.length && (!prefixes.includes(server) || prefixes.some(name => name.length > server.length))) continue;
        }
        if (effect && (effect !== 'allow' || (rule.resource === '*' && docs.includes(doc)))) effects.push(effect);
      }
    }
  } else {
    const settings = ctx.provider === 'claude-code'
      ? [join(claudeManagedDir(),'managed-settings.json'),join(claudeHome,'settings.json'),join(ctx.cwd,'.claude','settings.json'),join(ctx.cwd,'.claude','settings.local.json')]
      : [join(gemini,'antigravity-cli','settings.json'),join(gemini,'settings.json')];
    for (const path of settings) {
      const doc = config(path);
      check(!doc.disabledMcpServers?.includes(server));
      check(!doc.allowedMcpServers && !doc.deniedMcpServers && !doc.allowManagedMcpServersOnly);
      const local = ctx.provider === 'claude-code' && settings.indexOf(path) >= 2;
      effects.push(...permissionEffects(doc,server,tool,ctx.provider,ctx.normalizedGrant).filter(effect => !local || effect !== 'allow'));
    }
  }
  return effects;
}

// Native launches stay inside their provider. A matching ask can proceed
// only to an interactive approval. Unattended workers need an explicit grant.
export function nativeExternalPolicy({ provider, cwd, definitions, agent, home = homedir(), env = process.env, gemini }) {
  const servers = Object.keys(definitions);
  const ctx = { provider, cwd, agent, role:'worker', servers, normalizedGrant: provider === 'claude-code' };
  const options = { ctx, home, env, gemini, claudeHome:env.CLAUDE_CONFIG_DIR || join(home,'.claude') };
  for (const server of Object.keys(definitions)) {
    if (server === 'SynaBun') continue;
    check(!policyFor({ ...options, server, tool:'*', entry:{} }).includes('deny'));
  }
  return (server, tool, input, canAsk = false) => {
    if (server === 'SynaBun') return true;
    try {
      check(Object.hasOwn(definitions, server));
      const effects = policyFor({ ...options, server, tool, entry:definitions[server] });
      return !effects.includes('deny') && !blockedDestination(server,tool,input,cwd)
        && (canAsk || (effects.includes('allow') && !effects.includes('ask')));
    } catch { return false; }
  };
}

// A protected OpenCode serve skips project loading. Carry only vetoes, never
// project commands or grants. Limit broad patterns to matching MCP prefixes.
export function nativeOpenCodeDenials({ cwd, agent, servers, home = homedir(), env = process.env }) {
  const vetoes = new Set(), actions = new Set();
  const wires = openCodeWorkerNames(servers);
  const ctx = { provider:'opencode', role:'worker', cwd, agent };
  for (const server of servers) {
    check(!policyFor({ ctx, server, tool:'*', home, env, entry:{}, vetoes }).includes('deny'));
    for (const tool of MCP_SERVER_WRITE_TOOLS[server] || []) actions.add(wires.get(server) + '_' + tool);
    for (const pattern of vetoes) {
      const prefix = server + '_';
      if (pattern.startsWith(prefix)) actions.add(wires.get(server) + '_' + pattern.slice(prefix.length));
      else if (pattern.includes('*') && prefix.startsWith(pattern.split('*')[0])) {
        // Keep a wildcard refusal if it could match an external name.
        actions.add(pattern);
      }
    }
  }
  // Send all other calls through the adapter. It rechecks the selected
  // agent and project on each ask, even when no project config was loaded.
  return [
    ...servers.map(server => ({action:wires.get(server) + '_*',resource:'*',effect:'ask'})),
    ...[...actions].map(action => ({action,resource:'*',effect:'deny'})),
  ];
}

function blockedDestination(server,tool,input,cwd) {
  return !externalServerName(server) || reservedBrokerName(server) || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(tool) ||
    /__/.test(server) || /__/.test(tool) || MCP_SERVER_WRITE_TOOLS[server]?.includes(tool) ||
    browserToolDenial('mcp__' + server + '__' + tool,input,{host:'claude',cwd}) ||
    browserToolDenial(tool,input,{host:'claude',cwd});
}

function needsApproval(ctx) {
  return ctx.permissionPolicy === 'ask' ||
    (ctx.role === 'assistant' && !['bypassPermissions','auto','auto-accept'].includes(ctx.permissionMode));
}

export function decideExternal(ctx, server, tool, input, effects) {
  if (!canList(ctx) || !Array.isArray(effects) || effects.includes('deny') ||
      effects.some(e => !['allow','ask'].includes(e))) return 'deny';
  if (blockedDestination(server,tool,input,ctx.cwd)) return 'deny';
  const name = 'mcp__' + server + '__' + tool;
  if (ctx.role === 'worker' && workerToolDecision(name,input,ctx)) return 'deny';
  if (effects.includes('ask') || needsApproval(ctx)) return 'ask';
  return effects.includes('allow') ? 'allow' : 'ask';
}

// Re-open the registry for every decision. A parse failure must never become a fresh empty registry.
export function brokerInventory(ctx, { dataHome, home = homedir(), env = process.env, codexHome, claudeHome } = {}) {
  check(canList(ctx) && ctx.cwd && ['claude-code','opencode','codex','antigravity'].includes(ctx.provider));
  const registry = managedRegistry(dataHome);
  check(registry);
  codexHome ||= env.CODEX_HOME || join(home,'.codex');
  const launch = { ...env };
  if (claudeHome) launch.CLAUDE_CONFIG_DIR = claudeHome;
  claudeHome ||= launch.CLAUDE_CONFIG_DIR || join(home,'.claude');
  // Refuse ambiguous or disabled registry definitions even when the provider has a copy.
  const inventory = externalServerInventory({managed:true,provider:ctx.provider,cwd:ctx.cwd,home,env:launch,codexHome,dataHome,registry});
  const names = inventory.servers.filter(r => r.deliverable && !r.blocked && (ctx.servers || []).includes(r.name) &&
    // Never run repository-supplied programs with the Neural Interface's privileges.
    ['user','user-override','registry','plugin'].includes(r.source)).map(r => r.name);
  function resolve(server) {
    check(names.includes(server));
    let entry = inventory.definitionFor(server);
    if (ctx.provider === 'codex') {
      const privateEntries = new Map();
      parseCodexMcpServers(read(join(codexHome,'config.toml'),''), privateEntries);
      entry = privateEntries.get(server);
    }
    // Include disabled and unselected definitions when testing Claude's normalized prefix.
    const caller = { ...ctx, normalizedGrant: ctx.provider === 'claude-code' && !claudeConflict(server,inventory) };
    // Refuse a server-wide deny before starting even its discovery transport.
    const effects = policyFor({ctx:caller,server,tool:'*',home,env,entry:{},claudeHome});
    check(!effects.includes('deny'));
    check(entry && !entry.headers_helper && entry.disabled !== true && entry.enabled !== false && !entry.headersHelper);
    const discovery = effects.includes('ask') || !effects.includes('allow') || needsApproval(ctx) ? 'ask' : 'allow';
    return { entry, discovery, decide(tool,input={}) {
      try { return decideExternal(ctx,server,tool,input,policyFor({ctx:caller,server,tool,home,env,entry,claudeHome})); }
      catch { return 'deny'; }
    } };
  }
  return { names, resolve };
}
