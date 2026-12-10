import { z } from 'zod';
import { common, local, object } from './schema.js';

export const edit = {
  name: 'edit',
  description: "Build and inspect the edit, replace tracks on the frame grid, add overlays or set the end card.",
  schema: {
    ...common,
    action: z.enum(['build', 'show', 'patch', 'overlay', 'end_card']),
    patch: object.optional().describe('EDL patch with tracks, totalFrames or endCard. Supply the current EDL expectedRevision.'),
    overlay: z.object({
      id: local('overlay'), text: z.string(), style: z.enum(['title', 'lower-third', 'caption', 'end-card']),
      position: z.enum(['center', 'top', 'bottom', 'lower-third']), startBeat: z.number().int().nonnegative(), beats: z.number().int().positive(),
    }).strict().optional(),
    endCard: z.object({ text: z.string(), beats: z.number().int().positive(), fadeToBlack: z.boolean() }).strict().optional(),
  },
};
