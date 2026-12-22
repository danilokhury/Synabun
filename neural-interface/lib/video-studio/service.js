// Composition root. The adapters and editing algorithms receive a confined project and a caller-bound driver.
import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { adapters, loadSurfaceMapDetails } from '../../../mcp-server/dist/video-studio/surfaces/index.js';
import { planProject } from '../../../mcp-server/dist/video-studio/core/planner.js';
import { framePrompt, motionPrompt } from '../../../mcp-server/dist/video-studio/core/prompts.js';
import { jobKey, normalizeProject } from '../../../mcp-server/dist/video-studio/core/manifest.js';
import { resolveRenderSize } from '../../../mcp-server/dist/video-studio/core/aspect.js';
import { gateApproved, currentGate, gateRows, openGate, requireJobGates } from '../../../mcp-server/dist/video-studio/core/gates.js';
import { attribute, unitCost } from '../../../mcp-server/dist/video-studio/core/ledger.js';
import { fixedGrid } from '../../../mcp-server/dist/video-studio/edit/beat-map.js';
import { beatFrame, buildEdl, patchEdl, patchShot, restoreEdl, versionRevision } from '../../../mcp-server/dist/video-studio/edit/edl.js';
import { canonicalInside, readConfinedFile, readConfinedRange, replaceFileAtomic, makeConfinedDir } from '../confined-fs.js';
import { createVideoStudioStore } from './store.js';
import { createStudioGates } from './gates.js';
import { editMirrors, editVersion } from './edits.js';
import { createVideoJobs, retryable } from './jobs.js';
import { createBrowserDriver } from './browser/driver.js';
import * as media from './media/index.js';

const now = () => new Date().toISOString();
const digest = text => createHash('sha256').update(text).digest('hex');
const fault = (message, status = 400, code) => Object.assign(new Error(message), { status, code });
function find(items, id, label) {
  const item = items.find(entry => entry.id === id);
  if (!item) throw fault('Unknown ' + label, 404);
  return item;
}
function only(object, keys) {
  if (!object || typeof object !== 'object' || Array.isArray(object) || Object.keys(object).some(k => !keys.includes(k))) {
    throw fault('Expected fields from ' + keys.join(', '));
  }
  return object;
}
function internalFile(root, relative) {
  const target = join(root, relative);
  if (canonicalInside(root, target) !== target) throw fault('Linked Video Studio file', 403);
  return target;
}
function sheetFile(id) {
  if (/^sheet-([a-f0-9-]{36}|\d+)$/.test(id)) return 'sheets/' + id + '.png';
}
function renderFile(render) {
  if (render && /^(proxy|final)-\d+$/.test(render.id) && render.file === 'renders/' + render.id + '.mp4') return render.file;
}
function existingMediaPath(folder, file) {
  if (!file) return;
  try {
    const path = internalFile(folder, file);
    readConfinedRange(folder, path); // Verify the regular file as the media route does, without reading its contents.
    return path;
  } catch (err) {
    if (![400, 403, 404, 409].includes(err.status) && !['EACCES', 'EPERM', 'ENOTDIR'].includes(err.code)) throw err;
  }
}
function withMediaPath(folder, { path: _storedPath, ...output }) {
  const file = output.sheetId ? sheetFile(output.sheetId) : renderFile(output);
  const path = file === output.file && existingMediaPath(folder, file);
  return path ? { ...output, path } : output;
}
const addOnce = (items, value) => items.includes(value) ? items : [...items, value];
const gateOrder = ['storyboard', 'frames', 'clips', 'cut'];
const refreshGates = (project, from) => project.gates.filter(g => gateOrder.indexOf(g.id) < from);
// A named round remains pending through each import, pick and analysis until all requested rows are ready.
function candidateGates(project, id) {
  const gate = currentGate(project, id);
  return project.gates.filter(g => gateOrder.indexOf(g.id) < gateOrder.indexOf(id) ||
    g.id === id && gate?.state !== 'approved' && g.state === 'another-round');
}
function targetOf(project, args, kind) {
  if (kind === 'image' && args.referenceId) {
    if (args.sceneId || args.coverageId) throw fault('A reference has its own target');
    return find(project.styleBible.references, args.referenceId, 'reference');
  }
  const scene = find(project.scenes, args.sceneId, 'scene');
  return args.coverageId ? find(scene.coverage, args.coverageId, 'coverage still') : scene;
}
function attach(project, kind, args, assetId, pick) {
  if (project.assets[assetId]?.kind !== kind) throw fault('Expected a project ' + kind + ' asset');
  const target = targetOf(project, args, kind);
  if (kind === 'video') {
    let clip = project.clips.find(c => c.sceneId === target.id);
    if (!clip) {
      clip = { id: 'cl_' + target.id.slice(3), sceneId: target.id, attempts: [], segments: [] };
      project.clips.push(clip);
    }
    if (pick && !clip.attempts.includes(assetId)) throw fault('Pick one of this clip’s attempts');
    clip.attempts = addOnce(clip.attempts, assetId);
    if (pick && clip.assetId !== assetId) {
      clip.assetId = assetId;
      clip.segments = clip.segmentsByAttempt?.[assetId] ?? [];
    }
    return { clips: project.clips, gates: candidateGates(project, 'clips') };
  }
  if (args.referenceId || args.coverageId) {
    if (args.referenceId) {
      if (pick && !target.candidates.includes(assetId)) throw fault('Pick one of this reference’s candidates');
      target.candidates = addOnce(target.candidates, assetId);
    }
    if (pick || !target.assetId) target.assetId = assetId;
    return { styleBible: project.styleBible, scenes: project.scenes, gates: candidateGates(project, 'frames') };
  }
  if (pick && !target.candidates.includes(assetId)) throw fault('Pick one of this scene’s candidates');
  target.candidates = addOnce(target.candidates, assetId);
  if (pick) {
    target.frameAssetId = assetId;
    if (target.id === project.scenes[0].id) project.styleBible.anchorAssetId = assetId;
  }
  return { scenes: project.scenes, styleBible: project.styleBible, gates: candidateGates(project, 'frames') };
}

export function createVideoStudioService({
  dataHome, registeredProjects, importRoots, store = createVideoStudioStore({ dataHome, registeredProjects, importRoots }),
  onGate, gateSheet, bindBrowser, makeDriver = createBrowserDriver, cliDriver, mapDetails = loadSurfaceMapDetails(dataHome),
  registry = adapters(mapDetails.map),
} = {}) {
  const { map, overridePaths } = mapDetails;
  const locks = new Map();
  function patch(project, change, expected = project.revision) {
    const next = store.patch(project.id, change, expected);
    gates.invalidate(project, next);
    return next;
  }
  function readCache(project, name) {
    const dir = store.workFolder(project.id);
    return JSON.parse(readConfinedFile(dir, internalFile(dir, name), { encoding: 'utf8' }));
  }
  function cache(project, name, value) {
    const dir = store.workFolder(project.id);
    replaceFileAtomic(internalFile(dir, name), JSON.stringify(value));
  }
  function beatMap(project) {
    if (project.audio.beatMap) {
      try { return readCache(project, project.audio.beatMap); }
      catch (err) {
        if (err.code !== 'ENOENT' && err.status !== 404) throw err;
        if (project.audio.confidence > 0) throw fault('Analyze the music again to rebuild the archived beat map', 409);
      }
    }
    return fixedGrid(project.audio.bpm ?? 100, project.audio.gridOffset ?? 0, project.settings.targetSeconds);
  }
  function editGrid(project, edl) {
    if (edl.beatMap.source === 'fixed-grid') {
      return fixedGrid(edl.beatMap.bpm, edl.beatMap.offset, edl.totalFrames / edl.fps + edl.beatMap.offset);
    }
    const grid = store.analyzedGrid(project, edl);
    if (!grid) throw fault('Analyze the original music again to rebuild the archived beat map', 409);
    return grid;
  }
  function saveBeatMap(project, grid) {
    const file = 'beat/' + (project.audio.musicAssetId || 'grid') + '-' + digest(JSON.stringify(grid)).slice(0,16) + '.json';
    cache(project, file, grid);
    return patch(project, { audio: { bpm: grid.bpm, gridOffset: grid.offset, confidence: grid.confidence, beatMap: file }, gates: refreshGates(project, 3) });
  }
  const planFile = p => 'plan-' + digest(JSON.stringify(p.plan)).slice(0,16) + '.json';
  function storedPlan(project) {
    if (!project.plan) throw fault('Plan the storyboard first', 409);
    try { return readCache(project, planFile(project)); }
    catch (err) {
      if (err.code === 'ENOENT' || err.status === 404) throw fault('Replan the storyboard to rebuild its archived shot list', 409);
      throw err;
    }
  }

  // A quota read navigates the tab too. Hold both its route and the provider meter through capture and accounting.
  async function exclusive(keys, run) {
    const before = keys.map(key => locks.get(key));
    let release;
    const held = new Promise(resolve => { release = resolve; });
    for (const key of keys) locks.set(key, held);
    try { await Promise.all(before); return await run(); }
    finally {
      release();
      for (const key of keys) if (locks.get(key) === held) locks.delete(key);
    }
  }
  async function context(surface, binding, paths, signal, note, run) {
    if (!Object.hasOwn(registry, surface)) throw fault('Unknown surface', 404);
    const entry = map.surfaces[surface];
    const clock = { now: Date.now, sleep: ms => sleep(ms, undefined, { signal }) };
    if (entry.kind !== 'browser') {
      return run({ map: entry, driver: cliDriver ?? { kind: 'unavailable' }, clock, note, signal });
    }
    const route = await bindBrowser(binding, paths.jobId);
    try {
      return await exclusive(['tab:' + route.sessionId + '/' + route.tabId, 'account:' + entry.entry.hosts[0]], async () => {
        signal.throwIfAborted();
        const driver = makeDriver({ ...route, ...paths, dataHome, signal });
        try { return await run({ map: entry, driver, clock, note, signal }); }
        finally { await driver.cleanup?.(); }
      });
    } finally { await route.release?.(); }
  }
  async function inspect(surface, binding, quota, signal = AbortSignal.timeout(90_000)) {
    return context(surface, binding, { jobId: store.newJobId() }, signal, () => {}, async ctx => {
      const adapter = registry[surface];
      if (!quota) return adapter.probe(ctx);
      return adapter.quota(ctx);
    });
  }
  async function plan(project, binding, signal) {
    const probes = {}, quotas = {};
    if (binding?.assistantSessionId) cache(project, 'assistant-session.json', { id: binding.assistantSessionId });
    const ledger = store.ledger(project.id);
    for (const surface of new Set([...project.settings.surfaces.image, ...project.settings.surfaces.video])) {
      probes[surface] = await inspect(surface, binding, false, signal);
      if (!probes[surface].ok) continue;
      try {
        const q = await inspect(surface, binding, true, signal);
        const kind = map.surfaces[surface].media;
        const measured = unitCost(ledger, surface, kind);
        if (measured != null) q.unitCost = { ...q.unitCost, [kind === 'video' ? 'clip' : 'image']: measured, source: 'measured' };
        quotas[surface] = q;
      } catch (err) {
        if (!err.surface) throw err;
        probes[surface] = { ok: false, error: err };
      }
    }
    const result = planProject({ ...project.settings, settings: project.settings, scenes: project.scenes,
      styleReferences: project.styleBible.references, beatMap: beatMap(project), probes, quotas, surfaces: map.surfaces }, now());
    cache(project, planFile({ plan: result.summary }), result);
    // Patches merge objects, so clear the old plan first: a key the new summary lacks would survive
    // and the stored plan would no longer name its cached shot list (planFile).
    const cleared = project.plan ? patch(project, { plan: null }) : project;
    const next = patch(cleared, { plan: result.summary, gates: [openGate('storyboard', now())] });
    await gates.present(next.id, 'storyboard', binding);
    return { ...result, revision: next.revision, untrustedPageFields: ['resetText'] };
  }

  function generationSpec(project, kind, args) {
    requireJobGates(project, kind);
    const plan = storedPlan(project);
    if (plan.error) throw fault(plan.error.detail, 409, plan.error.code);
    const surface = plan.surfaces[kind];
    if (!surface) throw fault('No planned surface for ' + kind, 409);
    const target = targetOf(project, args, kind);
    const assembled = kind === 'video' ? motionPrompt(project, target.id) :
      args.referenceId ? { prompt: [project.styleBible.styleText, target.name, target.description].filter(Boolean).join('\n'), references: [] } :
      framePrompt(project, args.sceneId, registry[surface].capabilities.maxRefs, args.coverageId ? target.prompt : undefined);
    const attempt = args.attempt ?? (args.action === 'regenerate' ? null : 1);
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw fault('Supply an explicit positive attempt number for regeneration');
    if (kind === 'video' && attempt > project.settings.budget.maxAttemptsPerClip) throw fault('Clip attempt budget exhausted', 409, 'BUDGET_DOES_NOT_FIT');
    const { references } = assembled;
    const prompt = [assembled.prompt, args.roundNote].filter(Boolean).join('\n');
    const aspect = project.settings.aspect;
    const key = jobKey({ surface, prompt, referenceHashes: references.map(r => project.assets[r.assetId].sha256), aspect, attempt });
    return { kind, surface, subject: target.id, attempt, key, mapVersion: map.mapVersion,
      input: { sceneId: args.sceneId, coverageId: args.coverageId, referenceId: args.referenceId, roundNote: args.roundNote, prompt, references, aspect }
    };
  }
  // generate without an attempt follows the subject's latest attempt of the same request: that job while it is
  // queued, running, waiting, done or refused. After a failure resuming cannot repair (submitted, no result located)
  // it starts the next attempt, which meets the same gates, budget and attempt caps as any other. A failure that
  // job_resume can finish without submitting again is named instead of generated twice.
  function nextGeneration(project, kind, args) {
    const spec = generationSpec(project, kind, args);
    if (args.action !== 'generate' || args.attempt != null) return spec;
    const hashes = spec.input.references.map(r => project.assets[r.assetId].sha256);
    const sameRequest = r => Number.isSafeInteger(r.attempt) &&
      r.key === jobKey({ surface: spec.surface, prompt: spec.input.prompt, referenceHashes: hashes, aspect: spec.input.aspect, attempt: r.attempt });
    const latest = jobs.list(project.id).filter(r => r.kind === kind && r.subject === spec.subject && r.surface === spec.surface && sameRequest(r))
      .sort((a, b) => b.attempt - a.attempt)[0];
    if (!latest) return spec;
    if (latest.state !== 'failed') return latest.attempt === spec.attempt ? spec : generationSpec(project, kind, { ...args, attempt: latest.attempt });
    if (retryable(latest)) {
      const why = [latest.error?.code, latest.error?.target].filter(Boolean).join(' ') || 'failed';
      throw Object.assign(fault(`Job ${latest.id} (attempt ${latest.attempt}) failed with ${why}. ` +
        (latest.generation ? 'Its result is still on the surface: ' : 'Nothing was submitted: ') +
        `resume it with project job_resume ${latest.id}. To generate again instead, use action "regenerate" with attempt ${latest.attempt + 1}.`,
      409, 'JOB_RESUMABLE'), { jobId: latest.id, nextAttempt: latest.attempt + 1 });
    }
    return generationSpec(project, kind, { ...args, attempt: latest.attempt + 1 });
  }
  function budget(project, job, reading) {
    const lines = store.ledger(project.id);
    // Reserve a submitted attempt across a hard stop, even if it has no final meter reading yet.
    const accounted = new Set(lines.map(line => line.jobId));
    const attempts = [...lines, ...jobs.list(project.id).filter(r => r.submitting && !accounted.has(r.id))];
    const completed = attempts.filter(line => line.surface === job.surface && line.kind === job.kind);
    if (job.kind === 'video' && completed.filter(line => line.subject === job.subject).length >= project.settings.budget.maxAttemptsPerClip) {
      throw fault('Clip attempt budget exhausted', 409, 'BUDGET_DOES_NOT_FIT');
    }
    const plan = storedPlan(project);
    if (completed.length >= (job.kind === 'image' ? plan.summary.images : plan.counts.clipAttemptsCap)) {
      throw fault('Planned generation allowance exhausted', 409, 'BUDGET_DOES_NOT_FIT');
    }
    const cost = plan.summary.cost[job.surface];
    const count = job.kind === 'image' ? plan.summary.images : plan.counts.clipAttemptsExpected;
    const rate = unitCost(lines, job.surface, job.kind) ?? reading.unitCost?.[job.kind === 'image' ? 'image' : 'clip'] ??
      ((cost?.expected ?? cost?.upperBound ?? NaN) / count);
    const meter = reading.windows.find(w => w.id === 'current') ?? reading.windows[0];
    if (!meter || !Number.isFinite(rate)) throw fault('Cannot verify generation cost', 409, 'BUDGET_DOES_NOT_FIT');
    const limits = project.settings.budget;
    if (reading.unit === 'percent' && (meter.used + rate > limits.maxPercentOfWindow || meter.used >= 100) ||
        meter.remaining != null && meter.remaining < rate) {
      throw Object.assign(fault('Insufficient quota in this window', 409, 'QUOTA_EXHAUSTED'), { resetText: meter.resetText, resetsAt: meter.resetsAt });
    }
    const total = attempts.reduce((sum, line) => {
      if (line.quotaBefore?.unit !== reading.unit) return sum;
      const primary = reading.unit === 'percent' ? 'current' : line.quotaBefore.windows[0]?.id;
      const observed = line.delta?.[primary];
      const estimate = line.estimatedCost ?? line.quotaBefore.unitCost?.[line.kind === 'image' ? 'image' : 'clip'];
      // If an older interrupted attempt has no estimate, its missing charge cannot be spent again.
      return sum + (Number.isFinite(observed) && observed >= 0 ? observed : estimate ?? Infinity);
    }, 0);
    const max = reading.unit === 'credits' ? limits.maxCredits : reading.unit === 'percent' ? limits.maxWindows * limits.maxPercentOfWindow : Infinity;
    if (total + rate > max) throw fault('Project quota budget exhausted', 409, 'BUDGET_DOES_NOT_FIT');
    return rate;
  }
  async function generate(job, { binding, signal, checkpoint, saveGeneration, quotaStop }) {
    const project = store.get(job.projectId), input = job.input, adapter = registry[job.surface];
    const work = store.workFolder(project.id);
    const paths = { jobId: job.id, assetRoot: join(store.folder(project.id), 'assets'),
      captureRoot: makeConfinedDir(work, internalFile(work, 'tmp/' + job.id)) };
    const note = event => {
      const record = jobs.get(job.id);
      checkpoint({ log: [...(record.log ?? []).slice(-39), { at: now(), ...event }],
        fronted: (record.fronted ?? 0) + (event.step === 'front' ? 1 : 0) });
    };
    return context(job.surface, binding, paths, signal, note, async ctx => {
      let generation = job.generation, before = job.quotaBefore, submitted = !!job.submitting;
      let outcome = 'failed', refusal, estimatedCost = job.estimatedCost;
      const assetIds = [];
      try {
        if (!generation) {
          if (submitted) throw fault('Previous submission ended before its locator was saved. Inspect the surface before another attempt.', 409);
          const fresh = store.get(project.id);
          const current = generationSpec(fresh, job.kind, { ...input, attempt: job.attempt });
          if (current.key !== job.key) throw fault('The storyboard changed before submission', 409, 'revision_conflict');
          const prior = jobs.list().filter(j => j.surface === job.surface && j.id !== job.id);
          if (prior.some(j => j.state === 'blocked' && j.input.prompt.trim() === input.prompt.trim())) {
            throw fault('This prompt was already refused', 409, 'GENERATION_BLOCKED');
          }
          const recent = prior.filter(j => j.submitting && ['done','failed','blocked'].includes(j.state)).sort((a,b) => b.since - a.since).slice(0,3);
          if (recent.length === 3 && recent.every(j => j.state !== 'done')) throw fault('Surface stopped after three consecutive failures', 409);
          const probe = await adapter.probe(ctx);
          if (!probe.ok) throw probe.error;
          before = await adapter.quota(ctx);
          const latest = store.get(project.id);
          const checked = generationSpec(latest, job.kind, { ...input, attempt: job.attempt });
          if (checked.key !== job.key) throw fault('The storyboard changed during the quota check', 409, 'revision_conflict');
          const held = jobs.stopFor(job);
          if (held) throw Object.assign(fault('A person must resume generation', 409, held.code), held);
          estimatedCost = budget(latest, job, before);
          const references = input.references.map(ref => ({ ...ref, path: store.assetPath(project.id, ref.assetId) }));
          const req = { jobId: job.id, prompt: input.prompt, aspect: input.aspect, references };
          if (job.kind === 'video') req.firstFrame = references.shift();
          checkpoint({ submitting: true, quotaBefore: before, estimatedCost });
          submitted = true;
          generation = job.kind === 'image' ? await adapter.generateImage(ctx, req) : await adapter.generateVideo(ctx, req);
          saveGeneration(generation);
          signal.throwIfAborted();
        }
        let state;
        do {
          state = await adapter.status(ctx, generation);
          if (state.state === 'pending') await ctx.clock.sleep(1000);
        } while (state.state === 'pending');
        if (state.state !== 'ready') throw Object.assign(fault('Generation refused', 409, 'GENERATION_BLOCKED'), { pageText: state.refusalText });
        const files = await adapter.download(ctx, generation, paths.captureRoot);
        if (!files.length) throw fault('No original was downloaded', 409, 'DOWNLOAD_FAILED');
        for (const file of files) {
          signal.throwIfAborted();
          const origin = { type: 'generated', surface: job.surface, jobId: job.id, locator: generation.locator,
            prompt: input.prompt, references: input.references.map(r => r.assetId), method: file.method, modelReported: state.modelReported ?? null };
          const { assetId } = await store.importAsset(project.id, { path: canonicalInside(paths.captureRoot, file.path), kind: job.kind, origin, contentType: file.contentType });
          signal.throwIfAborted();
          const p = store.get(project.id);
          patch(p, attach(p, job.kind, input, assetId, false));
          assetIds.push(assetId);
          checkpoint({ assetIds });
        }
        outcome = 'ready';
        return { assetIds };
      } catch (err) {
        if (err.code === 'GENERATION_BLOCKED') { outcome = 'blocked'; refusal = err.pageText; }
        throw err;
      } finally {
        if (submitted && !store.ledger(project.id).some(line => line.jobId === job.id)) {
          let after = null;
          try { if (!signal.aborted) after = await adapter.quota(ctx); }
          catch (err) {
            after = err.quota ?? null;
            if (err.code === 'QUOTA_EXHAUSTED') quotaStop({ code: err.code, surface: job.surface,
              detail: err.detail, resetText: err.resetText, resetsAt: err.resetsAt });
          }
          const meter = before?.unit === 'percent' ? 'current' : before?.windows[0]?.id;
          const bound = meter && Number.isFinite(estimatedCost) ? { [meter]: estimatedCost } : {};
          store.appendLedger(project.id, { at: now(), jobId: job.id, surface: job.surface, kind: job.kind, subject: job.subject,
            attempt: job.attempt, outcome: signal.aborted ? 'abandoned' : outcome, estimatedCost,
            quotaBefore: before ?? null, quotaAfter: after, ...attribute(before, after, !!job.submitting, bound),
            ...(refusal && { pageText: refusal }), mapVersion: job.mapVersion });
        }
      }
    });
  }

  function materialize(project, layout) {
    const used = new Map();
    return layout.shots.map(shot => {
      const scene = find(project.scenes, shot.sceneId, 'scene');
      const assetId = scene.coverage.find(c => c.id === shot.stillId)?.assetId ?? scene.frameAssetId;
      if (project.assets[assetId]?.kind !== 'image') throw fault('Pick a frame for ' + scene.id, 409);
      const fallback = { kind: 'still', assetId, ...(shot.motion && { motion: shot.motion }) };
      const item = { id: shot.id, sceneId: scene.id, beats: shot.beats, startBeat: shot.startBeat, source: fallback, status: 'ready' };
      if (shot.kind === 'segment') {
        const clip = project.clips.find(c => c.sceneId === scene.id);
        const index = used.get(scene.id) || 0;
        const segment = clip?.segments[index];
        if (clip?.assetId && segment && gateApproved(project, 'clips')) {
          item.source = { kind: 'segment', clipId: clip.id, segmentId: segment.id };
          used.set(scene.id, index + 1);
        } else item.status = 'fallback';
        item.fallback = fallback;
      }
      return item;
    });
  }
  async function segmentsFor(project, clip, segments, binding) {
    const duration = project.assets[clip.assetId]?.durationSeconds;
    if (!duration || !Array.isArray(segments) || !segments.length) throw fault('Expected windows for a picked clip');
    let previous = 0;
    for (const s of segments) {
      only(s, ['id','in','out','score','reason']);
      const beats = (s.out - s.in) * (project.audio.bpm ?? 100) / 60;
      if (!(Number.isFinite(beats) && Math.round(beats) >= 1 && s.in >= previous && s.out <= duration && s.out > s.in && Math.abs(beats - Math.round(beats)) < 0.002)) {
        throw fault('Segments must be ordered, within the clip, and whole beats long');
      }
      previous = s.out;
    }
    clip.segments = segments;
    return saveSegments(project, clip, binding);
  }
  async function saveSegments(project, clip, binding) {
    clip.segmentsByAttempt = { ...clip.segmentsByAttempt, [clip.assetId]: clip.segments };
    const next = patch(project, {
      clips: project.clips, gates: candidateGates(project, 'clips'),
      reviews: project.reviews.filter(r => r.subject !== clip.id || r.candidate !== clip.assetId)
    });
    await gates.present(next.id, 'clips', binding);
    return store.get(next.id);
  }
  function filmstrip(project, clip) {
    if (!clip.assetId) throw fault('Pick a clip before making a filmstrip');
    return media.filmstripFrames(clip.assetId, project.assets[clip.assetId].durationSeconds, clip.segments);
  }
  async function execute(job, runtime) {
    if (job.surface) {
      const result = await generate(job, runtime);
      const project = store.get(job.projectId);
      if (project.plan && job.kind === 'image' && storedPlan(project).calibration?.surface === job.surface &&
          unitCost(store.ledger(project.id), job.surface, job.kind) !== null) {
        // The first three clean readings replace the original upper bound. Show the new estimate before another spend.
        try { result.replanned = (await plan(project, runtime.binding, runtime.signal)).summary; }
        catch (err) {
          const latest = store.get(project.id);
          patch(latest, { gates: [openGate('storyboard', now())] });
          await gates.present(latest.id, 'storyboard', runtime.binding);
          result.replanRequired = err.detail ?? err.message;
        }
      }
      if (job.kind === 'image') await gates.present(project.id, 'frames', runtime.binding);
      else if (currentGate(project, 'clips')?.round && result.assetIds.length) {
        const fresh = store.get(project.id);
        const clip = fresh.clips.find(c => c.sceneId === job.subject);
        if (clip && currentGate(fresh, 'clips').round.rows.includes(clip.id)) {
          patch(fresh, attach(fresh, 'video', job.input, result.assetIds[0], true));
          jobs.enqueue(fresh.id, { kind: 'segments-analyze', input: { clipId: clip.id } }, runtime.binding);
        }
      }
      return result;
    }
    const { signal } = runtime;
    const p = store.get(job.projectId);
    const args = { project: p, projectDir: store.folder(p.id), workDir: store.workFolder(p.id), signal };
    const input = job.input;
    if (job.kind.startsWith('render-')) {
      const edl = store.readEdl(p.id);
      if (edl?.revision !== input.edlRevision || input.inputKey && input.inputKey !== renderInputs(p, edl)) throw fault('Edit changed before rendering', 409, 'revision_conflict');
      if (edl.tracks.video.some(e => e.source.kind === 'segment')) requireJobGates(p, 'segment');
      if (job.kind === 'render-final') requireRenderGate(p, edl);
      const render = job.kind === 'render-final' ? media.renderFinal : media.renderProxy;
      let lastProgress = 0;
      const onProgress = progress => {
        if (!signal.aborted && Date.now() - lastProgress >= 1000) {
          lastProgress = Date.now();
          runtime.checkpoint({ progress });
        }
      };
      const renderKind = job.kind === 'render-final' ? 'final' : 'proxy';
      let number = job.renderNumber;
      if (!number) {
        // A cancelled or superseded render may already have published an immutable file.
        const reserved = jobs.list(p.id).filter(r => r.kind === job.kind).map(r => r.renderNumber ?? 0);
        const published = p.renders.filter(r => r.kind === renderKind).map(r => Number(r.id.split('-').at(-1)));
        number = Math.max(0,...reserved,...published) + 1;
        runtime.checkpoint({ renderNumber: number });
      }
      const existing = p.renders.find(r => r.id === renderKind + '-' + number && r.edlRevision === edl.revision);
      if (existing) return existing;
      const result = await render({ ...args, edl, beatMap: editGrid(p, edl), number, size: input.size, onProgress });
      signal.throwIfAborted();
      const latest = store.get(p.id);
      if (store.readEdl(p.id)?.revision !== edl.revision || renderInputs(latest, edl) !== renderInputs(p, edl)) throw fault('Edit changed during rendering', 409, 'revision_conflict');
      if (edl.tracks.video.some(e => e.source.kind === 'segment')) requireJobGates(latest, 'segment');
      if (job.kind === 'render-final') requireRenderGate(latest, edl);
      result.inputKey = renderInputs(latest, edl);
      const change = { renders: [...latest.renders, result] };
      if (renderKind === 'proxy') change.gates = refreshGates(latest, 3);
      else change.versions = [...latest.versions,
        editVersion(latest, edl.revision, 'Final ' + result.id.slice(6), result.createdAt, result.id, currentGate(latest, 'cut'))];
      patch(latest, change);
      if (renderKind === 'proxy') await gates.present(p.id, 'cut', runtime.binding);
      return result;
    }
    if (job.kind === 'audio-analyze') {
      const grid = await media.analyzeMusic(args);
      signal.throwIfAborted();
      return saveBeatMap(p, grid).audio;
    }
    let rows = input.rows;
    if (input.clipId) {
      const clip = find(p.clips, input.clipId, 'clip');
      if (job.kind === 'segments-analyze') {
        clip.segments = await media.analyzeClip({ ...args, clipId: clip.id, beats: input.beats });
      }
      rows = [filmstrip(p, clip)];
    } else if (!rows) {
      rows = [...p.styleBible.references.map(r => r.candidates), ...p.scenes.map(s => s.candidates)]
        .filter(row => row.length).map(row => row.map(assetId => ({ assetId })));
    }
    const sheet = await media.makeSheet({ ...args, rows });
    signal.throwIfAborted();
    if (job.kind === 'segments-analyze') await saveSegments(p, find(p.clips, input.clipId, 'clip'), runtime.binding);
    return { ...sheet, sheetId: basename(sheet.file, '.png'), ...(job.kind === 'segments-analyze' && { segments: find(p.clips, input.clipId, 'clip').segments }) };
  }
  const jobs = createVideoJobs({ store, execute });
  const ticket = r => ({ jobId: r.id, state: r.state, since: r.since, projectId: r.projectId, ...(r.error && { error: r.error }) });
  const jobView = r => ({ ...ticket(r), untrustedPageFields: ['resetText', 'pageText'], kind: r.kind, surface: r.surface, subject: r.subject, attempt: r.attempt,
    createdAt: r.createdAt, updatedAt: r.updatedAt, result: r.result?.file ? withMediaPath(store.folder(r.projectId), r.result) : r.result,
    log: r.log, assetIds: r.assetIds, progress: r.progress, quotaStop: r.quotaStop });

  const gates = createStudioGates({
    store, storedPlan, sheet: gateSheet, proxyCurrent, onGate,
    sheetPath: (folder, id) => existingMediaPath(folder, sheetFile(id)),
    proxyPath: (folder, render) => existingMediaPath(folder, renderFile(render)),
    projectStopped: p => jobs.hasHumanStop(p.id, [...p.settings.surfaces.image, ...p.settings.surfaces.video]),
    storedSessionId(project) {
      try { return readCache(project, 'assistant-session.json').id; }
      catch (err) { if (err.code !== 'ENOENT' && err.status !== 404) throw err; }
    },
    planRound(p, gate) {
      const kind = gate.id === 'frames' ? 'image' : 'video';
      return gate.round.rows.map(id => {
        const target = gate.id === 'clips' ? { sceneId: find(p.clips, id, 'clip').sceneId } :
          id.startsWith('ref_') ? { referenceId: id } : { sceneId: id };
        const subject = target.sceneId ?? target.referenceId;
        const attempts = jobs.list(p.id).filter(j => j.kind === kind && j.subject === subject).map(j => j.attempt);
        return generationSpec(p, kind, { ...target, attempt: gate.round.attempts?.[id] ?? 1 + Math.max(0, ...attempts), roundNote: gate.answer.notes[id] });
      });
    },
    enqueueRound: (id, specs, binding) => specs.map(spec => ticket(jobs.enqueue(id, spec, binding))),
    renderFinal: (p, binding) => renderTicket(p, 'final', '1080p', binding),
  });
  function renderInputs(p, edl) {
    const proxy = resolveRenderSize(p.settings, edl, { kind: 'proxy' });
    const final = resolveRenderSize(p.settings, edl, { kind: 'final', size: '1080p' });
    // The revision pins the inputs, including the window and clip audio.
    return digest(JSON.stringify([edl.revision, p.audio.clipAudio, proxy, final, p.styleBible.styleGuide]));
  }
  function proxyCurrent(p, proxy) {
    const edl = store.readEdl(p.id);
    if (!edl || !proxy || edl.revision !== proxy.edlRevision) return false;
    if (!proxy.inputKey || proxy.inputKey === renderInputs(p, edl)) return true;
    // An unchanged v1 proxy has the old digest. Check it only for migrated
    // edits and only while every pick still agrees with the migration pins.
    if (edl.change) return false;
    const segments = edl.tracks.video.filter(e => e.source.kind === 'segment');
    const clips = p.clips.filter(c => segments.some(e => e.source.clipId === c.id));
    if (segments.some(e => clips.find(c => c.id === e.source.clipId)?.assetId !== e.source.assetId)) return false;
    return proxy.inputKey === digest(JSON.stringify([edl.revision, p.audio,
      resolveRenderSize(p.settings, edl, { kind: 'proxy' }), resolveRenderSize(p.settings, edl, { kind: 'final', size: '1080p' }),
      p.styleBible.styleGuide, clips.map(c => [c.id, c.assetId, c.segments])]));
  }
  function requireRenderGate(p, edl) {
    requireJobGates(p, 'render-final', edl?.revision);
    if (!proxyCurrent(p, p.renders.findLast(r => r.kind === 'proxy'))) {
      throw Object.assign(fault('Approve a proxy of the current edit first', 409, 'GATE_OPEN'), { gate: 'cut' });
    }
  }
  function renderTicket(p, action, size, binding) {
    const edl = store.readEdl(p.id);
    if (action === 'final') requireRenderGate(p, edl);
    if (!edl) throw fault('Build the edit first', 409);
    if (edl.tracks.video.some(e => e.source.kind === 'segment')) requireJobGates(p, 'segment');
    const kind = 'render-' + action;
    const inputKey = renderInputs(p, edl);
    return ticket(jobs.enqueue(p.id, { kind, key: digest([kind, size, inputKey].join('/')), input: { edlRevision: edl.revision, inputKey, size } }, binding));
  }
  function editCommand(p, a, binding) {
    const edl = store.readEdl(p.id);
    const meta = { by: (binding?.humanOwner ?? binding?.owner) ? 'owner' : 'agent', createdAt: now() };
    const gatesAfterEdit = refreshGates(p, 3);
    function commit(next, grid, shots = p.shots) {
      if (next.tracks.video.some(e => e.source.kind === 'segment')) requireJobGates(p, 'segment');
      const change = { ...editMirrors({ ...p, shots }, next, grid), gates: gatesAfterEdit };
      // Validate both revisions and publish head first, all in one writer lock.
      const result = store.writeEdl(p.id, next, edl?.revision ?? 0, { change, expectedRevision: p.revision });
      gates.invalidate(p, { ...p, ...change });
      return result;
    }
    if (a.action === 'build') {
      if (edl?.change && edl.change.rung !== 'build' && a.reset !== true) {
        throw fault('The edit has changes. Set reset to true to rebuild it.', 409, 'EDIT_HAS_CHANGES');
      }
      const shots = materialize(p, storedPlan(p)), grid = beatMap(p);
      return commit(buildEdl({ ...p, shots }, grid, { ...meta, previous: edl, reset: a.reset }), grid, shots);
    }
    if (a.action === 'overlay' || a.action === 'end_card') {
      const overlay = a.action === 'overlay' && a.overlay && { ...a.overlay, kind: 'text' };
      if (a.action === 'overlay' ? !overlay : !a.endCard) throw fault('Expected an overlay or end card');
      const change = overlay ? { overlays: [...p.overlays.filter(o => o.id !== overlay.id), overlay] } : { endCard: a.endCard };
      normalizeProject({ ...p, ...change }, undefined, 2);
      if (!edl) return patch(p, { ...change, gates: gatesAfterEdit });
      const grid = editGrid(p, edl);
      const frame = beat => beatFrame(grid, beat, edl.fps);
      let update;
      if (overlay) {
        const event = { ...overlay, overlayId: overlay.id, startFrame: frame(overlay.startBeat),
          frames: frame(overlay.startBeat + overlay.beats) - frame(overlay.startBeat) };
        update = { tracks: { overlay: [...edl.tracks.overlay.filter(o => o.overlayId !== event.overlayId), event] } };
      } else {
        const last = edl.tracks.video.at(-1);
        let beats = 0;
        while (frame(beats) < last.startFrame + last.frames) beats++;
        update = { endCard: a.endCard, totalFrames: frame(beats + a.endCard.beats) };
      }
      return commit(patchEdl(edl, update, p, grid, edl.revision, meta), grid);
    }
    if (!edl) throw fault('Build the edit first', 409);
    if (!Number.isSafeInteger(a.expectedRevision)) throw fault('Supply the current edit expectedRevision');
    if (a.expectedRevision !== edl.revision) {
      throw Object.assign(fault('EDL revision conflict', 409, 'revision_conflict'), { actualRevision: edl.revision });
    }
    if (a.action === 'version') {
      const label = typeof a.label === 'string' && a.label.trim();
      if (!label) throw fault('Expected a version label');
      const version = editVersion(p, edl.revision, label, meta.createdAt);
      store.patch(p.id, { versions: [...p.versions, version] }, p.revision, edl.revision);
      return version;
    }
    if (a.action === 'restore') {
      if ((a.versionId === undefined) === (a.revision === undefined)) throw fault('Supply either revision or versionId');
      const revision = a.versionId === undefined ? a.revision : versionRevision(p, a.versionId);
      const target = store.readEdlRevision(p.id, revision);
      if (!target) throw fault('Unknown edit revision ' + revision, 404, 'VERSION_NOT_FOUND');
      const grid = editGrid(p, target);
      return commit(restoreEdl(edl, target, p, grid, a.expectedRevision, meta), grid);
    }
    const grid = editGrid(p, edl);
    if (a.action === 'shot') return commit(patchShot(edl, a.shotId, a.patch, p, grid, a.expectedRevision, meta), grid);
    if (a.action === 'patch') return commit(patchEdl(edl, a.patch, p, grid, a.expectedRevision, meta), grid);
    throw fault('Unknown edit action');
  }
  async function command(tool, a, binding, signal) {
    const op = tool + '.' + a.action;
    if (op === 'project.create') {
      if (a.mode === 'auto' && !(binding?.humanOwner ?? binding?.owner)) throw fault('The owner selects auto mode at creation or at the storyboard gate', 403, 'OWNER_REQUIRED');
      const settings = { mapVersion: map.mapVersion, surfaces: { image: map.fallbackOrder.image, video: map.fallbackOrder.video },
        gateSource: binding?.dispatched ? 'owner' : a.gateSource ?? 'any'
      };
      for (const key of ['mode','aspect','targetSeconds']) if (a[key] != null) settings[key] = a[key];
      const result = store.create({ title: a.title, brief: a.brief, projectPath: a.projectPath, settings });
      if (binding?.assistantSessionId) cache(result.project, 'assistant-session.json', { id: binding.assistantSessionId });
      return result;
    }
    if (op === 'project.list') return { projects: store.list().map(({ id, title, revision, home }) => ({ id, title, revision, home })) };
    if (op === 'project.job_cancel') return jobView(await jobs.cancel(a.jobId));
    if (op === 'project.job_resume') {
      const job = jobs.get(a.jobId);
      if (!['done', 'running', 'queued'].includes(job.state)) {
        const p = store.get(job.projectId);
        if (job.surface && !job.generation) requireJobGates(p, job.kind);
        if (job.kind === 'render-final') requireRenderGate(p, store.readEdl(p.id));
      }
      return ticket(await jobs.resume(a.jobId, binding));
    }
    if (op === 'project.job' && a.jobId) return jobView(await jobs.poll(a.jobId, { ...a, signal }));
    if (tool === 'surface' && a.action !== 'choose') {
      const ids = a.surface && a.surface !== 'all' ? [a.surface] : Object.keys(registry);
      for (const id of ids) if (!Object.hasOwn(registry, id)) throw fault('Unknown surface', 404);
      if (a.action === 'list') return { surfaces: ids.map(id => ({ id, kind: registry[id].kind, capabilities: registry[id].capabilities })) };
      if (a.action === 'map') return { mapVersion: map.mapVersion, surfaces: Object.fromEntries(ids.map(id => [id, map.surfaces[id]])), overridePaths };
      const results = {};
      for (const id of ids) {
        try { results[id] = await inspect(id, binding, a.action === 'quota', signal); }
        catch (err) { if (!err.surface) throw err; results[id] = { ok: false, error: err }; }
      }
      return { surfaces: results, untrustedPageFields: ['resetText', 'pageText', 'account.plan'] };
    }
    if (op === 'edit.show') return { edl: store.readEdl(a.projectId, a.expectedRevision) };
    if (op === 'edit.history') return store.history(a.projectId, a.expectedRevision);
    const p = store.get(a.projectId);
    if (a.expectedRevision !== undefined && !['edit.patch', 'edit.shot', 'edit.restore', 'edit.version'].includes(op) && a.expectedRevision !== p.revision) {
      throw Object.assign(fault('Project revision changed', 409, 'revision_conflict'), { actualRevision: p.revision });
    }
    const apply = change => patch(p, change, a.expectedRevision);
    if (op === 'project.job') {
      const result = await jobs.poll(p.id, { ...a, signal, project: true });
      return { jobs: result.jobs.map(jobView), since: result.since };
    }
    if (op === 'project.get') return p;
    if (op === 'project.ledger') return { lines: store.ledger(p.id), untrustedPageFields: ['resetText', 'pageText'] };
    if (op === 'project.update') {
      if (!Number.isInteger(a.expectedRevision)) throw fault('expectedRevision is required');
      const change = only(a.patch, ['title','brief','settings']);
      if (change.settings !== undefined) {
        only(change.settings, ['targetSeconds','aspect']);
        if (change.settings.targetSeconds != null && !(change.settings.targetSeconds > 0 && change.settings.targetSeconds <= 120)) throw fault('Target must be within 120 seconds');
      }
      return apply({ ...change, ...(change.brief || change.settings ? { plan: null, gates: [] } : {}) });
    }
    if (op === 'project.archive') {
      if (jobs.list(p.id).some(j => ['queued','running'].includes(j.state))) throw fault('Wait for active jobs before archiving', 409);
      store.archive(p.id);
      return { projectId: p.id, archived: true };
    }
    if (op === 'surface.choose') {
      if (!['image','video'].includes(a.stage) || !Array.isArray(a.order) || !a.order.every(id => Object.hasOwn(registry,id) && registry[id].capabilities[a.stage])) throw fault('Expected a surface order for the stage');
      return apply({ settings: { surfaces: { [a.stage]: a.order } }, plan: null, gates: [] });
    }
    if (op === 'storyboard.set') {
      const brief = {}, styleBible = {};
      for (const key of ['concept','whyItWorks']) if (a[key] != null) brief[key] = a[key];
      if (a.styleText != null) styleBible.styleText = a.styleText;
      if (a.references) styleBible.references = a.references.map(ref => ({
        ...p.styleBible.references.find(previous => previous.id === ref.id), ...ref,
      }));
      const scenes = a.scenes?.map(s => {
        const previous = p.scenes.find(old => old.id === s.id);
        return { kind: 'other', title: '', references: [], candidates: [], coverage: [], framePrompt: '', motionPrompt: null, hero: false,
          ...previous, ...s, ...(s.coverage && { coverage: s.coverage.map(c => ({ ...previous?.coverage.find(old => old.id === c.id), ...c })) }) };
      });
      if (scenes && new Set(scenes.map(s => s.id)).size !== scenes.length) throw fault('Scene IDs must be unique');
      return apply({ brief, styleBible, ...(scenes && { scenes }), plan: null, gates: [] });
    }
    if (op === 'storyboard.show') return { brief: p.brief, scenes: p.scenes, styleBible: p.styleBible, plan: p.plan, revision: p.revision };
    if (op === 'storyboard.plan' || op === 'storyboard.replan') return plan(p, binding, signal);

    if (tool === 'frames' || tool === 'clips') {
      const kind = tool === 'frames' ? 'image' : 'video';
      if (a.action === 'list') {
        const assets = Object.entries(p.assets).filter(([, asset]) => asset.kind === kind)
          .map(([assetId, asset]) => ({ assetId, file: asset.file, bytes: asset.bytes }));
        return tool === 'clips' ? { clips: p.clips, assets } : { scenes: p.scenes, styleBible: p.styleBible, assets };
      }
      targetOf(p, a, kind);
      if (['generate','regenerate'].includes(a.action)) return ticket(jobs.enqueue(p.id, nextGeneration(p, kind, a), binding));
      if (a.action === 'pick') {
        const selected = apply(attach(p, kind, a, a.assetId, true));
        await gates.present(p.id, tool, binding);
        return store.get(selected.id);
      }
      if (a.action === 'import') {
        const { project, assetId } = await store.importAsset(p.id, { path: a.path, kind, expectedRevision: a.expectedRevision });
        const updated = patch(project, attach(project, kind, a, assetId, false));
        await gates.present(updated.id, tool, binding);
        return { assetId, revision: store.get(updated.id).revision };
      }
    }
    if (op === 'audio.import' || op === 'audio.narration') {
      const { project, assetId } = await store.importAsset(p.id, { path: a.path, kind: 'audio', expectedRevision: a.expectedRevision });
      return { assetId, audio: patch(project, { audio: op === 'audio.import' ? { musicAssetId: assetId, beatMap: null, bpm: null, gridOffset: 0 } : { narrationAssetId: assetId }, gates: refreshGates(project, 3) }).audio };
    }
    if (op === 'audio.show') return p.audio;
    if (op === 'audio.set_grid') return saveBeatMap(p, fixedGrid(a.bpm, a.offset ?? 0, p.settings.targetSeconds)).audio;
    if (op === 'audio.analyze' || op === 'segments.analyze' || op === 'review.sheet' || op === 'review.filmstrip') {
      if (op === 'audio.analyze' && !p.audio.musicAssetId) throw fault('Import the music track first');
      if (op === 'segments.analyze' || op === 'review.filmstrip') find(p.clips, a.clipId, 'clip');
      const kind = op === 'audio.analyze' ? 'audio-analyze' : op === 'segments.analyze' ? 'segments-analyze' : 'sheet';
      return ticket(jobs.enqueue(p.id, { kind, input: { clipId: a.clipId, rows: a.rows, beats: a.beats } }, binding));
    }
    if (op === 'segments.list') return a.clipId ? find(p.clips, a.clipId, 'clip').segments : p.clips.map(({ id, segments }) => ({ clipId: id, segments }));
    if (op === 'segments.set') return (await segmentsFor(p, find(p.clips, a.clipId, 'clip'), a.segments, binding)).clips;
    if (tool === 'edit') return editCommand(p, a, binding);
    if (op === 'render.list') {
      const folder = store.folder(p.id);
      return { renders: p.renders.map(render => withMediaPath(folder, render)) };
    }
    if (op === 'render.proxy' || op === 'render.final') {
      return renderTicket(p, a.action, a.size ?? '1080p', binding);
    }
    if (op === 'review.score') {
      if (!a.reason?.trim() || !a.scores || !['style', 'continuity', 'brief'].every(k => Number.isFinite(a.scores[k])) ||
        typeof a.pick !== 'boolean') throw fault('Provide three scores, a reason and a pick', 400, 'INVALID_GATE_ANSWER');
      const stage = ['frames', 'clips', 'cut'].find(id => gateRows(p, currentGate(p, id) ?? openGate(id, now()))
        .some(r => r.id === a.subject && r.candidates.some(c => c.id === a.candidate)));
      if (!stage) throw fault('Unknown review row or candidate', 400, 'INVALID_GATE_ANSWER');
      const review = { by: 'model', at: now(), subject: a.subject, candidate: a.candidate, scores: a.scores, reason: a.reason, pick: a.pick, ...(a.model && { model: a.model }) };
      apply({ reviews: [...p.reviews, review] });
      await gates.present(p.id, stage, binding);
      return { review, revision: store.get(p.id).revision };
    }
    if (op === 'review.gate_status') return gates.get(p.id, a.gate);
    if (op === 'review.gate_open') return gates.present(p.id, a.gate, binding, { explicit: true, expectedRevision: a.expectedRevision });
    if (op === 'review.gate_answer') {
      const { action, projectId, gate, sessionId, tabId, source, ...decision } = a;
      if (source !== undefined && source !== 'agent-relayed') throw fault('Invalid decision source', 403, 'OWNER_REQUIRED');
      return gates.record(p.id, gate, decision, 'agent-relayed', binding);
    }
    throw fault('Unknown Video Studio action');
  }
  function file(projectId, collection, id) {
    const projectDir = store.folder(projectId);
    let path;
    if (collection === 'assets') path = store.assetPath(projectId, id);
    else if (collection === 'renders') {
      const file = renderFile(find(store.get(projectId).renders, id, 'render'));
      if (!file) throw fault('Invalid render file', 403);
      path = internalFile(projectDir, file);
    } else if (collection === 'sheets' && sheetFile(id)) path = internalFile(projectDir, sheetFile(id));
    else throw fault('Unknown media file', 404);
    return { path, root: projectDir };
  }
  function answerGate(projectId, id, decision, source, binding = { owner: true }) {
    if (!['owner-page', 'whatsapp', 'agent-relayed'].includes(source)) throw fault('Invalid decision source', 403, 'OWNER_REQUIRED');
    return gates.record(projectId, id, decision, source, binding);
  }
  return { command, file, answerGate, stop: jobs.stop, capabilities: () => ({ mapVersion: map.mapVersion, surfaces: Object.keys(registry), gates: gateOrder, maxWaitSeconds: 40 }) };
}
