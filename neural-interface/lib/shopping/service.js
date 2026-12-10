import { randomUUID } from 'node:crypto';
import { detectCountry } from './country.js';
import { getProfile, validateProfile } from './profiles.js';
import { assessStore } from './scoring.js';
import { offerTotal, priceAnomalies, rankOffers } from './ranking.js';
import { createShoppingStore } from './store.js';
import { check, choice, countryCode, currencyCode, domainName, money, notFound, record, ShoppingError, text, timestamp, webUrl } from './validation.js';

const phases = ['researching', 'searching', 'checking', 'ranking', 'done'];
const stages = { country: 'researching', profile: 'researching', search: 'searching', offer: 'searching', store: 'checking', rank: 'ranking', report: 'ranking' };
const terminal = ['done', 'failed', 'cancelled'];
function advance(req, to) {
  check(!terminal.includes(req.status), 'Shopping request is already finished.');
  if (phases.indexOf(to) > phases.indexOf(req.status)) req.status = to;
}
function constraintsOf(input = {}) {
  record(input, 'constraints');
  const result = {};
  if (input.maxPrice != null) result.maxPrice = money(input.maxPrice, 'maxPrice');
  if (input.condition != null) result.condition = choice(input.condition, ['new', 'used', 'any'], 'requested condition');
  if (input.mustHave != null) {
    check(Array.isArray(input.mustHave) && input.mustHave.length <= 100, 'Invalid required features.');
    result.mustHave = input.mustHave.map(item => text(item, 'feature'));
  }
  if (input.deliverBy != null) { timestamp(input.deliverBy); result.deliverBy = input.deliverBy; }
  return result;
}

function normalizeOffer(input, req, at) {
  record(input, 'offer');
  const url = webUrl(input.url);
  const domain = domainName(input.storeDomain ?? new URL(url).hostname);
  const currency = currencyCode(input.currency ?? req.currency);
  let installments = null;
  if (input.installments != null) {
    const plan = record(input.installments, 'installments');
    check(Number.isSafeInteger(plan.count) && plan.count > 0 && typeof plan.interestFree === 'boolean', 'Invalid installment terms.');
    installments = { count: plan.count, amount: money(plan.amount, 'installment amount'), interestFree: plan.interestFree };
  }
  check(input.sponsored == null || typeof input.sponsored === 'boolean', 'Invalid sponsored flag.');
  const offer = { title: text(input.title, 'offer title'), url, storeDomain: domain, storeName: text(input.storeName ?? domain, 'store name'),
    seller: input.seller == null ? null : text(input.seller, 'seller'), marketplace: input.marketplace == null ? null : text(input.marketplace, 'marketplace'),
    price: money(input.price, 'price'), currency, shipping: input.shipping == null ? null : money(input.shipping, 'shipping'),
    pixPrice: input.pixPrice == null ? null : money(input.pixPrice, 'Pix price'), installments,
    condition: choice(input.condition ?? 'unknown', ['new', 'used', 'refurbished', 'unknown'], 'condition'),
    availability: choice(input.availability ?? 'unknown', ['in_stock', 'out_of_stock', 'unknown'], 'availability'),
    sponsored: input.sponsored ?? false, source: choice(input.source ?? 'store', ['google_shopping', 'comparator', 'marketplace', 'store'], 'offer source'),
    sourceUrl: webUrl(input.sourceUrl ?? url), capturedAt: timestamp(input.capturedAt ?? at) };
  return { ...offer, total: offerTotal(offer) };
}

function computeRecommendation(req, at, profile) {
  const anomalies = priceAnomalies(req.offers, at);
  const byDomain = new Map();
  for (const offer of req.offers) {
    if (!byDomain.has(offer.storeDomain)) byDomain.set(offer.storeDomain, { name: offer.storeName, signals: [] });
    if (anomalies.has(offer.id)) byDomain.get(offer.storeDomain).signals.push(anomalies.get(offer.id));
  }
  for (const [domain, { name, signals }] of byDomain) {
    const previous = req.stores[domain];
    const valid = previous && Date.parse(previous.expiresAt) > Date.parse(at);
    const base = valid ? previous.signals.filter(s => s.source !== 'price_anomaly') : [];
    const assessment = assessStore({ domain, name: previous?.name ?? name, country: req.country, profile, signals: [...base, ...signals], now: at });
    // Ranking does not renew evidence. Request-specific price signals never go into the domain cache.
    if (valid) { assessment.checkedAt = previous.checkedAt; assessment.expiresAt = previous.expiresAt; }
    req.stores[domain] = assessment;
  }
  req.recommendation = rankOffers(req);
}

export function createShoppingService({ now = Date.now, store = createShoppingStore({ now }), countryOptions = {} } = {}) {
  const profile = cc => getProfile(cc, store);
  async function country(override) {
    const saved = store.readCountry();
    const detected = await detectCountry({ ...countryOptions, override: override ?? saved.country, savedProfileCountry: saved.savedProfileCountry ?? countryOptions.savedProfileCountry });
    const researched = store.readProfile(detected.country);
    return researched ? { ...detected, currency: researched.currency, locale: researched.locale } : detected;
  }
  return {
    country,
    async setCountry(cc, requestId) {
      countryCode(cc);
      if (requestId === undefined) {
        store.saveCountry(cc);
        return country(cc);
      }
      const { currency, locale } = profile(cc);
      const request = store.confirmCountry(cc, requestId, (req, at) => {
        if (req.status !== 'researching' || req.offers.length || Object.keys(req.stores).length) {
          throw new ShoppingError('SHOPPING_INVALID', 'Country confirmation requires a researching request with no offers or stores.', 409);
        }
        Object.assign(req, { country: cc, currency, locale });
        req.steps.push({ at, stage: 'country', text: 'Country confirmed: ' + cc });
      });
      return { ...await country(cc), request };
    },
    profile,
    async putProfile(cc, input) {
      countryCode(cc);
      validateProfile(input);
      check(input.country === cc, 'Profile country must match the URL.');
      const detected = await country();
      const result = store.saveProfile({ ...input, origin: 'researched' });
      if (!detected.needsConfirmation && detected.country === cc) store.saveProfileCountry(cc);
      return result;
    },
    async create(input) {
      record(input, 'request');
      const query = text(input.query, 'query', 4096);
      const detected = await country(input.country == null ? undefined : countryCode(input.country));
      const { country: cc, currency, locale } = detected;
      const at = new Date(now()).toISOString();
      return store.createRequest({ query, country: cc, currency, locale, status: 'researching', createdAt: at, updatedAt: at,
        assistantSessionId: input.assistantSessionId == null ? null : text(input.assistantSessionId, 'assistant session ID', 256),
        constraints: constraintsOf(input.constraints), steps: [{ at, stage: 'country', text: 'Shopping country ' + cc + '.' }],
        offers: [], stores: {}, recommendation: null });
    },
    list(limit = 20) {
      check((typeof limit === 'number' || typeof limit === 'string' && /^\d+$/.test(limit)) && Number.isSafeInteger(Number(limit)) && Number(limit) > 0, 'Invalid request limit.');
      return { requests: store.listRequests(Number(limit)) };
    },
    get: store.getRequest,
    step(id, input) {
      const stage = choice(input.stage, Object.keys(stages), 'step stage');
      return store.updateRequest(id, (req, at) => {
        advance(req, stages[stage]);
        req.steps.push({ at, stage, text: text(input.text, 'step text', 4096), ...(input.url == null ? {} : { url: webUrl(input.url) }) });
      });
    },
    offers(id, { offers }) {
      check(Array.isArray(offers) && offers.length > 0 && offers.length <= 60, 'Send 1 to 60 offers.');
      const changed = new Map();
      store.updateRequest(id, (req, at) => {
        advance(req, 'searching');
        const all = new Map(req.offers.map(o => [o.url, o]));
        for (const input of offers) {
          const offer = normalizeOffer(input, req, at);
          const entry = { id: all.get(offer.url)?.id ?? 'off_' + randomUUID(), ...offer };
          all.set(offer.url, entry);
          changed.set(offer.url, entry);
          if (!req.stores[offer.storeDomain]) {
            const cached = store.getCached(offer.storeDomain, req.country);
            if (cached) req.stores[offer.storeDomain] = cached;
          }
        }
        req.offers = [...all.values()];
        req.recommendation = null;
        req.steps.push({ at, stage: 'offer', text: 'Recorded ' + changed.size + ' offer(s).' });
      });
      return { offers: [...changed.values()] };
    },
    recordStore(id, { domain, name, signals }) {
      domain = domainName(domain);
      check(Array.isArray(signals) && signals.length <= 40, 'Send up to 40 signals per store.');
      const req = store.updateRequest(id, (req, at) => {
        advance(req, 'checking');
        const selected = profile(req.country);
        const previous = req.stores[domain] ?? store.getCached(domain, req.country);
        const assessment = assessStore({ domain, name: name ?? previous?.name, country: req.country, profile: selected, signals, now: at });
        const merged = new Map();
        const prior = previous && Date.parse(previous.expiresAt) > Date.parse(at) ? previous.signals : [];
        for (const signal of [...prior, ...assessment.signals]) {
          if (signal.source === 'price_anomaly' && prior.includes(signal)) continue;
          merged.set(JSON.stringify([signal.source, signal.label, signal.url]), signal);
        }
        check(merged.size <= 40, 'At most 40 evidence signals per store.');
        req.stores[domain] = assessStore({ ...assessment, profile: selected, signals: [...merged.values()], now: at });
        req.recommendation = null;
        req.steps.push({ at, stage: 'store', text: domain + ' assessed as ' + req.stores[domain].verdict + '.' });
      });
      const assessment = req.stores[domain];
      const signalsToCache = assessment.signals.filter(s => s.source !== 'price_anomaly');
      store.cacheStore(signalsToCache.length === assessment.signals.length ? assessment : assessStore({
        ...assessment, profile: profile(req.country), signals: signalsToCache, now: assessment.checkedAt }));
      return assessment;
    },
    async cached(domain, cc) {
      const resolved = cc == null ? (await country()).country : countryCode(cc);
      return store.getCached(domain, resolved) ?? notFound('No current assessment for this store and country.');
    },
    rank(id) {
      return store.updateRequest(id, (req, at) => {
        advance(req, 'ranking');
        computeRecommendation(req, at, profile(req.country));
        req.steps.push({ at, stage: 'rank', text: 'Ranked ' + req.recommendation.ranked.length + ' eligible offer(s).' });
      }).recommendation;
    },
    finish(id, { status = 'done', summary } = {}) {
      choice(status, terminal, 'final status');
      const current = store.getRequest(id);
      if (current.status === status) return current;
      return store.updateRequest(id, (req, at) => {
        check(!terminal.includes(req.status), 'Shopping request is already finished.');
        if (status === 'done') {
          advance(req, 'ranking'); computeRecommendation(req, at, profile(req.country));
        }
        req.status = status;
        req.steps.push({ at, stage: 'report', text: summary == null ? 'Shopping request ' + status + '.' : text(summary, 'summary', 8192) });
      });
    },
  };
}

