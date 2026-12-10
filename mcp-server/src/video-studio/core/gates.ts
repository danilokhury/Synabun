import type { Gate, GateDecidedBy, GateId, Segment, VideoProject } from '../contracts.js';

export const humanStops = new Set(['BUDGET_DOES_NOT_FIT', 'ONBOARDING_REQUIRED', 'NOT_SIGNED_IN', 'QUOTA_EXHAUSTED']);

export function gateError(gate: GateId, code: string, message: string, status = 409) {
  return Object.assign(new Error(message), { gate, code, status });
}

const latest = <T>(list: T[], test: (item: T) => boolean) => list.filter(test).at(-1);
export const currentGate = (p: VideoProject, id: GateId) => latest(p.gates, g => g.id === id);
export const gateApproved = (p: VideoProject, id: GateId) => currentGate(p, id)?.state === 'approved';

export function requireGate(project: VideoProject, id: GateId): void {
  if (!gateApproved(project, id)) throw gateError(id, 'GATE_OPEN', 'Approval required for ' + id);
}

export function openGate(id: GateId, openedAt: string, sheetId: string | null = null): Gate {
  return { id, state: 'open', openedAt, sheetId };
}

interface Candidate { id: string; segments?: Segment[] }
export interface GateRow { id: string; title: string; candidates: Candidate[]; pick: string | null; reason: string | null }

export function gateRows(project: VideoProject, gate: Gate): GateRow[] {
  const rows: Array<Pick<GateRow, 'id' | 'title' | 'candidates'>> = [];
  const ids = (items: string[]) => items.map(id => ({ id }));
  if (gate.id === 'frames') {
    for (const ref of project.styleBible.references) {
      rows.push({ id: ref.id, title: ref.name, candidates: ids(ref.candidates ?? (ref.assetId ? [ref.assetId] : [])) });
    }
    for (const scene of project.scenes) rows.push({ id: scene.id, title: scene.title, candidates: ids(scene.candidates) });
  }
  if (gate.id === 'clips') {
    for (const clip of project.clips) {
      const candidates = clip.attempts.map(id => ({
        id, segments: id === clip.assetId ? clip.segments : clip.segmentsByAttempt?.[id] ?? [],
      })).filter(c => c.segments.length);
      rows.push({ id: clip.id, title: clip.sceneId, candidates });
    }
  }
  if (gate.id === 'cut') {
    const proxy = latest(project.renders, r => r.kind === 'proxy');
    rows.push({ id: 'cut', title: 'Proxy', candidates: ids(proxy ? [proxy.id] : []) });
  }
  // Keep the latest verdict on each candidate. A later withdrawal supersedes an earlier pick.
  const reviews = new Map<string, Map<string, VideoProject['reviews'][number]>>();
  if (project.settings.mode !== 'manual') for (const review of project.reviews) {
    if (review.by !== 'model') continue;
    const byCandidate = reviews.get(review.subject) ?? new Map();
    byCandidate.delete(review.candidate);
    byCandidate.set(review.candidate, review);
    reviews.set(review.subject, byCandidate);
  }
  return rows.filter(r => !gate.round || gate.round.rows.includes(r.id) || gate.round.pending?.includes(r.id)).map(row => {
    const candidates = row.candidates.filter(c => !gate.round?.previous[row.id]?.includes(c.id));
    const valid = new Set(candidates.map(c => c.id));
    const pick = latest([...(reviews.get(row.id)?.values() ?? [])], r => valid.has(r.candidate) && r.pick && !!r.reason.trim());
    return { ...row, candidates, pick: pick?.candidate ?? null, reason: pick?.reason ?? null };
  });
}

export interface GateDecision {
  state: 'approved' | 'another-round';
  answers?: Record<string, string>;
  rows?: string[];
  notes?: Record<string, string>;
  mode?: VideoProject['settings']['mode'];
}

export function decideGate(project: VideoProject, gate: Gate, state: GateDecision['state'],
  decidedBy: GateDecidedBy, decidedAt: string, requiredRows: string[], answer: Record<string, unknown> = {}): Gate {
  const err = (code: string, detail: string, status?: number) => gateError(gate.id, code, detail, status);
  if (gate.state !== 'open') throw err('GATE_DECIDED', 'Gate is already decided');
  if (decidedBy === 'auto-mode' && (gate.id === 'storyboard' || project.settings.mode !== 'auto' || state !== 'approved') ||
    decidedBy === 'agent-relayed' && project.settings.gateSource === 'owner' ||
    answer.mode !== undefined && (gate.id !== 'storyboard' || !['owner-page', 'whatsapp'].includes(decidedBy))) {
    throw err('OWNER_REQUIRED', 'Owner decision required', 403);
  }
  const rows = gateRows(project, gate);
  if (project.settings.mode !== 'manual') {
    const missing = requiredRows.find(id => !rows.some(r => r.id === id && r.pick));
    if (missing) throw err('GATE_PICK_REQUIRED', 'Missing recorded pick for ' + missing);
  }
  if (state === 'approved' && gate.id === 'frames' && !project.styleBible.anchorAssetId &&
    !(answer.answers as Record<string, string> | undefined)?.[project.scenes[0]?.id]) {
    throw err('GATE_NOT_READY', 'Approve the style anchor first');
  }
  return { ...gate, state, decidedBy, decidedAt, answer };
}

/** Resolve overrides against the candidates that were presented, preserve other rows across rounds,
 * and bind a cut decision to the actual proxy. The caller supplies identity, never the decision body. */
export function answerGate(project: VideoProject, gate: Gate, input: GateDecision, source: GateDecidedBy, now: string): Gate {
  const invalid = (message: string) => gateError(gate.id, 'INVALID_GATE_ANSWER', message, 400);
  const rows = gateRows(project, gate);
  const subjects = rows.map(r => r.id);
  const noteIds = new Set([...subjects, gate.id,
  ...(gate.id === 'storyboard' ? project.scenes : gate.id === 'cut' ? project.shots : []).map(x => x.id)]);
  if (!['approved', 'another-round'].includes(input.state) ||
    input.mode !== undefined && (!['manual', 'assisted', 'auto'].includes(input.mode) || input.state !== 'approved') ||
    Object.entries(input.notes ?? {}).some(([id, v]) => !noteIds.has(id) || typeof v !== 'string') ||
    Object.entries(input.answers ?? {}).some(([id, value]) => !subjects.includes(id) || typeof value !== 'string' || !value)) throw invalid('Invalid gate decision or row');
  const repeat = input.rows ?? [];
  if (input.state === 'another-round' && !repeat.length || input.state === 'approved' && repeat.length ||
    repeat.some(id => !noteIds.has(id) || (gate.id === 'clips' || gate.id === 'frames') && !subjects.includes(id)) ||
    new Set(repeat).size !== repeat.length) throw invalid('Name the rows to renew');
  const answers = { ...gate.round?.kept };
  const pending = [];
  for (const row of rows) {
    const pick = input.answers?.[row.id] ?? row.pick ?? (gate.id === 'cut' ? row.candidates[0]?.id : undefined);
    if (pick && !row.candidates.some(c => c.id === pick)) throw invalid('Unknown candidate for ' + row.id);
    if (repeat.includes(row.id)) continue;
    if (project.settings.mode === 'manual' && !pick) {
      if (input.state === 'approved') throw invalid('Choose a candidate for ' + row.id);
      pending.push(row.id);
    }
    if (pick) answers[row.id] = pick;
  }
  const proxy = latest(project.renders, r => r.kind === 'proxy');
  const answer = { ...input, answers, notes: input.notes ?? {}, ...(gate.id === 'cut' && proxy && { proxyId: proxy.id, edlRevision: proxy.edlRevision }) };
  const result = decideGate(project, gate, input.state, source, now, subjects, answer);
  if (repeat.length && ['frames', 'clips'].includes(gate.id)) {
    result.round = {
      rows: repeat, kept: answers, ...(pending.length && { pending }), previous: Object.fromEntries(repeat.map(id => [
        id, [...gate.round?.previous[id] ?? [], ...rows.find(r => r.id === id)!.candidates.map(c => c.id)],
      ]))
    };
  }
  return result;
}

export function requireJobGates(project: VideoProject, kind: 'image' | 'video' | 'segment' | 'render-final', edlRevision?: number): void {
  if (kind === 'segment') return requireGate(project, 'clips');
  if (kind === 'render-final') {
    requireGate(project, 'cut');
    const cut = currentGate(project, 'cut');
    const proxy = latest(project.renders, render => render.kind === 'proxy');
    if (!proxy || proxy.edlRevision !== edlRevision || cut?.answer?.edlRevision !== edlRevision ||
      cut?.answer?.proxyId != null && cut.answer.proxyId !== proxy.id) {
      throw gateError('cut', 'GATE_OPEN', 'Approve a proxy of the current edit first');
    }
    return;
  }
  requireGate(project, 'storyboard');
  if (kind === 'video') requireGate(project, 'frames');
}
