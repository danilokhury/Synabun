// Gate presentation and persistence. Decisions and job policy live in the shared TypeScript core.
import { basename } from 'node:path';
import { EventEmitter } from 'node:events';
import { GATE_IDS } from '../../../mcp-server/dist/video-studio/contracts.js';
import { answerGate, currentGate, gateApproved, gateError, gateRows, openGate } from '../../../mcp-server/dist/video-studio/core/gates.js';
import { requireRevision } from '../../../mcp-server/dist/video-studio/core/manifest.js';
import { sheetCellSize, sheetLayout } from '../../../mcp-server/dist/video-studio/edit/sheets.js';
import { editVersion } from './edits.js';
import { filmstripFrames, makeSheet } from './media/index.js';

export const videoGateEvents = new EventEmitter();
const questions = {
  storyboard: 'Approve the storyboard and its quota budget?',
  frames: 'Which frames should be used for the clips?',
  clips: 'Which clip attempts and segments should be used in the edit?',
  cut: 'Approve this proxy for the final render?',
};
const now = () => new Date().toISOString();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bad = (id, message) => gateError(id, 'INVALID_GATE_ANSWER', message, 400);

export function parseGateAnswer(text) {
  if (typeof text !== 'string') return null;
  const again = /^(sc_[a-z0-9]+|ref_[a-z0-9_-]+|cl_[a-z0-9]+|sh_[a-z0-9]+|cut|storyboard)\s+again\s*:\s*(.+)$/i.exec(text.trim());
  if (again) {
    const row = again[1].toLowerCase();
    return { gate: null, state: 'another-round', rows: [row], notes: { [row]: again[2].trim() } };
  }
  const match = /^(storyboard|frames|clips|cut)\s*:\s*(.+)$/i.exec(text.trim());
  if (!match) return null;
  const gate = match[1].toLowerCase();
  if (/^ok$/i.test(match[2])) return { gate, state: 'approved' };
  const cells = match[2].trim().toUpperCase().split(/\s+/);
  if (!['frames', 'clips'].includes(gate) || !cells.every(cell => /^[A-Z]+[1-9]\d*$/.test(cell)) ||
    new Set(cells.map(cell => cell.replace(/\d+$/, ''))).size !== cells.length) return null;
  return { gate, state: 'approved', cells };
}

function frameCells(rows) {
  return rows.map(row => row.candidates.map(candidate => ({
    assetId: candidate.id, ...(candidate.segments?.length && { seconds: candidate.segments[0].in, segmentId: candidate.segments[0].id }),
  })));
}
function questionRows(p, gate, getSheetPath) {
  const rows = gateRows(p, gate);
  const base = '/api/video-studio/projects/' + p.id;
  const cellSize = sheetCellSize(p.settings?.aspect);
  const cells = rows.length && rows.every(row => row.candidates.length)
    ? sheetLayout(frameCells(rows), cellSize.width, cellSize.height).cells
    : [];
  let index = 0;
  return rows.map(row => ({
    ...row, candidates: row.candidates.map(candidate => {
      const strip = gate.filmstrips?.[candidate.id];
      const filmstripPath = strip && getSheetPath?.(strip);
      return {
        ...candidate, label: cells[index++]?.label ?? null,
        url: base + (gate.id === 'cut' ? '/renders/' : '/assets/') + candidate.id,
        ...(strip && { filmstripUrl: base + '/sheets/' + strip }),
        ...(filmstripPath && { filmstripPath }),
      };
    })
  }));
}
function inputDecision(gate, body, rows) {
  if (!object(body)) throw bad(gate, 'Expected a decision object');
  const { cells, expectedRevision, ...decision } = body;
  if (Object.keys(decision).some(k => !['state', 'answers', 'rows', 'notes', 'mode', 'budget'].includes(k)) ||
    decision.answers !== undefined && !object(decision.answers) ||
    decision.notes !== undefined && !object(decision.notes) ||
    decision.rows !== undefined && !Array.isArray(decision.rows)) throw bad(gate, 'Invalid decision fields');
  if (cells !== undefined) {
    if (!Array.isArray(cells) || decision.answers !== undefined || !cells.length) throw bad(gate, 'Expected sheet cells');
    decision.answers = {};
    for (const cell of cells) {
      const row = rows.find(r => r.candidates.some(c => c.label === cell));
      if (!row || decision.answers[row.id]) throw bad(gate, 'Invalid or repeated sheet row');
      decision.answers[row.id] = row.candidates.find(c => c.label === cell).id;
    }
  }
  return decision;
}

export function createStudioGates({ store, storedPlan, onGate, planRound, enqueueRound, renderFinal, proxyCurrent, projectStopped,
  sheetPath, proxyPath, storedSessionId, sheet = makeSheet }) {
  const published = new Map();
  const cardKey = (p, id) => p.id + '/' + id;
  function deliver(packet, origin) {
    videoGateEvents.emit(packet.type, packet, origin);
    onGate?.(packet, origin);
  }
  function closeCard(p, id, source) {
    const key = cardKey(p, id), card = published.get(key);
    if (!card) return;
    published.delete(key);
    const packet = source ? { type: 'control_resolved', request_id: card.id, origin: source, outcome: currentGate(p, id)?.state } :
      { type: 'control_cancelled', request_id: card.id, reason: 'superseded' };
    deliver(packet, card.origin);
  }
  function invalidate(before, after) {
    for (const id of GATE_IDS) {
      const old = currentGate(before, id), next = currentGate(after, id);
      if (old?.state === 'open' && (!next || next.state !== 'open' || next.openedAt !== old.openedAt)) {
        closeCard(after, id, next?.decidedBy);
      }
    }
  }
  function payload(p, gate) {
    const base = '/api/video-studio/projects/' + p.id;
    const folder = store.folder(p.id);
    const rows = questionRows(p, gate, id => sheetPath(folder, id));
    const proxyId = gate.answer?.proxyId ?? rows.find(r => r.id === 'cut')?.candidates[0]?.id;
    const sheet = sheetPath(folder, gate.sheetId);
    const proxy = proxyId && proxyPath(folder, p.renders.find(r => r.id === proxyId));
    const priorRound = gate.round && p.gates.findLast(g => g.id === gate.id && g.state === 'another-round');
    return {
      projectId: p.id, gate: gate.id, state: gate.state, mode: p.settings.mode, gateSource: p.settings.gateSource,
      revision: p.revision, openedAt: gate.openedAt, decidedBy: gate.decidedBy ?? null, decidedAt: gate.decidedAt ?? null,
      answers: gate.answer?.answers ?? gate.round?.kept ?? {}, notes: gate.answer?.notes ?? priorRound?.answer?.notes ?? {},
      question: questions[gate.id], rows,
      sheetUrl: gate.sheetId?.startsWith('sheet-') ? base + '/sheets/' + gate.sheetId : null,
      ...(sheet && { sheetPath: sheet }),
      proxyUrl: proxyId ? base + '/renders/' + proxyId : null,
      ...(proxy && { proxyPath: proxy }),
      ...(gate.id === 'cut' && { shots: p.shots }),
      ...(gate.id === 'storyboard' && { storyboard: { brief: p.brief, scenes: p.scenes, plan: p.plan, budget: p.settings.budget, ...planDetails(p) } }),
    };
  }
  function planDetails(p) {
    // Archived projects retain the manifest summary, even when the work cache has been removed.
    if (!p.plan) return {};
    try { const { shots, error } = storedPlan(p); return { shots, ...(error && { error }) }; }
    catch (err) { if (err.status === 409) return { replanRequired: true }; throw err; }
  }
  function get(projectId, id) {
    const p = store.get(projectId);
    if (id === undefined) return { gates: GATE_IDS.flatMap(key => currentGate(p, key) ? [payload(p, currentGate(p, key))] : []) };
    const gate = currentGate(p, id);
    if (!gate) throw gateError(id, 'GATE_NOT_FOUND', 'Gate has not opened', 404);
    return payload(p, gate);
  }
  function publish(p, gate, binding) {
    const packet = {
      type: 'control_request', request_id: [p.id, gate.id, p.revision].join('/'),
      request: { subtype: 'video_gate', kind: 'video_gate', provider: 'synabun', ...payload(p, gate) }
    };
    const key = cardKey(p, gate.id);
    if (published.has(key) && published.get(key).id !== packet.request_id) closeCard(p, gate.id);
    const assistantSessionId = binding?.assistantSessionId || storedSessionId(p);
    const origin = { projectId: p.id, id: binding?.id, owner: binding?.owner === true, assistantSessionId };
    published.set(key, { id: packet.request_id, origin });
    deliver(packet, origin);
  }
  function ready(p, gate) {
    if (gate.id === 'storyboard') return !!p.plan;
    if (gate.id === 'cut') {
      const proxy = p.renders.findLast(r => r.kind === 'proxy');
      return !!proxy && proxyCurrent(p, proxy) && (p.settings.mode !== 'auto' || gateApproved(p, 'storyboard'));
    }
    if (!gateApproved(p, 'storyboard') || gate.id === 'clips' && !gateApproved(p, 'frames')) return false;
    const rows = gateRows(p, gate);
    return !!rows.length && rows.every(r => r.candidates.length);
  }
  async function record(projectId, id, body, source, binding) {
    const p = store.get(projectId);
    if (body?.expectedRevision !== undefined) requireRevision(p.revision, body.expectedRevision);
    const gate = currentGate(p, id);
    if (!gate) throw gateError(id, 'GATE_NOT_FOUND', 'Gate has not opened', 404);
    if (source === 'agent-relayed' && p.settings.gateSource === 'owner') throw gateError(id, 'OWNER_REQUIRED', 'Owner decision required', 403);
    // A typed WhatsApp reply may rely on its pending card to supply the gate.
    if (source === 'whatsapp' && object(body) && Object.hasOwn(body,'gate')) {
      const { gate: named, ...decision } = body;
      if (named !== null && named !== id) throw bad(id,'Reply names a different gate');
      body = decision;
    }
    const input = inputDecision(id, body, questionRows(p, gate));
    if (input.budget !== undefined) {
      if (id !== 'storyboard' || !['owner-page', 'whatsapp'].includes(source)) throw gateError(id, 'OWNER_REQUIRED', 'Only the owner can revise the storyboard budget', 403);
      if (!object(input.budget) || input.state !== 'another-round') throw bad(id, 'Request another storyboard round to see the revised quota estimate');
    }
    if (gate.state === 'open' && input.state === 'approved' && !ready(p, gate)) throw gateError(id, 'GATE_NOT_READY', 'Gate inputs changed');
    if (id === 'storyboard' && input.state === 'approved') {
      const { error } = storedPlan(p);
      if (error) throw gateError(id, error.code, error.detail);
    }
    const decided = answerGate(p, gate, input, source, now());
    const change = { gates: [...p.gates.filter(g => g !== gate && GATE_IDS.indexOf(g.id) <= GATE_IDS.indexOf(id)), decided] };
    if (input.mode) change.settings = { mode: input.mode };
    if (input.budget) change.settings = { budget: input.budget };
    if (id === 'frames') {
      // A named round can already use the references and anchor accepted on the other rows.
      const answers = decided.answer.answers;
      for (const ref of p.styleBible.references) if (answers[ref.id]) ref.assetId = answers[ref.id];
      for (const scene of p.scenes) if (answers[scene.id]) scene.frameAssetId = answers[scene.id];
      if (answers[p.scenes[0]?.id]) p.styleBible.anchorAssetId = answers[p.scenes[0].id];
      Object.assign(change, { styleBible: p.styleBible, scenes: p.scenes });
    }
    const renewals = decided.state === 'another-round' && decided.round ? planRound(p, decided) : [];
    if (renewals.length) decided.round.attempts = Object.fromEntries(decided.round.rows.map((row, i) => [row, renewals[i].attempt]));
    if (decided.state === 'approved' && id === 'clips') {
      for (const clip of p.clips) {
        const chosen = decided.answer.answers[clip.id];
        if (clip.assetId !== chosen) clip.segments = clip.segmentsByAttempt[chosen];
        clip.assetId = chosen;
      }
      change.clips = p.clips;
    }
    if (id === 'cut' && decided.state === 'approved') {
      const { edlRevision, proxyId } = decided.answer;
      const label = 'Cut approved ' + decided.decidedAt.slice(0, 10) + ' (' + proxyId + ')';
      change.versions = [...p.versions, editVersion(p, edlRevision, label, decided.decidedAt, proxyId, decided)];
    }
    const next = store.patch(p.id, change, p.revision);
    invalidate(p, next);
    if (decided.state === 'approved' && id === 'storyboard') await present(next.id, 'frames', binding);
    if (decided.state === 'approved' && id === 'frames') await present(next.id, 'clips', binding);
    const result = payload(store.get(next.id), decided);
    if (renewals.length) result.jobs = enqueueRound(next.id, renewals, binding);
    if (id === 'cut' && source === 'auto-mode') result.finalJob = renderFinal(next, binding);
    return result;
  }
  async function present(projectId, id, binding, { explicit = false, expectedRevision } = {}) {
    let p = store.get(projectId);
    if (expectedRevision !== undefined) requireRevision(p.revision, expectedRevision);
    if (!GATE_IDS.includes(id)) throw gateError(id, 'GATE_NOT_FOUND', 'Unknown gate', 404);
    const old = currentGate(p, id);
    if (old?.state === 'approved') return payload(p, old);
    const gate = old?.state === 'open' ? old : { ...openGate(id, now()), ...(old?.round && { round: old.round }) };
    if (!ready(p, gate) || old?.state === 'another-round' && !old.round) {
      // Crash recovery for a round recorded just before its jobs reached disk. Dedupe uses subject and attempt.
      if (explicit && old?.state === 'another-round' && old.round?.attempts) {
        const result = payload(p, old);
        result.jobs = enqueueRound(p.id, planRound(p, old), binding);
        return result;
      }
      if (explicit) throw gateError(id, 'GATE_NOT_READY', 'Gate inputs are not ready');
      return null;
    }
    if (old !== gate || !gate.sheetId?.startsWith('sheet-') && ['frames', 'clips'].includes(id)) {
      if (['frames', 'clips'].includes(id)) {
        const rows = frameCells(gateRows(p, gate));
        const opts = { project: p, projectDir: store.folder(p.id) };
        const result = await sheet({ ...opts, rows });
        if (id === 'clips') {
          gate.filmstrips = {};
          for (const row of gateRows(p, gate)) for (const c of row.candidates) {
            const frames = filmstripFrames(c.id, p.assets[c.id].durationSeconds, c.segments);
            const strip = await sheet({ ...opts, rows: [frames] });
            gate.filmstrips[c.id] = basename(strip.file, '.png');
          }
        }
        const fresh = store.get(p.id);
        // A scorer or another import may have run during ffmpeg. Never publish an old sheet over a new decision.
        if (fresh.revision !== p.revision) return present(projectId, id, binding, { explicit, expectedRevision });
        gate.sheetId = basename(result.file, '.png');
      }
      p = store.patch(p.id, { gates: [...p.gates.filter(g => g !== gate), gate] }, p.revision);
    }
    const rows = gateRows(p, gate);
    if (p.settings.mode === 'auto' && id !== 'storyboard' && !projectStopped(p) && rows.length && rows.every(r => r.pick)) {
      return record(projectId, id, { state: 'approved', expectedRevision: p.revision }, 'auto-mode', binding);
    }
    publish(p, gate, binding);
    return payload(p, gate);
  }
  return { get, present, record, invalidate };
}
