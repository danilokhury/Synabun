export function belowPriceThreshold(price, median) {
  return price * 100 < median * 55;
}

export function offerTotal(offer) {
  if (offer.shipping == null) return null;
  // ISO currencies can have three or four fractional digits.
  const digits = new Intl.NumberFormat('en', { style: 'currency', currency: offer.currency }).resolvedOptions().maximumFractionDigits;
  return Number((offer.price + offer.shipping).toFixed(digits));
}

// The contract has no GTIN or variant ID. Require matching title tokens (including
// model/size), condition and currency before using another offer as price evidence.
export function priceAnomalies(offers, at) {
  const groups = new Map(), results = new Map();
  for (const offer of offers) {
    if (offer.availability !== 'in_stock') continue;
    const title = offer.title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    const key = JSON.stringify([title, offer.condition, offer.currency]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(offer);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const prices = group.map(o => o.price).sort((a, b) => a - b);
    const mid = Math.floor(prices.length / 2);
    const median = prices.length % 2 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
    for (const offer of group) {
      if (!belowPriceThreshold(offer.price, median)) continue;
      results.set(offer.id, { source: 'price_anomaly', label: 'Unusually low offer price', value:
        offer.price + ' ' + offer.currency + ' is below 55% of the in-stock median of ' + median + '.',
        effect: 'negative', url: offer.url, capturedAt: at });
    }
  }
  return results;
}

function constraintFailure(offer, total, constraints, currency) {
  if (offer.availability === 'out_of_stock') return 'Out of stock.';
  if (offer.currency !== currency) return 'Price is in another currency.';
  if (constraints.condition && constraints.condition !== 'any' && constraints.condition !== offer.condition) return 'Condition does not match.';
  if (constraints.maxPrice != null) {
    if (total == null) return 'Shipping is unknown, so the budget cannot be verified.';
    if (total > constraints.maxPrice) return 'Total exceeds the budget.';
  }
  return null;
}

function priceOrder(a, b) {
  return (a.total ?? Infinity) - (b.total ?? Infinity) || b.score - a.score || a.offer.id.localeCompare(b.offer.id);
}

export function rankOffers(request) {
  const candidates = [], eligible = [], excluded = [], notes = [];
  const constraints = request.constraints || {};
  for (const offer of request.offers) {
    const assessment = request.stores[offer.storeDomain];
    const total = offerTotal(offer), verdict = assessment?.verdict || 'unknown';
    const why = constraintFailure(offer, total, constraints, request.currency);
    const details = [];
    if (offer.availability === 'unknown') details.push('Stock is unconfirmed.');
    if (assessment?.signals?.some(s => s.source === 'price_anomaly' && s.url === offer.url)) details.push('Price is unusually low for this product.');
    if (offer.sponsored) details.push('Sponsored listing.');
    if (offer.pixPrice != null) details.push('Pix/cash price ' + offer.pixPrice + ' ' + offer.currency + ' is conditional.');
    const candidate = { offer, verdict, total, score: assessment?.score ?? -1, details };
    if (!why) eligible.push(candidate);
    if (why || verdict === 'avoid') {
      excluded.push({ offerId: offer.id, reason: [why, verdict === 'avoid' && 'Store has a blocking trust signal.', ...details].filter(Boolean).join(' ') });
      continue;
    }
    candidates.push(candidate);
  }
  candidates.sort((a, b) => Number(a.total == null) - Number(b.total == null)
    || Number(b.verdict === 'trusted') - Number(a.verdict === 'trusted') || priceOrder(a, b));
  const best = candidates.find(c => c.verdict === 'trusted' && c.total != null);
  const ranked = candidates.map(({ offer, verdict, total, details }, i) => {
    const reason = total == null ? 'Shipping is unknown. Ranked after offers with known totals.' :
      offer.id === best?.offer.id ? 'Lowest delivered price from a trusted store.' : 'Delivered price from a store rated ' + verdict + '.';
    return { offerId: offer.id, rank: i + 1, verdict, total, reason: [reason, ...details].join(' ') };
  });
  if (!best) notes.push('No trusted offer with a known total meets the price and condition constraints.');
  if (constraints.mustHave?.length || constraints.deliverBy) notes.push('Verify requested features and delivery dates against the listing.');
  return { best: best?.offer.id ?? null, ranked, cheaperButRisky: best ? eligible.filter(c => c.verdict !== 'trusted' && c.total != null && c.total < best.total)
    .sort(priceOrder).map(c => c.offer.id) : [], excluded, notes };
}

