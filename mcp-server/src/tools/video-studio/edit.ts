import { z } from 'zod';
import { MOTION_PRESETS } from '../../video-studio/contracts.js';
import { asset, common, local, object } from './schema.js';

const motion = z.object({
  preset: z.enum(MOTION_PRESETS), amount: z.number().min(0).max(1), crop: z.enum(['wide', 'punched-in']),
}).strict();
const trim = z.number().min(-1).max(1).optional();
const grade = z.object({ exposure: trim, contrast: trim, saturation: trim, warmth: trim }).strict();
const endCard = z.object({ text: z.string(), beats: z.number().int().positive(), fadeToBlack: z.boolean() }).strict();
const shotPatch = z.object({
  source: z.union([
    z.object({ kind: z.literal('segment'), clipId: local('clip'), segmentId: local('segment'), assetId: asset.optional() }).strict(),
    z.object({ kind: z.literal('still'), assetId: asset, motion: motion.optional() }).strict(),
  ]).optional().describe('For a segment, assetId selects an analyzed attempt. Omit it to pin the current pick.'),
  sourceInFrame: z.number().int().nonnegative().optional().describe('Absolute first frame inside the segment window.'),
  motion: motion.optional(),
  transitionOut: z.union([
    z.object({ kind: z.literal('cut') }).strict(),
    z.object({ kind: z.enum(['fade', 'fadeblack']), frames: z.number().int().positive() }).strict(),
  ]).nullable().optional().describe('Use null to remove the outgoing transition.'),
  grade: grade.nullable().optional().describe('Replace the whole shot trim, each value from -1 to 1. Use null to clear.'),
}).strict();
const trackPatch = z.object({
  tracks: object.optional(), totalFrames: z.number().int().positive().optional(), endCard: endCard.nullable().optional(),
}).strict();

export const edit = {
  name: 'edit',
  description: 'Build or show the edit, replace tracks with patch, add an overlay or set the end card. ' +
    'Use shot with shotId and patch to change one fixed slot without regenerating media. ' +
    'History lists revisions and named versions. Version labels the current cut. Restore copies a revision or versionId into a new revision. ' +
    'Supply the current edit expectedRevision from show or history for patch, shot, version and restore. Changes require fresh cut approval.',
  schema: {
    ...common,
    action: z.enum(['build', 'show', 'patch', 'overlay', 'end_card', 'shot', 'history', 'restore', 'version']),
    patch: z.union([shotPatch, trackPatch]).optional().describe('For shot, change source, sourceInFrame, motion, transitionOut or grade. For patch, replace tracks, totalFrames or endCard.'),
    shotId: local('shot').optional().describe('Shot ID from the video track, required for shot.'),
    reset: z.boolean().optional().describe('Only for build. Set true to replace targeted edits with the storyboard plan. History is kept.'),
    label: z.string().trim().min(1).optional().describe('Unique name for the current edit revision.'),
    revision: z.number().int().positive().optional().describe('Revision to restore. Supply either revision or versionId.'),
    versionId: local('version').optional().describe('Version to restore, as returned by history.'),
    overlay: z.object({
      id: local('overlay'), text: z.string(), style: z.enum(['title', 'lower-third', 'caption', 'end-card']),
      position: z.enum(['center', 'top', 'bottom', 'lower-third']), startBeat: z.number().int().nonnegative(), beats: z.number().int().positive(),
    }).strict().optional(),
    endCard: endCard.optional(),
  },
};

// Both the MCP client and the REST router check action-specific fields before dispatch.
export function validateEditAction(args: { action: string; [key: string]: unknown }) {
  const { action, patch, expectedRevision } = args;
  if (['shot', 'restore', 'version'].includes(action) &&
      (typeof expectedRevision !== 'number' || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw Error('Supply the current edit expectedRevision');
  }
  const actions: Record<string, string[]> = {
    shotId: ['shot'], patch: ['shot', 'patch'], revision: ['restore'], versionId: ['restore'], label: ['version'],
    reset: ['build'], overlay: ['overlay'], endCard: ['end_card'],
  };
  for (const [field, allowed] of Object.entries(actions)) {
    if (args[field] !== undefined && !allowed.includes(action)) throw Error('Unexpected edit field ' + field);
  }
  if (action === 'shot') {
    const parsed = shotPatch.safeParse(patch);
    if (!args.shotId || !parsed.success || !Object.keys(parsed.data).length) throw Error('Supply shotId and a nonempty shot patch');
  }
  if (action === 'patch' && patch !== undefined) trackPatch.parse(patch);
  if (action === 'version' && !args.label) throw Error('Supply a version label');
  if (action === 'restore' && (args.revision === undefined) === (args.versionId === undefined)) {
    throw Error('Supply either revision or versionId');
  }
}
