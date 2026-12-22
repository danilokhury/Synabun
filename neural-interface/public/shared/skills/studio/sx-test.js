// ═══════════════════════════════════════════
// SynaBun Neural Interface — Skills Studio 2.0: the Test tab, what it decides (P4)
// ═══════════════════════════════════════════
//
// Everything the Test tab decides without a page (sx-test-view.js draws it): whether this workspace can be tested
// and which version is, the form and its defaults (no runtime model is preselected; the grader uses the owner's saved
// Review route unless overridden explicitly), the request it sends, the runtime and model choices (the server's
// runtimes, the Assistant's one model catalog), and what a run shows: the headline per runtime, the case rows, the
// trigger rows, the suite notes, whether a result is stale, the history and the trial navigation.
// Strings are the view's (skillsStudio.test.*): this module returns codes and numbers.

import { EVALS_PATH, readSuite } from '../ss-evals.js';
import { BUDGET_CHOICES, EVAL_DEFAULTS, MINUTE_CHOICES, REPETITION_CHOICES, isActiveEvalRun, runtimeKey, suiteCounts } from '../ss-eval-plan.js';
import { isTrialUngraded, staleness } from '../ss-eval-grade.js';
import { optimiserSplits } from '../ss-eval-optimise.js';

export { isActiveEvalRun, BUDGET_CHOICES, MINUTE_CHOICES, REPETITION_CHOICES };
export const TEST_KIND_CHOICES = Object.freeze(['both', 'task', 'trigger']);
export const BASELINE_CHOICES = Object.freeze(['no-skill', 'revision', 'off']);
export const EXPORT_FORMATS = Object.freeze(['native', 'skill-creator', 'agent-skills']);
export const TEST_FORM_KEY = 'skills-studio-test-form';
export const REVIEW_GRADER_STATUSES = Object.freeze(['ready', 'missing', 'missing_model', 'unsupported_provider', 'unavailable']);
const PROVIDERS = ['claude-code', 'codex', 'opencode'];


/** Extract a structured API error code from an error object or its response body. */
export const errorCodeOf = (error) => (typeof (error?.code || error?.body?.code) === 'string' ? (error?.code || error?.body?.code) : null);

/** Label an executed runtime and retain a visibly different requested target. */
export function executionLabel(t, actual, requested, label = r => `${r.provider}${r.model ? `/${r.model}` : ''}`) {
  const requests = (Array.isArray(requested) ? requested : [requested]).filter(Boolean);
  const shown = label(actual || requests[0] || {});
  const different = requests.filter(r => r.provider !== actual?.provider || (r.model || null) !== (actual?.model || null));
  return different.length && actual ? t('skillsStudio.test.runtimeActual', { actual: shown, requested: different.map(label).join(', ') }) : shown;
}

/** API errors are codes, never server prose. Unknown failures keep a diagnostic code in the page's language. */
export function testErrorText(t, error) {
  const code = errorCodeOf(error);
  if (code === 'grader_choice_required') {
    const problem = error?.body?.problems?.[0]?.code || error?.problems?.[0]?.code || null;
    const problemKeys = {
      'grader-model-required': 'graderModelRequired',
      'grader-route-missing': 'graderRouteMissing',
      'grader-route-model-missing': 'graderRouteModelMissing',
      'grader-route-unsupported': 'graderRouteUnsupported',
      'grader-route-unavailable': 'graderRouteUnavailable',
    };
    return t(`skillsStudio.test.errors.${problemKeys[problem] || 'graderChoiceRequired'}`);
  }
  const keys = {
    WORKER_BROWSER: 'workerBrowser',
    PAGE_SECRET_REQUIRED: 'pageSession', UI_HEADER_REQUIRED: 'pageSession',
    GUEST_FORBIDDEN: 'owner', UI_ONLY: 'owner', WORKERS_NOT_PERMITTED: 'owner',
    ASSISTANT_CREDENTIAL_REQUIRED: 'owner', OWNER_REQUIRED: 'owner',
    runtime_unavailable: 'unavailable', grader_unavailable: 'unavailable',
    model_unavailable: 'unavailable', MODEL_UNKNOWN: 'unavailable', MODEL_DISABLED: 'unavailable',
    runtime_model_required: 'runtimeModelRequired', model_switched_off: 'modelSwitchedOff',
    grader_codex_not_allowed: 'graderCodexNotAllowed',
    codex_not_confirmed: 'codex', not_found: 'missing', revision_not_found: 'missing',
    queue_full: 'queueFull', evals_unavailable: 'notReady', suite_invalid: 'suite',
    optimise_unavailable: 'optimise', time_below_estimate: 'time',
  };
  if (keys[code]) return t(`skillsStudio.test.errors.${keys[code]}`);
  return t('skillsStudio.test.errors.request', { code: typeof code === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(code) ? code : 'network' });
}

/**
 * A problem of the suite the page words in its own language: the skillsStudio.test.head.* string and its values for a
 * test file a runtime would load by itself (its settings or code, an instruction file at the top of the test folder,
 * a name another file system reads as another file's), or null (the problem's own words are shown).
 */
export function suiteErrorCopy(e) {
  if (!e || typeof e.file !== 'string' || !e.file) return null;
  if (e.code === 'file-config') return { key: 'skillsStudio.test.head.fixtureConfig', params: { file: e.file, name: e.name || '' } };
  if (e.code === 'file-instructions') return { key: 'skillsStudio.test.head.fixtureInstructions', params: { file: e.file, name: e.name || '' } };
  if (e.code === 'file-alias') return { key: 'skillsStudio.test.head.fixtureAlias', params: { file: e.file } };
  return null;
}

/**
 * Whether a workspace can be tested, and which version: a library skill's latest revision (the draft's unsaved or
 * unversioned changes are not in it: the tab says so). → { mode, revisionId, draftChanged }
 *   mode: 'ok' | 'older-server' (no `evals` capability yet) | 'not-library' (a folder of a runtime: add it to the
 *   library first) | 'no-revision' (a new draft with no version yet) | 'guest'
 */
export function testSubject(ws, { caps = new Set(), capsKnown = true, guest = false, changedFiles = () => [] } = {}) {
  if (guest) return { mode: 'guest', revisionId: null, draftChanged: false };
  if (capsKnown && !caps.has('evals')) return { mode: 'older-server', revisionId: null, draftChanged: false };
  const s = ws?.subject || {};
  if (s.readsFiles !== 'library' || !ws.skill) return { mode: 'not-library', revisionId: null, draftChanged: false, canAdopt: !!s.canAdopt };
  const revisionId = ws.skill.pointers?.latest || ws.revision?.revisionId || null;
  if (!revisionId) return { mode: 'no-revision', revisionId: null, draftChanged: false };
  const draftChanged = !!(ws.draft && ws.revision && changedFiles(ws.revision.manifest?.files || [], ws.draft.files || []).length);
  return { mode: 'ok', revisionId, draftChanged };
}

/** Whether the tested version has test prompts (its manifest names evals/evals.json). */
export const hasSuite = (revision) => !!(revision?.manifest?.files || []).some((f) => f.path === EVALS_PATH);

/** The suite as the page reads it (the same reader as the server): cases, counts, errors, warnings. */
export function readSuiteText(text, { skillName = '', description = '' } = {}) {
  const read = readSuite(String(text ?? ''), { skillName, description });
  return { ok: read.ok, errors: read.errors, warnings: read.warnings, cases: read.cases, counts: suiteCounts(read.cases) };
}

/** What the suite allows: a final check needs held-out cases; an optimisation a positive and a near-miss to train on and a validation case. */
export function suiteAllows(cases) {
  const list = cases || [];
  const optimise = optimiserSplits(list);
  return {
    run: list.some((c) => c.split !== 'test'),
    final: list.some((c) => c.split === 'test'),
    optimise: optimise.problems.length === 0,
    optimiseProblems: optimise.problems,
    tasks: list.some((c) => c.kind === 'task' && c.split !== 'test'),
    triggers: list.some((c) => c.kind === 'trigger' && c.split !== 'test'),
  };
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A runtime the owner opts into per skill version (Codex: its shell can read files anywhere on the computer). */
export const isOptInRuntime = (provider, options = null) => provider === 'codex' || !!(options?.runtimes || []).find((r) => r.provider === provider && r.optIn);

/** Whether a form runtime/grader value names both a supported provider and an explicit non-"auto" model. */
export function isExplicitRuntime(value) {
  const r = runtimeOf(value);
  if (!r || typeof r.model !== 'string') return false;
  const m = r.model.trim();
  return m.length > 0 && m.toLowerCase() !== 'auto';
}

/** Whether every runtime row of the form has an explicit provider and model (at least one row). */
export function hasCompleteRuntimes(form) {
  const list = Array.isArray(form?.runtimes) ? form.runtimes : [];
  return list.length > 0 && list.every(isExplicitRuntime);
}

/** Keep non-empty runtime picks unique (at most 3) and at most one blank placeholder row. */
export function dedupeRuntimes(list) {
  const out = [];
  const seen = new Set();
  let blank = false;
  for (const item of Array.isArray(list) ? list : []) {
    const v = typeof item === 'string' ? item : '';
    if (!v) {
      if (!blank) { out.push(''); blank = true; }
      continue;
    }
    if (seen.has(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= 3) break;
  }
  return out.length ? out.slice(0, 3) : [''];
}

/** Whether a run of `purpose` over `cases` with `form` needs a grader model (model-graded assertion or blind comparison). */
export function suiteNeedsGrader(cases, form, { purpose = 'evals' } = {}) {
  if (purpose === 'optimise') return false;
  const kinds = !form?.kinds || form.kinds === 'both' ? ['task', 'trigger'] : [form.kinds];
  if (!kinds.includes('task')) return false;
  const splits = purpose === 'final' ? ['test'] : ['train', 'validation'];
  return (cases || []).some((c) => c.kind === 'task' && splits.includes(c.split) && ((c.assertions || []).some((a) => !a.check) || !!c.compare));
}

/**
 * The owner's saved Review route grader as exposed by GET /evals/options (`options.reviewGrader`) or POST /evals/estimate.
 * Returns `{ status, available, usable, provider, model, effort, optIn, reason, chosen: 'review-route' }`.
 * `status` is `'unknown'` until the server sends `reviewGrader`.
 */
export function reviewGraderOf(options) {
  const empty = (status) => ({ status, available: false, usable: false, provider: null, model: null, effort: null, optIn: false, reason: null, chosen: 'review-route' });
  if (!isObject(options) || !Object.prototype.hasOwnProperty.call(options, 'reviewGrader')) return empty('unknown');
  const raw = options.reviewGrader;
  if (!isObject(raw)) return empty('missing');
  const provider = typeof raw.provider === 'string' && raw.provider.trim() ? raw.provider.trim() : null;
  const rawModel = typeof raw.model === 'string' ? raw.model.trim() : '';
  const model = rawModel && rawModel.toLowerCase() !== 'auto' ? rawModel : null;
  const effort = typeof raw.effort === 'string' && raw.effort.trim() ? raw.effort.trim() : null;
  const reason = typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : null;
  const row = provider ? (options.runtimes || []).find((r) => r.provider === provider) : null;
  let status = REVIEW_GRADER_STATUSES.includes(raw.status) ? raw.status : null;
  if (!status) {
    if (!provider) status = 'missing';
    else if (!PROVIDERS.includes(provider)) status = 'unsupported_provider';
    else if (!model) status = 'missing_model';
    else if (raw.available === false || row?.available === false) status = 'unavailable';
    else status = 'ready';
  }
  if (status === 'ready') {
    if (!provider) status = 'missing';
    else if (!PROVIDERS.includes(provider)) status = 'unsupported_provider';
    else if (!model) status = 'missing_model';
    else if (raw.available === false || row?.available === false) status = 'unavailable';
  }
  const usable = status === 'ready';
  const optIn = raw.optIn === true || (!!provider && isOptInRuntime(provider, options));
  return { status, available: usable, usable, provider, model, effort, optIn, reason, chosen: 'review-route' };
}

/** The grader that will be used for the form: an explicit pick ('request'), else the estimate's grader or Review route ('review-route'). */
export function resolvedGrader(form, options = null, estimate = null) {
  if (isExplicitRuntime(form?.grader)) {
    const r = runtimeOf(form.grader);
    const eg = estimate?.grader;
    const same = eg && eg.provider === r.provider && (eg.model || null) === r.model;
    return {
      status: 'ready', available: true, usable: true, provider: r.provider, model: r.model,
      effort: same ? (eg.effort || null) : null, independent: same ? eg.independent : undefined,
      optIn: isOptInRuntime(r.provider, options), reason: null, chosen: 'request',
    };
  }
  if (estimate?.grader?.provider && estimate?.grader?.model) {
    const g = estimate.grader;
    return {
      status: 'ready', available: true, usable: true, provider: g.provider, model: g.model,
      effort: g.effort || null, independent: g.independent,
      optIn: isOptInRuntime(g.provider, options), reason: null,
      chosen: g.chosen === 'request' ? 'request' : 'review-route',
    };
  }
  if (isObject(estimate) && Object.prototype.hasOwnProperty.call(estimate, 'reviewGrader')) {
    return reviewGraderOf({ ...(isObject(options) ? options : {}), reviewGrader: estimate.reviewGrader });
  }
  return reviewGraderOf(options);
}

/**
 * The form, from what was kept: no runtime model is preselected (the owner picks each provider and model that answers
 * before Run is enabled), and the grader starts blank so it defaults to the owner's saved Review route.
 */
export function defaultForm(_options, stored = null) {
  const s = isObject(stored) ? stored : {};
  return {
    kinds: TEST_KIND_CHOICES.includes(s.kinds) ? s.kinds : 'both',
    runtimes: [''],
    baseline: BASELINE_CHOICES.includes(s.baseline) ? s.baseline : EVAL_DEFAULTS.baseline,
    baselineRevisionId: typeof s.baselineRevisionId === 'string' ? s.baselineRevisionId : '',
    taskReps: REPETITION_CHOICES.includes(s.taskReps) ? s.taskReps : EVAL_DEFAULTS.repetitions.task,
    triggerReps: REPETITION_CHOICES.includes(s.triggerReps) ? s.triggerReps : EVAL_DEFAULTS.repetitions.trigger,
    grader: '',
    budgetUsd: BUDGET_CHOICES.includes(s.budgetUsd) ? s.budgetUsd : EVAL_DEFAULTS.budgetUsd,
    maxMinutes: MINUTE_CHOICES.includes(s.maxMinutes) ? s.maxMinutes : EVAL_DEFAULTS.maxMinutes,
    judge: s.judge !== false,
  };
}

/** What of a form is kept between openings (revision ids, runtime models and grader overrides are never carried over). */
export const storedForm = (form) => ({
  kinds: form.kinds, runtimes: [], baseline: form.baseline === 'revision' ? 'no-skill' : form.baseline,
  taskReps: form.taskReps, triggerReps: form.triggerReps, grader: '', budgetUsd: form.budgetUsd, maxMinutes: form.maxMinutes, judge: form.judge,
});

/** Whether any answering runtime row of the form uses Codex. */
export const formRuntimeUsesCodex = (form) => (form?.runtimes || []).some((v) => String(v).split('|')[0] === 'codex');

/** Whether a form puts Codex to work (a runtime row, an explicit grader, or the saved Review route grader when grading is needed). */
export function formUsesCodex(form, { options = null, estimate = null, needsGrader = true, codexRefused = false } = {}) {
  if (codexRefused) return true;
  if (formRuntimeUsesCodex(form)) return true;
  const explicitGrader = String(form?.grader || '');
  if (explicitGrader) return explicitGrader.split('|')[0] === 'codex';
  if (!needsGrader) return false;
  if (estimate?.grader?.provider === 'codex') return true;
  const rg = isObject(estimate) && Object.prototype.hasOwnProperty.call(estimate, 'reviewGrader')
    ? reviewGraderOf({ ...(isObject(options) ? options : {}), reviewGrader: estimate.reviewGrader })
    : reviewGraderOf(options);
  if (rg.usable && rg.provider === 'codex') return true;
  return rg.status === 'unknown' && estimate?.codex?.required === true;
}

/**
 * What the Test tab says about Codex for a form and its estimate: null when the form does not use Codex, else
 * { confirmed, at (when the newest confirmation was made), revisionIds (the versions to confirm: the tested one, and
 * the earlier one it is compared with on Codex), pending }. Unknown until the estimate says: not confirmed.
 */
export function codexStatus(form, estimate, { revisionId = null, baselineRevisionId = null, options = null, needsGrader = true, codexRefused = false } = {}) {
  if (!formUsesCodex(form, { options, estimate, needsGrader, codexRefused })) return null;
  const c = estimate?.codex;
  const fallbackIds = [revisionId, ...(form?.baseline === 'revision' && baselineRevisionId ? [baselineRevisionId] : [])].filter(Boolean);
  const revisions = Array.isArray(c?.revisions) && c.revisions.length
    ? c.revisions
    : fallbackIds.length
      ? fallbackIds.map((id) => ({ revisionId: id, trusted: false, at: null }))
      : [{ revisionId: null, trusted: false, at: null }];
  const at = revisions.map((r) => r.at).filter(Boolean).sort().pop() || null;
  const revisionIds = revisions.map((r) => r.revisionId).filter(Boolean);
  const confirmed = codexRefused ? false : (c ? c.confirmed === true : false);
  const pending = revisions.filter((r) => !r.trusted).map((r) => r.revisionId).filter(Boolean);
  return { confirmed, at, revisionIds, pending: codexRefused && !pending.length ? revisionIds : pending };
}

/** Whether Run / Final check / Improve description can start right now, and the short reason code when blocked. */
export function runReadiness(st, { guest = false, purpose = 'evals' } = {}) {
  const form = st?.form || null;
  const suite = st?.suite || null;
  const options = st?.options || null;
  const estimate = st?.estimate || null;
  const allows = suiteAllows(suite?.cases || []);
  const running = !!(st?.run && isActiveEvalRun(st.run.state));
  const noRuntime = !!(options && !(options.runtimes || []).some((r) => r.available));
  const needsGrader = suite ? suiteNeedsGrader(suite.cases, form, { purpose }) : purpose !== 'optimise';
  const reviewGrader = isObject(estimate) && Object.prototype.hasOwnProperty.call(estimate, 'reviewGrader')
    ? reviewGraderOf({ ...(isObject(options) ? options : {}), reviewGrader: estimate.reviewGrader })
    : reviewGraderOf(options);
  const effectiveForm = purpose === 'optimise' ? { ...(form || {}), runtimes: (form?.runtimes || []).slice(0, 1), grader: '' } : form;
  const missingModel = !hasCompleteRuntimes(form) || (purpose === 'evals' && st?.estimateErrorCode === 'runtime_model_required');
  const invalidExplicitGrader = !!form?.grader && !isExplicitRuntime(form.grader);
  const missingGrader = needsGrader && (
    invalidExplicitGrader
    || (!form?.grader && ((reviewGrader.status !== 'unknown' && !reviewGrader.usable) || (purpose === 'evals' && st?.estimateErrorCode === 'grader_choice_required')))
  );
  const codexRefused = purpose === 'optimise'
    ? (st?.codexRefused === 'codex_not_confirmed' && formRuntimeUsesCodex(effectiveForm))
    : (st?.codexRefused === 'grader_codex_not_allowed' || st?.codexRefused === 'codex_not_confirmed');
  const codexSource = estimate || (st?.codexSeen ? { codex: { confirmed: st.codexSeen.confirmed, revisions: st.codexSeen.revisions } } : null);
  const codex = codexStatus(effectiveForm, codexSource, {
    revisionId: st?.revisionId || null,
    baselineRevisionId: form?.baselineRevisionId || null,
    options,
    needsGrader,
    codexRefused,
  });
  const codexBlocked = (!!codex && !codex.confirmed) || codexRefused;
  const ceilingBlocked = !!estimate?.ceiling;
  const purposeAllowed = purpose === 'final' ? allows.final : purpose === 'optimise' ? allows.optimise : allows.run;

  let reason = 'ready';
  if (guest) reason = 'guest';
  else if (!suite) reason = 'reading';
  else if (!suite.ok) reason = 'fixFirst';
  else if (!purposeAllowed) reason = 'onlyHeld';
  else if (noRuntime) reason = 'noRuntime';
  else if (missingModel) reason = 'pickModel';
  else if (missingGrader) reason = 'pickGrader';
  else if (codexBlocked) reason = formRuntimeUsesCodex(effectiveForm) ? 'codexFirst' : 'codexGraderFirst';
  else if (ceilingBlocked) reason = 'raiseCeiling';
  else if (running) reason = 'running';

  const disabled = guest || !suite || !suite.ok || !purposeAllowed || noRuntime || !!st?.starting
    || missingModel || missingGrader || codexBlocked || ceilingBlocked || (purpose !== 'evals' && running);
  return { disabled, reason, codex, needsGrader, reviewGrader, missingModel, missingGrader, codexBlocked, ceilingBlocked, noRuntime, running };
}

/**
 * The safety lines of the Test tab, per runtime the form uses (codes; the view words them): 'held' for Claude Code
 * and OpenCode (only the skill under test, the folder, a shell with no network and no home folder), 'codex' for Codex.
 */
export function safetyLines(form, options = null) {
  const used = [...new Set((form?.runtimes || []).map((v) => String(v).split('|')[0]).filter(Boolean))];
  const known = (options?.runtimes || []).map((r) => r.provider);
  return used.filter((p) => !known.length || known.includes(p)).map((provider) => ({ provider, code: isOptInRuntime(provider, options) ? 'codex' : 'held', shell: (options?.runtimes || []).find((r) => r.provider === provider)?.shell === true }));
}

/** A runtime value of the form ("provider" or "provider|model") as the request names it. */
export function runtimeOf(value) {
  const [provider, ...rest] = String(value || '').split('|');
  const model = rest.join('|').trim();
  return PROVIDERS.includes(provider) ? { provider, ...(model ? { model } : {}) } : null;
}

/**
 * The request a press sends. `purpose`: 'evals' (Run evals), 'final' (the held-out check), 'optimise' (the
 * description: triggers only, three repetitions, one runtime). `caseIds`: a rerun of some cases.
 */
export function requestOf(form, { revisionId, purpose = 'evals', caseIds = null } = {}) {
  const runtimes = (form.runtimes || []).map(runtimeOf).filter(Boolean);
  const body = { revisionId, purpose, runtimes: purpose === 'optimise' ? runtimes.slice(0, 1) : runtimes, budgetUsd: form.budgetUsd, maxMinutes: form.maxMinutes, judge: form.judge };
  if (purpose !== 'optimise') {
    body.kinds = form.kinds === 'both' ? ['task', 'trigger'] : [form.kinds];
    body.baseline = form.baseline;
    if (form.baseline === 'revision' && form.baselineRevisionId) body.baselineRevisionId = form.baselineRevisionId;
    body.repetitions = { task: form.taskReps, trigger: form.triggerReps };
  } else body.repetitions = { trigger: Math.max(3, form.triggerReps) };
  if (form.grader) {
    const grader = runtimeOf(form.grader);
    if (grader) body.grader = grader;
  }
  if (Array.isArray(caseIds) && caseIds.length) body.caseIds = caseIds;
  return body;
}

/**
 * A runtime or grader dropdown's entries: only explicit provider|model entries from the model catalog (never a
 * provider's cheap default model or "auto"). A provider that cannot run here, or has no catalog models loaded yet,
 * is one disabled line. `words`: { provider(p), providerOff(p, reason), model?(p, m), loadingModels?(p), noModels?(p),
 * catalogError?(p) }.
 */
export function runtimeEntries({ options, catalog = null, selected = '', words, allowNone = false, noneLabel = '', noneDisabled = false, catalogError = false, unavailable = null }) {
  const activeSelected = isExplicitRuntime(selected) ? selected : '';
  const entries = allowNone ? [{ value: '', label: noneLabel, selected: !activeSelected, ...(noneDisabled ? { disabled: true } : {}) }] : [];
  const labelForModel = (p, m) => (typeof words.model === 'function' ? words.model(p, m) : `${words.provider(p)} · ${String(m.label || m.id)}`);
  for (const row of options?.runtimes || []) {
    const p = row.provider;
    if (!row.available) { entries.push({ group: words.provider(p), options: [{ value: p, label: words.providerOff(p, row.reason || ''), disabled: true, selected: false }] }); continue; }
    const options_ = [];
    for (const m of (Array.isArray(catalog?.[p]) ? catalog[p] : []).slice(0, 60)) {
      if (!m?.id || m.status === 'unavailable') continue;
      const id = String(m.id).trim();
      if (!id || id.toLowerCase() === 'auto') continue;
      const value = `${p}|${id}`;
      // A model the user switched off (`unavailable`) is never offered; when it is the pick it is shown below.
      if (typeof unavailable === 'function' && unavailable(value) === true) continue;
      options_.push({ value, label: labelForModel(p, m), selected: activeSelected === value });
    }
    if (!options_.length) {
      const emptyLabel = catalogError
        ? (typeof words.catalogError === 'function' ? words.catalogError(p) : words.providerOff(p, ''))
        : catalog === null
          ? (typeof words.loadingModels === 'function' ? words.loadingModels(p) : words.providerOff(p, ''))
          : (typeof words.noModels === 'function' ? words.noModels(p) : words.providerOff(p, ''));
      options_.push({ value: `${p}|`, label: emptyLabel, disabled: true, selected: false });
    }
    entries.push({ group: words.provider(p), options: options_ });
  }
  if (activeSelected && !entries.some((e) => (e.options || [e]).some((o) => o.value === activeSelected))) {
    const r = runtimeOf(activeSelected);
    // A pick of a model that is switched off stays the choice, greyed and marked, so what is shown is what a run
    // names: the start is refused until another is picked (sx-test-view.js start).
    const gone = !!r && typeof unavailable === 'function' && unavailable(activeSelected) === true;
    const label = r ? `${words.provider(r.provider)} · ${r.model}` : '';
    if (r) entries.push({ value: activeSelected, label: gone && typeof words.unavailable === 'function' ? words.unavailable(label) : label, selected: true, ...(gone ? { disabled: true } : {}) });
  }
  return entries;
}

/** The trials of a run grouped for its live list: per case, its trials in order. */
export function trialGroups(run) {
  const groups = new Map();
  for (const t of run?.trials || []) {
    const key = `${t.kind}:${t.caseId}`;
    if (!groups.has(key)) groups.set(key, { kind: t.kind, caseId: t.caseId, split: t.split, trials: [] });
    groups.get(key).trials.push(t);
  }
  return [...groups.values()];
}

const finiteOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const rateOf = (v) => finiteOrNull(isObject(v) ? v.mean : v);
const countOf = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
const rawDeltaTone = (delta) => (delta === null ? 'none' : delta > 0.0001 ? 'up' : delta < -0.0001 ? 'down' : 'flat');

/** Whether a full or compact task trial has ungraded model-graded assertions (legacy records count as graded). */
export function isUngradedTrial(t) {
  if (!t || (t.kind !== undefined && t.kind !== 'task')) return false;
  if (t.grade) return isTrialUngraded(t);
  if (typeof t.ungraded === 'number') return t.ungraded > 0;
  if (typeof t.complete === 'boolean') return !t.complete;
  return false;
}

/** The state word of a trial for its dot and its label: running, passed, failed, picked, skipped… */
export function trialTone(t) {
  if (t.status === 'running') return 'running';
  if (t.status === 'pending') return 'pending';
  if (['skipped', 'cancelled'].includes(t.status)) return 'skipped';
  if (t.status !== 'completed') return 'error';
  if (t.kind === 'trigger') {
    const o = t.trigger?.observed ?? t.observed;
    if (o === null || o === undefined) return 'error';
    return o === t.expected || (t.expected === undefined && o) ? 'pass' : 'fail';
  }
  const rate = t.grade?.passRate ?? t.passRate;
  if (isUngradedTrial(t)) return rate === null || rate === undefined ? 'neutral' : 'partial';
  if (rate === null || rate === undefined) return 'neutral';
  return rate >= 0.999 ? 'pass' : rate > 0 ? 'partial' : 'fail';
}

/** Warning banner model when a run carries a `grader-failed` summary note, or null. */
export function graderFailedBanner(run) {
  const list = Array.isArray(run?.summary?.notes) ? run.summary.notes : Array.isArray(run?.notes) ? run.notes : [];
  const note = list.find((n) => n && n.kind === 'grader-failed');
  if (!note) return null;
  return {
    kind: 'grader-failed',
    tone: 'warn',
    count: countOf(note.count),
    message: typeof note.message === 'string' ? note.message.trim() : '',
  };
}

/**
 * Headline display state for a runtime's task summary (accepts either raw summarizeRun().runtimes[].task or
 * reportModel().runtimes[].task). Legacy summaries without ungraded fields stay unchanged (`state: 'graded'`).
 */
export function taskHeadline(task, { baseline = 'no-skill' } = {}) {
  if (!task) return null;
  const candidate = rateOf(task.candidate);
  const baselineRate = rateOf(task.baseline);
  const delta = finiteOrNull(task.delta);
  const pairs = countOf(task.pairs);
  const gradedTrials = typeof task.gradedTrials === 'number' && Number.isFinite(task.gradedTrials) ? countOf(task.gradedTrials) : null;
  const ungradedTrials = countOf(task.ungradedTrials);
  const ungradedPairs = countOf(task.ungradedPairs);
  const hasUngraded = ungradedTrials > 0 || ungradedPairs > 0;
  const allUngraded = hasUngraded && pairs === 0 && candidate === null && baselineRate === null && delta === null;
  const partial = hasUngraded && !allUngraded;
  const ungradedUnit = !hasUngraded ? null : baseline !== 'off' && ungradedPairs > 0 ? 'pairs' : 'trials';
  const ungradedCount = ungradedUnit === 'pairs' ? ungradedPairs : ungradedUnit === 'trials' ? ungradedTrials : 0;
  const ungradedLabel = hasUngraded ? `${ungradedCount} ungraded` : null;
  const state = allUngraded ? 'ungraded' : partial ? 'partial' : 'graded';
  const label = allUngraded ? 'Ungraded' : pct(candidate);
  const baseTone = rawDeltaTone(delta);
  const deltaTone = allUngraded ? 'warn' : partial ? (delta === null ? 'none' : delta < -0.0001 ? 'down' : 'warn') : baseTone;
  const tone = hasUngraded ? 'warn' : baseline === 'off' ? 'none' : baseTone;
  return {
    state, tone, deltaTone, label,
    baselineLabel: pct(baselineRate),
    deltaLabel: allUngraded ? '—' : pts(delta),
    pairs, gradedTrials, ungradedTrials, ungradedPairs, ungradedCount, ungradedUnit, ungradedLabel,
  };
}

/** Warning badge for a task case row with ungraded trials ('ungraded' when nothing graded remains, else 'partial'), or null. */
export function caseBadge(c) {
  if (!c) return null;
  const ungradedTrials = countOf(c.ungradedTrials);
  const ungradedPairs = countOf(c.ungradedPairs);
  if (ungradedTrials === 0 && ungradedPairs === 0 && c.partial !== true) return null;
  const candidateRate = rateOf(c.candidateRate !== undefined ? c.candidateRate : c.candidate);
  const baselineRate = rateOf(c.baselineRate !== undefined ? c.baselineRate : c.baseline);
  const hasGraded = countOf(c.pairs) > 0 || candidateRate !== null || baselineRate !== null;
  const kind = hasGraded ? 'partial' : 'ungraded';
  return { kind, label: kind, tone: 'warn', ungradedTrials, ungradedPairs };
}

/** Delta tone for a task case row: never green 'up' when the case has ungraded trials; regressions stay 'down'. */
export function caseDeltaTone(c) {
  const outcome = c?.outcome;
  const hasUngraded = countOf(c?.ungradedTrials) > 0 || countOf(c?.ungradedPairs) > 0 || c?.partial === true;
  if (hasUngraded) return outcome === 'worse' ? 'down' : 'warn';
  return outcome === 'better' ? 'up' : outcome === 'worse' ? 'down' : outcome === 'same' ? 'flat' : 'none';
}

/** Grader failure message for a full or compact trial (falls back to the first errored model assertion's evidence), or null. */
export function trialGraderError(trial) {
  if (!trial) return null;
  const direct = trial.grade ? trial.grade.graderError : trial.graderError;
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  if (!isUngradedTrial(trial) || !Array.isArray(trial.grade?.assertions)) return null;
  const row = trial.grade.assertions.find((a) => a?.by === 'model' && a?.status === 'error' && typeof a.evidence === 'string' && a.evidence.trim());
  return row ? row.evidence.trim() : null;
}

/** Grading completeness and grader error state for a trial detail view, or null when the trial has no grade. */
export function trialGradeDetail(trial) {
  if (!trial) return null;
  const g = trial.grade || null;
  const ungradedFlag = isUngradedTrial(trial);
  const graderError = trialGraderError(trial);
  if (!g && !ungradedFlag && !graderError) return null;
  const ungraded = g ? countOf(g.ungraded) : countOf(trial.ungraded);
  const complete = !ungradedFlag;
  return { complete, ungraded, tone: !complete || graderError ? 'warn' : null, graderError };
}

/** How long a run has worked so far, in seconds. */
export function elapsedSeconds(run, now = Date.now()) {
  const from = Date.parse(run?.startedAt || run?.createdAt || '');
  if (!Number.isFinite(from)) return 0;
  const to = run?.finishedAt ? Date.parse(run.finishedAt) : now;
  return Math.max(0, Math.round((to - from) / 1000));
}
export const clockText = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * What a finished (or partial) run shows: one headline per runtime, the task case rows, the trigger rows, the
 * grader-failed warning banner (when present), the notes about the suite, and why it is stale. Numbers are left as
 * numbers (or null: not measured).
 */
export function reportModel(run, { latestRevisionId = null, latestSuiteDigest = null } = {}) {
  const summary = run?.summary || { runtimes: [], notes: [] };
  const stale = staleness(run, { latestRevisionId, latestSuiteDigest });
  const baseline = run?.request?.baseline || 'no-skill';
  const rawNotes = Array.isArray(summary.notes) ? summary.notes : [];
  return {
    stale,
    graderFailed: graderFailedBanner(run),
    runtimes: (summary.runtimes || []).map((r) => ({
      key: r.key, provider: r.provider, model: r.model, requestedRuntimes: r.requestedRuntimes || [],
      task: r.task ? {
        candidate: r.task.candidate?.mean ?? null, baseline: r.task.baseline?.mean ?? null, delta: r.task.delta ?? null, pairs: countOf(r.task.pairs),
        gradedTrials: typeof r.task.gradedTrials === 'number' && Number.isFinite(r.task.gradedTrials) ? countOf(r.task.gradedTrials) : null,
        ungradedTrials: countOf(r.task.ungradedTrials), ungradedPairs: countOf(r.task.ungradedPairs),
        headline: taskHeadline(r.task, { baseline }),
        n: r.task.candidate?.n || 0, sd: r.task.candidate?.sd ?? null,
        cases: (r.task.cases || []).map((c) => {
          const candidateRate = c.candidate?.mean ?? null;
          const baselineRate = c.baseline?.mean ?? null;
          const ungradedTrials = countOf(c.ungradedTrials);
          const ungradedPairs = countOf(c.ungradedPairs);
          const partial = ungradedTrials > 0 || ungradedPairs > 0 || c.partial === true;
          const row = { ...c, candidateRate, baselineRate, ungradedTrials, ungradedPairs, partial };
          return { ...row, badge: caseBadge(row), deltaTone: caseDeltaTone(row) };
        }),
      } : null,
      trigger: r.trigger,
      preference: r.preference, costUsd: r.costUsd, durationMs: r.durationMs?.mean ?? null, failedRuns: r.failedRuns, skipped: r.skipped,
    })),
    notes: rawNotes.filter((n) => n && n.kind !== 'grader-failed'),
    baseline,
  };
}

/** A history row: the run, whether it tested the version as it is now, its headline numbers. */
export function historyRows(list, { latestRevisionId = null, latestSuiteDigest = null } = {}) {
  return (list || []).map((r) => {
    const first = r.summary?.runtimes?.[0] || null;
    const baseline = r.request?.baseline || 'no-skill';
    return {
      evalRunId: r.evalRunId, state: r.state, createdAt: r.createdAt, purpose: r.request?.purpose || 'evals',
      runtimeDetails: r.summary?.runtimes?.length ? r.summary.runtimes : r.request?.runtimes || [],
      runtimes: (r.summary?.runtimes?.length ? r.summary.runtimes : r.request?.runtimes || []).map(runtimeKey), costUsd: r.spend?.usd ?? null,
      stale: staleness(r, { latestRevisionId, latestSuiteDigest }), revisionId: r.skill?.revisionId || null,
      graderFailed: graderFailedBanner(r),
      task: first?.task ? {
        candidate: first.task.candidate?.mean ?? null, baseline: first.task.baseline?.mean ?? null, delta: first.task.delta ?? null,
        gradedTrials: typeof first.task.gradedTrials === 'number' && Number.isFinite(first.task.gradedTrials) ? countOf(first.task.gradedTrials) : null,
        ungradedTrials: countOf(first.task.ungradedTrials), ungradedPairs: countOf(first.task.ungradedPairs),
        headline: taskHeadline(first.task, { baseline }),
      } : null,
      trigger: first?.trigger ? { passed: first.trigger.passed, total: first.trigger.queries } : null,
      optimise: r.optimise || null, queuePosition: r.queuePosition || null, progress: r.progress || null,
    };
  });
}

/** The trial after (dir 1) or before (dir -1) one, among a run's trials that ran, wrapping around. */
export function trialStep(run, trialId, dir = 1) {
  const list = (run?.trials || []).filter((t) => !['pending', 'skipped', 'cancelled'].includes(t.status));
  if (!list.length) return null;
  const at = list.findIndex((t) => t.trialId === trialId);
  if (at < 0) return list[0].trialId;
  return list[(at + dir + list.length) % list.length].trialId;
}

/**
 * The same case in the previous finished run of the skill (its answer beside this one's): the newest earlier run with a
 * trial of the same case, configuration and runtime. → { evalRunId, trialId } or null. `runs` are full views.
 */
export function previousTrial(runs, current, trial) {
  const earlier = (runs || []).filter((r) => r.evalRunId !== current.evalRunId && Date.parse(r.createdAt) < Date.parse(current.createdAt) && Array.isArray(r.trials))
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  for (const r of earlier) {
    const t = r.trials.find((x) => x.caseId === trial.caseId && x.configuration === trial.configuration && runtimeKey(x.runtime) === runtimeKey(trial.runtime) && x.status === 'completed');
    if (t) return { evalRunId: r.evalRunId, trialId: t.trialId };
  }
  return null;
}

/** The cases of a run worth running again: task cases that failed an assertion, had an ungraded trial, or did not finish; triggers read wrong or not at all. */
export function rerunCases(run) {
  const ids = new Set();
  for (const t of run?.trials || []) {
    if (t.split === 'test') continue;
    if (t.status === 'completed' && isUngradedTrial(t)) { ids.add(t.caseId); continue; }
    if (t.configuration !== 'candidate') continue;
    const tone = trialTone(t);
    if (['fail', 'partial', 'error'].includes(tone)) ids.add(t.caseId);
  }
  return [...ids];
}

/** A pass rate (0…1) as whole percent text; null as an em dash. */
export const pct = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${Math.round(x * 100)}%`);
/** A difference of pass rates as signed percentage points. */
export const pts = (x) => (x === null || x === undefined || !Number.isFinite(x) ? '—' : `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}`);
/** Dollars with two decimals (four under a cent). */
export const money = (x) => (x === null || x === undefined || !Number.isFinite(Number(x)) ? '—' : `$${Number(x) < 0.01 && Number(x) > 0 ? Number(x).toFixed(4) : Number(x).toFixed(2)}`);
