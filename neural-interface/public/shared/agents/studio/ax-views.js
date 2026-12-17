// ═══════════════════════════════════════════
// SynaBun Neural Interface — Agents Studio: the view machine
// ═══════════════════════════════════════════
//
// Saved routes, menu links, rail destinations and detail return paths.
// No DOM and no imports.

export const PLACES = Object.freeze(['inbox', 'running', 'agents', 'teams']);
export const AGENT_TABS = Object.freeze(['edit', 'revisions', 'runs', 'test']);
/** The ways into Create (the creator's first step). */
export const CREATE_MODES = Object.freeze(['blank', 'template', 'copy', 'import', 'describe']);

const ID_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;
const TEAM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A scope as the registry writes it, or null when the value is not one. */
export function cleanScope(scope) {
  if (!scope || typeof scope !== 'object') return null;
  if (scope.kind === 'global') return { kind: 'global' };
  if (scope.kind === 'project' && typeof scope.path === 'string' && scope.path && scope.path.length <= 1024) return { kind: 'project', path: scope.path };
  return null;
}

/** One text for an agent of one scope: what a row, a workspace and a saved view are found by. */
export function agentKeyText(key) {
  const scope = cleanScope(key?.scope) || { kind: 'global' };
  return `${scope.kind === 'project' ? `p:${scope.path}` : 'global'}|${String(key?.id || '')}`;
}

/** The same key from an agent's summary, or null when the id has not its shape. */
export function keyOf(agent) {
  const id = String(agent?.id || '');
  if (!ID_RE.test(id)) return null;
  return { id, scope: cleanScope(agent?.scope) || { kind: 'global' } };
}

export const DEFAULT_VIEW = Object.freeze({ place: 'inbox', agent: null, tab: 'edit', create: null, teamId: null, from: 'inbox' });
const agentPlaces = ['library', 'review', 'create'];
const validTeam = id => typeof id === 'string' && TEAM_ID_RE.test(id) ? id : null;

// Menu links and saved windows from before Work use the four original place names.
function destination(place, teamId, filter) {
  if (place === 'agents') return 'library';
  if (place === 'work' && ['active', 'finished', 'in-review', 'needs-you'].includes(filter)) place = filter;
  if (place === 'active') return 'running';
  if (place === 'finished') return 'history';
  if (['work', 'needs-you', 'in-review'].includes(place)) return 'inbox';
  return [...PLACES, ...agentPlaces, 'history'].includes(place) ? place : null;
}

export function parseOpen(detail) {
  const d = detail || {};
  const named = d.view || d.place;
  const id = typeof d.id === 'string' && ID_RE.test(d.id) ? d.id : null;
  const tab = AGENT_TABS.includes(d.tab) ? d.tab : null;
  const create = CREATE_MODES.includes(d.create) ? d.create : null;
  const teamId = validTeam(d.teamId);
  let place = destination(named, teamId, d.group || d.filter || d.tab);
  if (named === 'report' && (validTeam(d.runId) || teamId)) return {
    place: 'inbox', explicit: true, reportLink: validTeam(d.runId) ? 'run-' + d.runId : 'team-' + teamId,
  };
  if (named === 'new') place = 'create';
  if (named === 'queue') place = 'review';
  if (id && (!place || place === 'library')) place = 'agent';
  if (!place) place = create ? 'create' : teamId ? 'teams' : null;
  return { place, id: place === 'agent' ? id : null, scope: place === 'agent' ? (cleanScope(d.scope) || { kind: 'global' }) : null, tab, create, teamId, explicit: !!place };
}

export function initialView(saved) {
  const s = typeof saved === 'string' ? { place: saved } : saved || {};
  const teamId = validTeam(s.teamId);
  if (s.place === 'agent') {
    const agent = typeof s.agent?.id === 'string' ? keyOf(s.agent) : null;
    if (!agent) return navigate(DEFAULT_VIEW, { type: 'place', place: 'library' });
    const from = destination(s.from, null) || 'library';
    return { ...DEFAULT_VIEW, place: 'agent', agent, tab: AGENT_TABS.includes(s.tab) ? s.tab : 'edit', from };
  }
  return navigate(DEFAULT_VIEW, { type: 'place', place: destination(s.place, teamId, s.group || s.filter || s.tab) || 'inbox', teamId });
}

export function viewToSave(view) {
  return { place: view.place, agent: view.agent, tab: view.tab, teamId: view.teamId, from: view.from };
}

// Even a pinned worker needs its own control card, not the agent's run list.
export function runDestination(open) {
  return { type: 'focus-run', runId: open.runId };
}

export function navigate(view, a) {
  if (!a) return view;
  if (a.type === 'place') {
    const teamId = validTeam(a.teamId);
    const place = destination(a.place, teamId);
    if (!place) return view;
    return { ...DEFAULT_VIEW, place, from: place,
      create: place === 'create' && CREATE_MODES.includes(a.create) ? a.create : null, teamId: place === 'teams' ? teamId : null };
  }
  if (a.type === 'review-agent') return { ...DEFAULT_VIEW, place: 'review', agent: keyOf(a.key), from: view.place };
  if (a.type === 'agent') {
    const key = keyOf(a.key);
    if (!key) return view;
    const sameAgent = view.place === 'agent' && agentKeyText(view.agent) === agentKeyText(key);
    const previous = view.place === 'agent' ? view.from : view.place;
    const from = destination(a.from || previous) || 'library';
    const tab = AGENT_TABS.includes(a.tab) ? a.tab : (sameAgent ? view.tab : 'edit');
    return { ...DEFAULT_VIEW, place: 'agent', agent: key, from, tab };
  }
  if (a.type === 'tab') {
    if (view.place !== 'agent' || !AGENT_TABS.includes(a.tab) || a.tab === view.tab) return view;
    return { ...view, tab: a.tab };
  }
  if (a.type === 'manage-teams') return navigate(view, { type: 'place', place: 'teams' });
  if (a.type === 'team') {
    const teamId = validTeam(a.teamId);
    if (!teamId || (view.place === 'teams' && view.teamId === teamId)) return view;
    return { ...DEFAULT_VIEW, place: 'teams', teamId, from: view.teamId ? view.from : view.place };
  }
  if (a.type === 'back') {
    if (view.place === 'teams') return view.teamId ? navigate(view, { type: 'place', place: view.from }) : { ...DEFAULT_VIEW };
    if (view.place === 'review') return navigate(view, { type: 'place', place: view.from });
    if (view.place === 'agent') return navigate(view, { type: 'place', place: view.from });
    if (view.place === 'create') return navigate(view, { type: 'place', place: view.create ? 'create' : 'library' });
    return view;
  }
  if (a.type === 'open') {
    const want = a.want || {};
    if (want.place === 'agent' && want.id) return navigate(view, { type: 'agent', key: { id: want.id, scope: want.scope }, tab: want.tab });
    return navigate(view, { ...want, type: 'place' });
  }
  return view;
}

export function railModel(view, counts = {}, caps = null) {
  const current = view.place === 'agent' || agentPlaces.includes(view.place) ? 'agents' : view.place;
  return PLACES.filter(place => place !== 'teams' || !caps || caps.has('teams')).map(place => ({
    place, current: place === current, count: ['inbox', 'running'].includes(place) ? counts[place] || null : null,
  }));
}

/** The tabs of an agent the server can serve (`revisions`, `runs`, `test-run` are capabilities of their own). */
export function agentTabs(caps = null) {
  const has = (cap) => !caps || caps.has(cap);
  return AGENT_TABS.filter((tab) => tab === 'edit' || (tab === 'revisions' && has('revisions')) || (tab === 'runs' && has('runs')) || (tab === 'test' && has('test-run')));
}

/** The refusals that mean "this caller is not the owner here" (lib/owner-authority.js, lib/page-session.js, the routes). */
export const REFUSAL_CODES = Object.freeze(['WORKER_BROWSER', 'OWNER_ROUTE', 'GUEST_FORBIDDEN', 'UI_ONLY', 'PAGE_SECRET_REQUIRED', 'PEER_REFUSED', 'PEER_UNAVAILABLE']);

/**
 * Why the Studio's first read (GET /capabilities) failed, so the window says the true reason:
 *   'refused'      the server answered, and will not serve this caller (SynaBun's automation browser, a guest, a
 *                  page without the owner's access): restarting changes nothing, and is never suggested
 *   'older'        the routes are not on this server (a server from before the Agents system): a restart loads them
 *   'unreachable'  no answer at all
 * @param {{ status?: number, code?: string|null, absent?: boolean }|null} error
 */
export function capsFailure(error) {
  const status = Number(error?.status) || 0;
  if (REFUSAL_CODES.includes(error?.code) || status === 401 || status === 403) return 'refused';
  if (error?.absent || error?.code === 'not_json' || status === 404) return 'older';
  if (!status) return 'unreachable';
  return status === 503 ? 'refused' : 'older';
}
