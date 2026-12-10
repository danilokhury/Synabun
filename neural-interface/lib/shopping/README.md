# Shopping Assistant engine

The Neural Interface keeps the shopping ledger and computes retailer verdicts and offer recommendations. The Assistant researches merchants using its own SynaBun browser tab. The engine's only remote operations are domain registration, HTTPS reachability, and Brazilian CNPJ lookups. The pipeline ends with a recommendation.

## Module map

| File | Responsibility |
| --- | --- |
| `country.js` | Local country detection, currency and locale. Accepts injected environment, Intl, platform, and execFile. |
| `profiles.js` | National source catalogs, global fallback, researched-profile loading and validation. |
| `scoring.js` | Normalize evidence and produce a deterministic merchant verdict and weighted score. |
| `ranking.js` | Calculate delivered prices, compare equivalent offers, identify price anomalies and rank eligible offers. |
| `store.js` | Atomic JSON persistence, request IDs, country confirmation recovery and 30-day cache. |
| `service.js` | Request lifecycle, timestamped ledger, URL deduplication and request-specific scoring. |
| `lookups.js` | Validated RDAP, HTTPS HEAD and BrasilAPI lookups with an injected fetch and an eight-second deadline. |
| `validation.js` | Input validation and shopping error types. |
| `api.js` | Express JSON parser and REST router, mounted by `server.js` behind the Neural Interface caller guards. |

## Shared contract

Countries use uppercase ISO 3166-1 alpha-2 codes. Monetary values are numbers in major units accompanied by an ISO 4217 currency. Timestamps are ISO 8601. Optional fields use `?`. A nullable field can explicitly contain `null`.

```text
CountryDetection {
  country, currency, locale, confidence (0–1),
  signals: [{signal, value, country}],
  source: override | profile | os | timezone, needsConfirmation
}
ShoppingRequest {
  id: "shp_<base36 time><4 random>", query, country, currency, locale,
  status: researching | searching | checking | ranking | done | failed | cancelled,
  createdAt, updatedAt, assistantSessionId: string | null,
  constraints: {maxPrice?, condition?: new | used | any, mustHave?: string[], deliverBy?},
  steps: [{at, stage: country | profile | search | offer | store | rank | report, text, url?}],
  offers: Offer[], stores: {[domain]: StoreAssessment}, recommendation: Recommendation | null
}
Offer {
  id, title, url, storeDomain, storeName, seller: string | null, marketplace: string | null,
  price, currency, shipping: number | null, total: number | null, pixPrice: number | null,
  installments: {count, amount, interestFree} | null,
  condition: new | used | refurbished | unknown,
  availability: in_stock | out_of_stock | unknown,
  sponsored: boolean, source: google_shopping | comparator | marketplace | store,
  sourceUrl, capturedAt
}
StoreAssessment {
  domain, name, country, verdict: trusted | caution | avoid | unknown,
  score: 0–100 | null, signals: Signal[], reasons: string[], checkedAt, expiresAt
}
Signal {
  source, label, value: string | number, rating?: 0–1, count?,
  effect: positive | neutral | negative | blocker, url?, capturedAt
}
Recommendation {
  best: offerId | null, ranked: [{offerId, rank, verdict, total, reason}],
  cheaperButRisky: offerId[], excluded: [{offerId, reason}], notes: string[]
}
CountryProfile {
  country, name, currency, locale,
  sources: [{id, name, kind: complaints | reviews | registry | blocklist | marketplace |
    price_compare | price_history | safety, url, howToRead, weight: 0–1, primary?: boolean}],
  detectedBy: [{signal, value}], builtAt, origin: seed | researched, notes
}
```

## REST

All paths below are relative to `/api/shopping`. Success responses are JSON objects. Send JSON bodies up to 256 KiB. The owner page uses its page session. Assistant and worker MCP clients forward their usual verified credentials.

| Method and path | Body | Response |
| --- | --- | --- |
| `GET /country` | — | CountryDetection |
| `PUT /country` | `{country, requestId?}` | CountryDetection, with an additional `request: ShoppingRequest` when confirming a request |
| `GET /profiles/:country` | — | CountryProfile |
| `PUT /profiles/:country` | CountryProfile object | Saved researched CountryProfile |
| `POST /requests` | `{query, constraints?, country?, assistantSessionId?}` | ShoppingRequest |
| `GET /requests?limit=` | — | `{requests: [summary]}`, most recently updated first. Each summary includes id, query, country, currency, locale, status, createdAt, updatedAt and assistantSessionId. |
| `GET /requests/:id` | — | ShoppingRequest |
| `POST /requests/:id/steps` | `{stage, text, url?}` | Updated ShoppingRequest |
| `POST /requests/:id/offers` | `{offers: [Offer without id]}`, up to 60 per call | `{offers: [Offer]}`, deduplicated by URL with stable IDs |
| `POST /requests/:id/stores` | `{domain, name?, signals}`, up to 40 evidence signals per store | StoreAssessment |
| `GET /stores/:domain?country=` | — | Current cached StoreAssessment, or 404 |
| `POST /lookups/domain` | `{domain}` | `{signals}` from RDAP and HTTPS HEAD |
| `POST /lookups/company` | `{country, id}` | `{signals}` from BrasilAPI for a valid Brazilian CNPJ |
| `POST /requests/:id/rank` | `{}` | Recommendation, also saved in the request |
| `POST /requests/:id/finish` | `{status?, summary?}` | ShoppingRequest. The final status defaults to done. |

For a country override, `PUT /country` needs only `country`. Include `requestId` when the owner confirms the country for a ledger that is still researching and has no offers or stores. The engine saves the override and updates the same ledger's country, currency and locale. It appends a timestamped country step with the text `Country confirmed: <CC>`. A missing request returns 404. An ineligible request returns 409 and preserves the previous override and ledger.

Errors have the shape `{error: {code, message}}`. Invalid input returns 400 `SHOPPING_INVALID`, an ineligible country confirmation returns 409 `SHOPPING_INVALID`, a missing resource returns 404 `SHOPPING_NOT_FOUND`, and an upstream lookup failure returns 502 `SHOPPING_LOOKUP_FAILED`.

Every `shopping` MCP result about one request ends with the exact line `shopping_request: <id>`. The Assistant panel reads the ledger from `GET /api/shopping/requests/:id`.

## Detection, evidence and ranking

An owner override takes priority over a saved profile country. The engine then considers macOS AppleLocale, the Intl locale, the environment locale, an IANA time zone and finally an unambiguous currency. Conflicting regional signals or confidence below 0.6 set `needsConfirmation`. Once the owner confirms, future runs reuse the saved override. On the first visit to a country, the Assistant researches the country's sources, merges them with the seed, saves the researched profile with PUT and records its findings in SynaBun memory.

A blocker yields **avoid**. **Trusted** requires a positive complaints or reviews signal and no negative signal from the primary source. With no reputation evidence the verdict is **unknown**. Other cases yield **caution**. Source weights and review counts affect the numeric score. An empty evidence set has a null score.

Send normalized signals, or common raw values such as `{source:"reclame_aqui",value:{reputation:"Bom",nota:7.5,solved:83}}`, `{source:"google_store_rating",value:4.5,count:72}`, `{source:"domain_age",value:95}` and `{source:"company_registry",value:{status:"ATIVA",startDate:"2018-01-01"}}`. Lookups return normalized signals suitable for the store endpoint. A technical check such as HTTPS alone cannot establish merchant reputation.

The best offer is the cheapest trusted eligible offer with a known delivered total. The store score breaks equal-price ties. Unknown shipping produces a null total and places the offer after known totals. The ledger keeps the conditional Pix/cash price and sponsored status visible. Out-of-stock offers, blocked stores and offers that fail budget, currency or condition checks appear in `excluded`. Eligible cheaper offers from caution, unknown or avoid stores also appear in `cheaperButRisky`. A request with no qualifying best offer has `best: null`.

Ranking compares in-stock offers with matching normalized titles, conditions and currencies. A price below 55% of the median adds a negative signal carrying that offer's URL. These signals belong to the request. They never enter the reusable store cache.

## Storage and tests

The default data directory is `getDataHome()/data`, honoring `SYNABUN_DATA_HOME`. Within it the engine writes `shopping/requests/<id>.json`, `shopping/stores.json`, `shopping/profiles/<CC>.json` and `shopping/country.json`. A domain and country share a cache entry for 30 days. Finished ledgers retain their original evidence for inspection. The store uses same-directory temporary files and atomic rename. During country confirmation, the override file briefly carries the pending ledger so an interrupted write can finish on the next read.

From `neural-interface`, run `node --test tests/shopping-*.test.mjs` with a temporary data home. The lookup tests inject all upstream responses. The REST tests exercise the production JSON parser and mounted Express router in process, with an additional loopback check on hosts that permit it.

