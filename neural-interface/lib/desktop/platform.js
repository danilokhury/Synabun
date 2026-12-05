// ═══════════════════════════════════════════
// SynaBun — Desktop platform profiles (pure)
// ═══════════════════════════════════════════
//
// The one place that says what differs between the operating systems computer
// use runs on. Everything above the native helper (service.js, guards.js,
// config.js, the persona, the worker brief, the panel) asks a profile instead
// of testing `process.platform` itself, so the model-facing contract — the four
// tools, their actions, result shapes and refusal codes — is one contract.
//
//   darwin  helper/SynabunDesktop.swift, compiled with the Xcode Command Line
//           Tools; Screen Recording + Accessibility grants (TCC); app identity
//           is a bundle id; coordinates are Quartz global display points.
//   win32   helper/win/SynabunDesktop.cs, compiled with the C# compiler that is
//           part of Windows (.NET Framework 4.x csc.exe); no grants to ask for
//           — what can be missing is a compiler, a helper Windows lets run, or
//           an interactive desktop; app identity is the executable's file name
//           ("notepad.exe"); coordinates are physical pixels of the virtual
//           screen (the helper is per-monitor DPI aware), which is the same
//           shape: origin at the top-left of the primary display, y down,
//           other displays may sit at negative origins.
//
// The MCP descriptions in mcp-server/src/services/computer-platform.ts mirror
// the platform wording. Tests compare the two.

import { SUPPORTED_DESKTOP_PLATFORMS } from '../../../lib/desktop-platforms.js';
export { SUPPORTED_DESKTOP_PLATFORMS };

/** Windows 10 1809: per-monitor DPI awareness v2 and the UI Automation the helper uses. */
export const MIN_WINDOWS_BUILD = 17763;
/** macOS 14 = Darwin 23 (ScreenCaptureKit screenshots). */
export const MIN_DARWIN_MAJOR = 23;

function leadingInt(value) {
  const n = parseInt(String(value ?? ''), 10);
  return Number.isFinite(n) ? n : 0;
}

/** os.release() on Windows is "10.0.<build>" (Windows 11 is 10.0.22000 and up). */
export function windowsVersion(release) {
  const parts = String(release ?? '').split('.').map((part) => leadingInt(part));
  return { major: parts[0] || 0, minor: parts[1] || 0, build: parts[2] || 0 };
}

export function windowsOsOk(release) {
  const v = windowsVersion(release);
  return v.major > 10 || (v.major === 10 && v.build >= MIN_WINDOWS_BUILD);
}

export function darwinOsOk(release) {
  return leadingInt(release) >= MIN_DARWIN_MAJOR;
}

const DARWIN = Object.freeze({
  id: 'darwin',
  supported: true,
  label: 'macOS',
  machine: 'Mac',
  thisMachine: 'this Mac',
  minOs: Object.freeze({ label: 'macOS 14', version: '14.0' }),
  osOk: darwinOsOk,
  // TCC grants: Screen Recording and Accessibility, attached to the app that launched SynaBun.
  permissions: 'tcc',
  appId: Object.freeze({ term: 'bundle id', example: 'com.apple.TextEdit', appExample: 'TextEdit' }),
  // What the macOS-style `cmd` modifier means, and what the key next to the space bar is called.
  modifiers: Object.freeze({ cmd: 'cmd', primary: 'cmd', superKey: 'cmd' }),
  helper: Object.freeze({ language: 'Swift', compiler: 'swiftc', installable: true, buildSeconds: 60 }),
  accessibility: 'the macOS Accessibility API',
  pressByIntent: true,
});

const WIN32 = Object.freeze({
  id: 'win32',
  supported: true,
  label: 'Windows',
  machine: 'PC',
  thisMachine: 'this Windows PC',
  minOs: Object.freeze({ label: 'Windows 10 version 1809', version: `10.0.${MIN_WINDOWS_BUILD}` }),
  osOk: windowsOsOk,
  // Nothing to grant. The helper reports whether it sits in an interactive desktop session.
  permissions: 'session',
  appId: Object.freeze({ term: 'executable name', example: 'notepad.exe', appExample: 'Notepad' }),
  // `cmd` is accepted and means Ctrl (the shortcut modifier of Windows: cmd+c → ctrl+c);
  // the Windows key is `win` (also `super`, `meta`).
  modifiers: Object.freeze({ cmd: 'ctrl', primary: 'ctrl', superKey: 'win' }),
  helper: Object.freeze({ language: 'C#', compiler: 'csc.exe', installable: false, buildSeconds: 10 }),
  accessibility: 'UI Automation',
  // The low-risk rules and the benchmark corpus of press by intent name macOS apps and roles.
  pressByIntent: false,
});

/**
 * The profile of a platform. An unsupported platform still gets one (labels
 * for messages, `supported: false`), so callers never branch on undefined.
 */
export function desktopPlatform(platform = process.platform) {
  if (SUPPORTED_DESKTOP_PLATFORMS.includes(platform)) return platform === 'win32' ? WIN32 : DARWIN;
  return Object.freeze({
    id: String(platform || 'unknown'), supported: false, label: String(platform || 'this platform'), machine: 'computer',
    thisMachine: 'this computer', minOs: Object.freeze({ label: '', version: '' }), osOk: () => false, permissions: 'none',
    appId: Object.freeze({ term: 'app id', example: '', appExample: '' }),
    modifiers: Object.freeze({ cmd: 'cmd', primary: 'ctrl', superKey: 'super' }),
    helper: Object.freeze({ language: '', compiler: '', installable: false, buildSeconds: 0 }),
    accessibility: 'accessibility', pressByIntent: false,
  });
}

// ── What a model is told ─────────────────────────────────────────────────────
// The rules of computer use are the same on both platforms and are written
// once, where each surface writes them (the persona, the worker brief, the MCP
// tool descriptions). These notes are what a model must know on top of them
// when the machine is Windows. macOS adds nothing: its text is the base text.
// mcp-server/src/services/computer-platform.ts carries the same sentences for
// the tool descriptions; tests/desktop-platform.test.mjs compares the two.
export const WINDOWS_COMPUTER_NOTES = Object.freeze([
  'Shortcuts use ctrl: "cmd" is accepted and means ctrl ("cmd+s" is ctrl+s), "win" is the Windows key, alt+F4 closes a window and alt+tab switches apps. Ctrl+Alt+Del and Win+L cannot be sent.',
  'Apps are named by their Start menu name ("Notepad") or their executable ("notepad.exe"); the executable name is what the tools call bundleId.',
  'computer_ax reads the UI Automation tree and reports roles under their accessibility names (AXButton, AXTextField, AXWindow …). An app that exposes no tree (many games and custom-drawn apps) needs pixel clicks and zoom.',
  'A window that runs as administrator, a User Account Control prompt and Windows Settings answer PROTECTED_WINDOW: Windows does not let a program see or drive the first two, so ask the user to do that step and do not look for another way in.',
]);

/** The extra notes of a platform (none on macOS), and the words its surfaces use. */
export function computerNotes(platform = process.platform) {
  return platform === 'win32' ? WINDOWS_COMPUTER_NOTES : Object.freeze([]);
}
export function computerWords(platform = process.platform) {
  return platform === 'win32'
    ? Object.freeze({ label: 'Windows', machine: 'Windows PC', shortcut: 'ctrl' })
    : Object.freeze({ label: 'macOS', machine: 'Mac', shortcut: 'cmd' });
}

// ── Setup states ─────────────────────────────────────────────────────────────
// One list for every platform (the panel renders by state). Which platform can
// reach which:
//   both     unsupported_platform, unsupported_os, not_started, needs_toolchain,
//            compiling, compile_failed, starting, ready, disabled
//   darwin   needs_permissions, needs_relaunch            (TCC grants)
//   win32    helper_blocked     Windows refused to build or start the helper
//                               (Smart App Control, AppLocker / App Control for
//                               Business, antivirus quarantine)
//            not_interactive    SynaBun runs where there is no desktop to see
//                               or drive (a service, session 0, an SSH session)
export const SETUP_STATES = Object.freeze([
  'unsupported_platform', 'unsupported_os', 'not_started', 'needs_toolchain', 'compiling', 'compile_failed', 'starting',
  'needs_permissions', 'needs_relaunch', 'helper_blocked', 'not_interactive', 'ready', 'disabled',
]);

/** Sentences the service says. One function per sentence so both platforms stay side by side. */
export const SETUP_TEXT = Object.freeze({
  unsupported(profile) {
    if (profile.id === 'darwin') return 'Computer use needs macOS 14 or newer on this machine.';
    if (profile.id === 'win32') return 'Computer use needs Windows 10 version 1809 or newer on this machine.';
    return 'Computer use needs macOS 14 or Windows 10 (version 1809) or newer; it is not available on this machine.';
  },
  needsToolchain(profile) {
    return profile.id === 'win32'
      ? 'The C# compiler that is part of Windows (.NET Framework 4, csc.exe) was not found. Turn on ".NET Framework 4.8 Advanced Services" in "Turn Windows features on or off", then press Check again.'
      : 'The Xcode Command Line Tools are needed to build the computer-use helper once.';
  },
  toolchainInstalling(profile) {
    return profile.id === 'win32'
      ? 'Turn on ".NET Framework 4.8 Advanced Services" in "Turn Windows features on or off", then press Check again.'
      : 'Finish the Command Line Tools installer, then press Check again.';
  },
  compiling(profile) {
    return profile.id === 'win32'
      ? 'Building the computer-use helper (one time, a few seconds)…'
      : 'Building the computer-use helper (one time, about a minute)…';
  },
  helperBlocked(detail) {
    return `Windows did not let the computer-use helper ${detail || 'start'}. Smart App Control, an App Control or AppLocker policy, or the antivirus is the usual reason: allow SynaBun's helper there (it is built on this PC and is not signed), then press Check again.`;
  },
  notInteractive() {
    return 'SynaBun is running without a desktop it can see (a Windows service, session 0 or a remote shell). Start SynaBun from the signed-in desktop, then press Check again.';
  },
  permissionsMissing(profile) {
    return profile.id === 'win32' ? SETUP_TEXT.notInteractive() : 'Screen Recording and Accessibility permissions are required.';
  },
  locked(session = {}) {
    if (session.locked) return 'The screen is locked; computer use waits until the user unlocks it.';
    if (session.remote) return 'The remote desktop session is disconnected, so there is no screen to see or drive; computer use waits until the user reconnects.';
    return 'The screen is locked; computer use waits until the user unlocks it.';
  },
  secureDesktop() {
    return 'A Windows security prompt (User Account Control, or the Ctrl+Alt+Del screen) has the screen. Computer use cannot see or act on it, by design: the user has to answer it. Do not try to work around it.';
  },
  pressByIntentUnavailable(profile) {
    return `Press by intent is not available on ${profile.label}: its low-risk rules and benchmark were built for macOS apps. Nothing was pressed; press a ref from the ranked list yourself.`;
  },
});

/**
 * Why Windows would not start (or build) the helper, from a spawn or compile
 * failure: the error codes of a blocked CreateProcess / a quarantined file.
 * → a short detail for SETUP_TEXT.helperBlocked, or null when it is not that.
 */
export function windowsBlockDetail(error) {
  const cause = String(error?.details?.cause || error?.cause?.code || error?.code || '');
  const text = `${error?.message || ''} ${error?.details?.logTail || ''}`;
  if (/^(EACCES|EPERM)$/.test(cause) || /\b(EACCES|EPERM)\b/.test(text)) return 'start (access was denied)';
  if (/\bUNKNOWN\b/.test(cause) || /spawn UNKNOWN/.test(text)) return 'start (the program was blocked)';
  if (/blocked by (group policy|your (system )?administrator|your organization)/i.test(text)) return 'run (blocked by a policy)';
  if (/Smart App Control|Application Control|AppLocker|0x800711C7|0x800704EC/i.test(text)) return 'run (blocked by an application control policy)';
  if (/virus|potentially unwanted|0x800700E1/i.test(text)) return 'run (the antivirus removed or blocked it)';
  return null;
}
