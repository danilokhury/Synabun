// The two legacy GETs need only the default user destinations. Never enumerate accounts,
// their auth status, plugins or projects, or use a listing to authorize a change.
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { readConfinedFile } from '../confined-fs.js';
import { createDeployer } from './deploy.js';
import { asText, frontmatterData } from './frontmatter.js';
import { createSkillInstaller } from './ownership.js';
import { RUNTIMES } from './roots.js';
import { runOnWorker } from './worker-run.js';

export function openCodeCommandDir(home, configHome) {
  const xdg = join(configHome, 'opencode', 'command');
  const legacy = join(home, '.opencode', 'command');
  return existsSync(legacy) && !existsSync(xdg) ? legacy : xdg;
}

// Share only overlapping requests for the same paths. After an install, even a
// still-running read belongs to the previous state. Do not retain results or failures.
export function createSkillListing(run = runOnWorker) {
  const pending = new Map();
  function read(paths) {
    const key = JSON.stringify(paths);
    if (!pending.has(key)) {
      const work = run(new URL(import.meta.url), { availableSkills: paths }, { timeoutMs: 60_000, heapMb: 256 })
        .then(({ skills }) => skills)
        .finally(() => { if (pending.get(key) === work) pending.delete(key); });
      pending.set(key, work);
    }
    return pending.get(key);
  }
  return { read, invalidate: () => pending.clear() };
}

function list({ home, configHome, bundledDir, dataDir, maxBytes, claudeHome, codexHome, opencodeDir }) {
  const nativeDirs = {
    claude: join(claudeHome, 'skills'), codex: join(codexHome, 'skills'),
    opencode: join(opencodeDir, 'skills'), antigravity: join(home, '.gemini', 'config', 'skills'),
  };
  const sharedDir = join(home, '.agents', 'skills');
  const bridges = { codex: join(codexHome, 'prompts'), opencode: openCodeCommandDir(home, configHome) };
  // Same destination comparison as recordFor and activeAt, one confined read of each ledger.
  const owned = new Set(createSkillInstaller({ dataDir }).readLedger().records.map(r => resolve(r.destination)));
  for (const r of createDeployer({ dataDir }).listInstallations({ active: true })) {
    if (typeof r.destination?.path === 'string') owned.add(resolve(r.destination.path));
  }
  const state = path => !existsSync(join(path, 'SKILL.md')) ? 'absent' : owned.has(resolve(path)) ? 'native' : 'other';
  const skills = [];
  const seen = new Set();
  for (const [dir, bundled] of [[bundledDir, true], [nativeDirs.claude, false]]) {
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const dirName = entry.name;
      if (seen.has(dirName) || !(entry.isDirectory() || entry.isSymbolicLink())) continue;
      const folder = join(dir, dirName);
      const sourcePath = join(folder, 'SKILL.md');
      // A linked skill folder is legitimate. Its file must be a bounded regular file inside it.
      let content;
      try { content = readConfinedFile(folder, sourcePath, { maxBytes, encoding: 'utf-8' }); } catch { continue; }
      const { data } = frontmatterData(content);
      const sharedPath = join(sharedDir, dirName);
      const shared = state(sharedPath);
      const installedTargets = {};
      const targetStates = {};
      for (const target of RUNTIMES) {
        const nativePath = join(nativeDirs[target], dirName);
        const native = state(nativePath);
        const bridgePath = bridges[target] && join(bridges[target], dirName + '.md');
        const bridge = !!bridgePath && existsSync(bridgePath);
        const info = { native, nativePath, bridge, bridgePath: bridge ? bridgePath : null };
        if (target === 'codex' || target === 'opencode') {
          info.shared = shared;
          info.sharedPath = shared === 'absent' ? null : sharedPath;
        }
        targetStates[target] = info;
        installedTargets[target] = native !== 'absent' || bridge || info.sharedPath != null;
      }
      if (!bundled) installedTargets.claude = true;
      skills.push({
        dirName, name: asText(data.name).trim() || dirName, description: asText(data.description).replace(/\s+/g, ' ').trim(),
        installed: installedTargets.claude, installedTargets, targetStates, bundled, sourcePath,
        installedPath: join(nativeDirs.claude, dirName, 'SKILL.md'),
      });
      seen.add(dirName);
    }
  }
  return skills;
}

if (parentPort && workerData?.availableSkills) {
  parentPort.postMessage({ t: 'done', skills: list(workerData.availableSkills) });
}
