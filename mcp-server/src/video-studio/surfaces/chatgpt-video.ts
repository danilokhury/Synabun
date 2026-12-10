import type { AdapterContext, MapTarget, SurfaceMapEntry } from '../contracts.js';
import { declared } from './declared.js';
import { onSurface, probe } from './browser-adapter.js';
import { clickChecked, closeMenu, failure, missing, resolve } from './kit.js';

export function chatgptVideo(entry: SurfaceMapEntry) {
  const id = 'chatgpt-video';
  return {
    ...declared(id, entry),
    probe: (ctx: AdapterContext) =>
      probe(async () => {
        await onSurface(ctx, id);
        for (const target of ctx.map.signedOutWhen as MapTarget[]) {
          if (await resolve(ctx, id, 'signedOutWhen', { target, optional: true })) {
            throw failure(id, 'NOT_SIGNED_IN', 'Sign-in is required.');
          }
        }
        await resolve(ctx, id, 'composer.editor');
        await clickChecked(ctx, id, 'composer.addMenu');
        try {
          if (await resolve(ctx, id, 'videoItem', { optional: true })) {
            throw missing(id, 'videoItem');
          }
        } finally {
          await closeMenu(ctx, id, 'composer.addMenu');
        }
        throw failure(id, 'NOT_AVAILABLE', 'Sora closed. The add menu has no video tool.');
      }),
  };
}
