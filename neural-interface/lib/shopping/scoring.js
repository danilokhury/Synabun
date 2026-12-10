import { getProfile } from './profiles.js';
import { belowPriceThreshold } from './ranking.js';
import { check, choice, countryCode, domainName, record, text, timestamp, webUrl } from './validation.js';

const DAY = 86_400_000;
const marketplaces = [
  'amazon.com', 'amazon.com.br', 'amazon.co.uk', 'amazon.ca', 'amazon.de', 'amazon.fr', 'amazon.in', 'amazon.co.jp',
  'mercadolivre.com.br', 'mercadolibre.com', 'mercadolibre.com.mx', 'mercadolibre.com.ar', 'mercadolibre.cl',
  'mercadolibre.com.co', 'mercadolibre.com.pe', 'ebay.com', 'ebay.co.uk', 'shopee.com.br', 'rakuten.co.jp',
];
const effects = ['positive', 'neutral', 'negative', 'blocker'];
export function domainAgeEffect(days, domain, at) {
  if (days < 30 && !marketplaces.some(host => domain === host || domain.endsWith('.' + host))) return 'blocker';
  const date = new Date(at);
  const cutoff = new Date(date);
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 6);
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(date.getUTCDate(), lastDay));
  return days < (date - cutoff) / DAY ? 'negative' : 'neutral';
}
const defaultRating = { positive: 0.85, neutral: 0.5, negative: 0.2, blocker: 0 };
const fold = value => String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
function number(value) {
  if (typeof value === 'string') value = value.trim().replace(',', '.').replace(/%$/, '');
  return (typeof value === 'number' || (typeof value === 'string' && value !== '')) && Number.isFinite(Number(value)) ? Number(value) : null;
}
function bounded(raw, max, field) {
  const n = number(raw);
  check(n !== null && n >= 0 && n <= max, 'Invalid ' + field + '.');
  return n;
}

// Extractors can send several observations for one source. Keep context (e.g.
// 6-month period and complaint volume) on the ledger without treating each
// number as another company rating.
function metadata(source, label) {
  const field = fold(label);
  if (source === 'reclame_aqui') return /^(respondidas|voltaria a fazer negocio|nota do consumidor|periodo?|period|complaint count|cnpj)\b/.test(field);
  return /^(review count|number of reviews|rating count|period|cnpj)$/.test(field)
    || source === 'trustpilot' && /^(profile|claimed profile|profile status)$/.test(field);
}

function reputationRA(raw, value, label) {
  if (/^(resolvidas|resolved|solve rate)\b/.test(fold(label))) {
    return bounded(value, 100, 'resolution percentage') < 50 ? 'negative' : 'neutral';
  }
  const detail = fold([raw.reputation, raw.label, label, typeof value === 'string' ? value : ''].join(' '));
  if (/\bnao recomendad[ao]\b/.test(detail)) return 'blocker';
  const rate = number(raw.solveRate ?? raw.resolutionRate);
  const solved = raw.solved ?? raw.solvedPercent ?? raw.resolutionPercent ?? (rate != null && rate <= 1 ? rate * 100 : rate);
  if (solved != null && bounded(solved, 100, 'resolution percentage') < 50) return 'negative';
  if (/\bruim\b/.test(detail)) return 'negative';
  if (/\bregular\b|\bsem indice\b/.test(detail)) return 'neutral';
  if (/\b(bom|otim[ao]|ra\s*1000)\b/.test(detail)) return 'positive';
  const nota = raw.nota ?? number(typeof value === 'string' ? value.replace(/\s*\/\s*10$/, '') : value);
  if (nota == null) return null;
  const score = bounded(nota, 10, 'Reclame Aqui score');
  return score >= 7 ? 'positive' : score >= 6 ? 'neutral' : score >= 5 ? 'negative' : 'blocker';
}

function deriveEffect(src, raw, value, label, spec, domain, at) {
  if (metadata(src, label)) return 'neutral';
  if (src === 'reclame_aqui') return reputationRA(raw, value, label);
  if (src === 'domain_age') {
    const days = number(raw.days ?? value);
    if (days === null) return null;
    check(days >= 0, 'Invalid registration age.');
    return domainAgeEffect(days, domain, at);
  }
  if (src === 'company_registry') {
    const status = fold(raw.status ?? raw.situacao ?? raw.descricao_situacao_cadastral ?? value);
    if (/^(?:inativ[ao]|inactive|baixad[ao]|cancelled|suspens[ao]|inapt[ao]|nula|closed|dissolved)\b/.test(status)) return 'blocker';
    if (/^(?:ativ[ao]|active)\b/.test(status)) {
      const started = raw.startedAt ?? raw.startDate ?? raw.data_inicio_atividade;
      if (!started) return null;
      const cutoff = new Date(at);
      cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 2);
      return Date.parse(started) < cutoff.getTime() ? 'positive' : 'neutral';
    }
  }
  if (spec?.kind === 'blocklist' || src === 'blocklist' || src === 'procon_blocklist') {
    if (raw.hit === true || /^(hit|listed|true|match|blocked)$/.test(fold(value))) return 'blocker';
  }
  if (src === 'price_anomaly' && raw.price != null && raw.median != null) {
    return belowPriceThreshold(bounded(raw.price, Number.MAX_SAFE_INTEGER, 'offer price'), bounded(raw.median, Number.MAX_SAFE_INTEGER, 'median price')) ? 'negative' : 'neutral';
  }
  // An explicitly scored 10-point review service need not use a five-star scale.
  const numeric = number(typeof value === 'string' ? value.replace(/\s*(?:\/|out of)\s*5(?:\s*stars?)?$/i, '') : value);
  const stars = raw.stars ?? (spec?.kind === 'reviews' && numeric != null && (numeric <= 5 || !raw.effect) ? numeric : null);
  if (stars != null) {
    const score = bounded(stars, 5, 'star rating');
    return score >= 4.3 ? 'positive' : score >= 3.5 ? 'neutral' : 'negative';
  }
  return null;
}

export function normalizeSignal(input, { profile, domain, at }) {
  record(input, 'signal');
  const src = text(input.source, 'signal source', 80);
  check(/^[a-z][a-z0-9_]*$/.test(src), 'Invalid signal source.');
  const spec = profile.sources.find(s => s.id === src);
  const raw = input.value && typeof input.value === 'object' ? record(input.value, 'signal value') : input;
  const firstValue = input.value ?? input.stars ?? input.days ?? input.status ?? input.reputation ?? input.nota ?? input.hit;
  check(firstValue != null, 'A signal requires a value.');
  const value = typeof firstValue === 'object' ? JSON.stringify(firstValue) : firstValue;
  check(typeof value === 'number' ? Number.isFinite(value) : String(value).length <= 4096, 'Invalid signal value.');
  const label = text(input.label ?? spec?.name ?? src.replaceAll('_', ' '), 'signal label');
  if (input.effect != null) choice(input.effect, effects, 'signal effect');
  const derived = deriveEffect(src, raw, firstValue, label, spec, domain, at);
  let effect = derived ?? input.effect ?? 'neutral';
  // A supplied adverse finding (especially a blocker) survives normalization.
  if (input.effect === 'blocker' || (input.effect === 'negative' && effect !== 'blocker')) effect = input.effect;
  const signal = { source: src, label, value: typeof value === 'number' ? value : String(value), effect,
    capturedAt: timestamp(input.capturedAt ?? at) };
  if (input.rating != null) signal.rating = bounded(input.rating, 1, 'normalized rating');
  const count = raw.count ?? input.count;
  if (count != null) {
    check(Number.isSafeInteger(count) && count >= 0, 'Invalid review count.');
    signal.count = count;
  }
  if (input.url != null) signal.url = webUrl(input.url);
  return signal;
}

export function assessStore({ domain, name, country, signals = [], profile = getProfile(country), now = Date.now() }) {
  domain = domainName(domain);
  countryCode(country);
  const checkedAt = new Date(typeof now === 'function' ? now() : now).toISOString();
  const sources = new Map(profile.sources.map(s => [s.id, s]));
  const normalized = signals.map(input => normalizeSignal(input, { profile, domain, at: checkedAt }));
  let reputation = false, positive = false, primaryNegative = false, blocked = false;
  let weightSum = 0, weighted = 0;
  const reasons = [];
  for (const signal of normalized) {
    const spec = sources.get(signal.source);
    const effect = signal.effect;
    blocked ||= effect === 'blocker';
    primaryNegative ||= spec?.primary === true && effect === 'negative';
    if (metadata(signal.source, signal.label) && effect !== 'blocker') continue;
    const noIndex = signal.source === 'reclame_aqui' && /\bsem indice\b/.test(fold(signal.value + ' ' + signal.label));
    const rep = !noIndex && signal.count !== 0 && (spec?.kind === 'complaints' || spec?.kind === 'reviews' || spec?.kind === 'marketplace');
    reputation ||= rep;
    positive ||= rep && spec.kind !== 'marketplace' && effect === 'positive';
    let weight = spec?.weight ?? (signal.source === 'https' ? 0.15 : 0.5);
    let rating = signal.rating ?? defaultRating[effect];
    if (effect === 'blocker') rating = 0;
    if (effect === 'negative') rating = Math.min(rating, 0.3);
    // Shrink sparse star ratings toward neutral; works even for a single source.
    if (spec?.kind === 'reviews' && (signal.count ?? 0) < 30) {
      const confidence = 0.1 + (signal.count ?? 0) / 150;
      weight *= confidence;
      rating = 0.5 + (rating - 0.5) * confidence;
    }
    weighted += rating * weight;
    weightSum += weight;
    if (effect !== 'neutral') {
      let reason;
      if (signal.source === 'domain_age' && typeof signal.value === 'number') reason = 'The domain was registered ' + signal.value + ' days ago.';
      else if (signal.source === 'price_anomaly') reason = 'The offer is below 55% of the comparable in-stock median.';
      else if (spec?.kind === 'blocklist' && effect === 'blocker') reason = 'The domain appears on ' + spec.name + '.';
      else if (signal.source === 'company_registry' && effect === 'blocker') reason = 'The company registry reports an inactive registration.';
      else if (spec?.kind === 'reviews' && typeof signal.value === 'number') reason = signal.label + ' reports ' + signal.value
        + (signal.count != null ? ' from ' + signal.count + ' reviews.' : '.');
      else reason = signal.label + (effect === 'blocker' ? ' is a reason to avoid this store.' :
        effect === 'negative' ? ' raises a concern.' : ' supports this store.');
      reasons.push(reason);
    }
  }
  const verdict = blocked ? 'avoid' : !reputation ? 'unknown' : positive && !primaryNegative ? 'trusted' : 'caution';
  if (!reputation) reasons.push('No merchant complaint or review evidence is available.');
  else if (!positive && !blocked) reasons.push('The available reviews do not establish a positive reputation.');
  return { domain, name: text(name ?? domain, 'store name'), country, verdict, score: weightSum ? Math.round(100 * weighted / weightSum) : null,
    signals: normalized, reasons: [...new Set(reasons)], checkedAt, expiresAt: new Date(Date.parse(checkedAt) + 30 * DAY).toISOString() };
}

