// ── Lines out of a stream of chunks, in time linear in what arrives ──
//
// A child's stdout (a Codex app-server's JSON-RPC, a CLI's stream of JSON events) was read with
//   buffer += chunk; lines = buffer.split('\n'); buffer = lines.pop();
// which looks at the whole unfinished line again for every chunk: a reply of one 171 MB line arrives in some 2,600
// chunks of 64 KiB, and each of them copied and searched everything before it (quadratic: about 220 GB moved for
// that one line). Here a chunk is searched once, from its own start, and the pieces of an unfinished line are kept
// as they came and joined once, when its newline arrives.
//
// Lines end at "\n" only. A "\r" before it stays in the line (callers trim it, or pass `stripCr`), also when a pipe
// cut the "\r\n" in two. Nothing here depends on the platform: chunk sizes differ by OS, the result does not.
import { constants } from 'node:buffer';

/** The longest line kept: V8 cannot make a longer string (about 512 MB), and joining one would throw. */
export const MAX_LINE_CHARS = constants.MAX_STRING_LENGTH - 1024;

/**
 * @param {{ stripCr?: boolean, maxLineChars?: number, onOverflow?: (chars: number) => void }} [options]
 *   `stripCr`: remove one "\r" at the end of each line. `maxLineChars`: a line longer than this is dropped whole
 *   (`onOverflow` is told once per dropped line, with how many characters had arrived by then).
 * @returns {{ push(chunk: string): string[], end(): string, clear(): void, pendingChars(): number }}
 *   push(): the lines `chunk` completed, in order (often none). end(): the unfinished last line ('' when there is
 *   none), and the buffer is empty afterwards. clear(): drop what is held (the child was replaced).
 */
export function createLineBuffer({ stripCr = false, maxLineChars = MAX_LINE_CHARS, onOverflow = null } = {}) {
  let parts = [];      // the pieces of the unfinished line, as they arrived
  let held = 0;        // their length together
  let dropping = false; // the unfinished line is over the limit: nothing of it is kept until its newline

  const finish = (line) => (stripCr && line.endsWith('\r') ? line.slice(0, -1) : line);

  /** Keep `piece` of the unfinished line, or start dropping the line when it grows past the limit. */
  function hold(piece) {
    if (dropping || !piece) return;
    if (held + piece.length > maxLineChars) {
      const chars = held + piece.length;
      parts = [];
      held = 0;
      dropping = true;
      if (typeof onOverflow === 'function') { try { onOverflow(chars); } catch { /* the caller's own failure */ } }
      return;
    }
    parts.push(piece);
    held += piece.length;
  }

  function push(chunk) {
    const text = typeof chunk === 'string' ? chunk : String(chunk ?? '');
    const lines = [];
    let start = 0;
    for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', start)) {
      const piece = text.slice(start, at);
      start = at + 1;
      if (dropping) { dropping = false; continue; } // the end of a line that was too long
      if (held + piece.length > maxLineChars) {
        if (typeof onOverflow === 'function') { try { onOverflow(held + piece.length); } catch { /* the caller's own failure */ } }
        parts = [];
        held = 0;
        continue;
      }
      if (parts.length) {
        parts.push(piece);
        lines.push(finish(parts.join('')));
        parts = [];
        held = 0;
      } else {
        lines.push(finish(piece));
      }
    }
    if (start < text.length) hold(start === 0 ? text : text.slice(start));
    return lines;
  }

  function end() {
    const rest = dropping ? '' : parts.join('');
    parts = [];
    held = 0;
    dropping = false;
    return finish(rest);
  }

  return {
    push,
    end,
    clear() { parts = []; held = 0; dropping = false; },
    pendingChars: () => held,
  };
}
