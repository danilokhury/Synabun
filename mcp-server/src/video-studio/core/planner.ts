import {
  DEFAULT_BUDGET, PLANNER_DEFAULTS as D, type CostSource, type PlannerInput, type PlannerOutput,
  type Quota, type SkippedSurface, type Stage, type SurfaceCode, type SurfaceCost, type SurfaceMapEntry,
} from '../contracts.js';
import { grid, shotLayout } from './shot-grid.js';

type Surface = { id: string; entry: SurfaceMapEntry; quota: Quota; left: number };
export type StudioPlan = Omit<PlannerOutput, 'shots'> & {
  shots: ReturnType<typeof shotLayout>['shots'];
  clipAttemptsBeforeBudget: number; weeklyClipPoints: number | null;
  calibration: { surface: string; serialImages: number; readBeforeAndAfter: true; replan: true } | null;
  initialImages: number; attemptsThisWindow: number | null; resetText: string | null;
};

function meterLeft(quota: Quota, id?: string) {
  const w = id ? quota.windows.find(w => w.id === id) : quota.windows[0];
  return w?.remaining ?? (quota.unit === 'percent' && w?.used !== undefined ? 100 - w.used : NaN);
}

// SurfaceError.detail can contain page text. The planner only needs the classified reason.
const probeReason: Record<SurfaceCode, string> = {
  NOT_SIGNED_IN: 'Account is signed out',
  QUOTA_EXHAUSTED: 'Quota exhausted',
  UI_CHANGED: 'Required page control unavailable',
  GENERATION_BLOCKED: 'Generation blocked by the surface',
  DOWNLOAD_FAILED: 'Original download unavailable',
  ONBOARDING_REQUIRED: 'Owner onboarding required',
  NEEDS_TRUSTED_INPUT: 'Trusted input required',
  NOT_AVAILABLE: 'Feature unavailable on this surface',
  NOT_IMPLEMENTED: 'Adapter unavailable',
};
function candidates(input: PlannerInput, stage: Stage, skipped: SkippedSurface[]) {
  const options: Surface[] = [];
  for (const id of input.settings.surfaces[stage]) {
    const probe = input.probes[id], entry = input.surfaces[id], quota = input.quotas[id];
    let cause: Pick<SkippedSurface, 'code' | 'reason'> | undefined;
    if (probe?.ok === false) cause = { code: probe.error.code, reason: probeReason[probe.error.code] };
    else if (!probe || !entry?.capabilities[stage] || (stage === 'video' && !entry.capabilities.firstFrame) ||
      !entry.capabilities.aspects.includes(input.settings.aspect)) cause = { code: 'NOT_AVAILABLE', reason: 'Stage, aspect or probe unavailable' };
    else if (!quota || quota.unit === 'unknown') cause = { code: 'UI_CHANGED', reason: 'Quota reading unavailable' };
    else {
      const left = meterLeft(quota, quota.unit === 'percent' ? 'current' : undefined);
      if (!Number.isFinite(left)) cause = { code: 'UI_CHANGED', reason: 'Remaining quota unavailable' };
      else if (left <= 0 || (quota.unit === 'percent' && meterLeft(quota, 'weekly') <= 0)) cause = { code: 'QUOTA_EXHAUSTED', reason: 'Quota exhausted' };
      else options.push({ id, entry, quota, left });
    }
    if (cause) skipped.push({ surface: id, stage, ...cause });
  }
  return options;
}

type Measured = { imagePointsOfCurrentWindow?: { upperBound?: number }; clipPointsOfCurrentWindow?: number; clipPointsOfWeekly?: number };
const measured = (surface: Surface | null) => (surface?.entry.quota?.measured ?? {}) as Measured;

function price(s: Surface | null, kind: Stage, seconds: number) {
  if (!s) return { each: 0, source: 'unknown' as CostSource };
  const live = s.quota.unitCost;
  const livePrice = kind === 'image' ? live?.image : (live?.clip ?? (live?.perSecond !== undefined ? live.perSecond * seconds : undefined));
  if (livePrice !== undefined && Number.isFinite(livePrice) && livePrice >= 0) return { each: livePrice, source: live!.source };
  if (s.quota.unit === 'count') return { each: 1, source: 'documented' as const };
  const measures = measured(s);
  if (kind === 'image') return { each: measures.imagePointsOfCurrentWindow?.upperBound, source: 'unknown' as const };
  if (s.quota.unit === 'percent') return { each: measures.clipPointsOfCurrentWindow, source: 'measured' as const };
  const models = s.entry.models;
  const model = models?.preferred?.map(label => models.options?.find(m => m.label === label && m.firstFrame === true)).find(Boolean);
  const credits = model?.credits;
  return { each: credits?.perClip ?? (credits?.perSecond720p !== undefined ? credits.perSecond720p * seconds : undefined), source: 'documented' as const };
}

// Submissions cannot straddle a reset. Pack whole images first, then whole clip attempts on the shared meter.
function pack(count: number, each: number, first: number, fresh: number) {
  if (!count || each === 0) return { resets: 0, left: first };
  const here = Math.max(0, Math.floor(first / each));
  if (here >= count) return { resets: 0, left: first - each * count };
  const perWindow = Math.floor(fresh / each);
  if (!perWindow) return { resets: Infinity, left: 0 };
  const resets = Math.ceil((count - here) / perWindow);
  return { resets, left: fresh - (count - here - (resets - 1) * perWindow) * each };
}

function fit(input: PlannerInput, timing: ReturnType<typeof grid>, image: Surface | null, video: Surface | null, computedAt: string): StudioPlan {
  const budget = { ...DEFAULT_BUDGET, ...input.settings.budget };
  const { maxPercentOfWindow: fresh } = budget;
  const imagePercent = image?.quota.unit === 'percent', videoPercent = video?.quota.unit === 'percent';
  const clipSeconds = Math.max(0, ...(video?.entry.capabilities.clipSeconds ?? []));
  const imagePrice = price(image, 'image', 0), clipPrice = price(video, 'video', clipSeconds);
  const percentBalances = [image, video].filter(s => s?.quota.unit === 'percent').map(s => s!.left);
  const first = Math.min(fresh, ...percentBalances);
  const attemptsThisWindow = videoPercent && clipPrice.each ? Math.max(0, Math.floor((first - D.percentReserve) / clipPrice.each)) : null;
  // Reserve an image window when both stages share the percent meter. Additional
  // owner-approved windows can support more heroes than the four in the default plan.
  const clipWindows = Math.max(1, budget.maxWindows - (imagePercent ? 1 : 0));
  let initialHeroes = video ? input.scenes.length : 0;
  if (videoPercent && clipPrice.each) {
    const attemptsPerWindow = Math.floor((fresh - D.percentReserve) / clipPrice.each);
    const heroesInBudget = Math.floor(attemptsPerWindow * clipWindows / D.expectedAttemptsPerHero);
    initialHeroes = Math.min(initialHeroes, Math.max(D.minHeroes, heroesInBudget));
  }
  const priority = (s: PlannerInput['scenes'][number]) => Number(s.hero) * 2 + Number(s.kind === 'action' || s.kind === 'reveal');
  const ranked = [...input.scenes].sort((a, b) => priority(b) - priority(a));
  const perPrompt = Math.max(1, ...(image?.entry.capabilities.perPrompt ?? []));
  const frameCandidates = Math.max(D.frameCandidates, Math.min(perPrompt, 4));
  const refCandidates = Math.max(D.refCandidates, Math.min(perPrompt, 4));

  function estimate(heroCount: number, compact: boolean) {
    const heroes = ranked.slice(0, heroCount).map(s => s.id);
    const layout = shotLayout(input, timing, heroes, clipSeconds);
    const counts = {
      referenceImages: input.styleReferences.filter(r => r.role !== 'style').length * refCandidates,
      sceneFrames: frameCandidates + (input.scenes.length - 1) * (compact ? 1 : frameCandidates),
      coverageStills: compact ? layout.coverage : Math.ceil(layout.coverage * (perPrompt >= 2 ? 2 : D.coverageMargin)),
      clipAttemptsExpected: Math.min(Math.ceil(heroCount * D.expectedAttemptsPerHero), heroCount * budget.maxAttemptsPerClip),
      clipAttemptsCap: heroCount * budget.maxAttemptsPerClip,
    };
    const images = counts.referenceImages + counts.sceneFrames + counts.coverageStills;
    const attempts = counts.clipAttemptsExpected, imageSpend = images * (imagePrice.each ?? Infinity);
    const clipSpend = attempts ? attempts * (clipPrice.each ?? Infinity) : 0;
    const imageCredits = image?.quota.unit === 'credits' ? imageSpend : 0;
    const spendCredits = imageCredits + (video?.quota.unit === 'credits' ? clipSpend : 0);
    const creditsLeft = Math.min(budget.maxCredits, ...[image, video].filter(s => s?.quota.unit === 'credits').map(s => s!.left));
    if (video?.quota.unit === 'credits' && clipPrice.each) {
      const affordableAttempts = Math.max(0, Math.floor((creditsLeft - imageCredits) / clipPrice.each));
      counts.clipAttemptsCap = Math.min(counts.clipAttemptsCap, affordableAttempts);
    }
    let valid = !!image && Number.isFinite(imageSpend) && Number.isFinite(clipSpend) && spendCredits <= creditsLeft;
    if (image?.quota.unit === 'count' && imageSpend > image.left) valid = false;
    if (video?.quota.unit === 'count' && clipSpend > video.left) valid = false;
    if (videoPercent && attempts * (measured(video).clipPointsOfWeekly ?? 0) > meterLeft(video!.quota, 'weekly')) valid = false;
    // Unknown image points are an upper bound. If the images could fit a fresh window and three tests fit
    // the live meter, offer that conditional schedule; the service must measure and replan after those tests.
    const calibrate = imagePercent && imagePrice.source === 'unknown' && imageSpend <= fresh && imageSpend > first &&
      3 * (imagePrice.each ?? Infinity) <= first;
    const imagePack = pack(imagePercent ? images : 0, imagePrice.each ?? Infinity, calibrate ? imageSpend : first, fresh);
    const clips = pack(videoPercent ? attempts : 0, clipPrice.each ?? Infinity,
      Math.max(0, imagePack.left - D.percentReserve), Math.max(0, fresh - D.percentReserve));
    const windows = 1 + imagePack.resets + clips.resets;
    return { heroes, layout, counts, images, valid, windows, creditsLeft, imageSpend, clipSpend };
  }

  let estimateNow = estimate(initialHeroes, false);
  const initialImages = estimateNow.images;
  const gaveUp: PlannerOutput['summary']['gaveUp'] = [];
  const allowed = imagePercent || videoPercent ? budget.maxWindows : 1;
  const fits = (e: typeof estimateNow, n: number) => e.valid && e.windows <= n;
  if (!fits(estimateNow, Math.min(1, allowed))) {
    estimateNow = estimate(initialHeroes, true);
    gaveUp.push({ step: 'fewer-frame-candidates', detail: initialImages + ' → ' + estimateNow.images + ' images with one candidate after the anchor and no coverage margin.' });
    // Try a single sitting first. Keep the most heroes that fit the permitted schedule if splitting is unavoidable.
    let best = estimateNow;
    for (let heroCount = initialHeroes - 1; heroCount >= D.minHeroes && !fits(best, Math.min(1, allowed)); heroCount--) {
      const trial = estimate(heroCount, true);
      if (fits(trial, Math.min(1, allowed)) || !fits(best, allowed)) best = trial;
    }
    if (best.heroes.length < initialHeroes) gaveUp.push({ step: 'fewer-heroes', detail: initialHeroes + ' → ' + best.heroes.length + ' hero clips.' });
    estimateNow = best;
  }
  if (estimateNow.windows > 1 && allowed > 1) gaveUp.push({ step: 'more-windows', detail: 'Schedule images before clips. Resume after the quota reset.' });
  const success = fits(estimateNow, allowed);
  if (!success) gaveUp.push({ step: 'stop', detail: 'The available quota and project budget do not cover this plan.' });
  const windows = Number.isFinite(estimateNow.windows) ? estimateNow.windows : 0;
  const cost: Record<string, SurfaceCost> = {};
  function addCost(s: Surface | null, stage: Stage, expected: number, source: CostSource) {
    if (!s) return;
    const known = source !== 'unknown' && Number.isFinite(expected);
    cost[s.id] = {
      surface: s.id, unit: s.quota.unit, expected: known ? expected : null, source,
      ...(known ? {} : { upperBound: Number.isFinite(expected) ? expected : null }), left: s.left,
      ...(stage === 'image' ? { images: estimateNow.images } : { clipAttempts: estimateNow.counts.clipAttemptsExpected })
    };
  }
  addCost(image, 'image', estimateNow.imageSpend, imagePrice.source);
  addCost(video, 'video', estimateNow.clipSpend, clipPrice.source);
  const reset = (video?.quota.windows ?? []).find(w => w.id === 'current') ?? image?.quota.windows[0];
  return {
    totalBeats: timing.totalBeats, totalFrames: timing.totalFrames, beatSeconds: timing.beatSeconds,
    shots: estimateNow.layout.shots, heroSceneIds: estimateNow.heroes, surfaces: { image: image?.id ?? null, video: video?.id ?? null },
    counts: estimateNow.counts, initialImages,
    clipAttemptsBeforeBudget: estimateNow.heroes.length * budget.maxAttemptsPerClip,
    weeklyClipPoints: videoPercent && measured(video).clipPointsOfWeekly !== undefined ? estimateNow.counts.clipAttemptsExpected * measured(video).clipPointsOfWeekly! : null,
    attemptsThisWindow, resetText: reset?.resetText ?? null,
    calibration: image && imagePrice.source === 'unknown' ? { surface: image.id, serialImages: 3, readBeforeAndAfter: true, replan: true } : null,
    summary: {
      computedAt, shots: estimateNow.layout.shots.length, heroes: estimateNow.heroes.length, images: estimateNow.images,
      clipAttempts: estimateNow.counts.clipAttemptsExpected, windows, cost, skippedSurfaces: [], gaveUp, stillsOnly: !video
    },
    ...(!success ? {
      error: {
        code: 'BUDGET_DOES_NOT_FIT' as const, detail: gaveUp.at(-1)!.detail,
        numbers: { images: estimateNow.images, clipAttempts: estimateNow.counts.clipAttemptsExpected, creditsAvailable: estimateNow.creditsLeft, windowsAvailable: allowed, windowsRequired: windows }
      }
    } : {}),
  };
}

export function planProject(input: PlannerInput, computedAt = Object.values(input.quotas).flatMap(q => q ? [q.readAt] : []).sort().at(-1) ?? '1970-01-01T00:00:00.000Z'): StudioPlan {
  const timing = grid(input), skipped: SkippedSurface[] = [];
  const images = candidates(input, 'image', skipped), videos = candidates(input, 'video', skipped);
  let first: StudioPlan | undefined;
  for (const image of images.length ? images : [null]) {
    for (const video of videos.length ? videos : [null]) {
      const plan = fit(input, timing, image, video, computedAt);
      first ??= plan;
      if (plan.error) continue;
      for (const [stage, earlier, selected] of [['image', images, image], ['video', videos, video]] as const) {
        for (const other of earlier) {
          if (other === selected) break;
          skipped.push({ stage, surface: other.id, code: 'BUDGET_DOES_NOT_FIT', reason: 'Insufficient quota for the plan' });
        }
      }
      plan.summary.skippedSurfaces = skipped;
      return plan;
    }
  }
  first!.summary.skippedSurfaces = skipped;
  return first!;
}
