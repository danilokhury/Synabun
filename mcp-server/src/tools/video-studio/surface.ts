import { z } from 'zod';
import { common } from './schema.js';

export const surface = {
  name: 'surface',
  description: "Inspect capabilities, probe signed-in surfaces and quota, or choose a project's surface order.",
  schema: {
    ...common,
    action: z.enum(['list', 'probe', 'quota', 'choose', 'map']),
    surface: z.string().optional(),
    stage: z.enum(['image','video']).optional(),
    order: z.array(z.string()).optional(),
  },
};
