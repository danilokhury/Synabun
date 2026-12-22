import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
  DEFAULT_SETTINGS, DEFAULT_BUDGET, DEFAULT_MAX_FIX_ATTEMPTS_PER_SHOT, PROJECT_SCHEMA, PROJECT_SCHEMA_VERSION,
  type SurfaceMap, type VideoProject, type VideoProjectV1, type VideoProjectV2,
} from '../contracts.js';
import { parseAspect, sameSize, sizeMatchesAspect, sizesForAspect } from './aspect.js';
import { isObject, overlay, readStudioJson, validateManifest } from './schema.js';

const map = readStudioJson('../surfaces/surface-map.json') as SurfaceMap;

function checked(input: unknown): VideoProject {
  validateManifest(input);
  const project = input as VideoProject;
  if (!parseAspect(project.settings.aspect)) {
    throw Object.assign(new Error('Invalid manifest field project.settings.aspect'), { status: 400 });
  }
  if (project.settings.shotSeconds.min > project.settings.shotSeconds.max) throw new Error('Invalid shot duration range');
  if (project.schemaVersion === 2) {
    const ids = new Set<string>();
    for (const version of project.versions) {
      if (ids.has(version.id)) throw new Error('Duplicate edit version ' + version.id);
      ids.add(version.id);
      if (version.renderId && !project.renders.some(r => r.id === version.renderId && r.edlRevision === version.edlRevision)) {
        throw new Error('Render does not match edit version ' + version.id);
      }
    }
  }
  for (const [id, asset] of Object.entries(project.assets)) {
    if (!asset.file.startsWith('assets/' + id + '.')) throw new Error('Asset file must match its id');
  }
  if (project.settings.aspect !== DEFAULT_SETTINGS.aspect) {
    const expected = sizesForAspect(project.settings.aspect);
    if (sameSize(project.settings.final, DEFAULT_SETTINGS.final)) project.settings.final = expected.final;
    if (sameSize(project.settings.proxy, DEFAULT_SETTINGS.proxy)) project.settings.proxy = expected.proxy;
  }
  project.settings.gateSource ??= 'any';
  for (const ref of project.styleBible.references) ref.candidates ??= ref.assetId ? [ref.assetId] : [];
  for (const clip of project.clips) {
    if (clip.assetId && clip.segments.length) {
      clip.segmentsByAttempt ??= {};
      clip.segmentsByAttempt[clip.assetId] ??= structuredClone(clip.segments);
    }
  }
  return project;
}

// The unversioned creation form and version 0 have a text brief and may omit settings and empty collections.
// A versioned manifest is validated as stored, so damaged records cannot silently become new projects.
function migrateDraft(input: Record<string, unknown>, now: string) {
  const { image, video } = map.fallbackOrder;
  const aspect = isObject(input.settings) && typeof input.settings.aspect === 'string'
    ? input.settings.aspect
    : DEFAULT_SETTINGS.aspect;
  const sizes = parseAspect(aspect)
    ? sizesForAspect(aspect)
    : { final: DEFAULT_SETTINGS.final, proxy: DEFAULT_SETTINGS.proxy };
  return overlay({
    schema: PROJECT_SCHEMA, schemaVersion: 1, revision: 0, title: '',
    createdAt: now, updatedAt: input.createdAt ?? now, home: { kind: 'data-home' }, brief: { text: '' },
    settings: {
      ...DEFAULT_SETTINGS,
      final: sizes.final,
      proxy: sizes.proxy,
      budget: DEFAULT_BUDGET,
      surfaces: { image, video },
      mapVersion: map.mapVersion,
    },
    styleBible: { styleText: '', references: [] }, scenes: [], clips: [], shots: [], assets: {},
    audio: { clipAudio: 'mute' }, overlays: [], reviews: [], gates: [], renders: [],
  }, { ...input, schemaVersion: 1, ...(typeof input.brief === 'string' ? { brief: { text: input.brief } } : {}) });
}

function upgrade(project: VideoProjectV1): VideoProjectV2 {
  const { styleBible: { styleGuide: guide, ...styleBible }, settings } = project;
  return {
    ...project, schemaVersion: PROJECT_SCHEMA_VERSION,
    overlays: project.overlays.map(o => ({ ...o, kind: 'text' })),
    repairs: [], fixes: [], versions: [],
    settings: { ...settings, budget: { ...settings.budget, maxFixAttemptsPerShot: DEFAULT_MAX_FIX_ATTEMPTS_PER_SHOT } },
    styleBible: {
      ...styleBible,
      ...(guide ? { styleGuide: {
        ...guide, revision: guide.revision ?? 0, colors: guide.colors ?? {}, takenAt: project.updatedAt,
        theme: 'dark', fonts: {}, logos: [],
      } } : guide === null ? { styleGuide: null } : {}),
    },
  };
}

/** The legacy store must opt in to v2 only when it can also migrate the edit history. */
export function normalizeProject(input: unknown, now: string | undefined, version: 2): VideoProjectV2;
export function normalizeProject(input: unknown, now?: string, version?: 1): VideoProjectV1;
export function normalizeProject(input: unknown, now = new Date().toISOString(), version: 1 | 2 = 1): VideoProject {
  if (!isObject(input)) throw new Error('Expected a project object');
  switch (input.schemaVersion) {
    case undefined:
    case 0:
    case 1: {
      const legacy = checked(structuredClone(input.schemaVersion === 1 ? input : migrateDraft(input, now)));
      if (legacy.schemaVersion === 1 && version === 2) return checked(upgrade(legacy));
      return legacy;
    }
    case PROJECT_SCHEMA_VERSION:
      if (version === 2) return checked(structuredClone(input));
  }
  throw new Error('Unsupported project schemaVersion ' + String(input.schemaVersion));
}

export function requireRevision(actual: number, expected: number): void {
  if (actual !== expected) throw Object.assign(new Error('Project revision changed'), {
    status: 409, code: 'revision_conflict', expectedRevision: expected, actualRevision: actual,
  });
}

export function applyPatch(project: VideoProject, patch: unknown, expectedRevision: number, now = new Date().toISOString()): VideoProject {
  requireRevision(project.revision, expectedRevision);
  if (!isObject(patch)) throw new Error('Expected a patch object');
  for (const key of ['schema', 'schemaVersion', 'revision', 'id', 'createdAt', 'updatedAt', 'home']) {
    if (Object.hasOwn(patch, key)) throw new Error('Read-only manifest field ' + key);
  }
  let effectivePatch: Record<string, unknown> = patch;
  if (isObject(patch.settings) && typeof patch.settings.aspect === 'string' && parseAspect(patch.settings.aspect)) {
    const aspect = patch.settings.aspect;
    const sizes = sizesForAspect(aspect);
    effectivePatch = {
      ...patch,
      settings: {
        ...(!Object.hasOwn(patch.settings, 'final') && !sizeMatchesAspect(project.settings.final, aspect) ? { final: sizes.final } : {}),
        ...(!Object.hasOwn(patch.settings, 'proxy') && !sizeMatchesAspect(project.settings.proxy, aspect) ? { proxy: sizes.proxy } : {}),
        ...patch.settings,
      },
    };
  }
  const result = checked(overlay(structuredClone(project), { ...effectivePatch, revision: project.revision + 1, updatedAt: now }));
  for (const [id, asset] of Object.entries(project.assets)) {
    if (!isDeepStrictEqual(asset, result.assets[id as keyof typeof project.assets])) throw new Error('Original asset is immutable: ' + id);
  }
  return result;
}

export interface JobKeyInput {
  surface: string; prompt: string; referenceHashes: readonly string[]; aspect: string; model?: string | null; attempt: number;
  seconds?: number; count?: number; audio?: boolean;
}

export function jobKey(req: JobKeyInput): string {
  return createHash('sha256').update(JSON.stringify([
    req.surface, req.prompt, req.referenceHashes, req.aspect, req.model ?? null, req.attempt,
    req.seconds ?? null, req.count ?? null, req.audio ?? null,
  ])).digest('hex');
}
