import { isAbsolute } from 'node:path';
import { GATE_IDS } from '../../video-studio/contracts.js';

export function gateNextStep(code: unknown, gate: unknown, relayed = false) {
  const name = GATE_IDS.find(id => id === gate);
  if (code === 'GATE_OPEN' && name) {
    return `Use video_review gate_open for the ${name} gate. If it is open, show the review to the owner. Retry after approval.`;
  }
  if (code === 'OWNER_REQUIRED' && relayed) {
    return `End your turn with needs_input so the owner can answer the ${name ?? 'open'} gate on the card.`;
  }
}

type RecordView = Record<string, unknown>;
function isRecord(value: unknown): value is RecordView {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const records = (value: unknown): RecordView[] => Array.isArray(value) ? value.filter(isRecord) : [];

export function studioResult(value: unknown, isError = false, operation?: string) {
  const content = [{ type: 'text' as const, text: typeof value === 'string' ? value : JSON.stringify(value) }];
  if (isError) return { content, isError: true };
  if (!isRecord(value)) return { content };

  const paths = new Set<string>();
  const addPath = (path: unknown) => {
    if (typeof path === 'string' && isAbsolute(path) && !/[\r\n\0]/.test(path)) paths.add(path);
  };
  if (operation?.startsWith('review.gate_')) {
    for (const gate of value.gates ? records(value.gates) : [value]) {
      addPath(gate.sheetPath);
      addPath(gate.proxyPath);
      for (const row of records(gate.rows)) {
        for (const candidate of records(row.candidates)) addPath(candidate.filmstripPath);
      }
    }
  } else if (operation === 'render.list') {
    for (const render of records(value.renders)) addPath(render.path);
  } else if (operation?.startsWith('project.job')) {
    const guidance = new Set<string>();
    for (const job of value.jobs ? records(value.jobs) : [value]) {
      if (isRecord(job.result)) addPath(job.result.path);
      if (isRecord(job.error)) {
        const next = gateNextStep(job.error.code, job.error.gate);
        if (next) guidance.add(next);
      }
    }
    for (const text of guidance) content.push({ type: 'text', text });
  }
  // Keep the first block parseable by existing MCP clients. The worker copies this section into its run result.
  if (paths.size) content.push({ type: 'text', text: ['media:', ...Array.from(paths, path => '- ' + path)].join('\n') });
  return { content };
}
