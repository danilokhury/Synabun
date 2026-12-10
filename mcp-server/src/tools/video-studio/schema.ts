import { z } from 'zod';
import { ASSET_ID_PATTERN, LOCAL_ID_PATTERNS, PROJECT_ID_PATTERN } from '../../video-studio/contracts.js';
export const object = z.record(z.string(), z.unknown());
export const asset = z.string().regex(ASSET_ID_PATTERN);
export const local = (kind: keyof typeof LOCAL_ID_PATTERNS) => z.string().regex(LOCAL_ID_PATTERNS[kind]);
export const common = {
  projectId: z.string().regex(PROJECT_ID_PATTERN).optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  sessionId: z.string().optional(),
  tabId: z.string().optional(),
};
