import { startMemoryMaintenance, stopMemoryMaintenance } from './services/memory-maintenance.js';
import { attachMemoryClient } from './services/memory-client.js';
import { buildServerInstructionsText } from './services/server-instructions.js';
import { isBrowserV2Enabled, teamContext } from './services/neural-interface.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ensureDatabase, closeDatabase, reopenDatabase, memoryStoreStatus, memoryStoreAvailable, memoryMigratingMessage } from './services/sqlite.js';

import { rememberSchema, rememberDescription, handleRemember, buildRememberSchema } from './tools/remember.js';
import { recallSchema, recallDescription, handleRecall, buildRecallSchema } from './tools/recall.js';
import { forgetSchema, forgetDescription, handleForget } from './tools/forget.js';
import { restoreSchema, restoreDescription, handleRestore } from './tools/restore.js';
import { reflectSchema, reflectDescription, handleReflect, buildReflectSchema } from './tools/reflect.js';
import { memoriesSchema, memoriesDescription, handleMemories, buildMemoriesSchema } from './tools/memories.js';
import { categorySchema, categoryDescription, handleCategory } from './tools/category.js';
import { syncSchema, syncDescription, handleSync } from './tools/sync.js';
import { loopSchema, loopDescription, handleLoop } from './tools/loop.js';
import {
  registerBrowserCoreTools, registerBrowserTwitterTools, registerBrowserFacebookTools,
  registerBrowserTiktokTools, registerBrowserWhatsappTools, registerBrowserInstagramTools,
  registerBrowserLinkedinTools, registerBlueskyTools,
} from './tools/browser.js';
import { registerWhiteboardTools } from './tools/whiteboard.js';
import { registerCardTools } from './tools/card.js';
import { registerTicTacToeTools } from './tools/tictactoe.js';
import { registerDiscordTools } from './tools/discord.js';
import { registerGitTools } from './tools/git.js';
import { registerImageTools } from './tools/image.js';
import { registerGscTools } from './tools/gsc.js';
import { withRouteFlows } from './services/browser-route-flow.js';
import { registerShoppingTools } from './tools/shopping.js';
import { registerVideoStudioTools } from './tools/video-studio/index.js';
import { registerYoutubeTools } from './tools/youtube.js';
import { registerStyleGuideTools } from './tools/style-guide.js';
import { registerMoreLoginTools } from './tools/morelogin.js';
import { registerAgentTools } from './tools/agents.js';
import { registerTeamTools } from './tools/team.js'; // agents-p4
import { registerSkillTools } from './tools/skill.js';
import { registerAgentDefinitionTools } from './tools/agent-definition.js'; // agents-p6
import { registerWhatsAppSendFileTool } from './tools/whatsapp-send-file.js';
import { registerComputerTools } from './tools/computer.js';
import { compactTransport } from './services/compact-tools.js';
import { brokerHelp, brokerSchema, toolGroupsSchema, toolGroupsDescription, handleToolGroups } from './tools/tool-groups.js';
import { choiceSchema, choiceDescription, handleChoice } from './tools/choice.js';
import { crashLogSchema, crashLogDescription, handleCrashLog } from './tools/crash-log.js';
import { fatalHandler, startMcpCrashGuard } from './services/crash-guard.js';
import { SELECTABLE_GROUP_IDS, TOOL_GROUPS } from './services/tool-catalog.js';
import {
  ToolRuntime, readInitialTools, isClaudeCode, logCodexConfigNoticeOnce, selectionFromList, selectionOf,
  type CallerCapability, type ToolMode, type ToolSelection,
} from './services/tool-runtime.js';
import { invalidateCategoryCache, setOnExternalChange, startWatchingCategories, stopWatchingCategories, initCategoryCache } from './services/categories.js';
import { healCodexConfig } from './services/codex-config-heal.js';
import type { CallerRole } from './services/identity.js';
import { isHttpMode, sanitizePin } from './services/identity.js'; // agents-p4
import type { RegisteredTool } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getEnvPath, config } from './config.js';
import { SERVER_VERSION } from './version.js';
import { readFileSync, writeFileSync, watch, existsSync, mkdirSync } from 'fs';
import { join } from 'path';

// ── Tool groups ──────────────────────────────────────────────────────
// Every group is registered at start and switched on or off by the server's
// ToolRuntime (services/tool-runtime.ts): its list decides on a strict host,
// only its focus on a focus host, its role and grant for the gated groups.
// The default-tools file is read once, at start; it is never a cross-process
// runtime signal. tool_groups changes only its own server.

function buildServerInstructions(runtime: ToolRuntime): string {
  const activeGroups = runtime.getActiveGroups();
  const instructions = buildServerInstructionsText({
    activeGroups,
    mode: runtime.getMode(),
    browserV2: isBrowserV2Enabled(),
    // Dispatched task runs (assistant workers) get their memory obligation
    // from the instructions; the launcher sets SYNABUN_RUN_MODE=task.
    runMode: process.env.SYNABUN_RUN_MODE,
    listError: runtime.getListError(),
  });
  const groups = runtime.getGroups().join(',') || 'memory only';
  const sig = `${runtime.getMode()}|${groups}|${activeGroups.size}|${instructions.length}`;
  if (sig !== _lastInstructionsSig) {
    _lastInstructionsSig = sig;
    console.error(`[SynaBun] Tools (${runtime.getMode()}): ${groups} (${activeGroups.size} groups, instructions: ${instructions.length} chars)`);
  }
  return instructions;
}

let _lastInstructionsSig: string | null = null;

/** One registrar per catalog group (services/tool-catalog.ts): registering is iterating the catalog. */
// Browser groups register on a server whose handlers run in a route flow (services/browser-route-flow.ts): a call
// whose tab is lost midway stops (or, for a read that opens its own page, runs once more) instead of answering for
// the blank replacement tab. Bluesky recovers by itself (bluesky.ts) and registers on the plain server.
const routed = (register: (server: McpServer) => RegisteredTool[]) => (server: McpServer) => register(withRouteFlows(server));

const GROUP_REGISTRARS: Readonly<Record<string, (server: McpServer) => RegisteredTool[]>> = Object.freeze({
  browser: routed(registerBrowserCoreTools),
  browser_twitter: routed(registerBrowserTwitterTools),
  browser_facebook: routed(registerBrowserFacebookTools),
  browser_tiktok: routed(registerBrowserTiktokTools),
  browser_whatsapp: routed(registerBrowserWhatsappTools),
  browser_instagram: routed(registerBrowserInstagramTools),
  browser_linkedin: routed(registerBrowserLinkedinTools),
  browser_bluesky: registerBlueskyTools,
  gsc: routed(registerGscTools),
  youtube: routed(registerYoutubeTools),
  shopping: registerShoppingTools,
  video_studio: routed(registerVideoStudioTools),
  discord: registerDiscordTools,
  whiteboard: registerWhiteboardTools,
  card: registerCardTools,
  git: registerGitTools,
  image: registerImageTools,
  styleguide: registerStyleGuideTools,
  morelogin: registerMoreLoginTools,
  tictactoe: registerTicTacToeTools,
  // Role-gated: only an assistant brain sees it; whatsapp_send_file rides here (and only a WhatsApp brain may use it).
  agents: (server) => [...registerAgentTools(server), registerWhatsAppSendFileTool(server)],
  // Role-gated like agents: the Assistant drafts skills and submits them for review; the owner installs.
  // agents-p6: agent_definition rides here (the same authoring gate: the Assistant drafts, the owner approves).
  skills: (server) => [...registerSkillTools(server), ...registerAgentDefinitionTools(server)],
  // Capability-gated: a caller holding a desktop grant (the Neural Interface mints one on macOS and Windows).
  computer: registerComputerTools,
  // agents-p4. Context-gated: a run that works a team slice sees it; the Neural Interface checks every call.
  team: registerTeamTools,
});

/** The group ids this server has a registrar for (tests/tool-catalog.test.ts compares them with the catalog). */
export function registeredGroupIds(): string[] {
  return Object.keys(GROUP_REGISTRARS);
}

/** How long a memory tool waits for a migration of the store before it answers that the store is migrating. */
const MEMORY_TOOL_MIGRATION_WAIT_MS = 20_000;

/**
 * A memory tool while the store is being copied and migrated in the background (sqlite.ts ensureDatabase): it waits
 * for the migration, and when that takes longer than a client should be kept waiting it answers with the state by
 * name instead of an error from half-way through. The handler itself never runs against a store that is migrating,
 * and never starts the copy on this thread: a store that is still closed because its migration could not be made is
 * tried again on the worker (memoryStoreAvailable), and the handler's own getDb() then says why it cannot be opened.
 */
function whenStoreReady<T extends (...args: any[]) => any>(handler: T): T {
  return (async (...args: Parameters<T>) => {
    if (!(await memoryStoreAvailable(MEMORY_TOOL_MIGRATION_WAIT_MS))) {
      return { content: [{ type: 'text' as const, text: memoryMigratingMessage() }], isError: true };
    }
    return handler(...args);
  }) as T;
}

// Register ALL tools on a given McpServer instance.
// All groups are always registered; the runtime enables or disables them.
export function registerTools(server: McpServer, runtime: ToolRuntime = new ToolRuntime(readInitialTools())) {
  attachMemoryClient(server);
  // Core memory tools — always registered and always enabled
  // Use build*Schema() instead of module-level constants so HTTP transport
  // sessions always read current display-settings.json when constructed.
  const rememberTool = server.tool('remember', rememberDescription, buildRememberSchema(), whenStoreReady(handleRemember));
  const recallTool = server.tool('recall', recallDescription, buildRecallSchema(), whenStoreReady(handleRecall));
  const forgetTool = server.tool('forget', forgetDescription, forgetSchema, whenStoreReady(handleForget));
  const restoreTool = server.tool('restore', restoreDescription, restoreSchema, whenStoreReady(handleRestore));
  const reflectTool = server.tool('reflect', reflectDescription, buildReflectSchema(), whenStoreReady(handleReflect));
  const memoriesTool = server.tool('memories', memoriesDescription, buildMemoriesSchema(), whenStoreReady(handleMemories));
  const groupsTool = server.tool('tool_groups', toolGroupsDescription, toolGroupsSchema, (args, extra) => handleToolGroups(runtime, args, extra.signal));
  if (!isHttpMode() && (process.env.SYNABUN_RUN_MODE === 'task' || runtime.getRole() === 'assistant')) enableBroker(groupsTool);
  const ungrouped = [
    rememberTool, recallTool, forgetTool, restoreTool, reflectTool, memoriesTool,
    server.tool('category', categoryDescription, categorySchema, whenStoreReady(handleCategory)),
    // registerTool, not tool(): the schema is a strict object, so an argument sync does not have is refused.
    server.registerTool('sync', { description: syncDescription, inputSchema: syncSchema }, whenStoreReady(handleSync)),
    server.tool('loop', loopDescription, loopSchema, handleLoop),
    groupsTool,
    server.tool('choice', choiceDescription, choiceSchema, (args) => handleChoice(server, args)),
    // Reads files only (the crash reports in the data home): it answers whatever the memory store is doing.
    server.tool('crash_log', crashLogDescription, crashLogSchema, (args) => handleCrashLog(args)),
  ];
  runtime.setUngroupedToolCount(ungrouped.length);

  for (const group of TOOL_GROUPS) {
    const register = GROUP_REGISTRARS[group.id];
    if (!register) throw new Error(`SynaBun tool group "${group.id}" has no registrar in index.ts`);
    runtime.setToolGroup(group.id, register(server));
  }

  // Apply the initial selection (disables what it leaves out). The notifier is
  // registered AFTER this call so the initial sweep doesn't emit a spurious
  // tools/list_changed before the client has even subscribed.
  runtime.apply();

  // From now on, a tool_groups change emits one delayed, coalesced list_changed
  // instead of one event per tool flipped. Some MCP clients abort the
  // initiating tool round trip if the notification arrives before its answer.
  runtime.setOnToolsChanged(() => {
    server.server.notification({
      method: 'notifications/tools/list_changed',
    }).catch((err) => {
      console.error('[SynaBun] tool_groups tools/list_changed notify failed:', err);
    });
  });
  const previousOnClose = server.server.onclose;
  server.server.onclose = () => {
    runtime.dispose();
    previousOnClose?.();
  };

  return { rememberTool, recallTool, reflectTool, memoriesTool, runtime, groupsTool };
}

function enableBroker(tool: RegisteredTool) {
  tool.update({ description: toolGroupsDescription + brokerHelp, paramsSchema: brokerSchema });
}
export function enableSessionBroker(target: McpServer) {
  const tool = serverToolRefs.get(target)?.groupsTool;
  if (tool) enableBroker(tool);
}

// ── Tool Usage Tracking ──────────────────────────────────────────────
// Lightweight file-based counter — tracks which tools are actually called.
// Writes to <dataDir>/tool-usage.json with debounced persistence.

const USAGE_PATH = join(config.dataDir, 'tool-usage.json');
let _usageCounts: Record<string, number> = {};
let _usageDirty = false;
let _usageFlushTimer: ReturnType<typeof setTimeout> | null = null;

function loadUsageCounts() {
  try {
    if (existsSync(USAGE_PATH)) {
      _usageCounts = JSON.parse(readFileSync(USAGE_PATH, 'utf-8'));
    }
  } catch { _usageCounts = {}; }
}

function flushUsageCounts() {
  if (!_usageDirty) return;
  try {
    const dir = join(USAGE_PATH, '..');
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(USAGE_PATH, JSON.stringify(_usageCounts, null, 2) + '\n', 'utf-8');
    _usageDirty = false;
  } catch (err) {
    console.error('[SynaBun] Failed to flush tool usage:', err);
  }
}

export function trackToolUsage(toolName: string) {
  _usageCounts[toolName] = (_usageCounts[toolName] || 0) + 1;
  _usageDirty = true;
  if (_usageFlushTimer) clearTimeout(_usageFlushTimer);
  _usageFlushTimer = setTimeout(flushUsageCounts, 10_000);
}

// Load usage counts on startup
loadUsageCounts();

export interface CreateMcpServerOptions {
  /** The server's tools. Without it the server reads its runtime's own list (readInitialTools). */
  selection?: ToolSelection;
  /** Or a list of group ids, resolved like a runtime's own (strict unless `mode` says focus). */
  tools?: readonly string[] | string;
  /** The mode for `tools`, or for the list the runtime reads by itself. */
  mode?: ToolMode;
  role?: CallerRole | null;
  capabilities?: CallerCapability[] | null;
  platform?: string;
}

function initialSelection(options: CreateMcpServerOptions): ToolSelection {
  if (options.selection) return options.selection;
  if (options.tools !== undefined) return selectionFromList(options.tools, options.mode ?? 'strict', 'explicit');
  const selection = readInitialTools();
  return options.mode && !selection.listError ? { ...selection, mode: options.mode } : selection;
}

// Create a fully configured McpServer with all tools registered.
// Used by the HTTP transport (one stateful server per client session): it
// passes focus on every group and binds each session's own selection at
// initialize (setServerSelection). Stdio clients (Codex, OpenCode, Antigravity)
// read their list from their launch (readInitialTools) through the singleton
// at the bottom of this file.
export function createMcpServer(options: CreateMcpServerOptions = {}) {
  const runtime = new ToolRuntime(initialSelection(options), { role: options.role, capabilities: options.capabilities, platform: options.platform });
  const server = new McpServer(
    { name: 'claude-memory', version: SERVER_VERSION },
    { instructions: buildServerInstructions(runtime) }
  );
  const refs = registerTools(server, runtime);
  serverToolRefs.set(server, refs);
  return server;
}

// Tool refs per server instance, so long-lived HTTP session servers can have
// their category-dependent schemas refreshed in place (stateful transport keeps
// one server per client session instead of one per request).
const serverToolRefs = new WeakMap<McpServer, ReturnType<typeof registerTools>>();

export function getServerToolRuntime(target: McpServer): ToolRuntime | null {
  return serverToolRefs.get(target)?.runtime || null;
}

/**
 * The initialize instructions are refreshed in place: the SDK reads
 * Server._instructions when it answers the initialize request, and the HTTP
 * transport binds a session from onsessioninitialized, which runs before that
 * request is dispatched.
 */
function refreshInstructions(target: McpServer, runtime: ToolRuntime): void {
  (target.server as unknown as { _instructions?: string })._instructions = buildServerInstructions(runtime);
}

/**
 * Bind a caller role to a live server built by createMcpServer. Role-gated
 * groups (agents) are advertised only while the role matches, so the runtime
 * re-applies its selection and the instructions follow.
 */
export function setServerRole(target: McpServer, role: CallerRole | null): boolean {
  const runtime = getServerToolRuntime(target);
  if (!runtime) return false;
  if (runtime.getRole() === role) return true;
  runtime.setRole(role);
  runtime.apply();
  refreshInstructions(target, runtime);
  return true;
}

/**
 * Bind proven capabilities (a desktop grant → `computer`) to a live server;
 * same mechanics as setServerRole, called from the HTTP initialize hook.
 */
export function setServerCapabilities(target: McpServer, caps: { computer?: boolean; team?: boolean }): boolean {
  const runtime = getServerToolRuntime(target);
  if (!runtime) return false;
  const current = runtime.getCapabilities();
  // agents-p4: each capability is set by what names it; one a call leaves out stays as it is (a desktop grant bound
  // at initialize does not take a team context away, nor the other way round).
  const has = (cap: CallerCapability, asked: boolean | undefined) => (asked === undefined ? current.includes(cap) : asked);
  const next: CallerCapability[] = [...(has('computer', caps.computer) ? ['computer' as const] : []), ...(has('team', caps.team) ? ['team' as const] : [])];
  if (current.length === next.length && current.every((cap) => next.includes(cap))) return true;
  runtime.setCapabilities(next);
  runtime.apply();
  refreshInstructions(target, runtime);
  return true;
}

/**
 * Bind a session's tool selection to a live server: the X-Synabun-Tools focus
 * of the main HTTP mount, or the strict list the worker channel resolves for
 * its run. Same mechanics as setServerRole. Focus never changes what a server
 * advertises, so a header can neither widen nor narrow it; the gates stay with
 * the role and the grant.
 */
export function setServerSelection(target: McpServer, selection: ToolSelection): boolean {
  const runtime = getServerToolRuntime(target);
  if (!runtime) return false;
  runtime.apply({ ...selection, hostMode: selection.hostMode ?? selection.mode });
  refreshInstructions(target, runtime);
  return true;
}

/** The selection an HTTP session starts from before its own is bound: focus on every group. */
export function httpDefaultSelection(): ToolSelection {
  return selectionOf(SELECTABLE_GROUP_IDS, 'focus', 'http');
}

// Refresh the category-dependent tool schemas of a specific server instance.
// tool.update() pushes notifications/tools/list_changed to its connected client.
export function refreshServerSchemas(target: McpServer): void {
  const refs = serverToolRefs.get(target);
  if (!refs) return;
  refs.rememberTool.update({ paramsSchema: buildRememberSchema() });
  refs.recallTool.update({ paramsSchema: buildRecallSchema() });
  refs.reflectTool.update({ paramsSchema: buildReflectSchema() });
  refs.memoriesTool.update({ paramsSchema: buildMemoriesSchema() });
}

// ── Main stdio server instance ──
const mainToolRuntime = new ToolRuntime(readInitialTools());

const server = new McpServer(
  { name: 'claude-memory', version: SERVER_VERSION },
  { instructions: buildServerInstructions(mainToolRuntime) }
);

const mainToolRefs = registerTools(server, mainToolRuntime);
const { rememberTool, recallTool, reflectTool, memoriesTool } = mainToolRefs;
// The stdio server is a server of its own runtime like every HTTP session's: bindTeamContext (main) and
// setServerCapabilities find its runtime here. Without it a stdio child (a Codex, OpenCode or Antigravity worker)
// never asked for its team context and never had the `team` tool (2026-11-28).
serverToolRefs.set(server, mainToolRefs);

// ── Wire tool usage tracking into low-level server ──
// Intercept tool call notifications to count usage per tool name.
const _origToolCallHandler = (server.server as any)._requestHandlers?.get('tools/call');
if (_origToolCallHandler) {
  (server.server as any)._requestHandlers.set('tools/call', (request: any, extra: any) => {
    const toolName = request?.params?.name;
    if (toolName) trackToolUsage(toolName);
    return _origToolCallHandler(request, extra);
  });
}

// Listeners notified when category schemas change (e.g. the HTTP transport
// drops its pre-warmed server so the next request gets fresh schemas).
const schemaRefreshListeners: Array<() => void> = [];
export function onSchemaRefresh(fn: () => void): void {
  schemaRefreshListeners.push(fn);
}

// Refresh all tool schemas that reference category descriptions.
// Called after any category change so Claude sees updated guidelines.
export function refreshCategorySchemas() {
  invalidateCategoryCache();
  rememberTool.update({ paramsSchema: buildRememberSchema() });
  recallTool.update({ paramsSchema: buildRecallSchema() });
  reflectTool.update({ paramsSchema: buildReflectSchema() });
  memoriesTool.update({ paramsSchema: buildMemoriesSchema() });
  for (const fn of schemaRefreshListeners) {
    try { fn(); } catch { /* listener errors must not break refresh */ }
  }
}

/**
 * agents-p4: the `team` group of a stdio child. Its launch environment may name its team (SYNABUN_TEAM, read by the
 * ToolRuntime); otherwise a task run asks the Neural Interface once, with its own pin and token, whether it works a
 * team slice. Bounded and never fatal: without an answer the tool stays out (the Neural Interface refuses every
 * `team` call of a run that works no team anyway).
 */
export async function bindTeamContext(target: McpServer, env: NodeJS.ProcessEnv = process.env, ask: (timeoutMs: number) => Promise<{ ok?: unknown; team?: unknown }> = teamContext): Promise<boolean> {
  const runtime = getServerToolRuntime(target);
  if (!runtime) return false;
  if (runtime.getCapabilities().includes('team')) return true;
  if (env.SYNABUN_RUN_MODE !== 'task' || !sanitizePin(env.SYNABUN_TERMINAL_SESSION)) return false;
  try {
    const answer = await ask(2500);
    if (answer?.ok === true && answer.team === true) { setServerCapabilities(target, { team: true }); return true; }
  } catch { /* no team channel */ }
  return false;
}

async function main() {
  // Self-heal ~/.codex/config.toml from the legacy duplicate-env bug before
  // anything else. If the file doesn't exist or is already clean, this is a
  // fast no-op. Atomic write — original is preserved on any failure.
  if (!isClaudeCode()) {
    const codexConfigPath = join(process.env.CODEX_HOME || join(process.env.USERPROFILE || process.env.HOME || '', '.codex'), 'config.toml');
    try {
      const result = healCodexConfig(codexConfigPath);
      if (result.healed) {
        console.error(`[SynaBun] Healed Codex config.toml (${result.reason})`);
      }
    } catch (err) {
      console.error('[SynaBun] codex config heal threw (file left untouched):', err);
    }
    logCodexConfigNoticeOnce();
  }

  // Open the store. When this build has a migration for a populated store, its safety copy and the migration run on
  // a worker thread (sqlite.ts ensureDatabase) and are NOT waited for here: on a large database the copy takes longer
  // than MCP clients wait for `initialize`, and a client that gives up stops this process in the middle of it
  // (2026-11-21: 12 of 13 servers, each leaving a partial copy). The transport below connects first; memory tools
  // wait for the store (whenStoreReady) and maintenance starts when it is there.
  const storeReady = ensureDatabase().then(() => {
    startMemoryMaintenance();
    return true;
  }).catch((err) => {
    console.error(
      'Warning: Could not initialize SQLite database on startup.',
      err instanceof Error ? err.message : err
    );
    return false;
  });
  const migrating = memoryStoreStatus().state === 'migrating';
  if (!migrating) await storeReady;

  // Initialize category cache (loads from SQLite or starts empty). Only a missing cache file is read from SQLite.
  // During a migration that waits for the store too, together with the watcher below: the watcher writes an empty
  // cache file when there is none, and that write goes through to SQLite as "there are no categories", so it must
  // never run before the cache was seeded from the store. The schemas are refreshed once the categories are known.
  const categoriesFromStore = migrating && !existsSync(join(config.dataDir, 'custom-categories.json'));
  if (!categoriesFromStore) await initCategoryCache();
  else void storeReady.then(async (opened) => {
    if (!opened) return;
    try {
      await initCategoryCache();
      startWatchingCategories();
      refreshCategorySchemas();
      await server.server.notification({ method: 'notifications/tools/list_changed' });
    } catch (err) {
      console.error('[SynaBun] categories were not loaded after the memory migration:', err instanceof Error ? err.message : err);
    }
  });

  // Set up file watcher for external category changes
  setOnExternalChange(() => {
    console.error('Categories changed externally, refreshing schemas...');
    refreshCategorySchemas();
    // Notify Claude Code that tool schemas have changed
    server.server.notification({
      method: 'notifications/tools/list_changed',
    }).catch((err) => {
      console.error('Failed to send tools/list_changed notification:', err);
    });
  });
  if (!categoriesFromStore) startWatchingCategories();

  // Watch .env for SQLITE_DB_PATH changes (e.g. from onboarding or settings)
  const envPath = getEnvPath();
  let envWatcher: ReturnType<typeof watch> | null = null;
  if (existsSync(envPath)) {
    startEnvWatcher();
  } else {
    // .env doesn't exist yet — poll until it appears, then start watching
    const envPollInterval = setInterval(() => {
      if (existsSync(envPath)) {
        clearInterval(envPollInterval);
        startEnvWatcher();
      }
    }, 5000);
    envPollInterval.unref();
  }

  function startEnvWatcher() {
    try {
      let debounce: ReturnType<typeof setTimeout> | null = null;
      envWatcher = watch(envPath, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          try {
            const content = readFileSync(envPath, 'utf-8');
            const vars: Record<string, string> = {};
            for (const line of content.split('\n')) {
              const trimmed = line.trim();
              if (!trimmed || trimmed.startsWith('#')) continue;
              const eq = trimmed.indexOf('=');
              if (eq === -1) continue;
              vars[trimmed.slice(0, eq)] = trimmed.slice(eq + 1);
            }
            const newDbPath = vars['SQLITE_DB_PATH'];
            const currentDbPath = process.env.SQLITE_DB_PATH || '';
            if (newDbPath && newDbPath !== currentDbPath) {
              console.error(`SQLITE_DB_PATH changed: ${currentDbPath || '(default)'} → ${newDbPath}`);
              process.env.SQLITE_DB_PATH = newDbPath;
              reopenDatabase().catch((err) => {
                console.error('Failed to reopen database at new path:', err);
              });
            }
          } catch (err) {
            console.error('.env reload error:', err);
          }
        }, 500);
      });
    } catch (err) {
      console.error('Failed to watch .env:', err);
    }
  }

  // Watch display-settings.json for recall settings changes from Neural Interface
  let settingsWatcher: ReturnType<typeof watch> | null = null;
  const displaySettingsPath = join(config.dataDir, 'display-settings.json');
  if (existsSync(displaySettingsPath)) {
    startSettingsWatcher();
  }

  function startSettingsWatcher() {
    try {
      let debounce: ReturnType<typeof setTimeout> | null = null;
      settingsWatcher = watch(displaySettingsPath, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          console.error('[SynaBun] display-settings.json changed, refreshing recall schema...');
          refreshCategorySchemas();
          server.server.notification({
            method: 'notifications/tools/list_changed',
          }).catch((err) => {
            console.error('Failed to send tools/list_changed notification:', err);
          });
        }, 300);
      });
    } catch (err) {
      console.error('[SynaBun] Failed to watch display-settings.json:', err);
    }
  }

  // Clean up on exit. Every path funnels through shutdown(): the signals, the
  // client closing our stdin (a Claude Code / Codex / OpenCode session ending)
  // and the MCP transport closing. The event loop never drains on its own
  // after stdin ends — the category, .env and display-settings watchers keep
  // it alive — so without an explicit exit every ended session left a server
  // and its embedding worker running forever, still polling the job queue.
  let shuttingDown = false;
  // An error nothing handled ends this server (as Node does by itself): first it leaves a crash report, written by
  // this thread, and says so on stderr (services/crash-guard.ts; docs/crash-logs.md). Never on stdout, which is the
  // protocol's; and never for an error on the way out of a session that ended.
  const fatal = fatalHandler(startMcpCrashGuard(), { ending: () => shuttingDown });
  process.on('uncaughtException', fatal('uncaughtException'));
  process.on('unhandledRejection', fatal('unhandledRejection'));
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    try { flushUsageCounts(); } catch { /* best effort */ }
    try { if (envWatcher) envWatcher.close(); } catch { /* ok */ }
    try { if (settingsWatcher) settingsWatcher.close(); } catch { /* ok */ }
    try { stopWatchingCategories(); } catch { /* ok */ }
    try { stopMemoryMaintenance(); } catch { /* ok */ }
    try { closeDatabase(); } catch { /* ok */ }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGHUP', shutdown);
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
  // Fix for the onnxruntime-node macOS at-exit abort (`libc++abi: ... mutex lock
  // failed`). Local embeddings load ORT, which always leaves ~4 ThreadPoolTempl
  // worker threads alive; on normal exit `__cxa_finalize` destroys the
  // threadpool's static mutex under those live threads → std::terminate. Each
  // short-lived loop-agent claude CLI run spawns this stdio server, so the abort
  // floods DiagnosticReports. `exit` is the single choke point for every exit
  // path (signals above + natural stdin-EOF exit), so we SIGKILL ourselves:
  // uncatchable, runs no C++ destructors, loses nothing (flush/close already ran
  // on the signal paths). No stdout is written, so MCP stdio stays clean.
  process.on('exit', () => {
    try { process.kill(process.pid, 'SIGKILL'); } catch { /* already gone */ }
  });

  // agents-p4: a worker of a team slice gets the team channel before its client lists the tools.
  await bindTeamContext(server);

  const transport = new StdioServerTransport();
  if (process.env.SYNABUN_COMPACT_TOOLS === 'opencode' &&
      (mainToolRuntime.getRole() === 'assistant' || process.env.SYNABUN_RUN_MODE === 'task')) {
    compactTransport(transport, mainToolRuntime);
  }
  await server.connect(transport);
  // connect() owns transport.onclose and forwards it here; chain after it so
  // a closed transport also ends the process.
  const previousOnClose = server.server.onclose;
  server.server.onclose = () => {
    try { previousOnClose?.(); } catch { /* ok */ }
    shutdown();
  };
}

// Only start stdio transport when run directly (not when imported by http.ts)
const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('/index.js')
  || process.argv[1]?.replace(/\\/g, '/').endsWith('/preload.js')
  || process.argv[1]?.replace(/\\/g, '/').endsWith('/run.mjs');
if (isMain) {
  main().catch((err) => {
    console.error('Fatal error starting memory server:', err);
    process.exit(1);
  });
}
