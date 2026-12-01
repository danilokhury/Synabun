// Starting the paired everyday browser when it is closed (Settings → Browser → "My browser · use the extension";
// docs/browser-extension-bridge.md → When the browser is closed).
//
// In extension mode every browser call goes through SynaBun Browser Bridge, which runs inside the owner's own Chrome,
// Edge, Brave, Chromium or Vivaldi profile. When that browser is closed the bridge cannot connect, and before this
// module every browser task failed at once with EXTENSION_NOT_CONNECTED. Now the one function every entry point waits
// on (createExtensionLauncher → ensure, called by lib/browser-extension-adapter.js acquire and operation) does this:
//
//   1. finds the profile the extension is paired in: the one SynaBun saw connected for the current pairing (the
//      record it keeps, `store`), else the only profile of a supported browser that has the extension installed and
//      turned on (read from the browser's own profile files: Local State and (Secure) Preferences, never anything
//      else). Several profiles with the extension and none seen connected yet is not guessed: it is an error that
//      says which, and what to do once;
//   2. if that browser is not running (its user-data folder's process lock names no live process), starts that browser
//      with that profile (`--profile-directory`), on macOS in the background (`open -g -b <bundle id>`): never another
//      browser, another profile, SynaBun's own managed profile or another connect mode;
//   3. if that browser runs (on macOS it keeps running after its last window is closed, and it may have windows of
//      other profiles only), opens a window of that profile in it (windowPlanFor): the browser hands the request to
//      the process already running, so no second browser starts;
//   4. waits, bounded (LAUNCH_WAIT_MS), for the bridge to connect;
//   5. otherwise answers why, in one sentence that names the browser and profile it started (or opened a window of,
//      or found running) and how long it waited, and what the owner can do.
//
// A browser that is already running is never started again, and a window of the paired profile is opened once: after
// SynaBun started the browser or opened a window of that profile and the bridge did not connect, the next attempts do
// not open another (the extension is off, removed, unpaired or on another port: a window more changes nothing) until
// the bridge connects again, the browser is seen closed or the pairing changes; they wait RUNNING_WAIT_MS for a
// reconnect and say what to check. For RECONNECT_GRACE_MS after SynaBun starts, a running browser's bridge is given the
// time the extension takes to reconnect by itself before a window is opened (after a restart of SynaBun the extension
// of an open window comes back on its own). Several callers at once share one attempt (single flight); a failed attempt
// is remembered for FAILURE_HOLD_MS, so callers that keep asking get its answer at once instead of a launch and a wait
// each. An unpaired or paused bridge is never a reason to start anything (lib/browser-extension-adapter.js describeError
// keeps their own advice).
//
// Nothing here runs a shell: a launch is a program and its arguments (launchPlanFor), started by the injected `launch`.
// Tests pass their own `homes`, `running`, `launch` and clocks, and never read a real profile or start a browser.
import { open as openFile, readFile, readdir, readlink, stat } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { posix, win32 } from 'node:path';
import { BROWSERS } from './browser-default.js';
import { brandCandidates } from '../public/shared/settings/settings-extension-guide.js';

/** How long a start of the browser waits for the bridge to connect (a cold start, the extension's worker, the hello). */
export const LAUNCH_WAIT_MS = 45_000;
/** How long a running browser's bridge is waited for (its worker reconnects by itself every 30 s at most). */
export const RUNNING_WAIT_MS = 15_000;
/**
 * After SynaBun starts, how long a running browser's bridge may take to come back by itself before SynaBun opens a
 * window of the paired profile: the extension retries on an alarm every 30 s (browser-extension/service-worker.js).
 */
export const RECONNECT_GRACE_MS = 35_000;
/** How long a failed attempt answers every caller at once, before the next one tries again. */
export const FAILURE_HOLD_MS = 30_000;
/** How long after a connection the paired profile is looked up (the extension writes its storage as it connects). */
export const LEARN_DELAY_MS = 3_000;
/** A profile whose extension storage was written this close to a connection is the one that connected. */
export const LEARN_WRITE_SLACK_MS = 10_000;
const POLL_MS = 250;
/** Profile folders the browsers make (Default, Profile 1, …): never a path, never an option. */
const PROFILE_DIR = /^(Default|Profile \d{1,4})$/;
/** Preferences files are a few MB at most; anything larger is not read. */
const MAX_PREFS_BYTES = 32 * 1024 * 1024;

/**
 * Where each supported browser keeps its profiles, per operating system, and how SynaBun starts it. One entry per
 * install channel (a Beta keeps its own folder and is a browser of its own). Arc and Opera keep profiles another way
 * and are not started by SynaBun (the answer says so).
 */
export const PROFILE_ROOTS = Object.freeze({
  darwin: Object.freeze([
    { browser: 'chrome', label: 'Google Chrome', dir: 'Google/Chrome', bundleId: 'com.google.chrome' },
    { browser: 'chrome', label: 'Google Chrome Beta', dir: 'Google/Chrome Beta', bundleId: 'com.google.chrome.beta' },
    { browser: 'chrome', label: 'Google Chrome Dev', dir: 'Google/Chrome Dev', bundleId: 'com.google.chrome.dev' },
    { browser: 'chrome', label: 'Google Chrome Canary', dir: 'Google/Chrome Canary', bundleId: 'com.google.chrome.canary' },
    { browser: 'edge', label: 'Microsoft Edge', dir: 'Microsoft Edge', bundleId: 'com.microsoft.edgemac' },
    { browser: 'edge', label: 'Microsoft Edge Beta', dir: 'Microsoft Edge Beta', bundleId: 'com.microsoft.edgemac.beta' },
    { browser: 'edge', label: 'Microsoft Edge Dev', dir: 'Microsoft Edge Dev', bundleId: 'com.microsoft.edgemac.dev' },
    { browser: 'edge', label: 'Microsoft Edge Canary', dir: 'Microsoft Edge Canary', bundleId: 'com.microsoft.edgemac.canary' },
    { browser: 'brave', label: 'Brave', dir: 'BraveSoftware/Brave-Browser', bundleId: 'com.brave.browser' },
    { browser: 'brave', label: 'Brave Beta', dir: 'BraveSoftware/Brave-Browser-Beta', bundleId: 'com.brave.browser.beta' },
    { browser: 'brave', label: 'Brave Nightly', dir: 'BraveSoftware/Brave-Browser-Nightly', bundleId: 'com.brave.browser.nightly' },
    { browser: 'chromium', label: 'Chromium', dir: 'Chromium', bundleId: 'org.chromium.chromium' },
    { browser: 'vivaldi', label: 'Vivaldi', dir: 'Vivaldi', bundleId: 'com.vivaldi.vivaldi' },
  ].map(Object.freeze)),
  win32: Object.freeze([
    { browser: 'chrome', label: 'Google Chrome', dir: 'Google\\Chrome\\User Data', exes: ['%ProgramFiles%\\Google\\Chrome\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome\\Application\\chrome.exe', '%LOCALAPPDATA%\\Google\\Chrome\\Application\\chrome.exe'] },
    { browser: 'chrome', label: 'Google Chrome Beta', dir: 'Google\\Chrome Beta\\User Data', exes: ['%ProgramFiles%\\Google\\Chrome Beta\\Application\\chrome.exe', '%ProgramFiles(x86)%\\Google\\Chrome Beta\\Application\\chrome.exe', '%LOCALAPPDATA%\\Google\\Chrome Beta\\Application\\chrome.exe'] },
    { browser: 'chrome', label: 'Google Chrome Canary', dir: 'Google\\Chrome SxS\\User Data', exes: ['%LOCALAPPDATA%\\Google\\Chrome SxS\\Application\\chrome.exe'] },
    { browser: 'edge', label: 'Microsoft Edge', dir: 'Microsoft\\Edge\\User Data', exes: ['%ProgramFiles(x86)%\\Microsoft\\Edge\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge\\Application\\msedge.exe'] },
    { browser: 'edge', label: 'Microsoft Edge Beta', dir: 'Microsoft\\Edge Beta\\User Data', exes: ['%ProgramFiles(x86)%\\Microsoft\\Edge Beta\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge Beta\\Application\\msedge.exe'] },
    { browser: 'edge', label: 'Microsoft Edge Dev', dir: 'Microsoft\\Edge Dev\\User Data', exes: ['%ProgramFiles(x86)%\\Microsoft\\Edge Dev\\Application\\msedge.exe', '%ProgramFiles%\\Microsoft\\Edge Dev\\Application\\msedge.exe'] },
    { browser: 'edge', label: 'Microsoft Edge Canary', dir: 'Microsoft\\Edge SxS\\User Data', exes: ['%LOCALAPPDATA%\\Microsoft\\Edge SxS\\Application\\msedge.exe'] },
    { browser: 'brave', label: 'Brave', dir: 'BraveSoftware\\Brave-Browser\\User Data', exes: ['%ProgramFiles%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', '%ProgramFiles(x86)%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe', '%LOCALAPPDATA%\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'] },
    { browser: 'chromium', label: 'Chromium', dir: 'Chromium\\User Data', exes: ['%LOCALAPPDATA%\\Chromium\\Application\\chrome.exe'] },
    { browser: 'vivaldi', label: 'Vivaldi', dir: 'Vivaldi\\User Data', exes: ['%LOCALAPPDATA%\\Vivaldi\\Application\\vivaldi.exe', '%ProgramFiles%\\Vivaldi\\Application\\vivaldi.exe'] },
  ].map(Object.freeze)),
  linux: Object.freeze([
    { browser: 'chrome', label: 'Google Chrome', dir: 'google-chrome', programs: ['google-chrome', 'google-chrome-stable'] },
    { browser: 'chrome', label: 'Google Chrome Beta', dir: 'google-chrome-beta', programs: ['google-chrome-beta'] },
    { browser: 'chrome', label: 'Google Chrome Dev', dir: 'google-chrome-unstable', programs: ['google-chrome-unstable'] },
    { browser: 'edge', label: 'Microsoft Edge', dir: 'microsoft-edge', programs: ['microsoft-edge', 'microsoft-edge-stable'] },
    { browser: 'edge', label: 'Microsoft Edge Beta', dir: 'microsoft-edge-beta', programs: ['microsoft-edge-beta'] },
    { browser: 'edge', label: 'Microsoft Edge Dev', dir: 'microsoft-edge-dev', programs: ['microsoft-edge-dev'] },
    { browser: 'brave', label: 'Brave', dir: 'BraveSoftware/Brave-Browser', programs: ['brave-browser', 'brave'] },
    { browser: 'chromium', label: 'Chromium', dir: 'chromium', programs: ['chromium', 'chromium-browser'] },
    { browser: 'vivaldi', label: 'Vivaldi', dir: 'vivaldi', programs: ['vivaldi', 'vivaldi-stable'] },
  ].map(Object.freeze)),
});
/** The browsers SynaBun starts by itself, by name, for the answers. */
const STARTABLE = [...new Set(PROFILE_ROOTS.darwin.map(r => BROWSERS[r.browser].name))].join(', ');

const pathFor = platform => (platform === 'win32' ? win32 : posix);
const rootsFor = platform => PROFILE_ROOTS[platform === 'darwin' || platform === 'win32' ? platform : 'linux'];
/** `%NAME%` from the environment, case-insensitively (Windows); null when a name is not set. */
function expand(value, env) {
  let missing = false;
  const out = value.replace(/%([^%]+)%/g, (_, name) => {
    const key = Object.keys(env || {}).find(k => k.toLowerCase() === name.toLowerCase());
    if (!key || !env[key]) { missing = true; return ''; }
    return env[key];
  });
  return missing ? null : out;
}
/** The folder the profiles of one install channel live in, or null when the system does not say where. */
export function userDataDirOf(platform, root, { home, env = {} } = {}) {
  const path = pathFor(platform);
  if (platform === 'darwin') return home ? path.join(home, 'Library', 'Application Support', ...root.dir.split('/')) : null;
  if (platform === 'win32') { const base = expand('%LOCALAPPDATA%', env); return base ? path.join(base, root.dir) : null; }
  const config = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : home ? path.join(home, '.config') : null;
  return config ? path.join(config, ...root.dir.split('/')) : null;
}
/** A profile's name as the owner sees it in the browser's profile menu: printable, short. */
const cleanName = value => (typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60) : '');
/** Whether an extension entry of a Preferences file is turned on (no disable reason, and not the old `state: 0`). */
export function extensionEntryEnabled(entry) {
  if (!entry || typeof entry !== 'object') return false;
  const reasons = entry.disable_reasons;
  if (Array.isArray(reasons) ? reasons.length > 0 : Number(reasons) > 0) return false;
  return entry.state !== 0;
}
async function readJson(fs, file) {
  try {
    const text = await fs.readText(file, MAX_PREFS_BYTES);
    const value = typeof text === 'string' ? JSON.parse(text) : null;
    return value && typeof value === 'object' ? value : null;
  } catch { return null; }
}
/** The profile folders of a user-data folder: Local State's list, else the folder names a browser makes. */
async function profilesOf(fs, path, userDataDir) {
  const state = await readJson(fs, path.join(userDataDir, 'Local State'));
  const cache = state?.profile?.info_cache;
  if (cache && typeof cache === 'object') {
    return Object.keys(cache).filter(dir => PROFILE_DIR.test(dir)).map(dir => ({ dir, name: cleanName(cache[dir]?.name) || dir }));
  }
  let names = [];
  try { names = await fs.list(userDataDir); } catch { return []; }
  return names.filter(dir => PROFILE_DIR.test(dir)).map(dir => ({ dir, name: dir }));
}
/** The newest write in a profile's storage of the extension (chrome.storage.local), in ms; null when there is none. */
async function lastWriteOf(fs, path, folder) {
  let names = [];
  try { names = await fs.list(folder); } catch { return null; }
  let newest = null;
  for (const name of names) {
    if (!/\.(log|ldb)$/i.test(name)) continue;
    try { const at = (await fs.stat(path.join(folder, name))).mtimeMs; if (Number.isFinite(at) && (newest === null || at > newest)) newest = at; } catch {}
  }
  return newest;
}
/** Where a program of `names` is on the PATH (Linux), or null. */
async function programOn(fs, names, env) {
  const dirs = String(env.PATH || '').split(':').filter(d => d && d.startsWith('/'));
  for (const name of names) for (const dir of dirs) {
    const file = posix.join(dir, name);
    try { if ((await fs.stat(file)).isFile?.() !== false) return file; } catch {}
  }
  return null;
}

/**
 * Every profile of a browser SynaBun can start that has the extension `extensionId` installed, with how SynaBun would
 * start it: [{ browser, label, userDataDir, profileDirectory, profileName, enabled, location, lastWrite, bundleId |
 * program }]. Reads each browser's Local State and each profile's Secure Preferences / Preferences (only their
 * extensions.settings entry for this id is looked at), and the modification times of the extension's own storage.
 * Never throws: what cannot be read is not listed. `fs`: { readText(path, maxBytes), list(dir), stat(path) }.
 */
export async function findExtensionHomes({ platform = process.platform, home, env = process.env, extensionId, fs = realFs } = {}) {
  if (typeof extensionId !== 'string' || !/^[a-p]{32}$/.test(extensionId)) return [];
  const path = pathFor(platform), found = [];
  for (const root of rootsFor(platform)) {
    const userDataDir = userDataDirOf(platform, root, { home, env });
    if (!userDataDir) continue;
    try { await fs.stat(userDataDir); } catch { continue; }
    let program = null;
    for (const profile of await profilesOf(fs, path, userDataDir)) {
      let entry = null;
      for (const file of ['Secure Preferences', 'Preferences']) {
        const prefs = await readJson(fs, path.join(userDataDir, profile.dir, file));
        const value = prefs?.extensions?.settings?.[extensionId];
        if (value && typeof value === 'object') { entry = value; break; }
      }
      if (!entry) continue;
      if (platform === 'win32' && program === null) {
        program = '';
        for (const exe of root.exes) { const file = expand(exe, env); if (!file) continue; try { await fs.stat(file); program = file; break; } catch {} }
      } else if (platform !== 'darwin' && platform !== 'win32' && program === null) program = (await programOn(fs, root.programs, env)) || '';
      found.push({
        browser: root.browser, label: root.label, userDataDir, profileDirectory: profile.dir, profileName: profile.name,
        enabled: extensionEntryEnabled(entry), location: Number.isInteger(entry.location) ? entry.location : null,
        lastWrite: await lastWriteOf(fs, path, path.join(userDataDir, profile.dir, 'Local Extension Settings', extensionId)),
        ...(platform === 'darwin' ? { bundleId: root.bundleId } : { program: program || null }),
      });
    }
  }
  return found;
}

/**
 * Whether the browser that owns `userDataDir` runs: 'running', 'stopped' or 'unknown'. macOS and Linux: the folder's
 * SingletonLock link names `<host>-<pid>` while the browser runs (a stale one names a process that is gone). Windows:
 * the folder's `lockfile` cannot be opened while the browser holds it. `io`: { readLink(path), pidAlive(pid),
 * lockBusy(path) → true | false | null }.
 */
export async function browserRunningState(platform, userDataDir, io = realIo) {
  const path = pathFor(platform);
  if (platform === 'win32') {
    let busy;
    try { busy = await io.lockBusy(path.join(userDataDir, 'lockfile')); } catch { return 'unknown'; }
    return busy === true ? 'running' : busy === false ? 'stopped' : 'unknown';
  }
  let target;
  try { target = await io.readLink(path.join(userDataDir, 'SingletonLock')); }
  catch (error) { return error?.code === 'ENOENT' ? 'stopped' : 'unknown'; }
  const pid = Number(/-(\d+)$/.exec(String(target || ''))?.[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return 'unknown';
  try { return io.pidAlive(pid) ? 'running' : 'stopped'; } catch { return 'unknown'; }
}

/**
 * The program and arguments that start `home`'s browser with its profile (never a shell; every value one argument).
 * macOS: `open -g -b <bundle id> --args --profile-directory=<folder>` (in the background: the owner's front app keeps
 * the focus). Windows and Linux: the browser's own program with that argument. Throws INVALID_MESSAGE for a profile
 * folder that is not one a browser makes, or a home with no program to start.
 */
export function launchPlanFor(platform, home) {
  const dir = home?.profileDirectory;
  if (typeof dir !== 'string' || !PROFILE_DIR.test(dir)) throw Object.assign(new Error('Not a browser profile folder.'), { code: 'INVALID_MESSAGE' });
  const profile = `--profile-directory=${dir}`;
  if (platform === 'darwin') {
    if (typeof home.bundleId !== 'string' || !/^[a-z0-9.-]+$/i.test(home.bundleId)) throw Object.assign(new Error('No application to start.'), { code: 'INVALID_MESSAGE' });
    return { cmd: 'open', args: ['-g', '-b', home.bundleId, '--args', profile], waitExit: true };
  }
  if (typeof home.program !== 'string' || !home.program) throw Object.assign(new Error('No program to start.'), { code: 'INVALID_MESSAGE' });
  return { cmd: home.program, args: [profile], waitExit: false };
}

/**
 * The program and arguments that open a window of `home`'s profile in its browser while that browser runs (with no
 * window of that profile: its last one was closed, or only other profiles have windows). The browser's process
 * singleton (one process per user-data folder) hands the command line of a second start to the running process, which
 * opens a window of the profile named and lets the second start exit: no second browser runs. macOS: `open -n -g -b
 * <bundle id> --args --profile-directory=<folder>` (without `-n`, `open` only brings the running app forward and drops
 * the arguments; `-g`: SynaBun does not bring it forward). Windows and Linux: the same as launchPlanFor. Same refusals.
 */
export function windowPlanFor(platform, home) {
  const plan = launchPlanFor(platform, home);
  return platform === 'darwin' ? { ...plan, args: ['-n', ...plan.args] } : plan;
}

/** The environment a started browser gets: SynaBun's own, without its secrets and its Node settings. */
export function browserEnv(env = process.env) {
  const out = {};
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value !== 'string') continue;
    if (/^(SYNABUN_|NODE_|ELECTRON_|npm_)/i.test(key) || /(TOKEN|SECRET|PASSWORD|API_?KEY|CREDENTIAL)/i.test(key)) continue;
    out[key] = value;
  }
  return out;
}

const realFs = {
  async readText(file, maxBytes) { const info = await stat(file); if (!info.isFile() || info.size > maxBytes) return null; return readFile(file, 'utf8'); },
  list: dir => readdir(dir),
  stat: file => stat(file),
};
const realIo = {
  readLink: file => readlink(file),
  pidAlive(pid) { try { process.kill(pid, 0); return true; } catch (error) { if (error?.code === 'EPERM') return true; if (error?.code === 'ESRCH') return false; throw error; } },
  async lockBusy(file) {
    let handle;
    try { handle = await openFile(file, 'r+'); return false; }
    catch (error) { if (error?.code === 'ENOENT') return false; if (['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) return true; return null; }
    finally { await handle?.close().catch(() => {}); }
  },
};
/** Starts a plan: macOS waits for `open` to hand the launch over (it fails for an unknown application); the others start detached. */
export function runLaunchPlan(plan, { env = process.env } = {}) {
  return new Promise((done, failed) => {
    if (plan.waitExit) {
      execFile(plan.cmd, plan.args, { timeout: 15_000, windowsHide: true, env: browserEnv(env), encoding: 'utf8' },
        (error, _stdout, stderr) => (error ? failed(Object.assign(new Error(String(stderr || error.message || 'the launch failed').trim().slice(0, 200)), { code: 'LAUNCH_FAILED' })) : done()));
      return;
    }
    let child;
    try { child = spawn(plan.cmd, plan.args, { detached: true, stdio: 'ignore', windowsHide: false, shell: false, env: browserEnv(env) }); }
    catch (error) { failed(Object.assign(new Error(String(error?.message || 'the launch failed').slice(0, 200)), { code: 'LAUNCH_FAILED' })); return; }
    child.once('error', error => failed(Object.assign(new Error(String(error?.message || 'the launch failed').slice(0, 200)), { code: 'LAUNCH_FAILED' })));
    child.once('spawn', () => { child.unref(); done(); });
  });
}

/** "Microsoft Edge, profile "Work" (folder Profile 1)": the browser and profile, as the owner knows them. */
export function describeHome(home) {
  if (!home) return 'the paired browser';
  const name = cleanName(home.profileName) || home.profileDirectory;
  return `${home.label || BROWSERS[home.browser]?.name || 'the browser'}, profile "${name}"${name !== home.profileDirectory ? ` (folder ${home.profileDirectory})` : ''}`;
}
const extensionsPage = home => BROWSERS[home?.browser]?.extensionsUrl || 'the browser\'s extensions page';
const seconds = ms => `${Math.round(ms / 1000)} s`;
const ago = ms => (ms < 60_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min` : `${Math.round(ms / 3_600_000)} h`);
/** What a caller that cannot wait is told SynaBun is doing, per phase of the attempt. */
const PHASE_WORDS = Object.freeze({ launching: 'starting', waiting: 'starting', 'opening-window': 'opening a window of', 'waiting-window': 'opening a window of', 'waiting-running': 'waiting for' });
const sameHome = (a, b) => !!a && !!b && a.userDataDir === b.userDataDir && a.profileDirectory === b.profileDirectory;

/**
 * The one "make sure the paired browser is there" of extension mode. `bridge`: createExtensionBridge (status()).
 * `homes()` → findExtensionHomes' list; `running(home)` → browserRunningState of its folder; `launch(plan)` runs a
 * launchPlanFor plan (a closed browser) or a windowPlanFor plan (a window of the profile in the browser that runs);
 * `store`: { read(), write(value) } for the profile SynaBun saw connected (createBridgeStore).
 *
 * `active()`: whether the extension is the connection mode Settings → Browser selects now (nothing is started otherwise).
 *
 * ensure({ waitMs }) → { ok: true, target?, launched?, windowOpened? } once the bridge is connected, else { ok: false,
 * reason, error, target? }: `reason` one of unpaired, paused, inactive (the adapter keeps its own advice), unknown,
 * ambiguous, disabled, missing, launch-failed, timeout (after a start), window-failed, window-timeout (after a window
 * was opened), running (a window of the profile was opened before, or the browser may run: no window was opened now),
 * pending (this caller's `waitMs` ran out while the shared attempt goes on). `error` is a sentence for the agent and the
 * owner. connected() is the bridge's onConnected: it looks up, a moment later, which profile connected, and keeps it
 * for this pairing.
 */
export function createExtensionLauncher({ bridge, platform = process.platform, homes, running, launch, store = null, active = () => true,
  now = Date.now, sleep = ms => new Promise(resolve => { const timer = setTimeout(resolve, ms); timer.unref?.(); }),
  schedule = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); },
  launchWaitMs = LAUNCH_WAIT_MS, runningWaitMs = RUNNING_WAIT_MS, failureHoldMs = FAILURE_HOLD_MS, learnDelayMs = LEARN_DELAY_MS,
  reconnectGraceMs = RECONNECT_GRACE_MS, pollMs = POLL_MS, log = () => {} } = {}) {
  let inflight = null, current = null, lastFailure = null;
  // `opened`: the window of the paired profile SynaBun opened (or the start of its browser) that the bridge has not
  // connected from yet ({ pairedAt, userDataDir, profileDirectory, browser, how, at }); while it stands no other window
  // is opened. `seenConnection`: the bridge connected at least once since this launcher was made (SynaBun started).
  let opened = null, seenConnection = false;
  const startedAt = now();
  const note = record => { try { log(record); } catch {} };
  const isActive = () => { try { return active() === true; } catch { return false; } };
  const readRecord = () => { try { const value = store?.read?.(); return value && value.v === 1 && typeof value.userDataDir === 'string' && PROFILE_DIR.test(value.profileDirectory || '') ? value : null; } catch { return null; } };
  async function list() { try { const value = await homes(); return Array.isArray(value) ? value : []; } catch { return []; } }
  async function stateOf(home) { try { const value = await running(home); return ['running', 'stopped', 'unknown'].includes(value) ? value : 'unknown'; } catch { return 'unknown'; } }
  function remember(home, pairedAt, how) {
    const record = { v: 1, pairedAt, browser: home.browser, label: home.label, userDataDir: home.userDataDir, profileDirectory: home.profileDirectory,
      profileName: cleanName(home.profileName) || home.profileDirectory, learnedAt: now(), how };
    const before = readRecord();
    if (before && before.pairedAt === pairedAt && sameHome(before, record) && before.how === how) return before;
    try { store?.write?.(record); } catch (error) { note({ event: 'browser-home-not-saved', code: error?.code || 'error' }); }
    note({ event: 'browser-home', browser: record.browser, profile: record.profileDirectory, how });
    return record;
  }
  async function waitConnected(ms) {
    const until = now() + ms;
    for (;;) {
      // Connected: whatever SynaBun opened did its part (or was not needed); a later disconnect is handled afresh.
      if (bridge.status().connected) { opened = null; return true; }
      const left = until - now();
      if (left <= 0) return false;
      await sleep(Math.min(pollMs, left));
    }
  }
  /** The profile to start for the current pairing: { target } or a refusal ({ reason, error }). Never a guess. */
  async function resolveTarget(pairedAt) {
    const all = await list(), on = all.filter(home => home.enabled);
    const record = readRecord();
    if (record && record.pairedAt === pairedAt) {
      const match = all.find(home => sameHome(home, record));
      if (match?.enabled) return { target: match };
      if (match) return { reason: 'disabled', target: match, error: `SynaBun Browser Bridge is turned off in ${describeHome(match)}, the profile it is paired in. Turn it on at ${extensionsPage(match)} in that profile, then retry.` };
      return { reason: 'missing', error: `SynaBun Browser Bridge is no longer installed in ${describeHome(record)}, the profile it was paired in, so SynaBun did not start any browser. Set it up again in SynaBun Settings → Browser (Connect your browser), then retry.` };
    }
    if (on.length === 1) return { target: on[0] };
    if (on.length > 1) {
      return { reason: 'ambiguous', error: `SynaBun Browser Bridge is installed in ${on.length} browser profiles (${on.map(describeHome).join('; ')}) and SynaBun has not seen yet which one is paired, so it started none of them. Open the paired one yourself once: SynaBun remembers it and starts it by itself from then on.` };
    }
    const off = all.filter(home => !home.enabled);
    if (off.length) return { reason: 'disabled', error: `SynaBun Browser Bridge is turned off in ${off.map(describeHome).join('; ')}. Turn it on at ${extensionsPage(off[0])} in the profile it is paired in, then retry.` };
    return { reason: 'unknown', error: `The AI browser is not open, and SynaBun could not find SynaBun Browser Bridge in a profile of a browser it can start by itself (${STARTABLE}), so it started nothing. Open the browser and profile the extension is paired in yourself, then retry.` };
  }
  async function attempt(pairedAt) {
    const found = await resolveTarget(pairedAt);
    if (bridge.status().connected) return { ok: true };
    if (!found.target || found.reason) return { ok: false, reason: found.reason, error: found.error, ...(found.target ? { target: found.target } : {}) };
    const target = found.target, described = describeHome(target);
    const state = await stateOf(target);
    if (state === 'unknown') {
      // Not known to run or to be stopped: nothing is started and no window is opened on a guess. Its worker may reconnect.
      current = { target, phase: 'waiting-running' };
      if (await waitConnected(runningWaitMs)) return { ok: true, target };
      return { ok: false, reason: 'running', target, error: `${described} may be running, but SynaBun Browser Bridge did not reconnect within ${seconds(runningWaitMs)}, and SynaBun could not tell whether the browser runs, so it neither started it nor opened a window. Open a window of that profile (or click the extension's icon there to wake it) and check at ${extensionsPage(target)} that the extension is on; then retry.` };
    }
    if (state === 'running') return openWindow(target, pairedAt);
    // Stopped: whatever SynaBun opened before went with the browser.
    opened = null;
    let plan;
    try { plan = launchPlanFor(platform, target); }
    catch { return { ok: false, reason: 'launch-failed', target, error: `SynaBun cannot start ${described} by itself on this computer (no program to start was found). Open it yourself, then retry.` }; }
    current = { target, phase: 'launching' };
    note({ event: 'browser-launch', browser: target.browser, profile: target.profileDirectory });
    try { await launch(plan); }
    catch (error) {
      note({ event: 'browser-launch-failed', browser: target.browser, profile: target.profileDirectory, code: error?.code || 'error' });
      return { ok: false, reason: 'launch-failed', target, error: `The AI browser was closed, and SynaBun could not start ${described}${error?.message ? ` (${String(error.message).slice(0, 160)})` : ''}. Open it yourself, then retry.` };
    }
    // The start opened a window of that profile: no other is opened for it until the bridge connects.
    opened = { pairedAt, userDataDir: target.userDataDir, profileDirectory: target.profileDirectory, browser: target.browser, how: 'launched', at: now() };
    current = { target, phase: 'waiting' };
    if (await waitConnected(launchWaitMs)) {
      if (bridge.status().pairedAt === pairedAt) remember(target, pairedAt, 'launched');
      note({ event: 'browser-launch-connected', browser: target.browser, profile: target.profileDirectory });
      return { ok: true, target, launched: true };
    }
    note({ event: 'browser-launch-timeout', browser: target.browser, profile: target.profileDirectory, waitedMs: launchWaitMs });
    return { ok: false, reason: 'timeout', target, error: `The AI browser was closed. SynaBun started ${described} and waited ${seconds(launchWaitMs)}, but SynaBun Browser Bridge did not connect. Check at ${extensionsPage(target)} in that profile that the extension is on, and in SynaBun Settings → Browser that it is still paired; then retry.` };
  }
  /**
   * The paired browser runs but its bridge is not connected: on macOS the browser keeps running after its last window
   * is closed, and it may have windows of other profiles only. One window of the paired profile is opened in it (never a
   * second browser), unless SynaBun opened one (or started the browser) before and the bridge has not connected since.
   */
  async function openWindow(target, pairedAt) {
    const described = describeHome(target);
    const page = extensionsPage(target);
    if (opened && opened.pairedAt === pairedAt && sameHome(opened, target)) {
      // A window of that profile was opened and the extension did not connect from it: another window changes nothing.
      current = { target, phase: 'waiting-running' };
      if (await waitConnected(runningWaitMs)) return { ok: true, target };
      const before = opened.how === 'launched' ? 'started it with that profile' : 'opened a window of that profile';
      return { ok: false, reason: 'running', target, error: `${described} is running. SynaBun ${before} ${ago(now() - opened.at)} ago, but SynaBun Browser Bridge has not connected since, and it did not reconnect within ${seconds(runningWaitMs)} now, so SynaBun did not open another window. Check at ${page} in that profile that the extension is on, and in SynaBun Settings → Browser that it is still paired (if you closed that window, open a window of that profile yourself); then retry.` };
    }
    // Right after SynaBun started, the extension of an open window reconnects by itself: no window is opened for that.
    const grace = seenConnection ? 0 : startedAt + reconnectGraceMs - now();
    if (grace > 0) {
      current = { target, phase: 'waiting-running' };
      if (await waitConnected(grace)) return { ok: true, target };
      // The owner may have paused the bridge, unpaired it or chosen another connection mode meanwhile: nothing then.
      const status = bridge.status();
      if (!status.paired) return { ok: false, reason: 'unpaired' };
      if (status.paused) return { ok: false, reason: 'paused' };
      if (!isActive()) return { ok: false, reason: 'inactive' };
    }
    let plan;
    try { plan = windowPlanFor(platform, target); }
    catch { return { ok: false, reason: 'window-failed', target, error: `${described} is running but SynaBun Browser Bridge is not connected, and SynaBun cannot open a window of that profile by itself on this computer (no program to start was found). Open a window of that profile yourself, then retry.` }; }
    current = { target, phase: 'opening-window' };
    note({ event: 'browser-window', browser: target.browser, profile: target.profileDirectory });
    try { await launch(plan); }
    catch (error) {
      note({ event: 'browser-window-failed', browser: target.browser, profile: target.profileDirectory, code: error?.code || 'error' });
      return { ok: false, reason: 'window-failed', target, error: `${described} is running but SynaBun Browser Bridge is not connected, and SynaBun could not open a window of that profile${error?.message ? ` (${String(error.message).slice(0, 160)})` : ''}. Open a window of that profile yourself, then retry.` };
    }
    opened = { pairedAt, userDataDir: target.userDataDir, profileDirectory: target.profileDirectory, browser: target.browser, how: 'window', at: now() };
    current = { target, phase: 'waiting-window' };
    if (await waitConnected(launchWaitMs)) {
      if (bridge.status().pairedAt === pairedAt) remember(target, pairedAt, 'window');
      note({ event: 'browser-window-connected', browser: target.browser, profile: target.profileDirectory });
      return { ok: true, target, windowOpened: true };
    }
    note({ event: 'browser-window-timeout', browser: target.browser, profile: target.profileDirectory, waitedMs: launchWaitMs });
    return { ok: false, reason: 'window-timeout', target, error: `${described} is running but SynaBun Browser Bridge was not connected, so SynaBun opened a window of that profile and waited ${seconds(launchWaitMs)}, but the extension did not connect. SynaBun does not open another window: check at ${page} in that profile that the extension is on, and in SynaBun Settings → Browser that it is still paired; then retry.` };
  }
  function pending() {
    const target = current?.target;
    return { ok: false, reason: 'pending', ...(target ? { target } : {}),
      error: `${target ? `SynaBun is ${PHASE_WORDS[current.phase] || 'waiting for'} ${describeHome(target)}` : 'SynaBun is looking for the AI browser'} for SynaBun Browser Bridge; nothing ran yet. Call the browser tool again in a moment.` };
  }
  async function ensure({ waitMs = Infinity } = {}) {
    const status = bridge.status();
    if (status.connected) return { ok: true };
    if (!status.paired) return { ok: false, reason: 'unpaired' };
    if (status.paused) return { ok: false, reason: 'paused' };
    // Another connection mode is the default now (an extension session left from before): nothing is started for it.
    if (!isActive()) return { ok: false, reason: 'inactive' };
    if (!inflight) {
      // A failed attempt answers for a while: callers that keep asking get it without a launch and a wait each.
      if (lastFailure && lastFailure.pairedAt === status.pairedAt && now() - lastFailure.at < failureHoldMs) return lastFailure.outcome;
      const pairedAt = status.pairedAt;
      const shared = attempt(pairedAt)
        .catch(error => ({ ok: false, reason: 'launch-failed', error: `SynaBun could not start the AI browser (${String(error?.message || error).slice(0, 160)}).` }))
        .then(outcome => { lastFailure = outcome.ok ? null : { at: now(), pairedAt, outcome }; return outcome; })
        .finally(() => { if (inflight === shared) { inflight = null; current = null; } });
      inflight = shared;
    }
    const mine = inflight;
    if (!Number.isFinite(waitMs)) return mine;
    let timer = null;
    const waited = new Promise(resolve => {
      const left = Math.max(0, waitMs);
      if (!left) { resolve(null); return; }
      timer = setTimeout(() => resolve(null), left); timer.unref?.();
    });
    const outcome = await Promise.race([mine, waited]);
    if (timer) clearTimeout(timer);
    if (outcome) return outcome;
    return bridge.status().connected ? { ok: true } : pending();
  }
  /** Which profile is connected now, from the browsers' own files: kept for this pairing when exactly one can be. */
  async function learn(connectedAt = now()) {
    const status = bridge.status();
    if (!status.connected || !status.paired) return null;
    let pool = (await list()).filter(home => home.enabled);
    const brands = brandCandidates(status.capabilities);
    if (brands) pool = pool.filter(home => brands.includes(home.browser));
    const states = await Promise.all(pool.map(stateOf));
    pool = pool.filter((_, i) => states[i] !== 'stopped');
    if (pool.length > 1) {
      // The extension writes its storage as it connects: the profile written at that moment is the one that connected.
      const fresh = pool.filter(home => Number.isFinite(home.lastWrite) && home.lastWrite >= connectedAt - LEARN_WRITE_SLACK_MS);
      if (fresh.length === 1) pool = fresh;
    }
    if (pool.length !== 1) { note({ event: 'browser-home-unknown', candidates: pool.length }); return null; }
    if (!bridge.status().connected || bridge.status().pairedAt !== status.pairedAt) return null;
    return remember(pool[0], status.pairedAt, 'connected');
  }
  return {
    ensure,
    learn,
    resolveTarget: async () => resolveTarget(bridge.status().pairedAt),
    /** The bridge's onConnected: a failed attempt no longer holds, and the connected profile is looked up shortly. */
    connected() {
      lastFailure = null; opened = null; seenConnection = true;
      const at = now();
      schedule(() => { learn(at).catch(() => {}); }, learnDelayMs);
    },
    /** Diagnostics: the attempt under way and the profile kept for the pairing (no secret is in either). */
    status: () => ({ attempt: current ? { phase: current.phase, browser: current.target?.browser, profile: current.target?.profileDirectory } : null,
      lastFailure: lastFailure ? { at: lastFailure.at, reason: lastFailure.outcome.reason } : null, home: readRecord(),
      opened: opened ? { browser: opened.browser, profile: opened.profileDirectory, how: opened.how, at: opened.at } : null }),
  };
}
