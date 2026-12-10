// Runtime subset used by the shipped surface-map schema. Step 0 checks its vocabulary.
type Schema = Record<string, unknown> | boolean;

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Validates an instance; returns its errors (empty when valid). */
export function validate(doc: Record<string, unknown>, instance: unknown): string[] {
  const defs = (doc.$defs ?? {}) as Record<string, Schema>;
  const check = (schema: Schema, value: unknown, at: string): string[] => {
    if (schema === true) return [];
    if (schema === false) return [`${at}: no value allowed`];
    const s = schema as Record<string, unknown>;
    const errors: string[] = [];
    if (typeof s.$ref === 'string') errors.push(...check(defs[s.$ref.slice(8)], value, at));
    if (s.type !== undefined) {
      const allowed = Array.isArray(s.type) ? s.type : [s.type];
      const actual = typeOf(value);
      if (!allowed.includes(actual) && !(actual === 'integer' && allowed.includes('number'))) {
        errors.push(`${at}: expected ${allowed.join('|')}, got ${actual}`);
      }
    }
    if (s.const !== undefined && !deepEqual(s.const, value)) errors.push(`${at}: not ${JSON.stringify(s.const)}`);
    if (Array.isArray(s.enum) && !s.enum.some((e) => deepEqual(e, value))) {
      errors.push(`${at}: ${JSON.stringify(value)} not in enum`);
    }
    if (typeof value === 'string') {
      if (typeof s.pattern === 'string' && !new RegExp(s.pattern, 'u').test(value)) {
        errors.push(`${at}: ${JSON.stringify(value)} does not match ${s.pattern}`);
      }
      if (typeof s.minLength === 'number' && value.length < s.minLength) errors.push(`${at}: too short`);
    }
    if (typeof value === 'number') {
      if (typeof s.minimum === 'number' && value < s.minimum) errors.push(`${at}: below ${s.minimum}`);
      if (typeof s.maximum === 'number' && value > s.maximum) errors.push(`${at}: above ${s.maximum}`);
      if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) {
        errors.push(`${at}: not above ${s.exclusiveMinimum}`);
      }
    }
    if (Array.isArray(value)) {
      if (typeof s.minItems === 'number' && value.length < s.minItems) {
        errors.push(`${at}: fewer than ${s.minItems} items`);
      }
      if (s.uniqueItems === true && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) {
        errors.push(`${at}: items not unique`);
      }
      if (s.items !== undefined) value.forEach((v, i) => errors.push(...check(s.items as Schema, v, `${at}[${i}]`)));
    }
    if (typeOf(value) === 'object') {
      const obj = value as Record<string, unknown>;
      const props = (s.properties ?? {}) as Record<string, Schema>;
      if (Array.isArray(s.required)) {
        for (const name of s.required as string[]) {
          if (!Object.hasOwn(obj, name)) errors.push(`${at}: missing ${name}`);
        }
      }
      if (typeof s.minProperties === 'number' && Object.keys(obj).length < s.minProperties) {
        errors.push(`${at}: fewer than ${s.minProperties} properties`);
      }
      for (const [name, v] of Object.entries(obj)) {
        if (s.propertyNames !== undefined) errors.push(...check(s.propertyNames as Schema, name, `${at}{${name}}`));
        if (Object.hasOwn(props, name)) errors.push(...check(props[name], v, `${at}.${name}`));
        else if (s.additionalProperties !== undefined) {
          errors.push(...check(s.additionalProperties as Schema, v, `${at}.${name}`));
        }
      }
    }
    if (Array.isArray(s.anyOf) && !s.anyOf.some((sub) => check(sub as Schema, value, at).length === 0)) {
      errors.push(`${at}: matches none of anyOf`);
    }
    if (Array.isArray(s.oneOf)) {
      const matching = s.oneOf.filter((sub) => check(sub as Schema, value, at).length === 0).length;
      if (matching !== 1) errors.push(`${at}: matches ${matching} of oneOf, expected 1`);
    }
    return errors;
  };
  return check(doc as Schema, instance, '$');
}
