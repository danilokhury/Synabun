import { z } from 'zod';
import { SCENE_KINDS } from '../../video-studio/contracts.js';
import { common, local } from './schema.js';

export const storyboard = {
  name: 'storyboard',
  description: "Set scenes, references and style, then plan the shot grid against the available quota.",
  schema: {
    ...common,
    action: z.enum(['set', 'show', 'plan', 'replan']),
    concept: z.string().optional(),
    whyItWorks: z.string().optional(),
    styleText: z.string().optional(),
    scenes: z.array(z.object({
      id: local('scene'), title: z.string().optional(), description: z.string(), kind: z.enum(SCENE_KINDS).optional(),
      framePrompt: z.string().optional(), motionPrompt: z.string().nullable().optional(), references: z.array(local('reference')).optional(),
      coverage: z.array(z.object({ id: local('coverage'), prompt: z.string() }).strict()).optional(),
      hero: z.boolean().optional(), weight: z.number().positive().optional(),
    }).strict()).optional(),
    references: z.array(z.object({ id: local('reference'), role: z.enum(['character', 'object', 'style']), name: z.string(), description: z.string() }).strict()).optional(),
  },
};
