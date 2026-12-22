// ═══════════════════════════════════════════
// SynaBun Neural Interface — the worker sandbox switch
// ═══════════════════════════════════════════
//
// One setting (Protect workers: enforce | warn | off, GET / PUT /api/assistant/worker-guard) with two places to
// change it: the Worker sandbox toggle next to the Assistant's Test density and Agent density, and the dropdown in
// Settings → Automations → Automation behavior. On is enforce or warn, off is off; turning it on sets enforce.
//
//   askWorkerSandboxOff({ tr })    the question both places ask before they save "off" → true | false
//   createWorkerSandbox({ … })     the toggle's state: what is saved, one change at a time, no page in it
//
// The two hosts translate differently, so this module takes a plain `tr(key, fallback, params)` (null: the English
// copy). No static import (node --test loads it); the dialog is the app's own
// (explorer/fx-popups.js confirmDialog), loaded when the question is asked. A dialog that cannot be shown is a
// failure, never a yes: nothing is saved.

const K = 'assistant.workerSandbox';

/** English copy; equals `assistant.workerSandbox.*` in i18n/en.json (tests/sandbox-toggle-ui.test.mjs). */
export const WORKER_SANDBOX_COPY = Object.freeze({
  label: 'Worker sandbox',
  short: 'Sandbox',
  shortOff: 'Sandbox off',
  on: 'On',
  warn: 'On, warn only',
  off: 'Off',
  tipOn: 'Deployed agents are held to what their task allows.',
  tipWarn: 'Nothing is blocked. What the sandbox would block is noted in each run.',
  tipOff: 'Deployed agents can read and change any file your user account can.',
  statusOn: 'Worker sandbox: on. It applies to new runs.',
  statusOff: 'Worker sandbox: off. New runs on every provider have no sandbox until you turn it back on.',
  saveFailed: 'The worker sandbox was not changed: {reason}',
  noAnswer: 'SynaBun did not answer. Is the server running?',
  'confirm.title': 'Turn off the worker sandbox?',
  'confirm.access': "Deployed agents will be able to read and change any file your user account can, including keys and SynaBun's own data, and to reach local services on this computer.",
  'confirm.misuse': 'A malicious web page or file that an agent reads could misuse that access.',
  'confirm.scope': 'This applies to new runs on every provider until you turn the sandbox back on. Runs set to read-only stay read-only.',
  'confirm.confirm': 'Turn sandbox off',
  'confirm.cancel': 'Cancel',
});

const MODES = new Set(['enforce', 'warn', 'off']);

/** A mode as the server names it, or null for anything else. */
export function workerSandboxMode(value) {
  return MODES.has(value) ? value : null;
}

function words(tr) {
  return (key, params) => {
    const fallback = WORKER_SANDBOX_COPY[key];
    const said = typeof tr === 'function' ? tr(`${K}.${key}`, fallback, params) : null;
    return said || fallback.replace(/\{(\w+)\}/g, (m, name) => (params && name in params ? String(params[name]) : m));
  };
}

/** How the toggle reads: { mode, on, label, value, short, hint, tip }, or null for no known mode. */
export function describeWorkerSandbox(mode, tr = null) {
  const known = workerSandboxMode(mode);
  if (!known) return null;
  const say = words(tr);
  const on = known !== 'off';
  const label = say('label');
  const value = say(known === 'enforce' ? 'on' : known);
  const hint = say(known === 'enforce' ? 'tipOn' : known === 'warn' ? 'tipWarn' : 'tipOff');
  return { mode: known, on, label, value, short: say(on ? 'short' : 'shortOff'), hint, tip: `${label}: ${value}. ${hint}` };
}

/** The line for a change that was not saved. An error without an HTTP status never reached the server. */
export function workerSandboxFailure(error, tr = null) {
  const say = words(tr);
  return say('saveFailed', { reason: (error?.status && error.message) || say('noAnswer') });
}

/** The line for a change that was saved. */
export function workerSandboxStatus(mode, tr = null) {
  return words(tr)(mode === 'off' ? 'statusOff' : 'statusOn');
}

/** The alert's words: { title, lines, confirmLabel, cancelLabel }. */
export function workerSandboxOffQuestion(tr = null) {
  const say = words(tr);
  return {
    title: say('confirm.title'),
    lines: [say('confirm.access'), say('confirm.misuse'), say('confirm.scope')],
    confirmLabel: say('confirm.confirm'),
    cancelLabel: say('confirm.cancel'),
  };
}

// A browser keeps a failed module address failed for the life of the page, so a later try asks under a new one.
let dialogModule = null;
let dialogAttempts = 0;
async function loadDialog() {
  if (!dialogModule) {
    const attempt = dialogAttempts++;
    dialogModule = await (attempt ? import(`./explorer/fx-popups.js?retry=${attempt}`) : import('./explorer/fx-popups.js'));
  }
  return dialogModule.confirmDialog;
}

/** Ask before the sandbox goes off. true only when the owner pressed the button that says so. */
export async function askWorkerSandboxOff({ tr = null, dialog = null } = {}) {
  const confirmDialog = dialog || await loadDialog();
  return (await confirmDialog({ ...workerSandboxOffQuestion(tr), danger: true, topmost: true })) === 'confirm';
}

/**
 * The toggle's state, shared by nothing: each Assistant panel has one.
 *
 * @param {object} o
 * @param {() => Promise<{mode: string}>} o.read   GET
 * @param {(mode: string) => Promise<{mode: string}>} o.save   PUT; throws with the server's reason
 * @param {() => Promise<boolean>} o.ask   the question before off
 * @param {() => void} [o.onChange]   draw again
 * @param {(mode: string) => void} [o.onSaved]   a change made here was saved
 * @param {(error: Error) => void} [o.onError]   a change made here was not saved
 */
export function createWorkerSandbox({ read, save, ask, onChange = () => {}, onSaved = () => {}, onError = () => {} }) {
  let mode = null;     // what the server has saved; null: not known, or not served
  let busy = false;    // a question or a save is open: one at a time
  let version = 0;     // bumped by every known state, so a read begun before it is not drawn over it

  function apply(value) {
    const next = workerSandboxMode(value);
    if (!next) return false;
    version += 1;
    if (next !== mode) { mode = next; onChange(); }
    return true;
  }

  return {
    mode: () => mode,
    busy: () => busy,
    /** The setting changed somewhere (the sync event), or was read with something else. */
    apply,
    /** Read it. A server without it, or no answer, leaves what is known as it is (nothing known: no toggle). */
    async load() {
      const began = version;
      try {
        const answer = await read();
        if (version === began) apply(answer?.mode);
      } catch { /* not served, or no answer: nothing to show */ }
      return mode;
    },
    /** Flip it. Off asks first; the control shows the saved state until the server has answered. */
    async toggle() {
      if (busy || !mode) return false;
      const next = mode === 'off' ? 'enforce' : 'off';
      busy = true;
      onChange();
      let failure = null;
      let saved = false;
      try {
        if (next === 'enforce' || await ask()) {
          const answer = await save(next);
          if (!apply(answer?.mode)) throw new Error('no mode in the answer');
          saved = true;
        }
      } catch (error) {
        failure = error instanceof Error ? error : new Error(String(error));
      }
      busy = false;
      onChange();
      if (saved) onSaved(mode);
      if (failure) onError(failure);
      return saved;
    },
  };
}
