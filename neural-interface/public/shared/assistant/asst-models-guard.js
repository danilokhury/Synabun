// ═══════════════════════════════════════════
// SynaBun — Models manager: no click on a row that just slid under the pointer
// ═══════════════════════════════════════════
// Switching a model off takes its row out of Available (and Restore takes one
// out of Archived): the list is drawn again and the next row moves up to where
// the pointer still is. The second click of a double-click, or a click already
// on its way, then lands on a model nobody chose. For a moment after such a
// redraw the switches and the Restore buttons take no click. DOM-free.

/** How long after a redraw that followed a change a switch or a Restore button takes no click (ms). */
export const SLIDE_GUARD_MS = 450;

/**
 * arm()    the list was just drawn again after a change
 * blocks() is a click right now one to leave alone?
 * clear()  forget it (the manager was closed)
 */
export function createSlideGuard({ now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()), ms = SLIDE_GUARD_MS } = {}) {
  let until = -Infinity;
  return {
    arm() { until = now() + ms; },
    blocks() { return now() < until; },
    clear() { until = -Infinity; },
  };
}
