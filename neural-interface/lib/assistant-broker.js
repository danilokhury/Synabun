import { fromAutomationBrowser } from './page-session.js';

// Neither a role, an MCP session id nor an unregistered (or grace) terminal is a grant.
export function brokerCaller(headers, { runtime, dispatcher, terminalTokens }) {
  if (headers['cf-connecting-ip']) return null;
  const credential = headers['x-synabun-brain-token'];
  if (credential) {
    const id = runtime?.sessionForBrainCredential(credential);
    return id ? runtime.brokerContext(id) : null;
  }
  const id = headers['x-synabun-terminal'];
  const token = headers['x-synabun-terminal-token'];
  if (!id || !token || terminalTokens.verdict(id, token).status !== 'verified') return null;
  const worker = dispatcher?.brokerContext(id);
  if (!worker || (worker.sessionId && runtime?.brokerParentAllowed?.(worker.sessionId) !== true)) return null;
  return worker;
}

export function brokerRoute({ host, skills, external, pageSession, guest = () => false }) {
  return async (req, res) => {
    const current = () => brokerCaller(req.headers, host());
    const refused = () => res.status(403).json({ error: 'Broker unavailable for this caller or turn.' });
    try {
      if (guest(req) || fromAutomationBrowser(pageSession, req)) return refused();
      const caller = current();
      if (!caller) return refused();
      if (caller.role === 'assistant' && !caller.plan && !caller.routed) {
        return res.status(403).json({ error:'A local route is required. Follow the current route decision or call agent_route first.' });
      }
      if (external && ['find_tool','call_tool'].includes(req.body?.action)) {
        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const release = caller.track?.(controller);
        try {
          const reply = await external.run(caller, req.body, current, controller.signal);
          if (!res.destroyed) res.status(reply.error ? 403 : 200).json(reply);
        } finally { release?.(); }
        return;
      }
      const result = await skills.run(caller, req.body);
      const after = current();
      if (!after || after.id !== caller.id || after.role !== caller.role || after.accountId !== caller.accountId || after.provider !== caller.provider || after.generation !== caller.generation || after.turn !== caller.turn || after.cwd !== caller.cwd ||
          (after.role === 'assistant' && !after.plan && !after.routed)) return refused();
      // Only the operation name goes to session telemetry. Never record the query or skill contents.
      if (req.body?.action === 'load_skill' || req.body?.action === 'search_skills') caller.record?.(req.body.action, 'completed');
      res.json(result);
    } catch {
      res.status(403).json({ error: 'Unavailable. Check the name, file, access and scan in Skills Studio.' });
    }
  };
}
