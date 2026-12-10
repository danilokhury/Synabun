import { countryInfo } from './country.js';
import { createShoppingStore } from './store.js';
import { check, choice, countryCode, currencyCode, record, text, timestamp, webUrl } from './validation.js';

const kinds = ['complaints', 'reviews', 'registry', 'blocklist', 'marketplace', 'price_compare', 'price_history', 'safety'];
const guidance = {
  complaints: 'Match the business and capture the period, complaint count, responses and outcomes where published.',
  reviews: 'Match the retailer and record its rating, scale, review count and period. Distinguish store reviews from product reviews.',
  registry: 'Match the legal entity to the merchant. Capture its identifier, registration date and current status.',
  blocklist: 'Record an exact domain match, the warning and its publication date. An absent listing gives no assurance.',
  marketplace: 'Match the actual seller on the listing. Record its reputation tier, feedback and transaction count.',
  price_compare: 'Match the exact model and condition. Record each merchant, in-stock price, currency and delivery cost.',
  price_history: 'Record the exact model, price range and dates shown in its history.',
  safety: 'Capture the exact domain or business named in a warning, the finding and its date.',
};
const weights = { complaints: 0.95, reviews: 0.8, registry: 0.55, blocklist: 1, marketplace: 0.7, price_compare: 0.2, price_history: 0.3, safety: 0.65 };
function source(id, name, kind, url, howToRead = guidance[kind], weight = weights[kind]) {
  return { id, name, kind, url, howToRead, weight };
}

const trustpilot = source('trustpilot', 'Trustpilot', 'reviews', 'https://www.trustpilot.com/review/{domain}');
const googleRating = source('google_store_rating', 'Google Shopping store ratings', 'reviews', 'https://www.google.com/shopping/ratings/account/lookup?q={domain}');
const safeBrowsing = source('safe_browsing', 'Google Safe Browsing transparency report', 'safety', 'https://transparencyreport.google.com/safe-browsing/search?url={domain}');
const rdap = source('domain_age', 'RDAP domain registration', 'registry', 'https://rdap.org/domain/{domain}', 'Read the registration event date and record age in days. A recent registration merits scrutiny.', 0.5);
const globalSources = [trustpilot, googleRating,
  source('scamadviser', 'ScamAdviser', 'safety', 'https://www.scamadviser.com/check-website/{domain}', 'Record the automated trust score, date and underlying warnings.'),
  safeBrowsing, rdap];
const bbb = source('bbb', 'Better Business Bureau', 'complaints', 'https://www.bbb.org/search?find_text={query}', 'Record the BBB letter grade and recent complaint totals and resolution, separately from customer stars.');
const trustedShops = source('trusted_shops', 'Trusted Shops', 'reviews', 'https://www.trustedshops.eu/', 'Verify the seal on the issuer’s page for the exact store and record rating, count and certificate status.');
const ml = (url) => source('marketplace_reputation', 'Mercado Libre seller reputation', 'marketplace', url, 'Capture the seller ID, MercadoLíder status, reputation thermometer and sales volume for this listing.');
const pc = (id, name, url) => source(id, name, 'price_compare', url);
const registry = (id, name, url) => source(id, name, 'registry', url);
const safety = (id, name, url) => source(id, name, 'safety', url);
const review = (id, name, url) => source(id, name, 'reviews', url);
const complaints = (id, name, url) => source(id, name, 'complaints', url);
const localSources = {
  BR: [
    source('reclame_aqui', 'Reclame Aqui', 'complaints', 'https://www.reclameaqui.com.br/busca/?q={query}',
      'Use the 6-month period. Capture RA1000 / Ótimo / Bom / Regular / Ruim / Não recomendada / Sem índice, nota (0–10), % respondidas, % resolvidas, % voltaria a fazer negócio and nota do consumidor.', 1),
    complaints('consumidor_gov', 'Consumidor.gov.br', 'https://www.consumidor.gov.br/'),
    source('procon_blocklist', 'Procon-SP — Evite estes sites', 'blocklist', 'https://sistemas.procon.sp.gov.br/evitesite/list/evitesites.php'),
    source('company_registry', 'Receita Federal CNPJ via BrasilAPI', 'registry', 'https://brasilapi.com.br/api/cnpj/v1/{query}',
      'Match razão social and nome fantasia to the seller. Record situação cadastral (ATIVA or other status) and data de início de atividade.'),
    ml('https://www.mercadolivre.com.br/'),
    source('ebit', 'Ebit store certification', 'reviews', 'https://www.ebit.com.br/', 'Verify the seal on Ebit for the exact store. Record the medal, purchase-experience rating and survey count shown.'),
    source('trustvox', 'Trustvox verified reviews', 'reviews', 'https://site.trustvox.com.br/', 'Check the seal and verified-purchase attribution. Capture the merchant rating and review count separately from product reviews.'),
    source('confi', 'Confi store seal', 'reviews', 'https://www.confi.com.vc/', 'Check the merchant named on the issuer’s certificate and record the seal status, rating and number of evaluations shown.'),
    pc('google_shopping', 'Google Shopping', 'https://www.google.com/search?tbm=shop&q={query}'),
    pc('buscape', 'Buscapé', 'https://www.buscape.com.br/search?q={query}'), pc('zoom', 'Zoom', 'https://www.zoom.com.br/search?q={query}'),
    source('zoom_history', 'Zoom histórico de preços', 'price_history', 'https://www.zoom.com.br/search?q={query}'),
    source('buscape_history', 'Buscapé histórico de preços', 'price_history', 'https://www.buscape.com.br/search?q={query}'),
  ],
  US: [bbb, review('sitejabber', 'Sitejabber', 'https://www.sitejabber.com/reviews/{domain}'),
    safety('ftc', 'Federal Trade Commission consumer alerts', 'https://consumer.ftc.gov/consumer-alerts')],
  CA: [bbb, safety('antifraud_centre', 'Canadian Anti-Fraud Centre', 'https://antifraudcentre-centreantifraude.ca/'),
    registry('corporations_canada', 'Corporations Canada', 'https://ised-isde.canada.ca/site/corporations-canada/en')],
  MX: [complaints('profeco', 'PROFECO Buró Comercial', 'https://burocomercial.profeco.gob.mx/'), ml('https://www.mercadolibre.com.mx/')],
  AR: [trustpilot, safety('defensa_consumidor', 'Defensa del Consumidor', 'https://www.argentina.gob.ar/defensadelconsumidor'), ml('https://www.mercadolibre.com.ar/')],
  CL: [googleRating, safety('sernac', 'SERNAC consumer alerts', 'https://www.sernac.cl/'), pc('solotodo', 'SoloTodo', 'https://www.solotodo.cl/')],
  CO: [googleRating, safety('sic', 'Superintendencia de Industria y Comercio', 'https://www.sic.gov.co/'), ml('https://www.mercadolibre.com.co/')],
  PE: [googleRating, safety('indecopi', 'Indecopi — Mira a quién le compras', 'https://enlinea.indecopi.gob.pe/miraaquienlecompras/'), ml('https://www.mercadolibre.com.pe/')],
  GB: [trustpilot, review('which', 'Which? retailer surveys', 'https://www.which.co.uk/'),
    registry('companies_house', 'Companies House', 'https://find-and-update.company-information.service.gov.uk/search?q={query}'),
    pc('pricerunner', 'PriceRunner UK', 'https://www.pricerunner.com/'), safety('citizens_advice', 'Citizens Advice consumer service', 'https://www.citizensadvice.org.uk/consumer/')],
  IE: [trustpilot, registry('cro', 'Companies Registration Office', 'https://core.cro.ie/'), safety('ccpc', 'Competition and Consumer Protection Commission', 'https://www.ccpc.ie/consumers/')],
  DE: [trustedShops, safety('fakeshop_finder', 'Verbraucherzentrale Fakeshop-Finder', 'https://www.verbraucherzentrale.de/fakeshopfinder-71560'),
    pc('idealo', 'idealo Deutschland', 'https://www.idealo.de/preisvergleich/MainSearchProductCategory.html?q={query}'), pc('geizhals', 'Geizhals', 'https://geizhals.de/?fs={query}'),
    source('handelsregister', 'Impressum / Handelsregister', 'registry', 'https://www.handelsregister.de/', 'Match the legal name and registration number in the shop’s Impressum with the official register.')],
  AT: [trustedShops, safety('watchlist_internet', 'Watchlist Internet', 'https://www.watchlist-internet.at/'), pc('geizhals', 'Geizhals Österreich', 'https://geizhals.at/?fs={query}')],
  CH: [trustpilot, registry('zefix', 'Zefix commercial register', 'https://www.zefix.ch/'), pc('toppreise', 'Toppreise', 'https://www.toppreise.ch/')],
  FR: [review('avis_verifies', 'Avis Vérifiés', 'https://www.avis-verifies.com/'), safety('signalconso', 'SignalConso', 'https://signal.conso.gouv.fr/'),
    pc('ledenicheur', 'leDénicheur', 'https://ledenicheur.fr/'), pc('idealo', 'idealo France', 'https://www.idealo.fr/')],
  ES: [trustpilot, complaints('ocu', 'OCU public complaints', 'https://www.ocu.org/reclamar'),
    registry('confianza_online', 'Confianza Online member seal', 'https://www.confianzaonline.es/'), pc('idealo', 'idealo España', 'https://www.idealo.es/')],
  PT: [complaints('portal_da_queixa', 'Portal da Queixa', 'https://portaldaqueixa.com/'), complaints('livro_reclamacoes', 'Livro de Reclamações', 'https://www.livroreclamacoes.pt/'),
    pc('kuantokusta', 'KuantoKusta', 'https://www.kuantokusta.pt/')],
  IT: [trustpilot, safety('agcm', 'Autorità Garante della Concorrenza e del Mercato', 'https://www.agcm.it/'), pc('trovaprezzi', 'Trovaprezzi', 'https://www.trovaprezzi.it/')],
  NL: [review('tweakers', 'Tweakers Shopreviews', 'https://tweakers.net/shopreview/'), registry('kvk', 'KVK Handelsregister', 'https://www.kvk.nl/zoeken/'),
    registry('thuiswinkel', 'Thuiswinkel Waarborg', 'https://www.thuiswinkel.org/')],
  BE: [trustpilot, registry('kbo', 'Crossroads Bank for Enterprises', 'https://kbopub.economie.fgov.be/'), safety('safeonweb', 'Safeonweb Belgium', 'https://safeonweb.be/')],
  PL: [review('opineo', 'Opineo', 'https://www.opineo.pl/'), pc('ceneo', 'Ceneo', 'https://www.ceneo.pl/'), safety('uokik', 'UOKiK consumer warnings', 'https://uokik.gov.pl/')],
  SE: [review('prisjakt', 'Prisjakt store reviews', 'https://www.prisjakt.nu/'), complaints('arn', 'Allmänna reklamationsnämnden', 'https://www.arn.se/'), pc('pricerunner', 'PriceRunner Sverige', 'https://www.pricerunner.se/')],
  IN: [review('mouthshut', 'MouthShut', 'https://www.mouthshut.com/'), complaints('consumer_helpline', 'National Consumer Helpline', 'https://consumerhelpline.gov.in/')],
  JP: [review('kakaku_reviews', 'Kakaku.com shop reviews', 'https://kakaku.com/'), pc('kakaku', 'Kakaku.com price comparisons', 'https://kakaku.com/'),
    safety('kokusen', 'National Consumer Affairs Center of Japan', 'https://www.kokusen.go.jp/')],
  KR: [googleRating, safety('kca', 'Korea Consumer Agency', 'https://www.kca.go.kr/'), pc('danawa', 'Danawa', 'https://www.danawa.com/')],
  AU: [review('productreview', 'ProductReview.com.au', 'https://www.productreview.com.au/search?q={query}'), safety('scamwatch', 'ACCC Scamwatch', 'https://www.scamwatch.gov.au/'),
    pc('staticice', 'StaticICE', 'https://www.staticice.com.au/cgi-bin/search.cgi?q={query}'), registry('abn', 'ABN Lookup', 'https://abr.business.gov.au/')],
  NZ: [trustpilot, pc('pricespy', 'PriceSpy New Zealand', 'https://pricespy.co.nz/'), registry('nz_companies', 'New Zealand Companies Register', 'https://companies-register.companiesoffice.govt.nz/')],
  ZA: [complaints('hellopeter', 'Hellopeter', 'https://www.hellopeter.com/'), pc('pricecheck', 'PriceCheck', 'https://www.pricecheck.co.za/'), safety('cgso', 'Consumer Goods and Services Ombud', 'https://www.cgso.org.za/')],
};

export const SEED_COUNTRIES = Object.freeze(Object.keys(localSources));
const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
export function seedProfile(country) {
  const global = country === 'GLOBAL';
  if (!global) countryCode(country);
  const sources = new Map();
  for (const src of [...(localSources[country] || []), ...globalSources]) {
    if (!sources.has(src.id)) sources.set(src.id, { ...src, primary: sources.size === 0 });
  }
  return { ...(global ? { country, currency: 'USD', locale: 'en-US' } : countryInfo(country)),
    name: global ? 'Global' : regionNames.of(country), sources: [...sources.values()], detectedBy: [],
    builtAt: '2026-12-08T00:00:00.000Z', origin: 'seed',
    notes: localSources[country] ? 'Verify the exact merchant and reporting period.' : 'Global sources. Research local services for this country.' };
}
export function getProfile(country, store = createShoppingStore()) {
  return (country !== 'GLOBAL' && store.readProfile(country)) || seedProfile(country);
}

export function validateProfile(profile) {
  record(profile, 'profile');
  if (profile.country !== 'GLOBAL') countryCode(profile.country);
  text(profile.name, 'profile name');
  currencyCode(profile.currency);
  try { new Intl.Locale(text(profile.locale, 'locale', 64)); } catch { check(false, 'Invalid profile locale.'); }
  choice(profile.origin, ['seed', 'researched'], 'profile origin');
  timestamp(profile.builtAt);
  check(typeof profile.notes === 'string' && profile.notes.length <= 8192, 'Invalid profile notes.');
  check(Array.isArray(profile.detectedBy) && profile.detectedBy.length <= 64, 'Invalid detection signals.');
  for (const signal of profile.detectedBy) { record(signal, 'detection'); text(signal.signal, 'signal'); text(signal.value, 'signal value'); }
  check(Array.isArray(profile.sources) && profile.sources.length > 0 && profile.sources.length <= 100, 'Invalid profile sources.');
  const ids = new Set();
  let primaryCount = 0;
  for (const src of profile.sources) {
    record(src, 'source');
    check(/^[a-z][a-z0-9_]{0,79}$/.test(text(src.id, 'source id')) && !ids.has(src.id), 'Invalid or duplicate source ID.');
    ids.add(src.id);
    text(src.name, 'source name');
    choice(src.kind, kinds, 'source kind');
    text(src.howToRead, 'source guidance', 2048);
    webUrl(src.url);
    check(Number.isFinite(src.weight) && src.weight >= 0 && src.weight <= 1, 'Invalid source weight.');
    check(src.primary === undefined || typeof src.primary === 'boolean', 'Invalid primary flag.');
    if (src.primary) {
      choice(src.kind, ['reviews', 'complaints'], 'primary source kind');
      primaryCount++;
    }
  }
  check(primaryCount === 1, 'Choose one primary complaints or review source.');
  return profile;
}

