import { effectivePins, getIdentity, terminalHeaders } from '../../services/identity.js';
import { gateNextStep } from './format.js';
import { studioRoute, type StudioArgs } from './routes.js';

export type StudioClient = (tool: string, args: StudioArgs) => Promise<unknown>;

export const callStudio: StudioClient = async (tool, args) => {
  const [method, path] = studioRoute(tool, args);
  const origin = process.env.NEURAL_INTERFACE_URL || 'http://localhost:' + (process.env.NEURAL_PORT || '3344');
  const url = new URL('api/video-studio' + path, origin.replace(/\/?$/, '/'));
  const body = { ...args, tool };
  // Acquisition belongs to the server after it checks the caller and the default AI browser.
  // In particular a generation tool never waits for a browser launch before returning its job.
  const pins = effectivePins(getIdentity());
  if (args.sessionId === undefined && pins.browserSessionId) body.sessionId = pins.browserSessionId;
  if (args.tabId === undefined && pins.browserTabId && (!args.sessionId || args.sessionId === pins.browserSessionId)) {
    body.tabId = pins.browserTabId;
  }
  if (method === 'GET') {
    for (const [key, value] of Object.entries(body)) {
      if (value != null && typeof value !== 'object') url.searchParams.set(key === 'waitSeconds' ? 'wait' : key, String(value));
    }
  }
  const res = await fetch(url, {
    method, headers: { ...terminalHeaders(), 'Content-Type': 'application/json' }, redirect: 'error',
    ...(method === 'GET' ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(120_000),
  });
  const result = await res.json() as { error?: string; reason?: string; code?: string; gate?: string };
  if (!res.ok) {
    const next = gateNextStep(result.code, result.gate ?? args.gate, tool === 'review' && args.action === 'gate_answer');
    throw Error([result.code, result.error, result.reason, next].filter(Boolean).join(' · ') || 'HTTP ' + res.status);
  }
  return result;
};
