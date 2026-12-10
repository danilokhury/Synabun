import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataHome } from '../../../../lib/paths.js';
import type { LocaleText, MapTarget, SurfaceMap } from '../contracts.js';
import { validate } from './schema.js';

type Dict = Record<string, any>;
const object = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

function readShipped(name: string) {
  try {
    return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  return JSON.parse(readFileSync(new URL('../../../src/video-studio/surfaces/' + name, import.meta.url), 'utf8'));
}

function patch(base: unknown, changes: unknown): any {
  if (!object(changes)) return changes;
  const result = Object.assign(Object.create(null), object(base) ? base : {});
  for (const [key, value] of Object.entries(changes)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('Invalid map key: ' + key);
    if (value === null) delete result[key];
    else result[key] = patch(result[key], value);
  }
  return result;
}

// Inheritance preserves explicit nulls. Arrays replace the parent's array; guard lists accumulate.
function inherit(parent: any, child: any): any {
  if (!object(parent) || !object(child)) return child;
  const result = { ...parent, ...child };
  for (const key of Object.keys(child)) {
    if (['neverClick', 'ownerConsent', 'dismissible'].includes(key) && Array.isArray(parent[key])) {
      result[key] = [
        ...child[key],
        ...parent[key].filter((x: any) => !child[key].some((y: any) => JSON.stringify(x) === JSON.stringify(y))),
      ];
    } else if (object(parent[key]) && object(child[key])) result[key] = inherit(parent[key], child[key]);
  }
  return result;
}

export function at(root: unknown, path: string): any {
  return path.replace(/\[(\d+)\]/g, '.$1').split('.').reduce(
    (v: any, key) => v != null && Object.hasOwn(v, key) ? v[key] : undefined,
    root,
  );
}

function expand(map: SurfaceMap) {
  const resolve = (path: string, stack: string[]): any => {
    if (stack.includes(path)) throw Error('Cyclic surface inheritance: ' + [...stack, path].join(' -> '));
    const value = at(map.surfaces, path);
    if (!object(value)) throw Error('Missing inherited section: ' + path);
    let entry: Dict = { ...value };
    const next = [...stack, path];
    if (entry.inherits) entry = inherit(resolve(entry.inherits, next), entry);
    for (const [name, section] of Object.entries(value)) {
      if (object(section) && section.inherits) entry[name] = resolve(path + '.' + name, next);
    }
    delete entry.inherits;
    return entry;
  };
  return {
    ...map,
    surfaces: Object.fromEntries(Object.keys(map.surfaces).map((id) => [id, resolve(id, [])])),
  } as SurfaceMap;
}

const schema = readShipped('surface-map.schema.json');
export function validateMap(map: unknown): asserts map is SurfaceMap {
  const problems = validate(schema, map);
  if (problems.length) throw Error('Invalid surface map: ' + problems.join(', '));
}

export function loadSurfaceMapDetails(dataHome: string = getDataHome()) {
  const shipped = readShipped('surface-map.json');
  validateMap(shipped);
  const overridePaths: string[] = [];
  let changes: unknown = {};
  if (dataHome) {
    try {
      changes = JSON.parse(readFileSync(join(dataHome, 'data/video-studio/surface-map.override.json'), 'utf8'));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
  }
  function record(value: unknown, path: string) {
    if (object(value)) { for (const [k, v] of Object.entries(value)) record(v, path ? path + '.' + k : k); }
    else overridePaths.push(path);
  }
  record(changes, '');
  const merged = patch(shipped, changes);
  validateMap(merged);
  const map = expand(merged);
  for (const stage of ['image', 'video'] as const) {
    for (const id of map.fallbackOrder[stage]) {
      if (!map.surfaces[id]) throw Error('Unknown fallback surface: ' + id);
    }
  }
  // An override can add protections; a selector repair must never remove shipped purchase guards.
  const baseline = expand(shipped);
  for (const [id, entry] of Object.entries(map.surfaces)) {
    const original = baseline.surfaces[id];
    if (original) {
      entry.neverClick = [
        ...new Map([...(original.neverClick ?? []), ...(entry.neverClick ?? [])].map((x) => [JSON.stringify(x), x]))
          .values(),
      ];
      if (original.submit?.needsTrustedInput) entry.submit = { ...entry.submit, needsTrustedInput: true };
    }
  }
  return { map, overridePaths };
}
export const loadSurfaceMap = (dataHome?: string) => loadSurfaceMapDetails(dataHome).map;

export function variants(text: LocaleText | string | undefined, locale: string): string[] {
  if (!text) return [];
  if (typeof text === 'string') return [text];
  return [...new Set([text[locale], text[locale.split('-')[0]], text.any, ...Object.values(text)].filter(Boolean))];
}

export function resolveTarget(target: MapTarget, locale: string) {
  if (typeof target === 'string') return { selector: target, text: [], label: [], prefix: [] };
  return {
    selector: target.selector ?? 'button, a, [role="button"], [role^="menuitem"]',
    text: variants(target.text, locale),
    label: variants(target.label, locale),
    prefix: variants(target.labelStartsWith, locale),
  };
}
