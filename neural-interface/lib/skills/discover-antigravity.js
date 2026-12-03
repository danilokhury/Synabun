// ── Discover: the Antigravity plugin marketplaces ──
// Google publishes the plugins of Antigravity (its `agy` command line) as two static files on its file host, with
// no sign-in: its own marketplace and its partners'. Each lists plugins by name with a description, an author, a
// logo, suggested prompts, and a `source` that is an archive on the same host pinned by its SHA-256.
//
// That pin is what makes this the one plugin source SynaBun can vouch for before an install. A Claude Code plugin
// and a Codex plugin are fetched by their own program at whatever their marketplace holds that minute; an
// Antigravity plugin is fetched here, compared with the SHA-256 the marketplace file states, read in memory under
// limits, inventoried, scanned, and only then handed to `agy plugin install <folder>` as a folder SynaBun wrote.
//
//   describeMarketplace   one marketplace file → catalog items (data only: kept by type, cleaned, cut to a length)
//   examineArchive        one archive's bytes → what the plugin holds, what it would run, and the scan of its files
//   stageArchive          the same bytes → a folder on disk (the only thing agy is ever pointed at)
//   createAntigravityCli  `agy plugin list --json`, `validate <folder> --json`, `install <folder>`: argument
//                         arrays, bounded time, bounded output
//
// Everything a marketplace file or an archive says was written by somebody else. An address in it is asked only
// when it is on the one host this source asks (lib/skills/discover-transport.js ANTIGRAVITY_HOSTS); a path in it is
// looked up inside the archive and nowhere else; nothing in it is run by SynaBun.
//
// The plugin format, read from the 116 real archives on 2026-12-02 and from what agy 1.5.22's own `plugin
// validate` says it loads:
//   plugin.json          at the archive's top (every archive has one): name, displayName, version, description,
//                        logo, suggestedPrompts, author, homepage, repository, license, keywords, skills,
//                        extensions["com.google.antigravity"].contextProviders (a command agy runs)
//   skills/<name>/SKILL.md   the plugin's skills (or the folders `plugin.json` "skills" names)
//   mcp_config.json      `mcpServers`: a `command` (a program started on this computer) or a `serverUrl` / `url`
//                        (a server elsewhere). `mcp.json` instead when plugin.json declares the Agent Plugins schema
//   hooks.json           at the top only: commands run on agy's events (`hooks/hooks.json` is not loaded)
//   rules/*.md, agents/*.md, sidecars/<name>/   rules always in context, subagents, programs beside the agent

import { classifyPluginPictures } from './discover-antigravity-pictures.js';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { openFlatArchive } from './discover-archive.js';
import { discoverUrlProblem, ANTIGRAVITY_HOSTS } from './discover-transport.js';
import { cleanLine, cleanText, cleanUrl, cleanTags, insidePath, findIcon, pluginItemId, METADATA_LIMITS } from './discover-metadata.js';
import { scanArtifact, SCAN_ENGINE, SCAN_ENGINE_VERSION, SCAN_POLICY } from './scan.js';
import { nameChecks } from './scan-context.js';
import { frontmatter } from './frontmatter.js';
import { bundlePathProblem } from './bundle.js';
import { makeConfinedDir, writeConfinedFile } from '../confined-fs.js';

export const ANTIGRAVITY_SOURCE_ID = 'antigravity-plugins';
/** The two marketplace files. "Official" is Google's own file and nothing else. */
export const ANTIGRAVITY_MARKETPLACES = Object.freeze([
  Object.freeze({ key: 'official', name: 'antigravity-plugins-official', url: 'https://www.gstatic.com/antigravity/plugins/marketplace.json', official: true }),
  Object.freeze({ key: 'partners', name: 'antigravity-plugins-partners', url: 'https://www.gstatic.com/antigravity/plugins-partners/marketplace.json', official: false }),
]);
export const ANTIGRAVITY_LIMITS = Object.freeze({
  marketplaceBytes: 4 * 1024 * 1024,     // a marketplace file (126 KB on 2026-12-02)
  marketplaceTimeoutMs: 20_000,
  plugins: 2000,                         // per marketplace file
  prompts: 6, promptChars: 300,
  logos: 600, logoConcurrency: 4, logoTimeoutMs: 10_000, logoBudgetMs: 45_000,
  archiveBytes: 48 * 1024 * 1024,        // one archive (the largest was 13.8 MB)
  archiveTimeoutMs: 120_000,
  archiveEntries: 5000,                  // (the most was 766)
  unpackedBytes: 96 * 1024 * 1024,
  fileBytes: 16 * 1024 * 1024,           // one file of an archive
  manifestBytes: 512 * 1024,
  names: 100,                            // names listed per kind of part
  runs: 60,                              // commands listed on a sheet
  findings: 60,                          // scan findings sent to a page
  archivesKept: 40, archivesKeptBytes: 256 * 1024 * 1024,
  inventoriesKept: 400,
  examineTimeoutMs: 90_000,
  listTimeoutMs: 15_000, validateTimeoutMs: 30_000, installTimeoutMs: 120_000,
  outputBytes: 256 * 1024,               // what is read of agy's output
  detailChars: 2000,
});
/** Why a listed plugin cannot be installed from here: its archive is on another host, or it has no pin. */
export const ANTIGRAVITY_UNAVAILABLE = Object.freeze(['archive_host', 'not_pinned']);

const PLUGIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const fail = (status, code, message, extra = {}) => { throw Object.assign(new Error(message), { status, code, ...extra }); };
const hostOf = (value) => { try { return new URL(String(value)).hostname.slice(0, 80) || '?'; } catch { return '?'; } };
const jsonOf = (text) => { if (typeof text !== 'string') return null; try { const v = JSON.parse(text); return isMap(v) ? v : null; } catch { return null; } };
export const sha256Of = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The stable id of a plugin of a marketplace: never its version or its hash. */
export const antigravityItemId = (name, marketplace) => pluginItemId(ANTIGRAVITY_SOURCE_ID, 'antigravity', `${name}@${marketplace}`);

// ── A marketplace file → items ──

/** `category` is a word, a list of words, or words with commas: the first names the item, the rest are tags. */
function categoriesOf(value) {
  const parts = (Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []).map((v) => cleanLine(v, 40)).filter(Boolean);
  return [...new Set(parts)];
}

function authorOf(value) {
  if (typeof value === 'string') { const name = cleanLine(value, 80); return name ? { name } : null; }
  if (!isMap(value)) return null;
  const name = cleanLine(value.name, 80);
  if (!name) return null;
  const url = cleanUrl(value.url);
  return { name, ...(url ? { url } : {}) };
}

/**
 * The plugins one marketplace file lists, as catalog items.
 * @param {unknown} doc the parsed file
 * @param {{ key: string, name: string, official: boolean }} market one of ANTIGRAVITY_MARKETPLACES
 * @param {{ id: string, provider: string, publisher: object, license: string, licenseCode?: string }} source the Discover source row
 * @returns {{ declaredName: string|null, listed: number, entries: { item: object, detail: object }[], refused: { logos: number, archives: number, entries: number }, refusedHosts: Record<string, number> }}
 *   Each item may carry `logoUrl` (an address on the host this source asks: fetched at a refresh, never sent to a
 *   page) and `pin: { sha256, url }`.
 * @throws 502 source_unavailable when the file is not a marketplace
 */
export function describeAntigravityMarketplace(doc, market, source) {
  if (!isMap(doc) || !Array.isArray(doc.plugins)) fail(502, 'source_unavailable', `The ${market.name} file is not a marketplace: it lists no plugins.`);
  const refused = { logos: 0, archives: 0, entries: 0 };
  const refusedHosts = {};
  const noteHost = (url) => { const host = hostOf(url); refusedHosts[host] = (refusedHosts[host] || 0) + 1; };
  const entries = [];
  const seen = new Set();
  for (const row of doc.plugins.slice(0, ANTIGRAVITY_LIMITS.plugins)) {
    const name = isMap(row) && typeof row.name === 'string' ? row.name : null;
    if (!name || !PLUGIN_NAME_RE.test(name) || seen.has(name.toLowerCase())) { refused.entries++; continue; }
    seen.add(name.toLowerCase());
    const author = authorOf(row.author);
    // Google's own file is the official one, whoever inside Google signs a plugin; a partner is its own publisher.
    const publisher = { name: author?.name || (market.official ? source.publisher.name : cleanLine(row.displayName, 80) || name), official: market.official === true };
    if (author?.url) publisher.url = author.url;
    else if (market.official && source.publisher.url) publisher.url = source.publisher.url;
    const item = {
      id: antigravityItemId(name, market.name), kind: 'plugin', sourceId: source.id, repo: 'antigravity', name,
      provider: source.provider, publisher,
      plugin: { name, marketplace: market.name, origin: 'archive', listed: true, official: market.official === true },
    };
    const displayName = cleanLine(row.displayName, METADATA_LIMITS.displayName);
    if (displayName && displayName !== name) item.displayName = displayName;
    const description = cleanLine(row.description, METADATA_LIMITS.description);
    if (description) item.description = description;
    const version = cleanLine(typeof row.version === 'number' ? String(row.version) : row.version, 48);
    if (version) item.version = version;
    const categories = categoriesOf(row.category);
    if (categories.length) item.category = categories[0];
    const tags = cleanTags(row.keywords, row.tags, categories.slice(1));
    if (tags.length) item.tags = tags;
    const homepage = cleanUrl(row.homepage);
    if (homepage) item.homepage = homepage;
    const repository = cleanUrl(typeof row.repository === 'string' ? row.repository : row.repository?.url);
    if (repository) item.repoUrl = repository;
    const license = cleanLine(typeof row.license === 'string' ? row.license : undefined, 200);
    item.license = license ? { text: license, declared: true } : { text: source.license, declared: false, ...(source.licenseCode ? { code: source.licenseCode } : {}) };
    // What the listing itself says the plugin holds (some partner entries name their skills and servers inline).
    const inline = { skills: Array.isArray(row.skills) ? row.skills.length : 0, mcpServers: isMap(row.mcpServers) ? Object.keys(row.mcpServers).length : 0 };
    if (inline.skills || inline.mcpServers) { item.contains = inline; item.containsPartial = true; }

    // The pin: an archive on the one host this source asks, with the SHA-256 the marketplace states for it.
    const src = isMap(row.source) ? row.source : {};
    const sha256 = typeof src.sha256 === 'string' && SHA256_RE.test(src.sha256.toLowerCase()) ? src.sha256.toLowerCase() : null;
    const archiveUrl = typeof src.url === 'string' && src.url.length <= 600 ? src.url : null;
    if (src.type !== 'archive' || !sha256 || !archiveUrl) item.unavailable = 'not_pinned';
    else if (discoverUrlProblem(archiveUrl, ANTIGRAVITY_HOSTS)) { item.unavailable = 'archive_host'; refused.archives++; noteHost(archiveUrl); }
    else item.pin = { sha256, url: archiveUrl };

    if (typeof row.logo === 'string' && row.logo && row.logo.length <= 600) {
      if (discoverUrlProblem(row.logo, ANTIGRAVITY_HOSTS)) { refused.logos++; noteHost(row.logo); }
      else item.logoUrl = row.logo;
    }

    const detail = { antigravity: { marketplace: { key: market.key, name: market.name, official: market.official === true } } };
    const prompts = (Array.isArray(row.suggestedPrompts) ? row.suggestedPrompts : []).map((p) => cleanLine(p, ANTIGRAVITY_LIMITS.promptChars)).filter(Boolean).slice(0, ANTIGRAVITY_LIMITS.prompts);
    if (prompts.length) detail.defaultPrompts = prompts;
    // A longer description, when the listing carries one in an interface block.
    const ui = isMap(row.extensions) ? Object.values(row.extensions).map((e) => (isMap(e?.interface) ? e.interface : null)).find(Boolean) : null;
    const long = cleanText(ui?.longDescription, METADATA_LIMITS.longDescriptionChars);
    if (long && long !== description) { detail.longDescription = long; detail.longDescriptionSource = 'listing'; }
    entries.push({ item, detail });
  }
  return { declaredName: cleanLine(doc.name, 80) || null, listed: doc.plugins.length, entries, refused, refusedHosts };
}

// ── One archive → what the plugin holds ──

const cut = (list, max = ANTIGRAVITY_LIMITS.names) => list.slice(0, max).map((n) => cleanLine(n, 120)).filter(Boolean);
const commandLine = (command, args) => cleanLine([command, ...(Array.isArray(args) ? args : [])].filter((v) => typeof v === 'string' || typeof v === 'number').join(' '), 300);

/** The commands a hooks.json would run: `{ hooks: { Event: [...] } }`, or `{ <name>: { Event: [...] } }`. */
function hookCommands(doc) {
  const out = [];
  // (agy counts a file that wraps its events in `hooks` as one hook, and each named group of the other form as one)
  const groups = isMap(doc?.hooks) ? { hooks: doc.hooks } : (isMap(doc) ? doc : {});
  for (const [group, events] of Object.entries(groups)) {
    if (!isMap(events)) continue;
    for (const [event, list] of Object.entries(events)) {
      const walk = (value, depth) => {
        if (depth > 4 || !value) return;
        if (Array.isArray(value)) { for (const v of value) walk(v, depth + 1); return; }
        if (!isMap(value)) return;
        if (typeof value.command === 'string') {
          const command = cleanLine(value.command, 300);
          if (command) out.push({ kind: 'hook', name: cleanLine(group, 80) || cleanLine(event, 80), event: cleanLine(event, 60), command });
        }
        if (Array.isArray(value.hooks)) walk(value.hooks, depth + 1);
      };
      walk(list, 0);
    }
  }
  return out;
}

/** Where a manifest says its skills are: folders inside the archive ('' is its top). Default: `skills`. */
function skillRoots(manifest) {
  const declared = Array.isArray(manifest?.skills) ? manifest.skills : (typeof manifest?.skills === 'string' ? [manifest.skills] : null);
  if (!declared) return ['skills'];
  const roots = [];
  for (const value of declared.slice(0, 200)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim().replace(/^\.\/?$/, '');
    const path = trimmed === '' ? '' : insidePath('', trimmed);
    if (path !== null && !roots.includes(path)) roots.push(path);
  }
  return roots;
}

/**
 * What a plugin's archive holds and what it would run, by the rules agy's own loader follows.
 * @param {object} archive openFlatArchive()
 * @returns {{ manifest: object, agentPluginsSpec: boolean, contains: object, names: object, skillPaths: string[], runs: object[], connects: object[], executables: number }}
 */
export function inventoryOfPlugin(archive) {
  const manifest = jsonOf(archive.readText('plugin.json', ANTIGRAVITY_LIMITS.manifestBytes));
  if (!manifest) fail(422, 'plugin_manifest_invalid', 'The archive has no readable plugin.json at its top.');
  const paths = archive.list.map((f) => f.path);
  const has = (path) => archive.has(path);
  const agentPluginsSpec = typeof manifest.$schema === 'string' && /^https:\/\/agent-plugins\.org\//.test(manifest.$schema);

  // Skills: a named folder that is a skill itself, and the skill folders directly inside it (agy loads both: one
  // real plugin keeps a skill at `skills/SKILL.md` beside two more in folders under it).
  const skillPaths = [];
  for (const root of skillRoots(manifest)) {
    if (root && has(`${root}/SKILL.md`) && !skillPaths.includes(root)) skillPaths.push(root);
    const prefix = root ? `${root}/` : '';
    const depth = prefix.split('/').length + 1;
    for (const path of paths) {
      if (!path.startsWith(prefix) || !path.endsWith('/SKILL.md') || path.split('/').length !== depth) continue;
      const folder = path.slice(0, -'/SKILL.md'.length);
      if (has(path) && !skillPaths.includes(folder)) skillPaths.push(folder);
    }
  }
  const direct = (dir, ext) => paths.filter((p) => p.startsWith(`${dir}/`) && p.split('/').length === 2 && p.toLowerCase().endsWith(ext) && has(p)).map((p) => p.slice(dir.length + 1, -ext.length));
  const agents = direct('agents', '.md');
  const rules = direct('rules', '.md');
  const sidecars = [...new Set(paths.filter((p) => p.startsWith('sidecars/') && p.split('/').length > 2).map((p) => p.split('/')[1]))];

  const runs = [];
  const connects = [];
  // MCP servers: a program started here, or a server elsewhere.
  const mcpFile = agentPluginsSpec && has('mcp.json') ? 'mcp.json' : 'mcp_config.json';
  const mcp = jsonOf(archive.readText(mcpFile, ANTIGRAVITY_LIMITS.manifestBytes));
  const servers = isMap(mcp?.mcpServers) ? mcp.mcpServers : {};
  const serverNames = [];
  for (const [rawName, server] of Object.entries(servers).slice(0, 200)) {
    const name = cleanLine(rawName, 80);
    if (!name || !isMap(server)) continue;
    serverNames.push(name);
    if (typeof server.command === 'string' && server.command) {
      const command = commandLine(server.command, server.args);
      if (command) runs.push({ kind: 'mcp', name, command, ...(isMap(server.env) && Object.keys(server.env).length ? { env: cut(Object.keys(server.env), 20) } : {}) });
    } else {
      const address = typeof server.serverUrl === 'string' ? server.serverUrl : typeof server.url === 'string' ? server.url : null;
      const host = address ? hostOf(address) : null;
      if (host && host !== '?') connects.push({ name, host });
    }
  }
  // Hooks: only the file at the top is loaded.
  const hooks = hookCommands(jsonOf(archive.readText('hooks.json', ANTIGRAVITY_LIMITS.manifestBytes)));
  runs.push(...hooks);
  // Context providers: a program agy keeps running to offer context.
  const providers = isMap(manifest.extensions?.['com.google.antigravity']?.contextProviders) ? manifest.extensions['com.google.antigravity'].contextProviders : {};
  for (const [rawName, provider] of Object.entries(providers).slice(0, 50)) {
    const name = cleanLine(rawName, 80);
    const command = isMap(provider) && Array.isArray(provider.command) ? commandLine(provider.command[0], provider.command.slice(1)) : null;
    if (name && command) runs.push({ kind: 'contextProvider', name, command });
  }
  for (const name of sidecars) runs.push({ kind: 'sidecar', name: cleanLine(name, 80), command: `sidecars/${cleanLine(name, 80)}` });

  const hookNames = [...new Set(hooks.map((h) => h.name))];
  return {
    manifest, agentPluginsSpec,
    contains: { skills: skillPaths.length, mcpServers: serverNames.length, hooks: hookNames.length, agents: agents.length, rules: rules.length, sidecars: sidecars.length },
    names: { skills: cut(skillPaths.map((p) => p.split('/').pop() || p)), mcpServers: cut(serverNames), hooks: cut(hookNames), agents: cut(agents), rules: cut(rules), sidecars: cut(sidecars) },
    skillPaths, runs, connects,
    executables: archive.list.filter((f) => f.executable).length,
  };
}

const SEVERITY = Object.freeze(['critical', 'high', 'medium', 'low', 'info']);

/**
 * The scan of a plugin's files, as skills are scanned (lib/skills/scan.js: static, nothing run, nothing sent).
 *   - every bundled skill is scanned as a skill: its own SKILL.md metadata (hooks, tool grants), its name against
 *     the skills SynaBun ships, every file of its folder;
 *   - every other file of the plugin (hook scripts, MCP server code, rules, agents, the manifests) is scanned
 *     together as the plugin's own part. That a plugin has hooks and MCP servers is not a finding there: it is what
 *     a plugin is, and the sheet states them plainly (`runs`).
 * One gate for the plugin: the strictest of its parts (`blocked` when any part could not be read whole or holds a
 * critical finding, `review` when any holds a finding a person must look at).
 * @param {{ path: string, bytes: Buffer, executable: boolean }[]} files every file of the archive
 * @param {{ name: string, sha256: string, skillPaths: string[], shippedNames?: string[] }} o
 */
export function scanPlugin(files, { name, sha256, skillPaths, shippedNames = [] }) {
  const digest = `sha256:${sha256}`;
  const folders = skillPaths.filter((p) => p !== '').sort((a, b) => b.length - a.length);
  const owner = (path) => folders.find((folder) => path.startsWith(`${folder}/`)) ?? null;
  const groups = new Map(folders.map((folder) => [folder, []]));
  const pictures = [];
  const classified = classifyPluginPictures(files);
  files = files.map(file => ({ ...file, pluginPicture: classified.get(file.path) }));
  const rest = [];
  for (const file of files) { const folder = owner(file.path); if (folder !== null) groups.get(folder).push({ ...file, path: file.path.slice(folder.length + 1) }); else rest.push(file); }
  const parts = [];
  const findings = [];
  const add = (scope, label, prefix, scan) => {
    // What kept this part from being read whole, each once: a picture the scan passed over is not that (an asset is
    // listed as skipped whenever it is not text; only one the scan calls opaque counts against the coverage).
    const opaque = new Set((scan.findings || []).filter((f) => f.ruleId === 'S-09-opaque-binary').map((f) => f.file));
    const seen = new Set();
    const skipped = [];
    for (const s of scan.coverage?.skipped || []) {
      if (s.reason === 'picture') { pictures.push({ ...s, path: prefix + s.path }); continue; }
      if (s.reason === 'binary' && !opaque.has(s.path)) continue;
      const key = `${s.path}\0${s.reason}`;
      if (seen.has(key)) continue;
      seen.add(key);
      skipped.push({ path: s.path ? `${prefix}${s.path}` : (prefix ? prefix.slice(0, -1) : null), reason: s.reason,
        // Which bound ended the shell analysis, and each number under its own unit (lib/skills/scan.js writes them).
        ...(s.reason === 'shell-analysis-limit' ? Object.fromEntries(['bound', 'parts', 'partsLimit', 'chars', 'charsLimit', 'passes', 'passesLimit', 'depth', 'depthLimit', 'bodyChars', 'bodyCharsLimit'].filter((k) => s[k] !== undefined).map((k) => [k, s[k]])) : {}) });
    }
    parts.push({ scope, name: label, status: scan.status, gate: scan.gate, counts: scan.counts, scanned: scan.coverage?.scanned || 0, complete: scan.coverage?.complete !== false, ...(scan.error ? { error: String(scan.error).slice(0, 200) } : {}), skipped: skipped.slice(0, 5) });
    // A finding names its file inside the plugin (a skill's own metadata is its SKILL.md; its name, its folder).
    for (const f of scan.findings || []) findings.push({ ...f, file: f.file ? `${prefix}${f.file === 'frontmatter' ? 'SKILL.md' : f.file}` : (prefix ? prefix.slice(0, -1) : null) });
  };
  add('plugin', name, '', scanArtifact({ type: 'plugin', name, files: rest, digest }));
  for (const folder of [...groups.keys()].sort()) {
    const own = groups.get(folder);
    const head = own.find((f) => f.path === 'SKILL.md');
    let data = null;
    try { data = head ? frontmatter.parse(head.bytes.toString('utf-8')).data : null; } catch { data = null; }
    // The name as it is written (a character nobody can see in it is what the scan looks for); the part's label is cleaned.
    const skillName = (isMap(data) && typeof data.name === 'string' && data.name.trim() ? data.name.slice(0, 128) : null) || folder.split('/').pop();
    const names = nameChecks(null, skillName, shippedNames);
    add('skill', cleanLine(skillName, 128) || folder.split('/').pop(), `${folder}/`, scanArtifact({ type: 'skill', name: skillName, files: own, frontmatter: isMap(data) ? data : null, digest, knownNames: names.knownNames, reservedNames: names.reservedNames, partOfPlugin: true }));
  }
  const rank = (s) => SEVERITY.indexOf(s);
  findings.sort((a, b) => rank(a.severity) - rank(b.severity) || String(a.file).localeCompare(String(b.file)) || ((a.line || 0) - (b.line || 0)));
  const counts = Object.fromEntries(SEVERITY.map((s) => [s, findings.filter((f) => f.severity === s).length]));
  const complete = parts.every((p) => p.complete);
  const failed = parts.some((p) => p.status === 'error');
  const gate = parts.some((p) => p.gate === 'blocked') ? 'blocked' : parts.some((p) => p.gate === 'review') ? 'review' : 'allowed';
  const status = failed ? 'error' : !complete ? 'incomplete' : findings.length ? 'findings' : 'no_findings';
  return {
    engine: SCAN_ENGINE, engineVersion: SCAN_ENGINE_VERSION, policy: SCAN_POLICY,
    type: 'plugin', name, digest, status, gate, counts,
    coverage: { complete, pictures, files: files.length, scanned: parts.reduce((n, p) => n + p.scanned, 0), skills: folders.length, parts: parts.length, skipped: parts.flatMap((p) => p.skipped).slice(0, 20) },
    parts: parts.slice(0, 200).map(({ skipped, ...p }) => p),
    findings: findings.slice(0, ANTIGRAVITY_LIMITS.findings), findingCount: findings.length,
    disclosure: 'Scanned on this computer. No file left it.',
  };
}

/**
 * Everything a sheet says of one archive: checked against its pin first, then read under limits.
 * @param {Buffer} bytes the archive as downloaded
 * @param {{ sha256: string, name: string, shippedNames?: string[] }} o the SHA-256 the marketplace pins and the
 *   name it lists the plugin under
 * @returns {{ sha256, bytes, files, unpackedBytes, executables, manifest: { name, version?, displayName?, license? },
 *   agentPluginsSpec, contains, names, runs, runCount, connects, scan, logo?: Buffer }}
 * @throws 409 archive_hash_mismatch · 413 source_limit · 413 catalog_incomplete · 422 unsafe_source ·
 *   422 plugin_manifest_invalid
 */
export function examineArchive(bytes, { sha256, name, shippedNames = [], logoBytes = 0 }) {
  const { archive, files } = readVerified(bytes, { sha256, name });
  const inv = inventoryOfPlugin(archive);
  const scan = scanPlugin(files, { name, sha256, skillPaths: inv.skillPaths, shippedNames });
  // The plugin's own logo, for an item the marketplace gave no usable picture: a path its manifest names inside
  // the archive (an address there is ignored), else a conventional name; checked by its bytes like every picture.
  const logo = logoBytes > 0 ? findIcon(archive, '', [inv.manifest.logo, 'assets/logo.svg', 'assets/logo.png', 'logo.svg', 'logo.png'].filter((v) => typeof v === 'string')) : null;
  return {
    ...(logo && logo.bytes.length <= logoBytes ? { logo: logo.bytes } : {}),
    sha256, bytes: bytes.length, files: files.length, unpackedBytes: files.reduce((n, f) => n + f.bytes.length, 0), executables: inv.executables,
    manifest: {
      name: inv.manifest.name,
      ...(cleanLine(typeof inv.manifest.version === 'number' ? String(inv.manifest.version) : inv.manifest.version, 48) ? { version: cleanLine(typeof inv.manifest.version === 'number' ? String(inv.manifest.version) : inv.manifest.version, 48) } : {}),
      ...(cleanLine(inv.manifest.displayName, METADATA_LIMITS.displayName) ? { displayName: cleanLine(inv.manifest.displayName, METADATA_LIMITS.displayName) } : {}),
      ...(typeof inv.manifest.license === 'string' && cleanLine(inv.manifest.license, 200) ? { license: cleanLine(inv.manifest.license, 200) } : {}),
    },
    agentPluginsSpec: inv.agentPluginsSpec, contains: inv.contains, names: inv.names,
    runs: inv.runs.slice(0, ANTIGRAVITY_LIMITS.runs), runCount: inv.runs.length, connects: inv.connects.slice(0, ANTIGRAVITY_LIMITS.runs),
    scan,
  };
}

/**
 * The archive, when it is the one the marketplace pins and every entry of it is a plain file inside it.
 * Nothing is kept of bytes that fail: the caller got them from the network and drops them.
 */
function readVerified(bytes, { sha256, name }) {
  if (!Buffer.isBuffer(bytes)) fail(413, 'catalog_incomplete', 'The archive could not be read.');
  if (!SHA256_RE.test(String(sha256))) fail(400, 'invalid_source_pin', 'The marketplace pins no SHA-256 for this plugin.');
  const actual = sha256Of(bytes);
  if (actual !== sha256) fail(409, 'archive_hash_mismatch', 'The archive is not the one the marketplace pins: its SHA-256 differs. Nothing of it was kept.', { expected: sha256, actual });
  if (bytes.length > ANTIGRAVITY_LIMITS.archiveBytes) fail(413, 'source_limit', 'The archive is larger than its limit.');
  const archive = openFlatArchive(bytes, { maxEntries: ANTIGRAVITY_LIMITS.archiveEntries, maxUnpackedBytes: ANTIGRAVITY_LIMITS.unpackedBytes });
  // A plugin is installed whole: one link, one name that climbs out or one odd entry refuses all of it.
  const bad = archive.list.find((f) => f.link || f.unsafe || bundlePathProblem(f.path, { maxDepth: 24, maxPathChars: 400, maxSegmentBytes: 200 }));
  if (bad) fail(422, 'unsafe_source', 'The archive holds a link, a name that leaves its folder or a path this computer cannot keep. Nothing of it was kept.', { entry: String(bad.path).slice(0, 200) });
  const files = [];
  let total = 0;
  for (const f of archive.list) {
    const data = archive.read(f.path, ANTIGRAVITY_LIMITS.fileBytes);
    total += data.length;
    if (total > ANTIGRAVITY_LIMITS.unpackedBytes) fail(413, 'source_limit', 'The archive unpacks to more than its limit.');
    files.push({ path: f.path, bytes: data, executable: f.executable });
  }
  const manifest = jsonOf(archive.readText('plugin.json', ANTIGRAVITY_LIMITS.manifestBytes));
  if (!manifest) fail(422, 'plugin_manifest_invalid', 'The archive has no readable plugin.json at its top.');
  // agy installs a folder under the name its plugin.json gives: it must be the plugin the marketplace listed.
  if (manifest.name !== name) fail(422, 'plugin_manifest_invalid', 'The archive is another plugin than the one the marketplace lists under this name.', { manifestName: cleanLine(manifest.name, 80) || null });
  return { archive, files };
}

/**
 * The verified archive as a folder on disk, for agy to read: a new folder, every file created exclusively inside
 * it, executable bits kept, all of it or none of it.
 * @param {Buffer} bytes @param {{ sha256: string, name: string, dir: string }} o `dir`: the folder to make (its
 *   parent exists and is SynaBun's own)
 * @returns {{ dir: string, files: number }}
 */
export function stageArchive(bytes, { sha256, name, dir }) {
  const { files } = readVerified(bytes, { sha256, name });
  mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  mkdirSync(dir, { mode: 0o700 });
  try {
    const made = new Set();
    for (const f of files) {
      const parts = f.path.split('/');
      for (let n = 1; n < parts.length; n++) {
        const sub = parts.slice(0, n).join('/');
        if (!made.has(sub)) { makeConfinedDir(dir, join(dir, sub)); made.add(sub); }
      }
      writeConfinedFile(dir, join(dir, f.path), f.bytes, { exclusive: true, mode: f.executable ? 0o755 : 0o644 });
    }
  } catch (err) {
    rmSync(dir, { recursive: true, force: true });
    throw err;
  }
  return { dir, files: files.length };
}

// ── agy ──

/** `agy plugin list --json`: the plugins by name, or null when the output is not that list. */
export function parseAgyList(stdout) {
  let doc;
  try { doc = JSON.parse(String(stdout || '').trim() || 'null'); } catch { return null; }
  if (!Array.isArray(doc) || doc.length > 2000) return null;
  const out = [];
  const seen = new Set();
  for (const row of doc) {
    if (!isMap(row) || typeof row.name !== 'string' || !PLUGIN_NAME_RE.test(row.name)) continue;
    if (typeof row.enabled !== 'boolean' || seen.has(row.name)) return null;
    seen.add(row.name);
    const list = (v) => (Array.isArray(v) ? cut(v.filter((n) => typeof n === 'string'), 100) : []);
    out.push({
      name: row.name, enabled: row.enabled === true,
      ...(cleanLine(row.disabledReason, 400) ? { disabledReason: cleanLine(row.disabledReason, 400) } : {}),
      ...(cleanLine(typeof row.version === 'number' ? String(row.version) : row.version, 48) ? { version: cleanLine(typeof row.version === 'number' ? String(row.version) : row.version, 48) } : {}),
      ...(cleanLine(row.source, 80) ? { source: cleanLine(row.source, 80) } : {}),
      ...(typeof row.path === 'string' && row.path.length <= 1000 ? { path: row.path } : {}),
      components: { skills: list(row.skills).length, mcpServers: list(row.mcpServers).length, hooks: list(row.hooks).length, agents: list(row.agents).length, rules: list(row.rules).length, sidecars: list(row.sidecars).length },
    });
  }
  return out;
}

/** `agy plugin validate <folder> --json`: its counts and findings, or null when the output is not that report. */
export function parseAgyValidate(stdout) {
  const doc = jsonOf(String(stdout || '').trim());
  if (!doc || !Array.isArray(doc.findings)) return null;
  const findings = [];
  const counts = { error: 0, warning: 0, note: 0 };
  for (const f of doc.findings.slice(0, 2000)) {
    if (!isMap(f)) continue;
    const severity = ['error', 'warning', 'note'].includes(f.severity) ? f.severity : 'note';
    counts[severity]++;
    if (findings.length < 30) findings.push({ severity, ...(cleanLine(f.file, 200) ? { file: cleanLine(f.file, 200) } : {}), message: cleanLine(f.message, 400) || '' });
  }
  const order = { error: 0, warning: 1, note: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  const components = {};
  if (isMap(doc.components)) for (const key of ['skills', 'mcpServers', 'hooks', 'agents', 'rules', 'sidecars']) if (Number.isInteger(doc.components[key]) && doc.components[key] >= 0) components[key] = doc.components[key];
  return { name: cleanLine(doc.name, 80) || null, errors: counts.error, warnings: counts.warning, notes: counts.note, findings, components };
}

/**
 * agy's plugin commands for Discover: each an argument array (never a command line), with a time limit and a limit
 * on what is read of its output.
 * @param {object} o
 * @param {() => ({ command: string, args?: string[], version?: string|null }|null)} o.launch the agy on this
 *   computer as a program and the words before its own arguments (server.js antigravityLaunch); null when none
 * @param {() => Record<string, string>} [o.env] the environment an agy process gets
 * @param {Function} [o.exec] node's execFile, or a stand-in `(command, args, options, callback)`
 */
export function createAntigravityCli({ launch, env = () => process.env, exec = execFile, limits = {} }) {
  const T = { listTimeoutMs: ANTIGRAVITY_LIMITS.listTimeoutMs, validateTimeoutMs: ANTIGRAVITY_LIMITS.validateTimeoutMs, installTimeoutMs: ANTIGRAVITY_LIMITS.installTimeoutMs, ...limits };
  const found = () => { try { const l = launch(); return l && typeof l.command === 'string' && l.command ? l : null; } catch { return null; } };
  function run(args, timeoutMs) {
    return new Promise((done) => {
      const l = found();
      if (!l) { done({ ok: false, notFound: true, code: -1, stdout: '', stderr: '' }); return; }
      const started = Date.now();
      let settled = false;
      const finish = (out) => { if (!settled) { settled = true; done({ ...out, ms: Date.now() - started }); } };
      try {
        exec(l.command, [...(Array.isArray(l.args) ? l.args : []), ...args], { env: { ...env(), NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb' }, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: ANTIGRAVITY_LIMITS.outputBytes, windowsHide: true, shell: false }, (err, stdout, stderr) => {
          const out = { stdout: String(stdout || ''), stderr: String(stderr || '') };
          if (!err) { finish({ ok: true, code: 0, ...out }); return; }
          if (err.code === 'ENOENT') { finish({ ok: false, notFound: true, code: -1, ...out }); return; }
          finish({ ok: false, code: Number.isInteger(err.code) ? err.code : -1, timedOut: err.killed === true || err.signal === 'SIGKILL', tooLong: err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', ...out });
        });
      } catch (err) { finish({ ok: false, notFound: err?.code === 'ENOENT', code: -1, stdout: '', stderr: String(err?.message || err) }); }
    });
  }
  const words = (r) => `${r.stdout}${r.stderr ? `\n${r.stderr}` : ''}`.trim().slice(0, ANTIGRAVITY_LIMITS.detailChars);
  return {
    /** Whether agy is on this computer, as the resolver knows it: no process is started. */
    runtime() { const l = found(); return l ? { available: true, ...(l.version ? { version: String(l.version).slice(0, 40) } : {}) } : { available: false, reason: 'not_found' }; },
    /** What agy says is installed. `{ ok, plugins }`, or `{ ok: false, notFound?, timedOut?, detail }`. */
    async list() {
      const r = await run(['plugin', 'list', '--json'], T.listTimeoutMs);
      const plugins = r.ok ? parseAgyList(r.stdout) : null;
      if (!plugins) return { ok: false, ...(r.notFound ? { notFound: true } : {}), ...(r.timedOut ? { timedOut: true } : {}), detail: words(r) };
      return { ok: true, plugins };
    },
    /** agy's own check of a staged folder: evidence beside the scan, never instead of it. */
    async validate(dir) {
      const r = await run(['plugin', 'validate', dir, '--json'], T.validateTimeoutMs);
      if (r.notFound) return { ran: false, reason: 'not_found' };
      if (r.timedOut) return { ran: false, reason: 'timeout' };
      // (a report with errors exits non-zero and is still a report)
      const report = parseAgyValidate(r.stdout);
      if (!report) return { ran: false, reason: 'unreadable', detail: words(r).slice(0, 400) };
      return { ran: true, ok: report.errors === 0, exitCode: r.code, ...report };
    },
    async action(action, name) {
      if (!['enable', 'disable', 'uninstall'].includes(action) || typeof name !== 'string' || !PLUGIN_NAME_RE.test(name)) throw new Error('Invalid plugin action or name.');
      const r = await run(['plugin', action, name], T.installTimeoutMs);
      return { ok: r.ok, notFound: r.notFound, timedOut: r.timedOut, code: r.code, output: words(r) };
    },
    async install(dir) {
      const r = await run(['plugin', 'install', dir], T.installTimeoutMs);
      return { ok: r.ok, code: r.code, ...(r.notFound ? { notFound: true } : {}), ...(r.timedOut ? { timedOut: true } : {}), output: words(r), replaced: /replaced existing installation/i.test(r.stdout) };
    },
  };
}
