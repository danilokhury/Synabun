import { isVideoGatePayload, VIDEO_GATE_MODES } from './asst-control.js';

// A gate packet and the owner's draft are plain data. Only the renderer owns elements or sends a decision.
export const VIDEO_GATE_COPY = {
  storyboard: 'Approve the storyboard and its quota budget?',
  frames: 'Which frames should be used for the clips?',
  clips: 'Which clip attempts and segments should be used in the edit?',
  cut: 'Approve this proxy for the final render?',
  sheet: 'Contact sheet',
  noSheet: 'Contact sheet unavailable',
  proxy: 'Cut preview',
  noProxy: 'Cut preview unavailable',
  picture: '{row} · candidate {candidate}',
  modelPick: 'Model pick',
  noRows: 'No candidates are ready for review.',
  waitingPick: 'Waiting for a recorded model pick for every row.',
  note: 'Note for {row}',
  repeat: 'Include {row} in another round',
  anotherRound: 'Another round',
  requested: 'Another round requested',
  approve: 'Approve',
  approved: 'Approved',
  saving: 'Saving…',
  failed: 'Could not save the review. {reason}',
  stale: 'The project changed. Review the latest version before answering.',
  refresh: 'Refresh review',
  refreshFailed: 'Could not refresh the review. {reason}',
  wholeStoryboard: 'Storyboard',
  concept: 'Concept',
  framePrompt: 'Frame prompt',
  motionPrompt: 'Motion prompt',
  shots: 'Shot list',
  shot: '{id} · {scene} · beats {start}–{end}',
  segment: '{id} · {start}–{end} s',
  budget: 'Quota estimate',
  reviseBudget: 'Revise the budget for another round',
  maxWindows: 'Maximum Gemini quota windows',
  maxCredits: 'Maximum Flow credits',
  cost: '{surface} · estimated {expected} · available {left}',
  upperBound: 'up to {value}',
  unknown: 'unknown',
  credits: '{value} credits',
  count: '{value} generations',
  percent: '{value}%',
  windows: 'Quota windows: {count}',
  skipped: 'Skipped surfaces',
  gaveUp: 'Plan adjustments',
  replan: 'Generate a new plan to review its quota estimate.',
  mode: 'Project mode on approval',
  manual: 'Manual',
  assisted: 'Assisted',
  auto: 'Automatic',
};

export function gateTranslator(translate) {
  return (key, params) => {
    const path = 'assistant.videoGate.' + key;
    const value = translate?.(path, params);
    if (value && value !== path) return value;
    return VIDEO_GATE_COPY[key].replace(/\{(\w+)\}/g, (_, name) => params[name]);
  };
}

const list = value => Array.isArray(value) ? value : [];

function mediaPath(base, collection, url) {
  const prefix = base + '/' + collection + '/';
  return typeof url === 'string' && url.startsWith(prefix) && /^[\w-]+$/.test(url.slice(prefix.length)) ? url : null;
}

function shotLine(shot, t) {
  return t('shot', { id: shot.id, scene: shot.sceneId, start: shot.startBeat + 1, end: shot.startBeat + shot.beats });
}

function storyboardSections(board, t) {
  const plan = board?.plan ?? {};
  const costs = Object.entries(plan.cost ?? {}).map(([surface, item]) => {
    const quantity = value => {
      if (value == null) return t('unknown');
      return ['credits', 'percent', 'count'].includes(item.unit) ? t(item.unit, { value }) : String(value);
    };
    const expected = item.expected == null && item.upperBound != null
      ? t('upperBound', { value: quantity(item.upperBound) }) : quantity(item.expected);
    return t('cost', { surface, expected, left: quantity(item.left) });
  });
  if (plan.windows != null) costs.push(t('windows', { count: plan.windows }));
  return [
    [t('concept'), [...new Set([board?.brief?.text, board?.brief?.concept, board?.brief?.whyItWorks].filter(Boolean))]],
    [t('budget'), costs],
    [t('skipped'), list(plan.skippedSurfaces).map(s => [s.surface, s.code, s.reason].filter(Boolean).join(' · '))],
    [t('gaveUp'), list(plan.gaveUp).map(s => s.detail || s.step)],
    [t('shots'), list(board?.shots).map(s => shotLine(s, t))],
  ].filter(([, lines]) => lines.length);
}

export function videoGateView(payload, t = gateTranslator()) {
  if (!isVideoGatePayload(payload)) return null;
  const { gate, mode, revision, storyboard } = payload;
  const base = '/api/video-studio/projects/' + payload.projectId;
  const rows = list(payload.rows).map(row => {
    const title = [row.id, row.title !== row.id && row.title].filter(Boolean).join(' · ');
    const candidates = list(row.candidates).map(c => ({
      id: c.id, label: c.label || c.id, alt: t('picture', { row: title, candidate: c.label || c.id }),
      image: gate === 'clips' ? mediaPath(base, 'sheets', c.filmstripUrl) : gate === 'frames' ? mediaPath(base, 'assets', c.url) : null,
      segments: list(c.segments).map(s => [t('segment', { id: s.id, start: s.in, end: s.out }), s.reason].filter(Boolean).join(' · ')),
    }));
    const pick = mode !== 'manual' && candidates.some(c => c.id === row.pick) ? row.pick : null;
    const previous = payload.answers?.[row.id];
    return {
      id: row.id, title: gate === 'cut' ? t('proxy') : title, candidates, pick, reason: pick ? row.reason : null,
      selected: candidates.some(c => c.id === previous) ? previous : pick ?? (gate === 'cut' ? candidates[0]?.id : null),
    };
  });
  const noteRows = rows.map(r => ({ id: r.id, title: r.title }));
  if (gate === 'storyboard') {
    noteRows.push({ id: gate, title: t('wholeStoryboard') });
    for (const s of list(storyboard?.scenes)) noteRows.push({
      id: s.id, title: [s.id, s.title].filter(Boolean).join(' · '),
      lines: [s.description, s.framePrompt && t('framePrompt') + ' · ' + s.framePrompt,
        s.motionPrompt && t('motionPrompt') + ' · ' + s.motionPrompt].filter(Boolean),
    });
  }
  if (gate === 'cut') {
    for (const shot of list(payload.shots)) noteRows.push({ id: shot.id, title: shotLine(shot, t) });
  }
  const proxy = mediaPath(base, 'renders', payload.proxyUrl);
  const sheet = mediaPath(base, 'sheets', payload.sheetUrl);
  const missingRows = gate !== 'storyboard' && (!rows.length || rows.some(r => !r.candidates.length));
  const missingPick = gate !== 'storyboard' && mode !== 'manual' && rows.some(r => !r.pick);
  const error = storyboard?.error?.detail || storyboard?.error?.code ||
    (gate === 'storyboard' && (!storyboard?.plan || storyboard.replanRequired) ? t('replan') : null);
  return {
    gate, mode, revision, openedAt: payload.openedAt, path: base + '/gates/' + gate, state: payload.state, question: t(gate), modes: VIDEO_GATE_MODES,
    rows, noteRows, notes: payload.notes ?? {}, proxy, sheet, budget: storyboard?.budget ?? {},
    sections: gate === 'storyboard' ? storyboardSections(storyboard, t) : [],
    warning: error || (missingRows ? t('noRows') : missingPick ? t('waitingPick') : null),
    canAnswer: payload.state === 'open' && !missingRows && !missingPick,
    canApprove: !error && (gate !== 'cut' || !!proxy),
  };
}

// Refreshing the same open round keeps explicit edits for rows and candidates that still exist.
export function videoGateDraft(view, previous = {}) {
  const draft = { answers: {}, notes: {}, repeat: [], budget: {}, mode: undefined };
  if (view.state !== 'open') return draft;
  for (const { id, candidates } of view.rows) {
    if (candidates.some(c => c.id === previous.answers?.[id])) draft.answers[id] = previous.answers[id];
  }
  for (const { id } of view.noteRows) {
    if (previous.notes?.[id] !== undefined) draft.notes[id] = previous.notes[id];
    if (previous.repeat?.includes(id)) draft.repeat.push(id);
  }
  if (view.gate === 'storyboard') {
    draft.budget = { ...previous.budget };
    draft.mode = previous.mode;
  }
  return draft;
}

// Only rows shown in this revision can be submitted. The service retains accepted rows from prior rounds.
export function videoGateDecision(view, { answers = {}, notes = {}, repeat = [], mode = view.mode, budget = {} }, state) {
  if (!view.canAnswer || !['approved', 'another-round'].includes(state)) return null;
  const chosen = {};
  for (const row of view.rows) {
    const candidate = answers[row.id] ?? row.selected;
    if (candidate && row.candidates.some(c => c.id === candidate)) chosen[row.id] = candidate;
    else if (state === 'approved' || candidate) return null;
  }
  const limits = {};
  if (view.gate === 'storyboard') {
    for (const key of ['maxWindows', 'maxCredits']) {
      const value = budget[key];
      if (value === undefined || value === '' || value === view.budget[key]) continue;
      if (state !== 'another-round' || !Number.isSafeInteger(value) || value < 0) return null;
      limits[key] = value;
    }
  }
  const revisedBudget = Object.keys(limits).length > 0;
  const rows = view.noteRows.filter(r => repeat.includes(r.id) || revisedBudget && r.id === 'storyboard').map(r => r.id);
  if (state === 'another-round' && !rows.length || state === 'approved' && (!view.canApprove || rows.length)) return null;
  const trimmedNotes = {};
  for (const { id } of view.noteRows) {
    const note = (notes[id] ?? view.notes[id])?.trim();
    if (note) trimmedNotes[id] = note;
  }
  const decision = { state, expectedRevision: view.revision, answers: chosen, notes: trimmedNotes };
  if (revisedBudget) decision.budget = limits;
  if (state === 'another-round') decision.rows = rows;
  else if (view.gate === 'storyboard' && mode !== view.mode && VIDEO_GATE_MODES.includes(mode)) decision.mode = mode;
  return decision;
}
