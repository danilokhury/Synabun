// ═══════════════════════════════════════════
// SynaBun — what the user's computer is called in a sentence
// ═══════════════════════════════════════════
//
// Sentences about computer use were written for a Mac ("Want me to control your
// Mac for this?"). On Windows the same sentences say "PC". The word is set once
// by server.js, from the platform the desktop service runs on, and applied where
// a sentence leaves the process: the WhatsApp bridge (what the phone reads), the
// persona and the notes the model reads.
//
// It is NOT read from process.platform here on purpose: nothing sets it in a
// test, so every suite sees the sentences as they are written ("Mac") on every
// host it runs on. No imports.

let word = 'Mac';

/** 'Mac' | 'PC' (or another short noun). Anything else is ignored. */
export function setMachineWord(next) {
  if (typeof next === 'string' && /^[A-Za-z][A-Za-z ]{0,20}$/.test(next)) word = next;
  return word;
}

export function machineWord() { return word; }

/** A sentence as it reads on this machine: the standalone word "Mac" becomes the machine's own ("macOS" is left alone). */
export function sayMachine(text, machine = word) {
  if (machine === 'Mac' || typeof text !== 'string' || !text.includes('Mac')) return text;
  return text.replace(/\bMac\b(?!\s?OS)/g, machine);
}
