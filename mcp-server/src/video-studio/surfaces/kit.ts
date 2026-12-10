import { randomUUID } from 'node:crypto';
import type { AdapterContext, MapTarget, SurfaceCode, SurfaceError } from '../contracts.js';
import { at, resolveTarget } from './map.js';
import * as js from './page-scripts.js';

export function failure(
  surface: string,
  code: SurfaceCode,
  detail: string,
  extra?: Partial<SurfaceError>,
): SurfaceError {
  return { surface, code, detail, ...extra };
}
export function browser(ctx: AdapterContext) {
  ctx.signal.throwIfAborted();
  if (ctx.driver.kind !== 'browser') throw Error('Browser session required');
  return ctx.driver;
}
export const state = (ctx: AdapterContext) =>
  browser(ctx).evaluate<{ url: string; visibility: string; locale: string; wall?: 'login' | 'challenge' }>(
    js.readState(),
  );
export const missing = (id: string, target: string) =>
  failure(id, 'UI_CHANGED', 'Required page target is missing or ambiguous.', { target });

export function requireTrusted(ctx: AdapterContext, id: string) {
  if (ctx.map.submit?.needsTrustedInput && !browser(ctx).trustedInput) {
    throw failure(id, 'NEEDS_TRUSTED_INPUT', 'This surface requires trusted input for submission.');
  }
}

function expandConfig(ctx: AdapterContext): { when: string; target: string } | null {
  const hint = at(ctx.map, 'composer.expand') as { when?: string; target?: string } | undefined;
  if (!hint?.when || !hint?.target) return null;
  const raw = at(ctx.map, hint.target);
  const target = typeof raw === 'string' ? raw : raw?.selector;
  return typeof target === 'string' && target ? { when: hint.when, target } : null;
}

export async function resolve(ctx: AdapterContext, id: string, name: string, options: {
  target?: MapTarget;
  scope?: js.Scope;
  optional?: boolean;
  forClick?: boolean;
  expandOnCompact?: boolean;
} = {}) {
  const driver = browser(ctx), locale = await driver.locale();
  let target = options.target ?? at(ctx.map, name);
  if (target?.do === 'clickMenuItem') {
    target = { selector: at(ctx.map, target.in).container + ' [role="' + target.role + '"]', text: target.text };
  }
  if (
    !target ||
    (typeof target !== 'string' && !target.selector && !target.text && !target.label && !target.labelStartsWith)
  ) throw missing(id, name);
  const guards = options.forClick
    ? (ctx.map.neverClick ?? []).map((t) => {
      const guard = resolveTarget(t, locale);
      if (typeof t === 'object' && !t.selector) guard.selector = '*';
      return guard;
    })
    : [];
  const resolved = resolveTarget(target, locale);
  const hosts = ctx.map.entry?.hosts ?? [];
  const expand = options.scope || resolved.selector.includes('[role="menu"]') ? null : expandConfig(ctx);
  const compactIfMissing = Boolean(expand && (!options.optional || options.expandOnCompact));
  const attempt = async () => {
    const token = randomUUID();
    const status = await driver.evaluate<string>(
      js.mark(resolved, guards, token, hosts, options.scope, expand?.when, compactIfMissing),
    );
    return { status, token };
  };
  let result = await attempt();
  if (result.status === 'collapsed' && expand) {
    const expanded = await driver.evaluate<boolean>(js.expandComposer(expand.when, expand.target));
    if (expanded) {
      const settled = await waitFor(ctx, id, name, async () => {
        const next = await attempt();
        return next.status === 'collapsed' ? null : next;
      }, 3_000).catch((err) => {
        if ((err as { code?: string })?.code === 'UI_CHANGED') return null;
        throw err;
      });
      if (settled) result = settled;
    }
  }
  if (result.status === 'forbidden') throw failure(id, 'UI_CHANGED', 'Target matched a neverClick rule.', { target: name });
  if (result.status === 'marked') return { selector: '[data-vs="' + result.token + '"]' };
  if (options.optional) return null;
  throw missing(id, name);
}

export async function clickChecked(
  ctx: AdapterContext,
  id: string,
  name: string,
  target?: MapTarget,
  scope?: js.Scope,
) {
  const found = await resolve(ctx, id, name, { target, scope, forClick: true });
  await browser(ctx).click(found!);
}
export async function closeMenu(ctx: AdapterContext, id: string, trigger: string) {
  await clickChecked(ctx, id, trigger);
}
export async function waitFor<T>(
  ctx: AdapterContext,
  id: string,
  name: string,
  read: () => Promise<T | null>,
  ms = 10_000,
): Promise<T> {
  const until = ctx.clock.now() + ms;
  do {
    ctx.signal.throwIfAborted();
    const value = await read();
    if (value != null) return value;
    if (ctx.clock.now() >= until) break;
    await ctx.clock.sleep(Math.min(250, until - ctx.clock.now()));
  } while (true);
  throw missing(id, name);
}
export async function ensureVisible(ctx: AdapterContext, id: string, step: string, needed: boolean) {
  if (!needed || (await state(ctx)).visibility === 'visible') return;
  ctx.note({ step: 'front', detail: step });
  if (!(await browser(ctx).front()).visible) throw missing(id, 'visibility');
}
export function checkAddress(ctx: AdapterContext, id: string, url: string) {
  let valid = false;
  try {
    const u = new URL(url);
    valid = u.protocol === 'https:' && (ctx.map.entry?.hosts ?? []).includes(u.hostname) && !u.port && !u.username &&
      !u.password;
  } catch {}
  if (!valid) throw failure(id, 'NOT_SIGNED_IN', 'The browser left the signed-in surface.');
}
export async function dialogState(ctx: AdapterContext, id: string, dismiss = false) {
  const locale = await browser(ctx).locale();
  const allowed = ctx.map.dismissible ?? [];
  const known = [...(ctx.map.ownerConsent ?? []), ...allowed].map((d) => ({
    name: d.name,
    target: resolveTarget(d.match, locale),
  }));
  const open = await browser(ctx).evaluate<Array<{ name: string | null; title: string }>>(js.dialogs(known));
  const unknown = open.find((d) => !allowed.some((a) => a.name === d.name));
  if (unknown) {
    throw failure(id, 'ONBOARDING_REQUIRED', 'The open dialog requires the owner.', { pageText: unknown.title });
  }
  if (open.length && dismiss) {
    const dialog = allowed.find((a) => a.name === open[0].name)!;
    const container = await resolve(ctx, id, dialog.name, { target: dialog.match });
    await clickChecked(ctx, id, dialog.name, { selector: 'button', text: dialog.button }, {
      selector: container!.selector,
      index: 0,
    });
  }
  return open;
}
export async function enterPrompt(ctx: AdapterContext, id: string, prompt: string) {
  requireTrusted(ctx, id);
  const target = (await resolve(ctx, id, 'composer.editor'))!, driver = browser(ctx);
  await driver.type(target, prompt);
  const exact = (text: unknown) => text === prompt || text === prompt + '\n';
  if (exact(await driver.evaluate(js.editorText(target.selector)))) return;
  if (!exact(await driver.evaluate(js.editorText(target.selector, prompt)))) throw missing(id, 'composer.editor');
}

export function checkWall(id: string, wall?: string) {
  if (wall === 'login') throw failure(id, 'NOT_SIGNED_IN', 'The page requires sign-in or a verification code.');
  if (wall === 'challenge') {
    throw failure(id, 'ONBOARDING_REQUIRED', 'The browser is showing a challenge for the owner.');
  }
}
