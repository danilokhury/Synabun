// ── Data a history left out of an item, fetched when the item is opened ──
//
// A generated image arrives from Codex as megabytes of base64 inside its item (`imageGeneration.result`). A history
// of such a thread used to reach the page whole (171 MB for one thread on 2026-11-29), through the server's own
// thread. The server now leaves that data out of the history and marks the item (lib/codex-thread-history.js
// deferCodexInlineImage): `item._synabunDeferred = { turnId, fields: { result: { chars, head } } }`. The card is
// drawn as before; when somebody opens it, the page asks for the item (`thread_item_payload`) and shows the data
// exactly where it always was. What is fetched is kept with the card only, never with the saved transcript.
//
// No imports and no DOM: what a card shows is decided here (`node --test` loads this file), cdx-render.js draws it.

/** The mark's name on an item (the server's CODEX_DEFERRED_KEY). */
export const DEFERRED_KEY = '_synabunDeferred';

/** `{ chars, head }` when `field` of `item` was left out by the server, else null. */
export function deferredField(item, field = 'result') {
  const mark = item?.[DEFERRED_KEY]?.fields?.[field];
  return mark && typeof mark === 'object' && Number(mark.chars) > 0 ? { chars: Number(mark.chars), head: typeof mark.head === 'string' ? mark.head : '' } : null;
}

/** What names the item in a card's head: its data as before, or the beginning the server kept of what it left out. */
export function deferredHeadlineText(item, field = 'result') {
  const own = item?.[field];
  if (typeof own === 'string' && own) return own;
  return deferredField(item, field)?.head || '';
}

/** `1.5 MB`, `640 KB`: the size of what waits to be fetched. */
export function deferredSizeLabel(chars) {
  const n = Number(chars) || 0;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1024))} KB`;
}

/**
 * The text of an image-generation card's body. With the data in the item (a live turn, an older server) or fetched
 * (`loaded`), it is what the card always showed; while it is being fetched, or when that failed, the Result section
 * says so in one line.
 * @param {object} item
 * @param {{ loaded?: string|null, error?: string, failureText?: (failure: any) => string }} [state]
 */
export function imageGenerationBodyText(item, { loaded = null, error = '', failureText = (failure) => String(failure) } = {}) {
  const waiting = deferredField(item, 'result');
  const result = typeof loaded === 'string' && loaded ? loaded : (typeof item?.result === 'string' ? item.result : '');
  let resultSection = '';
  if (result) resultSection = `Result\n${result}`;
  else if (waiting && error) resultSection = `Result\nThe image data (${deferredSizeLabel(waiting.chars)}) could not be loaded: ${error} Close and open this card to try again.`;
  else if (waiting) resultSection = `Result\nLoading the image data (${deferredSizeLabel(waiting.chars)})…`;
  return [
    item?.revisedPrompt ? `Prompt\n${item.revisedPrompt}` : '',
    item?.savedPath ? `Saved path\n${item.savedPath}` : '',
    resultSection,
    item?.failure ? `Failure\n${failureText(item.failure)}` : '',
    item?.transparentBackground != null ? `Transparent background: ${item.transparentBackground ? 'yes' : 'no'}` : '',
  ].filter(Boolean).join('\n\n');
}

/**
 * Fetch what was left out of `item` for one card, once. `state` is the card's own state (the fetched data stays on
 * it as `_deferredPayload`, never on the item, which is what a transcript saves); `request(type, payload)` sends the
 * panel's request and resolves with the server's answer; `done()` is called when the answer (or the failure) is in,
 * so the card can be drawn again. Returns whether a request went out.
 */
export function loadDeferredItem(state, item, { threadId, request, done = () => {} }) {
  if (!state || state._deferredPayload || state._deferredRequest) return false;
  const turnId = item?.[DEFERRED_KEY]?.turnId;
  if (!deferredField(item, 'result') || !threadId || !turnId || !item?.id || typeof request !== 'function') {
    if (deferredField(item, 'result') && !state._deferredError) state._deferredError = 'this tab has no thread to ask.';
    return false;
  }
  state._deferredError = '';
  const pending = Promise.resolve()
    .then(() => request('thread_item_payload', { threadId, turnId, itemId: item.id }))
    .then((reply) => {
      const result = reply?.item?.result;
      if (typeof result !== 'string' || !result) throw new Error('Codex returned the item without its data.');
      state._deferredPayload = { result };
    })
    .catch((error) => {
      const message = String(error?.message || error || 'the request failed').replace(/\s+$/, '');
      state._deferredError = /[.!?]$/.test(message) ? message : `${message}.`;
    })
    .finally(() => {
      // A failure can be tried again (the card is drawn again when it is next opened); a success never asks twice.
      if (state._deferredRequest === pending) state._deferredRequest = null;
      try { done(); } catch { /* the card's own failure */ }
    });
  state._deferredRequest = pending;
  return true;
}
