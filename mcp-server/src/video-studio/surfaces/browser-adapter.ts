import { type AdapterContext, isSurfaceError, type ProbeResult } from '../contracts.js';
import { browser, checkAddress, checkWall, dialogState, state } from './kit.js';

export async function onSurface(ctx: AdapterContext, id: string, dismiss = false) {
  const driver = browser(ctx);
  let current, navigated = false;
  try {
    current = await state(ctx);
  } catch (e) {
    if ((e as { code?: string })?.code !== 'BLANK_PAGE') throw e;
    await driver.navigate(ctx.map.entry!.url);
    current = await state(ctx);
    navigated = true;
  }
  if (!ctx.map.entry?.hosts?.includes(new URL(current.url).hostname)) {
    if (ctx.map.entry?.signedOutHosts?.includes(new URL(current.url).hostname)) checkAddress(ctx, id, current.url);
    await driver.navigate(ctx.map.entry!.url);
    current = await state(ctx);
    navigated = true;
  }
  checkAddress(ctx, id, current.url);
  checkWall(id, current.wall);
  await dialogState(ctx, id, dismiss);
  return { ...current, navigated };
}
export async function probe(check: () => Promise<void>): Promise<ProbeResult> {
  try {
    await check();
    return { ok: true };
  } catch (e) {
    if (isSurfaceError(e)) return { ok: false, error: e };
    throw e;
  }
}
