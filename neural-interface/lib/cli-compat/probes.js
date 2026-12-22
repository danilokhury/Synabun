// ═══════════════════════════════════════════
// SynaBun — does this Codex / OpenCode still do what SynaBun asks of it (docs/cli-update-resilience.md)
// ═══════════════════════════════════════════
// Run when the file of a CLI changed (lib/cli-compat/monitor.js) and by `npm run test:cli-compat`: the CLI is started
// the way SynaBun starts it, in a throwaway home, with no account, and never asked for a model.
//
//   Codex      --version; every -c key SynaBun passes, in one `features list` (a Codex that refuses an unknown key
//              names it); `codex app-server` with EXACTLY the argument list of a dispatched worker
//              (lib/codex-worker-app-server.js codexWorkerArgs over the worker's own config shape) through the
//              `initialize` exchange; the flags SynaBun passes, asked of the CLI's own parser.
//   OpenCode   --version (lib/opencode-protocol.js opencodeSupportFor); `opencode serve` on a free port with the
//              arguments of a production serve (serveSpecFor, password on stdout), healthy by the same check
//              production uses (checkOpencodeServer); the provider list read through the same client the server
//              reads it with (lib/opencode2-client.js) and the routes behind it; the event stream.
//
// A probe answers `{ ok, inconclusive, version, steps, error, warnings, capabilities }` and never throws.
//   ok            every required step passed
//   inconclusive  the probe itself could not run (no temporary folder, no free port, a program that could not be
//                 started for a reason of this computer's): nothing is concluded about the CLI, and nothing is held
//                 back because of it
//   error         one sentence: the step that failed and what the CLI printed (secrets and the throwaway home taken out)
//   warnings      what differs but does not stop SynaBun (an optional key or flag this version does not take)
//   capabilities  what this version takes, by name: what optional arguments are decided by
//
// Everything that starts a process or touches a file is injectable, so the Windows, Linux and macOS paths are tested
// from any host with stand-in CLIs (tests/cli-compat-*.test.mjs).
import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { parseCliVersion, spawnArgsFor } from '../cli-resolver.js';
import { CODEX_WORKER_INITIALIZE, codexWorkerArgs, codexWorkerMcpServers } from '../codex-worker-app-server.js';
import { checkOpencodeServer, opencodeSupportFor, redactServeOutput, servePasswordReader, serveSpecFor } from '../opencode-protocol.js';
import { createOpencode2Client } from '../opencode2-client.js';
import { isProviderCatalog, providerCatalogLoaded } from '../opencode-provider-view.js';

const OUTPUT_CAP = 64 * 1024;
// Never unref'd: a probe run by the contract command is all that keeps that process alive between two steps.
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

/** The variables a probe's process inherits: where programs are, the locale, the temporary folder. Never a key, a token or a CLI's own home. */
const ENV_KEPT = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'COMSPEC', 'SystemDrive', 'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TMPDIR', 'TEMP', 'TMP', 'USER', 'LOGNAME', 'USERNAME', 'SHELL'];

/**
 * A throwaway home for one probe: `{ dir, env, cleanup }`. Every folder a CLI keeps state in points inside it (HOME,
 * USERPROFILE, APPDATA, LOCALAPPDATA, the XDG folders, CODEX_HOME), so the owner's configuration, accounts and
 * sessions are neither read nor written.
 */
export function probeHome({ env = process.env, tmpRoot = os.tmpdir(), platform = process.platform, fs = { mkdirSync, mkdtempSync, rmSync } } = {}) {
  void platform; // the folders are this computer's, whatever platform a test says the CLI is for
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'synabun-cli-probe-'));
  const at = (...parts) => path.join(dir, ...parts);
  const next = {};
  for (const key of ENV_KEPT) if (typeof env[key] === 'string') next[key] = env[key];
  Object.assign(next, {
    HOME: dir, USERPROFILE: dir, APPDATA: at('AppData', 'Roaming'), LOCALAPPDATA: at('AppData', 'Local'),
    XDG_CONFIG_HOME: at('config'), XDG_DATA_HOME: at('data'), XDG_CACHE_HOME: at('cache'), XDG_STATE_HOME: at('state'),
    CODEX_HOME: at('codex'), NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb',
  });
  for (const key of ['APPDATA', 'LOCALAPPDATA', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'CODEX_HOME']) {
    try { fs.mkdirSync(next[key], { recursive: true }); } catch { /* the CLI makes its own */ }
  }
  return {
    dir,
    env: next,
    async cleanup() {
      // A program that just ended may still hold a file for a moment (Windows: EBUSY / EPERM).
      for (let attempt = 0; attempt < 5; attempt++) {
        try { fs.rmSync(dir, { recursive: true, force: true }); return true; } catch { await pause(200 * (attempt + 1)); }
      }
      return false;
    },
  };
}

/** What a CLI printed, fit for a message: no colours, no serve password, the throwaway home named as such, bounded. */
export function cleanProbeText(text, { home = null, max = 600 } = {}) {
  let out = redactServeOutput(stripVTControlCharacters(String(text || '')));
  if (home) out = out.split(home).join('<probe home>');
  out = out.split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !/could not create PATH aliases/i.test(line)).join(' · ');
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

/** End a process and what it started: its group on POSIX (it was started `detached`), its tree on Windows. */
function endTree(child, { platform, spawnImpl }) {
  if (!child?.pid || child.exitCode != null || child.signalCode) return;
  if (platform === 'win32') {
    try { spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on?.('error', () => {}); } catch { /* gone */ }
    return;
  }
  try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch { /* gone */ } }
  const timer = setTimeout(() => {
    if (child.exitCode != null || child.signalCode) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  }, 1500);
  timer.unref?.();
}

// Every process a probe started that has not ended yet: what killProbeChildrenNow ends when the server itself ends
// in the middle of a check (a probe lasts a second or two; nothing of it may outlive SynaBun).
const LIVE = new Set();

function start(spec, args, { env, cwd, platform, spawnImpl, stdin = 'ignore' }) {
  const launch = spawnArgsFor(spec, args, { env });
  const child = spawnImpl(launch.command, launch.args, {
    ...launch.options, env, cwd, stdio: [stdin, 'pipe', 'pipe'], shell: false, windowsHide: true,
    // A group of its own on POSIX, so the whole of it is ended (endTree).
    ...(platform === 'win32' ? {} : { detached: true }),
  });
  if (child?.pid) {
    const entry = { child, platform };
    LIVE.add(entry);
    const gone = () => LIVE.delete(entry);
    child.once?.('exit', gone);
    child.once?.('close', gone);
    child.once?.('error', gone);
  }
  return child;
}

/**
 * End, at once and without waiting, whatever a probe still has running: for the exit handler of the process that
 * runs the probes. Synchronous. Returns how many were signalled.
 */
export function killProbeChildrenNow({ kill = (pid, signal) => process.kill(pid, signal), spawnSyncImpl = nodeSpawnSync } = {}) {
  let count = 0;
  for (const { child, platform } of [...LIVE]) {
    if (!child?.pid || child.exitCode != null || child.signalCode) continue;
    count += 1;
    if (platform === 'win32') {
      try { spawnSyncImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 }); } catch { /* gone */ }
      continue;
    }
    try { kill(-child.pid, 'SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch { /* gone */ } }
  }
  LIVE.clear();
  return count;
}

/** Run a CLI to its end: `{ code, signal, stdout, stderr, spawnError, timedOut }`. Never rejects. */
function runToEnd(spec, args, { env, cwd, platform, spawnImpl, timeoutMs }) {
  return new Promise((resolve) => {
    let child;
    try { child = start(spec, args, { env, cwd, platform, spawnImpl }); } catch (error) { resolve({ code: null, signal: null, stdout: '', stderr: '', spawnError: error, timedOut: false }); return; }
    let stdout = ''; let stderr = ''; let done = false; let timedOut = false;
    const finish = (code, signal, spawnError = null) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, signal, stdout, stderr, spawnError, timedOut }); };
    const timer = setTimeout(() => { timedOut = true; endTree(child, { platform, spawnImpl }); setTimeout(() => finish(null, 'SIGTERM'), 2000).unref?.(); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (chunk) => { if (stdout.length < OUTPUT_CAP) stdout += chunk; });
    child.stderr?.on('data', (chunk) => { if (stderr.length < OUTPUT_CAP) stderr += chunk; });
    child.on('error', (error) => finish(null, null, error));
    child.on('close', (code, signal) => finish(code, signal));
  });
}

/** A failure to start that says something about this computer at this moment, not about the CLI. */
function startFailureIsTransient(error) {
  return ['EBUSY', 'EPERM', 'EACCES', 'ETXTBSY', 'EMFILE', 'ENFILE', 'EAGAIN', 'ENOENT'].includes(error?.code);
}

function freePort({ netImpl = net } = {}) {
  return new Promise((resolve, reject) => {
    const server = netImpl.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
  });
}

function result({ steps, version = null, warnings = [], capabilities = {}, extra = {} }) {
  // A step that could not run says nothing about the CLI: it is never the failure.
  const failed = steps.find((step) => step.ok === false && !step.optional && !step.inconclusive);
  const unsure = steps.find((step) => step.inconclusive);
  const inconclusive = !!unsure;
  return {
    ok: !failed && !inconclusive,
    inconclusive: !failed && inconclusive,
    version,
    steps,
    error: failed ? `${failed.label}: ${failed.detail || 'failed'}` : (unsure ? `${unsure.label}: ${unsure.detail || 'could not run'}` : null),
    warnings,
    capabilities,
    ...extra,
  };
}

async function timed(steps, name, label, run) {
  const started = Date.now();
  let outcome;
  try { outcome = await run(); } catch (error) { outcome = { ok: false, detail: String(error?.message || error) }; }
  const step = { name, label, ok: outcome.ok, ms: Date.now() - started, ...(outcome.detail ? { detail: outcome.detail } : {}), ...(outcome.optional ? { optional: true } : {}), ...(outcome.inconclusive ? { inconclusive: true } : {}) };
  steps.push(step);
  return { ...outcome, step };
}

async function versionStep(steps, spec, label, options) {
  return timed(steps, 'version', `${label} --version`, async () => {
    const run = await runToEnd(spec, ['--version'], options);
    if (run.spawnError) return { ok: false, inconclusive: startFailureIsTransient(run.spawnError), detail: `could not be started (${run.spawnError.code || run.spawnError.message})` };
    if (run.timedOut) return { ok: false, detail: `gave no answer in ${Math.round(options.timeoutMs / 1000)} s` };
    const version = parseCliVersion(`${run.stdout}\n${run.stderr}`);
    const said = cleanProbeText(run.stderr || run.stdout, { home: options.home });
    if (run.code !== 0 || !version) return { ok: false, detail: `exited with code ${run.code}${said ? `: ${said}` : ''}` };
    return { ok: true, version, raw: String(run.stdout || run.stderr).trim().split(/\r?\n/)[0] };
  });
}

// ── Codex ───────────────────────────────────────────────────────────────────

/** The variable a worker's terminal token arrives in (lib/terminal-tokens.js TERMINAL_TOKEN_ENV; named here so a probe loads nothing else). */
const TOKEN_ENV = 'SYNABUN_TERMINAL_TOKEN';
const PROBE_RUN_ID = 'cli-compat-probe';

/**
 * The config of a dispatched worker's app-server, in the shape lib/native-loop-providers.js builds it: SynaBun's MCP
 * server with the run's pins, the token variable's name and a task's tool timeout (codexWorkerMcpServers, the same
 * function), a second MCP server switched off, an extended context window, and on Windows the sandbox it runs in.
 */
export function codexWorkerProbeConfig({ platform = process.platform } = {}) {
  return {
    ...(platform === 'win32' ? { windows: { sandbox: 'unelevated' } } : {}),
    mcp_servers: codexWorkerMcpServers({
      pins: { SYNABUN_TERMINAL_SESSION: PROBE_RUN_ID, SYNABUN_RUN_MODE: 'task', SYNABUN_PROJECT: 'global', SYNABUN_TOOLS: 'memory', SYNABUN_TOOL_CATALOG_MODE: 'deferred' },
      tokenEnv: TOKEN_ENV, task: true,
    }),
    'mcp_servers.probe.enabled': false,
    model_context_window: 400000,
  };
}

/**
 * Every -c key SynaBun passes to Codex anywhere, with a value of the right type, and who needs it:
 * `required` keys are passed by every start of that kind, so a Codex that refuses one cannot be used for it; the rest
 * ride on an option (a hook, an effort, an API-key account) and a refusal is a warning and a capability turned off.
 * Keep in step with the spawn sites: server.js startChild (side panel, Assistant brain), assistant-inventory.js
 * codexAssistantFlags, codex-worker-app-server.js, the Codex SDK's exec, codex-accounts.js,
 * assistant-route-gate-codex.js, session-title-generator.js.
 */
export const CODEX_CONFIG_KEYS = Object.freeze([
  // The whole table, as the Assistant passes it: first, because Codex lets it replace every earlier mcp_servers.* key.
  { key: 'mcp_servers', value: '{"probe"={enabled=false}}', required: false, used: 'the Assistant brain with some MCP servers switched off' },
  { key: 'mcp_servers.SynaBun.env.SYNABUN_TERMINAL_SESSION', value: '"probe"', required: true, used: 'workers, the side panel, the Assistant brain' },
  { key: 'mcp_servers.SynaBun.env_vars', value: `["${TOKEN_ENV}"]`, required: true, used: 'workers, the side panel' },
  { key: 'mcp_servers.SynaBun.tool_timeout_sec', value: '180', required: true, used: 'workers, the Assistant brain' },
  { key: 'mcp_servers.probe.enabled', value: 'false', required: false, used: 'a run with some MCP servers switched off' },
  { key: 'agents.enabled', value: 'false', required: true, used: 'the Assistant brain' },
  { key: 'features.multi_agent', value: 'false', required: true, used: 'the Assistant brain' },
  { key: 'features.multi_agent_v2', value: 'false', required: true, used: 'the Assistant brain' },
  // Left out only when the owner's `inventory` selects a connected app, a plugin or a built-in skill.
  { key: 'features.apps', value: 'false', required: true, used: 'the Assistant brain' },
  { key: 'features.plugins', value: 'false', required: true, used: 'the Assistant brain' },
  { key: 'skills.bundled.enabled', value: 'false', required: true, used: 'the Assistant brain' },
  { key: 'web_search', value: '"disabled"', required: false, used: 'the Assistant brain, task runs' },
  { key: 'model_context_window', value: '400000', required: false, used: 'extended-context models' },
  { key: 'model_reasoning_effort', value: '"high"', required: false, used: 'loops, session titles, terminal tabs' },
  { key: 'approval_policy', value: '"never"', required: false, used: 'loops and schedules' },
  { key: 'sandbox_workspace_write.network_access', value: 'false', required: false, used: 'loops and schedules' },
  { key: 'cli_auth_credentials_store', value: '"ephemeral"', required: false, used: 'API-key accounts' },
  { key: 'features.hooks', value: 'true', required: false, used: 'the browser policy and route gate hooks' },
  { key: 'hooks.PreToolUse', value: '[{matcher="Bash",hooks=[{type="command",command="true"}]}]', required: false, used: 'the browser policy and route gate hooks' },
  { key: 'hooks.state', value: '{"probe"={trusted_hash="sha256:0"}}', required: false, used: 'the browser policy and route gate hooks' },
  { key: 'windows.sandbox', value: '"unelevated"', required: false, windowsRequired: true, used: 'every start on Windows' },
]);

/**
 * The flags SynaBun passes, each asked of the CLI's own parser (`<args> --help` exits 0 when the parser takes them):
 * a flag that is hidden from --help is still found, and nothing runs. Session titles read the answers
 * (`flag.<name>` in `capabilities`) and leave out a flag that is not taken (session-title-generator.js codexTitleArgs).
 */
export const CODEX_FLAGS = Object.freeze([
  { name: 'exec.--experimental-json', args: ['exec', '--experimental-json'], used: 'loops and schedules (the Codex SDK), session titles when --json is not taken' },
  { name: 'exec.--skip-git-repo-check', args: ['exec', '--skip-git-repo-check'], used: 'loops, session titles, links' },
  { name: 'exec.--sandbox', args: ['exec', '--sandbox', 'read-only'], used: 'loops, session titles' },
  { name: 'exec.--json', args: ['exec', '--json'], used: 'session titles' },
  { name: 'exec.--ephemeral', args: ['exec', '--ephemeral'], used: 'session titles' },
  { name: 'exec.--ignore-rules', args: ['exec', '--ignore-rules'], used: 'session titles' },
  { name: 'exec.--color', args: ['exec', '--color', 'never'], used: 'session titles' },
  { name: 'exec.--output-schema', args: ['exec', '--output-schema', 'schema.json'], used: 'loops with a result schema' },
  { name: 'exec.--add-dir', args: ['exec', '--add-dir', '.'], used: 'loops and schedules' },
  { name: 'app-server.generate-json-schema', args: ['app-server', 'generate-json-schema'], used: 'the Codex panel\'s settings' },
  { name: 'features.list', args: ['features', 'list'], used: 'the Codex panel\'s settings' },
]);

const unknownKeyOf = (text) => (/unknown configuration field [`'"]([^`'"]+)[`'"]/i.exec(String(text || '')) || [])[1] || null;

/**
 * Check one Codex: `{ ok, inconclusive, version, steps, error, warnings, capabilities }`.
 *   spec        the launch spec of the file (lib/cli-resolver.js launchSpecFor / launcher().spec)
 *   configArgs  what the account adds in front of the worker's own overrides (lib/codex-accounts.js codexAppServerArgs)
 */
export async function probeCodex({
  spec, platform = process.platform, env = process.env, tmpRoot = os.tmpdir(), spawnImpl = nodeSpawn,
  timeoutMs = 20_000, configArgs = [], workerConfig = codexWorkerProbeConfig({ platform }), nodePath = process.execPath,
  fs = { mkdirSync, mkdtempSync, rmSync, writeFileSync },
} = {}) {
  const steps = [];
  const warnings = [];
  const capabilities = {};
  let home;
  try { home = probeHome({ env, tmpRoot, platform, fs }); } catch (error) {
    return result({ steps: [{ name: 'home', label: 'A throwaway home for the check', ok: false, inconclusive: true, ms: 0, detail: `could not be made in ${tmpRoot} (${error?.code || error?.message || error})` }] });
  }
  const options = { env: home.env, cwd: home.dir, platform, spawnImpl, timeoutMs, home: home.dir };
  try {
    const version = await versionStep(steps, spec, 'codex', options);
    if (!version.ok) return result({ steps });

    // Codex checks every -c against its configuration before it starts anything, and the SynaBun server's own entry
    // must name a transport for its overrides to be valid: a stand-in that is never started (no thread is opened).
    const quoted = JSON.stringify(nodePath);
    fs.writeFileSync(path.join(home.env.CODEX_HOME, 'config.toml'), `[mcp_servers.SynaBun]\ncommand = ${quoted}\nargs = ["-e", ""]\n\n[mcp_servers.probe]\ncommand = ${quoted}\nargs = ["-e", ""]\n`);

    await timed(steps, 'config-keys', 'The configuration keys SynaBun passes (-c)', async () => {
      const all = CODEX_CONFIG_KEYS.flatMap((row) => ['-c', `${row.key}=${row.value}`]);
      const together = await runToEnd(spec, [...all, 'features', 'list'], options);
      if (together.spawnError) return { ok: false, inconclusive: startFailureIsTransient(together.spawnError), detail: `could not be started (${together.spawnError.code || together.spawnError.message})` };
      if (together.code === 0) { for (const row of CODEX_CONFIG_KEYS) capabilities[`config.${row.key}`] = true; return { ok: true }; }
      // One of them is refused: each is asked by itself, so the message names every key this Codex does not take.
      const refused = [];
      let asked = 0;
      for (const row of CODEX_CONFIG_KEYS) {
        const one = await runToEnd(spec, ['-c', `${row.key}=${row.value}`, 'features', 'list'], options);
        if (one.code === 0) { capabilities[`config.${row.key}`] = true; asked += 1; continue; }
        // `features list` itself is gone: nothing is learnt about the keys this way; the app-server step decides.
        if (!unknownKeyOf(one.stderr) && !/config|toml|field|key/i.test(one.stderr)) continue;
        asked += 1;
        capabilities[`config.${row.key}`] = false;
        refused.push({ ...row, said: cleanProbeText(one.stderr, { home: home.dir, max: 220 }) });
      }
      if (!asked) return { ok: true, optional: true, detail: `"codex features list" did not run (${cleanProbeText(together.stderr, { home: home.dir, max: 200 }) || `code ${together.code}`}): the keys are checked by the app-server step alone` };
      const blocking = refused.filter((row) => row.required || (row.windowsRequired && platform === 'win32'));
      for (const row of refused.filter((each) => !blocking.includes(each))) warnings.push(`This Codex refuses -c ${row.key} (used by ${row.used}): ${row.said}`);
      if (blocking.length) return { ok: false, detail: blocking.map((row) => `-c ${row.key} is refused (${row.said}); it is passed to ${row.used}`).join('; ') };
      return { ok: true };
    });
    if (steps.at(-1).ok === false) return result({ steps, version: version.version, warnings, capabilities });

    await timed(steps, 'worker-app-server', 'codex app-server with a worker\'s arguments, through initialize', () => new Promise((resolve) => {
      const args = codexWorkerArgs({ config: workerConfig, configArgs });
      let child;
      try { child = start(spec, args, { ...options, stdin: 'pipe' }); } catch (error) { resolve({ ok: false, inconclusive: startFailureIsTransient(error), detail: `could not be started (${error?.code || error?.message})` }); return; }
      let stdout = ''; let stderr = ''; let done = false;
      const finish = (outcome) => { if (done) return; done = true; clearTimeout(timer); endTree(child, { platform, spawnImpl }); resolve(outcome); };
      const timer = setTimeout(() => finish({ ok: false, detail: `gave no answer to initialize in ${Math.round(timeoutMs / 1000)} s${cleanProbeText(stderr, { home: home.dir }) ? `: ${cleanProbeText(stderr, { home: home.dir })}` : ''}` }), timeoutMs);
      timer.unref?.();
      child.on('error', (error) => finish({ ok: false, inconclusive: startFailureIsTransient(error), detail: `could not be started (${error?.code || error?.message})` }));
      child.stderr?.on('data', (chunk) => { if (stderr.length < OUTPUT_CAP) stderr += chunk; });
      child.stdout?.on('data', (chunk) => {
        if (stdout.length < OUTPUT_CAP) stdout += chunk;
        for (const line of stdout.split('\n')) {
          let message = null;
          try { message = JSON.parse(line); } catch { continue; }
          if (message?.id !== 1) continue;
          if (message.error) { finish({ ok: false, detail: `refused initialize: ${cleanProbeText(message.error.message || JSON.stringify(message.error), { home: home.dir })}` }); return; }
          if (message.result && typeof message.result === 'object') {
            try { child.stdin?.write(`${JSON.stringify({ method: 'initialized', params: {} })}\n`); } catch { /* it ends next */ }
            finish({ ok: true });
            return;
          }
        }
      });
      child.on('close', (code, signal) => {
        const said = cleanProbeText(stderr, { home: home.dir });
        const key = unknownKeyOf(stderr);
        finish({ ok: false, detail: `exited before it answered (code ${code}${signal ? `, ${signal}` : ''})${said ? `: ${said}` : ''}${key ? ` [the key SynaBun passes that it refuses: ${key}]` : ''}` });
      });
      child.stdin?.on('error', () => {});
      try { child.stdin?.write(`${JSON.stringify({ id: 1, method: 'initialize', params: { clientInfo: { ...CODEX_WORKER_INITIALIZE.clientInfo }, capabilities: { ...CODEX_WORKER_INITIALIZE.capabilities } } })}\n`); } catch { /* its exit says why */ }
    }));
    if (steps.at(-1).ok === false) return result({ steps, version: version.version, warnings, capabilities });

    // The flags: a warning each, never a failure (their callers fall back or say so themselves).
    await timed(steps, 'flags', 'The flags SynaBun passes', async () => {
      const missing = [];
      for (const flag of CODEX_FLAGS) {
        const run = await runToEnd(spec, [...flag.args, '--help'], options);
        const taken = !run.spawnError && run.code === 0;
        capabilities[`flag.${flag.name}`] = taken;
        if (!taken) { missing.push(flag.name); warnings.push(`This Codex does not take "codex ${flag.args.join(' ')}" (used by ${flag.used}).`); }
      }
      return { ok: true, optional: true, ...(missing.length ? { detail: `not taken: ${missing.join(', ')}` } : {}) };
    });
    return result({ steps, version: version.version, warnings, capabilities });
  } finally {
    await home.cleanup();
  }
}

// ── OpenCode ────────────────────────────────────────────────────────────────

async function getJson(fetchImpl, url, password, timeoutMs) {
  const res = await fetchImpl(url, {
    headers: { accept: 'application/json', authorization: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}` },
    signal: AbortSignal.timeout(timeoutMs),
  });
  const type = String(res.headers?.get?.('content-type') || '');
  let body = null;
  if (/json/i.test(type)) { try { body = await res.json(); } catch { body = null; } } else { try { await res.body?.cancel?.(); } catch { /* released */ } }
  return { status: res.status, json: /json/i.test(type), body };
}

/**
 * Check one OpenCode: `{ ok, inconclusive, version, steps, error, warnings, capabilities, api }`. `api` says which
 * API answered (`opencode2` under /api) and how long the provider list took to load after the serve said healthy.
 */
export async function probeOpencode({
  spec, platform = process.platform, env = process.env, tmpRoot = os.tmpdir(), spawnImpl = nodeSpawn, fetchImpl = globalThis.fetch,
  timeoutMs = 30_000, loadWaitMs = 15_000, netImpl = net, clientFactory = createOpencode2Client,
  fs = { mkdirSync, mkdtempSync, rmSync, writeFileSync },
} = {}) {
  const steps = [];
  const warnings = [];
  const capabilities = {};
  let home;
  try { home = probeHome({ env, tmpRoot, platform, fs }); } catch (error) {
    return result({ steps: [{ name: 'home', label: 'A throwaway home for the check', ok: false, inconclusive: true, ms: 0, detail: `could not be made in ${tmpRoot} (${error?.code || error?.message || error})` }] });
  }
  const options = { env: home.env, cwd: home.dir, platform, spawnImpl, timeoutMs: Math.min(timeoutMs, 20_000), home: home.dir };
  let child = null;
  try {
    const version = await versionStep(steps, spec, 'opencode', options);
    if (!version.ok) return result({ steps });
    const support = opencodeSupportFor(version.raw || version.version, { platform });
    if (!support.supported) {
      steps.push({ name: 'supported', label: 'A version SynaBun drives', ok: false, ms: 0, detail: support.reason });
      return result({ steps, version: version.version });
    }
    if (support.warning) warnings.push(support.warning);

    let port;
    try { port = await freePort({ netImpl }); } catch (error) {
      steps.push({ name: 'port', label: 'A free port for the check', ok: false, inconclusive: true, ms: 0, detail: `none could be had (${error?.code || error?.message || error})` });
      return result({ steps, version: version.version, warnings });
    }
    const serve = serveSpecFor(port, { env: { ...home.env, OPENCODE_DISABLE_CLAUDE_CODE: '1' }, passwordFrom: 'stdout' });
    let password = null; let stdout = ''; let stderr = ''; let exited = null;
    const healthy = await timed(steps, 'serve', 'opencode serve, healthy on its own API', async () => {
      try { child = start(spec, serve.args, { ...options, env: serve.env }); } catch (error) { return { ok: false, inconclusive: startFailureIsTransient(error), detail: `could not be started (${error?.code || error?.message})` }; }
      const readPassword = servePasswordReader();
      let spawnError = null;
      child.on('error', (error) => { spawnError = error; exited = { code: null, signal: null }; });
      child.on('exit', (code, signal) => { exited = { code, signal }; });
      child.stdout?.on('data', (chunk) => { password = readPassword(chunk) || password; if (stdout.length < OUTPUT_CAP) stdout += chunk; });
      child.stderr?.on('data', (chunk) => { if (stderr.length < OUTPUT_CAP) stderr += chunk; });
      const deadline = Date.now() + timeoutMs;
      let last = null;
      while (Date.now() < deadline) {
        if (exited) {
          if (spawnError) return { ok: false, inconclusive: startFailureIsTransient(spawnError), detail: `could not be started (${spawnError.code || spawnError.message})` };
          const said = cleanProbeText(`${stderr}\n${stdout}`, { home: home.dir });
          return { ok: false, detail: `exited before it answered (code ${exited.code}${exited.signal ? `, ${exited.signal}` : ''})${said ? `: ${said}` : ''}` };
        }
        if (password) {
          last = await checkOpencodeServer({ port, password, fetchImpl, timeoutMs: 2000 });
          if (last.ok) return { ok: true, serveVersion: last.version };
          // Something answers, and not as OpenCode 2's API: waiting changes nothing.
          if (['unsupported', 'html', 'error'].includes(last.state)) return { ok: false, detail: last.error || `answered as ${last.state}` };
        }
        await pause(150);
      }
      return { ok: false, detail: password ? `did not answer /api/info in ${Math.round(timeoutMs / 1000)} s (${last?.error || 'no answer'})` : `printed no password in ${Math.round(timeoutMs / 1000)} s (SynaBun reads "server password …" from its output)${cleanProbeText(`${stderr}\n${stdout}`, { home: home.dir }) ? `: ${cleanProbeText(`${stderr}\n${stdout}`, { home: home.dir })}` : ''}` };
    });
    if (!healthy.ok) return result({ steps, version: version.version, warnings });

    const base = `http://127.0.0.1:${port}`;
    const client = clientFactory({ baseUrl: base, password, version: healthy.serveVersion || version.version, fetchImpl });
    const api = { kind: 'opencode2', base: '/api', loadMs: null };
    // A serve that ended while it was read (a crash at its first request): said with the failed read. Its exit,
    // when that is why a read failed, is known a moment after the read.
    const endedNote = async () => {
      if (!exited) await pause(150);
      if (!exited) return '';
      const said = cleanProbeText(stderr, { home: home.dir, max: 200 });
      return `; the serve ended (code ${exited.code}${exited.signal ? `, ${exited.signal}` : ''})${said ? `: ${said}` : ''}`;
    };
    const listed = await timed(steps, 'providers', 'The provider and model lists, as SynaBun reads them', async () => {
      const startedAt = Date.now();
      // A serve that ends while it is read (a crash at its first request) is a failed read, said as what it is.
      const read = async () => { try { return await client.provider.list({}); } catch (error) { return { error: String(error?.message || error) }; } };
      let answer = await read();
      if (answer?.error || !isProviderCatalog(answer?.data)) {
        const status = Number(answer?.response?.status) || 0;
        const said = typeof answer?.error === 'string' ? answer.error : (answer?.error?.message || answer?.error?._tag || '');
        return { ok: false, detail: `GET /api/provider and /api/model did not give a list SynaBun can read${status ? ` (HTTP ${status})` : ''}${said ? `: ${cleanProbeText(said, { home: home.dir, max: 200 })}` : ''}${await endedNote()}` };
      }
      // A serve says healthy before its lists are loaded: wait for them as the server does, and say how long it took.
      while (!providerCatalogLoaded(answer.data) && Date.now() - startedAt < loadWaitMs && !exited) {
        await pause(200);
        const next = await read();
        if (!next?.error && isProviderCatalog(next?.data)) answer = next;
      }
      if (providerCatalogLoaded(answer.data)) api.loadMs = Date.now() - startedAt;
      else warnings.push(`This OpenCode listed no provider and no integration in ${Math.round(loadWaitMs / 1000)} s of its start in an empty home (SynaBun waits for the list in the same way, then keeps the last one it had).`);
      capabilities['providers.loaded'] = providerCatalogLoaded(answer.data);
      return { ok: true };
    });
    if (!listed.ok) return result({ steps, version: version.version, warnings, capabilities, extra: { api } });

    await timed(steps, 'routes', 'The routes behind those lists', async () => {
      const wrong = [];
      const shapes = {
        '/api/provider': (body) => Array.isArray(body?.data),
        '/api/model': (body) => Array.isArray(body?.data),
        '/api/model/default': (body) => body && typeof body === 'object' && 'data' in body,
        '/api/integration': (body) => Array.isArray(body?.data),
      };
      for (const [route, shaped] of Object.entries(shapes)) {
        let got;
        try { got = await getJson(fetchImpl, `${base}${route}`, password, 8000); } catch (error) { wrong.push(`${route} did not answer (${error?.message || error})`); continue; }
        if (got.status !== 200 || !got.json || !shaped(got.body)) wrong.push(`${route} answered ${got.status}${got.json ? ' with another shape than { data }' : ' without JSON'}`);
      }
      // What a restart after an update asks first (lib/opencode-turn-release.js): without it a serve is never replaced while SynaBun runs.
      try {
        const active = await getJson(fetchImpl, `${base}/api/session/active`, password, 8000);
        capabilities['session.active'] = active.status === 200 && !!active.body?.data && typeof active.body.data === 'object' && !Array.isArray(active.body.data);
      } catch { capabilities['session.active'] = false; }
      if (!capabilities['session.active']) warnings.push('This OpenCode does not answer GET /api/session/active as SynaBun reads it: a running serve is then not replaced after an update until SynaBun restarts.');
      return wrong.length ? { ok: false, detail: `${wrong.join('; ')}${await endedNote()}` } : { ok: true };
    });
    if (steps.at(-1).ok === false) return result({ steps, version: version.version, warnings, capabilities, extra: { api } });

    await timed(steps, 'events', 'The event stream', async () => {
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 8000);
      try {
        const opened = await client.global.event({ signal: abort.signal });
        capabilities['events.stream'] = !!opened?.stream;
        return opened?.stream ? { ok: true } : { ok: false, detail: 'GET /api/event gave no stream' };
      } catch (error) {
        return { ok: false, detail: cleanProbeText(error?.message || error, { home: home.dir, max: 200 }) };
      } finally { clearTimeout(timer); abort.abort(); try { client.dispose?.(); } catch { /* nothing held */ } }
    });
    return result({ steps, version: version.version, warnings, capabilities, extra: { api } });
  } finally {
    if (child) {
      endTree(child, { platform, spawnImpl });
      for (let waited = 0; waited < 3000 && child.exitCode == null && !child.signalCode; waited += 100) await pause(100);
    }
    await home.cleanup();
  }
}

/** The probe of each CLI this mechanism knows. Claude Code joins by one more entry here and in the monitor's tools. */
export const CLI_PROBES = Object.freeze({ codex: probeCodex, opencode: probeOpencode });
