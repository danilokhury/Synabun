// Shopping prices and capture times use the request locale. The panel supplies the language for labels.
export const SHOPPING_STAGES = ['country', 'sources', 'search', 'stores', 'ranking', 'done'];
const stepStage = { country: 'country', profile: 'sources', search: 'search', offer: 'search', store: 'stores', rank: 'ranking' };
const statusStage = { researching: 'country', searching: 'search', checking: 'stores', ranking: 'ranking', done: 'done' };
const verdicts = new Set(['trusted', 'caution', 'avoid', 'unknown']);

function publicUrl(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function signalText(signal, locale) {
  let value = String(signal.value ?? '').trim();
  if (typeof signal.value === 'number') {
    value = new Intl.NumberFormat(locale).format(signal.value);
    if (signal.source === 'google_store_rating') value += '★';
  }
  if (Number.isFinite(signal.count)) {
    const count = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 }).format(signal.count);
    value += ` (${count})`;
  }
  return [signal.label || signal.source, value].filter(Boolean).join(' · ');
}

export function shoppingView(request, t) {
  const { country, currency, locale, offers = [], stores = {}, steps = [], recommendation } = request;
  const money = (value, code) => Number.isFinite(value)
    ? new Intl.NumberFormat(locale, { style: 'currency', currency: code || currency }).format(value) : '';
  const status = request.status;
  const last = steps.at(-1);
  const latestStage = steps.findLast(step => Object.hasOwn(stepStage, step.stage));
  const stage = SHOPPING_STAGES[Math.max(0, SHOPPING_STAGES.indexOf(statusStage[status]), SHOPPING_STAGES.indexOf(stepStage[latestStage?.stage]))];
  const ranked = [...(recommendation?.ranked || [])].sort((a, b) => a.rank - b.rank);
  const byId = new Map(offers.map(offer => [offer.id, offer]));
  const ranks = new Map(ranked.map(row => [row.offerId, row]));
  const excluded = new Map(recommendation?.excluded?.map(row => [row.offerId, row.reason]));
  const riskyIds = new Set(recommendation?.cheaperButRisky || []);
  const evidence = new Map();
  function evidenceLink(value, label) {
    const url = publicUrl(value);
    if (url && !evidence.has(url.href)) evidence.set(url.href, { url: url.href, text: [label, url.hostname].filter(Boolean).join(' · ') });
  }
  function offerView(id) {
    const offer = byId.get(id);
    if (!offer) return null;
    const assessment = stores[offer.storeDomain];
    const rank = ranks.get(id);
    const rawVerdict = assessment?.verdict || rank?.verdict;
    const format = amount => money(amount, offer.currency);
    const payments = [];
    if (Number.isFinite(offer.pixPrice)) payments.push(t('assistant.shopping.pix', '{price} with Pix', { price: format(offer.pixPrice) }));
    if (offer.installments) {
      const { count, amount, interestFree } = offer.installments;
      if (count > 0 && Number.isFinite(amount)) payments.push(interestFree
        ? t('assistant.shopping.interestFree', '{count} × {price} interest-free', { count, price: format(amount) })
        : t('assistant.shopping.installments', '{count} × {price}', { count, price: format(amount) }));
    }
    const total = Number.isFinite(offer.shipping) ? format(offer.total ?? offer.price + offer.shipping) : '';
    const price = total ? t('assistant.shopping.total', 'Total {price}', { price: total })
      : [format(offer.price), t('assistant.shopping.shippingUnknown', 'Shipping unknown')].filter(Boolean).join(' · ');
    const signals = assessment?.signals || [];
    return {
      id, title: offer.title, store: offer.storeName || offer.storeDomain, price, payments,
      verdict: verdicts.has(rawVerdict) ? rawVerdict : 'unknown',
      signals: signals.slice(0, 3).map(signal => signalText(signal, locale)),
      reasons: [...new Set([rank?.reason, excluded.get(id), ...(assessment?.reasons || [])].filter(Boolean))],
    };
  }
  for (const store of Object.values(stores)) {
    for (const signal of store.signals || []) evidenceLink(signal.url, signal.label);
  }
  for (const offer of offers) {
    evidenceLink(offer.url, offer.title);
    evidenceLink(offer.sourceUrl, offer.title);
  }
  for (const step of steps) evidenceLink(step.url, step.text);
  const best = offerView(recommendation?.best);
  const captures = offers.map(offer => offer.capturedAt).filter(value => Number.isFinite(Date.parse(value)));
  const capturedAt = best && byId.get(best.id).capturedAt || captures.sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  return {
    state: 'ready', query: request.query, country, currency, status, stage, step: last?.text, best,
    alternatives: ranked.filter(row => row.offerId !== best?.id && !riskyIds.has(row.offerId) && !excluded.has(row.offerId)).map(row => offerView(row.offerId)).filter(Boolean),
    risky: [...riskyIds].map(offerView).filter(Boolean),
    stores: Object.values(stores).map(({ domain, verdict, score }) => ({
      domain, verdict: verdicts.has(verdict) ? verdict : 'unknown', score: Number.isFinite(score) ? score : null,
    })),
    evidence: [...evidence.values()], notes: recommendation?.notes || [],
    captured: Number.isFinite(Date.parse(capturedAt)) ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(capturedAt)) : '',
  };
}

export async function readShoppingView(id, t, signal, fetchImpl = fetch) {
  const response = await fetchImpl(`/api/shopping/requests/${encodeURIComponent(id)}`, { credentials: 'same-origin', cache: 'no-store', signal });
  if (response.status === 404) return { state: 'missing' };
  if (!response.ok) throw new Error(`Shopping request HTTP ${response.status}`);
  return shoppingView(await response.json(), t);
}
