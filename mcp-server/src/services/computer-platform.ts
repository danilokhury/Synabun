// What the computer-use tools tell a model about the machine they run on.
//
// The four tools are one contract on macOS and Windows: the same actions,
// arguments, result shapes and refusal codes. What differs is what a model has
// to know to use them well on Windows (which key is the shortcut key, how an app
// is named, what Windows keeps out of a program's reach). This module is the MCP
// layer's copy of that wording; the Neural Interface's is
// neural-interface/lib/desktop/platform.js (WINDOWS_COMPUTER_NOTES), and
// neural-interface/tests/desktop-platform.test.mjs fails when the two differ.
//
// The MCP server runs on the machine it drives (in the Neural Interface, or as
// its stdio child), so `process.platform` is the machine. No imports.

export type ComputerPlatform = 'darwin' | 'win32';

/** Anything that is not Windows reads as macOS: the text the tools always had. */
export function computerPlatform(platform: string = process.platform): ComputerPlatform {
  return platform === 'win32' ? 'win32' : 'darwin';
}

export const WINDOWS_COMPUTER_NOTES: readonly string[] = Object.freeze([
  'Shortcuts use ctrl: "cmd" is accepted and means ctrl ("cmd+s" is ctrl+s), "win" is the Windows key, alt+F4 closes a window and alt+tab switches apps. Ctrl+Alt+Del and Win+L cannot be sent.',
  'Apps are named by their Start menu name ("Notepad") or their executable ("notepad.exe"); the executable name is what the tools call bundleId.',
  'computer_ax reads the UI Automation tree and reports roles under their accessibility names (AXButton, AXTextField, AXWindow …). An app that exposes no tree (many games and custom-drawn apps) needs pixel clicks and zoom.',
  'A window that runs as administrator, a User Account Control prompt and Windows Settings answer PROTECTED_WINDOW: Windows does not let a program see or drive the first two, so ask the user to do that step and do not look for another way in.',
]);

export interface ComputerWords {
  /** "macOS" | "Windows" */
  label: string;
  /** "Mac" | "Windows PC" */
  machine: string;
  /** The modifier of everyday shortcuts: "cmd" | "ctrl". */
  shortcut: string;
  /** An app by name, and by id, as examples for tool arguments. */
  appName: string;
  appId: string;
  /** What `app` may hold besides a name. */
  appIdTerm: string;
}

export function computerWords(platform: string = process.platform): ComputerWords {
  return computerPlatform(platform) === 'win32'
    ? { label: 'Windows', machine: 'Windows PC', shortcut: 'ctrl', appName: 'Notepad', appId: 'notepad.exe', appIdTerm: 'executable name' }
    : { label: 'macOS', machine: 'Mac', shortcut: 'cmd', appName: 'TextEdit', appId: 'com.apple.TextEdit', appIdTerm: 'bundle id' };
}

/** The Windows notes as one sentence run (empty on macOS). */
export function computerNotesText(platform: string = process.platform): string {
  return computerPlatform(platform) === 'win32' ? ` On Windows: ${WINDOWS_COMPUTER_NOTES.join(' ')}` : '';
}
