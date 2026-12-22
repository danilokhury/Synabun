import { restoreMemory, getMemory } from '../services/sqlite.js';
import type { MemoryPayload } from '../types.js';
import { text } from './response.js';
import { memoryIdSchema, resolveMemoryId, type MemoryIdArgs } from './memory-id.js';

export const restoreSchema = memoryIdSchema('The memory ID to restore from trash. Use the full UUID.');

export const restoreDescription =
  'Restore a trashed memory by memory_id (or its alias id). Use this to undo a forget operation.';

export async function handleRestore(args: MemoryIdArgs) {
  const { memoryId, error } = resolveMemoryId(args);
  if (error) return error;

  const existing = await getMemory(memoryId);
  if (!existing) {
    return text(`Memory "${memoryId}" not found.`);
  }

  const payload = existing.payload as unknown as MemoryPayload;

  if (!payload.trashed_at) {
    return text(`Memory [${memoryId.slice(0, 8)}] is not in trash.`);
  }

  await restoreMemory(memoryId);

  return text(`Restored [${memoryId.slice(0, 8)}]: "${payload.content.slice(0, 80)}..."`);
}
