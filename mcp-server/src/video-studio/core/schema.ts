// Only the JSON Schema vocabulary used by the shipped project schema.
import { readFileSync } from 'node:fs';

export function readStudioJson(relative: string): unknown {
  try {
    return JSON.parse(readFileSync(new URL(relative, import.meta.url), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return JSON.parse(readFileSync(new URL('../../../src/video-studio/core/' + relative, import.meta.url), 'utf8'));
  }
}

type Rule = {
  $ref?: string; type?: string | string[]; const?: unknown; enum?: unknown[];
  oneOf?: Rule[]; anyOf?: Rule[]; minimum?: number; maximum?: number; exclusiveMinimum?: number;
  minLength?: number; pattern?: string; items?: Rule | false; uniqueItems?: boolean; propertyNames?: Rule;
  properties?: Record<string, Rule>; additionalProperties?: boolean | Rule; required?: string[];
};

const schema = readStudioJson('./project.schema.json') as Rule & { $defs: Record<string, Rule> };

// Keep the legacy reader strict without copying the entire manifest schema.
// Remove the v2 fields from both the allowed and required sets before validating v1.
function legacySchema() {
  const v1 = structuredClone(schema);
  function omit(rule: Rule, ...names: string[]) {
    for (const name of names) delete rule.properties![name];
    rule.required = rule.required?.filter(name => !names.includes(name));
  }
  v1.properties!.schemaVersion = { const: 1 };
  omit(v1, 'versions', 'editRevision', 'repairs', 'fixes');
  const defs = v1.$defs;
  omit(defs.budget, 'maxFixAttemptsPerShot');
  omit(defs.overlay, 'kind');
  omit(defs.shotSource.oneOf![0], 'assetId');
  const guide = defs.styleBible.properties!.styleGuide.oneOf![1];
  omit(guide, 'fonts', 'logos', 'theme', 'takenAt');
  guide.required = ['projectPath'];
  defs.studioCode.enum = ['BUDGET_DOES_NOT_FIT', 'GATE_OPEN', 'FFMPEG_MISSING', 'FFMPEG_LACKS', 'revision_conflict'];
  return v1;
}
const v1 = legacySchema();

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    [null, Object.prototype].includes(Object.getPrototypeOf(value));
}

function problem(rule: Rule, value: unknown, path: string, defs: Record<string, Rule>): string | undefined {
  if (rule.$ref) return problem(defs[rule.$ref.split('/').pop()!], value, path, defs);
  if (rule.oneOf && rule.oneOf.filter(r => !problem(r, value, path, defs)).length !== 1) return path;
  if (rule.anyOf && !rule.anyOf.some(r => !problem(r, value, path, defs))) return path;
  if (Object.hasOwn(rule, 'const') && rule.const !== value) return path;
  if (rule.enum && !rule.enum.includes(value)) return path;
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const types = Array.isArray(rule.type) ? rule.type : [rule.type];
  if (rule.type && !types.includes(type) && !(types.includes('integer') && Number.isInteger(value))) return path;
  if (typeof value === 'number' && (!Number.isFinite(value) || value < (rule.minimum ?? -Infinity) ||
    value > (rule.maximum ?? Infinity) || value <= (rule.exclusiveMinimum ?? -Infinity))) return path;
  if (typeof value === 'string' && (value.length < (rule.minLength ?? 0) || (rule.pattern && !new RegExp(rule.pattern).test(value)))) return path;
  if (Array.isArray(value)) {
    if (rule.items === false && value.length) return path;
    if (rule.uniqueItems && new Set(value.map(v => JSON.stringify(v))).size !== value.length) return path;
    if (rule.items) for (const [i, item] of value.entries()) {
      const error = problem(rule.items, item, path + '[' + i + ']', defs);
      if (error) return error;
    }
  }
  if (type === 'object') {
    if (!isObject(value)) return path;
    for (const key of rule.required ?? []) if (!Object.hasOwn(value, key)) return path + '.' + key;
    for (const [key, item] of Object.entries(value)) {
      const field = path + '.' + key;
      if (rule.propertyNames && problem(rule.propertyNames, key, field, defs)) return field;
      const child = rule.properties && Object.hasOwn(rule.properties, key) ? rule.properties[key] : rule.additionalProperties;
      if (child === false) return field;
      if (typeof child === 'object') {
        const error = problem(child, item, field, defs);
        if (error) return error;
      }
    }
  }
}

export function validateManifest(value: unknown): void {
  const root = isObject(value) && value.schemaVersion === 1 ? v1 : schema;
  const invalid = problem(root, value, 'project', root.$defs);
  if (invalid) throw Object.assign(new Error('Invalid manifest field ' + invalid), { status: 400 });
}

// Objects merge recursively, arrays replace, and null clears a nullable contract field.
export function overlay(original: unknown, change: unknown): unknown {
  if (!isObject(change)) return structuredClone(change);
  const result = isObject(original) ? { ...original } : {};
  for (const [key, value] of Object.entries(change)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('Invalid patch key');
    result[key] = overlay(result[key], value);
  }
  return result;
}

