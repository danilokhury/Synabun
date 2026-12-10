import { z } from 'zod';
import type { StudioArgs } from './routes.js';
import { project } from './project.js';
import { surface } from './surface.js';
import { storyboard } from './storyboard.js';
import { frames } from './frames.js';
import { clips } from './clips.js';
import { segments } from './segments.js';
import { audio } from './audio.js';
import { edit } from './edit.js';
import { render } from './render.js';
import { review } from './review.js';

export const studioTools = [project, surface, storyboard, frames, clips, segments, audio, edit, render, review];

export function parseStudioArgs(tool: string, input: unknown): StudioArgs {
  const definition = studioTools.find(item => item.name === tool);
  if (!definition) throw Error('Unknown Video Studio tool');
  return z.object(definition.schema).strict().parse(input) as StudioArgs;
}
