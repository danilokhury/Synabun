// One file per owner's registry. The migration is a durable high-water mark on
// completion evidence, independent of the roster limit and the first visit.
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { buildWork, markKey } from '../public/shared/agents/studio/ax-work.js';

export function inboxStore(dir, now = Date.now) {
  const path = join(dir, '.inbox-state.json');
  function save(state) {
    mkdirSync(dir, { recursive: true });
    const tmp = path + '.' + randomUUID();
    try {
      writeFileSync(tmp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(tmp, path);
    } catch (error) {
      try { unlinkSync(tmp); } catch {}
      throw error;
    }
  }
  function read() {
    const state = JSON.parse(readFileSync(path, 'utf8'));
    if (!Number.isFinite(state?.cutover) || !Array.isArray(state.marks)) throw new Error('Invalid Studio inbox state');
    return state;
  }
  try { read(); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    save({ cutover: now(), marks: [] });
  }
  // Synchronous read/modify/atomic replace after all scheduler awaits. Two tabs
  // never overwrite each other's marks. Undo only owns its exact write token.
  function apply(action, checked) {
    const state = read();
    const marks = new Map(state.marks.map(m => [markKey(m), m]));
    const result = { applied: [], unchanged: [], stale: [], failed: [] };
    for (const { item, current, failed } of checked) {
      const key = markKey(item);
      const previous = marks.get(key);
      if (failed) { result.failed.push(item.id); continue; }
      if (!current?.mark || markKey(current.mark) !== key ||
        (action === 'seen' && item.outcome !== 'report') ||
        (action === 'acknowledge' && item.outcome !== 'failure') ||
        (action === 'partial' && item.outcome !== 'partial') ||
        (action === 'undo' && (!previous || previous.token !== item.token))) {
        result.stale.push(item.id);
      } else if (action === 'undo') {
        marks.delete(key);
        result.applied.push(previous);
      } else if (previous || current.group === 'history') {
        result.unchanged.push(item.id);
      } else {
        const stamp = action === 'seen' ? 'seenAt' : 'acknowledgedAt';
        const mark = { ...current.mark, token: randomUUID(), [stamp]: now() };
        marks.set(key, mark);
        result.applied.push(mark);
      }
    }
    if (result.applied.length) save({ cutover: state.cutover, marks: [...marks.values()] });
    return { ok: true, ...result, cutover: state.cutover, marks: [...marks.values()] };
  }
  return { read, apply };
}

export function registerInbox({ route, json, owner, safe, registry, dispatcherOf, teams, changed }) {
  let store;
  // A read-only or damaged data home must not disable the rest of Studio.
  try { store = inboxStore(registry.dir); } catch { /* report through the guarded route */ }
  const storage = () => {
    if (!store) throw Object.assign(new Error('Inbox storage unavailable.'), { status: 503 });
    return store;
  };
  route('get', '/inbox-state', owner, safe((req, res) => res.json({ ok: true, ...storage().read() })));
  route('patch', '/inbox-state', json, owner, safe(async (req, res) => {
    const { action, items } = req.body || {};
    if (!['seen', 'acknowledge', 'partial', 'undo'].includes(action) || !Array.isArray(items)
        || !items.length || items.length > 500 || (action === 'partial' && items.length !== 1)
        || items.some(m => !['run', 'team'].includes(m?.kind) || typeof m.id !== 'string' || !/^[\w.-]{1,128}$/.test(m.id)
          || typeof m.version !== 'string' || typeof m.scope !== 'string')) {
      return res.status(400).json({ ok: false, code: 'invalid_body', error: 'Name the outcome versions to update.' });
    }
    const dispatcher = dispatcherOf();
    const scheduler = typeof teams === 'function' ? teams() : teams;
    const { cutover } = storage().read();
    const inbox = { cutover };
    const checked = [];
    // Bounded, read-only team lookups. No action on the scheduler or dispatcher.
    for (const item of items) {
      try {
        let model;
        if (item.kind === 'run') {
          const run = dispatcher.get(item.id, { sync: false });
          if (run && !run.removed) model = buildWork({ runs: [run], teams: [], inbox });
        } else {
          const detail = await scheduler.status(item.id, { timeline: 1, by: { kind: 'owner' } });
          if (detail.ok) {
            const members = dispatcher.teamRuns(item.id, detail.team.workflowId).filter(r => !r.removed);
            model = buildWork({ teams: [detail.team], teamDetails: new Map([[item.id, detail]]), runs: members, inbox });
          }
        }
        const current = model?.groups.flatMap(g => g.tasks).find(t => t.id === item.kind + '-' + item.id);
        checked.push({ item, current });
      } catch { checked.push({ item, failed: true }); }
    }
    const result = storage().apply(action, checked);
    if (result.applied.length) { try { changed?.(); } catch { /* storage already committed */ } }
    res.json(result);
  }));
}
