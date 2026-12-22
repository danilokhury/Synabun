import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  type AdapterContext,
  type BrowserLocator,
  type CaptureSpec,
  type GenerationJob,
  type GenerationState,
  type ImageRequest,
  isBrowserLocator,
  isJobId,
  type MapTarget,
  type Media,
  type QuotaWindow,
  type SurfaceAdapter,
  type SurfaceMapEntry,
  type VideoRequest,
} from '../contracts.js';
import { at } from './map.js';
import { onSurface, probe } from './browser-adapter.js';
import { declared } from './declared.js';
import {
  browser,
  checkAddress,
  checkWall,
  clickChecked,
  closeMenu,
  dialogState,
  ensureVisible,
  enterPrompt,
  failure,
  missing,
  requireTrusted,
  resolve,
  state,
  waitFor,
} from './kit.js';
import * as js from './page-scripts.js';

function locationOf(ctx: AdapterContext, id: string, url: string) {
  checkAddress(ctx, id, url);
  const template = ctx.map.entry!.conversationUrl as string;
  const [prefix, suffix] = template.split('{conversationId}');
  return url.startsWith(prefix) && url.endsWith(suffix) &&
    /^[a-z0-9_-]+$/i.test(url.slice(prefix.length, suffix ? -suffix.length : undefined));
}
export function gemini(id: string, entry: SurfaceMapEntry, mapVersion: string): SurfaceAdapter {
  const media = entry.media!;
  async function openTriggerOption(
    ctx: AdapterContext,
    triggerName: string,
    optionName: string,
    optionTarget?: MapTarget,
    forClick = true,
  ) {
    await clickChecked(ctx, id, triggerName);
    let option = await resolve(ctx, id, optionName, { target: optionTarget, optional: true, forClick });
    if (!option) {
      // Gemini's collapsible composer pill collapses on blur when a synthetic click opens a portal menu
      // without a preceding mousedown on the form. Expand the pill via the editor and open with mousedown+click.
      const trigger = (await resolve(ctx, id, triggerName, { forClick: true }))!;
      const editor = await resolve(ctx, id, 'composer.editor', { optional: true });
      const compactWhen = at(ctx.map, 'composer.expand.when') as string | undefined;
      await browser(ctx).evaluate(js.openMenu(trigger.selector, editor?.selector, compactWhen));
      option = (await resolve(ctx, id, optionName, { target: optionTarget, forClick }))!;
    }
    return option;
  }
  // 2026-12-20: the original-size download moved into the image's overflow menu. The menu is a portal outside
  // the response, so it is found through the trigger's aria-controls. `use` runs while it is open; the menu is
  // closed again afterwards whatever `use` did (clicking an item closes it by itself). Undefined: no trigger.
  async function menuScope(ctx: AdapterContext, trigger: { selector: string }, url?: string) {
    const token = randomUUID();
    const found = await browser(ctx).evaluate<string>(
      js.controlledMenu(trigger.selector, token, ctx.map.entry?.hosts ?? [], url),
    );
    return found === 'open' ? { selector: '[data-vs="' + token + '"]', index: 0, ...(url ? { url } : {}) } : null;
  }
  async function withDownloadMenu<T>(ctx: AdapterContext, scope: js.Scope, use: (menu: js.Scope) => Promise<T>) {
    const trigger = await resolve(ctx, id, 'download.menu.button', { scope, optional: true, forClick: true });
    if (!trigger) return undefined;
    const driver = browser(ctx);
    await driver.click(trigger);
    try {
      const menu = await waitFor(ctx, id, 'download.menu.list', () => menuScope(ctx, trigger, scope.url), 3_000);
      return await use(menu);
    } finally {
      if (!ctx.signal.aborted && await menuScope(ctx, trigger, scope.url).catch(() => null)) {
        await driver.click(trigger).catch(() => {});
      }
    }
  }
  // The probe opens the menu of the last result on the page (when there is one), finds the download item without
  // clicking it, and closes the menu. It never downloads and spends no quota.
  async function probeDownload(ctx: AdapterContext) {
    if (!at(ctx.map, 'download.menu')) return;
    const responses = at(ctx.map, 'result.response') as string;
    const index = await browser(ctx).evaluate<number>(js.lastResult(responses, at(ctx.map, 'result.' + media)));
    if (!Number.isInteger(index) || index < 0) return;
    const scope = { selector: responses, index };
    const found = await withDownloadMenu(ctx, scope, async (menu) => {
      await resolve(ctx, id, 'download.menu.item', { scope: menu });
      return true;
    });
    if (found) return;
    if (at(ctx.map, 'download.button') && await resolve(ctx, id, 'download.button', { scope, optional: true })) return;
    throw missing(id, 'download.menu.button');
  }
  async function quota(ctx: AdapterContext) {
    const driver = browser(ctx), q = ctx.map.quota!;
    let location: { url: string } | null = null;
    try {
      location = await state(ctx);
    } catch (e) {
      if ((e as { code?: string })?.code !== 'BLANK_PAGE') throw e;
    }
    await driver.navigate(q.url as string);
    let restore = false;
    try {
      const current = await state(ctx);
      checkAddress(ctx, id, current.url);
      checkWall(id, current.wall);
      await dialogState(ctx, id);
      restore = true;
      const windows = await waitFor(ctx, id, 'quota.meters', async () => {
        const rows = await driver.evaluate<QuotaWindow[]>(js.meterRead(q, current.locale));
        return rows.length === Object.keys(q.meters!).length &&
            rows.every((w) => Number.isInteger(w.used) && w.used! >= 0 && w.used! <= 100)
          ? rows
          : null;
      });
      const full = windows.find((w) => w.used! >= (q.exhaustedAt as number));
      const measured = at(q, 'measured.clipPointsOfCurrentWindow');
      const reading = {
        unit: 'percent' as const,
        windows,
        readAt: new Date(ctx.clock.now()).toISOString(),
        unitCost: media === 'video' && typeof measured === 'number'
          ? { clip: measured, source: 'measured' as const }
          : { source: 'unknown' as const },
      };
      if (full) {
        throw {
          ...failure(id, 'QUOTA_EXHAUSTED', 'The usage window is exhausted.', { resetText: full.resetText }),
          quota: reading,
        };
      }
      return reading;
    } finally {
      if (restore && location?.url && ctx.map.entry?.hosts?.includes(new URL(location.url).hostname)) {
        await driver.navigate(location.url);
      }
    }
  }
  async function generate(ctx: AdapterContext, req: ImageRequest | VideoRequest): Promise<GenerationJob> {
    const driver = browser(ctx), cap = ctx.map.capabilities, v = req as VideoRequest;
    const refs = [
      ...(v.firstFrame ? [v.firstFrame] : []),
      ...(req.references ?? []),
      ...(v.lastFrame ? [v.lastFrame] : []),
    ];
    if (
      !isJobId(req.jobId) || !req.prompt.trim() || !cap.aspects.includes(req.aspect) ||
      (cap.maxRefs !== null && refs.length > cap.maxRefs) || (v.lastFrame && !cap.lastFrame) ||
      (v.seconds && !cap.clipSeconds?.includes(v.seconds)) ||
      ((req as ImageRequest).count && !cap.perPrompt.includes((req as ImageRequest).count!)) ||
      (req.model && req.model !== ctx.map.models?.reported)
    ) {
      throw failure(id, 'NOT_AVAILABLE', 'The requested settings exceed the capabilities of this surface.');
    }
    const entered = await onSurface(ctx, id, true);
    requireTrusted(ctx, id);
    // Always start each new generation in a fresh chat (a quota read may have left /usage,
    // or a previous job may have left the reused tab on an existing conversation URL).
    const entryUrl = ctx.map.entry!.url;
    const current = (await state(ctx)).url;
    checkAddress(ctx, id, current);
    let navigated = entered.navigated;
    if (current !== entryUrl) {
      await driver.navigate(entryUrl);
      navigated = true;
    }
    if (navigated) {
      await waitFor(ctx, id, 'composer.editor', () => resolve(ctx, id, 'composer.editor', { optional: true }));
    }
    await ensureVisible(ctx, id, 'submit', ctx.map.submit?.needsVisible === true);
    if (!await resolve(ctx, id, 'mode.activeWhen', { optional: true })) {
      const modeOption = await openTriggerOption(ctx, 'composer.toolsButton', 'mode.enter[1]');
      await driver.click(modeOption);
      await dialogState(ctx, id, true);
      await waitFor(ctx, id, 'mode.activeWhen', () =>
        resolve(ctx, id, 'mode.activeWhen', { optional: true, expandOnCompact: true }));
    }
    const option = at(ctx.map, 'aspect.options')[req.aspect];
    const optionTarget = {
      selector: at(ctx.map, 'aspect.menuItem'),
      text: typeof option === 'string' ? { any: option } : option,
    };
    const aspectOption = await openTriggerOption(ctx, 'aspect.button', 'aspect.option', optionTarget);
    await driver.click(aspectOption);
    if (await resolve(ctx, id, 'aspect.option', { target: optionTarget, optional: true })) {
      await closeMenu(ctx, id, 'aspect.button');
    }
    const aspect = (await resolve(ctx, id, 'aspect.button'))!;
    const selected = await driver.evaluate<string>(
      js.expression(
        'selectedAspect',
        aspect,
        "const el = document.querySelector(p.selector); return el?.getAttribute('aria-label') || el?.innerText || '';",
      ),
    );
    if (!selected.includes(req.aspect)) throw missing(id, 'aspect.button');
    // The same composer supports GIF. Explicitly select the original media format.
    const formatTarget = { selector: at(ctx.map, 'aspect.menuItem'), text: at(ctx.map, 'format.options.' + media) };
    const formatOption = await openTriggerOption(ctx, 'format.button', 'format.option', formatTarget);
    await driver.click(formatOption);
    if (await resolve(ctx, id, 'format.option', { target: formatTarget, optional: true })) {
      await closeMenu(ctx, id, 'format.button');
    }
    const preview = at(ctx.map, 'references.preview');
    if (await driver.evaluate<number>(js.count(preview))) throw missing(id, 'references.preview');
    if (refs.length) {
      await driver.upload((await resolve(ctx, id, 'references.input'))!, refs.map((r) => r.path));
      await waitFor(
        ctx,
        id,
        'references.preview',
        async () => await driver.evaluate<number>(js.count(preview, true)) === refs.length ? true : null,
        30_000,
      );
    }
    await enterPrompt(ctx, id, req.prompt);
    await ensureVisible(ctx, id, 'submit', ctx.map.submit?.needsVisible === true);
    const sendTarget = ctx.map.submit!.target as string;
    const send = await waitFor(ctx, id, sendTarget, () =>
      resolve(ctx, id, sendTarget, { optional: true, forClick: true, expandOnCompact: true }));
    const submittedAt = new Date(ctx.clock.now()).toISOString();
    let clickApprovalLost = false;
    try {
      await driver.click(send);
    } catch (e) {
      if ((e as { code?: string }).code !== 'TAB_NOT_APPROVED') throw e;
      clickApprovalLost = true;
    }
    let url: string;
    let approvalRetries = 0;
    try {
      url = await waitFor(ctx, id, 'entry.conversationUrl', async () => {
        let now: string;
        try {
          now = (await state(ctx)).url;
        } catch (e) {
          if (clickApprovalLost && (e as { code?: string }).code === 'TAB_NOT_APPROVED' && approvalRetries++ < 2) {
            return null;
          }
          throw e;
        }
        if (!locationOf(ctx, id, now)) return null;
        return now !== current ? now : null;
      });
    } catch (e) {
      if (clickApprovalLost && !ctx.signal.aborted) {
        const detail =
          'Send click raised TAB_NOT_APPROVED and no new conversation URL was confirmed; the prompt may have been submitted. Inspect the Gemini tab before retrying.';
        throw Object.assign(new Error(detail), {
          code: 'SUBMIT_UNCERTAIN',
          surface: id,
          target: sendTarget,
          detail,
        });
      }
      throw e;
    }
    return {
      surface: id,
      media,
      jobId: req.jobId,
      mapVersion,
      submittedAt,
      locator: { url, responseIndex: 0 },
    };
  }
  async function attach(ctx: AdapterContext, job: GenerationJob): Promise<BrowserLocator> {
    const { locator } = job;
    if (
      job.surface !== id || job.media !== media || !isJobId(job.jobId) || !isBrowserLocator(locator) ||
      !Number.isSafeInteger(locator.responseIndex) || locator.responseIndex < 0 || !locationOf(ctx, id, locator.url)
    ) throw missing(id, 'locator');
    let currentUrl: string | null = null;
    try {
      currentUrl = (await state(ctx)).url;
    } catch (e) {
      if ((e as { code?: string })?.code !== 'BLANK_PAGE') throw e;
    }
    if (currentUrl !== locator.url) {
      await browser(ctx).navigate(locator.url);
      if ((await state(ctx)).url !== locator.url) throw missing(id, 'locator');
    }
    return locator;
  }
  async function status(ctx: AdapterContext, job: GenerationJob) {
    const locator = await attach(ctx, job);
    const result = await browser(ctx).evaluate<GenerationState | { state: 'moved' }>(js.resultState(
      { selector: at(ctx.map, 'result.response'), url: locator.url, index: locator.responseIndex },
      at(ctx.map, 'result.' + media),
      at(ctx.map, 'result.refusal.selector'),
    ));
    if (result.state === 'moved') throw missing(id, 'locator');
    if (result.state === 'blocked') {
      throw failure(id, 'GENERATION_BLOCKED', 'The response contains a refusal.', { pageText: result.refusalText });
    }
    return result;
  }
  return {
    ...declared(id, entry),
    probe: (ctx) =>
      probe(async () => {
        const entered = await onSurface(ctx, id, true);
        requireTrusted(ctx, id);
        const required = ctx.map.probe!.required!;
        if (entered.navigated && required.length) {
          await waitFor(ctx, id, required[0], () => resolve(ctx, id, required[0], { optional: true }));
        }
        for (const name of entered.navigated ? required.slice(1) : required) await resolve(ctx, id, name);
        await resolve(ctx, id, 'account.planLabel');
        await probeDownload(ctx);
        const afterMode = ctx.map.probe!.afterMode as string[];
        if (await resolve(ctx, id, 'mode.activeWhen', { optional: true })) {
          for (const name of afterMode) await resolve(ctx, id, name);
          return;
        }
        // Generation needs the active-mode chip (mode.activeWhen) after it enters the mode, so the probe enters
        // the mode too, checks the chip and the controls that only exist in the mode, then deselects it again.
        // Toggling a mode submits nothing and spends no quota.
        await clickChecked(ctx, id, 'composer.toolsButton');
        let modeOption;
        try {
          modeOption = await resolve(ctx, id, 'mode.enter[1]', { optional: true, forClick: true });
          if (!modeOption) {
            const trigger = (await resolve(ctx, id, 'composer.toolsButton', { forClick: true }))!;
            const editor = await resolve(ctx, id, 'composer.editor', { optional: true });
            const compactWhen = at(ctx.map, 'composer.expand.when') as string | undefined;
            await browser(ctx).evaluate(js.openMenu(trigger.selector, editor?.selector, compactWhen));
            modeOption = (await resolve(ctx, id, 'mode.enter[1]', { forClick: true }))!;
          }
        } catch (e) {
          await closeMenu(ctx, id, 'composer.toolsButton');
          throw e;
        }
        await browser(ctx).click(modeOption);
        await dialogState(ctx, id, true);
        await waitFor(ctx, id, 'mode.activeWhen', () =>
          resolve(ctx, id, 'mode.activeWhen', { optional: true, expandOnCompact: true }));
        try {
          for (const name of afterMode) await resolve(ctx, id, name);
        } catch (e) {
          await clickChecked(ctx, id, 'mode.activeWhen').catch(() => {});
          throw e;
        }
        await clickChecked(ctx, id, 'mode.activeWhen');
      }),
    quota,
    ...(media === 'image' ? { generateImage: generate } : { generateVideo: generate }),
    status,
    async download(ctx, job, toDir) {
      if ((await status(ctx, job)).state !== 'ready') throw failure(id, 'DOWNLOAD_FAILED', 'The result is pending.');
      const locator = job.locator as BrowserLocator;
      const scope = { selector: at(ctx.map, 'result.response'), index: locator.responseIndex, url: locator.url };
      const capture = at(ctx.map, 'download.capture');
      const spec: CaptureSpec & {
        surface: string;
        responseSelector: string;
        srcHost?: string;
        fileNamePattern: string;
      } = {
        ...capture,
        surface: id,
        media,
        locator,
        selector: at(ctx.map, 'result.' + media),
        responseSelector: scope.selector,
        srcHost: at(ctx.map, 'result.srcHost'),
        fileNamePattern: at(ctx.map, 'download.fileNamePattern'),
      };
      const click = async () => {
        await ensureVisible(ctx, id, 'download', !!at(ctx.map, 'download.needsVisible'));
        const inMenu = !!at(ctx.map, 'download.menu');
        if (inMenu) {
          const clicked = await withDownloadMenu(ctx, scope, async (menu) => {
            await clickChecked(ctx, id, 'download.menu.item', undefined, menu);
            return true;
          });
          if (clicked) return;
        }
        // The single button Gemini showed before 2026-12-20 stays a fallback.
        const button = at(ctx.map, 'download.button') &&
          await resolve(ctx, id, 'download.button', { scope, optional: inMenu, forClick: true });
        if (!button) throw missing(id, 'download.menu.button');
        await browser(ctx).click(button);
      };
      return [await browser(ctx).capture(spec, join(toDir, job.jobId + (media === 'image' ? '.jpeg' : '.mp4')), click)];
    },
  };
}
