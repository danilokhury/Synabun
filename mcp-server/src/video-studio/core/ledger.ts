import { isJobId, MAP_VERSION_PATTERN, type LedgerLine, type LedgerReading, type Media, type Quota, type QuotaWindow } from '../contracts.js';
export type { LedgerLine } from '../contracts.js';

function difference(a: QuotaWindow, b: QuotaWindow) {
  if (a.used !== undefined && b.used !== undefined) return b.used - a.used;
  if (a.remaining !== undefined && b.remaining !== undefined) return a.remaining - b.remaining;
  return NaN;
}

/** Keep the observed changes even when a reset, implausible movement or another job prevents attribution. */
export function attribute(before: LedgerReading, after: LedgerReading, overlaps: boolean,
  maxDelta: Readonly<Record<string, number>> = {}): Pick<LedgerLine, 'attributed' | 'delta'> {
  const delta: LedgerLine['delta'] = { unit: after?.unit ?? before?.unit ?? 'unknown' };
  if (!before || !after || before.unit !== after.unit || before.unit === 'unknown') return { delta, attributed: false };
  let attributed = !overlaps && before.windows.length > 0 && before.windows.length === after.windows.length &&
    Date.parse(before.readAt) <= Date.parse(after.readAt);
  const rates = (before as Quota).unitCost ?? (after as Quota).unitCost;
  const knownRates = [rates?.image, rates?.clip].filter((v): v is number => v !== undefined);
  const primaryBound = knownRates.length ? Math.max(...knownRates) : undefined;
  const ids = new Set<string>();
  for (const a of before.windows) {
    const b = after.windows.find(w => w.id === a.id);
    if (!b || ['unit', '__proto__', 'constructor', 'prototype'].includes(a.id) || ids.has(a.id)) { attributed = false; continue; }
    ids.add(a.id);
    const amount = difference(a, b);
    if (!Number.isFinite(amount)) { attributed = false; continue; }
    delta[a.id] = amount;
    const primary = before.unit === 'percent' ? a.id === 'current' : a.id === before.windows[0]?.id;
    const bound = maxDelta[a.id] ?? (primary ? primaryBound : undefined) ?? (after.unit === 'percent' ? 100 : Infinity);
    if (amount < 0 || amount > bound ||
      (a.resetsAt && (Date.parse(after.readAt) >= Date.parse(a.resetsAt) || (b.resetsAt && b.resetsAt !== a.resetsAt)))) attributed = false;
  }
  return { delta, attributed };
}

export function unitCost(lines: readonly LedgerLine[], surface: string, kind: Media): number | null {
  const values: number[] = [];
  for (let i = lines.length - 1; i >= 0 && values.length < 30; i--) {
    const line = lines[i];
    if (!line.attributed || line.surface !== surface || line.kind !== kind || line.delta.unit === 'unknown') continue;
    const primary = line.delta.unit === 'percent' ? 'current' : line.quotaAfter?.windows[0]?.id;
    const value = primary && line.delta[primary];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) values.push(value);
  }
  if (values.length < 3) return null;
  values.sort((a, b) => a - b);
  return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

const quotaUnits = new Set(['percent', 'credits', 'count', 'unknown']);
const timestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function isReading(v: unknown) {
  return v === null || (record(v) && quotaUnits.has(String(v.unit)) && timestamp(v.readAt) && Array.isArray(v.windows) &&
    v.windows.every(w => record(w) && typeof w.id === 'string' &&
      [w.used, w.remaining].every(n => n === undefined || (typeof n === 'number' && Number.isFinite(n) && n >= 0))));
}

export function isLedgerLine(value: unknown): value is LedgerLine {
  if (!record(value) || !record(value.delta)) return false;
  return isJobId(value.jobId) && timestamp(value.at) && typeof value.mapVersion === 'string' && MAP_VERSION_PATTERN.test(value.mapVersion) &&
    typeof value.surface === 'string' && /^[a-z0-9][a-z0-9-]{0,47}$/.test(value.surface) && typeof value.subject === 'string' &&
    Number.isSafeInteger(value.attempt) && (value.attempt as number) >= 0 && ['image', 'video'].includes(String(value.kind)) &&
    ['ready', 'failed', 'blocked', 'abandoned'].includes(String(value.outcome)) && typeof value.attributed === 'boolean' &&
    isReading(value.quotaBefore) && isReading(value.quotaAfter) && quotaUnits.has(String(value.delta.unit)) &&
    Object.entries(value.delta).every(([key, n]) => key === 'unit' || (typeof n === 'number' && Number.isFinite(n)));
}
