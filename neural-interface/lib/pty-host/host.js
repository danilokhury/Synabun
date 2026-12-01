// Dedicated terminal process ("pty-host"). Forked by manager.js with an IPC
// channel; owns every PTY and every terminal WebSocket, so keystroke echo and
// CLI output never wait on the main server's event loop.
//
// Lifetime: dies with the main process (IPC `disconnect`), on SIGTERM/SIGHUP,
// or after a `shutdown` op. SIGINT is ignored — a Ctrl+C in the terminal that
// launched SynaBun reaches the whole process group, and the main server owns
// the orderly shutdown.

import { startCrashGuard } from '../../../lib/crash-process.js';
import { EV, OP } from './protocol.js';

process.title = 'synabun-pty-host';

let config = {};
try { config = JSON.parse(process.env.SYNABUN_PTY_HOST_CONFIG || '{}'); } catch {}

const send = (msg) => {
  if (!process.connected) return;
  try { process.send(msg); } catch {}
};

let core;
const guard = config.crash && startCrashGuard({
  role: 'pty-host', ...config.crash, mode: 'worker', state: () => core?.crashState(),
});
function note(kind, fields) {
  guard?.note(kind, fields);
  if (kind === 'terminal-open' || kind === 'terminal-close') guard?.box?.sampleState();
  // These infrequent transitions must survive an immediate native abort.
  if (['terminal-spawn', 'terminal-open', 'terminal-close', 'kill', 'spawn-error'].includes(kind)) guard?.box?.flushSync();
}
let expected = false;
function fatal(error, origin) {
  if (!expected) {
    // A native addon's message may quote arguments or terminal bytes. Keep only frame locations.
    const safe = new Error('Unhandled terminal host error');
    const frames = [];
    for (const line of String(error?.stack || '').split('\n')) {
      if (!/^\s+at /.test(line)) continue;
      const site = /(?:^|[\\/( ])([\w.+-]+\.(?:[cm]?js|ts|node):\d+:\d+)\)?$/.exec(line);
      if (site) frames.push(`    at ${site[1]}`);
    }
    if (['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError'].includes(error?.name)) safe.name = error.name;
    safe.stack = [safe.toString(), ...frames].join('\n');
    guard?.reportFatal(safe, origin);
  }
  process.exit(1);
}
process.on('exit', code => guard?.end({ clean: expected, code }));

let exiting = false;
function exitSoon(signal = null) {
  if (exiting) return;
  exiting = true;
  guard?.end({ clean: expected, reason: signal || 'disconnect' });
  try { core?.shutdownAll(); } catch {}
  // Let node-pty deliver the hangups before the process goes away.
  setTimeout(() => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
    } else process.exit(0);
  }, 150);
}

process.on('disconnect', () => exitSoon());
process.on('SIGTERM', () => exitSoon('SIGTERM'));
process.on('SIGHUP', () => exitSoon('SIGHUP'));
process.on('SIGINT', () => {});
process.on('uncaughtException', err => fatal(err, 'uncaughtException'));
process.on('unhandledRejection', err => fatal(err, 'unhandledRejection'));

process.on('message', (msg, handle) => {
  if (msg?.op === OP.SHUTDOWN || msg?.op === 'stopping') {
    expected = true;
    guard?.stopping('server-stop');
  }
  core?.handleMessage(msg, handle);
  if (msg?.op === OP.SHUTDOWN) setTimeout(() => exitSoon(), 100);
});

const { createPtyHostCore } = await import('./core.js');
core = createPtyHostCore({ send, config, note: guard ? note : null });
const info = await core.init();
send({ t: EV.READY, pid: process.pid, ...info, node: process.versions.node });
