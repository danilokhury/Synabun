// ═══════════════════════════════════════════
// SynaBun — Assistant chat summary: when it is updated
// ═══════════════════════════════════════════
//
// After a turn ends and the chat stays quiet for a moment, the messages no version covers yet go to a small model of
// the chat's own provider, and its patch becomes the next version (assistant-chat-summary-core.js decides what of it
// holds). Never beside a turn: a turn that starts stops the update, and what it had is thrown away. A failure leaves
// the version that is there. Nothing in a chat waits for any of this.

import { CHARS_PER_TOKEN, createJournalReader } from './assistant-chat-summary-journal.js';
import { applyPatch, emptySummary, LIMITS, parsePatch, pickBatch, summaryModel, summaryPrompt, updateDue, validSummary } from './assistant-chat-summary-core.js';

/** The quiet moment after a turn before an update starts. */
export const UPDATE_DEBOUNCE_MS = 15_000;
/** One answer may take this long. */
export const UPDATE_TIMEOUT_MS = 120_000;
/** After the first, second, … failure in a row the next attempt waits this long. */
const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000];
/** A model that failed is not asked for a summary again for this long, while the chat's own model can do it. */
const AVOID_MS = 24 * 60 * 60_000;
/** Pieces of a long backlog in one go; the rest follows the next turn. */
const MAX_BATCHES = 20;

/**
 * @param {object} deps
 * @param {object} deps.store          createSummaryStore()
 * @param {(id: string) => string} deps.journalPath
 * @param {{ write: Function }} deps.writer   assistant-chat-summary-writer.js
 * @param {(id: string) => ({ provider: string, model: string|null, accountId: string|null, taskId?: string }|null)} deps.describe
 *        the chat's brain now, or null while it may have no update (a turn runs, the budget is used up, it is gone)
 * @param {() => Promise<object>|object} deps.catalog   the Assistant's model catalog (only what the owner left enabled)
 * @param {(id: string, usage: object) => void} deps.book   one call's tokens for the usage ledger
 */
export function createSummaryEngine({ store, journalPath, writer, describe, catalog, book = () => {}, log = () => {}, now = Date.now, setTimer = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); return timer; }, clearTimer = clearTimeout, debounceMs = UPDATE_DEBOUNCE_MS, timeoutMs = UPDATE_TIMEOUT_MS }) {
  const chats = new Map(); // id → { reader, timer, job, failures, notBefore, tail }
  const avoided = new Map(); // provider, account and model → until when
  let closed = false;
  let callWaiters = [];

  function chat(id) {
    let state = chats.get(id);
    if (!state) { state = { reader: createJournalReader(journalPath(id)), timer: null, job: null, failures: 0, notBefore: 0, tail: Promise.resolve() }; chats.set(id, state); }
    return state;
  }

  /** The chat's messages now, and the newest version that may be used (null: none). */
  async function current(id) {
    const view = await chat(id).reader.refresh();
    return { view, summary: store.versions(id).find((summary) => validSummary(summary, view, id)) || null };
  }

  function stop(id) {
    const state = chats.get(id);
    if (!state) return;
    state.released = false;
    if (state.timer) clearTimer(state.timer);
    state.timer = null;
    state.job?.abort();
    state.job = null;
  }

  function plan(id, delay) {
    const state = chat(id);
    if (closed) return;
    if (state.timer) clearTimer(state.timer);
    state.timer = setTimer(() => {
      state.timer = null;
      const job = new AbortController();
      state.job = job;
      state.tail = state.tail.then(() => update(id, state, job)).catch((error) => log('chat-summary:error', `${id}: ${error?.message || error}`)).finally(() => {
        if (state.job === job) state.job = null;
        if (state.released && !state.timer && !state.job && chats.get(id) === state) chats.delete(id);
      });
    }, Math.max(delay, state.notBefore - now()));
  }

  function failed(id, state, reason) {
    const wait = RETRY_MS[Math.min(state.failures, RETRY_MS.length - 1)];
    state.failures += 1;
    state.notBefore = now() + wait;
    log('chat-summary:failed', `${id}: ${reason} (next attempt in ${Math.round(wait / 60_000)} min at the earliest)`);
    if (state.failures <= RETRY_MS.length) plan(id, wait);
  }

  async function update(id, state, job) {
    // (one call more than pieces: a cheap model that fails gives way to the chat's own)
    for (let calls = 0; calls <= MAX_BATCHES && !job.signal.aborted; calls += 1) {
      const brain = describe(id);
      if (!brain) return;
      const { view, summary } = await current(id);
      if (!updateDue(summary, view.rows)) return;
      const models = await catalog();
      const cheapest = summaryModel(models, brain);
      const own = summaryModel(models, brain, { own: true });
      const keyOf = (name) => [brain.provider, brain.accountId || '', name].join('|');
      const model = own && (avoided.get(keyOf(cheapest)) || 0) > now() ? own : cheapest;
      if (!model) { log('chat-summary:no-model', `${id}: no enabled ${brain.provider} model for the summary`); return; }
      const base = summary || emptySummary(id);
      const window = Number(models?.models?.[brain.provider]?.find((row) => String(row.id).replace(/\[[^\]]*\]$/, '') === model)?.contextWindow);
      const batch = pickBatch(view.rows, base.covered.line, { maxChars: window > 0 ? Math.min(LIMITS.batchChars, Math.max(8_000, Math.round(window * CHARS_PER_TOKEN * 0.35))) : LIMITS.batchChars, lines: view.lines });
      if (!batch.rows.length || job.signal.aborted || !describe(id)) return;
      const request = summaryPrompt(base, batch.rows);
      let answer;
      const answered = Promise.resolve().then(() => writer.write({ provider: brain.provider, accountId: brain.accountId ?? null, model, ...request, signal: job.signal, timeoutMs }));
      for (const waiter of callWaiters.splice(0)) waiter();
      try { answer = await answered; } catch (error) { answer = { text: '', error: error?.message || String(error) }; }
      if (!answer?.notStarted) {
        const estimate = { input: Math.round((request.system.length + request.prompt.length) / CHARS_PER_TOKEN), output: Math.round(String(answer?.text || '').length / CHARS_PER_TOKEN), cacheRead: 0, cacheWrite: 0, reasoning: 0 };
        try { book(id, { provider: brain.provider, model: answer?.model || model, taskId: brain.taskId || null, tokens: answer?.tokens || estimate, costUsd: answer?.tokens && Number.isFinite(answer.costUsd) ? answer.costUsd : null, fidelity: answer?.tokens ? 'exact' : 'partial' }); } catch (error) { log('chat-summary:usage', error?.message || String(error)); }
      }
      if (job.signal.aborted) return;
      const patch = answer?.error ? null : parsePatch(answer?.text);
      if (!patch) {
        const reason = answer?.error || 'the answer was no usable JSON';
        if (!own || own === model) { failed(id, state, reason); return; }
        avoided.set(keyOf(model), now() + AVOID_MS);
        log('chat-summary:other-model', `${id}: ${model} failed (${reason}); ${own}, the chat's own model, does it`);
        continue;
      }
      const next = applyPatch(base, patch, { journal: view, upTo: batch.upTo, at: new Date(now()).toISOString(), model: answer.model || model });
      if (!store.save(id, next.summary)) { failed(id, state, 'the summary could not be written'); return; }
      state.failures = 0;
      state.notBefore = 0;
      log('chat-summary:updated', `${id}: version ${next.summary.version} up to m${batch.upTo} (${model}; ${next.dropped.rules} rules and ${next.dropped.items} notes did not check out, ${next.added} rules the model passed over were kept)`);
      if (!batch.more) return;
    }
  }

  return {
    current,
    turnEnded(id) { if (!closed) plan(id, debounceMs); },
    /** A turn starts, or the chat's brain changes: no update beside it. */
    turnStarted: stop,
    stop,
    /** The chat goes on with another provider or account: the last one's failures say nothing about it. */
    moved(id) { const state = chats.get(id); if (state) { state.failures = 0; state.notBefore = 0; } },
    /** Nobody uses the chat now: its rows leave the memory once a planned update is through. */
    release(id) { const state = chats.get(id); if (!state) return; if (state.timer || state.job) state.released = true; else chats.delete(id); },
    /** The chat is deleted. */
    forget(id) { stop(id); chats.delete(id); },
    running: (id) => !!chats.get(id)?.job,
    shutdown() { closed = true; for (const id of chats.keys()) stop(id); },
    /** For tests: until nothing of this chat's update runs any more, and until the next call of the model. */
    async settled(id) { await chats.get(id)?.tail; },
    called: () => new Promise((resolve) => { callWaiters.push(resolve); }),
  };
}
