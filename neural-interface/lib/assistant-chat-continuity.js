// ═══════════════════════════════════════════
// SynaBun — Assistant chat continuity: which provider session a chat's next turn runs in
// ═══════════════════════════════════════════
//
// The runtime asks here before it makes a brain: does the provider session go on, or does a new one start, and with
// what text. The rules are in assistant-chat-summary-core.js; this module knows the record, the files and the live
// state. What it keeps of a chat is `record.continuity`, the server's own and never sent to a page:
//   from         journal line the provider session (or its last compaction) started after
//   endedAt      when the last turn ended
//   upstream     the upstream provider an OpenCode session runs on
//   adopted      the session came from outside this chat (/resume): the journal does not hold what it knows
//   reset        why the last session was given up, { reason, from }, until the next one starts
//   continued    the start from a summary: { version, reason, from, to, at, line, told, images }
//   corrections  the revision of the owner's corrections this session was told

import { randomBytes } from 'node:crypto';
import { buildAssistantHandoff } from './assistant-continuity.js';
import { buildContinuation, continuationBudget, decideStart, isLongChat, LIMITS, redact, searchChat, upstreamProvider, WARM_WINDOW_MS } from './assistant-chat-summary-core.js';
import { createSummaryEngine } from './assistant-chat-summary-engine.js';
import { createSummaryStore } from './assistant-chat-summary-store.js';

const PROVIDER_WORK = new Set(['assistant', 'result']);
const HANDOFF_ENTRIES = 10_000;

/**
 * @param {object} deps
 * @param {(id: string) => string} deps.folderOf      the chat's folder
 * @param {(id: string) => string} deps.journalPath
 * @param {(id: string, limit: number) => object[]} deps.readTranscript
 * @param {(id: string) => object[]} deps.runsOf      the dispatcher's runs of a chat
 * @param {(live: object) => object} deps.stateOf     { cards, permissionMode, planMode, routeMode, mailbox } now
 * @param {(brain: object) => ({ id?: string, contextWindow?: number, vision?: boolean }|null)} deps.infoOf  the catalog's row
 * @param {(brain: object) => string} deps.historyTool  what agent_read is called for that provider's model
 * @param {object} deps.writer   assistant-chat-summary-writer.js, or null: no summary is ever written
 * @param {Function} deps.describe, deps.catalog, deps.book   see assistant-chat-summary-engine.js
 */
export function createChatContinuity({ folderOf, journalPath, readTranscript, runsOf, stateOf, infoOf = () => null, historyTool = () => 'agent_read', writer = null, describe, catalog, book, log = () => {}, now = Date.now, warmMs = WARM_WINDOW_MS, engine: engineOptions = {} }) {
  const store = createSummaryStore(folderOf);
  const engine = createSummaryEngine({ store, journalPath, writer, describe: (id) => (writer ? describe(id) : null), catalog, book, log, now, ...engineOptions });
  const stateFor = (record) => (record.continuity && typeof record.continuity === 'object' ? record.continuity : (record.continuity = {}));
  const upstreamOf = (brain) => (brain?.provider === 'opencode' ? upstreamProvider(brain.model || infoOf(brain)?.id) : null);
  const withModel = (record, model) => ({ ...record.brain, ...(model ? { model } : {}) });
  const hasSession = (record) => !!(record.providerSessionId || record.providerThreadId);
  /** Nobody writes summaries and none is there: nothing to read. */
  const without = (record) => !writer && !store.versions(record.id).length;

  /** The text a new session of this chat gets, by the summary there is; null without one that can be used. */
  function build(record, { view, summary, reason, model, carried }) {
    if (!summary) return null;
    const info = infoOf(withModel(record, model)) || {};
    return buildContinuation({
      summary, corrections: store.corrections(record.id).text, rows: view.rows, budget: continuationBudget(info.contextWindow), nonce: randomBytes(6).toString('hex'),
      reason, at: new Date(now()).toISOString(), runs: runsOf(record.id), state: stateOf(record.id), historyTool: historyTool(record.brain), carried, vision: info.vision ?? null, imageExists: (file) => store.hasImage(record.id, file),
    });
  }

  /**
   * Why the next turn needs a new provider session ('model_provider' | 'late'), or null: the one there is goes on.
   * `model`: the one the turn names. A chat without a session answers null: it gets a new one anyway.
   */
  async function renewal(record, { model = null, carried = new Set() } = {}) {
    if (!hasSession(record)) return null;
    const state = stateFor(record);
    const upstream = upstreamOf(withModel(record, model));
    if (upstream && state.upstream && upstream !== state.upstream) return 'model_provider';
    const warm = warmMs[record.brain.provider];
    // Read first, and cheap: a chat that was used a moment ago reads no file here.
    if (state.adopted || !Number.isFinite(warm) || (state.endedAt && now() - state.endedAt <= warm)) return null;
    if (without(record)) return null;
    try {
      const { view, summary } = await engine.current(record.id);
      const last = view.rows.findLast((row) => PROVIDER_WORK.has(row.role));
      const idleMs = now() - Math.max(Number(state.endedAt) || 0, Date.parse(last?.at) || 0);
      const long = isLongChat(view.rows, { from: Number(state.from) || 0 });
      const given = { hasSession: true, idleMs, warmMs: warm, long, usable: !!summary };
      if (decideStart({ ...given, fits: true }) !== 'summary') return null;
      return decideStart({ ...given, fits: build(record, { view, summary, reason: 'late', model, carried })?.fits === true }) === 'summary' ? 'late' : null;
    } catch (error) {
      log('chat-summary:error', `${record.id}: ${error?.message || error}; the session goes on`);
      return null;
    }
  }

  /**
   * The text a new provider session starts with (the slot after the persona): from the summary, else the excerpt of
   * buildAssistantHandoff. Marks the record; `announce()` then says it in the chat, once.
   */
  async function start(record, { model = null, carried = new Set() } = {}) {
    const state = stateFor(record);
    const reset = state.reset || { reason: 'switch', from: null };
    const brain = withModel(record, model);
    let current = { view: { rows: [], lines: 0 }, summary: null };
    let built = null;
    if (!without(record)) try {
      current = await engine.current(record.id);
      built = build(record, { ...current, reason: reset.reason, model, carried });
    } catch (error) { log('chat-summary:error', `${record.id}: ${error?.message || error}; the excerpt is used`); }
    const corrections = store.corrections(record.id);
    const before = state.continued;
    Object.assign(state, { from: current.view.lines, upstream: upstreamOf(brain), adopted: false, corrections: corrections.revision, continued: null });
    if (!built) {
      const handoff = buildAssistantHandoff(record, readTranscript(record.id, HANDOFF_ENTRIES), runsOf(record.id));
      return corrections.text.trim() && handoff ? `[SynaBun Summary] What the owner wrote about this chat, word for word; it wins over the excerpt below:\n${redact(corrections.text.trim())}\n\n${handoff}` : handoff;
    }
    state.continued = {
      version: current.summary.version, reason: reset.reason, from: reset.from, to: { provider: brain.provider, model: brain.model || null }, at: new Date(now()).toISOString(),
      line: current.view.lines, images: built.images,
      // A start that never got an answer is the same start: its line stands in the chat already.
      told: !!before?.told && !current.view.rows.some((row) => row.n > before.line && PROVIDER_WORK.has(row.role)),
    };
    return built.text;
  }

  return {
    engine, store, renewal, start,
    /** The provider session is given up (a switch, a late return): what the next start says about it. */
    reset(record, reason, from = null) {
      const state = stateFor(record);
      // Two switches without a message in between are one: it started at the first provider.
      state.reset = { reason, from: hasSession(record) || !state.reset ? from : state.reset.from };
      state.continued = state.continued?.told ? state.continued : null;
      if (reason !== 'late') engine.moved(record.id);
    },
    /** `synabun.continued`, once per start from a summary, else null. */
    announce(record) {
      const continued = stateFor(record).continued;
      if (!continued || continued.told) return null;
      continued.told = true;
      const { version, reason, from, to, at } = continued;
      return { type: 'synabun.continued', version, reason, from, to, at };
    },
    /** The recent images the start text says are attached: for the first prompt; `imagesSent` once it went. */
    images(record) { return (stateFor(record).continued?.images || []).map(({ file }) => store.readImage(record.id, file)).filter(Boolean); },
    imagesSent(record) { const { continued } = stateFor(record); if (continued) continued.images = []; },
    turnEnded(record) { stateFor(record).endedAt = now(); engine.turnEnded(record.id); },
    adopted(record) { Object.assign(stateFor(record), { adopted: true, continued: null, upstream: null }); },
    /** The provider compacted the session: its history is short again from here on. */
    compacted(record) { engine.current(record.id).then(({ view }) => { stateFor(record).from = view.lines; }).catch(() => {}); },
    /** The corrections this session was not told yet → { text, commit }, or null. */
    correctionsLine(record) {
      const state = stateFor(record);
      const { text, revision, unreadable } = store.corrections(record.id);
      if (unreadable || revision === (Number(state.corrections) || 0)) return null;
      const line = text.trim() ? `[SynaBun Summary] The owner corrected the summary of this chat. Their words win over it: ${JSON.stringify(redact(text.trim()))}` : '[SynaBun Summary] The owner removed their corrections to the summary of this chat.';
      return { text: line, commit: () => { state.corrections = revision; } };
    },
    /** What the owner reads (and corrects) in the panel. */
    async read(id) {
      const { summary } = await engine.current(id);
      const { goal, rules, state, open, failed, files, version, updatedAt, covered } = summary || {};
      return {
        summary: summary ? { version, updatedAt, covered: `m${covered.line}`, goal, rules: rules.map(({ id: rule, m, quote, at, replacedBy }) => ({ id: rule, m: `m${m}`, at, quote, ...(replacedBy ? { replacedBy } : {}) })), ...Object.fromEntries(Object.entries({ state, open, failed }).map(([name, items]) => [name, items.map(({ m, text }) => ({ m: `m${m}`, text }))])), files: files.map(({ path, m }) => ({ path, m: `m${m}` })) } : null,
        corrections: store.corrections(id), maxCorrections: LIMITS.correctionsChars,
      };
    },
    /** One page of the chat for its own model (agent_read format "chat"). */
    async history(id, { query = '', from = null, maxChars = 8_000 } = {}) {
      const { view } = await engine.current(id);
      return searchChat(view.rows, { query: String(query || '').slice(0, 500), from, maxChars: Math.max(500, Math.min(20_000, Number(maxChars) || 8_000)) });
    },
  };
}
