import type { AdapterContext, SurfaceMapEntry } from '../contracts.js';
import { declared } from './declared.js';
import { probe } from './browser-adapter.js';
import { failure } from './kit.js';

export function agy(entry: SurfaceMapEntry) {
  const id = 'agy';
  async function run(ctx: AdapterContext, command: 'models' | 'usage') {
    ctx.signal.throwIfAborted();
    if (ctx.driver.kind !== 'cli') throw failure(id, 'NOT_AVAILABLE', 'The agy CLI is unavailable.');
    const result = await ctx.driver.run([command], { timeoutMs: 10_000 });
    if (/sign in/i.test(result.stdout + ' ' + result.stderr)) {
      throw failure(id, 'NOT_SIGNED_IN', 'agy requires sign-in.');
    }
    if (result.code !== 0) throw failure(id, 'NOT_AVAILABLE', 'agy could not report its capabilities.');
  }
  return {
    ...declared(id, entry),
    probe: (ctx: AdapterContext) =>
      probe(async () => {
        await run(ctx, 'models');
        throw failure(id, 'NOT_IMPLEMENTED', 'Media generation through agy has not been verified.');
      }),
    quota: async (ctx: AdapterContext) => {
      await run(ctx, 'usage');
      return { unit: 'unknown' as const, windows: [], readAt: new Date(ctx.clock.now()).toISOString() };
    },
  };
}
