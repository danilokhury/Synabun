import { z } from 'zod';
import { GATE_IDS } from '../../video-studio/contracts.js';
import { asset, common, local } from './schema.js';

export const review = {
  name: 'review',
  description: "Make sheets and filmstrips, score candidates, open a gate or read its status. " +
    "To relay a decision, show the sheet's path or proxy and ask the owner with choice (1 to 3 questions, 2 to 4 options each). " +
    "Offer “Approve the picks”, “Another round”, or “Let me choose”. For row choices ask in groups of three, " +
    "then use gate_answer with the owner's answer and the revision shown. Without elicitation, end your turn asking the owner. " +
    "For gateSource owner, end with needs_input so the owner answers on the card. Include returned media: lines in your run result.",
  schema: {
    ...common,
    action: z.enum(['sheet', 'filmstrip', 'score', 'gate_open', 'gate_status', 'gate_answer']),
    clipId: local('clip').optional(),
    rows: z.union([
      z.array(z.array(z.object({ assetId: asset, seconds: z.number().nonnegative().optional(), segmentId: local('segment').optional() }).strict())),
      z.array(z.string().min(1)).nonempty(),
    ]).optional().describe('Pass cell rows for a sheet, or the IDs of the rows to regenerate for another round.'),
    subject: z.string().optional(),
    candidate: z.string().optional(),
    model: z.string().optional(),
    scores: z.object({ style: z.number().min(0).max(1).optional(), continuity: z.number().min(0).max(1).optional(), brief: z.number().min(0).max(1).optional() }).strict().optional(),
    pick: z.boolean().optional(),
    reason: z.string().optional(),
    gate: z.enum(GATE_IDS).optional().describe('Required for gate_open and gate_answer. Omit for gate_status to list gates.'),
    state: z.enum(['approved', 'another-round']).optional(),
    answers: z.record(z.string(), z.string()).optional().describe('Row ID to chosen candidate ID.'),
    cells: z.array(z.string().regex(/^[A-Z]+[1-9]\d*$/)).nonempty().optional().describe('Sheet labels such as A2 and B1, in place of answers.'),
    notes: z.record(z.string(), z.string()).optional().describe('Notes keyed by row, shot or gate ID.'),
    source: z.literal('agent-relayed').optional(),
  },
};
