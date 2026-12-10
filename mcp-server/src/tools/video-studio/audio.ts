import { z } from 'zod';
import { common } from './schema.js';

export const audio = {
  name: 'audio',
  description: "Import music or narration, analyze beats or set the tempo and first beat manually.",
  schema: {
    ...common,
    action: z.enum(['import', 'analyze', 'set_grid', 'show', 'narration']),
    path: z.string().optional(),
    bpm: z.number().positive().max(1000).optional(),
    offset: z.number().nonnegative().optional(),
  },
};
