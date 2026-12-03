import { spawnSync, execFile } from 'child_process';
import {
  existsSync, mkdirSync, readFileSync, writeFileSync, unlinkSync,
  lstatSync, renameSync, rmSync,
} from 'fs';
import { join, resolve, dirname } from 'path';
import os from 'node:os';
import { runGitReadSync } from './git-read.js';

const PLUGINS_ROOT = () => join(os.homedir(), '.claude', 'plugins');
const INSTALLED_PLUGINS_FILE = () => join(PLUGINS_ROOT(), 'installed_plugins.json');
const KNOWN_MARKETPLACES_FILE = () => join(PLUGINS_ROOT(), 'known_marketplaces.json');

let trackerPath = null;
export function setTrackerPath(p) { trackerPath = p; }
const trackerFile = () => trackerPath || join(process.cwd(), 'data', 'synabun-plugins.json');

function ensureDir(p) { if (!existsSync(p)) mkdirSync(p, { recursive: true }); }

function readJson(p, fallback) {
  try { return existsSync(p) ? JSON.parse(readFileSync(p, 'utf-8')) : fallback; }
  catch { return fallback; }
}

function writeJsonAtomic(p, obj) {
  ensureDir(dirname(p));
  const tmp = `${p}.tmp.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n', 'utf-8');
  try { renameSync(tmp, p); }
  catch { writeFileSync(p, JSON.stringify(obj, null, 2) + '\n', 'utf-8'); try { unlinkSync(tmp); } catch {} }
}

function runClaude(args, { timeoutMs = 180000 } = {}) {
  const r = spawnSync('claude', args, {
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: timeoutMs,
  });
  const stdout = (r.stdout || '').toString();
  const stderr = (r.stderr || '').toString();
  const combined = `${stdout}${stderr ? '\n' + stderr : ''}`.trim();
  if (r.error && r.error.code === 'ENOENT') {
    return { ok: false, code: -1, stdout, stderr, combined, notFound: true };
  }
  return { ok: r.status === 0, code: r.status ?? -1, stdout, stderr, combined };
}

function claudeNotFoundErr() {
  return { ok: false, error: 'Claude Code CLI not found on PATH. Install `claude` to manage plugins.' };
}

// (git is asked as lib/git-read.js runs a read: the folder comes from a request, or from Claude Code's registry)
function gitHeadSha(repoPath) {
  if (!repoPath || !existsSync(repoPath)) return 'unknown';
  const r = runGitReadSync(repoPath, ['rev-parse', 'HEAD'], { encoding: 'utf-8' });
  const out = (r.stdout || '').trim();
  return out || 'unknown';
}

function readTracker() { return readJson(trackerFile(), { version: 1, plugins: {} }); }
function writeTracker(obj) { writeJsonAtomic(trackerFile(), obj); }

function isSynabunSymlinkMarketplace(entry) {
  return entry && entry.source && entry.source.source === 'synabun-symlink';
}

// Purge legacy "synabun-symlink" entries that break CC's marketplace loader,
// plus orphaned installed_plugins rows whose cache path no longer exists.
function cleanLegacyState() {
  try {
    const known = readJson(KNOWN_MARKETPLACES_FILE(), null);
    if (known && typeof known === 'object') {
      let changed = false;
      for (const [name, entry] of Object.entries(known)) {
        if (isSynabunSymlinkMarketplace(entry)) {
          delete known[name];
          changed = true;
          const mkLink = join(PLUGINS_ROOT(), 'marketplaces', name);
          try { if (lstatSync(mkLink).isSymbolicLink()) unlinkSync(mkLink); } catch {}
          try { rmSync(join(PLUGINS_ROOT(), 'cache', name), { recursive: true, force: true }); } catch {}
        }
      }
      if (changed) writeJsonAtomic(KNOWN_MARKETPLACES_FILE(), known);
    }

    const installed = readJson(INSTALLED_PLUGINS_FILE(), null);
    if (installed && installed.plugins && typeof installed.plugins === 'object') {
      let changed2 = false;
      for (const key of Object.keys(installed.plugins)) {
        const list = installed.plugins[key] || [];
        const filtered = list.filter(e => e && e.installPath && existsSync(e.installPath));
        if (filtered.length !== list.length) {
          if (filtered.length) installed.plugins[key] = filtered;
          else delete installed.plugins[key];
          changed2 = true;
        }
      }
      if (changed2) writeJsonAtomic(INSTALLED_PLUGINS_FILE(), installed);
    }
  } catch {}
}

function parsePluginManifest(repoPath) {
  const pluginJson = readJson(join(repoPath, '.claude-plugin', 'plugin.json'), null);
  if (!pluginJson || !pluginJson.name) return { ok: false, error: `Missing .claude-plugin/plugin.json at ${repoPath}` };
  const marketplaceJson = readJson(join(repoPath, '.claude-plugin', 'marketplace.json'), null);
  const pluginName = String(pluginJson.name).trim();
  const marketplaceName = (marketplaceJson && marketplaceJson.name) || pluginName;
  const hooks = pluginJson.hooks && typeof pluginJson.hooks === 'object' ? Object.keys(pluginJson.hooks) : [];
  return { ok: true, pluginName, marketplaceName, hooks, manifest: pluginJson };
}

// Install via `claude plugin marketplace add` + `claude plugin install`.
// Prefers githubUrl (CC manages its own clone); falls back to local repoPath.
export function installClaudePlugin({ repoPath, githubUrl } = {}) {
  cleanLegacyState();

  if (!repoPath || !existsSync(repoPath)) {
    return { ok: false, error: `Repo path required to read plugin manifest: ${repoPath}` };
  }
  const meta = parsePluginManifest(repoPath);
  if (!meta.ok) return meta;
  const { pluginName, marketplaceName, hooks } = meta;

  const source = githubUrl || resolve(repoPath);

  const addRes = runClaude(['plugin', 'marketplace', 'add', source, '--scope', 'user']);
  if (addRes.notFound) return claudeNotFoundErr();
  const alreadyAdded = /already (added|exists|configured|registered)/i.test(addRes.combined);
  if (!addRes.ok && !alreadyAdded) {
    return { ok: false, error: `claude plugin marketplace add failed: ${addRes.combined || `exit ${addRes.code}`}` };
  }

  const installRes = runClaude(['plugin', 'install', `${pluginName}@${marketplaceName}`, '--scope', 'user']);
  if (installRes.notFound) return claudeNotFoundErr();
  const alreadyInstalled = /already installed/i.test(installRes.combined);
  if (!installRes.ok && !alreadyInstalled) {
    return { ok: false, error: `claude plugin install failed: ${installRes.combined || `exit ${installRes.code}`}` };
  }

  const installed = readJson(INSTALLED_PLUGINS_FILE(), { plugins: {} });
  const key = `${pluginName}@${marketplaceName}`;
  const ccList = installed.plugins?.[key] || [];
  const ccEntry = ccList.find(e => e && e.scope === 'user') || ccList[0] || null;
  const installPath = ccEntry?.installPath || null;
  const gitCommitSha = ccEntry?.gitCommitSha || gitHeadSha(repoPath);

  const tracker = readTracker();
  if (!tracker.plugins || typeof tracker.plugins !== 'object') tracker.plugins = {};
  tracker.plugins[key] = {
    pluginName,
    marketplaceName,
    source,
    githubUrl: githubUrl || null,
    repoPath: resolve(repoPath),
    gitCommitSha,
    installedAt: tracker.plugins[key]?.installedAt || new Date().toISOString(),
    lastUpdated: new Date().toISOString(),
  };
  writeTracker(tracker);

  return {
    ok: true,
    pluginName,
    marketplaceName,
    installPath,
    marketplacePath: join(PLUGINS_ROOT(), 'marketplaces', marketplaceName),
    key,
    hooks,
    gitCommitSha,
    alreadyInstalled,
  };
}

// ── A plugin of a marketplace, by name (Skills Studio → Discover) ──
// `claude plugin marketplace add <source>` then `claude plugin install <plugin>@<marketplace>`, as installClaudePlugin
// does for a cloned repository, for a marketplace that lists many plugins: nothing is cloned or read by SynaBun,
// Claude Code fetches and installs. Not blocking: the command line may take minutes, and the server keeps answering.
// The names are checked by shape and passed as arguments, never through a shell.

const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MARKETPLACE_SOURCE_RE = /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;

function runClaudeAsync(args, { timeoutMs = 180000 } = {}) {
  return new Promise((done) => {
    execFile('claude', args, { encoding: 'utf-8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      const out = String(stdout || '');
      const err = String(stderr || '');
      const combined = `${out}${err ? `\n${err}` : ''}`.trim();
      if (error && error.code === 'ENOENT') return done({ ok: false, code: -1, stdout: out, stderr: err, combined, notFound: true });
      done({ ok: !error, code: error ? (Number.isInteger(error.code) ? error.code : -1) : 0, stdout: out, stderr: err, combined });
    });
  });
}

/** What Claude Code has installed, by `plugin@marketplace` (its own record, read and never written here). */
export function listClaudePlugins() {
  const installed = readJson(INSTALLED_PLUGINS_FILE(), { plugins: {} });
  const out = {};
  for (const [key, list] of Object.entries(installed?.plugins && typeof installed.plugins === 'object' ? installed.plugins : {})) {
    const entry = (Array.isArray(list) ? list : []).find((e) => e && e.scope === 'user') || (Array.isArray(list) ? list[0] : null);
    if (!entry) continue;
    out[key] = { scope: entry.scope || 'user', version: typeof entry.version === 'string' ? entry.version : null, gitCommitSha: typeof entry.gitCommitSha === 'string' ? entry.gitCommitSha : null, installPath: entry.installPath || null };
  }
  return out;
}

/**
 * @param {object} o
 * @param {string} o.marketplaceSource the marketplace's repository (https://github.com/owner/repo)
 * @param {string} o.marketplaceName its name (what `plugin@marketplace` names) @param {string} o.pluginName
 * @param {(args: string[], o?: object) => Promise<object>} [o.run] how `claude` is started (server.js passes the
 *   resolved Claude Code with its own environment); the answer has runClaude's shape
 */
export async function installMarketplacePlugin({ marketplaceSource, marketplaceName, pluginName, run = runClaudeAsync } = {}) {
  if (typeof marketplaceSource !== 'string' || !MARKETPLACE_SOURCE_RE.test(marketplaceSource)) return { ok: false, error: 'The marketplace is a public GitHub repository (https://github.com/owner/repo).' };
  if (typeof marketplaceName !== 'string' || !PLUGIN_ID_RE.test(marketplaceName) || typeof pluginName !== 'string' || !PLUGIN_ID_RE.test(pluginName)) return { ok: false, error: 'Not a plugin or marketplace name.' };
  cleanLegacyState();
  const key = `${pluginName}@${marketplaceName}`;

  const addRes = await run(['plugin', 'marketplace', 'add', marketplaceSource, '--scope', 'user']);
  if (addRes.notFound) return { ...claudeNotFoundErr(), notFound: true };
  const alreadyAdded = /already (added|exists|configured|registered|installed)/i.test(addRes.combined);
  if (!addRes.ok && !alreadyAdded) return { ok: false, error: `claude plugin marketplace add failed: ${addRes.combined || `exit ${addRes.code}`}` };

  const installRes = await run(['plugin', 'install', key, '--scope', 'user']);
  if (installRes.notFound) return { ...claudeNotFoundErr(), notFound: true };
  const alreadyInstalled = /already installed/i.test(installRes.combined);
  if (!installRes.ok && !alreadyInstalled) return { ok: false, error: `claude plugin install failed: ${installRes.combined || `exit ${installRes.code}`}` };

  const ccEntry = listClaudePlugins()[key] || null;
  const tracker = readTracker();
  if (!tracker.plugins || typeof tracker.plugins !== 'object') tracker.plugins = {};
  tracker.plugins[key] = {
    pluginName, marketplaceName, source: marketplaceSource, githubUrl: marketplaceSource, repoPath: null,
    // Whether Claude Code knew the marketplace before SynaBun asked for it: then removing this plugin leaves it.
    marketplaceWasThere: tracker.plugins[key]?.marketplaceWasThere ?? alreadyAdded,
    gitCommitSha: ccEntry?.gitCommitSha || 'unknown',
    installedAt: tracker.plugins[key]?.installedAt || new Date().toISOString(),
    lastUpdated: new Date().toISOString(),
  };
  writeTracker(tracker);
  return { ok: true, pluginName, marketplaceName, key, installPath: ccEntry?.installPath || null, version: ccEntry?.version || null, gitCommitSha: ccEntry?.gitCommitSha || null, alreadyInstalled };
}

export function uninstallClaudePlugin({ marketplaceName, pluginName } = {}) {
  cleanLegacyState();
  if (!marketplaceName) return { ok: false, error: 'marketplaceName required' };

  const tracker = readTracker();
  const managedKeys = Object.keys(tracker.plugins || {}).filter(k => {
    const [pName, mName] = k.split('@');
    if (mName !== marketplaceName) return false;
    if (pluginName && pName !== pluginName) return false;
    return true;
  });
  if (!managedKeys.length) return { ok: false, error: `No SynaBun-managed plugin found for ${marketplaceName}${pluginName ? '/' + pluginName : ''}` };

  // A marketplace Claude Code already had when a plugin of it was installed from Discover is the user's: it stays.
  const marketplaceIsUsers = managedKeys.some((key) => tracker.plugins[key]?.marketplaceWasThere === true);
  const removedPlugins = [];
  for (const key of managedKeys) {
    const [pName] = key.split('@');
    const r = runClaude(['plugin', 'uninstall', key]);
    if (r.notFound) return claudeNotFoundErr();
    const notFound = /not (installed|found)/i.test(r.combined);
    if (!r.ok && !notFound) {
      return { ok: false, error: `claude plugin uninstall failed: ${r.combined || `exit ${r.code}`}` };
    }
    delete tracker.plugins[key];
    removedPlugins.push(pName);
  }

  const remaining = Object.keys(tracker.plugins || {}).some(k => k.endsWith(`@${marketplaceName}`));
  if (!remaining && !marketplaceIsUsers) {
    runClaude(['plugin', 'marketplace', 'remove', marketplaceName]);
  }
  writeTracker(tracker);
  return { ok: true, removedPlugins };
}

export function listSynabunPlugins() {
  const tracker = readTracker();
  const installed = readJson(INSTALLED_PLUGINS_FILE(), { plugins: {} });
  const out = [];
  for (const [key, meta] of Object.entries(tracker.plugins || {})) {
    const ccList = installed.plugins?.[key] || [];
    const ccEntry = ccList.find(e => e && e.scope === 'user') || ccList[0] || null;
    const installPath = ccEntry?.installPath || null;
    const installPresent = installPath ? existsSync(installPath) : false;
    const repoExists = meta.repoPath ? existsSync(meta.repoPath) : true;
    out.push({
      key,
      pluginName: meta.pluginName,
      marketplaceName: meta.marketplaceName,
      scope: ccEntry?.scope || 'user',
      installPath,
      installedAt: meta.installedAt,
      lastUpdated: meta.lastUpdated,
      gitCommitSha: ccEntry?.gitCommitSha || meta.gitCommitSha,
      repoPath: meta.repoPath || null,
      githubUrl: meta.githubUrl || null,
      broken: !ccEntry || !installPresent || !repoExists,
    });
  }
  return out;
}

// Migration: purge legacy synabun-symlink state + reinstall via CLI for any
// entries whose original repo path still exists.
export function repairSynabunPlugins() {
  const before = readJson(KNOWN_MARKETPLACES_FILE(), {}) || {};
  const legacy = Object.entries(before)
    .filter(([, v]) => isSynabunSymlinkMarketplace(v))
    .map(([name, v]) => ({ name, path: v.source?.path || null }));

  cleanLegacyState();

  const repaired = [];
  const failed = [];
  for (const { name, path } of legacy) {
    if (!path || !existsSync(path)) {
      failed.push({ marketplaceName: name, error: 'Original repo path missing — cannot reinstall automatically' });
      continue;
    }
    const meta = parsePluginManifest(path);
    if (!meta.ok) { failed.push({ marketplaceName: name, error: meta.error }); continue; }
    let githubUrl = null;
    try {
      const r = runGitReadSync(path, ['remote', 'get-url', 'origin'], { encoding: 'utf-8' });
      const u = (r.stdout || '').trim();
      if (/^https?:\/\//.test(u)) githubUrl = u.replace(/\.git$/, '');
    } catch {}
    const res = installClaudePlugin({ repoPath: path, githubUrl });
    if (res.ok) repaired.push({ marketplaceName: name, pluginName: res.pluginName });
    else failed.push({ marketplaceName: name, error: res.error });
  }
  return { repaired, failed };
}
