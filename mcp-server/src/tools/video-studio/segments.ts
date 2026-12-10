import { z } from 'zod';
import { common, local } from './schema.js';

export const segments = {
  name: 'segments',
  description: "Analyze a clip into beat-length windows, inspect its filmstrip or set the windows to keep.",
  schema: {
    ...common,
    action: z.enum(['analyze', 'set', 'list']),
    clipId: local('clip').optional(),
    segments: z.array(z.object({ id: local('segment'), in: z.number().nonnegative(), out: z.number().positive(), reason: z.string().optional(), score: z.number().min(0).max(1).optional() }).strict()).optional(),
    beats: z.number().int().positive().optional(),
  },
};
