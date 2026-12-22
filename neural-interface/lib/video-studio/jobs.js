import { EventEmitter } from 'node:events';
import { humanStops } from '../../../mcp-server/dist/video-studio/core/gates.js';
const waiting = code => code === 'QUOTA_EXHAUSTED' ? 'waiting-for-quota' : 'waiting-for-owner';

const active = record => ['queued', 'running'].includes(record.state);
const laneOf = record => record.surface || 'media';
const resumable = new Set(['interrupted', 'waiting-for-quota', 'waiting-for-owner', 'cancelled']);
const fault = (status, message) => Object.assign(new Error(message), { status });
// A failed download has a locator. A media job can rebuild from its cache. Neither needs another submission.
export const retryable = record => record.state === 'failed' && (!record.surface || !!record.generation || !record.submitting);

/** The store owns atomic records. Browser credentials only live until a run finishes. */
export function createVideoJobs({ store, execute }) {
  const records = new Map();
  const bindings = new Map();
  const lanes = new Map();
  const controllers = new Map();
  const changes = new EventEmitter();
  changes.setMaxListeners(0);
  let stopped = false;
  let sequence = 0;

  function save(record, patch) {
    sequence = Math.max(sequence + 1, Date.now());
    const next = store.saveJob(record.projectId, { ...record, ...patch, updatedAt: new Date(sequence).toISOString(), since: sequence });
    records.set(next.id, next);
    changes.emit(next.id);
    changes.emit(next.projectId);
    return next;
  }
  const restored = store.list().flatMap(project => store.listJobs(project.id));
  for (const record of restored) {
    sequence = Math.max(sequence, record.since || Date.parse(record.updatedAt) || 0);
    records.set(record.id, record);
  }
  for (const record of restored.filter(active)) save(record, { state: 'interrupted' });

  function get(id) {
    const record = records.get(id);
    if (!record) throw fault(404, 'Video Studio job not found');
    return record;
  }
  function list(projectId) {
    const all = [...records.values()];
    return projectId === undefined ? all : all.filter(record => record.projectId === projectId);
  }
  // Provider stops follow the shared surface. A project's budget belongs only to that project.
  const stops = new Map();
  const scopeOf = (record, code) => code === 'BUDGET_DOES_NOT_FIT' ? 'project:' + record.projectId : 'surface:' + record.surface;
  function stopFor(record) {
    if (!record.surface) return null;
    return stops.get('project:' + record.projectId) ?? stops.get('surface:' + record.surface);
  }
  const events = restored.flatMap(record => {
    if (!record.surface) return [];
    const stopped = record.quotaStop ?? (record.state === 'waiting-for-quota' && !record.clearedQuotaAt ? record.error : null);
    return [
      ...(stopped ? [{ scope: scopeOf(record, stopped.code), at: stopped.since ?? record.since, error: stopped }] : []),
      ...Object.entries(record.clearedStops ?? (record.clearedQuotaAt ? {
        [scopeOf(record, 'QUOTA_EXHAUSTED')]: record.clearedQuotaAt,
      } : {})).map(([scope, at]) => ({ scope, at })),
    ];
  });
  for (const event of events.sort((a, b) => a.at - b.at || Number(!a.error) - Number(!b.error))) {
    if (event.error) stops.set(event.scope, event.error);
    else stops.delete(event.scope);
  }
  function pauseSurface(record, error) {
    const quotaStop = { ...error, since: sequence + 1 };
    const scope = scopeOf(record, error.code);
    stops.set(scope, quotaStop);
    save(get(record.id), { quotaStop });
    for (const other of records.values()) {
      if (other.surface && scopeOf(other, error.code) === scope && other.state === 'queued') {
        save(other, { state: waiting(error.code), error });
        bindings.delete(other.id);
      }
    }
  }
  function hasHumanStop(projectId, surfaces) {
    return stops.has('project:' + projectId) || surfaces.some(surface => stops.has('surface:' + surface));
  }
  function schedule(lane) {
    if (stopped || lanes.has(lane)) return;
    const current = [...records.values()].filter(record => laneOf(record) === lane && record.state === 'queued')
      .sort((a, b) => a.queuedAt - b.queuedAt)[0];
    if (!current) return;
    const controller = new AbortController();
    controllers.set(current.id, controller);
    const task = Promise.resolve().then(async () => {
      const signal = controller.signal;
      signal.throwIfAborted();
      const record = save(current, { state: 'running' });
      const checkpoint = patch => {
        signal.throwIfAborted();
        return save(get(record.id), patch);
      };
      const result = await execute(record, { checkpoint, signal, binding: bindings.get(record.id),
        // A submit can finish while cancellation is propagating. Preserve the locator without reopening the job.
        saveGeneration: generation => save(get(record.id), { generation }),
        quotaStop: error => pauseSurface(record, error) });
      checkpoint({ state: 'done', result });
    }).catch(err => {
      if (controller.signal.aborted) return;
      const error = { code: err.code || 'JOB_FAILED', detail: err.detail || err.message || 'Video Studio job failed' };
      for (const key of ['surface', 'resetText', 'resetsAt', 'pageText', 'target', 'gate']) if (err[key] != null) error[key] = err[key];
      const cause = err.cause?.message ?? (typeof err.cause === 'string' ? err.cause : null);
      if (cause) error.cause = String(cause).slice(0, 300);
      // The job's log says why it stopped, next to the steps that led there.
      const failedRecord = get(current.id);
      const log = [...(failedRecord.log ?? []).slice(-39), { at: new Date().toISOString(), step: 'error',
        detail: [error.code, error.target].filter(Boolean).join(' ') + ': ' + (error.cause ?? error.detail) }];
      if (humanStops.has(error.code) && current.surface) {
        save(failedRecord, { state: waiting(error.code), error, log });
        pauseSurface(current, error);
      } else {
        save(failedRecord, { state: error.code === 'GENERATION_BLOCKED' ? 'blocked' : 'failed', error, log });
      }
    }).finally(() => {
      controllers.delete(current.id);
      bindings.delete(current.id);
      lanes.delete(lane);
      schedule(lane);
    });
    lanes.set(lane, task);
  }
  function enqueue(projectId, spec, binding) {
    if (stopped) throw fault(503, 'Video Studio is stopping');
    if (spec.key) {
      const prior = list(projectId).find(record => record.key === spec.key && record.subject === spec.subject);
      if (prior) return prior;
    }
    const quota = stopFor({ ...spec, projectId });
    const record = save({ ...spec, projectId, id: store.newJobId(), createdAt: new Date().toISOString() },
      quota ? { state: waiting(quota.code), error: quota } : { state: 'queued', queuedAt: sequence + 1 });
    if (!quota) {
      bindings.set(record.id, binding);
      schedule(laneOf(record));
    }
    return record;
  }
  async function cancel(id) {
    const record = get(id);
    if (!active(record) && !resumable.has(record.state)) return record;
    controllers.get(id)?.abort();
    const result = save(record, { state: 'cancelled' });
    if (controllers.has(id)) await lanes.get(laneOf(record));
    bindings.delete(id);
    return result;
  }
  async function resume(id, binding) {
    if (stopped) throw fault(503, 'Video Studio is stopping');
    const previous = get(id);
    if (controllers.has(id) && !active(previous)) await lanes.get(laneOf(previous));
    const record = get(id);
    if (active(record) || record.state === 'done') return record;
    if (!resumable.has(record.state) && !retryable(record)) {
      if (record.state !== 'failed' || !record.surface) throw fault(409, 'This job cannot be resumed');
      // Submitted with no result located: resuming could generate twice. Say which attempt to start instead.
      const next = 1 + Math.max(0, ...list(record.projectId)
        .filter(r => r.kind === record.kind && r.subject === record.subject).map(r => r.attempt ?? 0));
      throw Object.assign(fault(409, `This job cannot be resumed: it was submitted and no result was located, so resuming could generate twice. Start attempt ${next} instead (action "regenerate" with attempt ${next}).`),
        { code: 'JOB_NOT_RESUMABLE', nextAttempt: next });
    }
    const quota = stopFor(record);
    if ((quota || humanStops.has(record.error?.code)) && !(binding?.humanOwner ?? binding?.owner)) {
      throw Object.assign(fault(403, 'A person must resume this job'), { code: 'OWNER_REQUIRED' });
    }
    const cleared = { ...record.clearedStops };
    if (quota) {
      const scope = scopeOf(record, quota.code);
      cleared[scope] = sequence + 1;
      stops.delete(scope);
    }
    const release = { quotaStop: null, clearedStops: cleared, clearedQuotaAt: quota ? sequence + 1 : record.clearedQuotaAt };
    const remaining = stopFor(record);
    if (remaining) return save(record, { ...release, state: waiting(remaining.code), error: remaining });
    const next = save(record, { ...release, state: 'queued', queuedAt: sequence + 1, error: null });
    bindings.set(id, binding);
    schedule(laneOf(record));
    return next;
  }
  async function poll(id, { waitSeconds = 0, since = 0, project = false, signal } = {}) {
    const wait = Number(waitSeconds);
    const cursor = Number(since);
    if (!Number.isFinite(wait) || wait < 0 || wait > 40 || !Number.isSafeInteger(cursor) || cursor < 0) {
      throw fault(400, 'Expected waitSeconds from 0 to 40 and a nonnegative integer since');
    }
    function snapshot() {
      if (!project) return get(id);
      const jobs = list(id);
      return { jobs, since: jobs.reduce((max, record) => Math.max(max, record.since || 0), 0) };
    }
    const current = snapshot();
    if (!wait || current.since > cursor || (!project && !active(current))) return current;
    signal?.throwIfAborted();
    await new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        changes.off(id, done);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, wait * 1000);
      changes.once(id, done);
      signal?.addEventListener('abort', done, { once: true });
    });
    return snapshot();
  }
  async function stop() {
    stopped = true;
    for (const record of records.values()) if (active(record)) {
      controllers.get(record.id)?.abort();
      save(record, { state: 'interrupted' });
    }
    await Promise.allSettled(lanes.values());
    bindings.clear();
  }
  return { get, list, enqueue, poll, cancel, resume, stop, hasHumanStop, stopFor };
}
