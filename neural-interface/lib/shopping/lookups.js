import { lookup } from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { Agent, fetch as fetchHttps } from 'undici';
import { domainAgeEffect } from './scoring.js';
import { check, countryCode, domainName, ShoppingError } from './validation.js';

const nonPublic = new BlockList();
for (const [prefix, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) {
  nonPublic.addSubnet(prefix, bits, 'ipv4');
}
for (const [prefix, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) nonPublic.addSubnet(prefix, bits, 'ipv6');

export function publicAddress(address) {
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, 'ipv4');
  return family === 6 && /^[23]/.test(address) && !nonPublic.check(address, 'ipv6');
}

// Validate the addresses actually handed to connect, including on RDAP referrals.
// This keeps the HEAD probe on public HTTPS even if a domain changes DNS answers.
function publicLookup(host, options, callback) {
  lookup(host, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || !addresses.every(item => publicAddress(item.address))) return callback(new Error('Public DNS address required.'));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}
const publicAgent = new Agent({ connect: { lookup: publicLookup } });
function fetchPublic(url, options) {
  return fetchHttps(url, { ...options, dispatcher: publicAgent });
}

const failed = message => new ShoppingError('SHOPPING_LOOKUP_FAILED', message, 502);
const DAY = 86_400_000;

export function cnpjDigits(id) {
  check(typeof id === 'string' && (/^\d{14}$/.test(id) || /^\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}$/.test(id)), 'Expected a 14-digit CNPJ.');
  const digits = id.replace(/\D/g, '');
  check(!/^(\d)\1+$/.test(digits), 'Invalid CNPJ check digits.');
  for (const length of [12, 13]) {
    let sum = 0;
    for (let i = 0; i < length; i++) sum += Number(digits[i]) * (2 + (length - i - 1) % 8);
    const remainder = sum % 11;
    check(Number(digits[length]) === (remainder < 2 ? 0 : 11 - remainder), 'Invalid CNPJ check digits.');
  }
  return digits;
}

async function readJson(response) {
  if (!response.ok) throw failed('The registry returned HTTP ' + response.status + '.');
  if (!response.body?.getReader) return response.json(); // lightweight injected response
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 1_048_576) {
        await reader.cancel();
        throw failed('The registry response was too large.');
      }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createLookups({ fetch: fetcher = fetchPublic, now = Date.now } = {}) {
  const options = signal => ({ redirect: 'manual', signal });
  async function registration(domain, capturedAt, signal) {
    let url = 'https://rdap.org/domain/' + domain;
    for (let hop = 0; hop <= 4; hop++) {
      const response = await fetcher(url, { ...options(signal), headers: { accept: 'application/rdap+json, application/json' } });
      if (response.status === 404) { await response.body?.cancel?.(); return null; }
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel?.();
        const location = response.headers.get('location');
        if (!location) throw failed('The RDAP referral had no address.');
        const next = new URL(location, url);
        if (next.protocol !== 'https:' || next.port || next.username || next.password || isIP(next.hostname)
          || !next.pathname.toLowerCase().endsWith('/domain/' + domain)) throw failed('Unexpected RDAP referral.');
        domainName(next.hostname);
        url = next.href;
        continue;
      }
      const json = await readJson(response);
      if (!json || !Array.isArray(json.events)) throw failed('The RDAP registry did not return events.');
      const date = json.events.find(e => e?.eventAction === 'registration')?.eventDate;
      if (!date) return null;
      const days = Math.floor((Date.parse(capturedAt) - Date.parse(date)) / DAY);
      if (!Number.isFinite(days) || days < 0) throw failed('Invalid RDAP registration date.');
      return { source: 'domain_age', label: 'Domain age in days', value: days,
        effect: domainAgeEffect(days, domain, capturedAt), url, capturedAt };
    }
    throw failed('Too many RDAP referrals.');
  }
  return {
    async domain({ domain: input }) {
      const domain = domainName(input), capturedAt = new Date(now()).toISOString();
      const url = 'https://' + domain, signal = AbortSignal.timeout(8000);
      try {
        const [age, head] = await Promise.all([
          registration(domain, capturedAt, signal),
          fetcher(url, { ...options(signal), method: 'HEAD' }).then(r => r.status, () => null),
        ]);
        if (head == null && !age) throw failed('Domain registration and HTTPS could not be verified.');
        const https = { source: 'https', label: 'HTTPS reachability', value: head == null ? 'Unverified' : 'HTTP ' + head,
          effect: 'neutral', url, capturedAt };
        return { signals: [age, https].filter(Boolean) };
      } catch (err) { throw err.code === 'SHOPPING_LOOKUP_FAILED' ? err : failed('Domain lookup failed.'); }
    },
    async company({ country, id }) {
      check(countryCode(country) === 'BR', 'Company lookup supports Brazilian CNPJs.');
      const cnpj = cnpjDigits(id), capturedAt = new Date(now()).toISOString();
      const url = 'https://brasilapi.com.br/api/cnpj/v1/' + cnpj;
      try {
        const json = await readJson(await fetcher(url, options(AbortSignal.timeout(8000))));
        const status = String(json.descricao_situacao_cadastral || '').trim().toUpperCase();
        if (!status || (json.cnpj && String(json.cnpj) !== cnpj)) throw failed('Invalid CNPJ registry response.');
        const started = json.data_inicio_atividade;
        const cutoff = new Date(capturedAt);
        cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 2);
        const effect = status !== 'ATIVA' ? 'blocker' : Date.parse(started) < cutoff.getTime() ? 'positive' : 'neutral';
        return { signals: [{ source: 'company_registry', label: 'Receita Federal CNPJ',
          value: [status, cnpj, started, json.razao_social, json.nome_fantasia].filter(Boolean).join(' | '),
          effect, url, capturedAt }] };
      } catch (err) { throw err.code === 'SHOPPING_LOOKUP_FAILED' ? err : failed('CNPJ lookup failed.'); }
    },
  };
}

