// Cron arithmetic for Automation Studio schedules.
//
// A schedule's cron is read in the schedule's own timezone (its wall clock), and every
// time this module returns is a real instant (an ISO string in UTC). The wall clock is
// never handed to `new Date(...)` as if it were the server's: that is what made a
// America/Mexico_City schedule on a server in America/Sao_Paulo store a nextRun three
// hours early, in the past, and fire again every two minutes (2026-12-06).
//
// Wall times are walked as plain numbers (Date.UTC of the wall fields, read back with the
// getUTC* getters), so the server's own timezone and its DST changes play no part. A wall
// time is turned into an instant with the zone's offset from Intl:
//   - a wall time that happens once gives one instant;
//   - one inside a DST overlap (clocks go back) gives two, earliest first;
//   - one inside a DST gap (clocks go forward) gives the instant the clock would show it
//     had it not jumped, i.e. moved forward by the gap (02:30 on a spring-forward night in
//     New York fires at 03:30 EDT), like Vixie cron runs jobs of the skipped hour.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// How far ahead getNextCronRun looks (as before: a cron that fires less than weekly has no nextRun).
const SEARCH_MINUTES = 7 * 24 * 60;

export function parseCronField(field, min, max) {
  const values = new Set();
  for (const part of field.split(',')) {
    const trimmed = part.trim();
    if (trimmed === '*') {
      for (let i = min; i <= max; i++) values.add(i);
    } else if (trimmed.includes('/')) {
      const [range, step] = trimmed.split('/');
      const stepNum = parseInt(step, 10);
      let start = min, end = max;
      if (range !== '*') {
        if (range.includes('-')) {
          const parts = range.split('-').map(Number);
          start = parts[0]; end = parts[1];
        } else {
          start = parseInt(range, 10);
        }
      }
      if (stepNum > 0) for (let i = start; i <= end; i += stepNum) values.add(i);
    } else if (trimmed.includes('-')) {
      const parts = trimmed.split('-').map(Number);
      for (let i = parts[0]; i <= parts[1]; i++) values.add(i);
    } else {
      const n = parseInt(trimmed, 10);
      if (!isNaN(n)) values.add(n);
    }
  }
  return values;
}

/** The five fields of a cron as sets, or null when it is not a 5-field expression. */
export function parseCron(cronStr) {
  const fields = String(cronStr || '').trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
  return {
    minute: parseCronField(minute, 0, 59),
    hour: parseCronField(hour, 0, 23),
    dayOfMonth: parseCronField(dayOfMonth, 1, 31),
    month: parseCronField(month, 1, 12),
    dayOfWeek: parseCronField(dayOfWeek, 0, 6),
  };
}

function parsedMatchesWallMs(parsed, wallMs) {
  const d = new Date(wallMs);
  return parsed.minute.has(d.getUTCMinutes()) &&
    parsed.hour.has(d.getUTCHours()) &&
    parsed.dayOfMonth.has(d.getUTCDate()) &&
    parsed.month.has(d.getUTCMonth() + 1) &&
    parsed.dayOfWeek.has(d.getUTCDay());
}

/** Does the cron match a Date's LOCAL fields (a Date from getNowInTimezone carries a zone's wall clock there). */
export function cronMatchesDate(cronStr, date) {
  const parsed = parseCron(cronStr);
  if (!parsed) return false;
  return parsed.minute.has(date.getMinutes()) &&
    parsed.hour.has(date.getHours()) &&
    parsed.dayOfMonth.has(date.getDate()) &&
    parsed.month.has(date.getMonth() + 1) &&
    parsed.dayOfWeek.has(date.getDay());
}

function serverTimeZone() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

const _formatters = new Map();
function formatterFor(tz) {
  let f = _formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    _formatters.set(tz, f);
  }
  return f;
}

/** The timezone a schedule's cron is read in: its own when Intl knows it, else the server's (as before). */
export function resolveScheduleTimeZone(tz) {
  if (tz) {
    try { formatterFor(tz); return tz; } catch { /* unknown zone: the server's, as toLocaleString fell back */ }
  }
  return serverTimeZone();
}

/** Wall clock of an instant in a zone, as Date.UTC of its fields (seconds kept, milliseconds dropped). */
export function wallMsAt(instantMs, tz) {
  const parts = {};
  for (const p of formatterFor(tz).formatToParts(new Date(instantMs))) parts[p.type] = p.value;
  return Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
}

/** The zone's offset from UTC at an instant, in milliseconds (wall - instant). */
export function zoneOffsetMs(instantMs, tz) {
  const whole = Math.floor(instantMs / 1000) * 1000;
  return wallMsAt(whole, tz) - whole;
}

/**
 * The instants at which a zone's clock shows a wall time (wallMs = Date.UTC of its fields).
 * One instant normally, two in a DST overlap (earliest first), and in a DST gap the one
 * instant the wall time names under the offset before the change (moved forward by the gap).
 */
export function wallTimeToInstants(wallMs, tz) {
  // Real instants lie within ±14 h of wallMs; offsets 36 h either side bracket any one change.
  const offsets = new Set([zoneOffsetMs(wallMs - 36 * HOUR_MS, tz), zoneOffsetMs(wallMs + 36 * HOUR_MS, tz)]);
  const found = [];
  for (const off of offsets) {
    const t = wallMs - off;
    if (wallMsAt(t, tz) === wallMs && !found.includes(t)) found.push(t);
  }
  if (found.length) return found.sort((a, b) => a - b);
  // A gap: under the earlier offset the wall time names the instant just past the jump.
  return [wallMs - zoneOffsetMs(wallMs - 36 * HOUR_MS, tz)];
}

/**
 * Next fire of a cron in a timezone, strictly after `now` (ms or Date; default the current
 * time), as an ISO string; null when nothing matches within 7 days or the cron is not 5 fields.
 */
export function getNextCronRun(cronStr, tz, { now = Date.now() } = {}) {
  const parsed = parseCron(cronStr);
  if (!parsed) return null;
  const zone = resolveScheduleTimeZone(tz);
  const fromMs = now instanceof Date ? now.getTime() : Number(now);
  if (!Number.isFinite(fromMs)) return null;
  // Start a few wall hours back: after clocks go back, the hour just lived repeats, and a
  // wall time already passed once can still name a later instant. Earlier instants are skipped.
  let wall = Math.floor(wallMsAt(fromMs, zone) / MINUTE_MS) * MINUTE_MS - 3 * HOUR_MS;
  // A cron that names its hours fires once on the wall clock (the first of a repeated time);
  // an every-hour cron fires every real hour, the repeated one included (Vixie cron's rule).
  const everyHour = parsed.hour.size === 24;
  // Three extra hours plus one day so a DST change inside the week never shortens the window.
  for (let i = 0; i < SEARCH_MINUTES + 27 * 60; i++, wall += MINUTE_MS) {
    if (!parsedMatchesWallMs(parsed, wall)) continue;
    const instants = wallTimeToInstants(wall, zone);
    const instant = (everyHour ? instants : instants.slice(0, 1)).find((t) => t > fromMs);
    if (instant !== undefined) return new Date(instant).toISOString();
  }
  return null;
}

/** Is an instant one of the cron's fire times in that timezone (a gap-shifted time counts). */
export function isCronSlot(cronStr, tz, instant) {
  const target = new Date(instant).getTime();
  if (!Number.isFinite(target) || target % MINUTE_MS !== 0) return false;
  // Start before the longest DST gap, so a slot moved forward by a gap is found too.
  let from = target - 61 * MINUTE_MS;
  for (let i = 0; i < 200; i++) {
    const next = getNextCronRun(cronStr, tz, { now: from });
    if (!next) return false;
    const t = Date.parse(next);
    if (t === target) return true;
    if (t > target) return false;
    from = t;
  }
  return false;
}

/**
 * A Date whose LOCAL getters (getHours, getDay, ...) show the zone's wall clock at `now`.
 * For matching and day-of-week only: it is not the instant itself.
 */
export function getNowInTimezone(tz, now = new Date()) {
  try {
    const str = now.toLocaleString('en-US', { timeZone: tz });
    return new Date(str);
  } catch {
    return new Date(now.getTime());
  }
}

function msOf(value) {
  if (value == null || value === '') return NaN;
  return new Date(value).getTime();
}

/**
 * The nextRun to store after a fire (or a failed launch) at `lastRun`: strictly after both
 * the current time and lastRun. A computed value that is not (never with a correct cron
 * walk, but a stored past nextRun re-fires every tick) is recomputed from a minute later.
 */
export function nextRunAfterFire(cronStr, tz, { now = Date.now(), lastRun = null } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const lastMs = msOf(lastRun);
  const floor = Number.isFinite(lastMs) ? Math.max(nowMs, lastMs) : nowMs;
  let next = getNextCronRun(cronStr, tz, { now: floor });
  if (next && Date.parse(next) <= floor) next = getNextCronRun(cronStr, tz, { now: floor + MINUTE_MS });
  if (next && Date.parse(next) <= floor) return null;
  return next;
}

/**
 * What to do with an enabled schedule's stored nextRun at start-up (or in a tick):
 *   { action: 'ok' }                         — future and a real slot of its cron;
 *   { action: 'due', overdueMs }             — a real slot in the past after lastRun: a
 *                                              legitimately missed run, left to the existing
 *                                              catch-up / stale-skip rules;
 *   { action: 'repair', nextRun, reason }    — missing, unreadable, at or before lastRun, or
 *                                              not a slot of its cron in its timezone (what the
 *                                              wall-clock bug stored): replace it, never fire.
 */
export function checkStoredNextRun(schedule, { now = Date.now() } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const stored = msOf(schedule?.nextRun);
  const lastMs = msOf(schedule?.lastRun);
  let reason = null;
  if (!schedule?.nextRun) reason = 'missing';
  else if (!Number.isFinite(stored)) reason = 'unreadable';
  else if (Number.isFinite(lastMs) && stored <= lastMs) reason = 'not-after-last-run';
  else if (!isCronSlot(schedule.cron, schedule.timezone, stored)) reason = 'not-a-slot';
  if (reason) {
    const nextRun = nextRunAfterFire(schedule?.cron, schedule?.timezone, { now: nowMs, lastRun: schedule?.lastRun });
    if (reason === 'missing' && !nextRun) return { action: 'ok' };
    return { action: 'repair', nextRun, reason };
  }
  if (stored <= nowMs) return { action: 'due', overdueMs: nowMs - stored };
  return { action: 'ok' };
}

/**
 * Start-up pass over the stored schedules (mutates them; the caller saves when `changed`).
 * An enabled schedule whose nextRun the wall-clock bug left behind (at or before lastRun,
 * or not a slot of its cron) gets a recomputed nextRun and is NOT fired. A legitimately
 * missed run keeps the scheduler's rules: caught up once within `freshnessMs`, otherwise
 * skipped to its next future slot. `isPending(id)` leaves a schedule already queued alone.
 * → { changed, catchUp: schedules to queue, notes: [{ kind, schedule, from, to, overdueMs, reason }] }
 */
export function reconcileStoredNextRuns(schedules, { now = Date.now(), freshnessMs, isPending = () => false } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Number(now);
  const stamp = new Date(nowMs).toISOString();
  const catchUp = [];
  const notes = [];
  let changed = false;
  for (const schedule of schedules || []) {
    if (!schedule?.enabled) continue;
    const check = checkStoredNextRun(schedule, { now: nowMs });
    if (check.action === 'ok') continue;
    const from = schedule.nextRun ?? null;
    if (check.action === 'repair') {
      if (check.nextRun !== from) {
        schedule.nextRun = check.nextRun;
        schedule.updatedAt = stamp;
        changed = true;
      }
      notes.push({ kind: 'repaired', schedule, from, to: check.nextRun, reason: check.reason });
      continue;
    }
    if (check.overdueMs > freshnessMs) {
      const fresh = getNextCronRun(schedule.cron, schedule.timezone, { now: nowMs });
      if (fresh && fresh !== from) {
        schedule.nextRun = fresh;
        schedule.updatedAt = stamp;
        changed = true;
        notes.push({ kind: 'stale', schedule, from, to: fresh, overdueMs: check.overdueMs });
      }
      continue;
    }
    if (isPending(schedule.id)) continue;
    catchUp.push(schedule);
    notes.push({ kind: 'catch-up', schedule, from, to: from, overdueMs: check.overdueMs });
  }
  return { changed, catchUp, notes };
}
