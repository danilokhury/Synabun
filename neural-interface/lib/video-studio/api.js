import express from 'express';
import { AGENT_HEADERS, ownerRouteGuard, parseCookies, uiOnly } from '../http-guards.js';
import { WORKER_BROWSER_HEADER, WORKER_BROWSER_COOKIE } from '../page-session.js';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { openConfinedStream, readConfinedRange } from '../confined-fs.js';
import { parseStudioArgs } from '../../../mcp-server/dist/tools/video-studio/definitions.js';
import { studioRoute } from '../../../mcp-server/dist/tools/video-studio/routes.js';

const types = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', mp4: 'video/mp4',
  mov: 'video/quicktime', webm: 'video/webm', wav: 'audio/wav', mp3: 'audio/mpeg', m4a: 'audio/mp4', flac: 'audio/flac', ogg: 'audio/ogg' };

async function sendFile(req, res, { root, path }) {
  const { size } = readConfinedRange(root, path);
  res.set({ 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'",
    'Content-Type': types[extname(path).slice(1)] ?? 'application/octet-stream' });
  let start = 0, end = size - 1;
  if (req.headers.range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    if (match && (match[1] || match[2])) {
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    } else start = -1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) {
      return res.status(416).set('Content-Range', 'bytes */' + size).end();
    }
    res.status(206).set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  }
  res.set('Content-Length', String(end - start + 1));
  if (req.method === 'HEAD' || !size) return res.end();
  await pipeline(openConfinedStream(root, path, { start, end }), res);
}

export function createVideoStudioApi({ service, authorize, isGuestRequest, isAutomationBrowser = () => false,
  ownerGuard = ownerRouteGuard({ isGuestRequest, port: process.env.NEURAL_PORT || 3344, requireOrigin: true, ownOriginsOnly: true, refuseCrossSite: true }),
}) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (isGuestRequest(req)) return res.status(403).json({ code: 'GUEST_FORBIDDEN', error: 'Admin only' });
    const binding = authorize(req);
    if (!binding) return res.status(403).json({ code: 'STUDIO_CALLER_REQUIRED',
      error: 'Open the owner page or use a SynaBun MCP session with a verified terminal or session proof.' });
    const marked = req.headers[WORKER_BROWSER_HEADER] !== undefined || parseCookies(req.headers.cookie)?.[WORKER_BROWSER_COOKIE] !== undefined;
    const humanOwner = binding.owner === true && !marked && !isAutomationBrowser(req) &&
      !AGENT_HEADERS.some(name => req.headers[name] !== undefined) && req.headers['x-synabun-brain-token'] === undefined;
    res.locals.studioBinding = { ...binding, humanOwner };
    res.set('Cache-Control', 'no-store');
    next();
  });
  function route(method, path, defaultTool, defaultAction) {
    router[method](path, async (req, res, next) => {
      const controller = new AbortController();
      const close = () => controller.abort();
      res.once('close', close);
      try {
        const { tool = defaultTool, wait, ...input } = method === 'get' ? req.query : req.body ?? {};
        input.action ??= defaultAction;
        for (const [key, value] of Object.entries(req.params)) input[key] = value;
        if (method === 'get') {
          if (wait !== undefined) input.waitSeconds = Number(wait);
          if (input.since !== undefined) input.since = Number(input.since);
        }
        if (tool === 'review' && ['gate_status', 'gate_answer', 'gate_open'].includes(input.action)) throw Error('Use the dedicated gate route');
        const gateSource = input.gateSource;
        if (tool === 'project' && input.action === 'create' && gateSource !== undefined) {
          if (!['owner', 'any'].includes(gateSource)) throw Error('Invalid gateSource');
          delete input.gateSource;
        }
        const args = parseStudioArgs(tool, input);
        if (tool === 'project' && args.action === 'create' && gateSource !== undefined) args.gateSource = gateSource;
        const [verb, expected] = studioRoute(tool, args);
        if (verb !== method.toUpperCase() || expected !== req.path) throw Error('Action does not belong to this route');
        const binding = { ...res.locals.studioBinding, sessionId: args.sessionId, tabId: args.tabId };
        const result = await service.command(tool, args, binding, controller.signal);
        if (!res.destroyed) res.status(result?.jobId && method === 'post' ? 202 : 200).json(result);
      } catch (err) { next(err); }
      finally { res.off('close', close); }
    });
  }
  route('get', '/projects', 'project', 'list');
  route('post', '/projects', 'project', 'create');
  route('get', '/projects/:projectId', 'project', 'get');
  route('patch', '/projects/:projectId', 'project', 'update');
  route('post', '/projects/:projectId/plan', 'storyboard', 'plan');
  route('post', '/projects/:projectId/jobs');
  route('get', '/jobs/:jobId', 'project', 'job');
  route('post', '/jobs/:jobId/cancel', 'project', 'job_cancel');
  route('post', '/jobs/:jobId/resume', 'project', 'job_resume');
  route('get', '/surfaces', 'surface', 'list');
  route('post', '/surfaces/:surface/probe', 'surface', 'probe');
  const gatesPath = '/projects/:projectId/gates';
  function gateRoute(action, source) {
    return async (req, res, next) => {
      try {
        const { projectId, gate } = req.params;
        const binding = res.locals.studioBinding;
        let input = req.method === 'GET' ? req.query : req.body ?? {};
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Expected a gate request object');
        if (source === 'owner-page') {
          if (!binding.humanOwner) return res.status(403).json({ code: 'OWNER_REQUIRED', error: 'Owner page required' });
        } else {
          const { tool, action: bodyAction, source: bodySource, projectId: bodyId, gate: bodyGate, sessionId, tabId, ...rest } = input;
          if (tool !== undefined && tool !== 'review' || bodyAction !== undefined && bodyAction !== action ||
            bodySource !== undefined && (source !== 'agent-relayed' || bodySource !== source) ||
            bodyId !== undefined && bodyId !== projectId || bodyGate !== undefined && bodyGate !== gate) {
            return res.status(400).json({ code: 'INVALID_GATE_ANSWER', error: 'Gate route fields do not match' });
          }
          input = rest;
          Object.assign(binding, { sessionId, tabId });
        }
        if (!source && Object.keys(input).some(k => action !== 'gate_open' || k !== 'expectedRevision')) {
          return res.status(400).json({ code: 'INVALID_GATE_ANSWER', error: 'Unknown gate request field' });
        }
        const result = source ? await service.answerGate(projectId, gate, input, source, binding) :
          await service.command('review', { ...input, projectId, gate, action }, binding);
        res.json(result);
      } catch (err) { next(err); }
    };
  }
  router.get(gatesPath, gateRoute('gate_status'));
  router.get(gatesPath + '/:gate', gateRoute('gate_status'));
  router.post(gatesPath + '/:gate/open', gateRoute('gate_open'));
  router.post(gatesPath + '/:gate/relayed', gateRoute('gate_answer', 'agent-relayed'));
  router.post(gatesPath + '/:gate', uiOnly, ownerGuard, gateRoute('gate_answer', 'owner-page'));
  router.get('/capabilities', (_req, res) => res.json(service.capabilities()));
  for (const collection of ['assets', 'sheets', 'renders']) {
    router.get('/projects/:projectId/' + collection + '/:id', async (req, res, next) => {
      try { await sendFile(req, res, service.file(req.params.projectId, collection, req.params.id)); }
      catch (err) { next(err); }
    });
  }
  router.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    res.status(err.status ?? (err.code === 'ENOENT' ? 404 : 400)).json({ error: err.detail ?? err.message ?? 'Video Studio request failed',
      code: err.code, gate: err.gate, resetText: err.resetText, actualRevision: err.actualRevision });
  });
  return router;
}
