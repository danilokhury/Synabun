import type { Offer, Signal } from '../services/shopping-types.js';

export type ExtractKind = 'product' | 'reclame_aqui' | 'google_shopping' | 'trustpilot' | 'reviews_jsonld';
type Row = Record<string, unknown>;
interface Capture {
  url: string; title?: string; lang?: string; text?: string; productCopy?: string; meta?: Record<string, string>; json?: string[];
  micros?: Row[]; cards?: Row[];
}
interface Evidence { url: string; capturedAt: string; untrusted: true }
function object(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
}
const string = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim().slice(0, 1500) : '';
const named = (value: unknown) => string(object(value).name || value);
const array = (v: unknown): unknown[] => v == null ? [] : Array.isArray(v) ? v : [v];
function hasType(row: Row, type: string) {
  return array(row['@type']).some(t => string(t).split(/[\/#]/).at(-1)?.toLowerCase() === type.toLowerCase());
}
function rowsFrom(scripts: string[]) {
  const rows: Row[] = [];
  const queue: unknown[] = [];
  for (const script of scripts) {
    try { queue.push(JSON.parse(script)); } catch { /* Other valid scripts on the page can still supply evidence. */ }
  }
  for (let i = 0; i < queue.length && i < 20000; i++) {
    const v = queue[i];
    if (!v || typeof v !== 'object') continue;
    if (!Array.isArray(v)) rows.push(v as Row);
    for (const child of Object.values(v)) if (child && typeof child === 'object' && queue.length < 20000) queue.push(child);
  }
  return rows;
}
function quantity(v: unknown, integer = false): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 && (!integer || Number.isInteger(v)) ? v : undefined;
  let token = string(v).match(/-?\d[\d.,\u00a0 ]*/)?.[0].trim().replace(/[\s\u00a0]/g, '');
  if (!token || token.startsWith('-')) return;
  if (integer) {
    if (!/^\d+$|^\d{1,3}(?:[.,]\d{3})+$/.test(token)) return;
    token = token.replace(/[.,]/g, '');
  } else if (token.includes(',')) {
    token = token.lastIndexOf(',') > token.lastIndexOf('.') ? token.replace(/\./g, '').replace(',', '.') : token.replace(/,/g, '');
  }
  const n = Number(token);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}
function priceAmount(value: unknown, currency: string) {
  const amount = string(value).match(/-?\d[\d.,\u00a0 ]*/)?.[0].trim();
  // A price like "$1,299" has no fractional dollars. Three decimals are valid for currencies such as KWD.
  if (typeof value === 'string' && amount && /^\d{1,3}([.,]\d{3})+$/.test(amount)) {
    const decimals = new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits;
    if ((decimals ?? 2) < 3) return Number(amount.replace(/[.,]/g, ''));
  }
  return quantity(value);
}
function webUrl(v: unknown, base: string) {
  try {
    const u = new URL(string(v) || base, base);
    if (['http:', 'https:'].includes(u.protocol) && !u.username && !u.password) return u;
  } catch { /* A malformed merchant link cannot identify an offer. */ }
  return null;
}
function ratio(value: unknown, high: unknown, low: unknown = 0) {
  const n = quantity(value), max = quantity(high), min = quantity(low);
  if (n === undefined || max === undefined || min === undefined || max <= min || n < min || n > max) return undefined;
  return (n - min) / (max - min);
}
function ratingSignal(p: Evidence, source: string, label: string, value: unknown, rating: number | undefined, count?: number, independent = true): Signal | undefined {
  if (rating === undefined) return;
  return {
    source, label, value: typeof value === 'number' ? value : string(value), rating,
    ...(count !== undefined && { count }), effect: !independent || count === 0 ? 'neutral' : rating >= 0.7 ? 'positive' : rating < 0.5 ? 'negative' : 'neutral',
    url: p.url, capturedAt: p.capturedAt
  };
}

function parseProducts(c: Capture, p: Evidence, rows: Row[]): Offer[] {
  const offers: Offer[] = [];
  const seen = new Set<string>();
  const byId = new Map(rows.filter(r => r['@id'] && Object.keys(r).length > 1).map(r => [r['@id'], r]));
  const deref = (v: unknown) => byId.get(object(v)['@id'] || v) || object(v);
  function record(product: Row, offer: Row) {
    const spec = object(offer.priceSpecification);
    const currency = string(offer.priceCurrency || spec.priceCurrency || product.priceCurrency || c.meta?.['product:price:currency']).toUpperCase();
    const url = webUrl(offer.url || product.url, p.url);
    const title = string(product.name || offer.name || c.meta?.['og:title'] || c.title);
    if (!title || !url || !/^[A-Z]{3}$/.test(currency)) return;
    const price = priceAmount(offer.price ?? spec.price ?? offer.lowPrice, currency);
    if (price === undefined) return;
    const seller = named(deref(offer.seller)) || named(offer.seller) || null;
    const identity = JSON.stringify([url.href, seller, price, currency]);
    if (seen.has(identity) || offers.length >= 24) return;
    seen.add(identity);
    const shipping = object(object(offer.shippingDetails).shippingRate);
    const freight = !shipping.currency || shipping.currency === currency ? quantity(shipping.value) : undefined;
    const state = string(offer.itemCondition || product.itemCondition).toLowerCase();
    const stock = string(offer.availability).toLowerCase();
    const site = c.meta?.['og:site_name'];
    const marketplace = named(offer.marketplace) || (/^(amazon|mercado livre|mercado libre|ebay|shopee|walmart|etsy|aliexpress)\b/i.test(site || '') ? site : null);
    offers.push({
      title, url: url.href, storeDomain: url.hostname.toLowerCase(), storeName: site || url.hostname,
      seller, marketplace: marketplace || null, price, currency, shipping: freight ?? null, total: freight === undefined ? null : Math.round((price + freight) * 100) / 100,
      pixPrice: null, installments: null, condition: /newcondition|^new$/.test(state) ? 'new' : /used/.test(state) ? 'used' : /refurbish/.test(state) ? 'refurbished' : 'unknown',
      availability: /outofstock|soldout/.test(stock) ? 'out_of_stock' : /instock|limitedavailability/.test(stock) ? 'in_stock' : 'unknown',
      sponsored: false, source: marketplace ? 'marketplace' : 'store', sourceUrl: p.url, capturedAt: p.capturedAt
    });
  }
  function add(product: Row, v: unknown) {
    const offer = deref(v);
    if (offer.offers && hasType(offer, 'AggregateOffer')) {
      for (const child of array(offer.offers)) record(product, { priceCurrency: offer.priceCurrency, ...deref(child) });
    } else record(product, offer);
  }
  for (const product of rows.filter(r => hasType(r, 'Product'))) for (const offer of array(product.offers)) add(product, offer);
  if (!offers.length) for (const offer of rows.filter(r => hasType(r, 'Offer') || hasType(r, 'AggregateOffer'))) add(deref(offer.itemOffered), offer);
  if (!offers.length) for (const offer of c.micros || []) record(offer, offer);
  if (!offers.length) record({}, { price: c.meta?.['product:price:amount'] || c.meta?.['og:price:amount'], priceCurrency: c.meta?.['product:price:currency'] || c.meta?.['og:price:currency'] });
  // Visible payment terms apply to the page's sole offer. On a multi-seller page the terms can differ.
  if (offers.length === 1 && offers[0].currency === 'BRL' && c.productCopy) {
    const result = offers[0];
    const pix = /R\$\s*([\d.,]+)\s*(?:à vista\s*)?(?:no|via|com)\s+pix\b|\bpix\s*:?\s*R\$\s*([\d.,]+)/i.exec(c.productCopy);
    result.pixPrice = quantity(pix?.[1] || pix?.[2]) ?? null;
    const plan = /\b(\d{1,2})\s*x\s*(?:de\s*)?R\$\s*([\d.,]+)\s*(sem|com)\s+juros/i.exec(c.productCopy);
    const amount = quantity(plan?.[2]);
    if (plan && Number(plan[1]) > 0 && amount !== undefined) {
      result.installments = { count: Number(plan[1]), amount, interestFree: plan[3].toLowerCase() === 'sem' };
    }
  }
  return offers;
}

function parseReclameAqui(c: Capture, p: Evidence, rows: Row[]): Signal[] {
  const body = c.text || '', signals: Signal[] = [];
  const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f_ -]/g, '').toLowerCase();
  const fields: [string, string[], RegExp, 'score' | 'metric' | 'text' | 'count'][] = [
    ['Reputation', ['reputationLabel', 'reputationName', 'reputation', 'raStatus'], /(?:reputa[çc][aã]o[^\n]{0,30}[:\s]+)(RA\s*1000|Ótim[oa]|Bom|Boa|Regular|Ruim|Péssim[oa]|Não recomendad[oa]|Sem reputação)/i, 'text'],
    ['Nota', ['reputationScore', 'raScore', 'finalScore', 'companyScore'], /(?:nota(?: geral)?|avalia[çc][aã]o média)(?:\s+(?:é|de))*\s*:?\s*([\d]+[.,]?\d*)\s*(?:\/\s*10|de 10)?/i, 'score'],
    ['Respondidas (%)', ['answeredPercent', 'answeredPercentage', 'answeredComplainsPercentage', 'responseRate', 'percentageAnswered'], /([\d.,]+)\s*%\s*(?:das?\s+reclamações\s+)?respondidas|respondeu\s+([\d.,]+)\s*%|respondidas\s*:?\s*([\d.,]+)\s*%/i, 'metric'],
    ['Resolvidas (%)', ['solvedPercent', 'solvedPercentage', 'solutionIndex', 'solutionRate', 'resolvedRate'], /(?:resolveu|resolvidas|índice de solução)\s*:?\s*([\d.,]+)\s*%|([\d.,]+)\s*%\s*(?:das?\s+reclamações\s+)?resolvidas/i, 'metric'],
    ['Voltaria a fazer negócio (%)', ['dealAgain', 'wouldBuyAgain', 'wouldDoBusinessAgain', 'businessAgainPercentage'], /([\d.,]+)\s*%[^.%]{0,55}voltariam? a fazer neg[óo]cio|voltariam? a fazer neg[óo]cio\s*:?\s*([\d.,]+)\s*%/i, 'metric'],
    ['Nota do consumidor', ['consumerScore', 'consumerAverage', 'consumerRating', 'averageRating'], /nota (?:do|dos) consumidor(?:es)?\s*:?\s*([\d.,]+)/i, 'metric'],
    ['Period', ['periodLabel', 'periodName', 'period'], /(últimos?\s+\d+\s+meses|\d{2}\/\d{2}\/\d{4}\s*(?:a|até|-)\s*\d{2}\/\d{2}\/\d{4})/i, 'text'],
    ['Complaint count', ['complaintCount', 'complaintsCount', 'totalComplaints', 'complainsCount', 'complaints'], /(?:recebeu\s+)([\d.,]+)\s+reclamações|(?:reclamações recebidas|total de reclamações)\s*:?\s*([\d.,]+)/i, 'count'],
    ['CNPJ', ['cnpj'], /CNPJ\s*:?\s*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/i, 'text'],
  ];
  // Keep structured metrics in one period. A page can embed several years of company statistics.
  const keys = new Set(fields.slice(0, 8).flatMap(f => f[1].map(norm)));
  const metricRows = rows.map(row => Object.fromEntries(Object.entries(row).map(([k, v]) => [norm(k), v])))
    .map(row => ({ row, hits: Object.keys(row).filter(k => keys.has(k)).length })).filter(x => x.hits).sort((a, b) => b.hits - a.hits);
  const primary = metricRows[0]?.row || {};
  const company = rows.find(row => hasType(row, 'Organization') || hasType(row, 'LocalBusiness'));
  const aggregate = object(company?.aggregateRating || rows.find(row => hasType(row, 'AggregateRating')));
  const aggregateScore = ratio(aggregate.ratingValue, aggregate.bestRating ?? 5);
  for (const [label, aliases, re, type] of fields) {
    let raw = aliases.map(k => primary[norm(k)]).find(v => string(v));
    if (label === 'Nota' && raw == null && aggregateScore !== undefined) raw = Number((aggregateScore * 10).toFixed(2));
    if (label === 'CNPJ' && !raw) raw = rows.find(r => r.cnpj)?.cnpj;
    const matches = re.exec(body);
    const value = string(raw) || matches?.slice(1).find(Boolean);
    if (!value) continue;
    const n = quantity(value, type === 'count');
    if (type !== 'text' && n === undefined) continue;
    if (n !== undefined && ((label === 'Nota' || label === 'Nota do consumidor') && n > 10 || label.endsWith('(%)') && n > 100)) continue;
    let effect: Signal['effect'] = 'neutral';
    const rating = type === 'score' ? ratio(n, 10) : undefined;
    if (rating !== undefined) effect = rating >= 0.7 ? 'positive' : rating < 0.5 ? 'negative' : 'neutral';
    if (label === 'Reputation') {
      if (/ótim|^bo[am]$|ra\s*1000/i.test(value)) effect = 'positive';
      if (/péssim|ruim|não recomendad/i.test(value)) effect = 'negative';
    }
    signals.push({
      source: 'reclame_aqui', label, value: type === 'text' ? value : n!, effect, ...(rating !== undefined && { rating }),
      ...(type === 'count' && { count: n }), url: p.url, capturedAt: p.capturedAt
    });
  }
  return signals;
}

function parseTrustpilot(c: Capture, p: Evidence, rows: Row[]): Signal[] {
  const body = c.text || '';
  const company = rows.find(r => hasType(r, 'Organization') || hasType(r, 'LocalBusiness'));
  const aggregate = object(company?.aggregateRating || rows.find(r => hasType(r, 'AggregateRating')));
  const tp = rows.find(r => r.trustScore !== undefined);
  const score = tp?.trustScore ?? aggregate.ratingValue ?? /TrustScore\s*[:\s]*([\d]+(?:[.,]\d+)?)/i.exec(body)?.[1];
  const count = quantity(tp?.numberOfReviews ?? aggregate.reviewCount ?? aggregate.ratingCount
    ?? /([\d][\d., ]*)\s+(?:reviews|avaliações)/i.exec(body)?.[1]
    ?? /(?:reviews|avaliações)\s*[·:]?\s*([\d][\d.,]*)/i.exec(body)?.[1], true);
  const rating = ratingSignal(p, 'trustpilot', 'TrustScore', score, ratio(score, aggregate.bestRating || 5), count);
  const signals = rating ? [rating] : [];
  const claimed = rows.find(r => typeof r.isClaimed === 'boolean')?.isClaimed;
  const status = typeof claimed === 'boolean' ? (claimed ? 'claimed' : 'unclaimed') : /unclaimed profile/i.test(body) ? 'unclaimed'
    : /claimed profile|perfil reivindicado/i.test(body) ? 'claimed' : null;
  if (status) signals.push({ source: 'trustpilot', label: 'Profile', value: status, effect: 'neutral', url: p.url, capturedAt: p.capturedAt });
  return signals;
}

const currencies = new Set(Intl.supportedValuesOf('currency'));
const symbols: [RegExp, string][] = [
  [/R\$/i, 'BRL'], [/US\$/i, 'USD'], [/(?:CA|C)\$/i, 'CAD'], [/(?:AU|A)\$/i, 'AUD'],
  [/NZ\$/i, 'NZD'], [/MX\$/i, 'MXN'], [/€/, 'EUR'], [/£/, 'GBP'], [/₹/, 'INR'], [/₩/, 'KRW'], [/₺/, 'TRY'],
];
function cardCurrency(card: Row, label: string, language?: string) {
  const code = [string(card.currency), ...(label.match(/\b[A-Z]{3}\b/g) || [])].find(code => currencies.has(code));
  if (code) return code;
  const literal = symbols.find(([pattern]) => pattern.test(label));
  if (literal) return literal[1];
  const region = language?.split('-').at(-1)?.toUpperCase() || '';
  if (/[¥￥]/.test(label)) return ({ JP: 'JPY', CN: 'CNY' } as Record<string, string>)[region];
  if (/\$/.test(label)) return ({ US: 'USD', CA: 'CAD', AU: 'AUD', NZ: 'NZD', MX: 'MXN', SG: 'SGD', AR: 'ARS', CL: 'CLP' } as Record<string, string>)[region];
}
function googleTarget(card: Row, source: string) {
  if (!card.url) return null;
  let url = webUrl(card.url, source);
  if (!url) return null;
  const intermediary = (u: URL) => u.hostname === new URL(source).hostname || /(^|\.)(googleadservices\.com|doubleclick\.net)$/.test(u.hostname);
  if (intermediary(url)) {
    const merchant = url.searchParams.get('adurl') || url.searchParams.get('url') || url.searchParams.get('q');
    if (merchant && /^https?:\/\//i.test(merchant)) url = webUrl(merchant, source);
  }
  if (!url) return null;
  const domain = intermediary(url) ? string(card.domain).toLowerCase() : url.hostname;
  if (!domain || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(domain)) return null;
  return { url: url.href, domain };
}

function parseGoogle(c: Capture, p: Evidence) {
  const offers: Offer[] = [], signals: Signal[] = [], storeSignals: { domain: string; signal: Signal }[] = [];
  for (const card of c.cards || []) {
    const body = string(card.text), title = string(card.title), store = string(card.store);
    const rawPrice = string(card.price) || body.match(/(?:R\$|US\$|[A-Z]{3}|[$€£¥￥₹₩₺])\s*\d[\d., ]*|\d[\d., ]*\s*(?:€|[A-Z]{3})/)?.[0];
    const currency = cardCurrency(card, (rawPrice || '') + ' ' + body, c.lang);
    if (!currency) continue;
    const price = priceAmount(rawPrice, currency);
    const target = googleTarget(card, p.url);
    if (!target || !title || price === undefined) continue;
    const { url, domain } = target;
    if (offers.some(o => o.url === url && o.storeDomain === domain)) continue;
    offers.push({
      title, url, storeDomain: domain, storeName: store || domain, seller: null, marketplace: null, price, currency,
      shipping: null, total: null, pixPrice: null, installments: null, condition: 'unknown', availability: 'unknown',
      sponsored: card.sponsored === true || /\bsponsored\b|\bpatrocinad[oa]\b/i.test(body),
      source: 'google_shopping', sourceUrl: p.url, capturedAt: p.capturedAt,
    });
    // Only a seller-specific rating counts. Product stars on a shopping card describe the item.
    const ratingText = string(card.rating) + ' ' + body;
    const score = /(?:store rating|seller rating|avaliação da loja)\s*[:·]?\s*(\d(?:[.,]\d+)?)/i.exec(ratingText)?.[1]
      || /(\d(?:[.,]\d+)?)\s*(?:stars?|estrelas)\s*(?:for (?:the )?(?:store|seller)|da loja)/i.exec(ratingText)?.[1];
    const count = quantity(/\(([\d.,]+)\)|([\d.,]+)\s*(?:store reviews|seller reviews|avaliações da loja)/i.exec(ratingText)?.slice(1).find(Boolean), true);
    const signal = ratingSignal(p, 'google_store_rating', `Store rating: ${store || domain}`, score, ratio(score, 5), count);
    if (signal) { signals.push(signal); storeSignals.push({ domain, signal }); }
    if (offers.length >= 24) break;
  }
  return { offers, signals, storeSignals };
}

/** Parse a single JSON capture of public DOM fields. Never evaluate scripts embedded in a page. */
export function parseShoppingCapture(kind: ExtractKind, json: string, capturedAt: string) {
  const c: Capture = JSON.parse(json);
  const url = webUrl(c.url, c.url);
  if (!url) throw new Error('Shopping extraction requires a public HTTP(S) page.');
  const p: Evidence = { url: url.href, capturedAt, untrusted: true };
  const rows = rowsFrom(c.json || []);
  let offers: Offer[] = [], signals: Signal[] = [], storeSignals: { domain: string; signal: Signal }[] = [];
  switch (kind) {
    case 'product': offers = parseProducts(c, p, rows); break;
    case 'reclame_aqui':
      if (!/(^|\.)reclameaqui\.com\.br$/.test(url.hostname) || !/^\/empresa\//.test(url.pathname)) throw new Error('Open the Reclame Aqui company page before extracting its reputation.');
      signals = parseReclameAqui(c, p, rows); break;
    case 'trustpilot':
      if (!/(^|\.)trustpilot\.com$/.test(url.hostname) || !/^\/review\//.test(url.pathname)) throw new Error('Open the Trustpilot company review page.');
      signals = parseTrustpilot(c, p, rows); break;
    case 'google_shopping':
      if (!/^(?:(?:www|shopping)\.)?google\.(?:com|[a-z]{2}|com\.[a-z]{2}|co\.[a-z]{2})$/.test(url.hostname)) throw new Error('Open Google Shopping results.');
      ({ offers, signals, storeSignals } = parseGoogle(c, p)); break;
    case 'reviews_jsonld':
      for (const r of rows.filter(row => hasType(row, 'AggregateRating') || row.ratingValue !== undefined && (row.reviewCount !== undefined || row.ratingCount !== undefined))) {
        const signal = ratingSignal(p, 'reviews_jsonld', 'Page aggregate rating', r.ratingValue, ratio(r.ratingValue, r.bestRating || 5),
          quantity(r.reviewCount ?? r.ratingCount, true), false);
        if (signal && signals.length < 24) signals.push(signal);
      }
  }
  return { offers, signals, ...(kind === 'google_shopping' && { storeSignals }), provenance: p };
}
