// ── Discover: what an archive says about its skills and plugins ──
// Turns one repository archive (lib/skills/discover-archive.js) into catalog items: a skill from its SKILL.md
// frontmatter (and, for OpenAI's skills, agents/openai.yaml), a Claude Code plugin from the marketplace file and its
// own manifest, with what it contains counted from the tree.
//
// Everything read here was written by somebody else. It is kept as text and numbers, each value by its type, cleaned
// of control characters and cut to a length; an address is kept only when it is https; a path a manifest names (an
// icon) is looked up inside that item's own folder of the archive and nowhere else. A value that is missing or does
// not pass stays absent: nothing is invented to fill a field.

import { createHash } from 'node:crypto';
import * as YAML from 'yaml';
import { frontmatter } from './frontmatter.js';
import { folderMark } from './discover-archive.js';
import { inspectArt, ART_LIMITS } from './discover-art.js';
import { ownerOK, repoOK } from './discover-transport.js';

export const METADATA_LIMITS = Object.freeze({
  headBytes: 512 * 1024, manifestBytes: 4 * 1024 * 1024, sidecarBytes: 128 * 1024, readmeBytes: 512 * 1024,
  longDescriptionChars: 32 * 1024, description: 1024, name: 128, displayName: 80, shortText: 200,
  tags: 20, tagChars: 40, requires: 30, fileList: 300, itemsPerSource: 1000, children: 100,
  stageFiles: 200, stageBytes: 18 * 1024 * 1024,
});

const PLUGIN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The stable id of an item: its source, repository and place in it. Never the commit. */
export function itemId(sourceId, repo, place) {
  return createHash('sha256').update(`${sourceId}:${repo}:${place}`).digest('hex');
}
export const skillItemId = (sourceId, repo, subpath) => itemId(sourceId, repo, subpath);
export const pluginItemId = (sourceId, repo, name) => itemId(sourceId, repo, `plugin:${name}`);

// ── Cleaning ──

// Control characters, the invisible "format" characters (zero-width marks, direction overrides, a byte-order mark)
// and the line and paragraph separators: what a name or a description must not carry into a page.
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;
const INVISIBLE_KEEPING_BREAKS = /(?![\n\t])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;

/** One line of text, or undefined. */
export function cleanLine(value, max) {
  if (typeof value !== 'string') return undefined;
  const out = value.replace(INVISIBLE, ' ').replace(/\s+/g, ' ').trim();
  return out ? out.slice(0, max) : undefined;
}
/** Text that keeps its line breaks, or undefined. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return undefined;
  const out = value.replace(/\r\n?/g, '\n').replace(INVISIBLE_KEEPING_BREAKS, '').trim();
  return out ? out.slice(0, max) : undefined;
}
/** An https address, or undefined. */
export function cleanUrl(value) {
  if (typeof value !== 'string' || value.length > 500 || /[\s\u0000-\u001F<>"'`\\]/.test(value)) return undefined;
  let parsed;
  try { parsed = new URL(value); } catch { return undefined; }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !parsed.hostname.includes('.')) return undefined;
  return parsed.href;
}
export function cleanTags(...lists) {
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    for (const value of Array.isArray(list) ? list : (typeof list === 'string' ? list.split(',') : [])) {
      const tag = cleanLine(typeof value === 'number' ? String(value) : value, METADATA_LIMITS.tagChars);
      if (!tag || seen.has(tag.toLowerCase())) continue;
      seen.add(tag.toLowerCase());
      out.push(tag);
      if (out.length >= METADATA_LIMITS.tags) return out;
    }
  }
  return out;
}
export function cleanColor(value) {
  return typeof value === 'string' && /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value.trim()) ? value.trim().toLowerCase() : undefined;
}
const cleanVersion = (value) => cleanLine(typeof value === 'number' ? String(value) : value, 32);
const isMap = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** `owner/repo` of a GitHub address or shorthand a manifest names, or null. */
export function githubRepoOf(value) {
  if (typeof value !== 'string' || value.length > 300) return null;
  const direct = value.trim();
  if (repoOK(direct)) return direct;
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(direct);
  if (!m) return null;
  const repo = `${m[1]}/${m[2]}`;
  return repoOK(repo) ? repo : null;
}

/** A path a manifest names, as a path inside `base` of the archive, or null when it is not one. */
export function insidePath(base, value) {
  if (typeof value !== 'string' || !value || value.length > 300 || value.includes('\0') || value.includes('\\')) return null;
  let rel = value.trim().replace(/^\.\//, '');
  if (!rel || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || /^[a-z][a-z0-9+.-]*:/i.test(rel)) return null;
  rel = rel.replace(/\/+$/, '');
  const parts = rel.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null;
  return base ? `${base}/${rel}` : rel;
}

function yamlData(text) {
  if (typeof text !== 'string') return null;
  try {
    const doc = YAML.parseDocument(text, { uniqueKeys: true, maxAliasCount: 100 });
    if (doc.errors.length) return null;
    const data = doc.toJS({ maxAliasCount: 100 });
    return isMap(data) ? data : null;
  } catch { return null; }
}
function jsonData(text) {
  if (typeof text !== 'string') return null;
  try { const data = JSON.parse(text); return isMap(data) ? data : null; } catch { return null; }
}

// ── Art ──

const CONVENTIONAL_ICONS = ['icon.png', 'icon.webp', 'icon.jpg', 'icon.jpeg', 'icon.svg'];

/**
 * The icon of an item: the first of the paths its metadata names (inside its own folder) that reads as an image,
 * else a file named icon.* at the top of the folder.
 * @returns {{ bytes: Buffer, type: string, width: number|null, height: number|null, path: string } | null}
 */
export function findIcon(archive, base, declared = []) {
  const candidates = [...declared.map((value) => insidePath(base, value)), ...CONVENTIONAL_ICONS.map((name) => insidePath(base, name))].filter(Boolean);
  for (const path of candidates) {
    if (!archive.has(path) || archive.files.get(path).size > ART_LIMITS.iconBytes) continue;
    let bytes;
    try { bytes = archive.read(path, ART_LIMITS.iconBytes); } catch { continue; }
    const seen = inspectArt(bytes, 'icon');
    if (seen.ok) return { bytes, type: seen.type, width: seen.width, height: seen.height, path };
  }
  return null;
}

// ── A skill ──

function licenseOf(declared, files, base, source) {
  const file = files.find((f) => /^(?:LICENSE|LICENCE|COPYING)(?:\.[A-Za-z0-9]{1,8})?$/i.test(f.path.slice(base.length + 1)));
  const text = cleanLine(declared, 500);
  const out = text ? { text, declared: true } : { text: source.license, declared: false, ...(source.licenseCode ? { code: source.licenseCode } : {}) };
  if (file) out.file = file.path.slice(base.length + 1);
  return out;
}

function requirementsOf(sidecar) {
  const tools = sidecar?.dependencies?.tools;
  if (!Array.isArray(tools)) return [];
  const out = [];
  for (const tool of tools) {
    if (!isMap(tool)) continue;
    const name = cleanLine(tool.value ?? tool.name, 100);
    if (!name) continue;
    const row = { type: cleanLine(tool.type, 20) || 'tool', name };
    const description = cleanLine(tool.description, METADATA_LIMITS.shortText);
    const transport = cleanLine(tool.transport, 30);
    const url = cleanUrl(tool.url);
    if (description) row.description = description;
    if (transport) row.transport = transport;
    if (url) row.url = url;
    out.push(row);
    if (out.length >= METADATA_LIMITS.requires) break;
  }
  return out;
}

/**
 * One skill folder of an archive as a catalog item, with what its detail view shows.
 * @returns {{ item: object, detail: object, icon: object|null } | null} null when the folder has no readable SKILL.md
 */
export function describeSkill(archive, { source, subpath, parentId = null, publisher = null }) {
  const headPath = `${subpath}/SKILL.md`;
  const headMeta = archive.files.get(headPath);
  if (!headMeta || headMeta.unsafe || headMeta.link) return null;
  const files = archive.under(subpath);
  const text = archive.readText(headPath, METADATA_LIMITS.headBytes);
  const parsed = text === null ? null : frontmatter.parse(text);
  const data = isMap(parsed?.data) ? parsed.data : {};
  const meta = isMap(data.metadata) ? data.metadata : {};
  const sidecarText = archive.readText(`${subpath}/agents/openai.yaml`, METADATA_LIMITS.sidecarBytes);
  const sidecar = yamlData(sidecarText);
  const ui = isMap(sidecar?.interface) ? sidecar.interface : {};

  const folder = subpath.split('/').pop();
  const name = cleanLine(data.name, METADATA_LIMITS.name) || folder;
  const declaredDescription = cleanLine(data.description, METADATA_LIMITS.description);
  const short = cleanLine(ui.short_description ?? meta['short-description'] ?? meta.short_description, METADATA_LIMITS.shortText);
  const item = {
    id: skillItemId(source.id, source.repo, subpath), kind: 'skill', sourceId: source.id, repo: source.repo, subpath,
    commit: archive.commit, contentDigest: folderMark(files, subpath), name,
    provider: source.provider, publisher: { ...(publisher || source.publisher) },
    license: licenseOf(data.license, files, subpath, source),
    repoUrl: `https://github.com/${source.repo}/tree/${archive.commit}/${subpath.split('/').map(encodeURIComponent).join('/')}`,
    size: files.reduce((n, f) => n + f.size, 0), fileCount: files.length,
  };
  const displayName = cleanLine(ui.display_name ?? meta.title ?? data.title, METADATA_LIMITS.displayName);
  if (displayName && displayName !== name) item.displayName = displayName;
  if (short || declaredDescription) item.description = short || declaredDescription;
  const version = cleanVersion(data.version ?? meta.version);
  if (version) item.version = version;
  const category = cleanLine(data.category ?? meta.category ?? ui.category, 40);
  if (category) item.category = category;
  const tags = cleanTags(data.tags, data.keywords, meta.tags, meta.keywords);
  if (tags.length) item.tags = tags;
  const homepage = cleanUrl(data.homepage ?? meta.homepage ?? ui.website_url);
  if (homepage) item.homepage = homepage;
  const brandColor = cleanColor(ui.brand_color);
  if (brandColor) item.brandColor = brandColor;
  const requires = requirementsOf(sidecar);
  if (requires.length) item.requires = requires;
  if (parentId) item.parentId = parentId;
  // What cannot be staged is said, not hidden: the folder is listed, and Get explains why it cannot be taken.
  const blocked = files.length > METADATA_LIMITS.stageFiles ? 'too_many_files' : item.size > METADATA_LIMITS.stageBytes ? 'too_large' : files.some((f) => f.link || f.unsafe) ? 'links' : null;
  if (blocked) item.unavailable = blocked;

  const detail = { files: files.slice(0, METADATA_LIMITS.fileList).map((f) => ({ path: f.path.slice(subpath.length + 1), size: f.size, ...(f.executable ? { executable: true } : {}), ...(f.link ? { link: true } : {}) })) };
  if (files.length > METADATA_LIMITS.fileList) detail.filesTruncated = true;
  const body = cleanText(parsed?.body, METADATA_LIMITS.longDescriptionChars + 1);
  if (body) {
    detail.longDescription = body.slice(0, METADATA_LIMITS.longDescriptionChars);
    detail.longDescriptionSource = 'SKILL.md';
    if (body.length > METADATA_LIMITS.longDescriptionChars) detail.longDescriptionTruncated = true;
  }
  if (short && declaredDescription && declaredDescription !== short) detail.fullDescription = declaredDescription;
  const defaultPrompt = cleanText(ui.default_prompt, 2000);
  if (defaultPrompt) detail.defaultPrompt = defaultPrompt;
  const compatibility = cleanLine(data.compatibility, 500);
  if (compatibility) detail.compatibility = compatibility;
  const allowed = cleanTags(typeof data['allowed-tools'] === 'string' ? data['allowed-tools'].split(/[\s,]+/) : data['allowed-tools']);
  if (allowed.length) detail.allowedTools = allowed;
  return { item, detail, icon: findIcon(archive, subpath, [ui.icon_large, ui.icon_small, data.icon, meta.icon].filter((v) => typeof v === 'string')) };
}

// ── A Claude Code plugin ──

function authorOf(value) {
  if (typeof value === 'string') { const name = cleanLine(value, 80); return name ? { name } : null; }
  if (!isMap(value)) return null;
  const name = cleanLine(value.name, 80);
  if (!name) return null;
  const url = cleanUrl(value.url);
  return { name, ...(url ? { url } : {}) };
}

const namesIn = (value) => (isMap(value) ? Object.keys(value).map((k) => cleanLine(k, 80)).filter(Boolean) : []);

/** What a plugin folder holds, counted from the tree and its manifests. */
function inventoryOf(archive, base, manifest) {
  const files = archive.under(base).filter((f) => !f.unsafe && !f.link);
  const rel = (f) => f.path.slice(base.length + 1);
  const dirOf = (value, fallback) => {
    const declared = typeof value === 'string' ? insidePath('', value) : null;
    return declared || fallback;
  };
  const skillsDir = dirOf(manifest?.skills, 'skills');
  const commandsDir = dirOf(manifest?.commands, 'commands');
  const agentsDir = dirOf(manifest?.agents, 'agents');
  const skills = files.map(rel).filter((p) => p.startsWith(`${skillsDir}/`) && p.endsWith('/SKILL.md') && p.split('/').length === skillsDir.split('/').length + 2).map((p) => p.split('/').slice(-2)[0]);
  const commands = files.map(rel).filter((p) => p.startsWith(`${commandsDir}/`) && p.endsWith('.md')).map((p) => p.slice(commandsDir.length + 1, -3));
  const agents = files.map(rel).filter((p) => p.startsWith(`${agentsDir}/`) && p.endsWith('.md')).map((p) => p.slice(agentsDir.length + 1, -3));
  const hooks = new Set(namesIn(manifest?.hooks));
  const hooksFile = jsonData(archive.readText(`${base}/hooks/hooks.json`, METADATA_LIMITS.sidecarBytes));
  for (const name of namesIn(isMap(hooksFile?.hooks) ? hooksFile.hooks : hooksFile)) if (name !== 'description') hooks.add(name);
  const servers = new Set(namesIn(manifest?.mcpServers));
  const mcpFile = jsonData(archive.readText(`${base}/.mcp.json`, METADATA_LIMITS.sidecarBytes));
  for (const name of namesIn(isMap(mcpFile?.mcpServers) ? mcpFile.mcpServers : mcpFile)) servers.add(name);
  const cut = (list) => list.slice(0, 100).map((n) => cleanLine(n, 120)).filter(Boolean);
  return {
    contains: { skills: skills.length, commands: commands.length, agents: agents.length, hooks: hooks.size, mcpServers: servers.size },
    names: { skills: cut(skills), commands: cut(commands), agents: cut(agents), hooks: cut([...hooks]), mcpServers: cut([...servers]) },
    skillPaths: skills.slice(0, METADATA_LIMITS.children).map((n) => `${base}/${skillsDir}/${n}`),
    files,
  };
}

/** A marketplace entry's `source`: a folder of this repository, another repository, or something else. */
function pluginSourceOf(value) {
  if (typeof value === 'string') {
    const local = insidePath('', value);
    return local !== null ? { kind: 'local', path: local } : (value.trim() === '.' || value.trim() === './' ? { kind: 'local', path: '' } : { kind: 'invalid' });
  }
  if (!isMap(value)) return { kind: 'other' };
  const repo = githubRepoOf(value.repo) || githubRepoOf(value.url);
  const out = { kind: 'external', via: cleanLine(value.source, 20) || 'other' };
  if (repo) out.repo = repo;
  if (typeof value.sha === 'string' && /^[a-f0-9]{40}$/.test(value.sha)) out.sha = value.sha;
  const path = typeof value.path === 'string' ? insidePath('', value.path) : null;
  if (path) out.path = path;
  return out;
}

/**
 * The plugins of a Claude Code marketplace repository, each with the skills inside it as its children, and the
 * skill folders that belong to no plugin.
 * @param {object} archive @param {object} source a DISCOVER_SOURCES row
 * @returns {{ marketplace: object|null, entries: { item, detail, icon }[] }}
 */
export function describeMarketplace(archive, source) {
  const market = jsonData(archive.readText('.claude-plugin/marketplace.json', METADATA_LIMITS.manifestBytes));
  const marketName = typeof market?.name === 'string' && PLUGIN_NAME_RE.test(market.name) ? market.name : null;
  const owner = authorOf(market?.owner);
  const entries = [];
  const claimed = [];          // folders that are a plugin's: their skills are its children
  const seen = new Set();

  const rows = Array.isArray(market?.plugins) ? market.plugins.slice(0, METADATA_LIMITS.itemsPerSource) : [];
  // A plugin folder the marketplace does not list is shown too (it cannot be installed by name: that is said).
  // The marketplace's own entries first; then the folders no accepted entry took (read as the loop goes).
  function* candidates() {
    for (const row of rows) if (isMap(row)) yield { row, where: pluginSourceOf(row.source), listed: true };
    for (const f of archive.list) {
      if (!f.path.endsWith('/.claude-plugin/plugin.json') || f.unsafe || f.link) continue;
      const base = f.path.slice(0, -'/.claude-plugin/plugin.json'.length);
      if (!claimed.includes(base)) yield { row: {}, where: { kind: 'local', path: base }, listed: false };
    }
  }

  for (const { row, where, listed } of candidates()) {
    if (entries.length >= METADATA_LIMITS.itemsPerSource) break;
    // An entry whose folder is not a folder of this repository (it climbs out, or is an address) is nobody's plugin.
    if (where.kind === 'invalid') continue;
    const base = where.kind === 'local' ? where.path : null;
    const hasFolder = base !== null && base !== '' && archive.under(base).length > 0;
    const manifest = hasFolder ? jsonData(archive.readText(`${base}/.claude-plugin/plugin.json`, METADATA_LIMITS.sidecarBytes)) : null;
    const rawName = typeof row.name === 'string' ? row.name : (typeof manifest?.name === 'string' ? manifest.name : (hasFolder ? base.split('/').pop() : null));
    if (typeof rawName !== 'string' || !PLUGIN_NAME_RE.test(rawName) || seen.has(rawName.toLowerCase())) continue;
    seen.add(rawName.toLowerCase());
    const pick = (key) => (manifest && manifest[key] !== undefined ? manifest[key] : row[key]);
    const author = authorOf(pick('author')) || (where.kind === 'local' ? owner : null);
    const local = where.kind === 'local' && hasFolder;
    const externalOwner = where.kind === 'external' && where.repo ? where.repo.split('/')[0] : null;
    const publisher = author
      ? { name: author.name, ...(author.url ? { url: author.url } : {}) }
      : (local ? { name: source.publisher.name } : (externalOwner ? { name: externalOwner } : { name: source.publisher.name }));
    if (local) publisher.login = source.publisher.login;
    else if (externalOwner && ownerOK(externalOwner)) publisher.login = externalOwner;
    if (!publisher.url && publisher.login) publisher.url = `https://github.com/${publisher.login}`;
    // "Official" is the source's own publisher, publishing from the source's own repository.
    publisher.official = local && publisher.name.toLowerCase().startsWith(source.publisher.name.toLowerCase());

    const id = pluginItemId(source.id, source.repo, rawName);
    const item = {
      id, kind: 'plugin', sourceId: source.id, repo: source.repo, commit: archive.commit, name: rawName,
      provider: source.provider, publisher,
      plugin: { name: rawName, ...(marketName ? { marketplace: marketName } : {}), origin: local ? 'local' : where.kind === 'external' ? 'external' : 'other', listed: listed && !!marketName },
    };
    if (local) item.subpath = base;
    if (where.kind === 'external' && where.repo) { item.plugin.repo = where.repo; if (where.sha) item.plugin.sha = where.sha; }
    const displayName = cleanLine(pick('displayName'), METADATA_LIMITS.displayName);
    if (displayName && displayName !== rawName) item.displayName = displayName;
    const description = cleanLine(pick('description'), METADATA_LIMITS.description);
    if (description) item.description = description;
    const version = cleanVersion(pick('version'));
    if (version) item.version = version;
    const category = cleanLine(row.category ?? manifest?.category, 40);
    if (category) item.category = category;
    const tags = cleanTags(row.tags, row.keywords, manifest?.keywords, manifest?.tags);
    if (tags.length) item.tags = tags;
    const homepage = cleanUrl(pick('homepage'));
    if (homepage) item.homepage = homepage;
    const declaredRepo = cleanUrl(typeof pick('repository') === 'string' ? pick('repository') : pick('repository')?.url);
    item.repoUrl = local ? `https://github.com/${source.repo}/tree/${archive.commit}/${base.split('/').map(encodeURIComponent).join('/')}`
      : (where.repo ? `https://github.com/${where.repo}` : (declaredRepo || undefined));
    if (!item.repoUrl) delete item.repoUrl;

    const detail = {};
    let icon = null;
    let inventory = null;
    if (local) {
      inventory = inventoryOf(archive, base, manifest);
      const files = archive.under(base);
      item.contains = inventory.contains;
      item.contentDigest = folderMark(files, base);
      item.size = files.reduce((n, f) => n + f.size, 0);
      item.fileCount = files.length;
      item.license = licenseOf(typeof pick('license') === 'string' ? pick('license') : undefined, files, base, source);
      detail.containsNames = inventory.names;
      detail.files = files.slice(0, METADATA_LIMITS.fileList).map((f) => ({ path: f.path.slice(base.length + 1), size: f.size, ...(f.executable ? { executable: true } : {}), ...(f.link ? { link: true } : {}) }));
      if (files.length > METADATA_LIMITS.fileList) detail.filesTruncated = true;
      const readme = ['README.md', 'readme.md', 'Readme.md'].map((n) => archive.readText(`${base}/${n}`, METADATA_LIMITS.readmeBytes)).find((t) => typeof t === 'string');
      const long = cleanText(readme, METADATA_LIMITS.longDescriptionChars + 1);
      if (long) {
        detail.longDescription = long.slice(0, METADATA_LIMITS.longDescriptionChars);
        detail.longDescriptionSource = 'README.md';
        if (long.length > METADATA_LIMITS.longDescriptionChars) detail.longDescriptionTruncated = true;
      }
      icon = findIcon(archive, base, [manifest?.icon, row.icon, manifest?.logo, row.logo].filter((v) => typeof v === 'string'));
      claimed.push(base);
    } else {
      // Nothing of another repository is read: what the marketplace file says inline is all that is known.
      const inline = { skills: 0, commands: Array.isArray(row.commands) ? row.commands.length : 0, agents: Array.isArray(row.agents) ? row.agents.length : 0, hooks: namesIn(row.hooks).length, mcpServers: namesIn(row.mcpServers).length };
      if (Object.values(inline).some((n) => n > 0)) { item.contains = inline; item.containsPartial = true; }
      const text = cleanLine(typeof row.license === 'string' ? row.license : undefined, 500);
      item.license = text ? { text, declared: true } : { text: source.license, declared: false, ...(source.licenseCode ? { code: source.licenseCode } : {}) };
    }
    for (const [key, field] of [['documentationUrl', 'documentationUrl'], ['supportUrl', 'supportUrl'], ['privacyPolicyUrl', 'privacyPolicyUrl'], ['termsOfServiceUrl', 'termsOfServiceUrl']]) {
      const url = cleanUrl(pick(key));
      if (url) detail[field] = url;
    }
    if (!item.plugin.listed) item.unavailable = 'not_listed';
    const children = [];
    if (inventory) {
      for (const path of inventory.skillPaths) {
        const child = describeSkill(archive, { source, subpath: path, parentId: id, publisher });
        if (!child) continue;
        children.push(child.item.id);
        entries.push(child);
      }
    }
    if (children.length) item.children = children;
    entries.push({ item, detail, icon });
  }

  // Skill folders that are no plugin's stay skills of their own.
  for (const f of archive.list) {
    if (entries.length >= METADATA_LIMITS.itemsPerSource) break;
    if (!f.path.endsWith('/SKILL.md') || f.unsafe || f.link) continue;
    const subpath = f.path.slice(0, -'/SKILL.md'.length);
    if (claimed.some((base) => subpath === base || subpath.startsWith(`${base}/`))) continue;
    const loose = describeSkill(archive, { source, subpath });
    if (loose && !entries.some((e) => e.item.id === loose.item.id)) entries.push(loose);
  }
  return { marketplace: marketName ? { name: marketName, plugins: rows.length } : null, entries };
}

/** The skills of a repository that keeps one skill per folder under `prefix`. */
export function describeSkillFolders(archive, source) {
  const entries = [];
  for (const f of archive.list) {
    if (entries.length >= METADATA_LIMITS.itemsPerSource) break;
    if (!f.path.startsWith(source.prefix) || !f.path.endsWith('/SKILL.md') || f.unsafe || f.link) continue;
    const entry = describeSkill(archive, { source, subpath: f.path.slice(0, -'/SKILL.md'.length) });
    if (entry) entries.push(entry);
  }
  return { marketplace: null, entries };
}

// ── An owner-imported catalog entry ──

const IMPORT_FIELDS = new Set(['repo', 'commit', 'subpath', 'license', 'name', 'displayName', 'description', 'longDescription', 'publisher', 'category', 'tags', 'version', 'homepage', 'brandColor', 'iconPath', 'requires']);

/**
 * The optional metadata of an imported catalog entry, by the same rules as what an archive says. A field that is
 * present and not of its kind is an error (the owner is told which), never silently dropped.
 * @returns {{ fields: object, detail: object, problem: string|null }}
 */
export function importedMetadata(entry) {
  const fields = {};
  const detail = {};
  const bad = (name) => ({ fields: {}, detail: {}, problem: name });
  for (const key of Object.keys(entry)) if (!IMPORT_FIELDS.has(key)) return bad(key);
  for (const [key, max] of [['name', METADATA_LIMITS.name], ['displayName', METADATA_LIMITS.displayName], ['description', METADATA_LIMITS.description], ['category', 40], ['version', 32]]) {
    if (entry[key] === undefined) continue;
    const value = typeof entry[key] === 'string' && entry[key].length <= max ? cleanLine(entry[key], max) : undefined;
    if (!value) return bad(key);
    fields[key] = value;
  }
  if (entry.longDescription !== undefined) {
    const value = typeof entry.longDescription === 'string' && entry.longDescription.length <= METADATA_LIMITS.longDescriptionChars ? cleanText(entry.longDescription, METADATA_LIMITS.longDescriptionChars) : undefined;
    if (!value) return bad('longDescription');
    detail.longDescription = value;
    detail.longDescriptionSource = 'catalog';
  }
  if (entry.homepage !== undefined) { const url = cleanUrl(entry.homepage); if (!url) return bad('homepage'); fields.homepage = url; }
  if (entry.brandColor !== undefined) { const color = cleanColor(entry.brandColor); if (!color) return bad('brandColor'); fields.brandColor = color; }
  if (entry.tags !== undefined) {
    if (!Array.isArray(entry.tags) || entry.tags.length > METADATA_LIMITS.tags || entry.tags.some((t) => typeof t !== 'string' || t.length > METADATA_LIMITS.tagChars)) return bad('tags');
    const tags = cleanTags(entry.tags);
    if (tags.length) fields.tags = tags;
  }
  if (entry.publisher !== undefined) {
    if (!isMap(entry.publisher) || Object.keys(entry.publisher).some((k) => k !== 'name' && k !== 'url')) return bad('publisher');
    const name = typeof entry.publisher.name === 'string' && entry.publisher.name.length <= 80 ? cleanLine(entry.publisher.name, 80) : undefined;
    if (!name) return bad('publisher.name');
    fields.publisher = { name };
    if (entry.publisher.url !== undefined) { const url = cleanUrl(entry.publisher.url); if (!url) return bad('publisher.url'); fields.publisher.url = url; }
  }
  if (entry.iconPath !== undefined) {
    const path = typeof entry.iconPath === 'string' ? insidePath('', entry.iconPath) : null;
    if (!path) return bad('iconPath');
    fields.iconPath = path;
  }
  if (entry.requires !== undefined) {
    if (!Array.isArray(entry.requires) || entry.requires.length > METADATA_LIMITS.requires) return bad('requires');
    const rows = [];
    for (const r of entry.requires) {
      if (!isMap(r) || Object.keys(r).some((k) => !['type', 'name', 'description', 'transport', 'url'].includes(k))) return bad('requires');
      const name = typeof r.name === 'string' && r.name.length <= 100 ? cleanLine(r.name, 100) : undefined;
      if (!name) return bad('requires.name');
      const row = { type: cleanLine(r.type, 20) || 'tool', name };
      if (r.description !== undefined) { const d = cleanLine(r.description, METADATA_LIMITS.shortText); if (!d) return bad('requires.description'); row.description = d; }
      if (r.transport !== undefined) { const t = cleanLine(r.transport, 30); if (!t) return bad('requires.transport'); row.transport = t; }
      if (r.url !== undefined) { const url = cleanUrl(r.url); if (!url) return bad('requires.url'); row.url = url; }
      rows.push(row);
    }
    if (rows.length) fields.requires = rows;
  }
  return { fields, detail, problem: null };
}
