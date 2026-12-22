// OpenCode agents can set their own name, independently of the Markdown
// filename. Read every candidate as data only, including on protected serves.
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { parseDocument } from 'yaml';
import { projectOpenCodeConfigs } from './mcp-external-servers.js';

const map = value => value && typeof value === 'object' && !Array.isArray(value);
const valid = effect => ['deny','ask','allow'].includes(effect);
export function validOpenCodeLayer(layer) {
  return map(layer) &&
    (!('permission' in layer) || valid(layer.permission) || (map(layer.permission) &&
      Object.values(layer.permission).every(v => valid(v) || (map(v) && Object.values(v).every(valid))))) &&
    (!('tools' in layer) || (map(layer.tools) && Object.values(layer.tools).every(v => typeof v === 'boolean'))) &&
    (!('permissions' in layer) || (Array.isArray(layer.permissions) && layer.permissions.every(rule =>
      typeof rule?.action === 'string' && valid(rule.effect) && (!('resource' in rule) || typeof rule.resource === 'string'))));
}

export class AgentPolicyError extends Error {
  constructor() {
    super('Cannot verify OpenCode Markdown agent policy. Check agent/, agents/, mode/ and modes/ for unreadable files or invalid YAML frontmatter.');
  }
}

function frontmatter(path) {
  const text = new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(path)).replaceAll('\r\n','\n').trimStart();
  if (!/^---[ \t]*(?:\n|$)/.test(text)) return {};
  const lines = text.split('\n');
  const end = lines.findIndex((line,i) => i > 0 && /^---[ \t]*$/.test(line));
  if (end < 0) throw new AgentPolicyError();
  const doc = parseDocument(lines.slice(1,end).join('\n'), { logLevel:'silent', merge:true });
  if (doc.errors.length || doc.warnings.length) throw new AgentPolicyError();
  const data = doc.toJS({maxAliasCount:0}) ?? {};
  if (!validOpenCodeLayer(data) || ('name' in data && (typeof data.name !== 'string' || !data.name.trim())) ||
      data.name?.trim() !== data.name) throw new AgentPolicyError();
  return data;
}

// As with JSON policies, a file that supplied a rule cannot silently go missing.
const loaded = new Map();
export function markdownAgentLayers(configDir, cwd, agent) {
  const dirs = new Set([configDir]);
  if (cwd) for (const path of projectOpenCodeConfigs(cwd)) {
    if (basename(dirname(path)) === '.opencode') dirs.add(dirname(path));
  }
  const layers = [];
  // Bound synchronous reads of untrusted project files per check.
  let remaining = 16 * 1024 * 1024;
  try {
    for (const dir of dirs) for (const folder of ['agent','agents','mode','modes']) {
      // OpenCode resolves agent(s)/**/*.md recursively, but mode(s)/*.md only.
      const flat = folder === 'mode' || folder === 'modes';
      const root = join(dir,folder);
      const paths = new Set();
      function scan(path, name) {
        if (flat && name && !/\.md$/i.test(name)) return;
        const stat = lstatSync(path,{throwIfNoEntry:false});
        if (!stat && !name) return;
        if (!stat || stat.isSymbolicLink()) throw new AgentPolicyError();
        if (stat.isDirectory() && !/\.md$/i.test(name)) {
          for (const item of readdirSync(path)) scan(join(path,item),name ? name+'/'+item : item);
          return;
        }
        if (!/\.md$/i.test(name)) return;
        if (!stat.isFile() || (remaining -= stat.size) < 0) throw new AgentPolicyError();
        const data = frontmatter(path);
        if ((data.name || name.replace(/\.md$/,'')) !== agent) return;
        paths.add(path);
        layers.push({path, config:data, exists:true});
      }
      scan(root,'');
      const key = JSON.stringify([root,agent]);
      for (const path of loaded.get(key) || []) if (!paths.has(path)) throw new AgentPolicyError();
      if (paths.size) loaded.set(key,paths);
    }
    return layers;
  } catch { throw new AgentPolicyError(); }
}
