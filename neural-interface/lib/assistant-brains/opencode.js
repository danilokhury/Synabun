import { OPENCODE_BRAIN_TOOLS } from '../assistant-tools.js';
// ═══════════════════════════════════════════
// SynaBun — Assistant brain: OpenCode (isolated serve + SDK client)
// ═══════════════════════════════════════════
//
// One isolated `opencode serve` per assistant session (same helpers the
// OpenCode sidepanel uses). The persona is installed as a custom primary agent
// (`agents.assistant.system`) in the per-serve opencode.json so the model sees
// it as its system prompt; SSE events are translated to the unified envelope.

import { assistantOpenCodeEnv, filterOpenCodeInventory, openCodeSkillRules } from '../assistant-inventory.js';
import { chmodSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { normalizeOpenCodeModel } from '../native-loop-providers.js';
import { agentOf, mcpServersOf, opencodeConfigFilePath, readOpencodeConfigDocument, removeMcpServer, setAgent, setMcpServer, withPlugin, withoutPlugin } from '../opencode-config.js';
import { createOpenCodeEnvelopeTranslator, opencodeControlResponse, opencodeShellView } from '../assistant-envelope.js';
import { opencodePlanPermission, opencodeReadOnlyPermission, planDenyMessage, readOnlyDenyMessage } from '../assistant-plan-permissions.js';
import { planModeInstructions } from '../assistant-persona.js';
import { readShellOutputPage, SHELL_OUTPUT_GONE_TEXT } from '../opencode-shell-read.js';
import { waitForSynabunTools, synabunConfigured, synabunToolsTimeoutText, OPENCODE_MCP_READY_TIMEOUT_MS, OPENCODE_MCP_SETTLE_MS, OPENCODE_MCP_LIST_GRACE_MS } from '../opencode-mcp-ready.js';
export { synabunMcpState } from '../opencode-mcp-ready.js';

/** The MCP terminal pin of an assistant session's OpenCode brain. */
export function opencodeTermIdFor(sessionId) {
  return `assistant-oc-${String(sessionId).replace(/^assistant-/, '').slice(0, 24)}`;
}

/** Composer images ({ base64, mediaType }) → OpenCode file parts. */
export function opencodeImageParts(images = []) {
  const parts = [];
  (Array.isArray(images) ? images : []).forEach((image, index) => {
    const data = image?.base64 || image?.data || null;
    const mime = image?.mediaType || image?.media_type || image?.mime || 'image/png';
    if (!data || typeof data !== 'string') return;
    const ext = (mime.split('/')[1] || 'png').replace(/[^a-z0-9]/gi, '').slice(0, 5) || 'png';
    parts.push({ type: 'file', mime, filename: `image-${index + 1}.${ext}`, url: data.startsWith('data:') ? data : `data:${mime};base64,${data}` });
  });
  return parts;
}

/** The route-gate plugin (opencode2-route-gate/, a plugin folder OpenCode loads from `plugins`) as a file URL. */
export const OPENCODE_ROUTE_GATE_PLUGIN = pathToFileURL(resolve(dirname(fileURLToPath(import.meta.url)), 'opencode2-route-gate')).href;

/**
 * SynaBun's plan agent. OpenCode adds its own read-only reminder ("commands may
 * ONLY read/inspect… overrides ALL other instructions") to every turn of the
 * agent named `plan`, which no instruction of ours can outweigh; this agent has
 * the plan agent's permissions under another name: the edit family denied,
 * every command asked (the plan policy and the approval mode answer), questions allowed.
 */
export const OPENCODE_PLAN_AGENT = 'synabun-plan';

/**
 * Tools this brain's agents must never call. Code Mode's `execute` runs arbitrary code (a `fetch`
 * included) that no argument check can read, so the route gate refuses it before routing - and this
 * brain's SynaBun tools are direct (codemode: false), so the only thing `execute` can do here is earn
 * that refusal. Denied at the agent, the model is not offered it at all.
 */
export const OPENCODE_BRAIN_DENIED_TOOLS = Object.freeze(['execute']);

/** The brain's SynaBun MCP tool-call timeout (ms): as long as the Codex brain's tool_timeout_sec (server.js). */
export const OPENCODE_BRAIN_MCP_TIMEOUT_MS = 180_000;

// Compatibility exports for the brain's existing consumers and tests.
export const OPENCODE_BRAIN_MCP_READY_TIMEOUT_MS = OPENCODE_MCP_READY_TIMEOUT_MS;
export const OPENCODE_BRAIN_MCP_SETTLE_MS = OPENCODE_MCP_SETTLE_MS;
export const OPENCODE_BRAIN_MCP_LIST_GRACE_MS = OPENCODE_MCP_LIST_GRACE_MS;
export const assistantSynabunConfigured = synabunConfigured;
export { OPENCODE_BRAIN_TOOLS } from '../assistant-tools.js';

/**
 * Why the brain's serve would start with SynaBun behind Code Mode (`execute` only, which the route gate
 * refuses before routing, so agent_route would be unreachable), read back from the written config; null
 * when it is fine. No config file at all: the serve has no SynaBun server, the gate turns itself off.
 */
export function assistantConfigProblem(xdgRoot) {
  let doc;
  try { doc = readOpencodeConfigDocument(opencodeConfigFilePath(resolve(xdgRoot, 'opencode'))); } catch (err) { return `its OpenCode configuration could not be read (${err?.message || err})`; }
  if (!doc.exists) return null;
  if (doc.error) return 'its OpenCode configuration could not be read';
  const synabun = mcpServersOf(doc.config).SynaBun;
  if (synabun && synabun.codemode !== false) return 'SynaBun\'s tools could not be set up for direct use (OpenCode Code Mode stayed on)';
  return null;
}

/**
 * `routeGate` ({ url, session, token }) installs the route-gate plugin in this
 * isolated serve's opencode.json only (assistant brains; never the shared
 * sidepanel setup). Everything is written in OpenCode 2's schema.
 */
export function patchOpenCodeAssistantConfig(xdgRoot, { persona = '', role = 'assistant', inventory = null, cwd = null, customAgent = null, model = null, desktopGrant = null, routeGate = null, brainCredential = null } = {}) {
  const configPath = opencodeConfigFilePath(resolve(xdgRoot, 'opencode'));
  const doc = readOpencodeConfigDocument(configPath);
  if (!doc.exists || doc.error) return false;
  const config = doc.config;
  if (inventory) {
    filterOpenCodeInventory(config, inventory, cwd);
    for (const name of Object.keys(mcpServersOf(config))) {
      if (name !== 'SynaBun' && !inventory.servers.has(name)) removeMcpServer(config, name);
    }
  }
  const synabun = mcpServersOf(config).SynaBun;
  if (synabun) {
    const env = { ...(synabun.environment || {}), SYNABUN_ROLE: role, SYNABUN_COMPACT_TOOLS: 'opencode' };
    // Computer use: an unforgeable per-brain grant unlocks the `computer` group.
    if (desktopGrant) env.SYNABUN_DESKTOP_GRANT = desktopGrant;
    else delete env.SYNABUN_DESKTOP_GRANT;
    // The brain's launch credential (whatsapp_send_file, the Skills Service), for this serve's SynaBun MCP child only.
    // This file names the variable; the value is in the serve's own environment (ensureIsolatedServe), so
    // neither this file (it is in every backup of data/) nor OPENCODE_CONFIG_CONTENT ever holds it.
    if (brainCredential) env.SYNABUN_BRAIN_TOKEN = '{env:SYNABUN_BRAIN_TOKEN}';
    else delete env.SYNABUN_BRAIN_TOKEN;
    // OpenCode gives an MCP tool call 60 s unless the server says otherwise; agent_route may wait on the
    // user's route card and whatsapp_send_file on an upload (130 s): the Codex brain's 180 s here too.
    // OpenCode 2.1's MCP default is Code Mode: only `execute` reaches these tools. The route gate must
    // refuse arbitrary execute code until routed, so wrapping agent_route (and exempt memory tools) deadlocks
    // the brain. Expose this brain's SynaBun tools directly instead. The serve's OPENCODE_CONFIG_CONTENT
    // overlay carries this entry past project config too; other servers, workers and sidepanels keep their mode.
    setMcpServer(config, 'SynaBun', { ...synabun, codemode: false, environment: env, timeout: { ...(synabun.timeout || {}), execution: OPENCODE_BRAIN_MCP_TIMEOUT_MS } });
  }
  const rule = (action, effect, resource = '*') => ({ action, resource, effect });
  // An agent's rules with ours last, in place of any it had for the same tools (as OpenCode 1's
  // `permission.<tool>` replaced the user's value): every command asks whatever was allowed before, and the
  // list stays as it is when the config is patched again.
  const withOurRules = (agent, ours) => [...(agent.permissions || []).filter((own) => !ours.some((r) => r.action === own?.action)), ...ours];
  const withoutExecute = OPENCODE_BRAIN_DENIED_TOOLS.map((name) => rule(name, 'deny'));
  const scoped = (agent, rules) => withOurRules(agent, inventory ? [
    ...rules.filter(r => r.action !== 'subagent'), rule('subagent', 'deny'),
    ...openCodeSkillRules(config, agent, inventory.skills),
  ] : rules);
  const assistant = agentOf(config, 'assistant');
  setAgent(config, 'assistant', {
    ...assistant,
    mode: 'primary',
    description: 'SynaBun central assistant',
    ...(persona ? { system: persona } : {}),
    ...(model ? { model } : {}),
    permissions: scoped(assistant, withoutExecute),
  });
  // SynaBun's plan agent (desktop plan turns): no code changes, anything else as the approval mode says.
  const synabunPlan = agentOf(config, OPENCODE_PLAN_AGENT);
  setAgent(config, OPENCODE_PLAN_AGENT, {
    ...synabunPlan,
    mode: 'primary',
    hidden: true,
    description: 'SynaBun plan mode: explore, run commands and use every tool; no code changes',
    ...(persona ? { system: persona } : {}),
    ...(model ? { model } : {}),
    permissions: scoped(synabunPlan, [...withoutExecute, rule('edit', 'deny'), rule('shell', 'ask'), rule('question', 'allow'), rule('subagent', 'deny', 'general')]),
  });
  // OpenCode's own plan agent (a WhatsApp session's read-only brain) refuses only
  // edits and runs any command without asking: here every command asks, so the
  // read-only classifier decides on the whole line.
  const plan = agentOf(config, 'plan');
  setAgent(config, 'plan', { ...plan, permissions: scoped(plan, [rule('shell', 'ask')]) });
  if (inventory && customAgent && !['assistant', 'plan', OPENCODE_PLAN_AGENT].includes(customAgent)) {
    const custom = agentOf(config, customAgent);
    setAgent(config, customAgent, { ...custom, permissions: scoped(custom, withoutExecute) });
  }
  withoutPlugin(config, OPENCODE_ROUTE_GATE_PLUGIN);
  // `remote`: a WhatsApp session's serve — the plugin refuses a call it could not check (fail closed).
  if (routeGate?.url && routeGate?.session && routeGate?.token) {
    withPlugin(config, OPENCODE_ROUTE_GATE_PLUGIN, { url: routeGate.url, session: routeGate.session, token: routeGate.token, ...(routeGate.remote === true ? { remote: true } : {}) });
  }
  writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  // It carries this brain's grants (the desktop grant): readable by this user only.
  try { chmodSync(configPath, 0o600); } catch { /* a filesystem without modes */ }
  return true;
}


/** How many shell commands of its tool calls a brain remembers (a command still running is never forgotten for a newer one). */
export const OPENCODE_BRAIN_SHELLS_MAX = 200;

/** The assistant's OpenCode approval mode: 'auto' (auto-accept) or 'default'. */
export function opencodeApprovalMode(mode) {
  return mode === 'auto' || mode === 'acceptEdits' || mode === 'bypassPermissions' ? 'auto' : 'default';
}

/**
 * A plan turn's instructions (assistant-persona.js planModeInstructions): plan
 * mode blocks code changes only, and SynaBun shows its "Plan ready" card only
 * for a reply that proposes the plan in a <proposed_plan> block, the convention
 * of Codex's plan mode (the runtime's planTurnText). A question or a discussion
 * without the block gets no card.
 */
export const OPENCODE_PLAN_INSTRUCTIONS = planModeInstructions({ provider: 'opencode' });

/**
 * How an OpenCode ask is answered without the user: 'allow', 'deny', or null (a card).
 * `readOnly` (a WhatsApp session's brain): the read-only classifier answers
 * every ask. Plan mode refuses the edit family and file-writing MCP tools,
 * allows reads, and leaves the rest to the approval mode; outside plan,
 * auto-accept allows. Questions always need the user.
 */
export function opencodeAutoDecision(packet, { approvalMode, planMode, readOnly = false }) {
  if (packet?.request?.brain_native?.kind === 'question') return null;
  if (readOnly) return opencodeReadOnlyPermission(packet);
  if (planMode) return opencodePlanPermission(packet, { approvalMode });
  return approvalMode === 'auto' ? 'allow' : null;
}

/** Should this OpenCode ask be approved without the user? */
export function opencodeAutoAccepts(packet, modes) {
  return opencodeAutoDecision(packet, modes) === 'allow';
}

export function createOpenCodeBrain({ session, sink, deps = {}, persona = '' } = {}) {
  for (const key of ['ensureIsolatedServe', 'stopIsolatedServe', 'setupOpencodeSidepanelConfig']) {
    if (typeof deps[key] !== 'function') throw new Error(`OpenCode brain requires deps.${key}`);
  }
  const brain = session.brain || {};
  const termId = opencodeTermIdFor(session.id);
  const cwd = brain.cwd || deps.PACKAGE_ROOT || process.cwd();
  const pendingControls = new Map();
  let entry = null;
  let client = null;
  let unsubscribe = null;
  let translator = null;
  let sessionId = session.providerSessionId || null;
  let disposed = false;
  let turnActive = false;
  let personaInstalled = false;
  let keepAliveTimer = null;
  let costUsd = 0;
  let startPromise = null;
  let synabunExpected = false;
  let stops = 0;
  // After a "Stop anyway" (a command may still run): what OpenCode does for that command's end (a start the client
  // interrupts, its error) is no turn of the runtime's, and reaches nobody until the next turn of the user's.
  let muted = false;
  let waitingAbort = null;
  let interruptPrompt = null;
  let exited = false;
  const serveExitMessage = 'The isolated OpenCode server stopped during this turn. Send the message again to resume.';
  const serveExitError = () => Object.assign(new Error(serveExitMessage), { code: 'OPENCODE_SERVE_EXITED' });
  const serveExited = () => exited || entry?.proc?.exitCode != null || entry?.proc?.signalCode != null;
  const stopMayFail = () => {
    try { return !!(client && sessionId && client.getClient?.()?.stopNeedsKill?.(sessionId) === true); } catch { return false; }
  };
  function onServeExit() {
    if (disposed) return;
    exited = true;
    clearInterval(keepAliveTimer);
    waitingAbort?.abort();
    interruptPrompt?.();
    if (!turnActive && !pendingControls.size) return;
    turnActive = false;
    pendingControls.clear();
    emit({ type: 'error', message: serveExitMessage });
  }
  const mcpWait = {
    readyTimeoutMs: deps.mcpReadyTimeoutMs, settleMs: deps.mcpSettleMs,
    listGraceMs: deps.mcpListGraceMs, pollMs: deps.mcpPollMs,
  };
  // Plan mode runs SynaBun's plan agent (OPENCODE_PLAN_AGENT; OpenCode's own
  // `plan` agent, the persona riding as `system`, when the config patch failed).
  let approvalMode = opencodeApprovalMode(brain.permissionMode);
  let planMode = brain.planMode === true || brain.permissionMode === 'plan';
  // A remote (WhatsApp) session: OpenCode keeps its own permissions, so the brain
  // is read-only for good — OpenCode's plan agent on every turn, the read-only
  // classifier on every ask, never auto-accept (web fetch / search are refused
  // by the gate plugin).
  const remoteReadOnly = deps.remoteReadOnly === true;
  const planning = () => planMode || remoteReadOnly;
  // The turn running now is a plan turn proper (not a remote session's read-only
  // plan agent): it was asked for a <proposed_plan> block (OPENCODE_PLAN_INSTRUCTIONS).
  let turnPlanned = false;
  function applyModes(mode, plan) {
    if (mode === 'plan') planMode = true;
    else if (mode) approvalMode = opencodeApprovalMode(mode);
    if (typeof plan === 'boolean') planMode = plan;
  }

  // The shell commands of this brain's tool calls, as its event stream told them (shellId → the panel's view of
  // it, assistant-envelope.js opencodeShellView): what a panel is sent when it attaches, and the only commands
  // whose output this brain reads for it. Display data: nothing of it goes to the model, the transcript or a meter.
  const shells = new Map();
  function noteShell(shell) {
    if (!shell?.id) return;
    shells.delete(shell.id);
    shells.set(shell.id, shell);
    if (shells.size <= OPENCODE_BRAIN_SHELLS_MAX) return;
    for (const [id, known] of shells) {
      if (shells.size <= OPENCODE_BRAIN_SHELLS_MAX) break;
      if (known.status !== 'running') shells.delete(id);
    }
  }

  const emit = (packet) => {
    if (disposed) return;
    if (packet.type === 'assistant:shell') { noteShell(packet.shell); sink.send(packet); return; }
    if (muted) {
      // What OpenCode does for an abandoned command's end is no turn of anyone's: its model output goes nowhere. A
      // permission request or a question of it would wait where nobody sees it, so it is refused at once, and every
      // panel of the session says so (review 29cd51fe, finding 3).
      if (packet.type === 'control_request' && client) refuseMuted(packet);
      return;
    }
    const decision = packet.type === 'control_request' && client ? opencodeAutoDecision(packet, { approvalMode: remoteReadOnly ? 'default' : approvalMode, planMode: planning(), readOnly: remoteReadOnly }) : null;
    if (decision) {
      const body = opencodeControlResponse(packet, { behavior: decision });
      const tool = packet.request?.tool_name;
      if (decision === 'deny') sink.send({ type: 'stderr', text: `Plan mode: declined ${tool || 'permission'}${remoteReadOnly ? ' (read-only)' : ' (no code changes)'}` });
      Promise.resolve(client.permission.reply({ requestID: body.requestID, reply: body.reply, directory: cwd, ...(decision === 'deny' ? { message: remoteReadOnly ? readOnlyDenyMessage(tool) : planDenyMessage(tool, { host: 'opencode' }) } : {}) }))
        .catch((error) => { if (!serveExited()) emit({ type: 'error', message: `OpenCode auto-${decision === 'allow' ? 'accept' : 'decline'} failed: ${error?.message || error}` }); });
      return;
    }
    if (packet.type === 'control_request') pendingControls.set(packet.request_id, packet);
    if (packet.type === 'done' || packet.type === 'aborted') {
      turnActive = false;
      pendingControls.clear();
    }
    sink.send(packet);
  };
  sink.send({ type: 'engine', engine: 'opencode', brain: 'opencode' });

  /** A request asked after a "Stop anyway", before the user's next turn: refused, never left pending, and said. */
  function refuseMuted(packet) {
    const body = opencodeControlResponse(packet, { behavior: 'deny' });
    const tool = packet.request?.tool_name || (body.kind === 'question' ? 'a question' : 'a permission');
    sink.send({ type: 'stderr', text: `Declined ${tool}: OpenCode asked it after Stop anyway, while no turn of yours was running. Send a message to go on.` });
    if (!body.requestID) return;
    const call = body.kind === 'question'
      ? client.question.reject({ requestID: body.requestID, directory: cwd })
      : client.permission.reply({ requestID: body.requestID, reply: 'reject', directory: cwd, message: 'The user stopped this turn.' });
    Promise.resolve(call).catch((error) => { if (!serveExited()) sink.send({ type: 'error', message: `OpenCode decline failed: ${error?.message || error}` }); });
  }

  function bindTranslator() {
    translator = createOpenCodeEnvelopeTranslator({
      sessionId, emit, brain: { cwd, model: brain.model || null }, planTurn: () => turnPlanned,
      onUsageEvent: (type, event) => deps.onOpenCodeEvent?.(type, event),
      onTurnEnd: (info) => { turnActive = false; if (Number.isFinite(info?.costUsd)) costUsd = info.costUsd; },
    });
    if (unsubscribe) { try { unsubscribe(); } catch {} }
    const source = client?.onEvent ? client : client?.event;
    unsubscribe = source?.onEvent?.((envelope) => {
      if (!disposed && !serveExited()) translator.handle(envelope?.eventType || '', envelope?.event || {});
    }) || null;
    recallShells();
  }

  // A brain that comes back to a serve already running (a resumed conversation) learns the commands that serve
  // still knows for its session; what the stream says from now on is newer, so a command already noted stays.
  async function recallShells() {
    const asked = sessionId;
    if (!asked || typeof client?.extra?.shell?.list !== 'function') return;
    let listed = null;
    try { listed = await client.extra.shell.list({ sessionID: asked }); } catch { return; }
    if (disposed || asked !== sessionId) return;
    for (const item of Array.isArray(listed?.data) ? listed.data : []) {
      const shell = opencodeShellView(item);
      if (shell?.callID && !shells.has(shell.id)) emit({ type: 'assistant:shell', shell });
    }
  }

  /** The serve's MCP servers as an `mcp_status` event (the runtime reads whether SynaBun, and so agent_route, is reachable). */
  function sendMcpStatus(servers) { sink.send({ type: 'event', event: { type: 'system', subtype: 'mcp_status', servers } }); }
  async function reportMcpStatus() {
    try { const status = await client?.mcp?.status?.({ directory: cwd }); sendMcpStatus(status?.data || status || []); } catch {}
  }

  async function start() {
    if (disposed) throw new Error('OpenCode brain disposed');
    if (startPromise) return startPromise;
    startPromise = (async () => {
      const xdgRoot = deps.setupOpencodeSidepanelConfig(termId, brain.tools ?? OPENCODE_BRAIN_TOOLS, { cwd: brain.cwd, scopeExternal: false });
      // A brain whose config could not be patched would start with Code Mode on: SynaBun's tools only behind
      // `execute`, which the route gate refuses before routing, so agent_route is unreachable. Refuse to start.
      let patchError = null;
      try { personaInstalled = patchOpenCodeAssistantConfig(xdgRoot, { persona, inventory: deps.inventory, cwd, customAgent: brain.agent, model: null, desktopGrant: deps.desktopGrant || null, routeGate: deps.routeGate || null, brainCredential: deps.brainCredential || null }); } catch (err) { personaInstalled = false; patchError = err; }
      const unready = assistantConfigProblem(xdgRoot);
      if (unready || (deps.inventory && !personaInstalled)) {
        throw new Error(`OpenCode Assistant could not start: ${unready || 'the Assistant configuration could not be applied'}${patchError?.message ? ` (${patchError.message})` : ''}. Check Settings → OpenCode, or switch the Assistant to another provider.`);
      }
      // Its turns go out once SynaBun's tools are on the model's list (waitForSynabunTools).
      synabunExpected = assistantSynabunConfigured(xdgRoot);
      // An inherited OPENCODE_CONFIG_DIR would replace this isolated configuration (route-gate plugin,
      // the assistant and plan agents): the brain's serve never reads it.
      entry = await deps.ensureIsolatedServe(termId, { xdgRoot, keepAlive: true, tools: brain.tools ?? OPENCODE_BRAIN_TOOLS, brainCredential: deps.brainCredential || null, extraEnv: deps.inventory ? assistantOpenCodeEnv : { OPENCODE_CONFIG_DIR: null } });
      if (!entry?.client) throw new Error('OpenCode isolated serve failed to start');
      entry.proc?.once?.('exit', onServeExit);
      client = entry.client;
      await client.waitUntilConnected?.(20_000);
      if (!sessionId) {
        const created = await client.session.create({ directory: cwd, title: session.title || 'SynaBun Assistant' });
        sessionId = created?.data?.id || created?.id || null;
        if (!sessionId) throw new Error('OpenCode did not return a session id');
      }
      entry.sessions?.add?.(sessionId);
      deps.onOpenCodeRoot?.(sessionId);
      bindTranslator();
      keepAliveTimer = setInterval(() => { if (entry) entry.lastUsed = Date.now(); }, 60_000);
      keepAliveTimer.unref?.();
      await reportMcpStatus();
      if (serveExited()) throw new Error('The isolated OpenCode server stopped during startup');
      return true;
    })();
    return startPromise;
  }

  return {
    kind: 'opencode',
    needsRestart: serveExited,
    start,
    async sendUserTurn({ text, images = [], model = null, effort = null, permissionMode: mode = null, planMode: plan = null } = {}) {
      muted = false;
      const stop = stops;
      await start();
      if (disposed || stops !== stop) return false;
      if (serveExited()) throw serveExitError();
      applyModes(mode, plan);
      turnActive = true;
      translator?.noteTurnStart?.();
      // The runtime passes the effective model/effort on every turn (the record
      // may have changed since this brain started; routed turns override it).
      const parts = [{ type: 'text', text }, ...opencodeImageParts(images)];
      const request = {
        sessionID: sessionId, parts, model: normalizeOpenCodeModel(model || brain.model), directory: cwd,
      };
      if (effort) request.variant = String(effort);
      turnPlanned = planMode && !remoteReadOnly;
      if (turnPlanned && personaInstalled) {
        // SynaBun's plan agent carries the persona as its prompt; the turn carries what plan mode means.
        request.agent = OPENCODE_PLAN_AGENT;
        request.system = OPENCODE_PLAN_INSTRUCTIONS;
      } else if (planning()) {
        request.agent = 'plan';
        const system = [persona, turnPlanned ? OPENCODE_PLAN_INSTRUCTIONS : ''].filter(Boolean).join('\n\n');
        if (system) request.system = system;
      }
      else if (personaInstalled) {
        request.agent = brain.agent || 'assistant';
        if (request.agent !== 'assistant' && request.agent !== OPENCODE_PLAN_AGENT && persona) request.system = persona;
      }
      else { request.agent = brain.agent || 'build'; if (persona) request.system = persona; }
      if (entry) entry.lastUsed = Date.now();
      // SynaBun's tools on the model's list first (a fresh serve may still be connecting them); the route gate
      // follows what was seen. Stopped meanwhile (its `aborted` is out) or disposed: the turn never goes out.
      const controller = new AbortController();
      waitingAbort = controller;
      let ready;
      try {
        ready = await waitForSynabunTools(client, { ...mcpWait, directory: cwd, expected: synabunExpected,
          signal: controller.signal, stopped: () => disposed || stops !== stop,
          onStatus: sendMcpStatus,
          onTimeout: (ms) => sink.send({ type: 'event', event: { type: 'system', subtype: 'status', text: synabunToolsTimeoutText(ms, 'brain') } }),
        });
      } finally { if (waitingAbort === controller) waitingAbort = null; }
      if (disposed || stops !== stop) return false;
      if (serveExited()) throw serveExitError();
      if (!ready) { turnActive = false; return false; }
      // A process exit releases this send even if the client is still waiting for a response.
      const interrupted = new Promise((resolve) => {
        interruptPrompt = () => { controller.abort(); resolve(); };
      });
      try {
        const response = await Promise.race([client.session.promptAsync({ ...request, signal: controller.signal }), interrupted]);
        if (disposed || stops !== stop) return false;
        if (serveExited()) throw serveExitError();
        const status = Number(response?.status);
        if (Number.isFinite(status) && status >= 400) throw new Error(`OpenCode prompt failed (${status})`);
        return true;
      } catch (error) {
        if (disposed || stops !== stop) return false;
        turnActive = false;
        pendingControls.clear();
        throw serveExited() ? serveExitError() : error;
      } finally { interruptPrompt = null; }
    },
    /** Could a Stop fail now (a command in the background to end, lib/opencode2-client.js stopNeedsKill)? */
    stopMayFail: () => stopMayFail(),
    /**
     * Stop the turn. A Stop that has a command to end tears nothing down before OpenCode confirmed its end: when it
     * could not (lib/opencode2-client.js abortSession, review B3) the turn goes on, held for the command, and the
     * error (code SHELL_STOP_FAILED, `shells`) says which and why. `force` ("Stop anyway"): the turn ends whatever
     * the command does; → `{ abandoned }`, the commands that may still run.
     */
    async abort({ force = false } = {}) {
      const mayFail = !force && stopMayFail();
      if (!mayFail) { stops += 1; waitingAbort?.abort(); }
      if (serveExited()) return { abandoned: [] };
      let answer = null;
      try { if (client && sessionId) answer = await client.session.abort({ sessionID: sessionId, directory: cwd, ...(force ? { force: true } : {}) }); } catch (error) {
        if (error?.cause?.name === 'ShellStopFailed' && !serveExited()) {
          error.code = 'SHELL_STOP_FAILED';
          error.shells = Array.isArray(error.data?.shells) ? error.data.shells : [];
          throw error;
        }
      }
      if (mayFail) { stops += 1; waitingAbort?.abort(); }
      const abandoned = Array.isArray(answer?.data?.abandoned) ? answer.data.abandoned : [];
      if (!serveExited()) emit({ type: 'aborted' });
      if (force) muted = true;
      return { abandoned };
    },
    async setPermissionMode(mode, { planMode: plan = null } = {}) { applyModes(mode, plan); sink.send({ type: 'mode_changed', mode: approvalMode, planMode }); },
    respondControl(requestId, response) {
      if (serveExited()) return;
      const pending = pendingControls.get(String(requestId));
      if (!pending || !client) { sink.send({ type: 'error', message: `No pending OpenCode request ${requestId}` }); return; }
      pendingControls.delete(String(requestId));
      const body = opencodeControlResponse(pending, response);
      const call = body.kind === 'question'
        ? (body.reject ? client.question.reject({ requestID: body.requestID, directory: cwd }) : client.question.reply({ requestID: body.requestID, answers: body.answers, directory: cwd }))
        : client.permission.reply({ requestID: body.requestID, reply: body.reply, directory: cwd });
      Promise.resolve(call).catch((error) => { if (!serveExited()) emit({ type: 'error', message: `OpenCode reply failed: ${error?.message || error}` }); });
    },
    // OpenCode compacts the session on the model it runs on.
    async compact() {
      await start();
      turnPlanned = false;
      // A compact is the user's own request: what it says is theirs again, even right after a Stop anyway.
      muted = false;
      await client.session.compact({ sessionID: sessionId, directory: cwd });
    },
    async mcpStatus() { await reportMcpStatus(); },
    /** The shell commands of this brain's tool calls, oldest first (what a panel that attaches is shown). */
    shells: () => [...shells.values()],
    /**
     * A page of what one of those commands printed (stdout and stderr as written, in order), for the panel that
     * shows it: from the byte `cursor`, or the last `tail` bytes. Only a command this brain ran is read, on its
     * own serve. → { status, data: { output, cursor, size, from } } or { ok: false, status, error }. Never throws.
     */
    async shellOutput({ shellId, cursor, tail, limit } = {}) {
      const id = typeof shellId === 'string' ? shellId : '';
      if (!id || !shells.has(id)) return { ok: false, status: 404, error: 'That command is not one of this conversation.' };
      const api = client?.extra?.shell;
      if (disposed || serveExited() || typeof api?.output !== 'function') return { ok: false, status: 404, error: SHELL_OUTPUT_GONE_TEXT };
      try {
        return await readShellOutputPage(api, { shellID: id, directory: cwd, cursor, tail, limit });
      } catch (error) {
        const status = Number(error?.status);
        // OpenCode keeps a finished command's output for a while only (404); any other failure may pass.
        return { ok: false, status: status >= 400 && status < 600 ? status : 502, error: status === 404 ? SHELL_OUTPUT_GONE_TEXT : (error?.message || 'The output could not be read.') };
      }
    },
    async reconcileUsage(meter) {
      if (!client || !sessionId || !meter || serveExited()) return false;
      let failed = false;
      await meter.reconcile({
        children: async (id) => {
          try {
            const result = client.session.children
              ? await client.session.children({ sessionID: id, directory: cwd })
              : await client.session.list({ directory: cwd, roots: false, limit: 10000 });
            if (result?.error) throw result.error;
            const rows = Array.isArray(result) ? result : result?.data || [];
            return client.session.children ? rows : rows.filter((row) => row.parentID === id);
          } catch { failed = true; return []; }
        },
        messages: async (id) => {
          try {
            const result = await client.session.messages({ sessionID: id, directory: cwd });
            if (result?.error) throw result.error;
            return Array.isArray(result) ? result : result?.data || [];
          } catch { failed = true; return []; }
        },
      });
      return !failed;
    },
    // The session resumed is the conversation now: the usage meter's root follows it.
    async resume(id) {
      if (!id) return;
      // Another provider conversation (/resume): the commands of the one before are not this one's, neither to
      // list nor to read (review S3). The panels hear the new list; the commands its serve knows follow.
      if (id !== sessionId && shells.size) {
        shells.clear();
        if (!disposed) sink.send({ type: 'assistant:shells' });
      }
      sessionId = id;
      deps.onOpenCodeRoot?.(id);
      if (client) bindTranslator();
    },
    async listSessions() { await start(); const rows = await client.session.list({ directory: cwd }).catch(() => null); return Array.isArray(rows?.data) ? rows.data : []; },
    isBusy() { return turnActive || pendingControls.size > 0; },
    identity() { return { providerSessionId: sessionId, providerThreadId: null, accountId: null, model: brain.model || null, effort: null, cwd, costUsd, busy: turnActive, termId }; },
    termId,
    async dispose() {
      if (disposed) return;
      disposed = true;
      entry?.proc?.off?.('exit', onServeExit);
      waitingAbort?.abort();
      interruptPrompt?.();
      if (keepAliveTimer) clearInterval(keepAliveTimer);
      if (unsubscribe) { try { unsubscribe(); } catch {} }
      try { deps.stopIsolatedServe(termId); } catch {}
    },
  };
}
