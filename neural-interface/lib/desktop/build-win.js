// Builds the Windows desktop helper (helper/win/SynabunDesktop.cs) on the
// user's PC with the C# compiler that is part of Windows — the .NET Framework 4
// csc.exe in %WINDIR%\Microsoft.NET — and caches the program by content hash,
// exactly as build.js does for the macOS helper:
//   <dataHome>\bin\synabun-desktop-<hash>.exe   hash = source + flags + compiler + arch + protocol
//   <dataHome>\bin\.build.lock                  one build at a time (stale after the build timeout)
//   <dataHome>\data\desktop\build.log           every compile's output
//
// Nothing is installed and nothing is downloaded: .NET Framework 4.6 or newer
// (and so csc.exe and the UI Automation assemblies in its WPF folder) is a
// component of every Windows 10 and 11. That compiler speaks C# 5, which is the
// language level the helper is written in.
//
// The same four entry points as build.js (detectToolchain, compileHelper,
// resolveHelperBinary, installToolchain), so the desktop service drives either
// platform through one `build` object. All process execution goes through
// `execFileImpl(file, args, options)` → Promise<{stdout, stderr}>, so tests
// never touch a real compiler (and run on any host).

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises';
import { basename, join, win32 as winPath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDataHome } from '../../../lib/paths.js';
import {
  acquireBuildLock, appendBuildLog, collectGarbage, defaultExecFile, errorText, firstLine, isExecutable, sourceHash,
} from './build.js';
import { ERROR_CODES, PROTOCOL_VERSION, helperError } from './protocol.js';

export const WIN_HELPER_SOURCE_PATH = fileURLToPath(new URL('./helper/win/SynabunDesktop.cs', import.meta.url));
export const WIN_HELPER_BINARY_PREFIX = 'synabun-desktop-';
export const WIN_DEFAULT_COMPILE_TIMEOUT_MS = 90000;
/** The .NET Framework 4.x line: every 4.x release installs in place under this one folder name. */
export const DOTNET_FRAMEWORK_DIR = 'v4.0.30319';
/** Assemblies the helper references besides the compiler's defaults. The first three live in the framework's WPF folder. */
export const WIN_HELPER_REFERENCES = Object.freeze(['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll', 'System.Drawing.dll']);

// A console program: spawned with windowsHide it gets no window, and its stdio
// are the pipes the manager reads. anycpu runs as the machine's own
// architecture (x64, or ARM64 with .NET Framework 4.8.1).
// The source is UTF-8 without a byte-order mark, and says so: the compiler would otherwise read it in the PC's own code page.
const BASE_FLAGS = Object.freeze(['/nologo', '/optimize+', '/debug-', '/target:exe', '/platform:anycpu', '/warn:1', '/utf8output', '/codepage:65001']);
const KEEP_BINARIES = 2;
const LOG_TAIL_CHARS = 8 * 1024;
const HASH_RE = /^[0-9a-f]{16}$/;
const WIN_BINARY_NAME_RE = /^synabun-desktop-([0-9a-f]{16})\.exe$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Flags that shape the program (and therefore the hash). Paths are excluded. */
export function winCompileFlags() {
  return [...BASE_FLAGS, ...WIN_HELPER_REFERENCES.map((name) => `/r:${name}`)];
}

/**
 * Where csc.exe can be, best first for the machine: the 64-bit framework on a
 * 64-bit Windows (an ARM64 PC has FrameworkArm64 with 4.8.1, and Framework64
 * for x64 programs), the 32-bit one everywhere.
 */
export function cscCandidates({ env = process.env, arch = process.arch } = {}) {
  const root = env?.SystemRoot || env?.SYSTEMROOT || env?.windir || env?.WINDIR || 'C:\\Windows';
  const flavours = arch === 'arm64' ? ['FrameworkArm64', 'Framework64', 'Framework'] : arch === 'ia32' ? ['Framework'] : ['Framework64', 'Framework'];
  return flavours.map((flavour) => {
    const dir = winPath.join(root, 'Microsoft.NET', flavour, DOTNET_FRAMEWORK_DIR);
    return { flavour, dir, csc: winPath.join(dir, 'csc.exe'), wpfDir: winPath.join(dir, 'WPF') };
  });
}

/** "Microsoft (R) Visual C# Compiler version 4.8.9232.0" → the version line and its number. */
export function parseCscBanner(text) {
  const lines = String(text || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const line = lines.find((l) => /C#.*Compiler/i.test(l)) || null;
  const version = line?.match(/version\s+([\d.]+)/i)?.[1] || null;
  return { compilerVersion: line, version };
}

/** Windows refused to run a program: the error codes of a blocked CreateProcess. */
function blockedBySystem(err) {
  return /^(EACCES|EPERM|UNKNOWN)$/.test(String(err?.code || ''));
}

/**
 * → { compiler, csc, swiftc:false, path, version, compilerVersion, arch, frameworkDir, wpfDir,
 *     needsToolchain?, blocked?, error? }
 * `compiler` is true when the helper can be built here. `blocked` means the
 * compiler is present but Windows would not run it (a policy, not a missing part).
 */
export async function detectToolchain({
  execFileImpl = defaultExecFile,
  existsImpl = existsSync,
  env = process.env,
  arch = process.arch,
  platform = process.platform,
} = {}) {
  const base = { compiler: false, csc: false, swiftc: false, path: null, version: null, compilerVersion: null, arch, frameworkDir: null, wpfDir: null };
  if (platform !== 'win32') return { ...base, error: 'this is the Windows desktop helper' };
  const found = cscCandidates({ env, arch }).find((candidate) => existsImpl(candidate.csc));
  if (!found) {
    return { ...base, needsToolchain: true, error: `csc.exe was not found under ${winPath.join(env?.SystemRoot || env?.windir || 'C:\\Windows', 'Microsoft.NET')} (.NET Framework 4 is missing or switched off)` };
  }
  const missing = WIN_HELPER_REFERENCES.slice(0, 3).find((name) => !existsImpl(winPath.join(found.wpfDir, name)));
  if (missing) {
    return { ...base, path: found.csc, frameworkDir: found.dir, needsToolchain: true, error: `${missing} was not found in ${found.wpfDir} (the UI Automation assemblies of .NET Framework 4)` };
  }
  // The 4.x compiler has no --version: without input it prints its banner and
  // fails with CS2008 (exit 1), which is the answer we want.
  let banner = '';
  try {
    const r = await execFileImpl(found.csc, [], { timeout: 20000, windowsHide: true });
    banner = `${r.stdout || ''}\n${r.stderr || ''}`;
  } catch (err) {
    banner = `${err?.stdout || ''}\n${err?.stderr || ''}`;
    if (blockedBySystem(err) || !banner.trim()) {
      return { ...base, path: found.csc, frameworkDir: found.dir, wpfDir: found.wpfDir, blocked: blockedBySystem(err), error: `csc.exe could not be run: ${firstLine(errorText(err)) || err?.code || 'unknown error'}` };
    }
  }
  const { compilerVersion, version } = parseCscBanner(banner);
  if (!compilerVersion) {
    return { ...base, path: found.csc, frameworkDir: found.dir, wpfDir: found.wpfDir, error: `csc.exe did not identify itself: ${firstLine(banner) || 'no output'}` };
  }
  return { compiler: true, csc: true, swiftc: false, path: found.csc, version, compilerVersion, arch, frameworkDir: found.dir, wpfDir: found.wpfDir };
}

export function winHelperBinaryPath({ dataHome = getDataHome(), hash }) {
  if (!HASH_RE.test(String(hash))) throw new TypeError(`winHelperBinaryPath: invalid hash '${hash}'`);
  return join(dataHome, 'bin', `${WIN_HELPER_BINARY_PREFIX}${hash}.exe`);
}

/** The hash embedded in a cached helper's file name, or null. */
export function winHashFromBinaryPath(path) {
  return basename(String(path || '').replace(/\\/g, '/')).match(WIN_BINARY_NAME_RE)?.[1] || null;
}

async function renameWithRetry(from, to, attempts = 5) {
  // An antivirus scan may hold the fresh file for a moment.
  for (let i = 0; ; i++) {
    try { await rename(from, to); return; } catch (err) {
      if (i >= attempts - 1 || !/^(EBUSY|EPERM|EACCES)$/.test(String(err?.code || ''))) throw err;
      await sleep(200 * (i + 1));
    }
  }
}

/**
 * Compiles the helper for the current hash:
 *   csc.exe /nologo /optimize+ /debug- /target:exe /platform:anycpu /warn:1 /utf8output /codepage:65001
 *     /r:UIAutomationClient.dll /r:UIAutomationTypes.dll /r:WindowsBase.dll /r:System.Drawing.dll
 *     /lib:<framework>\WPF /out:<tmp> <src>
 * then an atomic rename into place and GC of older programs.
 * → { path, hash, durationMs, logTail, compilerVersion, cached? }
 * Throws helperError('HELPER_UNAVAILABLE', …, { needsToolchain } | { blocked } | { stage, logTail }).
 */
export async function compileHelper({
  dataHome = getDataHome(),
  log = () => {},
  execFileImpl = defaultExecFile,
  existsImpl = existsSync,
  timeoutMs = WIN_DEFAULT_COMPILE_TIMEOUT_MS,
  onProgress = () => {},
  sourcePath = WIN_HELPER_SOURCE_PATH,
  env = process.env,
  arch = process.arch,
  platform = process.platform,
  toolchain: knownToolchain = null,
  lockPollMs = 250,
} = {}) {
  const started = Date.now();
  const progress = (stage, extra = {}) => {
    try { onProgress({ stage, ...extra }); } catch {}
  };

  progress('toolchain');
  const toolchain = knownToolchain?.compiler ? knownToolchain : await detectToolchain({ execFileImpl, existsImpl, env, arch, platform });
  if (!toolchain.compiler) {
    throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, toolchain.blocked
      ? 'Windows did not let the C# compiler run, so the desktop helper cannot be built'
      : 'the C# compiler of .NET Framework 4 (csc.exe) is required to build the desktop helper', {
      needsToolchain: !toolchain.blocked && platform === 'win32', blocked: !!toolchain.blocked, toolchain,
    });
  }

  const source = await readFile(sourcePath, 'utf8');
  const flags = winCompileFlags();
  const hash = sourceHash({ source, flags, compilerVersion: toolchain.compilerVersion, arch, protocolVersion: PROTOCOL_VERSION });
  const binDir = join(dataHome, 'bin');
  const finalPath = winHelperBinaryPath({ dataHome, hash });
  await mkdir(binDir, { recursive: true });

  progress('lock');
  const release = await acquireBuildLock(join(binDir, '.build.lock'), {
    staleMs: timeoutMs, waitMs: timeoutMs + 5000, pollMs: lockPollMs, log,
  });
  try {
    if (await isExecutable(finalPath)) {
      return { path: finalPath, hash, durationMs: Date.now() - started, logTail: '', compilerVersion: toolchain.compilerVersion, cached: true };
    }
    const tmpPath = join(binDir, `.${WIN_HELPER_BINARY_PREFIX}${hash}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
    const args = [...flags, `/lib:${toolchain.wpfDir}`, `/out:${tmpPath}`, sourcePath];

    progress('compile', { hash });
    log(`[desktop-build] compiling the desktop helper (${hash})`);
    const compileStarted = Date.now();
    let output = '';
    let failure = null;
    try {
      const r = await execFileImpl(toolchain.path, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
      output = [r.stdout, r.stderr].filter(Boolean).join('\n');
    } catch (err) {
      failure = err;
      output = errorText(err);
    }
    const compileMs = Date.now() - compileStarted;
    const logTail = output.length > LOG_TAIL_CHARS ? output.slice(-LOG_TAIL_CHARS) : output;
    await appendBuildLog(dataHome, [
      `[${new Date().toISOString()}] ${failure ? 'FAILED' : 'ok'} hash=${hash} ${compileMs}ms ${toolchain.compilerVersion || ''}`,
      `> ${toolchain.path} ${args.join(' ')}`,
      output.trimEnd(),
      '',
      '',
    ].join('\n'));

    if (failure) {
      await unlink(tmpPath).catch(() => {});
      const timedOut = failure.killed || failure.signal === 'SIGTERM';
      const blocked = blockedBySystem(failure);
      throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, blocked
        ? 'Windows did not let the C# compiler run, so the desktop helper cannot be built'
        : `the desktop helper failed to compile${timedOut ? ` (timed out after ${timeoutMs} ms)` : ''}`, {
        stage: 'compile', hash, exitCode: typeof failure.code === 'number' ? failure.code : null, timedOut: !!timedOut, blocked, cause: typeof failure.code === 'string' ? failure.code : undefined, logTail,
      });
    }
    if (!(await stat(tmpPath).catch(() => null))?.isFile()) {
      // csc said ok and the file is not there: something removed it as it was written.
      throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, 'the compiler reported success but the helper is not on disk (an antivirus may have removed it)', { stage: 'compile', hash, blocked: true, logTail });
    }

    progress('install', { path: finalPath });
    await chmod(tmpPath, 0o755).catch(() => {}); // nothing to set on Windows; keeps the cache check the same on every host
    await renameWithRetry(tmpPath, finalPath);
    const removed = await collectGarbage(binDir, { keep: KEEP_BINARIES, protect: finalPath, staleTmpMs: timeoutMs, nameRe: WIN_BINARY_NAME_RE });
    if (removed.length) log(`[desktop-build] removed ${removed.length} old helper program${removed.length === 1 ? '' : 's'}`);
    progress('done', { path: finalPath, hash });
    return { path: finalPath, hash, durationMs: Date.now() - started, logTail, compilerVersion: toolchain.compilerVersion };
  } finally {
    await release();
  }
}

/**
 * The helper program to spawn:
 *   1. env SYNABUN_DESKTOP_HELPER_PATH (must exist)          → { path, hash, source:'env' }
 *   2. <dataHome>\bin\synabun-desktop-<current hash>.exe     → { …, source:'cache' }
 *   3. compile when compile:true                            → { …, source:'compiled' }
 *   4. else helperError('HELPER_UNAVAILABLE', …, { needsCompile | needsToolchain | blocked })
 * Hosts other than Windows get helperError('UNSUPPORTED').
 */
export async function resolveHelperBinary({
  dataHome = getDataHome(),
  compile = false,
  env = process.env,
  execFileImpl = defaultExecFile,
  existsImpl = existsSync,
  log = () => {},
  onProgress = () => {},
  timeoutMs = WIN_DEFAULT_COMPILE_TIMEOUT_MS,
  sourcePath = WIN_HELPER_SOURCE_PATH,
  arch = process.arch,
  platform = process.platform,
} = {}) {
  const override = env?.SYNABUN_DESKTOP_HELPER_PATH;
  if (override) {
    if (!existsImpl(override)) {
      throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, `SYNABUN_DESKTOP_HELPER_PATH points to a missing file: ${override}`, { override });
    }
    return { path: override, hash: winHashFromBinaryPath(override), source: 'env' };
  }
  if (platform !== 'win32') {
    throw helperError(ERROR_CODES.UNSUPPORTED, 'this is the Windows desktop helper', { platform });
  }
  const toolchain = await detectToolchain({ execFileImpl, existsImpl, env, arch, platform });
  if (!toolchain.compiler) {
    throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, toolchain.blocked
      ? 'Windows did not let the C# compiler run, so the desktop helper cannot be built'
      : 'the C# compiler of .NET Framework 4 (csc.exe) is required to build the desktop helper', {
      needsToolchain: !toolchain.blocked, blocked: !!toolchain.blocked, toolchain,
    });
  }
  const source = await readFile(sourcePath, 'utf8');
  const hash = sourceHash({ source, flags: winCompileFlags(), compilerVersion: toolchain.compilerVersion, arch, protocolVersion: PROTOCOL_VERSION });
  const path = winHelperBinaryPath({ dataHome, hash });
  if (await isExecutable(path)) return { path, hash, source: 'cache', toolchain };
  if (!compile) {
    throw helperError(ERROR_CODES.HELPER_UNAVAILABLE, 'the desktop helper has not been built yet', { needsCompile: true, hash, toolchain });
  }
  const built = await compileHelper({ dataHome, log, execFileImpl, existsImpl, timeoutMs, onProgress, sourcePath, env, arch, platform, toolchain });
  return { ...built, source: 'compiled', toolchain };
}

/**
 * There is nothing to download on Windows: the compiler is a Windows feature.
 * Opens "Turn Windows features on or off" (OptionalFeatures.exe), where
 * ".NET Framework 4.8 Advanced Services" is switched on.
 * → { started:true } | { started:false, error }
 */
export async function installToolchain({ spawnImpl = spawn, env = process.env } = {}) {
  try {
    const root = env?.SystemRoot || env?.windir || 'C:\\Windows';
    const child = spawnImpl(winPath.join(root, 'System32', 'OptionalFeatures.exe'), [], { stdio: 'ignore', detached: true, windowsHide: false });
    child?.on?.('error', () => {});
    child?.unref?.();
    return { started: true };
  } catch (err) {
    return { started: false, error: firstLine(errorText(err)) || 'Windows Features could not be opened' };
  }
}
