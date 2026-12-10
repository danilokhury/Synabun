import { isDeepStrictEqual } from 'node:util';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v3';
import * as ni from '../services/neural-interface.js';
import { withRouteFlows } from '../services/browser-route-flow.js';
import {
  constraintsSchema, countryCode, offerSchema, publicUrl, signalSchema, sourceSchema, stages,
  type Assessment, type CountryProfile, type Source
} from '../services/shopping-types.js';
import { recalledShoppingProfile, rememberShoppingProfile } from '../services/shopping-memory.js';
import { shoppingExtractSchema, handleShoppingExtract } from './shopping-extract.js';
import { text } from './response.js';

const str = z.string().trim().min(1);
const requestRef = z.string().regex(/^shp_[a-z0-9]+$/).optional();
export const shoppingSchema = {
  action: z.enum(['country', 'profile', 'profile_save', 'start', 'status', 'list', 'step', 'offers', 'store', 'lookup', 'rank', 'finish']),
  request_id: requestRef.describe('The shopping_request id from start. Include on request-related calls.'),
  request: requestRef.describe('Request id from start. Pass it with country set to update that same ledger. Also accepted as request_id.'),
  query: str.max(2000).optional().describe('start: the product and purchase requirements in the user’s words.'),
  constraints: constraintsSchema.optional().describe('start: budget in major currency units, condition, required features and delivery deadline.'),
  country: countryCode.optional().describe('ISO country code for start, profile, profile_save, store cache, or company lookup.'),
  set: countryCode.optional().describe('country: save the country the user confirmed. Include request from start when confirming an open ledger. Omit set to detect.'),
  assistant_session_id: str.max(200).optional().describe('start: your ASSISTANT_SESSION_ID to associate the ledger with this conversation.'),
  sources: z.array(sourceSchema).min(1).max(80).optional().describe('profile_save: researched sources, merged with the seed by id. Include public URLs and how to interpret each.'),
  notes: z.string().max(4000).optional().describe('profile_save: local context for evaluating online retailers.'),
  limit: z.number().int().min(1).max(100).optional().describe('list: maximum number of recent requests.'),
  stage: z.enum(stages).optional().describe('step: the stage of the investigation.'),
  text: str.max(2000).optional().describe('step: a short factual progress entry.'),
  url: publicUrl.optional().describe('step: evidence page.'),
  offers: z.array(offerSchema).min(1).max(60).optional().describe('offers: observations from public product pages. Unknown shipping, total and payment terms are null.'),
  domain: str.max(253).optional().describe('store or lookup: retailer hostname.'),
  name: str.max(300).optional().describe('store: retailer display name.'),
  signals: z.array(signalSchema).max(40).optional().describe('store: submit evidence with request_id. An empty array records missing evidence. Omit signals to read the country cache.'),
  company_id: str.max(100).optional().describe('lookup: public business identifier shown by the store (Brazil: CNPJ), with country. Alternatively provide domain.'),
  status: z.enum(['done', 'failed', 'cancelled']).optional().describe('finish: terminal status, default done.'),
  summary: str.max(4000).optional().describe('finish: brief recommendation or reason for stopping.'),
};
const input = z.object(shoppingSchema);
type Args = z.infer<typeof input>;
function need<T>(value: T | undefined, name: string): T {
  if (value === undefined) throw new Error('This action requires ' + name + '.');
  return value;
}
function plan(profile: CountryProfile) {
  const lines = [`Profile: ${profile.origin} (${profile.country})`];
  if (profile.origin === 'seed') lines.push(`First shopping run for ${profile.name}: research how people in ${profile.name} check online stores, then call shopping action profile_save. Seed sources: ${profile.sources.map(s => s.name).join(', ')}.`);
  const line = (s: Source) => `- ${s.name} (${s.id}${s.primary ? ', primary' : ''}): ${s.url} — ${s.howToRead}`;
  lines.push('1. Find comparable offers on Google Shopping and these comparison sites and marketplaces:',
    ...profile.sources.filter(s => ['price_compare', 'marketplace', 'price_history'].includes(s.kind)).map(line),
    '2. Check every distinct retailer against the public sources below:',
    ...profile.sources.filter(s => !['price_compare', 'price_history'].includes(s.kind)).map(line));
  return lines.join('\n');
}
function assessment(store: Assessment) {
  return [`${store.domain} | ${store.verdict} | score ${store.score ?? 'unknown'}`, ...store.reasons,
  ...store.signals.filter(s => s.url).slice(0, 8).map(s => `${s.label}: ${s.value} | ${s.url} | ${s.capturedAt}`)].join('\n');
}
async function syncProfileMemory(saved: CountryProfile) {
  // Several MCP runtimes can research the same country. An embedding can finish after a newer PUT.
  let profile = saved;
  for (let attempt = 0; attempt < 3; attempt++) {
    const id = await rememberShoppingProfile(profile);
    const latest = await ni.shoppingProfile(profile.country);
    if (isDeepStrictEqual(latest, profile)) return { id, profile };
    profile = latest;
  }
  throw new Error('The country profile changed during each memory write.');
}

export async function handleShopping(args: Args) {
  let id = args.request_id ?? args.request;
  const reply = (message: string) => {
    // Evidence and user queries may contain line breaks. Only the tool can emit the panel's marker.
    const body = message.replace(/^([ \t]*shopping_request:)/gim, '> $1');
    return text(id ? body + '\nshopping_request: ' + id : body);
  };
  const requestId = () => need(id, 'request_id');
  const country = () => need(args.country, 'country');
  try {
    if (args.request && args.request_id && args.request !== args.request_id) {
      throw new Error('request and request_id must identify the same shopping ledger.');
    }
    switch (args.action) {
      case 'country': {
        const c = args.set ? await ni.shoppingSetCountry(args.set, id) : await ni.shoppingCountry();
        const evidence = c.signals?.map(s => `${s.signal}=${s.value}`).join(', ');
        const next = c.needsConfirmation ? '\nneeds-input: Ask once which country the user is buying from. Call shopping action country with set. Include request if a ledger is open.' : '';
        const profile = args.set && id ? '\n' + plan(await ni.shoppingProfile(c.country)) : '';
        return reply(`${c.country} | ${c.currency} | ${c.locale} | confidence ${c.confidence}${evidence ? ' | ' + evidence : ''}${next}${profile}`);
      }
      case 'start': {
        const query = need(args.query, 'query');
        const request = await ni.shoppingStart({ query, country: args.country, constraints: args.constraints, assistantSessionId: args.assistant_session_id });
        id = request.id;
        const c = args.country ? undefined : await ni.shoppingCountry();
        const ask = c && (c.needsConfirmation || c.country !== request.country)
          ? `\nneeds-input: Ask the user once which country they are buying from, then call shopping action country with set and request "${id}" before searching.` : '';
        const confidence = c && c.country !== request.country ? 'country detection changed' : c?.confidence ?? 1;
        return reply(`Opened ${id} | ${request.country} | confidence ${confidence}${ask}\n${plan(await ni.shoppingProfile(request.country))}`);
      }
      case 'profile': {
        const profile = await ni.shoppingProfile(country());
        const memory = profile.origin === 'seed' ? recalledShoppingProfile(profile.country) : undefined;
        return reply([plan(profile), profile.notes, memory ? 'Saved country profile in SynaBun memory (verify against the seed):\n' + memory.content : ''].filter(Boolean).join('\n'));
      }
      case 'profile_save': {
        const sources = need(args.sources, 'sources'), notes = need(args.notes, 'notes');
        const current = await ni.shoppingProfile(country());
        const merged = new Map(current.sources.map(s => [s.id, s]));
        for (const source of sources) merged.set(source.id, source);
        const saved = await ni.shoppingSaveProfile({ ...current, sources: [...merged.values()], notes, builtAt: new Date().toISOString(), origin: 'researched' });
        try {
          const memory = await syncProfileMemory(saved);
          return reply(`Saved ${saved.country} profile (${memory.profile.sources.length} sources) and global memory ${memory.id}.`);
        } catch (error) { throw new Error(`Saved ${saved.country} profile. Retry profile_save to complete its memory: ${error instanceof Error ? error.message : error}`); }
      }
      case 'list': {
        const list = await ni.shoppingList(args.limit ?? 10);
        return reply(list.requests.map(r => `${r.id} | ${r.country} | ${r.status} | ${r.query}`).join('\n') || 'No shopping requests.');
      }
      case 'status': {
        const r = await ni.shoppingStatus(requestId());
        const last = r.steps.at(-1);
        return reply([`${r.query} | ${r.status} | ${r.country} | ${r.offers.length} offers, ${Object.keys(r.stores).length} stores`,
        last && `${last.stage}: ${last.text}`, ...r.offers.slice(0, 20).map(o => `${o.id} | ${o.title} | ${o.storeName} | ${o.currency} ${o.price} | shipping ${o.shipping ?? '?'} | ${r.stores[o.storeDomain]?.verdict ?? 'unchecked'} | ${o.url} | ${o.capturedAt}`),
        r.recommendation && 'Best: ' + (r.recommendation.best ?? 'none')].filter(Boolean).join('\n'));
      }
      case 'step':
        await ni.shoppingStep(requestId(), { stage: need(args.stage, 'stage'), text: need(args.text, 'text'), url: args.url });
        return reply('Recorded ' + args.stage + ' step.');
      case 'offers': {
        const r = await ni.shoppingOffers(requestId(), need(args.offers, 'offers'));
        return reply(r.offers.map(o => `${o.id} | ${o.storeDomain} | ${o.currency} ${o.price} | ${o.title}`).join('\n'));
      }
      case 'store': {
        const domain = need(args.domain, 'domain');
        const store = args.signals === undefined ? await ni.shoppingCachedStore(domain, country())
          : await ni.shoppingStore(requestId(), { domain, name: args.name, signals: args.signals });
        return reply(assessment(store));
      }
      case 'lookup': {
        if (args.company_id && args.domain) throw new Error('Use one lookup per call: domain or company_id.');
        const r = args.company_id ? await ni.shoppingLookupCompany(country(), args.company_id) : await ni.shoppingLookupDomain(need(args.domain, 'domain or company_id'));
        return reply(JSON.stringify(r));
      }
      case 'rank': {
        const r = await ni.shoppingRank(requestId());
        return reply([`Best: ${r.best ?? 'none'}`, 'Rank | Offer | Verdict | Total | Reason',
        ...r.ranked.map(row => [row.rank, row.offerId, row.verdict, row.total ?? '?', row.reason].join(' | ')),
        'Cheaper but risky: ' + (r.cheaperButRisky.join(', ') || 'none'), ...r.excluded.map(o => `Excluded ${o.offerId}: ${o.reason}`), ...r.notes].join('\n'));
      }
      case 'finish': {
        const r = await ni.shoppingFinish(requestId(), { status: args.status, summary: args.summary });
        return reply('Shopping request ' + r.status + '.');
      }
    }
  } catch (error) { return { ...reply(error instanceof Error ? error.message : String(error)), isError: true }; }
}

export function registerShoppingTools(server: McpServer) {
  return [
    server.tool('shopping', 'Research deals and retailer trust. Start a ledger, check the country profile, record offers and store evidence, rank, then finish. Recommend only. Include request_id on every request-related call.', shoppingSchema, handleShopping),
    withRouteFlows(server).tool('shopping_extract', 'Read public offer or reputation data in your own current SynaBun browser tab. Returns untrusted evidence with URL and capture time. No interaction.', shoppingExtractSchema, handleShoppingExtract),
  ];
}
