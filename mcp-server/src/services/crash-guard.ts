/**
 * The MCP server's part in SynaBun's crash reports (lib/crash-process.js at the package root, docs/crash-logs.md).
 *
 * An MCP server on stdio lives as long as one agent session, and its host ends it by force as a matter of course:
 * it keeps no black box (a box nobody closes would read as a crash at every next start). What it does report is an
 * error nothing handled, before it ends, written by its own thread; and Node's own diagnostic report is switched on
 * for a fatal error (V8 out of memory), which a later start of SynaBun reads into a report.
 *
 * SYNABUN_CRASH_REPORTS=off turns it off. Nothing here ever writes to stdout: that is the protocol's.
 */

import { startCrashGuard, type CrashGuard } from '../../../lib/crash-process.js';
import { getDataHome } from '../../../lib/paths.js';
import { SERVER_VERSION } from '../version.js';

/** The guard of this MCP process, or null when crash reports are off or could not start. Never throws. */
export function startMcpCrashGuard({ env = process.env, dataHome = getDataHome() }: { env?: NodeJS.ProcessEnv; dataHome?: string } = {}): CrashGuard | null {
  if (env.SYNABUN_CRASH_REPORTS === 'off') return null;
  try {
    const app = { version: SERVER_VERSION, install: '' };
    return startCrashGuard({ role: 'mcp', dataHome, app, mode: 'none' });
  } catch {
    return null;
  }
}

/**
 * What ends this process after an error nothing handled: the error on stderr, its crash report (unless the session
 * is already ending: an error on the way out is no crash), then exit code 1, as Node does by itself.
 */
export function fatalHandler(guard: CrashGuard | null, { ending = () => false, exit = (code: number) => process.exit(code), log = (...args: unknown[]) => console.error(...args) }: {
  ending?: () => boolean; exit?: (code: number) => void; log?: (...args: unknown[]) => void;
} = {}) {
  return (origin: string) => (error: unknown) => {
    log(`[SynaBun] ${origin}:`, error);
    if (!ending()) {
      try {
        const result = guard?.reportFatal(error, origin);
        if (result?.ok) log(`[SynaBun] Crash report ${result.id}: ${result.textPath || result.jsonPath}`);
      } catch { /* the process ends either way */ }
    }
    exit(1);
  };
}
