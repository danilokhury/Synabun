/**
 * What the judge may do to a memory's importance. A leaf module without imports: the maintenance code, the settings
 * API and scripts/restore-judged-importance.mjs all take the rule from here.
 */

/** From this importance on the judge may raise a memory and never lower it. A caller or the user still can. */
export const PROTECTED_IMPORTANCE = 8;

/**
 * The importance to store when the judge answered `judged` for a memory that is at `current` now: the judged value
 * as a whole number from 1 to 10, or `current` when that would lower a protected memory.
 */
export function importanceAfterJudgment(current: number, judged: number): number {
  const next = Math.max(1, Math.min(10, Math.round(judged)));
  return current >= PROTECTED_IMPORTANCE && next < current ? current : next;
}
