import type { AdapterContext, Quota, QuotaWindow, SurfaceMapEntry } from '../contracts.js';
import { declared } from './declared.js';
import { onSurface, probe } from './browser-adapter.js';
import { browser, clickChecked, failure, missing, requireTrusted, resolve } from './kit.js';
import { at } from './map.js';
import { meterRead } from './page-scripts.js';

export function flow(id: string, entry: SurfaceMapEntry) {
  async function prepare(ctx: AdapterContext): Promise<never> {
    await onSurface(ctx, id);
    requireTrusted(ctx, id);
    for (const name of ctx.map.probe!.required!) await resolve(ctx, id, name);
    await clickChecked(ctx, id, 'agentSettings.open');
    try {
      const defaults = ctx.map.models?.picker;
      if (!defaults) throw missing(id, 'models.picker');
      await resolve(ctx, id, defaults);
      // Read the project settings. The choice of when to confirm belongs to the owner.
      const options = at(ctx.map, 'agentSettings.confirmBeforeGenerating.options');
      const always = await resolve(ctx, id, 'confirm.always', {
        target: { selector: '[role="radio"], button', text: options.always },
        optional: true,
      });
      if (!always) {
        await resolve(ctx, id, 'confirm.never', {
          target: { selector: '[role="radio"], button', text: options.never },
        });
      }
    } finally {
      await clickChecked(ctx, id, 'agentSettings.open');
    }
    throw failure(
      id,
      'NOT_IMPLEMENTED',
      'Flow submission requires the owner. A completed Flow response has not been mapped.',
    );
  }
  async function quota(ctx: AdapterContext): Promise<Quota> {
    const { locale } = await onSurface(ctx, id);
    const q = ctx.map.quota!, readAt = new Date(ctx.clock.now()).toISOString();
    if (q.unit === 'count') return { unit: 'count', windows: [], readAt, unitCost: { source: 'unknown' } };
    await clickChecked(ctx, id, q.open as string);
    try {
      const windows = await browser(ctx).evaluate<QuotaWindow[]>(meterRead(q, locale, at(ctx.map, 'account.panel')));
      const w = windows[0];
      if (!Number.isSafeInteger(w?.remaining) || w.remaining! < 0) throw missing(id, 'quota.locate');
      const model = ctx.map.models?.options?.find((m) => m.label === ctx.map.models?.preferred?.[0]);
      const clip = model?.credits?.perClip;
      if (w.remaining === 0 || (clip != null && w.remaining! < clip)) {
        throw failure(id, 'QUOTA_EXHAUSTED', 'Insufficient Flow credits.', { resetText: w.resetText });
      }
      return {
        unit: 'credits',
        windows,
        readAt,
        unitCost: { source: 'documented', clip, perSecond: model?.credits?.perSecond720p },
      };
    } finally {
      await clickChecked(ctx, id, 'account.close');
    }
  }
  return {
    ...declared(id, entry),
    probe: (ctx: AdapterContext) => probe(() => prepare(ctx)),
    quota,
    ...(entry.media === 'video' ? { generateVideo: prepare } : { generateImage: prepare }),
  };
}
