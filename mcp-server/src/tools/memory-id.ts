import { z } from 'zod/v3';
import { text } from './response.js';

/**
 * The memory a reflect / forget / restore call names. `memory_id` is the documented argument; `id` is an alias,
 * because the `memories` tool takes the same UUID as `id` and a model that has just used it repeats the name.
 *
 * The published schema stays a plain object (some hosts refuse a top-level anyOf / oneOf), so it can list neither
 * as required: the descriptions say one is needed and `resolveMemoryId` enforces it before a handler does anything.
 */
export interface MemoryIdArgs {
  memory_id?: string;
  id?: string;
}

type Refusal = ReturnType<typeof text> & { isError: true };

export function memoryIdSchema(description: string) {
  return {
    memory_id: z.string().optional().describe(`REQUIRED (or its alias id). ${description}`),
    id: z.string().optional().describe('Alias of memory_id: the same full UUID. Pass one of the two, not both.'),
  };
}

function refused(message: string): { memoryId?: undefined; error: Refusal } {
  return { error: { ...text(`${message} Nothing was changed.`), isError: true } };
}

/** The one id the call names, or the error to answer with. An empty string counts as not given. */
export function resolveMemoryId(args: MemoryIdArgs): { memoryId: string; error?: undefined } | { memoryId?: undefined; error: Refusal } {
  const memoryId = args.memory_id || args.id;
  if (!memoryId) {
    return refused('memory_id is required: pass the full UUID of the memory as memory_id (id is accepted as an alias).');
  }
  if (args.id && args.id !== memoryId) {
    return refused(`memory_id and id name different memories (memory_id: ${memoryId}, id: ${args.id}). id is an alias of memory_id: pass only one.`);
  }
  return { memoryId };
}
