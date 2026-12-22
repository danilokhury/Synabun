// ═══════════════════════════════════════════
// SynaBun Assistant — transcript renderer
// ═══════════════════════════════════════════
// Messages, run cards, route lines and notices are rows; every burst of agent
// work (tool calls, thinking, short narration) is ONE activity rack: a stage
// where the SynaBun mascot acts out the call it is on and says the literal
// command in a bubble, a ledger with one row per tool kind (asst-tool-kinds.js)
// and a receipt once it settles (asst-rack-styles.js). Text deltas stream into
// a row throttled to 100 ms ticks and the final `assistant` message replaces
// it; a short narration directly followed by a call folds into the rack.
// Replay runs the same handleEvent path with { silent: true }: live minus
// motion, durations from the journal's `at`. Every row is inserted before the
// "Working…" indicator so it always stays last.
// The empty state's character (the hero) outlives a send only for its
// hand-off: the "Thinking" row's character flies in from the hero's box at
// once, so nothing sits on the prompt, and with no such row the hero fades
// out. mascot() names the character on screen for the panel's director
// (asst-mascot.js), which may hold its pose; stills are painted SVGs, never
// rigs.
// A dispatched run's card opens a stage while its worker works
// (asst-run-stage.js): the run's own mascot and scene, independent of the
// Assistant's turn, so a worker that outlives the turn keeps moving. Run
// cards are not journaled: a reload restores them from the runs the agents
// tray lists (restoreRuns), next to the call that dispatched them.
// The Assistant's own work on a direct route (an approved "do it here" route
// of a task class: research, browser, quick…) uses the same scenes: its
// racks' stages show the class's scene under the mascot, and the scene the
// bubble's call implies (a browser tool the browser, a web search research),
// for the turn the route runs in (noteDirectRoute, paintRackScene). A
// conversation opened again learns its route from the journal like any other
// event (no rack of the history moves: none is live) and lends it to the
// resumed work once its turn runs (lendRouteScene).
// What a turn leaves for the user to click sits under the row it belongs to:
// the follow-ups a message offers (its ```synabun-followups block, or best
// effort its prose: asst-followups.js) and, under an error that is a usage
// limit, the waiting card with its countdown (asst-limit-wait.js); a limited
// run's card shows the same waiting card. The user's next prompt answers
// them or leaves them stale, and so does a new turn (settleOffers). A card
// that asks and is still open is lifted to the transcript's bottom while it
// waits (asst-ask-tail.js), so text and tool output streaming in after it
// never bury it; once answered it goes back under its row.
// A follow-ups card and the question cards the panel appends (appendNode with
// an `_ask`) are presented by the mascot (asst-ask.js): the newest one still
// open is the character on screen, its face a live rig (liveAsk,
// activateRigs); every other card's face is a painted still.

import { assistantEventKey, displayProvider, fmtCost, fmtElapsed, isRemovableRun, isTerminalRunStatus, modelShortName, providerShortLabel, routeTargetLabel, runTone, summarizeMailbox } from './asst-state.js';
import { createRouteLine, routeClassLabel } from './asst-route.js';
import { closeMenu, isMenuOpen } from './asst-menu.js';
import { computerToolName, describeComputerAction, frameUrls, markerPercent, openFrameLightbox, parseComputerResult, swapImage } from './asst-computer.js';
import * as mascotLib from '../synabun-mascot.js';
import { isReducedMotion, subscribe } from '../synabun-ticker.js';
import { KIND_SPECS, callOutcome, canonicalToolInput, commandOf, editDiff, editPaths, fmtDuration, groupSubject, headEllipsis, kindOf, maskEcho, mcpServerOf, middleEllipsis, planState, plural, prettyServer, receiptSentence, redactInput, resultDetail, sayCall, shouldFoldNarration, stationAggregate, stationKey, targetKey, toolWords, verbText, wrapRuns } from './asst-tool-kinds.js';
import { injectRackStyles } from './asst-rack-styles.js';
import { injectSceneStyles } from './asst-scene-styles.js';
import { activityScene, compactActivity, isLivePhase, runChip, sceneOfClass, sceneSvg, stagePhase } from './asst-scenes.js';
import { STAGE_TIMING, createWorkerStage } from './asst-run-stage.js';
import { SETTLE_FRAMES, createMotionGate } from './asst-motion-gate.js';
import { createStyleCache } from './asst-style-cache.js';
import { formatRunTokens } from './asst-usage.js';
import { canSteerRun, isSteeredEnd, isSteering, steerPromptText, steerTranslator } from './asst-state.js'; // steer's boot part (asst-steer.js loads on demand)
import { sanitizeHtmlString, sanitizeInto } from './asst-sanitize.js';
import { decorateCodeBlocks } from '../ui-code-copy.js';
import { decorateOutput } from '../ui-output.js';
import { renderStreamingMarkdown } from '../streaming-markdown.js';
import { automationView } from './asst-automation.js';
import { followupAction, guessFollowups, splitFollowups } from './asst-followups.js';
import { createFollowupsCard } from './asst-followups-card.js';
import { createAskTail } from './asst-ask-tail.js';
import { limitFromText } from './asst-limit.js';
import { createLimitDock } from './asst-limit-dock.js';
import { createLimitWait } from './asst-limit-wait.js';
import { synabunToolKey, synabunToolLabel, synabunToolSummary } from '../synabun-tools.js';
import { normalizeToolHeartbeat } from '../tool-heartbeat.js';
import { createStickyScrollController } from '../ui-scroll-follow.js';
import { createShownGate } from '../sidepanel-shown.js';
import { createLazyModule } from '../lazy-module.js';

// The boot graph is full. Until the parser arrives, show prose up to the first
// possible fence. Only the shared parser decides whether a fence is a form.
const uiModule = createLazyModule(() => import('./asst-ui.js'), { name: 'Assistant forms' });
const fenceStart = /^[ \t]*(?:`{3,}|~{3,})/m;
const mayHaveUi = (text, streaming) => fenceStart.test(text) &&
  (streaming || /synabun-ui|createSurface/i.test(text));
// "Continued from a summary" and its reader: few chats have one.
const summaryModule = createLazyModule(() => import('./asst-summary.js'), { name: 'Assistant chat summary' });

// ── Markdown (lazy marked, the vendored build the sidepanels use too) ───────────────
let _marked = null;
let _markedLoading = null;
function loadMarked() {
  if (_marked || _markedLoading) return _markedLoading;
  _markedLoading = import('/vendor/marked/marked-14.1.4.esm.js')
    .then((m) => {
      _marked = m?.marked || m?.default || null;
      if (_marked?.setOptions) _marked.setOptions({ breaks: true, gfm: true });
    })
    .catch(() => { _marked = null; });
  return _markedLoading;
}

export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** marked's HTML for `text`: raw, so it only ever reaches the page through asst-sanitize.js. */
function mdHtml(text) {
  const src = String(text ?? '');
  if (!_marked) return esc(src).replace(/\n/g, '<br>');
  try { return _marked.parse(src); } catch { return esc(src).replace(/\n/g, '<br>'); }
}

/** Markdown → sanitized HTML (asst-sanitize.js allowlist): what a brain says is not trusted. */
export function md(text) {
  return sanitizeHtmlString(mdHtml(text));
}

/** Markdown drawn into `node` as fresh, allowlisted nodes. */
export function mdInto(node, text) {
  return sanitizeInto(node, mdHtml(text));
}

// The SynaBun two-pill mark — the same glyph as the tab, the keybinds icon and provider-icons.js.
export const ICON_ASSISTANT = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="8" y="5.5" width="11" height="5" rx="2.5" transform="rotate(-12 13.5 8)"/><rect x="4.5" y="12.5" width="11" height="5" rx="2.5" transform="rotate(-12 10 15)"/></svg>';
const ICON_MEMORY = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="8" y="5.5" width="11" height="5" rx="2.5" transform="rotate(-12 13.5 8)"/><rect x="4.5" y="12.5" width="11" height="5" rx="2.5" transform="rotate(-12 10 15)"/></svg>';
const ICON_ESCALATE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
// SynaBun's own MCP tools: Claude/Codex `mcp__SynaBun__x`, OpenCode `SynaBun_x` (synabun-tools.js, every panel's).
export function synabunToolName(name) {
  // A dynamic tool call can carry just the tool name; dotted tool namespaces occur in host transcripts.
  const raw = String(name || '').replace(/^(?:functions|tools)\./, '');
  const key = synabunToolKey(raw);
  if (key) return key;
  const shopping = /^(?:synabun\.)?(shopping(?:_extract)?)$/i.exec(raw);
  return shopping ? shopping[1].toLowerCase() : null;
}

/** The tool appends its own marker after any quoted evidence in the body. */
export function shoppingRequestId(name, text) {
  if (synabunToolName(name) !== 'shopping') return null;
  let id = null;
  for (const marker of text.matchAll(/^shopping_request: (shp_[a-z0-9]+)\r?$/gm)) id = marker[1];
  return id;
}
const RESULT_ERRORS = { error_max_turns: 'Stopped: the turn limit was reached.', error_max_budget_usd: 'Stopped: the budget cap was reached.', error_during_execution: 'The turn failed.', error_max_structured_output_retries: 'Stopped: structured output kept failing.' };
const INTERRUPTED_RE = /\b(?:interrupted|aborted|cancell?ed)\b/i;

/**
 * The error line a `result` event deserves, or '' — a success, or a turn the
 * user stopped (terminal_reason aborted_*, or only "interrupted" errors).
 * `t(key, fallback)` localizes the stock lines.
 */
export function resultErrorText(ev, t = (_key, fallback) => fallback) {
  if (!ev || (!ev.is_error && !String(ev.subtype || '').startsWith('error'))) return '';
  if (isSteeredEnd(ev)) return ''; // a turn a steer cut is never a failure (asst-steer.js)
  if (String(ev.terminal_reason || '').startsWith('aborted')) return '';
  if (typeof ev.result === 'string' && ev.result.trim()) return ev.result.trim();
  const errors = Array.isArray(ev.errors) ? ev.errors.filter((x) => typeof x === 'string' && x.trim()) : [];
  if (errors.length) return errors.every((x) => INTERRUPTED_RE.test(x)) ? '' : errors.slice(0, 3).join('\n');
  const sub = RESULT_ERRORS[ev.subtype] ? ev.subtype : 'error_during_execution';
  return t(`assistant.result.${sub}`, RESULT_ERRORS[sub]);
}

/** Whitespace-blind text key: streamed deltas and the final message join parts differently. */
const textKey = (s) => String(s || '').replace(/\s+/g, '');
const COMPUTER_TOOL_TITLES = { computer: 'Computer', computer_apps: 'Apps', computer_ax: 'Accessibility', computer_status: 'Computer status' };
const RESULT_LIMIT = 3000;
const STREAM_TICK_MS = 100;
const MAX_MESSAGES = 600;
const MAX_INLINE_FRAMES = 6; // computer cards per turn that keep an inline thumbnail

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/** Turn a memory node/summary into the `<memory>` block appended to a prompt. */
export function formatMemoryForPrompt(memory) {
  const p = memory?.payload || memory || {};
  const id = memory?.id || p.id || '';
  const category = p.category || memory?.category || '';
  const content = p.content || memory?.text || memory?.title || '';
  return `<memory id="${id}" category="${category}">\n${content}\n</memory>`;
}

function memoryTitle(memory) {
  const p = memory?.payload || memory || {};
  const raw = memory?.title || p.title || (p.content || memory?.text || '').split('\n')[0];
  return String(raw || '').replace(/^#+\s*/, '').slice(0, 60) || memory?.id || 'memory';
}

// ── Steer (asst-steer.js) ───────────────────────────────────────────────────
// A turning arrow: the run goes on, another way.
const ICON_STEER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 18v-5a5 5 0 0 1 5-5h11"/><path d="m16 4 4 4-4 4"/></svg>';
const ICON_CLOSE_SMALL = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

/**
 * The one-line steer input under a run card: Enter (its form's submit) sends it to the run (onSubmit(runId, text) →
 * truthy when it went), Esc or Cancel closes it; "Write it in the composer" hands the run (and what was typed) to
 * the composer's target chip instead. Focus goes into the input, and back to the card's Steer button when it closes
 * without sending.
 */
export function openRunSteerInput(card, { t: pageT = null, locale = null, onSubmit = null, onUseComposer = null } = {}) {
  if (!card) return null;
  const existing = card.querySelector(':scope > .asst-run-steer');
  if (existing) { existing.querySelector('input')?.focus(); return existing; }
  const st8 = steerTranslator(pageT, typeof locale === 'function' ? locale() : locale);
  const box = el('form', 'asst-run-steer');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', st8('runSteer'));
  box.innerHTML = `<input type="text" class="asst-run-steer-input" autocomplete="off" spellcheck="true" aria-label="${esc(st8('runSteerPlaceholder'))}" placeholder="${esc(st8('runSteerPlaceholder'))}">`
    + `<button type="submit" class="asst-btn asst-run-steer-send">${esc(st8('runSteerSend'))}</button>`
    + (typeof onUseComposer === 'function' ? `<button type="button" class="asst-tb-btn asst-run-steer-composer" aria-label="${esc(st8('useComposer'))}" data-tooltip="${esc(st8('useComposer'))}">${ICON_STEER}</button>` : '')
    + `<button type="button" class="asst-tb-btn asst-run-steer-cancel" aria-label="${esc(st8('runSteerCancel'))}" data-tooltip="${esc(st8('runSteerCancel'))}">${ICON_CLOSE_SMALL}</button>`;
  const input = box.querySelector('input');
  const close = ({ refocus = true } = {}) => {
    box.remove();
    if (refocus) card.querySelector('[data-action="steer"]')?.focus();
  };
  let sending = false;
  const send = async () => {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    input.disabled = true;
    let ok = false;
    try { ok = await onSubmit?.(card.dataset.runId, text); } catch { ok = false; }
    sending = false;
    input.disabled = false;
    if (ok) close({ refocus: false });
    else input.focus();
  };
  box.addEventListener('submit', (e) => { e.preventDefault(); send(); });
  // Enter is read here, on the input itself, never left to the form's implicit submission: a handler of the page
  // that cancels Enter (a capture-phase keydown of the document, the panel's) would stop that submission silently.
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    send();
  });
  box.addEventListener('keydown', (e) => {
    e.stopPropagation(); // single-letter global keybinds stay out of the input
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  box.addEventListener('click', (e) => e.stopPropagation());
  box.querySelector('.asst-run-steer-cancel').addEventListener('click', () => close());
  box.querySelector('.asst-run-steer-composer')?.addEventListener('click', () => {
    const text = input.value;
    close({ refocus: false });
    onUseComposer(card.dataset.runId, text);
  });
  box._send = send; // tests
  const meta = card.querySelector(':scope > .asst-run-meta');
  if (meta) meta.after(box); else card.appendChild(box);
  input.focus();
  return box;
}

// ── Run cards (shared with the agents dock) ────────────────────────────────

/**
 * buildRunCard(run, { t, providerIcon, providerColor, onFocus, onStop, onRead, onEscalate, compact, result, index })
 * Returns a card element; call updateRunCard(el, run, opts) to refresh it in place.
 */
export function buildRunCard(run, opts = {}) {
  const card = el('div', `asst-run${opts.compact ? ' compact' : ''}`);
  card.dataset.runId = run?.runId || '';
  card.setAttribute('role', 'group');
  card.innerHTML = `
    <span class="asst-run-icon" aria-hidden="true"></span>
    <div class="asst-run-main"><span class="asst-run-title"></span><span class="asst-pill" data-tone="running">${mascotLib.mascotCameoSvg()}<span class="asst-pill-label"></span></span></div>
    <div class="asst-run-actions"></div>
    <div class="asst-run-meta"></div>
  `;
  const actions = card.querySelector('.asst-run-actions');
  const t = (key, fallback) => {
    const v = typeof opts.t === 'function' ? opts.t(key) : undefined;
    return v && v !== key && typeof v === 'string' ? v : fallback;
  };
  const mk = (id, label, icon, handler) => {
    const btn = el('button', 'asst-iconbtn');
    btn.type = 'button';
    btn.dataset.action = id;
    btn.setAttribute('data-tooltip', label);
    btn.setAttribute('aria-label', label);
    btn.innerHTML = icon;
    btn.addEventListener('click', (e) => { e.stopPropagation(); handler?.(card.dataset.runId); });
    actions.appendChild(btn);
    return btn;
  };
  mk('focus', t('assistant.run.focus', 'Focus in sidepanel'), '<svg viewBox="0 0 24 24"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M21 14v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5"/></svg>', opts.onFocus);
  mk('read', t('assistant.run.read', 'Read result'), '<svg viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8M16 17H8"/></svg>', opts.onRead);
  // Steer: a one-line input under the card, sent to this run (asst-steer.js; only while the run is not over).
  if (typeof opts.onSteer === 'function') {
    const st8 = steerTranslator(opts.t, opts.locale);
    mk('steer', st8('runSteer'), ICON_STEER, () => openRunSteerInput(card, { t: opts.t, locale: opts.locale, onSubmit: opts.onSteer, onUseComposer: opts.onSteerInComposer }));
  }
  mk('stop', t('assistant.run.stop', 'Stop run'), '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>', opts.onStop);
  // The agents tray only: a finished run can be removed from it.
  if (typeof opts.onRemove === 'function') mk('remove', t('assistant.run.remove', 'Remove from list'), '<svg viewBox="0 0 24 24"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>', opts.onRemove).hidden = true;
  card._runOpts = opts;
  updateRunCard(card, run, opts);
  return card;
}

export function updateRunCard(card, run, opts = {}) {
  if (!card || !run) return;
  if (card._usageRun?.usageObserved && !run.usageObserved) run = { ...run, usageTokens: card._usageRun.usageTokens, usageFidelity: card._usageRun.usageFidelity, usageObserved: true };
  card._usageRun = run;
  const t = (key, fallback, params) => {
    const v = typeof opts.t === 'function' ? opts.t(key, params) : undefined;
    if (v && v !== key && typeof v === 'string') return v;
    return params ? String(fallback).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? params[k] : `{${k}}`)) : fallback;
  };
  card.dataset.runId = run.runId || card.dataset.runId;
  card.dataset.status = run.status || '';
  const provider = run.provider || 'claude-code';
  const icon = card.querySelector('.asst-run-icon');
  if (icon) {
    const brand = displayProvider(run) || provider;
    icon.innerHTML = typeof opts.providerIcon === 'function' ? (opts.providerIcon(brand) || '') : '';
    const color = typeof opts.providerColor === 'function' ? opts.providerColor(brand) : '';
    if (color) card.style.setProperty('--asst-provider-color', color);
  }
  const title = card.querySelector('.asst-run-title');
  const label = run.title || run.task || run.runId || '';
  if (title) { title.textContent = label; title.title = label; }
  const pill = card.querySelector('.asst-pill');
  if (pill) {
    // What it waits on (a route card, your answer: the stage's own words) > its approval > queued > what a warm
    // worker's last turn ended with > its status (asst-scenes.js runChip).
    const chip = runChip(run, t);
    pill.dataset.tone = chip.tone;
    (pill.querySelector('.asst-pill-label') || pill).textContent = chip.label;
  }
  const meta = card.querySelector('.asst-run-meta');
  if (meta) {
    // One sentence: "GPT-5.5 via Codex, high effort, 1m 35s, $0.21", then what the route and Jev said.
    const bits = [];
    const modelName = run.modelInfo?.label || (run.model ? modelShortName(run.model) : '');
    const who = modelName ? t('assistant.run.via', '{model} via {provider}', { model: modelName, provider: providerShortLabel(provider) }) : providerShortLabel(provider);
    bits.push(`<span class="asst-run-model">${esc(who)}</span>`);
    if (run.accountLabel || (run.accountId && run.accountId !== 'default')) bits.push(`<span>${esc(t('assistant.run.asAccount', 'as {account}', { account: run.accountLabel || run.accountId }))}</span>`);
    if (run.effort) bits.push(`<span>${esc(t('assistant.run.effort', '{effort} effort', { effort: run.effort }))}</span>`);
    const end = isTerminalRunStatus(run.status) ? (run.completedAt || run.updatedAt) : Date.now();
    const elapsed = fmtElapsed(run.startedAt, end);
    if (elapsed) bits.push(`<span class="asst-run-elapsed">${esc(elapsed)}</span>`);
    const cost = fmtCost(run.costUsd);
    if (cost && Number(run.costUsd) > 0) bits.push(`<span class="asst-run-cost">${esc(cost)}</span>`);
    const runTokens = run.usageTokens || run.tokens;
    const usage = runTokens?.total > 0 || run.usageObserved ? formatRunTokens(runTokens, run.usageFidelity || run.tokens?.fidelity, t) : null;
    if (usage) bits.push(`<span class="asst-usage-run-tokens" aria-label="${esc(usage.label)}">${esc(usage.text)}</span>`);
    if (run.currentIteration > 1) bits.push(`<span>${esc(t('assistant.run.turn', 'turn {n}', { n: run.currentIteration }))}</span>`);
    if (run.agentRef) bits.push(`<span>${esc(run.agentRef)}</span>`);
    if (run.route && typeof run.route === 'object') {
      const r = run.route;
      const routeBits = [(r.taskClass ? routeClassLabel(r.taskClass, r.taskClassLabel || r.taskClass, t) : r.taskClassLabel) || t('assistant.routes.task', 'task')];
      if (r.status === 'pending') routeBits.push(t('assistant.routes.state.pending', 'waiting for your choice'));
      else if (r.decidedBy === 'budget' || r.source === 'budget') routeBits.push(t('assistant.routes.budgetDecision', 'budget re-route'));
      else if (r.decidedBy === 'user') routeBits.push(t('assistant.routes.youChose', 'you chose'));
      else if (r.remembered || r.decidedBy === 'remembered') routeBits.push(t('assistant.routes.remembered', 'your saved choice'));
      else if (Number.isFinite(Number(r.confidence))) routeBits.push(`${Math.round(Number(r.confidence) <= 1 ? Number(r.confidence) * 100 : Number(r.confidence))}%`);
      const tip = r.target ? `${t('assistant.routes.routedTo', 'Routed to')} ${routeTargetLabel(r.target, { effort: true })}` : t('assistant.routes.title', 'Model routing');
      bits.push(`<span class="asst-run-route" data-tooltip="${esc(tip)}">⇄ ${esc(routeBits.join(', '))}</span>`);
    }
    if (run.usesComputer) bits.push(`<span class="asst-run-computer">${esc(t('assistant.run.usesComputer', 'uses the computer'))}</span>`);
    // Jev's reading of the result: a "done" its own output does not show, and a status read without a ## Result block.
    const judged = run.lastResult && typeof run.lastResult === 'object' ? run.lastResult : null;
    if (judged?.unverifiedClaim) {
      const tip = t('assistant.run.unverifiedTip', 'Reported done, but {evidence}. Verify before relying on it.', { evidence: String(judged.unverifiedClaim.evidence || '') });
      bits.push(`<span class="asst-run-unverified" data-tooltip="${esc(tip)}" style="color:var(--asst-warn)">${esc(t('assistant.run.unverified', 'unverified'))}</span>`);
    }
    if (judged?.source === 'jev') bits.push(`<span class="asst-run-jev">${esc(t('assistant.run.statusByJev', 'status read by Jev'))}</span>`);
    meta.innerHTML = bits.join('<span class="asst-run-sep">, </span>');
  }
  const finished = isTerminalRunStatus(run.status);
  const removable = isRemovableRun(run);
  const stopBtn = card.querySelector('[data-action="stop"]');
  const removeBtn = card.querySelector('[data-action="remove"]');
  if (stopBtn) { stopBtn.disabled = finished; stopBtn.hidden = removable && !!removeBtn; }
  if (removeBtn) { removeBtn.hidden = !removable; removeBtn.disabled = !removable; }
  const readBtn = card.querySelector('[data-action="read"]');
  if (readBtn) readBtn.disabled = run.status === 'queued';
  const steerBtn = card.querySelector('[data-action="steer"]');
  if (steerBtn) {
    const steerable = canSteerRun(run);
    steerBtn.hidden = !steerable;
    steerBtn.disabled = !steerable;
    if (!steerable) card.querySelector(':scope > .asst-run-steer')?.remove();
  }
  card.classList.toggle('is-steering', isSteering(run));

  // A provider's usage limit stopped it: the waiting card, whose Retry now stands in for "Retry on" the same model.
  const limitShown = syncRunLimit(card, run, opts, t);

  // Escalation offer ("Escalate to ‹label›", or "Retry on ‹label›" after a
  // temporary failure) when the server proposes one; a note without a button
  // when a stronger model would hit the same wall (access, the user's input).
  let esc8 = card.querySelector('.asst-run-escalate');
  const escalationRaw = run.escalation && typeof run.escalation === 'object' ? run.escalation : null;
  const escalation = escalationRaw?.to && !(limitShown && escalationRaw.kind === 'retry') ? escalationRaw : null;
  const needsNote = escalationRaw && escalationRaw.kind === 'none' ? escalationRaw : null;
  const onEscalate = opts.onEscalate || card._runOpts?.onEscalate;
  if (esc8 && esc8.dataset.kind !== (needsNote ? 'note' : 'offer')) { esc8.remove(); esc8 = null; card._escalation = null; }
  if (needsNote) {
    if (!esc8) {
      esc8 = el('div', 'asst-run-escalate');
      esc8.dataset.kind = 'note';
      esc8.innerHTML = '<span class="asst-run-escalate-reason"></span>';
      card.appendChild(esc8);
    }
    const needs = String(needsNote.needs || '').trim();
    const line = needsNote.cause === 'access'
      ? t('assistant.run.needsAccess', 'Needs access: {needs}', { needs })
      : t('assistant.run.needsUser', 'Needs your input: {needs}', { needs });
    esc8.querySelector('.asst-run-escalate-reason').textContent = needs ? line : line.replace(/[:：]\s*$/, '');
  } else if (escalation && typeof onEscalate === 'function' && !escalation.started) {
    const to = escalation.to;
    const retry = escalation.kind === 'retry';
    const toLabel = routeTargetLabel(to) || t('assistant.run.strongerModel', 'a stronger model');
    if (!esc8) {
      esc8 = el('div', 'asst-run-escalate');
      esc8.dataset.kind = 'offer';
      esc8.innerHTML = `<span class="asst-run-escalate-reason"></span><button type="button" class="asst-btn asst-btn-secondary asst-run-escalate-btn"><span class="asst-btn-icon" aria-hidden="true">${ICON_ESCALATE}</span><span class="asst-btn-label"></span></button>`;
      esc8.querySelector('button').addEventListener('click', (e) => {
        e.stopPropagation();
        const btn = e.currentTarget;
        const current = card._escalation;
        if (!current || btn.disabled) return;
        btn.disabled = true;
        Promise.resolve(onEscalate(card.dataset.runId, current.to)).finally(() => { btn.disabled = false; });
      });
      card.appendChild(esc8);
    }
    card._escalation = escalation;
    const reason = retry ? t('assistant.run.retryTransient', 'Temporary failure')
      : { failed: t('assistant.run.escalateFailed', 'Run failed'), blocked: t('assistant.run.escalateBlocked', 'Run is blocked'), no_result: t('assistant.run.escalateNoResult', 'No usable result') }[escalation.reason] || '';
    esc8.querySelector('.asst-run-escalate-reason').textContent = reason;
    esc8.querySelector('.asst-btn-label').textContent = retry
      ? t('assistant.run.retryOn', 'Retry on {label}', { label: toLabel })
      : t('assistant.run.escalateTo', 'Escalate to {label}', { label: toLabel });
  } else if (esc8) {
    esc8.remove();
    card._escalation = null;
  }

  let summary = card.querySelector('.asst-run-summary');
  const result = opts.result ?? run.lastResult ?? null;
  const summaryText = summaryFromResult(result, run);
  if (summaryText) {
    if (!summary) { summary = el('div', 'asst-run-summary'); card.appendChild(summary); }
    summary.textContent = summaryText;
  } else if (summary && !opts.keepSummary) {
    summary.remove();
  }
  updateRunMedia(card, run, { t, lightboxT: opts.t || card._runOpts?.t });
}

/** What Retry now runs a limited run on: the server's same-model retry, else the run's own provider and model. */
function limitRetryTarget(run) {
  const esc = run?.escalation && typeof run.escalation === 'object' ? run.escalation : null;
  if (esc?.kind === 'retry' && esc.to?.provider) return esc.to;
  return { provider: run.provider || 'claude-code', model: run.model || null, effort: run.effort || null, accountId: run.accountId || null };
}

/**
 * A run a provider's usage limit stopped (run.limit, lib/assistant-dispatch.js): the waiting card
 * is registered with the conversation's single bottom dock; a standalone card can own its wait.
 * Retry now runs it again on the same model. Never while running or in the compact agents tray.
 */
function syncRunLimit(card, run, opts, t) {
  const limit = run.limit && typeof run.limit === 'object' ? run.limit : null;
  const tone = runTone(run);
  const show = !opts.compact && !!limit && tone !== 'running' && tone !== 'queued' && !run.removed;
  let wait = card._limitWait || null;
  if (!show) {
    (opts.onLimitWait || card._runOpts?.onLimitWait)?.(run, null);
    if (wait) { wait.destroy(); wait.el.remove(); card._limitWait = null; }
    return false;
  }
  const shared = opts.onLimitWait || card._runOpts?.onLimitWait;
  if (shared) { shared(run, show && !limit.retriedAt && !run.escalation?.started ? limit : null); return show; }
  if (!wait || !wait.el.isConnected) {
    const onEscalate = opts.onEscalate || card._runOpts?.onEscalate;
    wait = createLimitWait({
      t,
      resetsAt: limit.resetsAt || null,
      since: Date.parse(limit.detectedAt || run.completedAt || '') || Date.now(),
      provider: providerShortLabel(run.provider || 'claude-code'),
      onRetry: typeof onEscalate === 'function' ? () => onEscalate(card.dataset.runId, limitRetryTarget(card._usageRun || run)) : null,
    });
    card._limitWait = wait;
    const meta = card.querySelector('.asst-run-meta');
    if (meta) meta.after(wait.el); else card.appendChild(wait.el);
  } else if (limit.resetsAt) {
    wait.update({ resetsAt: limit.resetsAt });
  }
  if (limit.retriedAt || run.escalation?.started) wait.retried();
  return true;
}

const MAX_RUN_MEDIA = 8;

/**
 * Image / video creation: the files the run generated (run.media, served by
 * /api/assistant/runs/:runId/media/:n), right after the summary; a design run's
 * screenshots and images the same way. Images open in the screenshot lightbox;
 * videos play inline. Rebuilt only when the list changes, so a playing video
 * keeps playing across card refreshes.
 */
function updateRunMedia(card, run, { t, lightboxT }) {
  const items = (Array.isArray(run.media) ? run.media : [])
    .filter((m) => m && typeof m.url === 'string' && m.url && (m.kind === 'image' || m.kind === 'video'))
    .slice(0, MAX_RUN_MEDIA);
  let strip = card.querySelector('.asst-run-media');
  if (!items.length) { strip?.remove(); return; }
  const anchor = card.querySelector('.asst-run-summary');
  if (!strip) {
    strip = el('div', 'asst-run-media');
    strip.setAttribute('role', 'list');
    const design = (run.taskClass || run.route?.taskClass) === 'design';
    strip.setAttribute('aria-label', design ? t('assistant.run.designMedia', 'Design screenshots and images') : t('assistant.run.media', 'Generated media'));
  }
  if (anchor ? strip.previousElementSibling !== anchor : strip.parentNode !== card) {
    if (anchor) anchor.after(strip); else card.appendChild(strip);
  }
  const key = items.map((m) => m.url).join('|');
  if (strip.dataset.key === key) return;
  strip.dataset.key = key;
  strip.innerHTML = '';
  for (const m of items) {
    const name = String(m.path || m.url).split(/[\\/]/).pop();
    if (m.kind === 'video') {
      const video = document.createElement('video');
      video.className = 'asst-run-media-video';
      video.setAttribute('role', 'listitem');
      video.controls = true;
      video.preload = 'metadata';
      video.src = m.url;
      video.title = m.path || name;
      video.setAttribute('aria-label', t('assistant.run.mediaVideo', 'Video {name}', { name }));
      strip.appendChild(video);
      continue;
    }
    const btn = el('button', 'asst-run-media-thumb');
    btn.type = 'button';
    btn.setAttribute('role', 'listitem');
    btn.title = m.path || name;
    btn.setAttribute('aria-label', t('assistant.run.mediaOpen', 'Open image {name}', { name }));
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => btn.classList.add('failed'), { once: true });
    img.src = m.url;
    btn.appendChild(img);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openFrameLightbox({ src: m.url, caption: m.path || name, t: lightboxT, returnFocus: btn });
    });
    strip.appendChild(btn);
  }
}

function summaryFromResult(result, run) {
  if (result && typeof result === 'object') {
    const status = result.status ? `[${result.status}] ` : '';
    const text = result.summary || result.text || result.raw || '';
    if (text) return `${status}${String(text).slice(0, 800)}`;
    if (result.status) return `[${result.status}]`;
  } else if (typeof result === 'string' && result.trim()) {
    return result.slice(0, 800);
  }
  if (run?.status === 'failed' && run.error) return String(run.error).slice(0, 400);
  return '';
}

/** Refresh only the elapsed counters (cheap, for timers). */
export function tickRunCard(card, run) {
  if (!card || !run || isTerminalRunStatus(run.status)) return;
  const node = card.querySelector('.asst-run-elapsed');
  const value = fmtElapsed(run.startedAt, Date.now());
  if (node && value) node.textContent = value;
}

// ── Renderer ────────────────────────────────────────────────────────────────

// Activity rack timing (asst-tool-kinds.js decides what a call says).
const WAKE_MS = 350; // a row wakes once its call has run this long
const LINGER_MS = 1200; // the last awake call to finish stays awake this long
const HOLD_MS = 900; // the bubble holds a call at least this long
const THINK_HOLD_MS = 3000; // … and a thinking caption this long
const BURST_MS = 800; // 3+ calls started within this window read "newest ×N"
const STATUS_GAP_MS = 1500; // screen-reader announcements at most this often
const FOLD_MS = 180; // narration collapsing into the stage caption
const COLLAPSE_MS = 260; // the stage folding into the receipt
const FLIP_MS = 320; // the hero flying into the "Thinking" row (--asst-dur-slow)
const HERO_LEAVE_MS = 140; // a parked hero the "Thinking" row did not take over fades out
const MAX_TICKS = 60;
const NARROW_TICKS = 12;
const PREVIEW_LINES = 5;
const THINK_PREVIEW_LINES = 10;
const MAX_DIFF_LINES = 400; // an edit's mini diff draws this many lines; "Show full input" draws the rest
// The empty state's suggestions (asst-panel.js ids) and the kind each one is about.
// A tool result that only says its command went on in the background (OpenCode 2.3): none of the output is in it.
const isBackgroundNotice = (result) => typeof result === 'string' && /^Command moved to the background \(shell ID: /.test(result);
const SUGGESTION_KINDS = { computer: 'computer', web: 'web', shopping: 'shopping', fix: 'edit', skill: 'skill', schedule: 'plan', remember: 'memory' };

/**
 * createRenderer(transcriptEl, hooks)
 * hooks: { t, providerIcon(provider), providerColor(provider), onFocusRun, onStopRun, onReadRun, onEscalateRun,
 *          onSteerRun(runId, text) → truthy when sent, onSteerRunInComposer(runId, text), locale() (asst-steer.js),
 *          onMemoryClick(id), onResult(ev), onInit(ev), onModeChanged(mode), copy(text),
 *          emptySuggestions() → [{ id, label, template }], onSuggestion(template),
 *          brainLabel() → string, onChangeRoutes(), onRouteEvent(ev) → bool (true = handled by an open card),
 *          heroOrigin() → DOMRect | null (where the empty state's character flies in from: the host's placeholder),
 *          onMascotChange() (the character on screen changed: mascot()),
 *          onFollowup(text, meta, card) (a click submits the stamped action or its plain text),
 *          onFollowupOther() ("Something else…": the composer), limitInfo() → the session's limit notice
 *          ({ status, resetsAt } | null), brainProvider() → the brain's provider id, onLimitRetry(text)
 *          (Retry now on the Assistant's own limit card: send `text`), onSwitchProvider(anchorEl, { excludeProvider, retryText })
 *          (Continue with another provider on the Assistant's own limit card: the host opens its own
 *          provider picker anchored on anchorEl and decides what a pick does),
 *          onMotionMark(holderEl, off) (a holder's off-screen mark changed, asst-motion-gate.js: a host that
 *          skips far rows keeps the holder's row plain until the mark is styled),
 *          onRackFolded(rackRow) (a rack's stage has folded and its row was measured: `is-folding` just left
 *          the row, which a host that skips far rows kept plain while it carried it) }
 */
export function createRenderer(transcriptEl, hooks = {}) {
  loadMarked();
  injectRackStyles();
  injectSceneStyles();
  const $msgs = transcriptEl;
  const scopes = new Map(); // parent_tool_use_id → { container, stream, key }
  const runCards = new Map(); // runId → card element
  const stages = new Map(); // runId → its card's worker stage (asst-run-stage.js)
  const runActivity = new Map(); // runId → what its worker does now, compact ({ kind, name, step, at }), while the run lasts
  let unsubStageTick = null;
  const routeLines = new Map(); // routeId → line handle
  const autoRows = new Map(); // traceId → the turn's automation trace row
  let working = null;
  let workingFace = null; // the "Thinking" row's character: { still, rig?, el, target? } (syncWorkingFace)
  // The open card's slot under every row (asst-ask-tail.js): a card that waits on the user is drawn
  // there, above the "Working…" row, until it is answered; rows appended meanwhile go above it.
  const askTail = createAskTail($msgs, { anchor: () => (working?.parentNode === $msgs ? working : null) });
  // The transcript follows its bottom through the shared sidepanel controller (ui-scroll-follow.js), as
  // the Claude, Codex, OpenCode and Maritaca panels do: one follow state, detached only by a real upward
  // movement or wheel/keyboard/touch intent (never by the controller's own scroll events), reattached at
  // the bottom, and a MutationObserver/ResizeObserver watch that follows late layout (an image arriving, a
  // font swap, a highlight pass) and a message area whose height changes. Its writes are instant: the
  // transcript's smooth scroll-behavior is for the reader's own scrolling, not for the follow. A closed
  // side panel's transcript is not laid out: the controller keeps the scroll until the panel is shown.
  const scrollFollow = createStickyScrollController($msgs);
  let followHeld = false; // the empty state is up: nothing follows (holdFollow)
  // A cleared transcript's old offset outlives its rows until the next layout: an empty state drawn now would
  // open part-way down, off its character. Back to the top, when the panel is shown if it is closed (no layout
  // there); rows that arrived meanwhile are the follow's.
  const topGate = createShownGate($msgs, () => {
    if (!followHeld && $msgs.firstElementChild) return;
    try { $msgs.scrollTo({ top: 0, behavior: 'instant' }); } catch { $msgs.scrollTop = 0; }
  });
  let emptyEl = null;
  let hero = null; // the empty state's character: { rig, el, box, parked, leaving, held, dock, egg, target }
  const mcpWarned = new Set();
  let lastErrorText = ''; // a synthetic API-error message's text, so the result does not repeat it
  let turnFrames = []; // computer cards with inline thumbnails in the current turn
  const runInfo = new Map(); // runId → { title, state, provider } from dispatch cards and agent_* results
  let turnActive = false; // between showWorking() and finishTurn()
  let turn = { calls: 0, last: null, errored: false, answerRow: null }; // what the turn did: the mascot's verdict, the announced answer
  let grace = null; // the stage on screen when the result arrived: it waits for the turn's verdict (finishTurn)
  let waiting = null; // a card waits on the user: { id: the tool_use id it holds or null, since } (setWaiting)
  // An approved direct route (synabun.route auto / decided, target.kind 'direct', a class with a scene) lends its
  // class's scene to the racks of the turn it runs in (noteDirectRoute): { routeId, taskClass, turn, rackAt } with
  // `turn` the turnSeq it belongs to, null until a turn takes it (a pick made while no turn runs, or a route the
  // journal's last turn was still running), and `rackAt` the last rack made before it (its racks come after).
  // A route the journal records (`journal`) belongs to the journal's last turn only: the turn the reattach finds
  // running takes it; with none running, that turn is over (it ended with no result) and nothing later takes it.
  let directRoute = null;
  let lastDirect = null; // the last one approved since the user's prompt: a "do it here" continuation turn takes it again
  let turnSeq = 0; // turns this renderer has seen start (showWorking)
  let reattachRunning = null; // what the last reattach said: a turn runs (true), none (false), not asked yet (null)
  // What a turn left for the user to click: follow-up cards under its messages (asst-followups-card.js).
  // The user's next prompt answers them or they go
  // stale, and so does a new turn; live and from the journal alike, so a reload draws the same states.
  const forms = new Map(); // runtime instance ID → row and settlement, even while its DOM module loads
  let uiForms = null; // this socket's capability, negotiated after transcript rehydration
  const offers = new Set(); // { el, set, settle(text) → answered, stale() }
  // The cards the mascot presents (asst-ask.js): follow-ups cards and the question cards the panel appends.
  // The newest one still open is the character on screen (above any stage); see liveAsk / activateRigs.
  const askCards = new Set(); // { el, presenter, isOpen(), onChange, seq }
  let askSeq = 0;
  let lastTextRow = null; // the newest root message since the user's last prompt: the one a guess reads
  // Streamed rows a turn's end sealed, by message id: the message they are can still arrive after that end (a steer
  // or a Stop cut the reply; Claude Code sends the cut message late) and then takes the row's place, never the end.
  const sealedRows = new Map();
  // A steer of the brain read from the journal: drawn where its prompt is (after what the cut turn still sent).
  let pendingSteer = null;
  // The journal's own sealedRows (a replay streams nothing): where each message of the turn being read was drawn, by
  // id, and the messages of the turn a steer cut, whose final can still come after the steer's prompt.
  let journalMsgs = new Map();
  let cutMsgs = new Map();
  let lastAssistantRow = null; // what the newest assistant event drew (the journal keeps where each message is)

  // ── Activity racks ──
  // Every burst of agent work (tool calls, thinking, short narration) is one
  // `.asst-rack`: a stage where the mascot acts out the call it is on, a
  // ledger with one row per tool kind, a receipt once it settles. The state
  // lives on the DOM tail, so the live path and a replayed journal agree.
  const racks = new Set();
  const shoppingCards = new Map(); // request id → its transcript row and current read
  const stepsById = new Map(); // tool_use id → step (updates are idempotent across racks)
  const headers = new WeakMap(); // station header → { rack, st }
  let rackSeq = 0;
  let stepSeq = 0;
  let unsubTick = null;
  // A staged rack's bubble is cut to its stage's width (subjectBudget, fitSubject): when that width
  // changes, the bubble is cut again once it has held still (one pass when a drag ends, never one per
  // frame of it), instead of on the next tick. Heights are not watched.
  const RECUT_SETTLE_MS = 120;
  const stageWidths = new WeakMap(); // stage element → { rack, width }
  const toRecut = new Set();
  let recutTimer = 0;
  // What the stylesheet decides about a bubble (--rk-cut, the line's white-space) changes only with a container
  // query, so only with the stage's width: read once, forgotten when the width changes (here) or the fonts load.
  const styleCache = createStyleCache();
  // A web font that arrives changes every measured width: the next paint of each bubble measures again.
  const onFontsLoaded = () => { styleCache.invalidate(); for (const rack of racks) rack.budgetMemo = null; };
  const fontSet = typeof document !== 'undefined' ? document.fonts : null;
  try { fontSet?.addEventListener?.('loadingdone', onFontsLoaded); } catch { /* no FontFaceSet events */ }
  const stopFontWatch = () => { try { fontSet?.removeEventListener?.('loadingdone', onFontsLoaded); } catch { /* gone */ } };
  // The transcript's loops run only while their holder is on screen (run cards, racks, route lines).
  const motion = createMotionGate({ onMark: hooks.onMotionMark });
  const stageResizes = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
    for (const entry of entries) {
      const seen = stageWidths.get(entry.target);
      if (!seen) continue;
      const width = Math.round(entry.contentRect.width);
      if (seen.width === null) { seen.width = width; continue; } // the first report: the width it was cut at
      if (width === seen.width) continue;
      seen.width = width;
      forgetBubbleStyle(seen.rack);
      toRecut.add(seen.rack);
    }
    if (!toRecut.size) return;
    clearTimeout(recutTimer);
    recutTimer = setTimeout(recutBubbles, RECUT_SETTLE_MS);
  }) : null;
  let muted = false; // inside handleEvent(…, { silent: true }): no motion, no announcements
  let replayDraw = false; // inside handleEvent(…, { replay: true }): a reattach's missed packets (drawn like the journal)
  let clockAt = null; // the journal `at` of the entry being replayed

  // ── What is on screen (dedupe) ──
  // Identities of the events drawn, live or from the journal: SDK uuids, each
  // assistant message's key, its API message id and its tool_use ids. The
  // panel skips an assistant event it drew already; a reattach's buffered
  // replay (planReplay) skips everything the journal snapshot or the live
  // path drew. `snapshot`: the last renderTranscript's exact event copies and
  // its newest `at` / `seq`, for the one replay that follows it.
  const seen = new Set();
  const SEEN_MAX = 5000;
  let snapshot = null;

  const t = (key, fallback, params) => {
    const v = typeof hooks.t === 'function' ? hooks.t(key, params) : undefined;
    if (v && v !== key && typeof v === 'string') return v;
    return params ? String(fallback).replace(/\{(\w+)\}/g, (_, k) => (params[k] != null ? params[k] : `{${k}}`)) : fallback;
  };
  const sayCtx = {
    t,
    runLabel: (step) => runLabel(step),
    runState: (step) => { const ids = stepRunIds(step); return ids.length ? runInfo.get(ids[0])?.state || '' : ''; },
    describeComputer: (input, name) => describeComputerAction(input, name),
  };
  /** What a step says; a call still streaming its input says "…" until the input arrives. */
  const sayOf = (step) => {
    const say = sayCall(step, sayCtx);
    const key = synabunToolName(step.name);
    if (key === 'shopping' || key === 'shopping_extract') say.detail = synabunToolSummary(key, step.input);
    if (step.ghost && step.type === 'call' && !Object.keys(step.input || {}).length) { say.text = '…'; say.detail = '…'; say.segments = null; say.mono = false; say.meta = []; }
    return say;
  };
  // The dock's dismissals (the card's ×) belong to this conversation and survive a reload when the host
  // keeps them (asst-panel.js: storage.js); without one they last as long as the page.
  const limitDock = createLimitDock($msgs, {
    t,
    scope: () => (typeof hooks.limitScope === 'function' ? hooks.limitScope() : ''),
    ...(hooks.limitDismissals ? { dismissals: hooks.limitDismissals } : {}),
  });
  const nowMs = () => (clockAt ?? Date.now());
  const isTimed = () => !muted || clockAt != null;
  const locale = () => (typeof document !== 'undefined' && document.documentElement?.lang) || 'en';

  function reducedMotion() {
    try { return !!isReducedMotion(); } catch { return !!globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches; }
  }
  /** No motion: replay, reduced motion, or the UI is being dragged. */
  const calm = () => muted || reducedMotion() || !!document.body?.classList.contains('ui-interacting');

  function isNearBottom() {
    return $msgs.scrollHeight - $msgs.scrollTop - $msgs.clientHeight < 48;
  }

  // The scroll to the newest row: the shared controller's follow write, on its generation-checked frame.
  // A transcript inside a closed side panel has no layout: scrolling it there read its height, which made
  // the engine lay the whole hidden panel out, at every load and for every row a session added meanwhile.
  // The controller keeps the scroll and makes it when the panel is shown (ui-scroll-follow.js).
  function scrollEnd(force = false) {
    scrollFollow.scrollToBottom({ force });
  }

  // The empty state is not a transcript to follow: its bottom is the starters, and following it when a long
  // draft grows the composer pushed the character out of view (parkHero then has no hero to hand off). The
  // controller is off while it is the only thing here, and the first real row starts the follow, whatever
  // the reader did to the empty state's scroll meanwhile.
  function holdFollow(held) {
    if (followHeld === held) return;
    followHeld = held;
    if (!held) scrollFollow.setFollowing(true);
    scrollFollow.setActive(!held);
  }

  function root() { return { container: $msgs, stream: null, key: null, msgId: null, lastAt: 0 }; }
  const rootScope = root();

  function scopeFor(parentId) {
    if (!parentId) return rootScope;
    let scope = scopes.get(parentId);
    if (scope && (scope.container === $msgs || scope.container.isConnected)) return scope;
    const card = stepsById.get(parentId)?.card || $msgs.querySelector(`.asst-tool[data-tool-id="${CSS.escape(parentId)}"]`);
    let container;
    if (card) {
      container = card.querySelector(':scope > .asst-agent-feed');
      if (!container) { container = el('div', 'asst-agent-feed'); card.appendChild(container); }
    } else {
      container = $msgs;
    }
    scope = { container, stream: null, key: parentId, msgId: null, lastAt: 0 };
    scopes.set(parentId, scope);
    return scope;
  }

  /** The empty state goes; `park` (a turn starts) hands its character over to the "Thinking" row. */
  function hideEmpty({ park = false } = {}) {
    if (!emptyEl) return;
    if (!(park && parkHero())) dropHero();
    closeEmptyMenu();
    emptyEl.remove();
    emptyEl = null;
    holdFollow(false);
  }

  /** A menu opened from the empty state's project picker does not outlive it. */
  function closeEmptyMenu() {
    for (const btn of emptyEl?.querySelectorAll('.asst-empty-project-btn') || []) {
      if (isMenuOpen(btn)) closeMenu();
    }
    hooks.unmountEmptyControls?.();
  }

  // ── The hero ──
  const cssEase = (name, fallback) => {
    try { return getComputedStyle($msgs).getPropertyValue(name).trim() || fallback; } catch { return fallback; }
  };

  function heroTarget(h) {
    return {
      kind: 'hero',
      rig: h.rig,
      el: h.el,
      parked: () => !!h.parked,
      hold(on) { h.held = !!on; },
      restore() { if (hero === h) h.rig.setPose(h.parked ? 'think' : 'idle'); },
    };
  }

  /**
   * Park the hero where it stands, in an overlay of the transcript's parent,
   * so it outlives the empty state for its hand-off. It stays there only
   * until the rows of this task are in (the prompt, "Thinking"): settleHero()
   * then gives it to the "Thinking" row, so it is never drawn over the
   * prompt that took the empty state's place. Not on replay, under reduced
   * motion or while the UI is dragged, and not when it is off screen.
   */
  function parkHero() {
    const h = hero;
    const layer = $msgs.parentElement;
    if (!h?.rig || h.parked || calm() || !layer || !h.el.isConnected) return false;
    const box = h.el.getBoundingClientRect();
    const view = $msgs.getBoundingClientRect();
    if (!box.width || !box.height || box.bottom <= view.top || box.top >= view.bottom) return false;
    if (getComputedStyle(layer).position === 'static') return false;
    const base = layer.getBoundingClientRect();
    const dock = el('div', 'asst-hero-dock');
    dock.setAttribute('aria-hidden', 'true');
    dock.style.left = `${box.left - base.left - layer.clientLeft}px`;
    dock.style.top = `${box.top - base.top - layer.clientTop}px`;
    dock.style.width = `${box.width}px`;
    dock.style.height = `${box.height}px`;
    dock.appendChild(h.el);
    layer.appendChild(dock);
    h.dock = dock;
    h.parked = true;
    if (!h.held) h.rig.setPose('think');
    queueMicrotask(() => settleHero(h));
    mascotChanged();
    return true;
  }

  /**
   * The parked hero's hand-off, once the task that parked it has put its rows
   * in: the "Thinking" row's character flies in from the hero's box and the
   * hero leaves in the same frame. With no such row to take it over (a slash
   * command's echo, a rack already live) it fades out.
   */
  function settleHero(h) {
    if (hero !== h || !h.parked || h.leaving) return;
    if (!workingFree()) { dismissHero(); return; }
    const from = h.el.getBoundingClientRect();
    dropHero(); // the "Thinking" row wears the character now (syncWorkingFace)
    const face = workingFace;
    if (!face?.rig) return;
    const row = working;
    row.classList.add('is-flip');
    const anim = flipFrom(face.el, from);
    const done = () => row.classList.remove('is-flip');
    if (!anim) { done(); return; }
    anim.onfinish = done;
    anim.oncancel = done;
  }

  function dropHero() {
    const h = hero;
    if (!h) return;
    hero = null;
    clearTimeout(h.leaveTimer);
    try { h.rig.destroy(); } catch { /* gone */ }
    h.dock?.remove();
    mascotChanged();
    syncWorkingFace(); // the "Thinking" row may wear the character now
  }

  /** A parked hero the "Thinking" row did not take over leaves: it fades out (at once when calm). */
  function dismissHero() {
    const h = hero;
    if (!h?.parked || h.leaving) return;
    h.leaving = true;
    if (calm() || typeof h.dock.animate !== 'function') { dropHero(); return; }
    const anim = h.dock.animate([{ opacity: 1 }, { opacity: 0 }], { duration: HERO_LEAVE_MS, easing: cssEase('--asst-ease-exit', 'cubic-bezier(.2,0,1,.9)'), fill: 'forwards' });
    anim.onfinish = () => { if (hero === h) dropHero(); };
    h.leaveTimer = setTimeout(() => { if (hero === h) dropHero(); }, HERO_LEAVE_MS + 120);
  }

  /**
   * FLIP `node` from `from` (a client rect) into its own box: transform and
   * opacity, 320 ms, --asst-ease-emphasized. `fade` starts it transparent (the
   * character was gone for a moment). Returns the animation, or null when calm.
   */
  function flipFrom(node, from, { fade = false } = {}) {
    if (!node || !from?.width || calm() || typeof node.animate !== 'function') return null;
    const to = node.getBoundingClientRect();
    if (!to.width || !to.height) return null;
    const dx = (from.left + from.width / 2) - (to.left + to.width / 2);
    const dy = (from.top + from.height / 2) - (to.top + to.height / 2);
    const s = from.width / to.width;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(s - 1) < 0.01 && !fade) return null;
    return node.animate([
      { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: fade ? 0 : 1 },
      { transform: 'none', opacity: 1 },
    ], { duration: FLIP_MS, easing: cssEase('--asst-ease-emphasized', 'cubic-bezier(.4,.14,.3,1)') });
  }

  /** Triple-click the character: its eyes part and re-form, once per mount. Silent. */
  function wireEgg(h) {
    const hit = (e) => {
      const r = h.el.getBoundingClientRect();
      return hero === h && !h.parked && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    };
    h.box.parentElement?.addEventListener('mousedown', (e) => { if (e.detail > 1 && hit(e)) e.preventDefault(); });
    h.box.parentElement?.addEventListener('click', (e) => {
      if (e.detail !== 3 || h.egg || !hit(e)) return;
      h.egg = true;
      h.rig.react?.('split');
    });
  }

  // ── The character on screen (for the panel's director) ──
  function stageTarget(rack) {
    return {
      kind: 'stage',
      rig: rack.rig,
      el: rack.rig.el,
      hold(on) { rack.held = !!on; },
      restore() { if (rack.rig) { rack.pose = null; poseStage(rack); } },
    };
  }

  /** The newest stage on screen (live, or held for its one-shot). */
  function newestStage() {
    let best = null;
    for (const rack of racks) if (rack.staged && rack.rig && !rack.nested && (!best || rack.id > best.id)) best = rack;
    return best;
  }

  /** The mascot on screen: the hero, else the newest open card's, else the newest stage, else the "Thinking" row's, else none. */
  function visibleMascot() {
    if (hero?.rig) return hero.target;
    const ask = liveAsk();
    if (ask?.presenter?.isLive?.()) return ask.presenter.target;
    return newestStage()?.target || workingFace?.target || null;
  }

  // ── Cards the mascot presents ──
  /**
   * A follow-ups card or a question card (its `_ask`): its face may be the character on screen while it is
   * open. Every ask — a route card too, which has no face — waits at the transcript's bottom until answered.
   */
  function registerAsk(handle) {
    if (!handle?.el || askCards.has(handle)) return;
    handle.seq = (askSeq += 1);
    handle.onChange = () => { askTail.sync(); mascotChanged(); };
    askCards.add(handle);
    askTail.pin(handle);
    mascotChanged();
  }

  /** The newest card with a face that is still open (answers can still be picked): the one whose face is live. */
  function liveAsk() {
    let best = null;
    for (const handle of [...askCards]) {
      if (!handle.el?.isConnected) { askCards.delete(handle); handle.presenter?.destroy?.(); continue; }
      // A route card asks, but has no face of its own: it waits at the bottom without taking the character.
      if (!handle.presenter || !handle.isOpen() || (best && best.seq > handle.seq)) continue;
      best = handle;
    }
    return best;
  }

  function dropAsks() {
    for (const handle of askCards) { try { handle.presenter?.destroy?.(); } catch { /* gone */ } }
    askCards.clear();
    askTail.clear();
  }

  function mascotChanged() {
    activateRigs();
    try { hooks.onMascotChange?.(); } catch { /* the director is gone */ }
  }

  function prune() {
    const rows = $msgs.children;
    while (rows.length > MAX_MESSAGES && rows[0] !== working) {
      for (const record of rows[0]._formRecords || []) {
        dropForm(record);
        forms.delete(record.surfaceId);
      }
      rows[0].remove();
    }
  }

  /** Insert a row before the open cards (if any) and before "Working…", so the indicator stays the last row. */
  function append(node, scope = rootScope, { park = false } = {}) {
    hideEmpty({ park });
    if (scope.container === $msgs) askTail.insert(node);
    else scope.container.appendChild(node);
    if (scope === rootScope) { prune(); askTail.sync(); }
    // Text, a card, a notice…: the parked hero would sit on it. The prompt and a rack leave it to settleHero().
    if (hero?.parked && scope === rootScope && !node._rack && !node.classList.contains('msg-user')) dismissHero();
    if (racks.size) syncRacks();
    scrollEnd();
    return node;
  }

  /**
   * A message row. `props` (its text, message id…) land before the row is
   * appended: append() re-renders the racks, and a live rack looks through
   * one short text row at its tail (liveTail), which it can only do once the
   * row says what it holds.
   */
  function assistantRow(scope, props = null) {
    const row = el('div', 'asst-msg msg-assistant');
    const wrap = el('div', 'asst-msg-content');
    row.appendChild(wrap);
    if (props) Object.assign(row, props);
    append(row, scope);
    return { row, wrap };
  }

  function linkify(container) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const pathRe = /(?:(?:[A-Za-z]:)?(?:[/\\][\w.@\-]+){2,}(?::\d+)?)(?=\s|$|[)"',;])/g;
    for (const node of nodes) {
      if (node.parentElement?.closest('pre, code, a')) continue;
      const text = node.textContent;
      pathRe.lastIndex = 0;
      if (!pathRe.test(text)) continue;
      pathRe.lastIndex = 0;
      const frag = document.createDocumentFragment();
      let last = 0;
      let match;
      while ((match = pathRe.exec(text))) {
        if (match.index > last) frag.appendChild(document.createTextNode(text.slice(last, match.index)));
        const a = el('a', 'file-link', match[0]);
        a.href = '#';
        a.title = t('assistant.copyPath', 'Click to copy path');
        // The click is taken on the transcript (asst-panel.js → ui-file-links.js): the code editor when it
        // can open the path, else the copy a click has always made.
        frag.appendChild(a);
        last = match.index + match[0].length;
      }
      if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
      if (last > 0) node.parentNode.replaceChild(frag, node);
    }
  }

  function renderMarkdownInto(body, text) {
    mdInto(body, text);
    // Every code block gets the shared Copy button (../ui-code-copy.js), also each piece a stream draws.
    decorateCodeBlocks(body);
    // The reading layer all six panels share (../ui-output.js): a table's frame, task items, a diff's lines.
    decorateOutput(body);
    body.querySelectorAll('pre code').forEach((code) => {
      const lang = (code.className || '').replace('language-', '').trim();
      if (lang) code.parentElement.dataset.lang = lang;
    });
    body.querySelectorAll('a[href]').forEach((a) => {
      if (a.classList.contains('file-link')) return;
      if (/^https?:/i.test(a.getAttribute('href') || '')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
    });
    linkify(body);
  }

  /**
   * A message's text without its follow-ups block (asst-followups.js). While it streams, a block
   * being typed stays hidden; once the text is final, the block becomes the card under the row
   * (root messages only: a subagent's offers are not the user's to answer).
   */
  function paintMessage(row, body, text, { streaming = false, scope = rootScope } = {}) {
    let prose = text;
    let blocks = [];
    const ticket = row._uiPaint = (row._uiPaint || 0) + 1;
    if (mayHaveUi(text, streaming) || (row._formRecords?.length && fenceStart.test(text))) {
      if (!uiModule.loaded) {
        renderStreamingMarkdown(body, text.slice(0, text.search(fenceStart)), renderMarkdownInto, { streaming });
        uiModule.load().then(() => {
          if (row.isConnected && row._uiPaint === ticket) paintMessage(row, body, text, { streaming, scope });
        }, () => {
          if (row.isConnected && row._uiPaint === ticket && !streaming) {
            body.textContent = text.slice(0, text.search(fenceStart)) + '\n' + t('assistant.ui.fallback', 'Reply in the message box to continue.');
          }
        });
        return;
      }
      ({ body: prose, blocks } = uiModule.module.splitUiBlocks(text, { streaming }));
    }
    // A malformed form's fallback is text. It cannot introduce a clickable follow-up.
    const split = splitFollowups(prose, { streaming });
    if (blocks.length && split.block) {
      const stampedForm = row._formRecords?.some(record => !record.stale);
      if ((!row._followupId && stampedForm) || !splitFollowups(text).block) split.block = null;
    }
    renderStreamingMarkdown(body, split.body, renderMarkdownInto, { streaming });
    if (!streaming) {
      if ((blocks.length || row._uiSlot) && (row._uiText !== text || row._mountedStamps !== row._formRecords)) {
        for (const record of row._mountedStamps || []) dropForm(record);
        row._uiSlot?.remove();
        row._uiSlot = null;
        row._uiText = text;
        row._mountedStamps = row._formRecords;
        if (blocks.length === 1 && blocks[0].error && row._formRecords?.length === 1) {
          reportFormError(row._formRecords[0], blocks[0].error);
        }
        if (blocks.some(b => !b.error && b.envelopes?.length)) {
          const slot = el('div', 'asst-ui-surfaces');
          body.after(slot);
          row._uiSlot = slot;
          uiModule.module.mountUiBlocks(blocks, slot, scope === rootScope ? row._formRecords || [] : [], {
            t, available: () => uiForms, registerAsk, markdown: renderMarkdownInto,
            onSubmit: hooks.onUiSubmit, onError: reportFormError, onFocusComposer: hooks.onFollowupOther,
          });
        }
      }
      if (scope === rootScope) {
        if (split.block) attachFollowups(row, split.block);
        else if (row._followups?.isOpen()) removeFollowup(row._followups);
      }
    }
  }

  // Register before painting. The journal can deliver the answer or expiry in the same
  // task as the form, before the asynchronous import has constructed a single input.
  function reportFormError(record, error) {
    if (!record.live || record.reported || uiForms !== true) return;
    record.reported = true;
    hooks.onUiError?.(record.surfaceId, error);
  }

  function dropForm(record) {
    if (!record.form) return;
    askCards.delete(record.form);
    record.form.destroy();
    record.form.el.remove();
    record.form = null;
    askTail.sync();
  }

  function registerForms(row, stamps) {
    if (!Array.isArray(stamps) && !row._formRecords) return;
    if (!Array.isArray(stamps)) stamps = [];
    if (row._formRecords?.length === stamps.length && row._formRecords.every((record, i) =>
      record.surfaceId === stamps[i]?.surfaceId && record.declaredId === stamps[i]?.declaredId)) {
      for (const [i, stamp] of stamps.entries()) {
        if (stamp.state !== 'stale') continue;
        row._formRecords[i].stale = true;
        row._formRecords[i].form?.stale();
      }
      return;
    }
    for (const record of row._formRecords || []) {
      if (!stamps.some(s => s?.surfaceId === record.surfaceId)) forms.delete(record.surfaceId);
    }
    row._formRecords = [];
    for (const stamp of stamps) {
      if (!stamp || typeof stamp.surfaceId !== 'string' || typeof stamp.declaredId !== 'string') continue;
      let record = forms.get(stamp.surfaceId);
      if (record?.row.isConnected && record.row !== row) continue;
      if (!record || record.row !== row) record = { surfaceId: stamp.surfaceId, declaredId: stamp.declaredId, row, live: !muted };
      if (stamp.state === 'stale') record.stale = true;
      row._formRecords.push(record);
      forms.set(record.surfaceId, record);
    }
  }

  function setUiForms(value) {
    uiForms = value;
    for (const [id, record] of forms) {
      if (record.row.isConnected) record.form?.setAvailable(value);
      else { record.form?.destroy(); forms.delete(id); }
    }
  }

  function reconcileUiForms(openIds) {
    if (!Array.isArray(openIds)) return;
    const open = new Set(openIds);
    for (const record of forms.values()) {
      if (record.action || open.has(record.surfaceId)) continue;
      record.stale = true;
      record.form?.stale();
    }
  }

  // ── Offers ──
  /**
   * The follow-ups card under a message row: once per row, registered as an open offer, and presented by
   * the mascot (its face is live while it is the newest open card: activateRigs).
   */
  function attachFollowups(row, set) {
    if (!row || !set?.items?.length) return null;
    const previous = row._followups;
    if (previous?.el.isConnected) {
      // A late final message can correct the options in a sealed streaming row.
      // An accepted click must always refer to the choices the user actually saw.
      if (!previous.isOpen() || JSON.stringify(previous.set) === JSON.stringify(set)) return previous;
      removeFollowup(previous);
    }
    // One turn, one card: a set offered earlier in this turn (another text segment between tool calls, a
    // streamed row the final message replaced) is superseded by this one. `offers` holds only this turn's:
    // the user's prompt and a new turn settle and drop the earlier ones (settleOffers), which stay as history.
    supersedeFollowups(row);
    const card = createFollowupsCard(set, {
      t,
      // A card drawn from the journal comes in quietly; a live one with a nod.
      entrance: calm() ? null : 'nod',
      surfaceId: () => row._followupId,
      onSend: (text, meta) => hooks.onFollowup?.(text, meta, card),
      onOther: () => hooks.onFollowupOther?.(),
      onFocusComposer: () => hooks.onFollowupOther?.(),
    });
    row._followups = card;
    card._row = row;
    (row.querySelector('.asst-msg-content') || row).appendChild(card.el);
    offers.add(card);
    registerAsk(card);
    enterRow(card.el);
    scrollEnd();
    return card;
  }

  function removeFollowup(offer) {
    offers.delete(offer);
    askCards.delete(offer);
    offer.destroy();
    if (offer._row._followups === offer) offer._row._followups = null;
    offer.el.remove();
    askTail.sync();
  }

  /** Take out this turn's open follow-ups cards that belong to a row other than `row`. */
  function supersedeFollowups(row) {
    for (const offer of offers) if (offer._row && offer._row !== row) removeFollowup(offer);
  }

  /**
   * A finished turn whose last message still ends in a list of options or an "I can X, or Y" offer,
   * with no block: best-effort items read from the prose. Once per message.
   */
  function guessOffer() {
    const row = lastTextRow;
    if (!row?.isConnected || row._followups || row._guessed || mayHaveUi(row._text, false) || row.classList.contains('asst-msg-error')) return;
    // The turn already offered a set from its block: a guess from the prose would be a second card.
    for (const offer of offers) if (offer._row && offer.el?.isConnected) return;
    row._guessed = true;
    const set = guessFollowups(row._text || '');
    if (set) attachFollowups(row, set);
  }

  /**
   * The user's next prompt reached the transcript (`text`), or a new turn started (no text): every open
   * offer is answered by it or goes stale. A guessed set nobody took leaves: its message says it in words.
   */
  function settleOffers(text = null) {
    for (const offer of [...offers]) {
      offers.delete(offer);
      if (!offer.el?.isConnected) continue;
      const answered = text !== null ? offer.settle(text) : (offer.stale(), false);
      if (!answered && offer.set?.source === 'heuristic') offer.el.remove();
    }
    if (text !== null) lastTextRow = null;
  }

  // The journal and the live settlement address exactly the card the user clicked,
  // even when reattach has already marked the preceding turn's cards stale.
  function settleUiAction(ev) {
    if (!ev?.surfaceId) return false;
    const record = forms.get(ev.surfaceId);
    if (record) {
      if (!ev.sourceComponentId || !ev.actionName || (ev.declaredId && record.declaredId !== ev.declaredId)) return false;
      if (record.form && !record.form.answer(ev)) return false;
      record.action = ev;
      if (!record.stale) { lastTextRow = null; resetPromptState(); }
      return true;
    }
    for (const card of askCards) {
      if (card.surfaceId !== ev.surfaceId || card.state === 'answered') continue;
      const action = followupAction(card.set, ev.context?.indices, ev.context?.text);
      if (!action || action.name !== ev.actionName || action.sourceComponentId !== ev.sourceComponentId) return false;
      card.answer(action.context.indices, action.context.text);
      if (offers.delete(card)) {
        lastTextRow = null;
        resetPromptState();
      }
      return true;
    }
    return false;
  }

  const sameText = (a, b) => String(a ?? '').replace(/\s+/g, ' ').trim().toLowerCase() === String(b ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

  /**
   * A provider's usage limit (asst-limit.js) updates the conversation's single bottom countdown.
   * The reset time is the session's own limit report while live (hooks.limitInfo: the Claude SDK's
   * rate_limit_info), else the one the message names, read from when it was written. Retry now sends one
   * message that retries the blocked work.
   */
  function offerLimitWait(text, { brainError = false, limit = null } = {}) {
    const read = limitFromText(text, { now: nowMs() });
    let info = limit;
    if (!info && !muted) { try { info = hooks.limitInfo?.() || null; } catch { info = null; } }
    const reported = info?.status === 'rejected';
    // The brain's own error while the session's report says the limit holds is that limit, whatever its words.
    if (!read && !(brainError && reported)) return null;
    const resetsAt = reported ? info.resetsAt : read?.resetsAt;
    const retryText = t('assistant.limitWait.continue', 'The usage limit has reset. Retry what was blocked and continue where you left off.');
    let providerId = '';
    try { providerId = hooks.brainProvider?.() || ''; } catch { /* unknown */ }
    const provider = providerId ? providerShortLabel(providerId) : '';
    return limitDock.set('brain', {
      resetsAt, since: nowMs(), provider,
      onRetry: () => { limitDock.set('brain', null); hooks.onLimitRetry?.(retryText); },
      onSwitchProvider: typeof hooks.onSwitchProvider === 'function'
        ? (anchor) => hooks.onSwitchProvider(anchor, { excludeProvider: providerId, retryText })
        : null,
      onClose: () => limitDock.set('brain', null),
    });
  }

  /**
   * The session's limit report changed (assistant:limit): this turn's waiting card counts to its reset time.
   * A report that no longer blocks takes the card away: a warning, or none at all (`null`: the runtime
   * cleared it, as it does when the brain moves to another provider or account). `expired`: the report went
   * because its reset time passed, which the card shows by itself ("Usage limit restored", Retry now): kept.
   */
  function noteLimit(limit, { expired = false } = {}) {
    if (limit?.status === 'rejected') offerLimitWait('', { brainError: true, limit });
    else if (!expired) limitDock.set('brain', null);
  }

  function copyText(text) {
    const value = String(text ?? '');
    if (!value) return;
    if (typeof hooks.copy === 'function') { hooks.copy(value); return; }
    try { navigator.clipboard?.writeText(value)?.catch?.(() => {}); } catch { /* no clipboard */ }
  }

  function copyButton(getText) {
    const btn = el('button', 'asst-copy', t('assistant.rack.copy', 'Copy'));
    btn.type = 'button';
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      copyText(getText());
      btn.textContent = t('assistant.rack.copied', 'Copied');
      setTimeout(() => { btn.textContent = t('assistant.rack.copy', 'Copy'); }, 1200);
    });
    return btn;
  }

  // ── Streaming ──
  // Text streams into a normal row first (it may fold into the rack as
  // narration once a call follows); thinking and calls stream into the rack.
  function ensureStream(scope) {
    if (!scope.stream) scope.stream = { row: null, wrap: null, bodyEl: null, textBuf: '', mdTimer: null, thinkTimer: null, think: null, blockType: null, msgId: scope.msgId || null, claude: false };
    return scope.stream;
  }

  function flushStream(scope) {
    const s = scope.stream;
    if (!s) return;
    if (s.mdTimer) { clearTimeout(s.mdTimer); s.mdTimer = null; }
    if (s.thinkTimer) { clearTimeout(s.thinkTimer); s.thinkTimer = null; }
    if (s.bodyEl && s.textBuf.trim()) paintMessage(s.row, s.bodyEl, s.textBuf, { streaming: true, scope });
    if (s.think) refreshStep(s.think);
  }

  /** A streamed row that stays as the message (no final message replaced it): its text is final now. */
  function sealStreamRow(scope) {
    const s = scope.stream;
    if (!s?.row || !s.bodyEl || !s.textBuf.trim()) return;
    s.row.classList.remove('streaming');
    paintMessage(s.row, s.bodyEl, s.textBuf, { scope });
    s.row._turnSealed = true; // its turn ended: what is drawn after it belongs below the reply
    if (s.msgId) {
      sealedRows.set(s.msgId, { row: s.row, bodyEl: s.bodyEl, scope });
      while (sealedRows.size > 20) sealedRows.delete(sealedRows.keys().next().value);
    }
  }

  /** The stream's text row goes (the final message renders the text again). */
  function dropStreamText(scope) {
    const s = scope.stream;
    if (!s) return;
    if (s.mdTimer) { clearTimeout(s.mdTimer); s.mdTimer = null; }
    s.row?.remove();
    s.row = null; s.wrap = null; s.bodyEl = null; s.textBuf = '';
  }

  function thinkingBlock(text = '') {
    const thinkEl = el('details', 'asst-thinking');
    thinkEl.innerHTML = `<summary><span class="asst-thinking-chev" aria-hidden="true">&#x203A;</span><span>${esc(t('assistant.thinking', 'Thinking'))}</span></summary><div class="asst-thinking-content"></div>`;
    thinkEl.querySelector('.asst-thinking-content').textContent = text;
    return thinkEl;
  }

  function streamThink(scope, s, redacted = false) {
    if (s.think) return s.think;
    const rack = rackFor(scope, { msgId: s.msgId, claude: s.claude });
    s.think = addThink(rack, { text: '', redacted, running: true });
    renderRack(rack);
    scrollEnd();
    return s.think;
  }

  function handleStreamEvent(apiEvent, scope) {
    const type = apiEvent?.type;
    if (type === 'message_start') {
      if (scope.stream?.think?.state === 'running') finishThink(scope.stream.think);
      scope.msgId = apiEvent.message?.id || null;
      scope.stream = null;
      ensureStream(scope);
      return;
    }
    if (type === 'message_stop') {
      // Keep the streamed row until the final `assistant` message replaces it.
      flushStream(scope);
      if (scope.stream?.row) scope.stream.row.classList.remove('streaming');
      return;
    }
    if (type === 'content_block_start') {
      const s = ensureStream(scope);
      s.claude = true; // only the SDK announces blocks
      const cb = apiEvent.content_block;
      s.blockType = cb?.type || null;
      if (s.blockType === 'tool_use' && cb?.id && cb?.name !== 'AskUserQuestion') {
        // A call is a step from its first streamed byte: the rack shows it now.
        if (!stepsById.has(cb.id)) {
          const rack = rackFor(scope, { msgId: s.msgId, claude: true });
          addCall(rack, { id: cb.id, name: cb.name, input: {} }, { ghost: true, extra: { msgId: s.msgId } });
          renderRack(rack);
          scrollEnd();
        }
        return;
      }
      if (s.blockType === 'thinking' || s.blockType === 'redacted_thinking') streamThink(scope, s, s.blockType === 'redacted_thinking');
      return;
    }
    if (type === 'content_block_delta') {
      const s = ensureStream(scope);
      const delta = apiEvent.delta;
      if (!delta) return;
      if (delta.type === 'thinking_delta' && delta.thinking) {
        // Codex and OpenCode send bare thinking deltas (no content_block_start).
        const step = streamThink(scope, s);
        step.text += delta.thinking;
        if (!s.thinkTimer) s.thinkTimer = setTimeout(() => { s.thinkTimer = null; refreshStep(step); if (step.rack.live) paintStage(step.rack); }, STREAM_TICK_MS);
      } else if (delta.type === 'text_delta' && delta.text != null) {
        s.textBuf += delta.text;
        // A row once there is something to show: a follow-ups block on its own is the card, later.
        if (!s.bodyEl && splitFollowups(s.textBuf, { streaming: true }).body.trim()) {
          const { row, wrap } = assistantRow(scope, { _text: s.textBuf, _msgId: s.msgId, _claude: s.claude });
          row.classList.add('streaming');
          noteAnswer(scope, row);
          if (scope === rootScope) lastTextRow = row;
          s.row = row;
          s.wrap = wrap;
          s.bodyEl = el('div', 'asst-md');
          wrap.appendChild(s.bodyEl);
        }
        if (s.row) s.row._text = s.textBuf;
        if (s.bodyEl && !s.mdTimer) {
          s.mdTimer = setTimeout(() => {
            s.mdTimer = null;
            if (!s.bodyEl) return;
            paintMessage(s.row, s.bodyEl, s.textBuf, { streaming: true, scope });
            scrollEnd();
          }, STREAM_TICK_MS);
        }
      }
      return;
    }
    if (type === 'content_block_stop') {
      const s = scope.stream;
      if (s?.bodyEl && s.mdTimer) { clearTimeout(s.mdTimer); s.mdTimer = null; paintMessage(s.row, s.bodyEl, s.textBuf, { streaming: true, scope }); }
      if (s?.think && s.thinkTimer) { clearTimeout(s.thinkTimer); s.thinkTimer = null; refreshStep(s.think); }
    }
  }

  // ── Computer frames ──
  function frameCaption(card) {
    const info = card._computer || {};
    return [info.description, info.app].filter(Boolean).join(' · ');
  }

  function setComputerFrame(card, { thumb, full, size, coordinate, app }) {
    if (!card) return;
    const info = card._computer || (card._computer = {});
    info.thumb = thumb;
    info.full = full || thumb;
    info.size = size || null;
    info.app = app || info.app || '';
    info.marker = size ? markerPercent(coordinate, size) : null;
    let frame = card.querySelector('.asst-computer-frame');
    if (!frame) {
      frame = el('button', 'asst-computer-frame');
      frame.type = 'button';
      frame.innerHTML = '<img alt="" hidden><span class="asst-frame-marker" hidden></span>';
      frame.addEventListener('click', (e) => {
        e.stopPropagation();
        const data = card._computer || {};
        if (!data.full) return;
        openFrameLightbox({ src: data.full, marker: data.marker, caption: frameCaption(card), t: hooks.t, returnFocus: frame });
      });
      const hdr = card.querySelector('.asst-tool-hdr');
      hdr?.after(frame);
    }
    frame.setAttribute('aria-label', t('assistant.computer.openFrameOf', 'Open screenshot: {action}', { action: info.description || t('assistant.computer.frame', 'Screenshot') }));
    if (size?.width && size?.height) frame.style.aspectRatio = `${size.width} / ${size.height}`;
    const mark = frame.querySelector('.asst-frame-marker');
    if (info.marker) { mark.style.left = `${info.marker.x}%`; mark.style.top = `${info.marker.y}%`; mark.hidden = false; } else mark.hidden = true;
    frame.classList.remove('compact');
    const img = frame.querySelector('img');
    swapImage(img, thumb).then((ok) => { if (!ok) frame.classList.add('failed'); });
    if (!turnFrames.includes(card)) turnFrames.push(card);
    while (turnFrames.length > MAX_INLINE_FRAMES) {
      const old = turnFrames.shift();
      const oldFrame = old?.querySelector('.asst-computer-frame');
      if (!oldFrame) continue;
      // Drop the bitmap, keep a small "view frame" button for the lightbox.
      const oldImg = oldFrame.querySelector('img');
      if (oldImg) { oldImg.removeAttribute('src'); oldImg.hidden = true; delete oldImg.dataset.src; }
      oldFrame.classList.add('compact');
      oldFrame.style.aspectRatio = '';
      if (!oldFrame.querySelector('.asst-computer-frame-label')) oldFrame.appendChild(el('span', 'asst-computer-frame-label', t('assistant.computer.viewFrame', 'View screenshot')));
    }
  }

  function imageBlockUrl(content) {
    if (!Array.isArray(content)) return '';
    for (const b of content) {
      if (b?.type !== 'image') continue;
      const src = b.source || {};
      if (src.type === 'base64' && src.data) return `data:${src.media_type || 'image/png'};base64,${src.data}`;
      if (src.type === 'url' && src.url) return src.url;
    }
    return '';
  }

  // ── Full messages ──
  /** A message row: the text of a real message (or narration no call followed yet). */
  function textRow(scope, text, ctx = {}) {
    const { row, wrap } = assistantRow(scope, { _text: text, _msgId: ctx.msgId || null, _followupId: ctx.followupId, _claude: !!ctx.claude });
    const body = el('div', 'asst-md');
    wrap.appendChild(body);
    if (scope === rootScope) registerForms(row, ctx.uiSurfaces);
    paintMessage(row, body, text, { scope });
    noteAnswer(scope, row);
    if (scope === rootScope) lastTextRow = row;
    return row;
  }

  /** The turn's latest message at the root: what the panel announces when the turn ends. */
  function noteAnswer(scope, row) {
    if (scope === rootScope && turnActive && !muted) turn.answerRow = row;
  }

  function renderAssistant(message, scope = rootScope, ev = null) {
    const content = Array.isArray(message?.content) ? message.content : (typeof message?.content === 'string' ? [{ type: 'text', text: message.content }] : []);
    const thinks = content.filter(b => (b?.type === 'thinking' && b.thinking) || b?.type === 'redacted_thinking');
    const texts = content.filter(b => b?.type === 'text' && typeof b.text === 'string');
    const tools = content.filter(b => b?.type === 'tool_use' && b.name !== 'AskUserQuestion'); // AskUserQuestion: a control card
    const ctx = { msgId: message?.id || scope.msgId || null, followupId: ev?.followupId, uiSurfaces: ev?.uiSurfaces, claude: !!ev?.uuid };
    // The final message of a reply a turn's end already sealed (a steer cut it): its text goes into that row, where
    // the reply was, whatever was drawn after it and whatever streams now.
    const sealed = message?.id && scope.stream?.msgId !== message.id ? sealedRows.get(message.id) : null;
    if (sealed && sealed.scope === scope && sealed.row.isConnected && texts.length && !tools.length && !thinks.length) {
      const rawText = texts.map(b => b.text).join('\n');
      if (rawText.trim()) {
        sealed.row._text = rawText;
        sealed.row._followupId = ctx.followupId;
        if (scope === rootScope) registerForms(sealed.row, ctx.uiSurfaces);
        paintMessage(sealed.row, sealed.bodyEl, rawText, { scope });
        (scope.kept ||= new Set()).add(textKey(rawText));
      }
      return sealed.row;
    }
    // Text and thinking replace what was streamed for them. A tool-only message
    // (Codex/OpenCode send each call mid-stream; the SDK one per block) keeps the
    // streamed text as a row and closes it, so later deltas start below.
    const s = scope.stream;
    const liveText = !!s?.textBuf.trim();
    const streamedThink = s?.think || null;
    // The streamed row's place: the message's text row takes it (rows drawn after it, such as a status, stay below).
    // A reply whose turn already ended (a steer or a Stop cut it, its final message came late): the message takes the
    // streamed row's place, above what the end drew ("Interrupted.", the usage line, the steer's notice).
    let slot = null;
    if (s) {
      flushStream(scope);
      if (texts.length && s.row?.isConnected && s.row._turnSealed) slot = s.row.nextElementSibling || null;
      if (texts.length) dropStreamText(scope);
      else if (s.row) {
        s.row.classList.remove('streaming');
        if (!s.wrap.children.length) s.row.remove();
        else if (s.textBuf.trim()) { (scope.kept ||= new Set()).add(textKey(s.textBuf)); sealStreamRow(scope); }
      }
      if (streamedThink && !thinks.length) finishThink(streamedThink);
      scope.stream = null;
    }
    if (!thinks.length && !texts.length && !tools.length) return null;
    let rack = null;
    let row = null;
    if (thinks.length) {
      const text = thinks.map(b => b.thinking || '').join('\n').trim();
      if (streamedThink?.rack.row.isConnected) { finishThink(streamedThink, text); rack = streamedThink.rack; }
      else { rack = rackFor(scope, ctx); addThink(rack, { text, redacted: !text, startedAt: scope.lastAt || nowMs() }); }
    }
    const rawMd = texts.map(b => b.text).join('\n');
    // Codex and OpenCode end a turn by re-sending its latest text; when that text
    // came before the last tool call, the rack (or the row kept above) already has it.
    const alreadyShown = !liveText && !!scope.kept?.has(textKey(rawMd));
    if (alreadyShown && ctx.uiSurfaces && scope === rootScope) {
      const kept = [...scope.container.querySelectorAll('.asst-msg.msg-assistant')].reverse()
        .find(node => node._text && textKey(node._text) === textKey(rawMd));
      if (kept) {
        registerForms(kept, ctx.uiSurfaces);
        paintMessage(kept, kept.querySelector('.asst-md'), rawMd, { scope });
      }
    }
    if (alreadyShown && ctx.followupId) {
      for (const offer of offers) {
        const kept = offer._row;
        if (!kept || textKey(kept._text) !== textKey(rawMd)) continue;
        kept._followupId = ctx.followupId;
        attachFollowups(kept, splitFollowups(rawMd).block);
      }
    }
    if (rawMd.trim() && !alreadyShown) {
      // Short narration directly followed by a call in the same message folds into the rack.
      if (tools.length && !mayHaveUi(rawMd, false) && shouldFoldNarration(rawMd)) {
        rack = rackFor(scope, ctx);
        foldNarration(rack, null, rawMd.trim());
      } else row = textRow(scope, rawMd, ctx);
    }
    if (slot && row && slot.isConnected && slot.parentNode === row.parentNode && slot !== row) slot.before(row);
    const fresh = [];
    for (const block of tools) {
      const known = block.id ? stepsById.get(block.id) : null;
      if (known) updateCall(known, block); else fresh.push(block);
    }
    if (fresh.length) {
      rack = rackFor(scope, ctx);
      for (const block of fresh) addCall(rack, block, { extra: { msgId: ctx.msgId } });
    }
    const touched = new Set([rack, ...tools.map(b => stepsById.get(b.id)?.rack)].filter(Boolean));
    for (const r of touched) renderRack(r);
    scrollEnd();
    return row || rack?.row || null;
  }

  function resultText(content) {
    if (Array.isArray(content)) return content.map(b => (typeof b === 'string' ? b : (b?.text || (b?.type === 'image' ? '[image]' : '') || ''))).join('\n');
    if (typeof content === 'string') return content;
    if (content != null) { try { return JSON.stringify(content, null, 2); } catch { return String(content); } }
    return '';
  }

  function showShoppingRequest(id) {
    let card = shoppingCards.get(id);
    if (!card || !$msgs.contains(card.row)) {
      const row = el('article', 'asst-shopping-card');
      row.dataset.shoppingRequest = id;
      row.tabIndex = 0;
      row.setAttribute('aria-label', t('assistant.shopping.ledger', 'Shopping comparison'));
      row.textContent = t('assistant.shopping.loading', 'Loading shopping comparison…');
      card = { row, read: null, found: false };
      shoppingCards.set(id, card);
      append(row);
    }
    card.read?.abort();
    const read = new AbortController();
    card.read = read;
    const liveTurn = muted || replayDraw ? null : turnSeq;
    // A history window may include many results for this request at once.
    import('./asst-shopping.js').then(async ({ refreshShoppingCard }) => {
      if (read.signal.aborted) return;
      const found = await refreshShoppingCard(card.row, id, t, read.signal);
      if (read.signal.aborted) return;
      if (found && !card.found) {
        card.found = true;
        if (liveTurn === turnSeq && !calm()) {
          const target = visibleMascot();
          const free = (target?.kind === 'stage' && !newestStage()?.held) || (target?.kind === 'working' && !workingFace?.held);
          if (free && target.el.getClientRects?.().length) target.rig.setPose?.('shopping-found', { then: 'idle' });
        }
      }
      scrollEnd();
    }).catch(() => {
      if (!read.signal.aborted) card.row.textContent = t('assistant.shopping.loadError', 'Could not load the shopping comparison.');
    });
  }

  function updateToolResult(ev) {
    const id = ev?.tool_use_id;
    const step = id ? stepsById.get(id) : null;
    if (!step || step.type !== 'call') return;
    const text = resultText(ev.content);
    // The same result again (a replay of what is on screen): nothing changes, not even the clock.
    if (step.state !== 'running' && !step.stale && step.result === text) return;
    const requestId = shoppingRequestId(step.name, text);
    if (requestId) showShoppingRequest(requestId);
    step.result = text;
    step.stale = false;
    let outcome = callOutcome(step, text, !!ev.is_error, t, ev.detail || null);
    const card = step.card;
    if (step.kind === 'computer' && card?._computer) {
      const parsed = parseComputerResult(text);
      if (parsed.ok === false) outcome = { state: 'error', code: null, detail: parsed.message || parsed.code || '' };
      if (parsed.app) { card._computer.app = parsed.app; step.app = parsed.app; }
      step.computerState = parsed.ok === false ? (parsed.code || t('assistant.tool.error', 'error')) : (parsed.app || t('assistant.tool.done', 'done'));
      const size = parsed.width && parsed.height ? { width: parsed.width, height: parsed.height } : null;
      const input = card._computer.input || {};
      if (parsed.frameId) {
        const urls = frameUrls(parsed.frameId);
        setComputerFrame(card, { thumb: urls.thumb, full: urls.full, size, coordinate: input.coordinate || input.start_coordinate, app: parsed.app });
      } else {
        const inline = imageBlockUrl(ev.content);
        if (inline) setComputerFrame(card, { thumb: inline, full: inline, size, coordinate: input.coordinate, app: parsed.app });
      }
    }
    step.state = outcome.state;
    step.detail = outcome.detail || '';
    step.code = outcome.code ?? null;
    step.endedAt = nowMs();
    step.timed = step.timed && isTimed();
    if (step.kind === 'runs') noteAgentResult(text);
    if (step.shell) applyShellOutcome(step);
    refreshStep(step);
    if (step.bodyBuilt) fillCallBody(step);
    if (step.state === 'error') onFailure(step);
    renderRack(step.rack);
    // A subagent that returned settles the racks in its feed; a child's result updates its parent's strip.
    if (step.kind === 'subagent') for (const r of racks) if (r.scope.key === step.id) renderRack(r);
    if (step.parent?.rack) renderRack(step.parent.rack);
  }

  // ── Rack steps ──
  function parentOf(scope) {
    return scope?.key ? stepsById.get(scope.key) || null : null;
  }

  function addCall(rack, block, { ghost = false, extra = null } = {}) {
    const kind = kindOf(block.name, block.input);
    const step = {
      type: 'call', id: block.id || `call-${++stepSeq}`, seq: ++stepSeq, name: block.name || 'tool', kind, key: stationKey(kind, block.name),
      input: canonicalToolInput(block.input), state: 'running', result: '', detail: '', code: null, startedAt: nowMs(), endedAt: 0, progress: 0,
      timed: isTimed(), ghost, stale: false, rack, station: null, card: null, parent: parentOf(rack.scope), bodyBuilt: false,
      ...(extra || {}),
    };
    if (step.state !== 'running' && !step.endedAt) step.endedAt = step.startedAt;
    if (block.id) stepsById.set(block.id, step);
    placeStep(rack, step);
    if (!muted && turnActive && !step.auto) { turn.calls += 1; turn.last = step; }
    if (rack.steps.length === 1 && !muted && turnActive) announce(rack, stepSentence(step, step.state === 'running'));
    if (step.kind === 'shell') syncShell(step); // its command may be known already (a panel that attached mid-run)
    return step;
  }

  // ── A shell call's command (an OpenCode brain: asst-shell-logic.js) ──
  /** What the runtime says about the call's command: the row's state word, its failure, its terminal block. */
  function syncShell(step) {
    const shell = hooks.shells?.forCall?.(step.id) || null;
    if (!shell) return;
    const wasRunning = step.shell?.status === 'running';
    step.shell = shell;
    if (wasRunning && shell.status !== 'running' && step.state !== 'running') step.endedAt = nowMs();
    // OpenCode announces a call before its input: the row and the stage read the command from here then.
    const learned = !commandOf(step.input || {}) && !!shell.command;
    if (learned) step.input = canonicalToolInput({ ...(step.input || {}), command: shell.command });
    applyShellOutcome(step);
    refreshStep(step);
    if (learned && step.bodyBuilt) fillCallBody(step);
    // The turn was told over before its command (a Stop): the row settles now, as it would have at the turn's end.
    if (wasRunning && shell.status !== 'running' && !turnActive) foldShellRows();
    if (shell.status === 'running' && (shell.waited || turnActive)) openForShell(step);
    syncTerminal(step);
  }

  /** A command that failed after its tool call had answered (it went on in the background) fails the call. */
  function applyShellOutcome(step) {
    if (step.state !== 'ok' || !hooks.shells?.failedLate?.(step.shell)) return;
    step.state = 'error';
    step.code = typeof step.shell.exit === 'number' ? step.shell.exit : null;
    onFailure(step);
  }

  /** A running command's output is on screen without a click, unless the reader closed that row. */
  function openForShell(step) {
    const { rack, station: st } = step;
    if (!st || st.userSet || rack.userSet) return;
    if (!st.open) { st.autoOpened = true; setStationOpen(rack, st, true); }
    if (!rack.open && !rack.staged) { rack.autoOpened = true; setRackOpen(rack, true); }
  }

  /** A block exists only while its row is open: a closed row costs no text in the page and no polling. */
  function syncTerminal(step) {
    if (!step.shell || !step.station?.open) {
      if (step.terminal) { step.terminal.dispose(); step.terminal = null; }
      return;
    }
    if (!step.bodyBuilt) buildCallBody(step);
    else if (!step.terminal) fillCallBody(step);
  }

  /** The block of a shell call whose row is open (made once; a rebuilt body takes the same one). */
  function terminalOf(step) {
    if (!step.shell || !step.station?.open || !hooks.shells?.terminal) return null;
    step.terminal ||= hooks.shells.terminal(step.shell.id, {
      onDraw: () => scrollEnd(),
      onGone: () => { if (step.bodyBuilt) fillCallBody(step); },
    });
    return step.terminal;
  }

  /** The turn ended: rows opened for a command fold again, unless one failed or the model still waits for it. */
  function foldShellRows() {
    for (const rack of racks) {
      for (const st of rack.stations.values()) {
        if (!st.autoOpened) continue;
        if (st.userSet || rack.userSet) { st.autoOpened = false; continue; }
        if (st.steps.some(s => s.shell?.status === 'running' && s.shell.waited)) continue;
        st.autoOpened = false;
        if (st.steps.some(s => s.state === 'error')) { if (!rack.open) setRackOpen(rack, true); continue; }
        setStationOpen(rack, st, false);
        if (rack.autoOpened) { rack.autoOpened = false; setRackOpen(rack, false); }
      }
    }
  }

  /** The runtime's word on a command changed (asst-panel.js): its call's row follows, wherever it is. */
  function noteShell(shell) {
    const step = shell?.callID ? stepsById.get(shell.callID) : null;
    if (!step || step.type !== 'call' || step.kind !== 'shell') return;
    syncShell(step);
    renderRack(step.rack);
  }

  /** The final block of a streamed call, or the same block replayed: the step learns its input, nothing is added. */
  function updateCall(step, block) {
    if (block.name) step.name = block.name;
    if (block.input && typeof block.input === 'object' && Object.keys(block.input).length) step.input = canonicalToolInput(block.input);
    step.ghost = false;
    if (step.card?._computer) { step.card._computer.input = step.input; step.card._computer.description = describeComputerAction(step.input, step.name); }
    refreshStep(step);
    if (step.bodyBuilt) fillCallBody(step);
  }

  function addThink(rack, { text = '', redacted = false, running = false, startedAt = null } = {}) {
    const step = {
      type: 'think', id: `think-${++stepSeq}`, seq: stepSeq, name: 'thinking', kind: 'think', key: 'think', input: {}, text, redacted,
      state: running ? 'running' : 'ok', startedAt: startedAt ?? nowMs(), endedAt: running ? 0 : nowMs(), timed: isTimed(),
      stale: false, rack, station: null, card: null, parent: parentOf(rack.scope), bodyBuilt: false,
    };
    placeStep(rack, step);
    return step;
  }

  function finishThink(step, text) {
    if (typeof text === 'string' && text) step.text = text;
    if (!step.text) step.redacted = true;
    if (step.state === 'running') { step.state = 'ok'; step.endedAt = nowMs(); }
    refreshStep(step);
    if (step.bodyBuilt) fillCallBody(step);
    renderRack(step.rack);
  }

  function placeStep(rack, step) {
    rack.steps.push(step);
    rack.timeline.push(step);
    const st = ensureStation(rack, step);
    st.steps.push(step);
    step.station = st;
    step.card = buildCallNode(step);
    st.log.appendChild(step.card);
    if (st.open) buildCallBody(step);
    if (!rack.firstAt) rack.firstAt = step.startedAt;
    if (step.parent) {
      (step.parent.children ||= []).push(step);
      if (step.parent.rack.row.isConnected) renderRack(step.parent.rack);
    }
  }

  // ── Narration ──
  /** The row before `node`, skipping rows on their way out. */
  function prevRow(node) {
    let prev = node?.previousElementSibling || null;
    while (prev && prev.classList.contains('asst-folding')) prev = prev.previousElementSibling;
    return prev;
  }

  /** The scope's last row, skipping "Working…", the open card's slot and rows folding into a rack. */
  function tailRow(scope) {
    let node = scope.container.lastElementChild;
    while (node && (node === working || node === askTail.slot || node.classList.contains('asst-folding'))) node = node.previousElementSibling;
    return node;
  }

  /** A short text row that can still fold into the rack above it (the call after it has not come yet). */
  function narrationCandidate(row) {
    if (!row || row._sealed || typeof row._text !== 'string' || !row.classList.contains('msg-assistant')) return false;
    if (row.classList.contains('asst-msg-error') || row.classList.contains('asst-local-output')) return false;
    return !mayHaveUi(row._text, false) && shouldFoldNarration(row._text);
  }

  function narrationOf(row, ctx = {}) {
    if (!narrationCandidate(row)) return null;
    // Claude: narration folds only into a call of the same assistant message.
    if (ctx.claude && row._claude && ctx.msgId && row._msgId && ctx.msgId !== row._msgId) return null;
    return row._text.trim();
  }

  function usableRack(rack, scope) {
    return !!rack && !rack.closed && rack.scope === scope && rack.row.isConnected;
  }

  /** The rack a new call, thinking block or memory step joins: the tail rack, else a new one; narration just above folds in. */
  function rackFor(scope, ctx = {}) {
    const tail = tailRow(scope);
    if (usableRack(tail?._rack, scope)) return tail._rack;
    const text = tail && !ctx.noFold ? narrationOf(tail, ctx) : null;
    if (text != null) {
      const prev = prevRow(tail);
      const rack = usableRack(prev?._rack, scope) ? prev._rack : createRack(scope);
      foldNarration(rack, tail, text);
      return rack;
    }
    return createRack(scope);
  }

  /** The rack at the end of the scope, looking through one short text row that may still fold into it. */
  function liveTail(scope) {
    let node = tailRow(scope);
    if (node && !node._rack && narrationCandidate(node)) node = prevRow(node);
    return node?._rack || null;
  }

  /** Narration becomes the stage caption and a "said" entry; its row collapses into the rack (instantly on replay). */
  function foldNarration(rack, row, text) {
    const said = { type: 'said', text, at: nowMs(), seq: ++stepSeq };
    rack.said.push(said);
    rack.timeline.push(said);
    (rack.scope.kept ||= new Set()).add(textKey(text));
    if (row) {
      const s = rack.scope.stream;
      if (s?.row === row) { if (s.mdTimer) clearTimeout(s.mdTimer); s.mdTimer = null; s.row = null; s.wrap = null; s.bodyEl = null; s.textBuf = ''; }
      collapseRow(row);
    }
    if (!muted && turnActive) announce(rack, text);
  }

  function collapseRow(row) {
    if (calm() || !row.isConnected || typeof row.animate !== 'function') { row.remove(); return; }
    row.classList.add('asst-folding');
    const h = row.offsetHeight;
    const anim = row.animate(
      [{ height: `${h}px`, opacity: 1 }, { height: '0px', opacity: 0, marginTop: '0px' }],
      { duration: FOLD_MS, easing: 'cubic-bezier(.2,0,.38,.9)', fill: 'forwards' },
    );
    row.style.overflow = 'hidden';
    const done = () => row.remove();
    anim.onfinish = done;
    anim.oncancel = done;
    setTimeout(done, FOLD_MS + 120);
  }

  /** A turn boundary: the tail text is a message for good, and every rack of the scope is closed. */
  function sealScope(scope) {
    const tail = tailRow(scope);
    if (tail && !tail._rack) tail._sealed = true;
    for (const rack of racks) if (rack.scope === scope) rack.closed = true;
  }

  // ── Racks ──
  /**
   * The class whose scene a new rack of this turn shows: an approved direct route this turn runs, else ''. Live, or
   * a reattach's replay of the running turn; never the journal (no turn runs while it is drawn).
   */
  function directSceneClass() {
    return (!muted || replayDraw) && turnActive && directRoute && directRoute.turn === turnSeq ? directRoute.taskClass : '';
  }

  /**
   * A route a turn takes when it starts (a conversation opened again mid-turn, a pick made while no turn ran): the
   * open racks made after it are that turn's work, and show its scene from now on. Settled racks never move.
   */
  function lendRouteScene(route) {
    for (const rack of racks) {
      if (rack.nested || rack.closed || rack.sceneClass || !(rack.id > (route.rackAt ?? Infinity))) continue;
      rack.sceneClass = route.taskClass;
    }
  }

  function createRack(scope) {
    const id = ++rackSeq;
    const nested = scope.container !== $msgs;
    const row = el('div', 'asst-rack');
    row.dataset.state = 'settled';
    row.dataset.view = 'kind';
    row.setAttribute('role', 'group');
    const ledgerId = `asst-rack-${id}-ledger`;
    row.innerHTML = `<div class="asst-rack-stage">
        <div class="asst-rack-set"><div class="asst-rack-face" aria-hidden="true"></div><div class="asst-rack-scene" aria-hidden="true"></div></div>
        <div class="asst-rack-caption"></div>
        <div class="asst-bubble" aria-live="off" hidden><span class="asst-bubble-line"><span class="asst-bubble-verb"></span><span class="asst-bubble-subject" role="button" tabindex="-1" aria-expanded="false"><span class="asst-bubble-text"></span></span><span class="asst-bubble-meta"></span></span><span class="asst-bubble-err" hidden></span></div>
        <div class="asst-rack-sweep" aria-hidden="true"></div>
      </div>
      <button type="button" class="asst-rack-receipt" aria-expanded="false" aria-controls="${ledgerId}"><span class="asst-rack-receipt-face" aria-hidden="true"></span><span class="asst-rack-receipt-text"></span><span class="asst-rack-receipt-failed" hidden></span><span class="asst-rack-receipt-clock"></span><span class="asst-rack-chev" aria-hidden="true">&#x203A;</span></button>
      <div class="asst-rack-view" role="group" aria-label="${esc(t('assistant.rack.view.label', 'Show calls'))}"><button type="button" data-view="kind" aria-pressed="true">${esc(t('assistant.rack.view.kind', 'By kind'))}</button><button type="button" data-view="time" aria-pressed="false">${esc(t('assistant.rack.view.time', 'Timeline'))}</button></div>
      <ol class="asst-rack-ledger" id="${ledgerId}"></ol>
      <div class="asst-rack-status" role="status" aria-live="polite"></div><div class="asst-rack-alert" role="alert"></div>`;
    const q = (sel) => row.querySelector(sel);
    const rack = {
      id, row, scope, nested, closed: false, live: false, staged: false, open: false, view: 'kind', everAwake: false,
      stations: new Map(), steps: [], timeline: [], said: [], firstAt: 0,
      // The direct route's class whose scene the stage shows: set here, or once when a reopened conversation's route
      // resumes (lendRouteScene); a rack never loses its scene.
      sceneClass: nested ? '' : directSceneClass(), sceneId: '', sceneAt: -Infinity,
      stage: { el: q('.asst-rack-stage'), set: q('.asst-rack-set'), face: q('.asst-rack-face'), scene: q('.asst-rack-scene'), caption: q('.asst-rack-caption'), bubble: q('.asst-bubble'), line: q('.asst-bubble-line'), verb: q('.asst-bubble-verb'), subject: q('.asst-bubble-subject'), text: q('.asst-bubble-text'), meta: q('.asst-bubble-meta'), err: q('.asst-bubble-err') },
      receipt: { btn: q('.asst-rack-receipt'), face: q('.asst-rack-receipt-face'), text: q('.asst-rack-receipt-text'), failed: q('.asst-rack-receipt-failed'), clock: q('.asst-rack-receipt-clock'), faceBuilt: false, pose: '', svg: null },
      ledger: q('.asst-rack-ledger'), statusEl: q('.asst-rack-status'), alertEl: q('.asst-rack-alert'), timelineEl: null, timelineSig: '',
      rig: null, target: null, held: false, holdUntil: 0, holdTimer: 0, pose: null, awake: null, awakeKey: null,
      bubble: { step: null, since: 0, key: '', open: false }, stageTimer: 0, clearTimer: 0, foldFrame: 0,
      sr: { last: 0, timer: 0, pending: '' },
    };
    row._rack = rack;
    motion.watch(row); // its sweep, ticks and scene loop only while it is on screen
    rack.receipt.btn.addEventListener('click', () => { rack.userSet = true; setRackOpen(rack, !rack.open); });
    row.querySelector('.asst-rack-view').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-view]');
      if (btn) setRackView(rack, btn.dataset.view);
    });
    rack.ledger.addEventListener('click', (e) => {
      const hdr = e.target.closest('.asst-station-hdr');
      const owner = hdr ? headers.get(hdr) : null;
      if (owner?.rack === rack) { owner.st.userSet = true; setStationOpen(rack, owner.st, !owner.st.open); }
    });
    rack.ledger.addEventListener('keydown', (e) => onLedgerKey(rack, e));
    rack.stage.subject.addEventListener('click', () => setBubbleOpen(rack, !rack.bubble.open));
    rack.stage.subject.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setBubbleOpen(rack, !rack.bubble.open); } });
    racks.add(rack);
    append(row, scope);
    return rack;
  }

  function ensureStation(rack, step) {
    let st = rack.stations.get(step.key);
    if (st) return st;
    const li = el('li', 'asst-station');
    li.dataset.kind = step.kind;
    li.dataset.state = 'idle';
    const logId = `asst-rack-${rack.id}-${step.key.replace(/[^\w-]/g, '_')}`;
    li.innerHTML = `<button type="button" class="asst-station-hdr" aria-expanded="false" aria-controls="${logId}" tabindex="${rack.stations.size ? -1 : 0}"><span class="asst-station-face" aria-hidden="true"></span><span class="asst-station-label"></span><span class="asst-station-agg"></span><span class="asst-station-ticks"></span><span class="asst-station-time"></span></button>${step.kind === 'subagent' ? '<div class="asst-station-sub"></div>' : ''}<ol class="asst-station-log" id="${logId}" hidden></ol>`;
    const q = (sel) => li.querySelector(sel);
    st = {
      key: step.key, kind: step.kind, li, hdr: q('.asst-station-hdr'), face: q('.asst-station-face'), label: q('.asst-station-label'), agg: q('.asst-station-agg'),
      ticks: q('.asst-station-ticks'), time: q('.asst-station-time'), sub: q('.asst-station-sub'), log: q('.asst-station-log'),
      steps: [], open: false, faceMode: '', tickSig: '', tickCount: 0, subSig: '', server: step.kind === 'mcp' ? mcpServerOf(step.name) : '',
    };
    headers.set(st.hdr, { rack, st });
    rack.stations.set(step.key, st);
    rack.ledger.appendChild(li);
    if (!muted && rack.live && typeof li.animate === 'function' && !calm()) li.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: 'cubic-bezier(0,0,.38,.9)' });
    // Screenshots stay in view: the Computer row always lists its calls (their details open with the row).
    if (step.kind === 'computer') st.log.hidden = false;
    return st;
  }

  function setStationOpen(rack, st, open) {
    st.open = !!open;
    st.li.classList.toggle('is-open', st.open);
    st.hdr.setAttribute('aria-expanded', st.open ? 'true' : 'false');
    st.log.hidden = !st.open && st.kind !== 'computer';
    if (st.open) for (const step of st.steps) buildCallBody(step);
    for (const step of st.steps) if (step.kind === 'shell') syncTerminal(step);
    renderStationFace(rack, st);
  }

  function setRackOpen(rack, open) {
    rack.open = !!open;
    rack.row.classList.toggle('is-open', rack.open);
    rack.receipt.btn.setAttribute('aria-expanded', rack.open ? 'true' : 'false');
    // One call: opening the receipt shows the call itself.
    if (rack.open && rack.steps.length === 1) { const st = rack.stations.values().next().value; if (st && !st.open) setStationOpen(rack, st, true); }
    if (rack.open) for (const st of rack.stations.values()) renderStationFace(rack, st);
    if (rack.open && rack.view === 'time') renderTimeline(rack);
  }

  function setRackView(rack, view) {
    rack.view = view === 'time' ? 'time' : 'kind';
    rack.row.dataset.view = rack.view;
    for (const btn of rack.row.querySelectorAll(':scope > .asst-rack-view > button')) btn.setAttribute('aria-pressed', btn.dataset.view === rack.view ? 'true' : 'false');
    if (rack.view === 'time') renderTimeline(rack);
  }

  /** Rows are a roving tab stop: ↑/↓ move, →/← open and close, Home/End jump. */
  function onLedgerKey(rack, e) {
    const hdr = e.target.closest?.('.asst-station-hdr');
    const owner = hdr ? headers.get(hdr) : null;
    if (!owner || owner.rack !== rack) return;
    const list = [...rack.stations.values()].filter(st => st.hdr.getClientRects().length);
    const at = list.indexOf(owner.st);
    let next = null;
    if (e.key === 'ArrowDown') next = list[Math.min(list.length - 1, at + 1)];
    else if (e.key === 'ArrowUp') next = list[Math.max(0, at - 1)];
    else if (e.key === 'Home') next = list[0];
    else if (e.key === 'End') next = list[list.length - 1];
    else if (e.key === 'ArrowRight') { e.preventDefault(); owner.st.userSet = true; if (!owner.st.open) setStationOpen(rack, owner.st, true); return; }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); owner.st.userSet = true; if (owner.st.open) setStationOpen(rack, owner.st, false); return; }
    else return;
    e.preventDefault();
    if (!next) return;
    for (const st of rack.stations.values()) st.hdr.tabIndex = st === next ? 0 : -1;
    next.hdr.focus();
  }

  function setBubbleOpen(rack, open) {
    rack.bubble.open = !!open;
    rack.stage.subject.setAttribute('aria-expanded', rack.bubble.open ? 'true' : 'false');
    rack.bubble.key = '';
    paintBubble(rack, Date.now(), { swap: false });
  }

  /** Live: the burst is the open tail of a running turn, or a call of it is still running. */
  function rackLive(rack) {
    if (!turnActive || !rack.row.isConnected) return false;
    if (rack.steps.some(s => s.state === 'running' && !s.stale)) return true;
    return !rack.closed && liveTail(rack.scope) === rack && scopeBusy(rack.scope);
  }

  /** A subagent's feed is busy until its Agent/Task call has a result. */
  function scopeBusy(scope) {
    if (scope === rootScope || !scope.key) return true;
    const parent = stepsById.get(scope.key);
    return !parent || (parent.state === 'running' && !parent.stale);
  }

  // ── Waiting on a card ──
  /** A card waits on the user (true + the call's tool_use id when known), or none (false). */
  function setWaiting(on, toolUseId = null) {
    const id = on ? (toolUseId ? String(toolUseId) : null) : null;
    if (!on && !waiting) return;
    if (on && waiting && waiting.id === id) return;
    waiting = on ? { id, since: Date.now() } : null;
    for (const rack of [...racks]) if (rack.live || rack.waiting) renderRack(rack);
  }

  /** The rack a waiting card holds: the one with its call, else the newest live stage. */
  function waitingRack() {
    if (!waiting) return null;
    const step = waiting.id ? stepsById.get(waiting.id) : null;
    if (step?.rack?.live && !step.rack.nested && step.rack.row.isConnected) return step.rack;
    let best = null;
    for (const rack of racks) if (rack.live && !rack.nested && rack.row.isConnected && (!best || rack.id > best.id)) best = rack;
    return best;
  }

  /** The call the card holds in `rack`: its own, else the newest one still running. */
  function waitingStep(rack) {
    if (!rack?.waiting) return null;
    const own = waiting?.id ? stepsById.get(waiting.id) : null;
    if (own && own.rack === rack && own.state === 'running' && !own.stale) return own;
    let best = null;
    for (const s of rack.steps) if (s.type === 'call' && s.state === 'running' && !s.stale && (!best || s.startedAt >= best.startedAt)) best = s;
    return best;
  }

  /** The rack's clock: stopped while a card holds it. */
  const rackNow = (rack) => (rack.waiting && rack.waitingSince ? rack.waitingSince : Date.now());

  function renderRack(rack) {
    const { row } = rack;
    if (!row.isConnected) { dropRack(rack); return; }
    const live = rackLive(rack);
    const was = rack.live;
    rack.live = live;
    rack.waiting = live && !rack.nested && !!waiting && waitingRack() === rack;
    rack.waitingSince = rack.waiting ? waiting.since : 0;
    const now = Date.now();
    if (live) evalAwake(rack, now);
    else { rack.awake = null; rack.awakeKey = null; }
    const single = rack.steps.length === 1;
    row.dataset.state = rack.waiting ? 'waiting' : live ? 'live' : 'settled';
    row.classList.toggle('is-live', live);
    row.classList.toggle('is-single', single);
    row.classList.toggle('is-nested', rack.nested);
    if (live && rack.awake) row.dataset.kind = rack.awake.step.kind; else delete row.dataset.kind;
    // A settled stage stays up while it holds for the turn's success or error (holdStage).
    const holding = rack.staged && rack.holdUntil > now;
    setStaged(rack, (live || holding) && !rack.nested && (rack.steps.length > 1 || rack.everAwake));
    for (const st of rack.stations.values()) renderStation(rack, st);
    const sentence = receiptSentence(groupsOf(rack), { t, locale: locale() }); // once per render: receipt and label share it
    renderReceipt(rack, sentence);
    renderRackLabel(rack, sentence);
    if (live) { if (rack.staged) paintStage(rack, now); scheduleStage(rack, now); needTicker(); }
    else if (was) settle(rack);
    // The scene moves while the rack is live, as its sweep does: never while a card holds it, nor once it settled.
    rack.stage.scene.firstElementChild?.toggleAttribute('data-live', live && !rack.waiting);
    if (rack.open && rack.view === 'time') renderTimeline(rack);
    if (working?.isConnected) syncWorkingFace();
  }

  // ── Stage ──
  /** The awake call: the newest one still running that has run 350 ms; else the last awake one to finish, for 1.2 s. */
  function evalAwake(rack, now) {
    // A card holds a call: that call is on stage, whether or not it has run 350 ms.
    const held = waitingStep(rack);
    if (held) {
      held.woke = true;
      rack.awake = { step: held };
      rack.awakeKey = held.key;
      rack.everAwake = true;
      return;
    }
    let best = null;
    for (const s of rack.steps) {
      if (s.state !== 'running' || s.stale || now - s.startedAt < WAKE_MS) continue;
      if (!best || s.startedAt > best.startedAt || (s.startedAt === best.startedAt && s.seq > best.seq)) best = s;
    }
    if (best) best.woke = true;
    else {
      for (const s of rack.steps) if (s.woke && s.endedAt && now - s.endedAt < LINGER_MS && (!best || s.endedAt > best.endedAt)) best = s;
    }
    rack.awake = best ? { step: best } : null;
    rack.awakeKey = best ? best.key : null;
    if (best) rack.everAwake = true;
  }

  function scheduleStage(rack, now) {
    clearTimeout(rack.stageTimer);
    rack.stageTimer = 0;
    if (!rack.live) return;
    let at = Infinity;
    for (const s of rack.steps) {
      if (s.state === 'running' && !s.stale && !s.woke && now - s.startedAt < WAKE_MS) at = Math.min(at, s.startedAt + WAKE_MS);
      if (s.woke && s.endedAt && now - s.endedAt < LINGER_MS) at = Math.min(at, s.endedAt + LINGER_MS);
    }
    if (rack.bubble.pendingAt) at = Math.min(at, rack.bubble.pendingAt);
    if (at === Infinity) return;
    rack.stageTimer = setTimeout(() => { rack.stageTimer = 0; renderRack(rack); }, Math.max(16, at - now + 5));
  }

  function setStaged(rack, staged) {
    if (rack.staged === staged) return;
    rack.staged = staged;
    rack.stage.subject.tabIndex = staged ? 0 : -1;
    if (staged) {
      clearTimeout(rack.clearTimer);
      rack.clearTimer = 0;
      foldMeasured(rack, true); // a fold that was still being measured is over: the stage is back
      rack.row.classList.add('is-staged');
      watchStageWidth(rack, true);
      if (!rack.rig) {
        try { rack.rig = mascotLib.createMascot(rack.stage.face, { width: 144, height: 72, rangeX: 10, rangeY: 7, pose: 'idle', eyes: 'rig' }); } catch { rack.rig = null; }
        rack.pose = null;
        rack.target = rack.rig ? stageTarget(rack) : null;
        if (hero?.parked) dropHero(); // the stage is the character now: a hero still on its way out goes at once
      }
      mascotChanged();
      return;
    }
    // Fold the stage into the receipt; a rack above the viewport folds at once and the scroll position absorbs it.
    // Keyboard focus inside the stage (the bubble, its Copy) moves to the receipt, which takes the stage's place.
    const row = rack.row;
    // From here until the fold has been measured (foldMeasured) the row is laid out for real, wherever it is.
    // A settled rack is skipped off screen (asst-rack-styles.js; as a transcript row, transcript-rows.js), and
    // a skipped box keeps the height it was skipped at: a rack that settled off screen, or left the screen
    // while it folded, stayed as tall as its stage (or half folded) until the reader came back to it.
    row.classList.add('is-folding');
    const focused = rack.stage.el.contains(document.activeElement);
    let above = false;
    if (!calm() && row.isConnected) {
      const box = row.getBoundingClientRect();
      above = box.bottom <= $msgs.getBoundingClientRect().top + 1;
    }
    if (calm() || above) {
      const h = above ? rack.stage.el.offsetHeight : 0;
      row.classList.add('is-instant');
      row.classList.remove('is-staged');
      void row.offsetHeight; // apply without the transition
      row.classList.remove('is-instant');
      if (h) {
        if (scrollFollow.isFollowing()) {
          scrollFollow.scrollToBottom({ immediate: true });
        } else {
          const top = Math.max(0, $msgs.scrollTop - h);
          try { $msgs.scrollTo({ top, behavior: 'instant' }); } catch { $msgs.scrollTop = top; }
        }
      }
    } else {
      row.classList.remove('is-staged');
    }
    if (focused) {
      try { rack.receipt.btn.focus({ preventScroll: true }); } catch { /* not focusable yet */ }
    }
    clearTimeout(rack.clearTimer);
    rack.clearTimer = setTimeout(() => { rack.clearTimer = 0; clearStage(rack); }, calm() || above ? 0 : COLLAPSE_MS);
  }

  /** A folded stage keeps nothing: its rig goes, its texts empty (a settled rack is the same live or replayed). */
  function clearStage(rack) {
    if (rack.staged) return;
    watchStageWidth(rack, false);
    const had = !!rack.rig;
    rack.rig?.destroy?.();
    rack.rig = null;
    rack.target = null;
    rack.held = false;
    rack.pose = null;
    if (had) mascotChanged();
    const s = rack.stage;
    s.face.textContent = '';
    s.scene.textContent = '';
    delete s.el.dataset.scene;
    rack.sceneId = '';
    rack.sceneAt = -Infinity;
    s.caption.textContent = '';
    s.bubble.hidden = true;
    delete s.bubble.dataset.state;
    delete s.bubble.dataset.kind;
    s.verb.textContent = '';
    s.text.textContent = '';
    s.subject.removeAttribute('title');
    s.subject.className = 'asst-bubble-subject';
    s.subject.hidden = false;
    s.subject.setAttribute('aria-expanded', 'false');
    s.meta.textContent = '';
    s.err.textContent = '';
    s.err.hidden = true;
    s.bubble.querySelector('.asst-bubble-copy')?.remove();
    rack.bubble = { step: null, since: 0, key: '', open: false };
    // A settled rack scrolled offscreen (content-visibility: auto) can freeze its
    // fold transitions in WebKit; clear any still-running fold transitions once folded.
    try {
      for (const a of rack.row.getAnimations?.() || []) a.cancel();
      for (const a of s.el.getAnimations?.() || []) a.cancel();
    } catch { /* ignore */ }
    foldMeasured(rack);
  }

  /**
   * The fold is over. Its row stays laid out (`is-folding`) for SETTLE_FRAMES more frames: the first may be the
   * one the fold ended in, so by the last the folded height has been laid out and reported to whoever measures
   * rows (the size a skipped box is given). Then the mark goes and the host is told (`onRackFolded`), so a row
   * it kept plain meanwhile may be skipped again. `now`: the stage is back, the mark goes at once. Nothing is
   * read here, and a page that draws no frame keeps the row laid out until it draws again.
   */
  function foldMeasured(rack, now = false) {
    if (rack.foldFrame) { cancelAnimationFrame(rack.foldFrame); rack.foldFrame = 0; }
    const { row } = rack;
    if (!row.classList.contains('is-folding')) return;
    let left = now || typeof requestAnimationFrame !== 'function' ? 0 : SETTLE_FRAMES;
    const frame = () => {
      rack.foldFrame = 0;
      if (left-- > 0) { rack.foldFrame = requestAnimationFrame(frame); return; }
      row.classList.remove('is-folding');
      if (typeof hooks.onRackFolded === 'function') { try { hooks.onRackFolded(row); } catch { /* the fold stands */ } }
    };
    frame();
  }

  /**
   * One rig of this transcript animates: the hero, else the newest open card
   * the mascot presents (a follow-ups card, a question card: its face is a rig
   * only then, and never while calm), else the newest stage, else the
   * "Thinking" row's. The rule ends at this renderer: every other panel runs
   * its own, so N live sessions show N moving characters.
   */
  function activateRigs() {
    const ask = hero?.rig ? null : liveAsk();
    const askLive = !!ask && !calm();
    for (const handle of askCards) handle.presenter?.setLive?.(askLive && handle === ask);
    const asking = askLive && !!ask.presenter?.isLive?.();
    const newest = hero?.rig || asking ? null : newestStage();
    for (const rack of racks) if (rack.rig) rack.rig.setActive?.(rack === newest);
    hero?.rig?.setActive?.(true);
    workingFace?.rig?.setActive?.(!hero?.rig && !asking && !newest);
  }

  /** The bubble's call: the awake one, else the newest; it holds 900 ms (3 s for thinking) before the next wins. */
  function bubbleTarget(rack) {
    if (rack.awake) return rack.awake.step;
    let best = null;
    for (const s of rack.steps) if (!best || s.startedAt > best.startedAt || (s.startedAt === best.startedAt && s.seq > best.seq)) best = s;
    return best;
  }

  /** Pose options the rig understands: memory recalls or saves, how many subagents run, how far the plan got. */
  function poseOptions(rack, step) {
    if (!step) return undefined;
    if (step.kind === 'memory') return { mode: /remember|reflect/.test(String(step.name).toLowerCase()) ? 'remember' : 'recall' };
    if (step.kind === 'subagent') return { count: Math.max(1, Math.min(3, rack.steps.filter(s => s.kind === 'subagent' && s.state === 'running' && !s.stale).length)) };
    if (step.kind === 'plan') return { ticks: Math.min(3, planState(step.input).done) };
    return undefined;
  }

  /**
   * The bubble's call failed and no call started after it: the stage keeps
   * the error pose (only a success smiles) until the next call begins.
   */
  function failedOnStage(rack) {
    const step = rack.bubble.step;
    if (!step || step.state !== 'error') return null;
    return rack.steps.some(s => s !== step && s.startedAt > (step.endedAt || step.startedAt)) ? null : step;
  }

  /** The stage's character acts out the awake call (idle between calls); a pose the director holds stays. */
  function poseStage(rack) {
    if (!rack.rig || rack.held) return;
    const failed = failedOnStage(rack);
    const step = failed || (rack.awake ? rack.awake.step : null);
    const kind = failed ? 'error' : step ? step.kind : 'idle';
    const opts = failed ? undefined : poseOptions(rack, step);
    const poseKey = `${kind}|${opts ? JSON.stringify(opts) : ''}`;
    if (rack.pose === poseKey) return;
    const wasStep = rack.poseStep;
    rack.rig.setPose?.(kind === 'shop' ? 'shopping' : kind, opts);
    rack.pose = poseKey;
    rack.poseStep = step;
    // A new call answers with a small gesture: the computer clicks, the plan ticks a box.
    if (step && !failed && step !== wasStep && !calm()) {
      if (step.kind === 'computer' && /click/.test(String(step.input?.action || ''))) rack.rig.react?.('click');
      else if (step.kind === 'plan') rack.rig.react?.('pop');
    }
  }

  function paintStage(rack, now) {
    const target = bubbleTarget(rack);
    const shown = rack.bubble.step;
    rack.bubble.pendingAt = 0;
    if (target && target !== shown) {
      const hold = shown?.type === 'think' ? THINK_HOLD_MS : HOLD_MS;
      // A card holding a call takes the bubble at once; otherwise the shown call keeps it its dwell time.
      if (!rack.waiting && shown && shown.rack === rack && now - rack.bubble.since < hold) rack.bubble.pendingAt = rack.bubble.since + hold;
      else { rack.bubble.step = target; rack.bubble.since = now; }
    }
    paintRackScene(rack, now); // before the bubble: the set it sits beside takes the scene's width
    poseStage(rack);
    paintBubble(rack, now, { swap: true });
    paintCaption(rack);
  }

  /**
   * A direct route's rack: the scene under the mascot is the route class's
   * (asst-scenes.js), or the one the bubble's call implies (a browser tool the
   * browser, a computer tool the computer, a web search or a page read
   * research); a scene a call picked holds STAGE_TIMING.sceneDwellMs, as on a
   * run's stage (tickRacks tries again). Nothing for a rack without a route.
   */
  function paintRackScene(rack, now) {
    if (!rack.sceneClass || !rack.staged) return;
    const step = rack.bubble.step;
    const call = step?.type === 'call' ? { kind: step.kind, name: step.name } : null;
    const want = activityScene(call, rack.sceneClass) || sceneOfClass(rack.sceneClass);
    if (want === rack.sceneId) return;
    if (rack.sceneId && now - rack.sceneAt < STAGE_TIMING.sceneDwellMs) return;
    rack.sceneId = want;
    rack.sceneAt = now;
    rack.stage.scene.innerHTML = sceneSvg(want, { live: rack.live && !rack.waiting });
    rack.stage.el.dataset.scene = want;
  }

  function paintCaption(rack) {
    const step = rack.bubble.step;
    const say = step ? sayOf(step) : null;
    const text = (say?.caption) || rack.said[rack.said.length - 1]?.text || '';
    if (rack.stage.caption.textContent !== text) rack.stage.caption.textContent = text;
  }

  /** Same-kind calls beside the bubble's call (one message, or running side by side): "a.js, b.js +1", or a re-read "server.js ×2". */
  function groupedSubject(rack, step) {
    if (step.type !== 'call') return '';
    const running = (x) => x.state === 'running' && !x.stale;
    const peers = step.station.steps.filter(s => s !== step && s.type === 'call' && ((step.msgId && s.msgId === step.msgId) || (running(s) && running(step))));
    return groupSubject(step.kind, [...peers, step], step.station.steps);
  }

  function paintBubble(rack, now, { swap = false } = {}) {
    const s = rack.stage;
    const step = rack.bubble.step;
    if (!step) { s.bubble.hidden = true; return; }
    const say = sayOf(step);
    const running = step.state === 'running' && !step.stale;
    const held = rack.waiting && step === waitingStep(rack);
    const verb = held ? t('assistant.rack.waiting', 'Waiting for you') : verbText(say.verb, running, t);
    const grouped = groupedSubject(rack, step);
    // A thought with no words yet says only "Thinking" (the mascot's thought dots are the one busy sign):
    // the subject's "…" placeholder stays for a call whose input is still streaming.
    const bare = step.type === 'think' && say.text === '…';
    // A command as the stage says it: one "…" however many paths its summary shortens (say.stage).
    const full = bare ? '' : grouped || say.stage || say.text;
    const literal = !grouped && say.full ? say.full : full; // the command as written: the title and the opened bubble
    const open = rack.bubble.open;
    s.bubble.hidden = !full && !verb;
    s.bubble.dataset.state = held ? 'waiting' : running ? 'running' : step.state;
    s.bubble.dataset.kind = step.kind;
    // The numbers first: they share the subject's line, so the cut below measures the room they leave.
    paintBubbleMeta(rack, step, say, now);
    // Narrow stages cut from the head, so the file name (the tail) survives. A small budget keeps a
    // shorter tail (24 chars of it would not fit beside the verb). A subject already cut from its head
    // (a streamed thought's tail) is cut from the head again: one "…", never two.
    const cut = full.startsWith('…') ? 'head' : subjectCut(rack);
    const cutTo = (n) => (open ? literal : cut === 'head' ? headEllipsis(full, n) : middleEllipsis(full, n, Math.min(24, Math.max(8, n - 6))));
    const shownText = bare ? '' : cutTo(subjectBudget(rack, verb, cut));
    const key = `${step.id}|${verb}|${shownText}|${say.muted ? 1 : 0}|${bare ? 1 : 0}`;
    if (key !== rack.bubble.key) {
      const changedStep = !rack.bubble.key.startsWith(`${step.id}|`);
      rack.bubble.key = key;
      const write = () => {
        s.verb.textContent = verb;
        s.subject.className = `asst-bubble-subject${say.mono ? ' is-mono' : ''}${say.muted ? ' is-muted' : ''}`;
        s.subject.hidden = bare;
        const segments = grouped || open ? null : say.segments;
        writeSubject(s.text, segments, shownText);
        // The budget is an estimate (a long token wraps whole to the next line): what the two-line
        // clamp would hide is cut here instead, so the subject is never cut a second time.
        const fitted = open || bare ? shownText : fitSubject(s, shownText, cutTo, segments);
        s.subject.classList.toggle('is-cut', fitted.startsWith('…'));
        if (literal !== fitted || open) s.subject.title = literal; else s.subject.removeAttribute('title');
      };
      if (swap && changedStep && !calm() && typeof s.subject.animate === 'function' && s.text.textContent) {
        s.subject.getAnimations?.().forEach(a => a.cancel());
        const out = s.subject.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 80, easing: 'cubic-bezier(.2,0,1,.9)', fill: 'forwards' });
        out.onfinish = () => {
          write();
          out.cancel();
          s.subject.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: 'cubic-bezier(0,0,.38,.9)' });
        };
      } else write();
    }
    const err = step.state === 'error' ? (step.detail || exitText(step)) : '';
    s.err.hidden = !err;
    if (s.err.textContent !== err) s.err.textContent = err;
    let copy = s.bubble.querySelector('.asst-bubble-copy');
    if (open && (say.copy || full)) {
      if (!copy) { copy = el('button', 'asst-bubble-copy', t('assistant.rack.copy', 'Copy')); copy.type = 'button'; copy.addEventListener('click', (e) => { e.stopPropagation(); const st = rack.bubble.step; copyText(st ? (sayOf(st).copy || sayOf(st).text) : ''); copy.textContent = t('assistant.rack.copied', 'Copied'); setTimeout(() => { copy.textContent = t('assistant.rack.copy', 'Copy'); }, 1200); }); s.bubble.appendChild(copy); }
    } else copy?.remove();
  }

  /**
   * How many characters of subject fit the bubble: two lines of its one
   * text flow, less the verb at the head and the numbers at the end,
   * measured on the laid-out stage. The text is cut in the middle so its
   * tail (the file, the last argument) stays; on a narrow stage from the
   * head (subjectCut).
   */
  function subjectBudget(rack, verb, cut = 'middle') {
    const s = rack.stage;
    // The same inputs give the same budget: the 1 Hz clock tick reuses it instead of measuring the stage again
    // (a measure on the frame's path forces style and layout of whatever the frame dirtied). The key holds every
    // input the measure reads: the stage's width (its ResizeObserver's), the scene beside the mascot, whether the
    // bubble shows, the verb, the clock's length (tabular digits: same length, same width), the running reserve, the cut.
    const seen = stageResizes ? stageWidths.get(s.el) : null;
    const key = seen && seen.width != null
      ? `${seen.width}|${rack.sceneId}|${s.bubble.hidden ? 0 : 1}|${verb}|${s.meta.textContent.length}|${rack.bubble.step?.state === 'running' ? 1 : 0}|${cut}`
      : '';
    if (key && rack.budgetMemo?.key === key) return rack.budgetMemo.value;
    const value = measureSubjectBudget(rack, verb, cut);
    rack.budgetMemo = key ? { key, value } : null;
    return value;
  }

  function measureSubjectBudget(rack, verb, cut) {
    const s = rack.stage;
    const width = s.el.clientWidth;
    if (!width) return 96;
    const face = (s.set || s.face).getBoundingClientRect(); // the mascot's column (with a scene under it, as wide as the scene)
    const bubble = s.bubble.hidden ? null : s.bubble.getBoundingClientRect();
    const beside = !bubble || bubble.left >= face.right - 1;
    const verbPx = Math.max(s.verb.getBoundingClientRect().width, verb.length * 7);
    // The numbers at the end of the line (painted first): a running call keeps a clock's room before it shows.
    const metaPx = s.meta.textContent ? s.meta.getBoundingClientRect().width : 0;
    const numbersPx = Math.max(metaPx, rack.bubble.step?.state === 'running' ? 28 : 0);
    // The bubble's text column: the stage's 14px sides, the notch's 8px, the bubble's 10px sides.
    const column = width - 28 - 8 - 20 - (beside ? face.width + 8 : 0);
    const perLine = Math.max(12, Math.floor(column / 7));
    // Two lines, less what wrapping at token boundaries wastes (a head cut is one tail: close to two full
    // lines, a path's pieces wrapping at its separators); a guess on the generous side, since fitSubject
    // cuts what the clamp would hide or a piece would push past the edge.
    const lines = bubbleStyle(rack, s.line, 'white-space') === 'nowrap' ? 1 : cut === 'head' ? 2 : 1.85;
    const taken = Math.ceil((verbPx + 7 + (numbersPx ? numbersPx + 7 : 0)) / 7);
    return Math.max(24, Math.min(240, Math.floor(perLine * lines) - taken - 1));
  }

  /**
   * A computed style of the bubble, read once while the stage keeps its width (styleCache; the stage's
   * ResizeObserver forgets it). Without a ResizeObserver nothing would say when to forget: read it each time.
   */
  function bubbleStyle(rack, node, prop) {
    if (stageResizes && stageWidths.has(rack.stage.el)) return styleCache.get(node, prop);
    try { return getComputedStyle(node).getPropertyValue(prop).trim(); } catch { return ''; }
  }

  /** The stage's width changed (or the fonts did): its cut, its line's wrap and its budget are read again. */
  function forgetBubbleStyle(rack) {
    styleCache.invalidate(rack.stage.subject);
    styleCache.invalidate(rack.stage.line);
    rack.budgetMemo = null;
  }

  /** 'head' where the stylesheet says so (≤320 px: keep the tail), else 'middle'. Never read per frame: see bubbleStyle. */
  function subjectCut(rack) {
    return bubbleStyle(rack, rack.stage.subject, '--rk-cut') === 'head' ? 'head' : 'middle';
  }

  /**
   * The subject's text, in its segments' spans (a read's dim folder, its
   * bold name). A URL or path in it is one `.asst-bubble-piece` (nowrap) per
   * piece with a <wbr> between them (wrapRuns): it wraps after "/" and at
   * its other separators, never mid-word.
   */
  function writeSubject(node, segments, text) {
    node.textContent = '';
    const segs = Array.isArray(segments) && segments.length && segments.map(x => x.text).join('') === text ? segments : null;
    let end = 0;
    const bounds = segs ? segs.map(seg => [end += seg.text.length, seg.cls]) : [[text.length, null]];
    // text[from, to) into `host`, one span per segment it crosses.
    const put = (host, from, to) => {
      for (const [stop, cls] of bounds) {
        if (from >= to) break;
        if (stop <= from) continue;
        const slice = text.slice(from, Math.min(stop, to));
        host.appendChild(segs ? el('span', cls ? `is-${cls}` : '', slice) : document.createTextNode(slice));
        from += slice.length;
      }
    };
    let at = 0;
    for (const run of wrapRuns(text)) {
      if (!run.pieces) { put(node, at, at += run.text.length); continue; }
      run.pieces.forEach((piece, i) => {
        if (i) node.appendChild(document.createElement('wbr'));
        put(node.appendChild(el('span', 'asst-bubble-piece')), at, at += piece.length);
      });
    }
  }

  /** A path piece wider than what is left of its line: it runs past the line's edge, where the line's overflow hides it. */
  function pieceOverflows(s) {
    const pieces = s.text.getElementsByClassName('asst-bubble-piece');
    if (!pieces.length) return false;
    const right = s.line.getBoundingClientRect().right + 0.5;
    for (const piece of pieces) for (const r of piece.getClientRects()) if (r.right > right) return true;
    return false;
  }

  /**
   * The bubble's subject cut shorter (`cutTo`, six steps at most) until the line's clamp hides none of it
   * (nor the numbers after it) and no path piece runs past its edge; the text it shows.
   */
  function fitSubject(s, text, cutTo, segments) {
    let shown = text;
    let budget = shown.length;
    for (let i = 0; i < 6 && budget > 12 && (s.line.scrollHeight > s.line.clientHeight + 1 || pieceOverflows(s)); i += 1) {
      budget = Math.floor(budget * 0.85);
      shown = cutTo(budget);
      writeSubject(s.text, segments, shown);
    }
    return shown;
  }

  /** How many calls of the rack act on the bubble call's target (itself included): a re-run or re-read reads ×N. */
  function repeatCount(step) {
    if (step.type !== 'call') return 1;
    const key = targetKey(step);
    return key ? step.station.steps.filter(s => s.type === 'call' && targetKey(s) === key).length : 1;
  }

  /** Row 2 of the bubble: numbers in their own tabular spans (time, ×N, counts). */
  function paintBubbleMeta(rack, step, say, now) {
    const meta = rack.stage.meta;
    const parts = [];
    const running = step.state === 'running' && !step.stale;
    // A card holding the call stops its clock where the wait began.
    const clock = rack.waiting && step === waitingStep(rack) ? rack.waitingSince : now;
    const ms = running ? Math.max((step.progress || 0) * 1000, clock - step.startedAt) : (step.endedAt && step.timed ? step.endedAt - step.startedAt : null);
    const time = ms != null && (running ? ms >= 1000 : true) ? fmtDuration(ms, t) : '';
    for (const m of say.meta) parts.push(['m', m]);
    if (say.tag) parts.push(['m', say.tag]);
    // A subagent's bubble follows its child: the step the agent is on now.
    if (step.kind === 'subagent' && step.children?.length) {
      const child = step.children.filter(c => c.type === 'call' || (c.state === 'running' && !c.stale)).reduce((a, b) => (!a || b.startedAt >= a.startedAt ? b : a), null);
      if (child) parts.push(['m', middleEllipsis(stepSentence(child, child.state === 'running' && !child.stale, { stage: true }), 60, 24)]);
    }
    // ×N only for the same target again (a re-run, a re-read): a number the ledger agrees with.
    // Other calls in the same 800 ms burst read as a sentence instead.
    const grouped = groupedSubject(rack, step);
    const repeats = repeatCount(step);
    if (repeats >= 2 && !/×\d+$/.test(grouped)) parts.push(['m', `×${repeats}`]);
    else if (repeats < 2 && !grouped) {
      const burst = rack.steps.filter(s => s !== step && s.type === 'call' && step.startedAt - s.startedAt >= 0 && step.startedAt - s.startedAt <= BURST_MS).length;
      if (burst >= 2) parts.push(['m', plural(t, 'assistant.rack.moreSteps', burst, '+1 more step', '+{count} more steps')]);
    }
    const sig = parts.map(p => p[1]).join('\u0001');
    if (meta._sig !== sig) {
      meta._sig = sig;
      meta.textContent = '';
      for (const [, text] of parts) meta.appendChild(el('span', 'asst-bubble-num', text));
      meta._time = null;
    }
    let node = meta._time;
    if (time && !node?.isConnected) { node = el('span', 'asst-bubble-num asst-odo'); meta.appendChild(node); meta._time = node; node._odo = ''; }
    if (node) { if (time) setOdometer(node, time); else { node.remove(); meta._time = null; } }
  }

  /** Digits roll when they change (a tabular odometer); no motion when calm. */
  function setOdometer(node, text) {
    if (node._odo === text) return;
    const prev = node._odo || '';
    node._odo = text;
    if (calm() || prev.length !== text.length) {
      node.textContent = '';
      for (const ch of text) node.appendChild(el('span', 'asst-odo-d', ch));
      return;
    }
    const digits = node.children;
    for (let i = 0; i < text.length; i += 1) {
      const d = digits[i];
      if (!d || d.textContent === text[i]) continue;
      d.textContent = text[i];
      if (/\d/.test(text[i]) && typeof d.animate === 'function') d.animate([{ transform: 'translateY(45%)', opacity: 0.3 }, { transform: 'none', opacity: 1 }], { duration: 140, easing: 'cubic-bezier(0,0,.38,.9)' });
    }
  }

  function settle(rack) {
    clearTimeout(rack.stageTimer);
    rack.stageTimer = 0;
    if (!(rack.holdUntil > Date.now())) rack.rig?.setActive?.(false);
    activateRigs();
    if (!muted) announce(rack, finishSentence(rack));
  }

  const exitText = (step) => (step.code != null ? t('assistant.rack.say.exit', 'exit {code}', { code: step.code }) : '');

  function onFailure(step) {
    const rack = step.rack;
    if (muted) return;
    if (rack.staged && !rack.held) rack.rig?.react?.('wince');
    if (!turnActive) return;
    const detail = step.detail || exitText(step);
    alertRack(rack, t('assistant.rack.sr.failed', '{what} failed{detail}', { what: stepSentence(step, false), detail: detail ? `: ${detail}` : '' }));
  }

  // ── Ledger rows ──
  function stationLabel(st) {
    if (st.kind === 'mcp') return prettyServer(st.server);
    const [key, fallback] = KIND_SPECS[st.kind]?.label || KIND_SPECS.mcp.label;
    return t(key, fallback);
  }

  function renderStation(rack, st) {
    const label = stationLabel(st);
    if (st.label.textContent !== label) st.label.textContent = label;
    const agg = stationAggregate(st.kind, st.steps, { t, server: st.server });
    if (st.agg.textContent !== agg) st.agg.textContent = agg;
    const failed = st.steps.some(s => s.state === 'error');
    const awake = rack.live && rack.awakeKey === st.key;
    st.li.dataset.state = awake ? (rack.waiting ? 'waiting' : 'awake') : failed ? 'failed' : 'idle';
    const held = waitingStep(rack);
    const plan = st.kind === 'plan' ? planTicks(st) : null;
    const sig = plan ? `p${plan.map(s => s.status[0]).join('')}${awake ? 'a' : ''}` : st.steps.map(s => (s.stale ? 'x' : s === held ? 'w' : s.state[0])).join('');
    if (sig !== st.tickSig) paintTicks(rack, st, sig, plan);
    const time = stationTime(st, rack.live, rackNow(rack));
    if (st.time.textContent !== time) st.time.textContent = time;
    st.hdr.setAttribute('aria-label', time ? t('assistant.rack.aria.row', '{label}: {summary}, {time}', { label, summary: agg, time }) : t('assistant.rack.aria.rowUntimed', '{label}: {summary}', { label, summary: agg }));
    if (st.sub) paintSubstrip(rack, st);
    renderStationFace(rack, st);
  }

  /**
   * A row's glyph, built once the row is on screen (live ledger, or an opened
   * receipt): the kind's prop alone, so rows differ at a squint; the awake
   * row wears the eyes (a still face in its kind's pose).
   */
  function renderStationFace(rack, st) {
    if (!(rack.staged || rack.open || (rack.nested && rack.live))) return;
    const mode = rack.live && rack.awakeKey === st.key ? 'eyes' : 'prop';
    if (st.faceMode === mode) return;
    st.faceMode = mode;
    const pose = st.kind === 'shop' ? 'shopping' : st.kind;
    if (mode === 'eyes') mountStill(st.face, pose, KIND_SPECS[st.kind]?.glyph || '#', { staticGlyph: true });
    else mountProp(st.face, pose, KIND_SPECS[st.kind]?.glyph || '#');
  }

  /**
   * A still mini face: the mascot's SVG painted with the pose's still frame
   * (paintMascot + stillFrame), never a rig, so a long transcript registers
   * and observes nothing. Without poses: the plain mascot (receipt) or the
   * kind's glyph (rows). Returns the SVG to repaint, or null.
   */
  function mountStill(host, pose, glyph, { staticGlyph = false, width = 56, height = 28 } = {}) {
    host.textContent = '';
    if (typeof mascotLib.paintMascot === 'function' && typeof mascotLib.stillFrame === 'function') {
      try {
        host.innerHTML = mascotLib.mascotSvg({ width, height, className: 'synabun-mascot asst-still', eyes: 'rig' });
        const svg = host.firstElementChild;
        mascotLib.paintMascot(svg, mascotLib.stillFrame(pose));
        return svg;
      } catch { host.textContent = ''; }
    }
    if (!staticGlyph && typeof mascotLib.mascotSvg === 'function') { host.innerHTML = mascotLib.mascotSvg({ width, height, eyes: 'rig' }); return null; }
    host.appendChild(el('span', 'asst-still-glyph', glyph));
    return null;
  }

  /** A kind's prop alone (synabun-mascot.js mascotPropSvg), else its letter glyph. */
  function mountProp(host, kind, glyph) {
    host.textContent = '';
    if (typeof mascotLib.mascotPropSvg === 'function') {
      try {
        const markup = mascotLib.mascotPropSvg(kind, { width: 24, height: 16, className: 'asst-prop-glyph' });
        if (markup) {
          host.innerHTML = markup;
          mascotLib.paintMascotProp(host.firstElementChild, kind);
          return host.firstElementChild;
        }
      } catch { host.textContent = ''; }
    }
    host.appendChild(el('span', 'asst-still-glyph', glyph));
    return null;
  }

  function repaintStill(svg, pose) {
    try { if (svg) mascotLib.paintMascot(svg, mascotLib.stillFrame(pose)); } catch { /* the SVG is gone */ }
  }

  const TICK_MARK = { error: '✕', neutral: '○' };
  function tickName(step, held = false) {
    const say = sayOf(step);
    const what = String(say.detail ?? say.text ?? '').replace(/^\$ /, '');
    const state = held ? t('assistant.rack.state.waiting', 'waiting for you') : stateWord(step);
    return t('assistant.rack.aria.tick', '{tool}: {what} — {state}', { tool: stepTitle(step), what: middleEllipsis(what, 60, 24), state });
  }

  function tickEl(step, cls = 'asst-tick', held = false) {
    const tick = el('span', cls);
    tick.dataset.state = held ? 'waiting' : step.stale ? 'running' : step.state;
    tick.setAttribute('role', 'img');
    const name = tickName(step, held);
    tick.setAttribute('aria-label', name);
    tick.title = name;
    const mark = TICK_MARK[step.state];
    if (mark && !held) tick.textContent = mark;
    return tick;
  }

  /** "+10": the calls the ticks leave out (the row's log still lists every one), named for screen readers. */
  function overflowTick(count, cls) {
    const more = el('span', `asst-tick-more ${cls}`, `+${count}`);
    more.setAttribute('role', 'img');
    const name = plural(t, 'assistant.rack.aria.earlier', count, 'and 1 earlier call', 'and {count} earlier calls');
    more.setAttribute('aria-label', name);
    more.title = name;
    return more;
  }

  /** A plan row ticks its steps, not its calls: the latest plan's items (done filled, the current one live). */
  function planTicks(st) {
    const last = [...st.steps].reverse().find(s => s.type === 'call' && Object.keys(s.input || {}).length && !/todoread/i.test(s.name));
    const items = last ? planState(last.input).items : [];
    return items.length ? items : null;
  }

  function paintTicks(rack, st, sig, plan = null) {
    const before = st.tickCount || 0;
    st.tickSig = sig;
    const frag = document.createDocumentFragment();
    let count;
    if (plan) {
      count = plan.length;
      const live = rack.live && rack.awakeKey === st.key;
      plan.slice(0, MAX_TICKS).forEach((item, i) => {
        const tick = el('span', 'asst-tick is-step');
        tick.dataset.state = item.status === 'completed' ? 'ok' : item.status === 'in_progress' && live ? 'running' : 'pending';
        tick.setAttribute('role', 'img');
        const state = item.status === 'completed' ? t('assistant.rack.state.done', 'done') : item.status === 'in_progress' ? t('assistant.rack.state.inProgress', 'in progress') : t('assistant.rack.state.pending', 'pending');
        const name = t('assistant.rack.aria.planStep', 'Step {n}: {step} — {state}', { n: i + 1, step: middleEllipsis(item.text, 60, 24), state });
        tick.setAttribute('aria-label', name);
        tick.title = name;
        frag.appendChild(tick);
      });
    } else {
      const list = st.steps;
      count = list.length;
      const held = waitingStep(rack);
      const shown = list.slice(-MAX_TICKS);
      if (list.length > MAX_TICKS) frag.appendChild(overflowTick(list.length - MAX_TICKS, 'is-wide'));
      if (list.length > NARROW_TICKS) frag.appendChild(overflowTick(list.length - NARROW_TICKS, 'is-narrow'));
      shown.forEach((step, i) => {
        const tick = tickEl(step, 'asst-tick', step === held);
        if (shown.length - i > NARROW_TICKS) tick.classList.add('is-old');
        frag.appendChild(tick);
      });
    }
    st.tickCount = count;
    st.ticks.textContent = '';
    st.ticks.appendChild(frag);
    if (!plan && !calm() && rack.live && count > before) {
      const fresh = [...st.ticks.querySelectorAll('.asst-tick')].slice(-(count - before));
      for (const tick of fresh) tick.animate?.([{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: 'cubic-bezier(0,0,.38,.9)' });
    }
  }

  /** Subagents: each agent's own calls as a compact tick strip inside the row. */
  function paintSubstrip(rack, st) {
    const agents = st.steps.filter(s => s.children?.length);
    const sig = agents.map(a => `${a.id}:${a.children.map(c => c.state[0]).join('')}`).join('|');
    if (sig === st.subSig) return;
    st.subSig = sig;
    st.sub.textContent = '';
    for (const agent of agents) {
      const row = el('div', 'asst-sub');
      row.dataset.toolId = agent.id;
      row.appendChild(el('span', 'asst-sub-label', sayOf(agent).text));
      const ticks = el('span', 'asst-sub-ticks');
      const calls = agent.children.filter(c => c.type === 'call');
      if (calls.length > MAX_TICKS) ticks.appendChild(overflowTick(calls.length - MAX_TICKS, 'is-wide'));
      for (const child of calls.slice(-MAX_TICKS)) ticks.appendChild(tickEl(child));
      row.appendChild(ticks);
      st.sub.appendChild(row);
    }
  }

  /** Union of the calls' run time (overlapping calls count once); `now` stops at a card's wait. */
  function spanMs(steps, live, now = Date.now()) {
    const spans = [];
    for (const s of steps) {
      if (!s.timed || !s.startedAt) return null;
      const end = s.endedAt || (live && s.state === 'running' && !s.stale ? now : 0);
      if (!end) continue;
      spans.push([s.startedAt, Math.max(s.startedAt, end)]);
    }
    if (!spans.length) return null;
    spans.sort((a, b) => a[0] - b[0]);
    let total = 0;
    let [from, to] = spans[0];
    for (const [a, b] of spans.slice(1)) {
      if (a > to) { total += to - from; from = a; to = b; } else to = Math.max(to, b);
    }
    return total + (to - from);
  }

  function stationTime(st, live, now = Date.now()) {
    const ms = spanMs(st.steps, live, now);
    return ms == null || (ms < 1000 && st.steps.some(s => s.state === 'running' && !s.stale)) ? '' : fmtDuration(ms, t);
  }

  /** The burst's wall time, first call to last result; unknown when a replayed entry had no timestamp. */
  function rackMs(rack) {
    const steps = rack.steps;
    if (!steps.length || steps.some(s => !s.timed)) return null;
    const start = Math.min(...steps.map(s => s.startedAt));
    const running = steps.some(s => s.state === 'running' && !s.stale);
    if (running && !rack.live) return null;
    const end = running ? Date.now() : Math.max(...steps.map(s => s.endedAt || s.startedAt));
    return Math.max(0, end - start);
  }

  function groupsOf(rack) {
    return [...rack.stations.values()].map(st => ({ kind: st.kind, calls: st.steps, server: st.server }));
  }

  function stepTitle(step) {
    if (step.type === 'think') return t('assistant.rack.kind.think', 'Thinking');
    if (step.kind === 'computer') { const base = computerToolName(step.name) || 'computer'; return t(`assistant.computer.tool.${base}`, COMPUTER_TOOL_TITLES[base] || 'Computer'); }
    // A SynaBun tool by the name every panel gives it ('Bluesky · Post'); any other MCP tool by its words.
    const sbKey = synabunToolName(step.name);
    if (sbKey != null) return synabunToolLabel(sbKey, step.input);
    if (step.kind === 'mcp') return toolWords(step.name);
    return step.name || 'tool';
  }

  function stateWord(step) {
    if (step.state === 'running' && !step.stale) return t('assistant.rack.state.running', 'running');
    if (step.state === 'running') return t('assistant.rack.state.noResult', 'no result');
    if (step.state === 'error') return t('assistant.rack.state.failed', 'failed');
    if (step.state === 'neutral') return t('assistant.rack.state.noMatches', 'no matches');
    return t('assistant.rack.state.done', 'done');
  }

  /** "Running npm test" / "Ran npm test"; `stage`: as the stage bubble says it (say.stage). */
  function stepSentence(step, running, { stage = false } = {}) {
    const say = sayOf(step);
    return `${verbText(say.verb, running, t)} ${String((stage && say.stage) || say.text || '').replace(/^\$ /, '')}`.trim();
  }

  /** The receipt: one call says what it did; a burst says it in one sentence. */
  function renderReceipt(rack, sentence) {
    const r = rack.receipt;
    const single = rack.steps.length === 1 ? rack.steps[0] : null;
    const live = rack.live;
    let sig;
    if (single && single.type === 'think' && !(single.state === 'running' && !single.stale)) {
      sig = `t|${sentence}`;
      if (r._sig !== sig) r.text.textContent = sentence;
    } else if (single) {
      const say = sayOf(single);
      const running = single.state === 'running' && !single.stale;
      const verb = verbText(say.verb, running, t);
      sig = `s|${verb}|${say.text}|${say.mono}`;
      if (r._sig !== sig) {
        r.text.textContent = '';
        r.text.appendChild(el('span', 'asst-rack-receipt-verb', verb));
        if (say.text) {
          r.text.appendChild(document.createTextNode(' '));
          const subject = el('span', `asst-rack-receipt-subject${say.mono ? ' is-mono' : ''}`);
          writeSubject(subject, say.segments, say.text);
          if (say.full) subject.title = say.full;
          r.text.appendChild(subject);
        }
      }
    } else {
      sig = `m|${sentence}`;
      if (r._sig !== sig) r.text.textContent = sentence;
    }
    r._sig = sig;
    const failed = rack.steps.filter(s => s.state === 'error').length;
    r.failed.hidden = !failed;
    const failedText = failed ? t('assistant.rack.failed', '{count} failed', { count: failed }) : '';
    if (r.failed.textContent !== failedText) r.failed.textContent = failedText;
    const ms = live ? null : rackMs(rack);
    const clock = ms != null ? fmtDuration(ms, t) : '';
    if (r.clock.textContent !== clock) r.clock.textContent = clock;
    // The still mini mascot, once the receipt is what the rack shows; it winces when a call failed.
    const pose = failed ? 'error' : 'success';
    if (!r.faceBuilt && !rack.staged && !(rack.nested && live)) {
      r.faceBuilt = true;
      r.pose = pose;
      r.svg = mountStill(r.face, pose, '✓', { width: 64, height: 32 });
    } else if (r.faceBuilt && r.pose !== pose) {
      r.pose = pose;
      repaintStill(r.svg, pose);
    }
  }

  function renderRackLabel(rack, sentence) {
    const single = rack.steps.length === 1 ? rack.steps[0] : null;
    let summary = single && single.type === 'call' ? stepSentence(single, single.state === 'running' && !single.stale) : sentence;
    const failed = rack.steps.filter(s => s.state === 'error').length;
    if (failed) summary = `${summary}, ${t('assistant.rack.failed', '{count} failed', { count: failed })}`;
    const ms = rack.live ? null : rackMs(rack);
    const time = ms != null ? fmtDuration(ms, t) : '';
    if (time) summary = t('assistant.rack.aria.timed', '{summary}, in {time}', { summary, time });
    const label = rack.waiting ? t('assistant.rack.aria.waiting', 'Waiting for you: {summary}', { summary })
      : rack.live ? t('assistant.rack.aria.live', 'Working: {summary}', { summary }) : summary;
    if (rack.row.getAttribute('aria-label') !== label) rack.row.setAttribute('aria-label', label);
  }

  function finishSentence(rack) {
    const calls = rack.steps.filter(s => s.type === 'call').length;
    const what = plural(t, 'assistant.rack.sr.calls', calls, '1 tool call', '{count} tool calls');
    const ms = rackMs(rack);
    const time = ms != null ? fmtDuration(ms, t) : '';
    return time ? t('assistant.rack.sr.done', 'Done: {calls} in {time}', { calls: what, time }) : t('assistant.rack.sr.doneUntimed', 'Done: {calls}', { calls: what });
  }

  /** One polite announcement per rack at most every 1.5 s; the latest text wins. */
  function announce(rack, text) {
    if (muted || !text) return;
    const sr = rack.sr;
    sr.pending = text;
    if (sr.timer) return;
    sr.timer = setTimeout(() => {
      sr.timer = 0;
      sr.last = Date.now();
      if (rack.statusEl.isConnected) rack.statusEl.textContent = sr.pending;
    }, Math.max(0, sr.last + STATUS_GAP_MS - Date.now()));
  }

  function alertRack(rack, text) {
    if (muted || !text || !rack.alertEl.isConnected) return;
    rack.alertEl.textContent = text;
  }

  // ── Timeline ──
  function renderTimeline(rack) {
    let ol = rack.timelineEl;
    if (!ol) { ol = el('ol', 'asst-rack-timeline'); rack.row.insertBefore(ol, rack.statusEl); rack.timelineEl = ol; }
    const sig = rack.timeline.map(e => `${e.seq}${e.state || ''}`).join(',');
    if (sig === rack.timelineSig) return;
    rack.timelineSig = sig;
    // One grid: the verb (right-aligned) · what it acted on (and a state that is not "done") · how long it took.
    // No offset column: a time on the right is always a duration.
    ol.textContent = '';
    for (const entry of rack.timeline) {
      const li = el('li', 'asst-tl');
      li.dataset.type = entry.type;
      if (entry.type === 'said') {
        li.appendChild(el('span', 'asst-tl-said', entry.text));
      } else {
        const say = sayOf(entry);
        const running = entry.state === 'running' && !entry.stale;
        li.dataset.state = entry.state;
        li.appendChild(el('span', 'asst-tl-verb', verbText(say.verb, running, t)));
        const what = el('span', 'asst-tl-what');
        const subject = el('span', `asst-tl-subject${say.mono ? ' is-mono' : ''}`, say.text);
        if (say.full || say.text) subject.title = say.full || say.text;
        what.appendChild(subject);
        if (entry.state !== 'ok') what.appendChild(el('span', 'asst-tl-state', stateWord(entry)));
        li.appendChild(what);
        const dur = entry.endedAt && entry.timed ? fmtDuration(entry.endedAt - entry.startedAt, t) : '';
        li.appendChild(el('span', 'asst-tl-dur', dur));
      }
      ol.appendChild(li);
    }
  }

  // ── Calls inside a row ──
  function buildCallNode(step) {
    const li = el('li', 'asst-tool');
    li.dataset.kind = step.kind;
    li.dataset.state = step.state;
    if (step.type === 'think') { li.classList.add('asst-think'); li.dataset.stepId = step.id; return li; }
    li.dataset.toolId = step.id;
    if (step.kind === 'computer') {
      li.dataset.computer = computerToolName(step.name) || 'computer';
      li._computer = { input: step.input || {}, tool: li.dataset.computer, description: describeComputerAction(step.input || {}, step.name) };
    }
    li.innerHTML = '<div class="asst-tool-hdr"><span class="asst-tool-mark" aria-hidden="true"></span><span class="asst-tool-name"></span><span class="asst-tool-detail"></span><span class="asst-tool-meta"></span><span class="asst-tool-state"></span><span class="asst-tool-time"></span></div>';
    if (step.kind === 'subagent') li.appendChild(el('div', 'asst-agent-feed'));
    step.card = li;
    refreshStep(step);
    return li;
  }

  /** A call row's header (and the rack's clocks) after its input, state or result changed. */
  function refreshStep(step) {
    const li = step.card;
    if (!li) return;
    li.dataset.state = step.state;
    if (step.type === 'think') { if (step.bodyBuilt) fillCallBody(step); return; }
    const say = sayOf(step);
    const q = (sel) => li.querySelector(`:scope > .asst-tool-hdr > ${sel}`);
    q('.asst-tool-name').textContent = stepTitle(step);
    const detail = q('.asst-tool-detail');
    detail.className = `asst-tool-detail${say.mono ? ' is-mono' : ''}`;
    const detailText = say.detail ?? say.text;
    writeSubject(detail, say.detail != null ? null : say.segments, detailText);
    detail.title = say.detail == null && say.full ? say.full : detailText; // a command's title is the line as written
    q('.asst-tool-meta').textContent = step.kind === 'computer' ? '' : say.meta.join(', ');
    let state = '';
    if (step.kind === 'computer' && step.computerState) state = step.computerState;
    else if (step.state === 'running' && !step.stale) state = step.progress >= 1 ? `${step.progress}s` : '';
    else if (step.state === 'error') state = t('assistant.tool.error', 'error');
    else if (step.state === 'neutral') state = t('assistant.rack.state.noMatches', 'no matches');
    else if (step.state === 'ok') state = t('assistant.tool.done', 'done');
    if (step.shell) {
      state = hooks.shells?.label?.(step.shell) || state;
      li.dataset.shell = step.shell.status;
    }
    q('.asst-tool-state').textContent = state;
    q('.asst-tool-time').textContent = step.endedAt && step.timed && step.shell?.status !== 'running' ? fmtDuration(step.endedAt - step.startedAt, t) : '';
  }

  /** Bodies are built on first expand: a replayed history costs a header per call. */
  function buildCallBody(step) {
    if (step.bodyBuilt || !step.card) return;
    step.bodyBuilt = true;
    fillCallBody(step);
  }

  function fillCallBody(step) {
    const li = step.card;
    if (step.type === 'think') {
      li.textContent = '';
      const details = thinkingBlock('');
      details.open = true;
      const content = details.querySelector('.asst-thinking-content');
      previewInto(content, step.redacted && !step.text ? '…' : step.text, THINK_PREVIEW_LINES, details);
      li.appendChild(details);
      return;
    }
    let body = li.querySelector(':scope > .asst-tool-body');
    if (!body) {
      body = el('div', 'asst-tool-body');
      const anchor = li.querySelector(':scope > .asst-computer-frame') || li.querySelector(':scope > .asst-tool-hdr');
      anchor.after(body);
    }
    // Keep a Show toggle's keyboard focus across the rebuild below.
    const refocus = body.contains(document.activeElement) && document.activeElement.classList.contains('asst-reveal');
    // The reader's place in a terminal block survives it too (the block goes back in below).
    const inTerminal = step.terminal?.el.contains(document.activeElement) ? document.activeElement : null;
    body.textContent = '';
    const input = step.input || {};
    const say = sayOf(step);
    // What the call typed and any credential stay masked until this call's Show (never remembered across a replay).
    const red = redactInput(step.name, input, t);
    const hidden = red.hidden.length && !step.revealed ? red.hidden : null;
    switch (step.kind) {
      case 'shell': {
        const cmd = commandOf(input);
        if (cmd) section(body, t('assistant.rack.body.command', 'Command'), cmd, { copy: true });
        break;
      }
      case 'read': {
        const path = input.file_path || input.filePath || input.path || input.notebook_path || '';
        const range = /:\d+(?:-\d+)?$/.exec(say.text)?.[0] || '';
        if (path) section(body, t('assistant.rack.body.file', 'File'), `${path}${range}`, { copy: true, copyText: path });
        break;
      }
      case 'edit': {
        const paths = editPaths(input);
        if (paths.length) section(body, paths.length > 1 ? t('assistant.rack.body.files', 'Files') : t('assistant.rack.body.file', 'File'), paths.join('\n'), { copy: true });
        const diff = editDiff(step.name, input);
        if (diff.length) diffSection(body, diff);
        break;
      }
      case 'plan': {
        const plan = planState(input);
        if (plan.items.length) {
          const list = el('ul', 'asst-plan-list');
          for (const item of plan.items) {
            const row = el('li', 'asst-plan-item', item.status === 'in_progress' && item.active ? item.active : item.text);
            row.dataset.status = item.status;
            list.appendChild(row);
          }
          body.appendChild(list);
        }
        break;
      }
      case 'memory': {
        if (step.memories?.length) { body.appendChild(memoryChips(step.memories)); break; }
        inputSection(body, step, red);
        break;
      }
      default:
        inputSection(body, step, red);
    }
    // A command with a terminal block shows what it printed there; the call's own result is the fallback once
    // OpenCode no longer has that output.
    const terminal = step.kind === 'shell' ? terminalOf(step) : null;
    if (terminal) body.appendChild(terminal.el);
    const outputGone = !!terminal && !!hooks.shells?.view?.(step.shell.id)?.gone;
    if (step.result && step.kind !== 'plan' && (!terminal || (outputGone && !isBackgroundNotice(step.result)))) {
      const output = hidden ? maskEcho(step.result, hidden, t) : step.result;
      section(body, t('assistant.rack.body.output', 'Output'), output, { copy: true });
      // The result only says the command went on, and nobody can read what it printed any more.
      if (!terminal && step.kind === 'shell' && hooks.shells?.supported?.() && isBackgroundNotice(step.result)) {
        body.appendChild(el('div', 'asst-term-note', t('assistant.rack.shell.gone', 'OpenCode no longer keeps the output of this command.')));
      }
    }
    terminal?.show();
    inTerminal?.focus({ preventScroll: true });
    if (!body.children.length) { body.remove(); return; }
    if (refocus) body.querySelector('.asst-reveal')?.focus({ preventScroll: true });
  }

  const json = (value) => { try { return JSON.stringify(value, null, 2); } catch { return String(value); } };

  /** The call's input as JSON; typed values and credentials masked, with this call's Show / Hide. */
  function inputSection(body, step, red) {
    const input = step.input || {};
    if (!Object.keys(input).length) return;
    const masked = red.hidden.length > 0;
    const sec = section(body, t('assistant.rack.body.input', 'Input'), masked && !step.revealed ? json(red.input) : json(input));
    if (masked) sec.querySelector('.asst-tool-sec-head').appendChild(revealButton(step));
  }

  /** Show / Hide for one call's masked values (its input and the output's echo of them). */
  function revealButton(step) {
    const btn = el('button', 'asst-reveal', step.revealed ? t('assistant.rack.hide', 'Hide') : t('assistant.rack.show', 'Show'));
    btn.type = 'button';
    btn.setAttribute('aria-pressed', step.revealed ? 'true' : 'false');
    btn.setAttribute('aria-label', step.revealed ? t('assistant.rack.hideValues', 'Hide typed values') : t('assistant.rack.showValues', 'Show typed values'));
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      step.revealed = !step.revealed;
      fillCallBody(step);
    });
    return btn;
  }

  /** A labelled block: the first 5 lines, "+N lines" for the rest, Copy for commands, paths and output. */
  function section(body, label, text, { copy = false, copyText: copyValue = null } = {}) {
    const sec = el('div', 'asst-tool-sec');
    const head = el('div', 'asst-tool-sec-head');
    head.appendChild(el('span', 'asst-tool-label', label));
    if (copy) head.appendChild(copyButton(() => copyValue ?? text));
    sec.appendChild(head);
    const pre = el('pre', 'asst-tool-section');
    sec.appendChild(pre);
    previewInto(pre, text, PREVIEW_LINES, sec);
    body.appendChild(sec);
    return sec;
  }

  function previewInto(node, text, lines, host) {
    const capped = String(text ?? '').length > RESULT_LIMIT ? `${String(text).slice(0, RESULT_LIMIT)}\n…` : String(text ?? '');
    const all = capped.split('\n');
    if (all.length <= lines) { node.textContent = capped; return; }
    node.textContent = all.slice(0, lines).join('\n');
    const more = el('button', 'asst-tool-more', plural(t, 'assistant.rack.moreLines', all.length - lines, '+1 line', '+{count} lines'));
    more.type = 'button';
    more.addEventListener('click', (e) => { e.stopPropagation(); node.textContent = capped; more.remove(); });
    host.appendChild(more);
  }

  function diffSection(body, diff) {
    const sec = el('div', 'asst-tool-sec');
    const head = el('div', 'asst-tool-sec-head');
    head.appendChild(el('span', 'asst-tool-label', t('assistant.rack.body.changes', 'Changes')));
    sec.appendChild(head);
    const pre = el('pre', 'asst-tool-section asst-diff');
    const draw = (lines) => {
      pre.textContent = '';
      for (const line of lines) {
        const row = el('span', 'asst-diff-line');
        row.dataset.sign = line.sign;
        row.appendChild(el('span', 'asst-diff-sign', line.sign === '@' ? '⋯' : line.sign.trim()));
        row.appendChild(el('span', 'asst-diff-text', line.text));
        pre.appendChild(row);
      }
    };
    const capped = diff.slice(0, MAX_DIFF_LINES);
    draw(capped.slice(0, PREVIEW_LINES));
    sec.appendChild(pre);
    if (capped.length > PREVIEW_LINES) {
      const more = el('button', 'asst-tool-more', plural(t, 'assistant.rack.moreLines', capped.length - PREVIEW_LINES, '+1 line', '+{count} lines'));
      more.type = 'button';
      more.addEventListener('click', (e) => { e.stopPropagation(); draw(capped); more.remove(); });
      sec.appendChild(more);
    }
    // Over the cap the rest is one click away: "Show full input" (drawn only then), and Copy takes all of it.
    if (diff.length > MAX_DIFF_LINES) {
      const whole = diff.every(line => line.sign === '+') ? diff.map(line => line.text).join('\n') : diff.map(line => `${line.sign === '@' ? '@@' : line.sign}${line.text}`).join('\n');
      head.appendChild(copyButton(() => whole));
      const full = el('button', 'asst-tool-more asst-tool-full', t('assistant.rack.showFull', 'Show full input'));
      full.type = 'button';
      full.addEventListener('click', (e) => {
        e.stopPropagation();
        draw(diff);
        sec.querySelectorAll('.asst-tool-more').forEach(b => b.remove());
      });
      sec.appendChild(full);
    }
    body.appendChild(sec);
  }

  function memoryChips(memories) {
    const row = el('div', 'asst-chips asst-memories');
    row.setAttribute('role', 'list');
    for (const m of memories) {
      const chip = el('button', 'asst-chip memory');
      chip.type = 'button';
      chip.setAttribute('role', 'listitem');
      chip.dataset.memoryId = m.id || '';
      chip.innerHTML = `<span class="asst-icon">${ICON_MEMORY}</span><span class="asst-chip-text">${esc(m.title || memoryTitle(m))}</span>${m.category ? `<span class="asst-chip-meta">${esc(m.category)}</span>` : ''}${Number.isFinite(Number(m.score)) ? `<span class="asst-chip-meta">${esc(Math.round(Number(m.score) * 100))}%</span>` : ''}`;
      chip.title = (m.text || '').slice(0, 400);
      chip.addEventListener('click', () => hooks.onMemoryClick?.(m.id, m));
      row.appendChild(chip);
    }
    return row;
  }

  // ── Runs (agent_* calls) ──
  /** agent_wait / agent_status / agent_read results carry run states: the stage reports them. */
  function noteAgentResult(text) {
    if (!text || text[0] !== '{') return;
    let data;
    try { data = JSON.parse(text); } catch { return; }
    const runs = [].concat(data?.run || [], data?.runs || [], data?.pending || [], data?.done || [], data?.runId ? [data] : []);
    for (const r of runs) {
      if (!r?.runId) continue;
      const next = { ...runInfo.get(r.runId) };
      for (const [k, v] of Object.entries({ state: r.state || r.status, title: r.title || r.task, provider: r.provider })) if (v) next[k] = v;
      runInfo.set(r.runId, next);
    }
  }

  function stepRunIds(step) {
    const i = step?.input || {};
    return [].concat(i.run_ids || [], i.run_id || []).filter(x => typeof x === 'string' && x);
  }

  function runLabel(step) {
    const ids = stepRunIds(step);
    if (ids.length > 1) return t('assistant.work.agents', '{count} agents', { count: ids.length });
    if (!ids.length) return '';
    const title = String(runInfo.get(ids[0])?.title || '').split('\n')[0].trim();
    return title ? (title.length > 44 ? `${title.slice(0, 43).trimEnd()}…` : title) : t('assistant.work.agentId', 'agent {id}', { id: ids[0].slice(0, 8) });
  }

  // ── Rack upkeep ──
  // The 1 Hz beats run only while the transcript is on screen (a hidden tab, a closed panel): they paint clocks
  // and bubbles nobody would see. Back on screen, the ticker runs them at once.
  function needTicker() {
    if (unsubTick) return;
    try { unsubTick = subscribe(tickRacks, { fps: 1, target: $msgs }); } catch { unsubTick = null; }
  }

  function stopTicker() {
    if (!unsubTick) return;
    try { unsubTick(); } catch { /* already gone */ }
    unsubTick = null;
  }

  /** The bubbles whose stage changed width: cut and fit again (the same text may fit differently now). */
  function recutBubbles() {
    recutTimer = 0;
    for (const rack of toRecut) {
      if (!rack.staged || !rack.bubble.step || !rack.row.isConnected) continue;
      rack.bubble.key = '';
      paintBubble(rack, Date.now(), { swap: false });
    }
    toRecut.clear();
  }

  function watchStageWidth(rack, on) {
    if (!stageResizes) return;
    const stage = rack.stage.el;
    if (on && !stageWidths.has(stage)) {
      stageWidths.set(stage, { rack, width: null });
      forgetBubbleStyle(rack); // read again from here on, while the observer watches the width
      stageResizes.observe(stage);
    } else if (!on && stageWidths.has(stage)) {
      stageWidths.delete(stage);
      stageResizes.unobserve(stage);
      toRecut.delete(rack);
    }
  }

  /** Once a second while a rack is live: its clocks (and any wake-up the timers have not caught). */
  function tickRacks() {
    let any = false;
    for (const rack of [...racks]) {
      if (!rack.row.isConnected) { dropRack(rack); continue; }
      if (!rack.live) continue;
      any = true;
      const now = Date.now();
      if (rack.staged && rack.sceneClass) paintRackScene(rack, now); // a scene swap the dwell held back
      if (rack.staged && rack.bubble.step) paintBubble(rack, now, { swap: false }); // its clocks (a resize re-cuts it: recutBubbles)
      for (const st of rack.stations.values()) { const time = stationTime(st, true, rackNow(rack)); if (st.time.textContent !== time) st.time.textContent = time; }
      for (const step of rack.steps) if (step.state === 'running' && step.type === 'call' && step.progress >= 1) refreshStep(step);
    }
    if (!any) stopTicker();
  }

  function dropRack(rack) {
    watchStageWidth(rack, false);
    motion.unwatch(rack.row);
    clearTimeout(rack.stageTimer);
    clearTimeout(rack.clearTimer);
    clearTimeout(rack.sr.timer);
    clearTimeout(rack.holdTimer);
    if (rack.foldFrame) cancelAnimationFrame(rack.foldFrame);
    rack.foldFrame = 0;
    rack.stageTimer = 0;
    rack.clearTimer = 0;
    rack.sr.timer = 0;
    rack.holdTimer = 0;
    for (const step of rack.steps) if (step.terminal) { step.terminal.dispose(); step.terminal = null; }
    const had = !!rack.rig;
    rack.rig?.destroy?.();
    rack.rig = null;
    rack.target = null;
    for (const step of rack.steps) if (stepsById.get(step.id) === step) stepsById.delete(step.id);
    racks.delete(rack);
    if (grace === rack) grace = null;
    if (had) mascotChanged();
  }

  /** Keep the stage up `ms` longer (the turn ended while it was on screen: its one-shot plays), then fold it. */
  function holdStage(rack, ms) {
    clearTimeout(rack.holdTimer);
    rack.holdUntil = Date.now() + ms;
    rack.holdTimer = setTimeout(() => {
      rack.holdTimer = 0;
      rack.holdUntil = 0;
      if (rack.row.isConnected) renderRack(rack);
    }, ms);
  }

  /** A stage kept for a verdict that never came (no finishTurn after the result) folds now. */
  function releaseGrace() {
    const rack = grace;
    grace = null;
    if (!rack || rack.holdTimer) return;
    rack.holdUntil = 0;
    if (rack.row.isConnected) renderRack(rack);
  }

  /** Re-evaluate the racks whose state can change: the live ones and each scope's tail. */
  function syncRacks() {
    for (const rack of [...racks]) {
      if (!rack.row.isConnected) { dropRack(rack); continue; }
      if (rack.live || liveTail(rack.scope) === rack) renderRack(rack);
    }
  }

  /** Memory chips (the prompt-time recall) attach to a recall step in the Memory row; they are not a row of their own. */
  function attachMemories(memories, scope = rootScope) {
    const list = Array.isArray(memories) ? memories.filter(m => m && (m.id || m.title)) : [];
    if (!list.length) return null;
    const rack = rackFor(scope, { noFold: true });
    const step = addCall(rack, { name: 'mcp__SynaBun__recall', input: {} }, { extra: { auto: true, memories: list, state: 'ok' } });
    renderRack(rack);
    return step.card;
  }

  // ── Public appenders ──
  /** A prompt written outside the panel ('whatsapp'): a small "via WhatsApp" line under it (with its picture count). */
  function originLabel(origin, imageCount = 0) {
    if (origin !== 'whatsapp') return '';
    const n = Number(imageCount) || 0;
    const via = t('assistant.origin.whatsapp', 'via WhatsApp');
    return n > 0 ? `${via} · ${t(n === 1 ? 'assistant.origin.image' : 'assistant.origin.images', n === 1 ? '1 image' : '{n} images', { n })}` : via;
  }

  function resetPromptState() {
    limitDock.set('brain', null);
    turnFrames = [];
    directRoute = null; // a new prompt is a new task: its own route decides
    lastDirect = null;
    rootScope.kept = null;
    lastErrorText = '';
  }

  function appendUser(text, { images = [], files = [], memories = [], origin = null, imageCount = 0 } = {}) {
    settleOffers(String(text ?? ''));
    resetPromptState();
    const row = el('div', 'asst-msg msg-user');
    const content = el('div', 'asst-msg-content');
    const chips = [];
    for (const img of images) chips.push(`<span class="asst-chip static"><img src="data:${esc(img.mediaType || 'image/png')};base64,${esc(img.base64)}" alt=""><span class="asst-chip-text">${esc(img.name || 'image')}</span></span>`);
    for (const f of files) chips.push(`<span class="asst-chip static"><span class="asst-chip-text">${esc(f.name || 'file')}</span></span>`);
    for (const m of memories) chips.push(`<span class="asst-chip memory static"><span class="asst-icon">${ICON_MEMORY}</span><span class="asst-chip-text">${esc(memoryTitle(m))}</span></span>`);
    if (chips.length) {
      const att = el('div', 'asst-msg-attachments');
      att.innerHTML = chips.join('');
      content.appendChild(att);
    }
    if (text) content.appendChild(el('div', 'asst-msg-text', text));
    row.appendChild(content);
    const via = originLabel(origin, imageCount);
    if (via) { row.dataset.origin = origin; row.appendChild(el('div', 'asst-msg-origin', via)); }
    append(row, rootScope, { park: !muted });
    scrollEnd(true);
    return row;
  }

  function appendAssistantMarkdown(text) {
    const { wrap } = assistantRow(rootScope);
    const body = el('div', 'asst-md');
    renderMarkdownInto(body, text);
    wrap.appendChild(body);
    return wrap;
  }

  function appendStatus(text, tone = '') {
    if (!text) return null;
    return append(el('div', `asst-status${tone ? ` ${tone}` : ''}`, text));
  }

  function appendError(text) {
    const row = appendStatus(text || t('assistant.errorGeneric', 'Something went wrong'), 'error');
    if (text) offerLimitWait(text); // a usage limit: the waiting card under it
    return row;
  }

  /**
   * A Stop that could not end a command in the background (the runtime's `stop_failed`): the reason as an error row,
   * and from the second failure of the turn a "Stop anyway" button (`onForce`). The row of an earlier failure goes:
   * one row says what holds now.
   */
  let stopFailureRow = null;
  function appendStopFailure(text, { forceLabel = '', onForce = null } = {}) {
    clearStopFailure();
    const row = appendStatus(text, 'error');
    if (!row) return null;
    row.classList.add('asst-stop-failed');
    if (forceLabel && typeof onForce === 'function') {
      const button = el('button', 'asst-btn asst-btn-secondary asst-stop-anyway', forceLabel);
      button.type = 'button';
      button.addEventListener('click', () => { button.disabled = true; onForce(); });
      row.appendChild(button);
    }
    stopFailureRow = row;
    return row;
  }
  function clearStopFailure() {
    stopFailureRow?.remove?.();
    stopFailureRow = null;
  }

  function appendDivider(label) {
    return append(el('div', 'asst-divider', label || ''));
  }

  /** Place an arbitrary node (control / route card) as a transcript row; a card that asks is presented by the mascot. */
  function appendNode(node) {
    if (!node) return null;
    const row = append(node);
    if (node._ask) registerAsk(node._ask);
    return row;
  }

  function showWorking(label) {
    if (!working) {
      working = el('div', 'asst-working');
      working.setAttribute('role', 'status');
      working.setAttribute('aria-live', 'polite');
      working.innerHTML = `<span class="asst-working-face" aria-hidden="true"></span><span class="asst-working-label"></span>`;
    }
    working.querySelector('.asst-working-label').textContent = label || t('assistant.rack.verb.think.now', 'Thinking');
    hideEmpty({ park: true });
    $msgs.appendChild(working);
    if (!turnActive) {
      // A new turn: what the last one offered and nobody took is no longer clickable.
      settleOffers();
      limitDock.set('brain', null);
      turn = { calls: 0, last: null, errored: false, answerRow: null };
      turnSeq += 1;
      if (directRoute && directRoute.turn == null) { // a route picked while no turn ran, or one the journal left running, is this turn's
        directRoute.turn = turnSeq;
        lendRouteScene(directRoute);
      }
    }
    turnActive = true;
    if (racks.size) syncRacks();
    syncWorkingFace();
    scrollEnd();
  }

  function hideWorking() {
    if (working) working.remove();
    syncWorkingFace();
  }

  // ── The "Thinking" row's character ──
  // The row wears the mascot, thinking, only when no other character is on
  // screen: no hero, no stage (a live rack right above it hides the row
  // altogether). A rig, so the director can dress it; a painted still when
  // calm. A send hands the hero over to it (settleHero).
  function workingCovered() {
    let prev = working?.previousElementSibling || null;
    while (prev && prev.classList.contains('asst-folding')) prev = prev.previousElementSibling;
    return !!prev?._rack?.live;
  }

  /** The row is up and neither a stage nor a live rack stands in for it. */
  function workingFree() {
    return !!working?.isConnected && !newestStage() && !workingCovered();
  }

  function syncWorkingFace() {
    const host = working?.querySelector('.asst-working-face');
    const wanted = !!host && !hero && workingFree();
    if (!wanted) { dropWorkingFace(); return; }
    if (workingFace && workingFace.still === calm()) return;
    dropWorkingFace();
    if (calm()) {
      workingFace = { still: true, el: mountStill(host, 'think', '…', { width: 112, height: 56 }) };
      return;
    }
    try {
      const rig = mascotLib.createMascot(host, { width: 112, height: 56, pose: 'think', eyes: 'rig' });
      const face = { still: false, rig, el: rig.el, held: false };
      face.target = { kind: 'working', rig, el: rig.el, hold(on) { face.held = !!on; }, restore() { if (workingFace === face) rig.setPose('think'); } };
      workingFace = face;
    } catch { workingFace = null; }
    mascotChanged();
  }

  function dropWorkingFace() {
    const face = workingFace;
    if (!face) return;
    workingFace = null;
    try { face.rig?.destroy(); } catch { /* gone */ }
    working?.classList.remove('is-flip');
    working?.querySelector('.asst-working-face')?.replaceChildren();
    if (face.rig) mascotChanged();
  }

  function appendMemoryChips(memories) {
    return attachMemories(memories);
  }

  function appendMemorySaved(info) {
    const row = el('div', 'asst-chips');
    const chip = el('button', 'asst-chip saved memory');
    chip.type = 'button';
    chip.dataset.memoryId = info?.id || '';
    chip.innerHTML = `<span class="asst-icon">${ICON_MEMORY}</span><span class="asst-chip-text">${esc(t('assistant.memories.saved', 'Memory saved'))}${info?.title ? ` · ${esc(info.title)}` : ''}</span>`;
    chip.addEventListener('click', () => hooks.onMemoryClick?.(info?.id, info));
    row.appendChild(chip);
    return append(row);
  }

  function runCardOpts(result = null) {
    return {
      t: hooks.t,
      providerIcon: hooks.providerIcon,
      providerColor: hooks.providerColor,
      onFocus: hooks.onFocusRun,
      onStop: hooks.onStopRun,
      onRead: hooks.onReadRun,
      onEscalate: hooks.onEscalateRun,
      onSteer: hooks.onSteerRun,
      onSteerInComposer: hooks.onSteerRunInComposer,
      locale: hooks.locale,
      onLimitWait: (run, limit) => limitDock.set(`run:${run.runId}`, limit ? {
        resetsAt: limit.resetsAt || null,
        since: Date.parse(limit.detectedAt || run.completedAt || '') || nowMs(),
        provider: providerShortLabel(run.provider || 'claude-code'),
        onRetry: () => { limitDock.set(`run:${run.runId}`, null); hooks.onEscalateRun?.(run.runId, limitRetryTarget(run)); },
      } : null),
      result,
      keepSummary: true,
    };
  }

  /** What the renderer knows of a run (titles for the stage bubble, the route line's live state). */
  function noteRun(run) {
    const prev = runInfo.get(run.runId);
    const status = run.status || prev?.state;
    const tone = status ? runTone({ ...run, status }) : '';
    const routeId = run.route?.routeId || prev?.routeId || '';
    runInfo.set(run.runId, { ...prev, title: run.title || run.task || prev?.title, state: status, provider: run.provider, routeId, working: tone === 'running' || tone === 'queued' });
    if (isTerminalRunStatus(status)) runActivity.delete(run.runId); // the run is over: so is what it was doing
    if (routeId) syncRouteLive(routeId);
  }

  function upsertRunCard(run, { result = null } = {}) {
    if (!run?.runId) return null;
    noteRun(run);
    const cardOpts = runCardOpts(result);
    let card = runCards.get(run.runId);
    if (card && card.isConnected) {
      updateRunCard(card, run, cardOpts);
      syncStage(run.runId, card, run);
      for (const rack of racks) if (rack.live) renderRack(rack); // "Waiting on <title>" learns the title
      return card;
    }
    dropStage(run.runId); // a card that left the transcript took its stage with it
    card = buildRunCard(run, cardOpts);
    runCards.set(run.runId, card);
    const { wrap } = assistantRow(rootScope);
    wrap.appendChild(card);
    motion.watch(card); // its cameo, stage, scene and sweep loop only while it is on screen
    syncStage(run.runId, card, run);
    return card;
  }

  /**
   * A run update from anywhere (the agents tray's sources: the sync bus, its
   * fetch): the card and its stage update in place, the route line learns
   * whether its run works. Never adds a card.
   */
  function syncRun(run) {
    if (!run?.runId) return null;
    noteRun(run);
    const card = runCards.get(run.runId);
    if (!card?.isConnected) { limitDock.set(`run:${run.runId}`, null); return null; }
    updateRunCard(card, run, runCardOpts()); // fresh options: the run's own lastResult, never a result the card was built with
    syncStage(run.runId, card, run);
    return card;
  }

  // ── Worker stages (asst-run-stage.js) ──
  /** The card's stage: made when the run first works, then updated in place for as long as the card lives. */
  function syncStage(runId, card, run) {
    let stage = stages.get(runId);
    if (!stage) {
      if (!isLivePhase(stagePhase(run))) return;
      stage = createWorkerStage(card, { t, calm: () => reducedMotion() });
      stages.set(runId, stage);
      stage.setActivity(runActivity.get(runId) || null);
    }
    stage.update(run);
    if (stage.live()) needStageTicker();
  }

  function dropStage(runId) {
    const stage = stages.get(runId);
    if (!stage) return;
    stages.delete(runId);
    try { stage.destroy(); } catch { /* gone */ }
  }

  function needStageTicker() {
    if (unsubStageTick) return;
    try { unsubStageTick = subscribe(tickStages, { fps: 1, target: $msgs }); } catch { unsubStageTick = null; }
  }

  function stopStageTicker() {
    if (!unsubStageTick) return;
    try { unsubStageTick(); } catch { /* already gone */ }
    unsubStageTick = null;
  }

  /** Once a second while a stage is open: its beat, and the card's elapsed time (the run's one clock: the details line). */
  function tickStages() {
    let any = false;
    const now = Date.now();
    for (const [runId, stage] of [...stages]) {
      const card = runCards.get(runId);
      if (!card?.isConnected) { dropStage(runId); continue; }
      if (!stage.live()) continue;
      any = true;
      stage.tick(now);
      if (card._usageRun) tickRunCard(card, card._usageRun);
    }
    if (!any) stopStageTicker();
  }

  /** What a run's worker does now (its provider events: Claude and Codex workers). Kept compact, and only while the run lasts. */
  function setRunActivity(runId, activity) {
    if (!runId) return;
    const next = isTerminalRunStatus(runInfo.get(runId)?.state) ? null : compactActivity(activity, t);
    if (next) runActivity.set(runId, next); else runActivity.delete(runId);
    while (runActivity.size > 200) runActivity.delete(runActivity.keys().next().value);
    stages.get(runId)?.setActivity(next);
  }

  /** The row a restored card sits after: its dispatch call's rack, else its route line; null when neither is drawn. */
  function dispatchAnchor(run) {
    const routeId = run.route?.routeId || '';
    let byRoute = null;
    for (const step of stepsById.values()) {
      if (step.type !== 'call' || step.kind !== 'runs' || step.rack.nested || !/agent_dispatch$/i.test(String(step.name))) continue;
      if (step.result && step.result.includes(run.runId)) return step.rack.row;
      if (!byRoute && routeId && (step.input?.route_id === routeId || step.input?.routeId === routeId)) byRoute = step.rack.row;
    }
    if (byRoute?.isConnected) return byRoute;
    const line = routeId ? routeLines.get(routeId) : null;
    return line?.el?.isConnected ? line.el : null;
  }

  const startMs = (run) => new Date(run.startedAt || run.createdAt || 0).getTime() || 0;

  /**
   * After a reload (run cards are not journaled): each run's card comes back
   * next to the call that dispatched it (runs of one call in the order they
   * started), live when its worker still works. A finished run with nothing
   * in the transcript to sit by is left to the tray; one still working is
   * added at the end. A card already drawn is only updated.
   */
  function restoreRuns(list) {
    const placed = new Map(); // anchor row → the last card row put after it
    const runs = (Array.isArray(list) ? list : []).filter(run => run?.runId).sort((a, b) => startMs(a) - startMs(b));
    for (const run of runs) {
      if (runCards.get(run.runId)?.isConnected) { syncRun(run); continue; }
      const anchor = dispatchAnchor(run);
      if (!anchor && isTerminalRunStatus(run.status)) { noteRun(run); continue; }
      const row = upsertRunCard(run)?.closest('.asst-msg');
      if (!row || !anchor?.isConnected || anchor === row) continue;
      const after = placed.get(anchor);
      (after?.isConnected ? after : anchor).after(row);
      placed.set(anchor, row);
    }
  }

  /** Bring a run's card into view and hand it focus (the agents tray's mini scenes and lanes). */
  function revealRun(runId) {
    const card = runCards.get(runId);
    if (!card?.isConnected) return false;
    // Leaving the bottom on purpose: detach first, so the follow does not read this jump's own mutations
    // as new content and write the bottom back over the smooth scroll before its first scroll event.
    scrollFollow.setFollowing(false);
    const top = card.getBoundingClientRect().top - $msgs.getBoundingClientRect().top + $msgs.scrollTop - 16;
    try { $msgs.scrollTo({ top: Math.max(0, top), behavior: calm() ? 'auto' : 'smooth' }); } catch { $msgs.scrollTop = Math.max(0, top); }
    card.classList.remove('is-revealed');
    void card.offsetWidth; // restart the highlight
    card.classList.add('is-revealed');
    clearTimeout(card._revealTimer);
    card._revealTimer = setTimeout(() => card.classList.remove('is-revealed'), 1600);
    if (!card.hasAttribute('tabindex')) card.tabIndex = -1;
    try { card.focus({ preventScroll: true }); } catch { /* not focusable */ }
    return true;
  }

  function dropStages() {
    for (const runId of [...stages.keys()]) dropStage(runId);
    stopStageTicker();
  }

  function patchRunUsage(runId, tokens, fidelity) {
    const card = runCards.get(runId);
    if (!card?.isConnected || !card._usageRun) return;
    updateRunCard(card, { ...card._usageRun, usageTokens: tokens, usageFidelity: fidelity, usageObserved: true }, card._runOpts || runCardOpts());
  }

  /** One line for a settled clarification (agent_clarify): what the user answered, or that they skipped. */
  function clarifyLine(ev) {
    const phase = ev?.phase || '';
    const round = ev?.brief?.round || {};
    const answers = (Array.isArray(round.answers) ? round.answers : [])
      .filter((a) => Array.isArray(a?.answers) && a.answers.length)
      .map((a) => (a.header ? `${a.header}: ${a.answers.join(', ')}` : a.answers.join(', ')));
    if (phase === 'answered') return `${t('assistant.clarify.answered', 'Clarified')}${answers.length ? ` · ${answers.join(' · ')}` : ''}`;
    if (phase === 'chat') return t('assistant.clarify.chat', 'Clarified in chat');
    if (phase === 'declined') return t('assistant.clarify.skipped', 'Questions skipped: the assistant goes with its assumptions');
    return t('assistant.clarify.cancelled', 'Questions cancelled');
  }

  function appendMailbox(events) {
    const summary = summarizeMailbox(events);
    if (!summary.length) return null;
    const row = el('div', 'asst-chips asst-mailbox');
    row.setAttribute('role', 'list');
    row.innerHTML = `<span class="asst-chips-label">${esc(t('assistant.mailbox.label', 'Mailbox'))}</span>`;
    for (const entry of summary) {
      const chip = el('button', `asst-chip mailbox${/permission|needs_input|failed|stalled|interrupted|budget/.test(entry.kind) ? ' attention' : ''}`);
      chip.type = 'button';
      chip.setAttribute('role', 'listitem');
      chip.innerHTML = `<span class="asst-chip-text">${esc(t(`assistant.mailbox.${entry.kind}`, entry.kind.replace(/_/g, ' ')))}</span>${entry.count > 1 ? `<span class="asst-chip-meta">×${entry.count}</span>` : ''}`;
      if (entry.runIds.length) chip.addEventListener('click', () => hooks.onFocusRun?.(entry.runIds[0]));
      row.appendChild(chip);
    }
    return append(row);
  }

  // ── Route lines ──
  /**
   * A decided route says what the Assistant's own racks show. A direct one
   * ("do it here") whose class has a scene lends it to the racks of the turn
   * it runs in: this turn, or the next one when it was picked while no turn
   * ran (a late card answer). A dispatch or chat route takes it back, and so
   * does the end of its card (declined, expired, cancelled). The scene goes
   * with its turn (finishTurn; in a journal or a replay, the turn's `result`) and with a new prompt (appendUser).
   */
  function noteDirectRoute(route, phase) {
    const id = String(route?.routeId || '');
    if (phase !== 'auto' && phase !== 'decided') {
      if (directRoute && directRoute.routeId === id && (phase === 'declined' || phase === 'expired' || phase === 'cancelled')) directRoute = null;
      return;
    }
    const target = route?.target && typeof route.target === 'object' ? route.target : null;
    const cls = sceneOfClass(route?.taskClass);
    const direct = !!target && String(target.kind || 'direct') === 'direct' && cls !== 'generic';
    // Drawn from the journal (not a live event, not a reattach's replay of the running turn): its turn is the journal's last.
    const journal = muted && !replayDraw;
    // That turn is known to be over (the reattach found nothing running, e.g. the journal was drawn again after it):
    // nothing takes its route.
    const over = journal && !turnActive && reattachRunning === false;
    directRoute = direct && !over ? { routeId: id, taskClass: cls, turn: turnActive ? turnSeq : null, rackAt: rackSeq, journal } : null;
    lastDirect = direct ? { routeId: id, taskClass: cls } : null;
  }

  /**
   * What a reattach said (asst-panel.js reattach_result). With no turn running, a route the journal left without its
   * turn's result belonged to a turn that is over: a later turn (one the CLI starts on its own, a mailbox turn) is
   * something else and never takes its scene. With one running, that turn is the journal's last: it takes the route
   * when it starts (showWorking).
   */
  function reattached(running) {
    reattachRunning = !!running;
    if (!running && directRoute?.journal && directRoute.turn == null) directRoute = null;
  }

  function routeLineOpts(phase) {
    return { phase, t: hooks.t, providerIcon: hooks.providerIcon, brainLabel: hooks.brainLabel, onChangeRoutes: hooks.onChangeRoutes };
  }

  /** Create or update the line for `route.routeId` in place. Only a new line enters (never on replay). */
  function upsertRouteLine(route, phase = 'decided') {
    const routeId = route?.routeId;
    if (!routeId) return null;
    const existing = routeLines.get(routeId);
    if (existing && existing.el.isConnected) { existing.update(route, phase); syncRouteLive(routeId); return existing; }
    const line = createRouteLine(route, routeLineOpts(phase));
    routeLines.set(routeId, line);
    append(line.el);
    motion.watch(line.el); // its sweep and icon loop only while it is on screen
    syncRouteLive(routeId);
    enterRow(line.el);
    return line;
  }

  /** Adopt a line created by a collapsing route card so later events update it. */
  function registerRouteLine(routeId, line) {
    if (!routeId || !line) return;
    const fresh = routeLines.get(routeId) !== line;
    routeLines.set(routeId, line);
    if (line.el) motion.watch(line.el);
    syncRouteLive(routeId);
    if (fresh && line.el?.isConnected) enterRow(line.el);
  }

  /** The line is live while a run it dispatched is queued or working (run cards keep runInfo current). */
  function syncRouteLive(routeId) {
    const line = routeLines.get(routeId);
    if (!line?.setRunning) return;
    let working = false;
    for (const info of runInfo.values()) if (info.routeId === routeId && info.working) { working = true; break; }
    line.setRunning(working);
  }

  /** A new row's entrance: the rack ledger's (4px rise and fade, --asst-dur-fast, --asst-ease-enter); none when calm. */
  function enterRow(node) {
    if (calm() || typeof node?.animate !== 'function') return;
    node.animate([{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 140, easing: cssEase('--asst-ease-enter', 'cubic-bezier(0,0,.38,.9)') });
  }

  function removeRouteLine(routeId) {
    const line = routeLines.get(routeId);
    if (line) { motion.unwatch(line.el); line.el.remove(); routeLines.delete(routeId); }
  }

  // ── The automation trace ──
  // What the harness did for a turn (`synabun.automation`, asst-automation.js):
  // one disclosure row per turn, upserted by its traceId. It appears where the
  // turn was sent, moves under the reply when the turn ends and updates in
  // place when learning finishes. Drawn from the event alone, so the live row
  // and the replayed one are the same. Opening one keeps the next ones open.
  let autoUid = 0;
  const TRACE_OPEN_KEY = 'synabun-asst-trace-open';
  const traceOpenPref = () => { try { return localStorage.getItem(TRACE_OPEN_KEY) === '1'; } catch { return false; } };

  function buildAutoRow() {
    const node = el('div', 'asst-route-line asst-auto');
    const detailId = `asst-auto-detail-${++autoUid}`;
    node.innerHTML = `
      <button type="button" class="asst-route-line-head asst-auto-head" aria-expanded="false" aria-controls="${detailId}">
        <span class="asst-route-glyph asst-icon" aria-hidden="true">${ICON_MEMORY}</span>
        <span class="asst-route-class asst-auto-title"></span>
        <span class="asst-route-meta asst-auto-summary"></span>
        <span class="asst-route-state asst-auto-state"></span>
        <span class="asst-route-chev" aria-hidden="true">&#x203A;</span>
      </button>
      <div class="asst-route-detail asst-auto-detail" id="${detailId}" hidden></div>`;
    const head = node.querySelector('.asst-auto-head');
    const detail = node.querySelector('.asst-auto-detail');
    const setOpen = (open) => {
      head.setAttribute('aria-expanded', open ? 'true' : 'false');
      detail.hidden = !open;
      node.classList.toggle('open', open);
    };
    head.addEventListener('click', () => {
      const open = head.getAttribute('aria-expanded') !== 'true';
      setOpen(open);
      try { localStorage.setItem(TRACE_OPEN_KEY, open ? '1' : '0'); } catch { /* no storage: this row only */ }
    });
    setOpen(traceOpenPref());
    return { el: node, detail, atEnd: false };
  }

  function paintAutoRow(row, ev) {
    const view = automationView(ev, { t: hooks.t });
    row.el.dataset.traceId = view.traceId;
    row.el.dataset.phase = view.phase;
    row.el.classList.toggle('busy', view.tone === 'busy');
    row.el.classList.toggle('learned', view.tone === 'learned');
    row.el.querySelector('.asst-auto-title').textContent = view.title;
    row.el.querySelector('.asst-auto-summary').textContent = view.summary;
    const state = row.el.querySelector('.asst-auto-state');
    state.textContent = view.state;
    state.hidden = !view.state;
    row.detail.replaceChildren();
    for (const group of view.groups) {
      const box = el('div', 'asst-auto-group');
      box.dataset.group = group.key;
      box.appendChild(el('div', 'asst-auto-h', group.title));
      for (const item of group.rows) {
        const line = el('div', `asst-auto-row${item.tone ? ` ${item.tone}` : ''}`);
        if (item.label || item.meta) {
          const lead = el('div', 'asst-auto-row-head');
          if (item.label) lead.appendChild(el('span', 'asst-auto-tier', item.label));
          if (item.meta) lead.appendChild(el('span', 'asst-auto-meta', item.meta));
          line.appendChild(lead);
        }
        // Memory text and the user's own words: always as text, never as markup.
        if (item.text) line.appendChild(el(item.pre ? 'pre' : 'div', 'asst-auto-text', item.text));
        if (item.ids.length) {
          const ids = el('div', 'asst-auto-ids');
          for (const id of item.ids) {
            const link = el('button', 'asst-link', String(id).slice(0, 8));
            link.type = 'button';
            link.dataset.memoryId = id;
            link.title = `${t('assistant.automation.open', 'Open memory')} ${id}`;
            link.setAttribute('aria-label', link.title);
            link.addEventListener('click', () => hooks.onMemoryClick?.(id, { id }));
            ids.appendChild(link);
          }
          line.appendChild(ids);
        }
        box.appendChild(line);
      }
      row.detail.appendChild(box);
    }
  }

  /** Create or update the trace row for `ev.traceId`. */
  function upsertAutomation(ev) {
    const id = String(ev?.traceId || '');
    if (!id) return null;
    let row = autoRows.get(id);
    const fresh = !row || !row.el.isConnected;
    if (fresh) {
      row = buildAutoRow();
      autoRows.set(id, row);
      while (autoRows.size > 200) autoRows.delete(autoRows.keys().next().value);
    }
    paintAutoRow(row, ev);
    // Under the reply once the turn has ended; a later snapshot (learning) never moves it again.
    const ended = ev.phase !== 'sent';
    if (fresh || (ended && !row.atEnd)) {
      // Placed like any row (above the open cards and before "Working…"), but a status line of the harness never dismisses the hero.
      if (askTail.slot || (working && working.parentNode === $msgs)) askTail.insert(row.el);
      else $msgs.appendChild(row.el);
      if (ended) row.atEnd = true;
      prune();
      if (racks.size) syncRacks();
      holdFollow(false); // a real row, even when the empty state stays above it
      scrollEnd();
    }
    return row.el;
  }

  // ── "Continued from a summary" (`synabun.continued`, asst-summary.js) ──
  const summaryDraft = { text: null };

  /** A summary is longer than the panel: while it is open the transcript stays where the owner reads. */
  function readingSummary(open) {
    if (open) scrollFollow.setFollowing(false);
    else scrollFollow.refresh();
  }

  function appendContinued(ev, { live }) {
    if ([...$msgs.querySelectorAll(':scope > .asst-continued')].some((row) => row.dataset.at === ev.at)) return;
    const { read, save } = hooks.summary || {};
    // Its place is taken at once; the row arrives with its module.
    const row = document.createElement('div');
    row.className = 'asst-continued';
    row.dataset.at = ev.at;
    summaryModule.load().then(({ createContinuedLine }) => {
      const line = createContinuedLine(ev, { t: hooks.t, locale: hooks.locale, read, save, draft: summaryDraft, onToggle: readingSummary });
      line.dataset.at = ev.at;
      row.replaceWith(line);
    }, () => row.remove());
    // The bubble of the message that starts the new session is on screen since it was sent: the line goes above it.
    const prompt = live ? [...$msgs.children].findLast((node) => !node.matches('.asst-working, .asst-status, .asst-ask-tail')) : null;
    if (prompt?.classList.contains('msg-user') && !prompt.dataset.origin) prompt.before(row);
    else append(row);
    scrollEnd();
  }

  // ── Empty state ──
  function showEmpty() {
    if (emptyEl || $msgs.querySelector(':scope > :not(.asst-working)')) return;
    holdFollow(true);
    emptyEl = el('div', 'asst-empty');
    // One column, one hierarchy: the character and the heading, the greeting when there is one,
    // the starters, then the context line (Project · Budget). No lead: the starters say what it can do.
    emptyEl.innerHTML = `
      <div class="asst-empty-mascot" aria-hidden="true"></div>
      <div class="asst-empty-title" role="heading" aria-level="2">${esc(t('assistant.empty.heading', 'What should we do?'))}</div>
      <div class="asst-empty-greet"></div>
      <div class="asst-suggestions" role="list" aria-label="${esc(t('assistant.empty.starters', 'Starters'))}"></div>
      <div class="asst-empty-project" role="group" aria-label="${esc(t('assistant.empty.context', 'Context'))}" hidden></div>`;
    const box = emptyEl.querySelector('.asst-empty-mascot');
    try {
      const rig = mascotLib.createMascot(box, { width: 280, height: 140, idleVariant: 'hero', eyes: 'rig' });
      hero = { rig, el: rig.el, box, parked: false, leaving: false, held: false, dock: null, egg: false, leaveTimer: 0 };
      hero.target = heroTarget(hero);
      wireEgg(hero);
    } catch { hero = null; }
    // The project the conversation works in, on the context line under the starters: the host draws
    // the picker (the brain picker's project field), so it and the toolbar's Working project are one control.
    const projectSlot = emptyEl.querySelector('.asst-empty-project');
    let picker = null;
    try { picker = typeof hooks.mountEmptyProject === 'function' ? hooks.mountEmptyProject(projectSlot) : null; } catch { picker = null; }
    let budget = null;
    try { budget = hooks.mountEmptyBudget?.(projectSlot); } catch { /* unavailable */ }
    projectSlot.hidden = !picker && !budget;
    renderSuggestions();
    $msgs.appendChild(emptyEl);
    // The host's "Starting…" character flies into place (not on replay or reduced motion).
    let from = null;
    try { from = hooks.heroOrigin?.() || null; } catch { from = null; }
    if (from && hero) flipFrom(hero.el, from); // the SVG: the box is as wide as the empty state
    mascotChanged();
  }

  /**
   * The greeting SynaBun prepared for this return (public/shared/greeting/) sits between the heading
   * and the starters. The panel calls it once it knows the conversation is new: a restored one is never greeted.
   */
  function offerGreeting() {
    const owner = emptyEl;
    if (!owner || owner.dataset.greetingAsked === '1' || typeof hooks.greeting !== 'function') return;
    owner.dataset.greetingAsked = '1';
    const slot = owner.querySelector('.asst-empty-greet');
    Promise.resolve().then(() => hooks.greeting(slot))
      .then((greeting) => { if (greeting && emptyEl === owner) owner.classList.add('has-greeting'); })
      .catch(() => { /* no greeting: the lead stays */ });
  }

  function renderSuggestions() {
    if (!emptyEl) return;
    const host = emptyEl.querySelector('.asst-suggestions');
    host.innerHTML = '';
    let list = [];
    try { list = typeof hooks.emptySuggestions === 'function' ? (hooks.emptySuggestions() || []) : []; } catch { list = []; }
    let i = 0;
    for (const s of list) {
      // A ghost row: the kind's prop and the label (no capsule, no seam); it comes in staggered by --i,
      // and the character acts the kind out while the suggestion is hovered or focused.
      const chip = el('button', 'asst-chip asst-suggestion');
      chip.type = 'button';
      chip.setAttribute('role', 'listitem');
      chip.dataset.suggestion = s.id || '';
      chip.style.setProperty('--i', String(i + 1));
      i += 1;
      const kind = s.kind || SUGGESTION_KINDS[s.id] || null;
      if (kind) {
        chip.dataset.kind = kind;
        const icon = el('span', 'asst-icon');
        icon.setAttribute('aria-hidden', 'true');
        mountProp(icon, kind, '');
        chip.appendChild(icon);
        chip.addEventListener('pointerenter', () => previewHero(kind));
        chip.addEventListener('pointerleave', () => previewHero(null));
        chip.addEventListener('focus', () => previewHero(kind));
        chip.addEventListener('blur', () => previewHero(null));
      }
      chip.appendChild(el('span', 'asst-chip-text', s.label));
      if (s.meta) chip.appendChild(el('span', 'asst-chip-meta', s.meta));
      chip.addEventListener('click', () => {
        // The picked starter keeps the gold on-state while its text is the draft (setDrafting clears it);
        // a row with an action (the Workspace tour) fills nothing, so it is never "picked".
        if (!s.action) {
          for (const other of host.querySelectorAll('.is-picked')) other.classList.remove('is-picked');
          chip.classList.add('is-picked');
        }
        hooks.onSuggestion?.(s.template, s);
      });
      host.appendChild(chip);
    }
    host.hidden = !list.length;
    // The context line comes in after the last starter.
    emptyEl.querySelector('.asst-empty-project')?.style.setProperty('--i', String(list.length + 1));
  }

  /** The composer holds a draft: the starters recede (the picked one stays lit) until it is cleared. */
  function setDrafting(on) {
    if (!emptyEl) return;
    emptyEl.classList.toggle('is-drafting', !!on);
    if (!on) for (const chip of emptyEl.querySelectorAll('.asst-suggestion.is-picked')) chip.classList.remove('is-picked');
  }

  /** The empty state's character tries a suggestion on (null: back to idle); never over a pose the director holds. */
  function previewHero(kind) {
    const h = hero;
    if (!h?.rig || h.parked || h.held) return;
    h.rig.setPose?.(kind || 'idle');
  }

  /** `system` messages: the SDK's, plus the bridge's runtime_notice / retry / compact_started / session_reset / plan_file_written. */
  function handleSystem(ev, silent) {
    const sub = ev.subtype;
    const msg = String(ev.message || ev.text || ev.content || '');
    const k = (n) => (n >= 1000 ? `${Math.round(n / 100) / 10}k` : String(n));
    switch (sub) {
      case 'init': hooks.onInit?.(ev); return true;
      case 'compact_boundary': case 'compacted': {
        const m = ev.compact_metadata || {};
        const pre = Number(m.pre_tokens) || 0;
        const post = Number(m.post_tokens) || 0;
        appendDivider(`${t('assistant.compacted', 'context compacted')}${pre ? ` · ${k(pre)}${post ? ` → ${k(post)}` : ''}` : ''}`);
        return true;
      }
      case 'status':
        // Live only: a replayed status carries the mode of its time, not the session's.
        if (ev.permissionMode && !silent) hooks.onModeChanged?.(ev.permissionMode);
        if (ev.compact_result === 'failed') appendError(`${t('assistant.status.compactFailed', 'Compaction failed')}${ev.compact_error ? `: ${ev.compact_error}` : ''}`);
        if (!silent && 'status' in ev) hooks.onStatus?.(ev.status || null);
        if (ev.text) appendStatus(ev.text);
        return true;
      case 'api_retry':
        if (!silent) appendStatus(t('assistant.status.apiRetry', 'API error{code}, retrying in {seconds}s (attempt {attempt} of {max})', { code: ev.error_status ? ` ${ev.error_status}` : '', seconds: Math.max(1, Math.round(Number(ev.retry_delay_ms) / 1000) || 1), attempt: ev.attempt ?? '?', max: ev.max_retries ?? '?' }), 'warn');
        return true;
      case 'retry': case 'runtime_notice': case 'compact_started': case 'notification':
        if (!silent && msg) appendStatus(msg, sub === 'compact_started' ? '' : (sub === 'notification' || ev.level === 'info' ? 'info' : 'warn'));
        return true;
      case 'session_reset': case 'informational': // informational 'info' is transcript-mode only
        if (msg && ev.level !== 'info') appendStatus(msg, ev.level === 'warning' ? 'warn' : 'info');
        return true;
      case 'local_command_output':
        if (msg) appendAssistantMarkdown(msg).classList.add('asst-local-output');
        return true;
      case 'permission_denied':
        appendStatus(t('assistant.status.permissionDenied', '{tool} was denied{reason}', { tool: ev.tool_name || 'tool', reason: ev.decision_reason ? ` — ${ev.decision_reason}` : '' }), 'warn');
        return true;
      case 'model_refusal_fallback':
        appendStatus(t('assistant.status.refusalFallback', 'Switched from {from} to {to} after a refusal', { from: modelShortName(ev.original_model) || ev.original_model, to: modelShortName(ev.fallback_model) || ev.fallback_model }), 'warn');
        return true;
      case 'model_refusal_no_fallback':
        appendError(msg || t('assistant.status.refused', 'The model declined this request.'));
        return true;
      case 'task_notification':
        if (!ev.skip_transcript && ev.summary) appendStatus(`${ev.status === 'completed' ? t('assistant.status.taskDone', 'Background task finished') : t('assistant.status.taskEnded', 'Background task {status}', { status: ev.status || 'ended' })}: ${ev.summary}`, ev.status === 'completed' ? 'info' : 'warn');
        return true;
      case 'plan_file_written':
        appendStatus(t('assistant.status.planSaved', 'Plan saved: {name}', { name: ev.name || String(ev.path || '').split(/[/\\]/).pop() }), 'info');
        return true;
      case 'mcp_status': // live only: a replayed failure may long since have recovered
        if (silent) return true;
        for (const s of Array.isArray(ev.servers) ? ev.servers : []) {
          const name = s?.name || s?.server || s?.serverName;
          if (!name || mcpWarned.has(name) || !/fail|error/i.test(String(s?.status || s?.state || ''))) continue;
          mcpWarned.add(name);
          appendStatus(t('assistant.status.mcpFailed', 'MCP server {name} failed to connect', { name }), 'warn');
        }
        return true;
      default:
        return true; // commands_list, thread_title, task progress, hooks…: no transcript row
    }
  }

  function markSeen(key) {
    if (!key) return;
    seen.delete(key);
    seen.add(key);
    while (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
  }

  /** An event's identities: its SDK uuid; an assistant message's key, API message id and tool_use ids. */
  function idKeys(ev) {
    const keys = [];
    if (ev?.uuid) keys.push(`u:${ev.uuid}`);
    if (ev?.type === 'assistant' && ev.message?.id) {
      keys.push(`a:${assistantEventKey(ev)}`, `m:${ev.message.id}`);
      for (const b of Array.isArray(ev.message.content) ? ev.message.content : []) if (b?.type === 'tool_use' && b.id) keys.push(`t:${b.id}`);
    }
    return keys;
  }

  /** An event's exact copy (the journal stores the packets the sockets got): type, length and a djb2 hash. */
  function contentKey(ev) {
    let s = '';
    try { s = JSON.stringify(ev); } catch { return ''; }
    let h = 5381;
    for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return `c:${ev?.type}:${s.length}:${h >>> 0}`;
  }

  const scopeKeyOf = (ev) => ev?.parent_tool_use_id || ev?.message?.parent_tool_use_id || '';
  const drawnKey = (keys) => keys.find(k => (k.startsWith('a:') || k.startsWith('u:')) && seen.has(k));

  /**
   * The live gate: false for an assistant event already drawn (a subagent's
   * may repeat, as before). What it lets through is registered.
   */
  function claimEvent(ev) {
    if (ev?.type === 'assistant' && ev.message?.id && !scopeKeyOf(ev) && seen.has(`a:${assistantEventKey(ev)}`)) return false;
    for (const k of idKeys(ev)) markSeen(k);
    return true;
  }

  /**
   * A reattach's buffered replay (the packets that went out while this panel
   * was away), minus what is on screen: events drawn by the journal snapshot
   * or live (their ids, or the snapshot's exact copies), stream packets that
   * a message later in the replay (or already drawn) carries in full, and
   * packets older than the snapshot's newest entry when they carry `at` or
   * `seq`. Returns the packets to process, in order; ends the snapshot.
   */
  function planReplay(packets) {
    const list = (Array.isArray(packets) ? packets : []).filter(p => p && typeof p === 'object');
    const snap = snapshot;
    snapshot = null;
    const lastMessage = new Map(); // scope → index of the last assistant event in the replay
    list.forEach((p, i) => { if (p.type === 'event' && p.event?.type === 'assistant') lastMessage.set(scopeKeyOf(p.event), i); });
    const drawnStream = new Map(); // scope → inside the stream of a message already drawn
    const out = [];
    list.forEach((p, i) => {
      if (snap) {
        const at = Date.parse(p.at ?? p.event?.at ?? '');
        if (Number.isFinite(at) && at < snap.at) return;
        const seq = Number(p.seq ?? p.event?.seq);
        if ((p.seq ?? p.event?.seq) != null && Number.isFinite(seq) && seq <= snap.seq) return;
      }
      const ev = p.type === 'event' ? p.event : null;
      if (!ev?.type) { out.push(p); return; }
      const scope = scopeKeyOf(ev);
      if (ev.type === 'stream_event') {
        const inner = ev.event || {};
        if (inner.type === 'message_start') drawnStream.set(scope, !!inner.message?.id && seen.has(`m:${inner.message.id}`));
        if (drawnStream.get(scope)) return; // its message is on screen already
        if ((lastMessage.get(scope) ?? -1) > i) return; // a message later in the replay carries it
        out.push(p);
        return;
      }
      if (drawnKey(idKeys(ev))) return;
      if (snap?.keys.has(contentKey(ev))) return;
      out.push(p);
    });
    return out;
  }

  /** A journal entry the snapshot drew: its identities, its exact copy, the newest `at` / `seq`. */
  function noteSnapshot(entry) {
    const packet = entry.packet && typeof entry.packet === 'object' ? entry.packet : entry;
    const ev = packet.type === 'event' ? packet.event : (packet.role === 'assistant' && packet.message ? { type: 'assistant', message: packet.message } : null);
    if (ev?.type) {
      for (const k of idKeys(ev)) markSeen(k);
      if (snapshot && ev.type !== 'assistant' && ev.type !== 'user' && ev.type !== 'stream_event') snapshot.keys.add(contentKey(ev));
    }
    if (!snapshot) return;
    const ms = Date.parse(entry.at ?? '');
    if (Number.isFinite(ms)) snapshot.at = Math.max(snapshot.at, ms);
    const seq = Number(entry.seq);
    if (entry.seq != null && Number.isFinite(seq)) snapshot.seq = Math.max(snapshot.seq, seq);
  }

  /**
   * Main entry for `event` packets. Returns true when handled.
   * opts.silent: a replayed event (no motion, no announcements, no stale notices);
   * opts.replay: a reattach's missed packet (silent, and drawn like the journal: prompts too);
   * opts.at: its journal timestamp, so replayed racks know how long things took.
   */
  function handleEvent(ev, { silent = false, at = null, replay = false } = {}) {
    if (!ev?.type) return false;
    const was = { muted, clockAt, replayDraw };
    muted = muted || !!silent || !!replay;
    replayDraw = replayDraw || !!replay;
    if (at != null) { const ms = Date.parse(at); clockAt = Number.isFinite(ms) ? ms : clockAt; }
    try { return dispatch(ev, muted); }
    finally { muted = was.muted; clockAt = was.clockAt; replayDraw = was.replayDraw; }
  }

  function dispatch(ev, silent) {
    // A long call's heartbeat names the call as its parent: progress of that call, not a subagent's feed.
    ev = normalizeToolHeartbeat(ev);
    if (ev.type !== 'stream_event') for (const k of idKeys(ev)) markSeen(k); // deltas are never replayed as themselves
    const parentId = ev.parent_tool_use_id || ev.message?.parent_tool_use_id || null;
    const scope = scopeFor(parentId);
    const handled = route(ev, scope, parentId, silent);
    scope.lastAt = nowMs();
    return handled;
  }

  function route(ev, scope, parentId, silent) {
    switch (ev.type) {
      case 'stream_event':
        if (ev.event) handleStreamEvent(ev.event, scope);
        return true;
      case 'assistant': {
        const row = ev.message ? renderAssistant(ev.message, scope, ev) : null;
        lastAssistantRow = row;
        if (row && ev.error && row.classList.contains('asst-msg')) { // a synthetic API-error message
          row.classList.add('asst-msg-error');
          const content = Array.isArray(ev.message.content) ? ev.message.content : [];
          lastErrorText = typeof ev.message.content === 'string' ? ev.message.content.trim()
            : content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();
          if (!parentId) offerLimitWait(lastErrorText, { brainError: true });
        }
        return true;
      }
      case 'tool_result':
        updateToolResult(ev);
        return true;
      case 'user': {
        const content = Array.isArray(ev.message?.content) ? ev.message.content : [];
        const results = content.filter(block => block?.type === 'tool_result');
        // Claude's structured result (stdout / stderr apart) belongs to the message's one tool_result.
        const detail = results.length === 1 ? resultDetail(ev.tool_use_result) : null;
        let handled = false;
        for (const block of results) { updateToolResult({ tool_use_id: block.tool_use_id, content: block.content, is_error: block.is_error, detail }); handled = true; }
        if (!handled && !silent && typeof ev.message?.content === 'string' && ev.replay) appendUser(ev.message.content);
        return true;
      }
      case 'result': {
        flushStream(scope);
        // Codex/OpenCode/Antigravity also send an `error` packet; the SDK reports only here.
        const errorText = !parentId && ev.brain !== 'codex' && ev.brain !== 'opencode' && ev.brain !== 'antigravity' ? resultErrorText(ev, t) : '';
        if (errorText && !muted) turn.errored = true;
        // The stage on screen waits for the turn's verdict (onResult → finishTurn) before it folds.
        if (!parentId && !muted) grace = newestStage();
        if (grace) grace.holdUntil = Infinity;
        if (!parentId) endBursts(rootScope);
        // A journal's or a replay's turn ended here (live, finishTurn ends it): so did the route it ran.
        if (!parentId && muted) directRoute = null;
        // A turn that ended well: its last message's options in prose become items (no block of its own).
        if (!parentId && !ev.is_error && !String(ev.subtype || '').startsWith('error')) guessOffer();
        hooks.onResult?.(ev);
        if (errorText && errorText !== lastErrorText) appendError(errorText);
        if (!parentId) { lastErrorText = ''; rootScope.kept = null; releaseGrace(); }
        return true;
      }
      case 'system':
        return handleSystem(ev, silent);
      case 'tool_progress': {
        const step = ev.tool_use_id ? stepsById.get(ev.tool_use_id) : null;
        if (step && step.type === 'call' && step.state === 'running' && Number(ev.elapsed_time_seconds) >= 1) {
          step.progress = Math.round(Number(ev.elapsed_time_seconds)) || 0;
          refreshStep(step);
        }
        return true;
      }
      case 'tool_use_summary':
        if (ev.summary) appendStatus(String(ev.summary));
        return true;
      case 'auth_status':
        if (ev.error) appendError(String(ev.error));
        else if (!silent && Array.isArray(ev.output) && ev.output.length) appendStatus(ev.output.join('\n'), 'info');
        return true;
      case 'rate_limit_event':
        // Never a transcript row: providers repeat it with every response. The panel keeps one
        // notice and replaces it in place (live only: a replayed report may long since be over).
        if (!silent) hooks.onLimit?.(ev.rate_limit_info || {});
        return true;
      case 'conversation_reset':
        appendDivider(t('assistant.conversationReset', 'conversation reset'));
        return true;
      case 'mode_changed':
        hooks.onModeChanged?.(ev.mode, ev.planMode);
        return true;
      case 'subagent':
        return true;
      case 'synabun.memories':
        attachMemories(ev.memories, scope);
        return true;
      case 'synabun.memory_saved':
        appendMemorySaved(ev);
        return true;
      case 'synabun.dispatch':
        if (ev.run) upsertRunCard(ev.run);
        return true;
      case 'synabun.dispatch_result':
        if (ev.run) upsertRunCard(ev.run, { result: ev.result ?? null });
        return true;
      case 'assistant:ui_settled':
        if (ev.state === 'stale' && ev.surfaceId) {
          const record = forms.get(ev.surfaceId);
          if (record) { record.stale = true; record.form?.stale(); }
          for (const card of offers) {
            if (card.surfaceId !== ev.surfaceId) continue;
            card.stale();
            offers.delete(card);
          }
        }
        return true;
      case 'synabun.ui_action':
        settleUiAction(ev);
        return true;
      case 'synabun.user_prompt':
        if ((!silent || replayDraw) && ev.text) userPrompt(String(ev.text), { origin: ev.origin || null, imageCount: ev.images });
        return true;
      case 'synabun.error':
        appendError(ev.message);
        return true;
      case 'synabun.mailbox':
        appendMailbox(ev.items || ev.events || ev);
        return true;
      case 'synabun.route': {
        const phase = ev.phase || 'decided';
        noteDirectRoute(ev.route, phase); // the journal's too: a conversation opened again keeps the route of its last turn
        if (hooks.onRouteEvent?.(ev)) return true; // an open card represents it
        if (phase === 'card' && silent) return true; // replayed card: the pending control re-sends it
        upsertRouteLine(ev.route || {}, phase);
        return true;
      }
      case 'synabun.continuation':
        // A "do it here" pick on another model runs as a turn of its own: the route it approved goes on there.
        if (lastDirect) directRoute = { ...lastDirect, turn: turnActive ? turnSeq : null, rackAt: rackSeq };
        return true;
      case 'synabun.clarify':
        // The card itself arrives as a control_request; its outcome is a line (the panel's card shows it live).
        if (ev.phase !== 'card') appendStatus(clarifyLine(ev), 'info');
        return true;
      case 'synabun.automation':
        upsertAutomation(ev);
        return true;
      case 'synabun.continued':
        appendContinued(ev, { live: !silent });
        return true;
      default:
        return false;
    }
  }

  /** The turn result: bursts end here, what is still running never will, and the tail text is a message. */
  function endBursts(scope) {
    sealScope(scope);
    for (const rack of [...racks]) {
      if (rack.scope !== scope && !(scope === rootScope && rack.nested)) continue;
      let changed = false;
      for (const step of rack.steps) {
        if (step.state !== 'running' || step.stale) continue;
        if (step.type === 'think') { step.state = 'ok'; step.endedAt = nowMs(); } else step.stale = true;
        refreshStep(step);
        changed = true;
      }
      if (changed || rack.live) renderRack(rack);
    }
  }

  function closeStreamThinks() {
    for (const scope of [rootScope, ...scopes.values()]) {
      const think = scope.stream?.think;
      if (think && think.state === 'running') { think.state = 'ok'; think.endedAt = nowMs(); refreshStep(think); }
    }
  }

  /**
   * The turn ended. `holdMs`: the panel plays a one-shot (success, error) on
   * the character on screen, so its stage stays up that long before it folds.
   * `guess`: the turn ended well, so options its last message offers in prose may become items.
   */
  function finishTurn({ holdMs = 0, guess = true } = {}) {
    flushStream(rootScope);
    sealStreamRow(rootScope);
    if (rootScope.stream?.row) rootScope.stream.row.classList.remove('streaming');
    // The `result` usually guessed already; a turn that ended well without one gets it here (never a stopped or failed one).
    if (guess && !turn.errored) guessOffer();
    for (const scope of scopes.values()) flushStream(scope);
    closeStreamThinks();
    hideWorking();
    turnActive = false;
    if (directRoute && directRoute.turn === turnSeq) directRoute = null; // its turn is over
    const stage = grace || newestStage();
    grace = null;
    const hold = holdMs > 0 && !calm();
    if (stage) {
      if (hold) holdStage(stage, holdMs);
      else if (!stage.holdTimer) stage.holdUntil = 0; // a hold already running (the `done` after a result) keeps its time
    }
    endBursts(rootScope);
    foldShellRows();
    for (const rack of [...racks]) {
      const tail = liveTail(rack.scope) === rack;
      rack.closed = true;
      if (rack.live || tail || rack === stage) renderRack(rack);
    }
    if (hero?.parked) dismissHero();
  }

  /**
   * Rehydrate from GET /api/assistant/sessions/:id. Accepts transcript entries in
   * any of these shapes: raw envelope packets ({type:'event', event}), user turns
   * ({type:'query'|'user', prompt|text}), or role-tagged messages. The last burst
   * stays open (the window may end mid-turn; the live events continue it).
   */
  function renderTranscript(entries) {
    const list = Array.isArray(entries) ? entries : [];
    let failed = 0;
    let firstError = null;
    // The replay a reattach sends next repeats part of this window: planReplay leaves it out.
    snapshot = { keys: new Set(), at: -Infinity, seq: -Infinity };
    pendingSteer = null;
    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      // An entry that cannot be drawn costs that entry, never the rest of the history.
      try { renderEntry(entry); } catch (err) { failed += 1; firstError ||= err; }
    }
    if (failed) console.warn(`[assistant] ${failed} of ${list.length} transcript entries could not be drawn`, firstError);
    { const was = muted; muted = true; try { flushPendingSteer(); } finally { muted = was; } }
    flushStream(rootScope);
    sealStreamRow(rootScope);
    if (rootScope.stream?.row) rootScope.stream.row.classList.remove('streaming');
    for (const scope of scopes.values()) flushStream(scope);
    hideWorking();
    turnActive = false;
    for (const rack of [...racks]) renderRack(rack);
    // Drawn quietly: a card the history leaves open (nobody answered it yet) comes to life now.
    mascotChanged();
    scrollEnd(true);
  }

  function renderEntry(entry) {
    const was = { muted, clockAt };
    muted = true;
    const ms = entry.at != null ? Date.parse(entry.at) : NaN;
    clockAt = Number.isFinite(ms) ? ms : null;
    try { drawEntry(entry); noteSnapshot(entry); }
    finally { muted = was.muted; clockAt = was.clockAt; }
  }

  /**
   * A steer read from the journal or a prompt that carries one, drawn as the live view drew it: the cut turn's
   * "Interrupted.", the break and the notice (hooks.onSteerEntry, the panel's), never the model's [SynaBun Steer] line.
   */
  function drawSteer(steer) {
    if (!steer) return;
    try { hooks.onSteerEntry?.(steer); } catch { /* the panel is gone */ }
  }
  function flushPendingSteer() {
    const steer = pendingSteer;
    pendingSteer = null;
    drawSteer(steer);
  }
  /** A user prompt row, or the steer it is (its words in the notice). */
  function userPrompt(text, opts = {}) {
    const steered = steerPromptText(text);
    if (steered === null) { flushPendingSteer(); appendUser(text, opts); return; }
    // Live (and in a reattach's replay) the 'steered' packet drew the notice already; from the journal
    // (renderTranscript) it waits here (pendingSteer).
    if (!muted || replayDraw) { pendingSteer = null; return; }
    const steer = pendingSteer || { target: 'brain', text: steered, cut: true };
    // The cut reply's final message can still follow (Claude Code sends it late): the steer is drawn once it is in.
    if (cutMsgs.size) { pendingSteer = { ...steer, prompted: true }; return; }
    pendingSteer = null;
    drawSteer(steer);
  }

  /** The message an assistant journal entry carries, or null. */
  function journalMessage(packet, role) {
    if (packet.type === 'event') return packet.event?.type === 'assistant' ? packet.event.message || null : null;
    if (role === 'assistant') return packet.message || (packet.content ? packet : null);
    return null;
  }

  /**
   * A late final of a reply a steer cut, read from the journal: it takes the place of what that message drew (its
   * partial text row goes, a thinking rack stays above it), as renderAssistant's sealed rows do live.
   */
  function drawCutFinal(msg, draw) {
    const anchor = cutMsgs.get(msg.id)?.anchor;
    const row = draw();
    if (!row || !anchor?.isConnected || row === anchor) return;
    anchor.after(row);
    if (anchor._msgId === msg.id && anchor.classList.contains('msg-assistant') && row._text) anchor.remove();
    // The cut turn's usage / route lines (journaled before this late final; a partial that drew no row anchors on
    // its own automation row) go under the reply, as live: the panel's steerEntry then puts "Interrupted." above them.
    const trailing = [];
    for (let above = row.previousElementSibling; above?.classList.contains('asst-route-line'); above = above.previousElementSibling) trailing.unshift(above);
    if (trailing.length) row.after(...trailing);
    cutMsgs.set(msg.id, { anchor: row });
  }

  function drawEntry(entry) {
    const packet = entry.packet && typeof entry.packet === 'object' ? entry.packet : entry;
    const role = packet.role || packet.type;
    const msg = journalMessage(packet, role);
    if (msg?.id && cutMsgs.has(msg.id)) { drawCutFinal(msg, () => drawEntryRow(packet, role)); return; }
    // Anything else after the steer's prompt: the cut turn is over, its steer is drawn first.
    if (pendingSteer?.prompted) { cutMsgs = new Map(); flushPendingSteer(); }
    const row = drawEntryRow(packet, role);
    if (msg?.id) journalMsgs.set(msg.id, { anchor: row || $msgs.lastElementChild || null });
  }

  /** One journal entry drawn; an assistant message gives back the row it drew. */
  function drawEntryRow(packet, role) {
    // A steer (lib/assistant-runtime.js steerBrain, a worker run's 'steered' event): the brain's waits for its prompt,
    // so what the cut turn still sent is drawn above it; a run's is drawn where it is.
    if (packet.type === 'steered' || packet.type === 'synabun.steered') {
      const text = String(packet.text ?? '').trim();
      if (!text) return;
      if (packet.target === 'run' || packet.runId) { flushPendingSteer(); drawSteer({ target: 'run', runId: packet.runId || null, title: packet.title || '', text, cut: false }); return; }
      flushPendingSteer();
      pendingSteer = { target: 'brain', text, cut: packet.interruptedTurn !== false };
      cutMsgs = pendingSteer.cut ? journalMsgs : new Map();
      journalMsgs = new Map();
      return;
    }
    if (role === 'query' || role === 'user' || role === 'prompt') {
      const text = packet.prompt ?? packet.text ?? (typeof packet.content === 'string' ? packet.content : null);
      if (text != null && !packet.event) { userPrompt(String(text), { images: Array.isArray(packet.images) ? packet.images : [] }); journalMsgs = new Map(); return; }
    }
    // The runtime journals the user's prompts only as `synabun.user_prompt` events.
    if (packet.type === 'event' && packet.event?.type === 'synabun.user_prompt') {
      if (packet.event.text) userPrompt(String(packet.event.text), { origin: packet.event.origin || null, imageCount: packet.event.images });
      journalMsgs = new Map();
      return;
    }
    if (packet.type === 'event' && packet.event?.type === 'assistant') { lastAssistantRow = null; handleEvent(packet.event, { silent: true }); return lastAssistantRow; }
    if (packet.type === 'event' && packet.event) { handleEvent(packet.event, { silent: true }); return; }
    if (role === 'assistant' && (packet.message || packet.content)) return renderAssistant(packet.message || packet);
    if (packet.type && handleEvent(packet, { silent: true })) return;
    if (role === 'system' && packet.text) appendStatus(packet.text);
  }

  function dropAll() {
    for (const rack of [...racks]) dropRack(rack);
    stopTicker();
    stepsById.clear();
    for (const card of shoppingCards.values()) card.read?.abort();
    shoppingCards.clear();
  }

  function clear() {
    scrollFollow.setFollowing(true);
    clearTimeout(recutTimer);
    recutTimer = 0;
    toRecut.clear();
    for (const scope of scopes.values()) { if (scope.stream?.mdTimer) clearTimeout(scope.stream.mdTimer); if (scope.stream?.thinkTimer) clearTimeout(scope.stream.thinkTimer); }
    if (rootScope.stream?.mdTimer) clearTimeout(rootScope.stream.mdTimer);
    if (rootScope.stream?.thinkTimer) clearTimeout(rootScope.stream.thinkTimer);
    scopes.clear();
    dropStages();
    limitDock.clear();
    for (const offer of offers) { try { offer.wait?.destroy(); } catch { /* gone */ } }
    offers.clear();
    for (const record of forms.values()) record.form?.destroy();
    forms.clear();
    dropAsks();
    lastTextRow = null;
    sealedRows.clear();
    pendingSteer = null;
    for (const card of runCards.values()) { try { card._limitWait?.destroy(); } catch { /* gone */ } }
    runActivity.clear();
    runCards.clear();
    routeLines.clear();
    motion.disconnect(); // every holder it watched goes with the transcript
    styleCache.invalidate();
    autoRows.clear();
    turnFrames = [];
    rootScope.stream = null;
    rootScope.kept = null;
    rootScope.msgId = null;
    lastErrorText = '';
    hideWorking();
    turnActive = false;
    dropAll();
    runInfo.clear();
    dropHero();
    grace = null;
    turn = { calls: 0, last: null, errored: false, answerRow: null };
    directRoute = null;
    lastDirect = null;
    mcpWarned.clear();
    seen.clear();
    snapshot = null;
    waiting = null;
    closeEmptyMenu();
    $msgs.innerHTML = '';
    emptyEl = null;
    holdFollow(false);
    topGate.request();
  }

  return {
    el: $msgs,
    clear,
    destroy: () => { clear(); scrollFollow.destroy(); topGate.cancel(); stageResizes?.disconnect(); limitDock.destroy(); stopFontWatch(); },
    appendUser,
    settleUiAction,
    setUiForms,
    reconcileUiForms,
    appendAssistantMarkdown,
    appendStatus,
    appendError,
    appendStopFailure,
    clearStopFailure,
    appendDivider,
    appendNode,
    appendMemoryChips,
    appendMemorySaved,
    appendMailbox,
    upsertRunCard,
    /** A run update that never adds a card (the tray's sources): the card, its stage and the route line follow it. */
    syncRun,
    /** After a reload: these runs' cards again, next to the calls that dispatched them (see restoreRuns). */
    restoreRuns,
    /** What a run's worker does now: its stage's scene and step follow it. */
    setRunActivity,
    /** Scroll a run's card into view and focus it. */
    revealRun,
    /** For tests and devtools: a run card's stage ({ open, phase, scene, final, pose, step, label }) or null. */
    stageOf: (runId) => stages.get(runId)?.state() || null,
    patchRunUsage,
    upsertRouteLine,
    registerRouteLine,
    removeRouteLine,
    getRouteLine: (routeId) => routeLines.get(routeId) || null,
    upsertAutomation,
    getRunCard: (runId) => runCards.get(runId) || null,
    handleEvent,
    /** The live gate for an event (false: already drawn); registers what it lets through. */
    claimEvent,
    /** A reattach's buffered packets minus what is on screen (see planReplay). */
    planReplay,
    /** What the reattach said (a turn runs or not): a route the journal left open goes only to that turn (see reattached). */
    reattached,
    /** Forget what was drawn (a brain switch starts a new id space). */
    forgetSeen: () => { seen.clear(); snapshot = null; },
    /** A card waits on the user: `toolUseId` names the call it holds (the newest live stage when unknown); false clears it. */
    setWaiting,
    /** A shell command of the brain changed: its call's row and terminal block follow (asst-shell-logic.js). */
    noteShell,
    /** The session's usage-limit report changed: this turn's waiting card counts to its reset time. */
    noteLimit,
    /** Dismiss the Assistant's own limit-wait card (a provider switch already decided what follows). */
    clearLimitWait: () => limitDock.set('brain', null),
    finishTurn,
    renderTranscript,
    showWorking,
    hideWorking,
    isWorkingShown: () => !!working?.isConnected,
    showEmpty,
    offerGreeting,
    refreshEmpty: renderSuggestions,
    setDrafting,
    isEmpty: () => !!emptyEl,
    scrollEnd,
    isNearBottom,
    md,
    /** The character on screen, for the panel's director: { kind, rig, el, hold(on), restore() } or null. */
    mascot: visibleMascot,
    /** What this turn did: real calls (not the prompt-time recall), whether the last one failed, a turn error. */
    turnStats: () => ({ calls: turn.calls, lastFailed: turn.last?.state === 'error', errored: turn.errored }),
    /** The text of the turn's last message at the root ('' when it folded into a rack or there was none). */
    turnAnswer: () => (turn.answerRow?.isConnected ? (turn.answerRow.querySelector('.asst-md')?.textContent || '').replace(/\s+/g, ' ').trim() : ''),
  };
}
