import { isCodexUnsupportedMethod } from './codex-capabilities.js';

const CODEX_HISTORY_PAGE_TIMEOUT_MS = 15000;
const CODEX_TURN_PAGE_SIZE = 100;
const CODEX_ITEM_PAGE_SIZE = 500;

// ── Pages sized by what they weigh ──
// A page of items is one JSON-RPC reply: one line of the app-server's stdout, parsed and redacted in one go on the
// server's own thread. Asked for 500 items at a time, a thread of generated images answered with all of it at once
// (2026-11-29: 408 items, 171 MB, one line), and the server answered nobody for the time that took. The app-server
// has no way to leave image data out of an item, so the lever is the page: the first page asks for few items, and
// every next one for as many as fit the weight the last page showed (never more than CODEX_ITEM_PAGE_SIZE, and at
// most four times the last page). A thread of small items is read in pages of 500 again after two steps.
/** How many items the first page of a thread asks for. */
export const CODEX_ITEM_FIRST_PAGE = 32;
/** How many turns with their items the first page of the older, turn-by-turn reading asks for. */
export const CODEX_FULL_TURN_FIRST_PAGE = 8;
/** What a page should weigh at most, in characters of its strings (about its size as JSON). */
export const CODEX_PAGE_TARGET_CHARS = 16 * 1024 * 1024;

// ── Inline generated images, as references ──
/** A generated image's inline data of this many characters or more is handed on as a reference, not as text. */
export const CODEX_INLINE_IMAGE_MIN_CHARS = 64 * 1024;
/** The mark an item carries for what was left out of it: `{ turnId, fields: { result: { chars, head } } }`. */
export const CODEX_DEFERRED_KEY = '_synabunDeferred';
/** How much of the beginning stays in the mark: what a card's head showed of the data (one short line). */
const CODEX_DEFERRED_HEAD_CHARS = 160;

/** The characters in every string of `value`, at any depth: what it weighs, about, as JSON. */
export function approximateChars(value) {
  let chars = 0;
  const stack = [value];
  let nodes = 0;
  while (stack.length && nodes++ < 2_000_000) {
    const item = stack.pop();
    if (typeof item === 'string') chars += item.length;
    else if (Array.isArray(item)) for (let i = 0; i < item.length; i++) stack.push(item[i]);
    else if (item && typeof item === 'object') for (const key in item) stack.push(item[key]);
  }
  return chars;
}

/** How many entries the next page asks for, after a page of `count` entries that weighed `chars`. */
export function nextPageLimit(limit, count, chars, { max, target = CODEX_PAGE_TARGET_CHARS } = {}) {
  if (!(count > 0)) return Math.min(max, limit);
  const perEntry = Math.max(1, chars / count);
  return Math.max(1, Math.min(max, limit * 4, Math.floor(target / perEntry)));
}

/**
 * `item` as the page gets it: a generated image's inline data (megabytes of base64 in `result`) is left out and
 * marked, with the turn it belongs to, so the page can ask for it when somebody opens the item
 * (readCodexThreadItem). Everything else of the item, and every other item, is handed on as it is.
 */
export function deferCodexInlineImage(item, turnId) {
  if (!item || typeof item !== 'object' || item.type !== 'imageGeneration') return item;
  if (typeof item.result !== 'string' || item.result.length < CODEX_INLINE_IMAGE_MIN_CHARS) return item;
  return {
    ...item,
    result: '',
    [CODEX_DEFERRED_KEY]: {
      turnId: turnId == null ? null : String(turnId),
      fields: { result: { chars: item.result.length, head: item.result.slice(0, CODEX_DEFERRED_HEAD_CHARS) } },
    },
  };
}

function codexErrorText(error) {
  if (!error) return '';
  const parts = [
    typeof error === 'string' ? error : error.message,
    typeof error === 'object' && error.data != null
      ? (typeof error.data === 'string' ? error.data : JSON.stringify(error.data))
      : '',
  ];
  return parts.filter(Boolean).join(' ');
}

function historyProtocolError(message) {
  const error = new Error(message);
  error.code = 'CODEX_HISTORY_PROTOCOL_ERROR';
  return error;
}

export function isCodexItemsPaginationUnsupported(error) {
  if (!error) return false;
  if (isCodexUnsupportedMethod(error)) return true;
  return /(?:method not found|unsupported[- ]method|not supported(?: yet)?|does not support item pagination)/i
    .test(codexErrorText(error));
}

export function isCodexHistoryUnavailableBeforeFirstTurn(error) {
  return /(?:not materialized yet|unavailable before first user message)/i.test(codexErrorText(error));
}

/**
 * Every page of `method`, in order. `adaptive: { first, max, target }`: the first page asks for `first` entries and
 * each next one for what the last page's weight allows (nextPageLimit); without it every page asks for
 * `baseParams.limit`. `each(entry)`: what is kept of an entry (it may return a lighter one).
 */
async function paginateCodexHistory(request, method, baseParams, {
  timeoutMs = CODEX_HISTORY_PAGE_TIMEOUT_MS,
  adaptive = null,
  each = null,
} = {}) {
  const data = [];
  const seenCursors = new Set();
  let cursor = null;
  let limit = adaptive ? Math.max(1, Math.min(adaptive.max, adaptive.first)) : baseParams.limit;

  do {
    const params = { ...baseParams, limit };
    if (cursor != null) params.cursor = cursor;
    const result = await request(method, params, timeoutMs);
    if (!Array.isArray(result?.data)) {
      throw historyProtocolError(`${method} returned an invalid page`);
    }
    if (adaptive) limit = nextPageLimit(limit, result.data.length, approximateChars(result.data), adaptive);
    if (each) for (const entry of result.data) data.push(each(entry));
    else data.push(...result.data);

    const nextCursor = result.nextCursor ?? null;
    if (nextCursor == null) break;
    if (typeof nextCursor !== 'string' || !nextCursor) {
      throw historyProtocolError(`${method} returned an invalid nextCursor`);
    }
    if (seenCursors.has(nextCursor)) {
      throw historyProtocolError(`${method} repeated pagination cursor ${nextCursor}`);
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  } while (true);

  return data;
}

/** The item of an entry or of a turn passed through `transformItem` (hydrateCodexThreadHistory's option). */
const transformed = (transformItem, item, turnId) => (typeof transformItem === 'function' && item && typeof item === 'object' ? transformItem(item, turnId) : item);

async function listCodexTurns(request, threadId, itemsView, options) {
  const full = itemsView === 'full';
  return paginateCodexHistory(request, 'thread/turns/list', {
    threadId,
    limit: options.turnPageSize ?? CODEX_TURN_PAGE_SIZE,
    sortDirection: 'asc',
    itemsView,
  }, {
    timeoutMs: options.timeoutMs,
    // Turns with their items weigh what their items weigh: sized like item pages. Turns alone are small.
    adaptive: full ? { first: Math.min(options.turnPageSize ?? CODEX_TURN_PAGE_SIZE, options.firstFullTurnPage ?? CODEX_FULL_TURN_FIRST_PAGE), max: options.turnPageSize ?? CODEX_TURN_PAGE_SIZE, target: options.pageTargetChars } : null,
    each: full && typeof options.transformItem === 'function'
      ? (turn) => (turn && Array.isArray(turn.items) ? { ...turn, items: turn.items.map((item) => transformed(options.transformItem, item, turn.id)) } : turn)
      : null,
  });
}

async function listCodexItems(request, threadId, options) {
  const max = options.itemPageSize ?? CODEX_ITEM_PAGE_SIZE;
  return paginateCodexHistory(request, 'thread/items/list', {
    threadId,
    limit: max,
    sortDirection: 'asc',
  }, {
    timeoutMs: options.timeoutMs,
    adaptive: { first: Math.min(max, options.firstItemPage ?? CODEX_ITEM_FIRST_PAGE), max, target: options.pageTargetChars },
    each: typeof options.transformItem === 'function'
      ? (entry) => (entry && entry.item && typeof entry.item === 'object' ? { ...entry, item: transformed(options.transformItem, entry.item, entry.turnId) } : entry)
      : null,
  });
}

function mergeCodexItemsIntoTurns(turns, itemEntries) {
  const hydratedTurns = turns.map((turn) => {
    if (!turn || typeof turn !== 'object' || !turn.id) {
      throw historyProtocolError('thread/turns/list returned a turn without an id');
    }
    return { ...turn, items: [], itemsView: 'full' };
  });
  const turnsById = new Map();
  const seenItemIds = new Set();
  for (const turn of hydratedTurns) {
    const turnId = String(turn.id);
    if (turnsById.has(turnId)) {
      throw historyProtocolError(`thread/turns/list returned duplicate turn ${turnId}`);
    }
    turnsById.set(turnId, turn);
  }

  for (const entry of itemEntries) {
    const turnId = entry?.turnId == null ? '' : String(entry.turnId);
    const turn = turnsById.get(turnId);
    const itemId = entry?.item?.id == null ? '' : String(entry.item.id);
    if (!turnId || !turn || !itemId || !entry?.item || typeof entry.item !== 'object') {
      throw historyProtocolError('thread/items/list returned an item without a matching turn');
    }
    if (seenItemIds.has(itemId)) {
      throw historyProtocolError(`thread/items/list returned duplicate item ${itemId}`);
    }
    seenItemIds.add(itemId);
    turn.items.push(entry.item);
  }

  return hydratedTurns;
}

/**
 * A thread's turns with their items, read in pages. `options.transformItem(item, turnId)`: what is kept of each item
 * as its page arrives (the server passes deferCodexInlineImage, so a page's megabytes of image data are let go
 * before the next page is asked for); `firstItemPage`, `itemPageSize`, `turnPageSize`, `pageTargetChars`,
 * `timeoutMs`: the paging (the defaults are the constants above).
 */
export async function hydrateCodexThreadHistory(request, threadId, options = {}) {
  if (typeof request !== 'function') throw new TypeError('request must be a function');
  const targetThreadId = String(threadId || '');
  if (!targetThreadId) throw new Error('No thread provided');

  let turns;
  try {
    turns = await listCodexTurns(request, targetThreadId, 'notLoaded', options);
  } catch (error) {
    if (isCodexHistoryUnavailableBeforeFirstTurn(error)) {
      return { turns: [], source: 'unmaterialized' };
    }
    throw error;
  }

  try {
    const items = await listCodexItems(request, targetThreadId, options);
    return {
      turns: mergeCodexItemsIntoTurns(turns, items),
      source: 'items-pagination',
    };
  } catch (error) {
    if (!isCodexItemsPaginationUnsupported(error)) throw error;
    return {
      turns: await listCodexTurns(request, targetThreadId, 'full', options),
      source: 'turns-full-fallback',
    };
  }
}

/**
 * One item of a thread, whole: what the page asks for when somebody opens an item whose image data was left out
 * (deferCodexInlineImage). `thread/items/read` gives it directly; a Codex without that method is asked for the
 * turn's items in pages (sized by weight, like the history) until the item comes by. null when the thread has no
 * such item in that turn.
 */
export async function readCodexThreadItem(request, threadId, turnId, itemId, options = {}) {
  if (typeof request !== 'function') throw new TypeError('request must be a function');
  const thread = String(threadId || '');
  const turn = String(turnId || '');
  const target = String(itemId || '');
  if (!thread || !turn || !target) throw new Error('A thread, a turn and an item are required.');
  const timeoutMs = options.timeoutMs ?? CODEX_HISTORY_PAGE_TIMEOUT_MS;
  const itemOf = (entry) => (entry?.item && typeof entry.item === 'object' ? entry.item : entry);
  try {
    const result = await request('thread/items/read', { threadId: thread, turnId: turn, itemIds: [target] }, timeoutMs);
    const found = (Array.isArray(result?.data) ? result.data : []).map(itemOf).find((item) => String(item?.id ?? '') === target);
    return found || null;
  } catch (error) {
    if (!isCodexItemsPaginationUnsupported(error)) throw error;
  }
  const max = options.itemPageSize ?? CODEX_ITEM_PAGE_SIZE;
  let limit = Math.min(max, options.firstItemPage ?? CODEX_ITEM_FIRST_PAGE);
  let cursor = null;
  const seenCursors = new Set();
  for (;;) {
    const params = { threadId: thread, turnId: turn, limit, sortDirection: 'asc' };
    if (cursor != null) params.cursor = cursor;
    const result = await request('thread/items/list', params, timeoutMs);
    if (!Array.isArray(result?.data)) throw historyProtocolError('thread/items/list returned an invalid page');
    const found = result.data.map(itemOf).find((item) => String(item?.id ?? '') === target);
    if (found) return found;
    const nextCursor = result.nextCursor ?? null;
    if (nextCursor == null) return null;
    if (typeof nextCursor !== 'string' || !nextCursor || seenCursors.has(nextCursor)) throw historyProtocolError('thread/items/list returned an invalid nextCursor');
    seenCursors.add(nextCursor);
    cursor = nextCursor;
    limit = nextPageLimit(limit, result.data.length, approximateChars(result.data), { max, target: options.pageTargetChars });
  }
}

/** 0.160 removed rollback; revert excludes a named turn and all later turns. */
export async function revertCodexThreadHistory(request, threadId, { numTurns = 1, beforeTurnId, history: historyOptions = {} } = {}) {
  if (!threadId) throw new Error('No thread provided');
  if (!Number.isSafeInteger(numTurns) || numTurns < 1) throw new Error('Turn count must be a positive integer.');
  const turns = beforeTurnId ? null : await listCodexTurns(request, threadId, 'notLoaded', {});
  const target = beforeTurnId || turns?.[Math.max(0, turns.length - numTurns)]?.id;
  if (typeof target !== 'string' || !target) throw new Error('No turn is available to revert.');
  let result;
  try {
    result = await request('thread/revert', { threadId, beforeTurnId: target }, CODEX_HISTORY_PAGE_TIMEOUT_MS);
  } catch (error) {
    if (!isCodexUnsupportedMethod(error)) throw error;
    // Cheap compatibility with legacy 0.153 histories; do not hide real failures.
    const count = turns ? Math.min(numTurns, turns.length) : 0;
    if (!count) throw error;
    return request('thread/rollback', { threadId, numTurns: count }, CODEX_HISTORY_PAGE_TIMEOUT_MS);
  }
  const history = await hydrateCodexThreadHistory(request, threadId, historyOptions);
  return { ...result, thread: { ...result.thread, turns: history.turns } };
}
