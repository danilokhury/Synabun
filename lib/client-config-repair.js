/**
 * Audit and repair only existing SynaBun MCP registrations.
 *
 * Updates never create a client registration the user did not already have,
 * and JSON/TOML writers preserve unrelated client configuration.
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  mergeAntigravityMcpConfig,
  parseAntigravityMcpConfig,
} from '../neural-interface/lib/mcp-client-config.js';
import {
  mcpServersOf,
  opencodeConfigDir,
  opencodeConfigFilePath,
  opencodeMcpServerEntry,
  setMcpServer,
} from '../neural-interface/lib/opencode-config.js';
import {
  inspectCodexConfig,
  upsertCodexMcpConfig,
  upsertCodexMcpContent,
} from '../mcp-server/dist/services/codex-config-heal.js';
import { mcpStdioCommand } from './packaged-runtime.js';
import { updateClaudeGlobalConfig } from './claude-global-config.js';

function readJson(path) {
  try { return JSON.parse(readFileSync(path, 'utf-8')); } catch { return null; }
}

function writeJsonAtomic(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.synabun-${process.pid}-${Date.now()}.tmp`;
  writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', 'utf-8');
  renameSync(temp, path);
}

function jsonChanged(before, after) {
  return JSON.stringify(before) !== JSON.stringify(after);
}

export function buildCanonicalMcpDefinition({ dataHome, packageRoot }) {
  const canonicalDataHome = resolve(dataHome);
  return {
    // `node <preload.js>`, or the entry executable of a packaged application.
    ...mcpStdioCommand(resolve(packageRoot, 'mcp-server', 'dist', 'preload.js').replace(/\\/g, '/'), { packageRoot }),
    env: {
      DOTENV_PATH: resolve(canonicalDataHome, '.env').replace(/\\/g, '/'),
      SYNABUN_DATA_HOME: canonicalDataHome,
      MEMORY_DATA_DIR: resolve(canonicalDataHome, 'mcp-data'),
    },
  };
}

export function auditAndRepairClientConfigs({
  dataHome,
  packageRoot,
  home = process.env.USERPROFILE || process.env.HOME || homedir(),
  apply = false,
} = {}) {
  if (!dataHome || !packageRoot) throw new Error('dataHome and packageRoot are required');
  const definition = buildCanonicalMcpDefinition({ dataHome, packageRoot });
  // Codex loads every SynaBun tool (its deferred catalog); a Codex runtime's own list is only its focus.
  const codexDefinition = {
    ...definition,
    env: {
      ...definition.env,
      SYNABUN_TOOLS: 'all',
      SYNABUN_TOOL_CATALOG_MODE: 'deferred',
    },
  };
  const results = {};

  const claudePath = join(home, '.claude.json');
  const claude = readJson(claudePath);
  if (claude?.mcpServers?.SynaBun) {
    const before = claude.mcpServers.SynaBun;
    // Keep the current HTTP transport. Only legacy stdio registrations carry
    // package/data paths that need rewriting.
    if (before.command || before.args || before.env) {
      const next = {
        ...claude,
        mcpServers: {
          ...claude.mcpServers,
          SynaBun: { command: definition.command, args: definition.args, env: definition.env },
        },
      };
      let changed = jsonChanged(claude, next);
      let skipped = null;
      if (apply && changed) {
        // ~/.claude.json is Claude Code's own file (the sign-in's record, the flag that says where its login lives):
        // written only through its lock, on what is there at that moment, never over a file that does not read as
        // JSON (lib/claude-global-config.js).
        const SynaBun = { command: definition.command, args: definition.args, env: definition.env };
        const written = updateClaudeGlobalConfig(claudePath, (current) => {
          const entry = current.mcpServers?.SynaBun;
          if (!entry || !(entry.command || entry.args || entry.env)) return null;
          return { ...current, mcpServers: { ...current.mcpServers, SynaBun } };
        });
        if (!written.ok) { changed = false; skipped = written.reason; }
        else changed = written.changed;
      }
      results.claude = { exists: true, connected: true, changed, path: claudePath, transport: 'stdio', ...(skipped ? { skipped } : {}) };
    } else {
      results.claude = { exists: true, connected: true, changed: false, path: claudePath, transport: before.type || 'http' };
    }
  } else {
    results.claude = { exists: existsSync(claudePath), connected: false, changed: false, path: claudePath };
  }

  // Google Antigravity (the `agy` CLI and the app share it): ~/.gemini/config/mcp_config.json, mcpServers.SynaBun.
  // The file Antigravity creates is empty until a server is added; one that is not JSON is left alone.
  const antigravityPath = join(home, '.gemini', 'config', 'mcp_config.json');
  let antigravity = null;
  try { antigravity = parseAntigravityMcpConfig(readFileSync(antigravityPath, 'utf-8')); } catch { antigravity = null; }
  if (antigravity?.mcpServers?.SynaBun) {
    const next = mergeAntigravityMcpConfig(antigravity, definition);
    const changed = jsonChanged(antigravity, next);
    if (apply && changed) writeJsonAtomic(antigravityPath, next);
    results.antigravity = { exists: true, connected: true, changed, path: antigravityPath };
  } else {
    results.antigravity = { exists: existsSync(antigravityPath), connected: false, changed: false, path: antigravityPath };
  }

  // OpenCode 2's global opencode.json (it never reads the config.json of OpenCode 1), its mcp.servers.SynaBun:
  // the folder the rest of SynaBun writes (OPENCODE_CONFIG_DIR, else XDG_CONFIG_HOME's, else ~/.config/opencode).
  const openCodePath = opencodeConfigFilePath(opencodeConfigDir({ home }));
  const openCode = readJson(openCodePath);
  if (mcpServersOf(openCode).SynaBun) {
    const next = setMcpServer(structuredClone(openCode), 'SynaBun', opencodeMcpServerEntry(definition));
    const changed = jsonChanged(openCode, next);
    if (apply && changed) writeJsonAtomic(openCodePath, next);
    results.opencode = { exists: true, connected: true, changed, path: openCodePath };
  } else {
    results.opencode = { exists: existsSync(openCodePath), connected: false, changed: false, path: openCodePath };
  }

  const codexPath = join(home, '.codex', 'config.toml');
  const codexHealth = inspectCodexConfig(codexPath);
  if (codexHealth.connected) {
    let changed = false;
    if (apply) {
      const before = readFileSync(codexPath, 'utf-8');
      upsertCodexMcpConfig(codexPath, codexDefinition);
      changed = before !== readFileSync(codexPath, 'utf-8');
    } else {
      // What the repair would write, compared with what is there: a value like "all" is in most files anyway.
      const content = readFileSync(codexPath, 'utf-8');
      changed = upsertCodexMcpContent(content, codexDefinition) !== content;
    }
    results.codex = { exists: true, connected: true, changed, path: codexPath, health: codexHealth };
  } else {
    results.codex = { exists: existsSync(codexPath), connected: false, changed: false, path: codexPath, health: codexHealth };
  }

  return {
    checkedAt: new Date().toISOString(),
    applied: apply,
    definition,
    changed: Object.values(results).filter(result => result.changed).map(result => result.path),
    clients: results,
  };
}
