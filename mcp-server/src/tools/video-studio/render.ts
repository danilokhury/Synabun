import { z } from 'zod';
import { common } from './schema.js';

export const render = {
  name: 'render',
  description: "Queue a proxy or final render, or list completed renders. A final needs approval of a matching proxy.",
  schema: {
    ...common,
    action: z.enum(['proxy', 'final', 'list']),
    size: z.enum(['1080p','4k']).optional(),
  },
};
