import { validateEditAction } from './edit.js';
import { GATE_IDS, isJobId, isProjectId } from '../../video-studio/contracts.js';

export interface StudioArgs {
  action: string; projectId?: string; jobId?: string; surface?: string; sessionId?: string; tabId?: string;
  [key: string]: unknown;
}

// A project's GET selects a view. PATCH changes durable state. Jobs and planning have their own endpoints.
export function studioRoute(tool: string, args: StudioArgs): [string, string] {
  const { projectId, jobId, action } = args;
  if (tool === 'project') {
    if (action === 'list') return ['GET', '/projects'];
    if (action === 'create') return ['POST', '/projects'];
    if ((action === 'job' && jobId) || action === 'job_cancel' || action === 'job_resume') {
      if (!isJobId(jobId)) throw Error('Expected jobId');
      return action === 'job' ? ['GET', '/jobs/' + jobId] : ['POST', '/jobs/' + jobId + '/' + action.slice(4)];
    }
  }
  if (tool === 'surface' && action !== 'choose') {
    if (['list', 'map'].includes(action)) return ['GET', '/surfaces'];
    const surface = args.surface ?? 'all';
    if (!/^[a-z][a-z0-9-]{0,47}$/.test(surface)) throw Error('Invalid surface');
    return ['POST', '/surfaces/' + surface + '/probe'];
  }
  if (!isProjectId(projectId)) throw Error('Expected projectId');
  const path = '/projects/' + projectId;
  if (tool === 'edit') validateEditAction(args);
  if (tool === 'review' && ['gate_open', 'gate_status', 'gate_answer'].includes(action)) {
    const gates = path + '/gates';
    if (action === 'gate_status' && args.gate === undefined) return ['GET', gates];
    const gate = GATE_IDS.find(id => id === args.gate);
    if (!gate) throw Error('Expected gate: ' + GATE_IDS.join(', '));
    if (action === 'gate_status') return ['GET', gates + '/' + gate];
    if (action === 'gate_open') return ['POST', gates + '/' + gate + '/open'];
    if (args.state !== 'approved' && args.state !== 'another-round') throw Error('Expected gate_answer state: approved or another-round');
    if (Array.isArray(args.rows) && !args.rows.every(row => typeof row === 'string')) throw Error('Expected row IDs for gate_answer');
    return ['POST', gates + '/' + gate + '/relayed'];
  }
  if (tool === 'review' && action === 'sheet' && Array.isArray(args.rows) && !args.rows.every(Array.isArray)) {
    throw Error('Expected rows of cells for sheet');
  }
  if (['get', 'show', 'list', 'ledger', 'job', 'history'].includes(action)) return ['GET', path];
  if (tool === 'storyboard' && ['plan', 'replan'].includes(action)) return ['POST', path + '/plan'];
  if (['generate', 'regenerate', 'proxy', 'final', 'analyze', 'filmstrip', 'sheet'].includes(action)) return ['POST', path + '/jobs'];
  return ['PATCH', path];
}
