import { z } from 'zod';
import { asset, common, local } from './schema.js';

export const frames = {
  name: 'frames',
  description: "Make, import or pick frame candidates for a scene, reference or coverage still. Generation returns a job ID.",
  schema: {
    ...common,
    action: z.enum(['generate', 'regenerate', 'import', 'pick', 'list']),
    sceneId: local('scene').optional(),
    referenceId: local('reference').optional(),
    coverageId: local('coverage').optional(),
    path: z.string().optional(),
    assetId: asset.optional(),
    attempt: z.number().int().positive().optional().describe('Required for regenerate. Reuse the same number to recover the same job.'),
  },
};
