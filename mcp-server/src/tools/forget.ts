import { softDeleteMemory, getMemory } from '../services/sqlite.js';
import type { MemoryPayload } from '../types.js';
import { invalidateCache } from '../services/neural-interface.js';
import { text } from './response.js';
import { memoryIdSchema, resolveMemoryId, type MemoryIdArgs } from './memory-id.js';

export const forgetSchema = memoryIdSchema('The memory ID to move to trash. Use the full UUID from recall results.');

export const forgetDescription =
  'Move a specific memory to trash by memory_id (or its alias id). The memory can be restored from the Neural Interface trash panel or via the restore tool. Use this to clean up outdated, incorrect, or superseded information.';

export async function handleForget(args: MemoryIdArgs) {
  const { memoryId, error } = resolveMemoryId(args);
  if (error) return error;

  const existing = await getMemory(memoryId);
  if (!existing) {
    return text(`Memory "${memoryId}" not found. Use recall to search for the memory first.`);
  }

  const payload = existing.payload as unknown as MemoryPayload;

  if (payload.trashed_at) {
    return text(`Memory [${memoryId.slice(0, 8)}] is already in trash (trashed ${payload.trashed_at}).`);
  }

  await softDeleteMemory(memoryId);

  // Invalidate Neural Interface link cache (fire-and-forget)
  invalidateCache('forget', memoryId);

  return text(`Moved to trash [${memoryId.slice(0, 8)}]: "${(payload.content ?? '(empty)').slice(0, 80)}..." — can be restored from the Neural Interface trash panel or via the restore tool.`);
}
