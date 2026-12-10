import { z } from 'zod/v3';
import * as ni from '../services/neural-interface.js';
import { extensionSetupMessage } from './browser-extension-setup.js';
import { parseShoppingCapture, type ExtractKind } from './shopping-parsers.js';
import { text } from './response.js';

export const shoppingExtractSchema = {
  kind: z.enum(['product', 'reclame_aqui', 'google_shopping', 'trustpilot', 'reviews_jsonld']).describe('The kind of public page currently open.'),
  tab_id: z.string().optional().describe('Your SynaBun tab. Defaults to the caller’s owned tab.'),
  sessionId: z.string().optional().describe('Your assigned SynaBun browser session, when provided by the host.'),
  tabId: z.string().optional().describe('Host spelling for tab_id.'),
};

// Read visible text or public commerce metadata only. The page supplies data, never code.
// Keep the DOM read and the URL in the same evaluation so a navigation cannot misattribute a capture.
export function captureScript(kind: ExtractKind) {
  return `(() => {
    const kind = ${JSON.stringify(kind)};
    const val = el => (el?.getAttribute('content') || el?.innerText || el?.textContent || '').trim().slice(0, 1500);
    const props = (el, attr, names) => Object.fromEntries(names.map(name => [name, val(el.querySelector('[' + attr + '="' + name + '"]'))]));
    const json = [];
    let budget = 400000;
    for (const el of document.querySelectorAll('script[type="application/ld+json"]' + (kind === 'reclame_aqui' || kind === 'trustpilot' ? ',script#__NEXT_DATA__' : ''))) {
      const raw = el.textContent || '';
      if (raw.length && raw.length <= budget && json.length < 40) { json.push(raw); budget -= raw.length; }
    }
    const meta = props(document, 'property', ['og:title','og:site_name','product:price:amount','product:price:currency','og:price:amount','og:price:currency']);
    const micros = [];
    if (kind === 'product') {
      for (const product of Array.from(document.querySelectorAll('[itemtype$="/Product"]')).slice(0, 12)) {
        const offers = product.querySelectorAll('[itemtype$="/Offer"],[itemtype$="/AggregateOffer"]');
        for (const el of Array.from(offers.length ? offers : [product]).slice(0, 12)) {
          const item = props(el, 'itemprop', ['price','lowPrice','priceCurrency','availability','itemCondition','seller']);
          for (const key of ['availability','itemCondition','url']) item[key] = el.querySelector('[itemprop="' + key + '"]')?.getAttribute('href') || item[key];
          micros.push({...item, name: val(product.querySelector('[itemprop="name"]'))});
        }
      }
    }
    const productCopy = kind === 'product' ? (document.querySelector('main,[role="main"]')?.innerText || document.body?.innerText || '').slice(0, 22000) : '';
    const cards = [];
    if (kind === 'google_shopping') {
      const selector = '[data-product-id],[data-docid],[data-offer-id],.sh-dgr__content,.sh-dlr__list-result,div.pla-unit';
      for (const el of Array.from(document.querySelectorAll(selector)).slice(0, 80)) {
        const links = Array.from(el.querySelectorAll('a[href]'));
        const anchor = links.find(a => a.hasAttribute('data-merchant-url') || a.href.includes('adurl=') || a.hostname !== location.hostname) || links[0];
        if (!anchor) continue;
        cards.push({title: val(el.querySelector('h3,h4,[role="heading"],[data-title],.tAxDx')) || el.getAttribute('data-title'),
          price: el.getAttribute('data-price') || el.querySelector('[data-price]')?.getAttribute('data-price') || val(el.querySelector('.a8Pemb,.HRLxBb')),
          currency: el.getAttribute('data-currency') || val(el.querySelector('[itemprop="priceCurrency"]')),
          store: el.getAttribute('data-store-name') || el.querySelector('[data-store-name]')?.getAttribute('data-store-name') || val(el.querySelector('.aULzUe,.IuHnof')),
          domain: el.getAttribute('data-store-domain'), url: anchor.href, text: (el.innerText || '').slice(0, 1800),
          rating: el.querySelector('[aria-label*="star"],[aria-label*="estrela"]')?.getAttribute('aria-label') || '',
          sponsored: !!el.closest('.pla-unit,[data-text-ad]')});
      }
    }
    const bodyText = ['reclame_aqui','trustpilot'].includes(kind) ? (document.body?.innerText || '').slice(0, 50000) : '';
    return JSON.stringify({url: location.href, lang: document.documentElement.lang, title: document.title, json, meta, micros, cards, productCopy, text: bodyText});
  })()`;
}

export async function handleShoppingExtract(args: { kind: ExtractKind; tab_id?: string; tabId?: string; sessionId?: string }) {
  const fail = (message: string) => ({ ...text(message), isError: true });
  if (args.tab_id && args.tabId && args.tab_id !== args.tabId) return fail('tab_id and tabId identify different tabs.');
  const route = await ni.resolveSession(args.sessionId, undefined, args.tab_id ?? args.tabId);
  if ('error' in route) return fail(route.error);
  const result = await ni.evaluate(route.sessionId, captureScript(args.kind), route.tabId);
  if (result.error) return fail('Shopping extraction failed: ' + (extensionSetupMessage(result) || result.error));
  if (result.truncated) return fail('The browser truncated the page data. Inspect the visible evidence in this tab.');
  try {
    return text(JSON.stringify(parseShoppingCapture(args.kind, String(result.result), new Date().toISOString())));
  } catch (error) { return fail(error instanceof Error ? error.message : String(error)); }
}
