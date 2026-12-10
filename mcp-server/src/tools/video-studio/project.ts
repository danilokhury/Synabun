import { z } from 'zod';
import { common, object } from './schema.js';

export const project = {
  name: 'project',
  description: "Create and inspect projects, read the quota ledger, and poll, cancel or resume jobs. Poll with the last since cursor.",
  schema: {
    ...common,
    action: z.enum(['create', 'get', 'list', 'update', 'ledger', 'job', 'job_cancel', 'job_resume', 'archive']),
    title: z.string().optional(),
    brief: z.union([z.string(), object]).optional(),
    projectPath: z.string().optional(),
    mode: z.enum(['manual','assisted','auto']).optional(),
    gateSource: z.enum(['owner', 'any']).optional().describe('At creation, owner requires a decision on the card or WhatsApp. Dispatched projects always require the owner.'),
    targetSeconds: z.number().positive().max(120).optional(),
    aspect: z.string().optional(),
    patch: object.optional().describe('Update title, brief or settings.aspect and settings.targetSeconds with expectedRevision.'),
    jobId: z.string().optional(),
    waitSeconds: z.number().min(0).max(40).optional(),
    since: z.number().int().nonnegative().optional().describe('Cursor from the previous job or project jobs response.'),
  },
};
