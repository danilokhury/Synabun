import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { callStudio, type StudioClient } from './client.js';
import { studioResult } from './format.js';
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

export function registerVideoStudioTools(server: McpServer, client: StudioClient = callStudio) {
  const handle = (tool: string) => async (args: StudioArgs) => {
    try { return studioResult(await client(tool, args), false, tool + '.' + args.action); }
    catch (error) { return studioResult(error instanceof Error ? error.message : String(error), true); }
  };
  return [
    server.tool('video_project', project.description, project.schema, handle(project.name)),
    server.tool('video_surface', surface.description, surface.schema, handle(surface.name)),
    server.tool('video_storyboard', storyboard.description, storyboard.schema, handle(storyboard.name)),
    server.tool('video_frames', frames.description, frames.schema, handle(frames.name)),
    server.tool('video_clips', clips.description, clips.schema, handle(clips.name)),
    server.tool('video_segments', segments.description, segments.schema, handle(segments.name)),
    server.tool('video_audio', audio.description, audio.schema, handle(audio.name)),
    server.tool('video_edit', edit.description, edit.schema, handle(edit.name)),
    server.tool('video_render', render.description, render.schema, handle(render.name)),
    server.tool('video_review', review.description, review.schema, handle(review.name)),
  ];
}
