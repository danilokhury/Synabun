import { z } from 'zod';
import { asset, common, local } from './schema.js';

export const clips = {
  name: 'clips',
  description: "Make or import clips from a scene's picked frame and motion prompt. Generation returns a job ID.",
  schema: {
    ...common,
    action: z.enum(['generate', 'regenerate', 'import', 'pick', 'list']),
    sceneId: local('scene').optional(),
    path: z.string().optional(),
    assetId: asset.optional(),
    attempt: z.number().int().positive().optional().describe('Required for regenerate. Reuse the same number to recover the same job.'),
  },
};
