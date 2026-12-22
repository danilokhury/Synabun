// ═══════════════════════════════════════════
// SynaBun — Assistant chat summary: one question to a small model, on each provider
// ═══════════════════════════════════════════
//
// The summary's writer is a call of its own beside the chat: a system prompt and one text in, one text out, on the
// chat's own provider and account. On every provider it has no tools, no MCP servers, no project folder and no
// saved conversation, so it cannot act on what a chat's messages say, and the chat's own session never sees it.
//
//   Claude Code   the isolated one-shot of assistant-user-writer.js (createOneShot), thinking off
//   Codex         an app-server of the account: an isolated ephemeral thread, read-only, no environment
//   OpenCode      its stateless generator; where the model refuses that, a temporary session that denies every tool
//   Antigravity   `agy acp` in a throwaway SynaBun home whose hook refuses every tool
//
// write() → { text, model, tokens|null, costUsd|null, error?, notStarted? }. It never throws. `tokens` null: the
// provider said nothing about them (the caller books an estimate). `notStarted`: no model was asked.

import { mkdirSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { antigravityUsageTokens, codexUsageTokens, openCodeTokens, totalTokens } from './assistant-usage.js';
import { createAcpConnection } from './antigravity/acp-connection.js';
import { splitAntigravityModel } from './antigravity/catalog.js';
import { antigravityHomeSettings, policyHookCommand, prepareAntigravityHome, userAntigravitySettings } from './antigravity/home.js';

const refused = (error) => ({ text: '', model: null, tokens: null, costUsd: null, error, notStarted: true });
const counted = (tokens) => (tokens && totalTokens(tokens) > 0 ? tokens : null);

/** A signal that fires when `signal` does or after `ms`; `done()` ends the wait. */
function deadline(signal, ms) {
  const controller = new AbortController();
  const stop = () => controller.abort(signal?.reason || new Error('stopped'));
  const timer = setTimeout(() => controller.abort(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms);
  timer.unref?.();
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  return { signal: controller.signal, done() { clearTimeout(timer); signal?.removeEventListener('abort', stop); } };
}
const untilAborted = (promise, signal) => new Promise((resolve, reject) => {
  const stop = () => reject(signal.reason instanceof Error ? signal.reason : new Error('stopped'));
  if (signal.aborted) { promise.catch?.(() => {}); stop(); return; }
  signal.addEventListener('abort', stop, { once: true });
  promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
});

/**
 * @param {object} deps
 * @param {string} deps.workDir   an empty folder of SynaBun's own: no project instructions are read there
 * @param {{ run: Function }} [deps.claude]   (accountId) => createOneShot(...)
 * @param {{ session: Function, refusal?: Function, servers?: Function }} [deps.codex]
 *        session(accountId, run, options): codexAppServerSession for the account; refusal(): why no Codex may start now;
 *        servers(accountId): the names of the account's MCP servers
 * @param {{ ready: Function, client: object }} [deps.opencode]
 * @param {{ launch: Function, childEnv: Function, policy: object, policyUrl: string, hookScript: string, userGemini?: string, connect?: Function }} [deps.antigravity]
 */
export function createSummaryWriter({ workDir, claude = null, codex = null, opencode = null, antigravity = null }) {
  const folder = () => { mkdirSync(workDir, { recursive: true, mode: 0o700 }); return workDir; };

  async function writeClaude({ accountId, model, system, prompt, signal, timeoutMs }) {
    folder();
    const shot = claude(accountId);
    if (!shot?.available?.()) return refused('Claude Code is not available');
    const answer = await shot.run({ system, prompt, model, signal, timeoutMs });
    return { text: answer.text || '', model: answer.model || model, tokens: counted(answer.tokens), costUsd: answer.costUsd ?? null, ...(answer.error ? { error: answer.error, notStarted: answer.error === 'not-signed-in' || answer.error === 'no-writer' } : {}) };
  }

  async function writeCodex({ accountId, model, system, prompt, signal, timeoutMs }) {
    const refusal = codex.refusal?.();
    if (refusal) return refused(String(refusal));
    let usage = null;
    let started = false;
    const off = {};
    for (const name of codex.servers?.(accountId) || []) if (!/[.=\x00-\x1f\x7f]/.test(name)) off[`mcp_servers.${name}.enabled`] = false;
    try {
      const text = await codex.session(accountId, async (rpc) => {
        const { thread } = await rpc.request('thread/start', {
          model, cwd: folder(), ephemeral: true, isolatedDynamicTools: true, environments: [], sandbox: 'read-only', approvalPolicy: 'never',
          baseInstructions: system, developerInstructions: '',
          config: { ...off, web_search: 'disabled', 'features.apps': false, 'features.plugins': false, 'agents.enabled': false, 'features.multi_agent': false, 'features.multi_agent_v2': false },
        }, { timeoutMs: 30_000 });
        let last = '';
        const ended = new Promise((resolve, reject) => rpc.onNotification(({ method, params }) => {
          if (params?.threadId && params.threadId !== thread.id) return;
          if (method === 'item/completed' && params?.item?.type === 'agentMessage') last = String(params.item.text || last);
          else if (method === 'thread/tokenUsage/updated') usage = params?.tokenUsage?.total || usage;
          else if (method === 'turn/completed') {
            if (params?.turn?.status === 'completed') resolve();
            else reject(new Error(params?.turn?.error?.message || `the turn ended as ${params?.turn?.status}`));
          }
        }));
        ended.catch(() => {});
        started = true;
        await rpc.request('turn/start', { threadId: thread.id, input: [{ type: 'text', text: prompt, text_elements: [] }], effort: 'low' }, { timeoutMs: 30_000 });
        await ended;
        return last;
      }, { signal, timeoutMs, clientName: 'synabun-chat-summary', clientTitle: 'SynaBun chat summary' });
      return { text, model, tokens: usage ? counted(codexUsageTokens(usage).tokens) : null, costUsd: null };
    } catch (error) {
      return { text: '', model, tokens: usage ? counted(codexUsageTokens(usage).tokens) : null, costUsd: null, error: String(error?.message || error).slice(0, 200), notStarted: !started };
    }
  }

  async function writeOpenCode({ model, system, prompt, signal, timeoutMs }) {
    const limit = deadline(signal, timeoutMs);
    const directory = folder();
    let session = null;
    let asked = false;
    try {
      if (!await untilAborted(Promise.resolve(opencode.ready()), limit.signal)) return refused('OpenCode is not available');
      const { client } = opencode;
      const generate = client.getClient?.()?.generate;
      if (typeof generate === 'function') {
        asked = true;
        const generated = await untilAborted(generate({ prompt: `${system}\n\n${prompt}`, model, directory, signal: limit.signal }), limit.signal).catch((error) => { if (limit.signal.aborted) throw error; return null; });
        const text = String(generated?.data?.text || '').trim();
        if (!generated?.error && text) return { text, model, tokens: null, costUsd: null };
        asked = false;
      }
      const created = await untilAborted(client.session.create({ directory, title: 'SynaBun chat summary', permission: [{ action: '*', resource: '*', effect: 'deny' }] }), limit.signal);
      session = created?.data?.id || null;
      if (!session) return refused('OpenCode made no session for the summary');
      asked = true;
      const answer = await untilAborted(client.session.prompt({ sessionID: session, directory, model, system, parts: [{ type: 'text', text: prompt }], signal: limit.signal }, { signal: limit.signal }), limit.signal);
      const info = answer?.data?.info || {};
      const text = (Array.isArray(answer?.data?.parts) ? answer.data.parts : []).filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n').trim();
      const failure = answer?.error || info.error;
      return { text, model, tokens: counted(openCodeTokens(info.tokens)), costUsd: Number.isFinite(info.cost) ? info.cost : null, ...(failure ? { error: String(failure.data?.message || failure.message || failure.name || 'OpenCode failed').slice(0, 200) } : {}) };
    } catch (error) {
      return { text: '', model, tokens: null, costUsd: null, error: String(error?.message || error).slice(0, 200), notStarted: !asked };
    } finally {
      limit.done();
      if (session) {
        if (limit.signal.aborted) await Promise.resolve(opencode.client.session.abort?.({ sessionID: session, directory })).catch(() => {});
        await Promise.resolve(opencode.client.session.delete({ sessionID: session, directory })).catch(() => {});
      }
    }
  }

  async function writeAntigravity({ model, system, prompt, signal, timeoutMs }) {
    const launch = antigravity.launch();
    if (!launch?.command) return refused('Antigravity is not installed');
    const limit = deadline(signal, timeoutMs);
    const home = join(folder(), `agy-${randomUUID()}`);
    let connection = null;
    let registration = null;
    let asked = false;
    try {
      registration = antigravity.policy.register(() => ({ decision: 'deny', reason: 'No tools here: answer with the JSON object only.' }), { label: 'chat summary' });
      prepareAntigravityHome({ dir: home, mcpServers: {}, rules: false, skills: false, hookCommand: policyHookCommand({ script: antigravity.hookScript }), settings: antigravityHomeSettings({ userSettings: userAntigravitySettings(antigravity.userGemini) }), userGemini: antigravity.userGemini });
      let text = '';
      let sessionId = null;
      connection = (antigravity.connect || createAcpConnection)({
        command: launch.command, args: launch.args || [], acpArgs: ['--gemini-dir', home], cwd: home,
        env: { ...antigravity.childEnv(), SYNABUN_AGY_POLICY_URL: antigravity.policyUrl, SYNABUN_AGY_POLICY_TOKEN: registration.token },
        onUpdate: (params) => { if (params?.sessionId === sessionId && params.update?.sessionUpdate === 'agent_message_chunk' && params.update.content?.type === 'text') text += params.update.content.text; },
      });
      await untilAborted(connection.initialize(), limit.signal);
      const opened = await untilAborted(connection.request('session/new', { cwd: home, mcpServers: [], _meta: { antigravity: { systemPrompt: { append: system } } } }), limit.signal);
      sessionId = String(opened?.sessionId || '');
      const options = Array.isArray(opened?.configOptions) ? opened.configOptions : [];
      const option = (name) => options.find((row) => row?.category === name || row?.id === name);
      const values = (row) => (row?.options || []).flatMap((entry) => (Array.isArray(entry?.options) ? entry.options : [entry])).map((entry) => String(entry?.value));
      const wanted = splitAntigravityModel(model, values(option('model')));
      // The summary runs on the enabled model it names, or not at all: never on the session's default instead.
      if (!wanted.model || !values(option('model')).includes(wanted.model)) return refused(`Antigravity does not offer ${model}`);
      if (String(option('model').currentValue) !== wanted.model) await untilAborted(connection.request('session/set_config_option', { sessionId, configId: option('model').id, value: wanted.model }), limit.signal);
      const thought = option('thought_level');
      const level = ['minimal', 'low'].find((name) => values(thought).includes(name));
      if (level && String(thought.currentValue) !== level) await untilAborted(connection.request('session/set_config_option', { sessionId, configId: thought.id, value: level }), limit.signal);
      asked = true;
      const answer = await untilAborted(connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, { timeoutMs: 0 }), limit.signal);
      return { text: text.trim(), model, tokens: answer?.usage ? counted(antigravityUsageTokens(answer.usage).tokens) : null, costUsd: null };
    } catch (error) {
      return { text: '', model, tokens: null, costUsd: null, error: String(error?.message || error).slice(0, 200), notStarted: !asked };
    } finally {
      limit.done();
      registration?.dispose();
      try { await connection?.close(); } catch { /* gone */ }
      rmSync(home, { recursive: true, force: true });
    }
  }

  const writers = { 'claude-code': claude && writeClaude, codex: codex && writeCodex, opencode: opencode && writeOpenCode, antigravity: antigravity && writeAntigravity };
  return {
    async write(input) {
      const writer = writers[input.provider];
      if (!writer) return refused(`No summary writer for ${input.provider}`);
      if (input.signal?.aborted) return refused('stopped');
      try { return await writer(input); } catch (error) { return refused(String(error?.message || error).slice(0, 200)); }
    },
  };
}
