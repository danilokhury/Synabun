import { createHash } from 'node:crypto';
import {
  type AdapterContext,
  type ImageRequest,
  isSurfaceError,
  type ProbeResult,
  type ProjectSettings,
  type Quota,
  type SkippedSurface,
  type Stage,
  type SurfaceAdapter,
  VIDEO_STUDIO_LIMITS as limits,
  type VideoRequest,
} from '../contracts.js';
import { agy } from './agy.js';
import { chatgptVideo } from './chatgpt-video.js';
import { declared } from './declared.js';
import { flowImage } from './flow-image.js';
import { flowVideo } from './flow-video.js';
import { geminiImage } from './gemini-image.js';
import { geminiVideo } from './gemini-video.js';
import { failure } from './kit.js';
import { loadSurfaceMap } from './map.js';
export { loadSurfaceMap, loadSurfaceMapDetails } from './map.js';

interface Pacing {
  minSeconds?: number;
  random?: () => number;
}
function paced(adapter: SurfaceAdapter, settings: Pacing): SurfaceAdapter {
  let previous = Promise.resolve(), next = 0, failures = 0;
  const refused = new Set<string>(), jobs = new Map<string, string>(), failed = new Set<string>();
  function failedOnce(id: string) {
    if (!failed.has(id)) {
      failures++;
      failed.add(id);
    }
  }
  function noteFailure(ctx: AdapterContext, id: string, error: unknown) {
    if (ctx.signal.aborted) return;
    if (isSurfaceError(error)) {
      if (!['GENERATION_BLOCKED', 'DOWNLOAD_FAILED', 'UI_CHANGED'].includes(error.code)) return;
      if (error.code === 'GENERATION_BLOCKED') {
        const hash = jobs.get(id);
        if (hash) refused.add(hash);
        jobs.delete(id);
      }
    }
    failedOnce(id);
  }
  async function submit(ctx: AdapterContext, req: ImageRequest | VideoRequest, send: () => Promise<ReturnTypeJob>) {
    let release!: () => void;
    const wait = previous;
    previous = new Promise<void>((r) => {
      release = r;
    });
    try {
      await wait;
      ctx.signal.throwIfAborted();
      const hash = createHash('sha256').update(req.prompt.trim()).digest('hex');
      if (refused.has(hash)) throw failure(adapter.id, 'GENERATION_BLOCKED', 'This prompt was already refused.');
      if (failures >= limits.failuresInARow) {
        throw failure(adapter.id, 'UI_CHANGED', 'The surface queue stopped after three consecutive failures.');
      }
      if (next > ctx.clock.now()) await ctx.clock.sleep(next - ctx.clock.now());
      ctx.signal.throwIfAborted();
      try {
        const job = await send();
        jobs.set(job.jobId, hash);
        return job;
      } catch (e) {
        noteFailure(ctx, req.jobId, e);
        throw e;
      } finally {
        const gap = Number.isFinite(settings.minSeconds) ? settings.minSeconds! : limits.pacingMinSeconds;
        next = ctx.clock.now() +
          1000 *
            (Math.max(limits.pacingMinSeconds, gap) + (settings.random ?? Math.random)() * limits.pacingJitterSeconds);
      }
    } finally {
      release();
    }
  }
  return {
    ...adapter,
    generateImage: (ctx, req) => submit(ctx, req, () => adapter.generateImage(ctx, req)),
    generateVideo: (ctx, req) => submit(ctx, req, () => adapter.generateVideo(ctx, req)),
    async status(ctx, job) {
      try {
        return await adapter.status(ctx, job);
      } catch (e) {
        noteFailure(ctx, job.jobId, e);
        throw e;
      }
    },
    async download(ctx, job, dir) {
      try {
        const files = await adapter.download(ctx, job, dir);
        failures = 0;
        failed.clear();
        jobs.delete(job.jobId);
        return files;
      } catch (e) {
        noteFailure(ctx, job.jobId, e);
        throw e;
      }
    },
  };
}
type ReturnTypeJob = Awaited<ReturnType<SurfaceAdapter['generateImage']>>;
export function adapters(map = loadSurfaceMap(), pacing: Pacing = {}): Record<string, SurfaceAdapter> {
  const entries = map.surfaces;
  const make: Record<string, () => SurfaceAdapter> = {
    'gemini-image': () => geminiImage(entries['gemini-image'], map.mapVersion),
    'gemini-video': () => geminiVideo(entries['gemini-video'], map.mapVersion),
    'flow-image': () => flowImage(entries['flow-image']),
    'flow-video': () => flowVideo(entries['flow-video']),
    'chatgpt-video': () => chatgptVideo(entries['chatgpt-video']),
    agy: () => agy(entries.agy),
  };
  return Object.fromEntries(
    Object.entries(entries).map(([id, e]) => [id, make[id] ? paced(make[id](), pacing) : declared(id, e)]),
  );
}

export function chooseSurface(
  stage: Stage,
  settings: Pick<ProjectSettings, 'surfaces' | 'budget'>,
  probes: Record<string, ProbeResult>,
  quotas: Record<string, Quota | null>,
  map = loadSurfaceMap(),
) {
  const skipped: SkippedSurface[] = [];
  for (const id of settings.surfaces?.[stage] ?? map.fallbackOrder[stage]) {
    const probe = probes[id], q = quotas[id];
    if (!probe?.ok) {
      const error = probe?.error;
      skipped.push({
        surface: id,
        stage,
        code: error?.code ?? 'NOT_AVAILABLE',
        reason: error?.detail ?? 'No successful probe.',
      });
      continue;
    }
    const cap = map.surfaces[id]?.capabilities;
    if (!cap?.[stage]) {
      skipped.push({ surface: id, stage, code: 'NOT_AVAILABLE' });
      continue;
    }
    const cost = (stage === 'image' ? q?.unitCost?.image : q?.unitCost?.clip) ??
      ((q?.unitCost?.perSecond ?? 0) * (cap.clipSeconds?.[0] ?? 0));
    const exhausted = q?.windows.some((w) =>
      w.remaining != null && (w.remaining <= 0 || w.remaining < cost) ||
      w.used != null && q.unit === 'percent' && (w.used >= 100 || w.used + cost > 100)
    );
    if (exhausted) {
      skipped.push({ surface: id, stage, code: 'QUOTA_EXHAUSTED' });
      continue;
    }
    if (
      q?.unit === 'credits' && cost > settings.budget.maxCredits ||
      q?.unit === 'percent' && cost > settings.budget.maxPercentOfWindow
    ) {
      skipped.push({ surface: id, stage, code: 'BUDGET_DOES_NOT_FIT' });
      continue;
    }
    return { surface: id, skipped };
  }
  return { surface: null, skipped };
}
