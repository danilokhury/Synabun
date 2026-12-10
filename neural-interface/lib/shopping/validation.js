import { countryInfo } from './country.js';

// ICU lists circulating currencies. ISO 4217 also assigns identifiers to
// settlement units, funds, precious metals, testing and no-currency amounts.
const currencyCodes = new Set([...Intl.supportedValuesOf('currency'),
  ...'BOV CHE CHW CLF COU MXV USN UYI UYW VED XAD XAG XAU XBA XBB XBC XBD XDR XPD XPT XSU XTS XUA XXX'.split(' ')]);
export function currencyCode(value) {
  check(currencyCodes.has(value), 'Expected an ISO currency code.');
  return value;
}

export class ShoppingError extends Error {
  constructor(code, message, status) {
    super(message);
    this.code = code;
    this.status = status;
  }
}
export function check(condition, message) {
  if (!condition) throw new ShoppingError('SHOPPING_INVALID', message, 400);
}
export function notFound(message) {
  throw new ShoppingError('SHOPPING_NOT_FOUND', message, 404);
}
export function record(value, field) {
  check(value && typeof value === 'object' && !Array.isArray(value), field + ' must be an object.');
  return value;
}
export function text(value, field, max = 1024) {
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= max, 'Invalid ' + field + '.');
  return value.trim();
}
export function choice(value, options, field) {
  check(options.includes(value), 'Invalid ' + field + '.');
  return value;
}
export function money(value, field) {
  check(Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER / 1000, 'Invalid ' + field + '.');
  return value;
}
export function countryCode(value) {
  check(countryInfo(value), 'Expected an ISO country code.');
  return value;
}
export function webUrl(value) {
  text(value, 'URL', 8192);
  let url;
  try { url = new URL(value); } catch { /* rejected below */ }
  check(url && ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'Expected an HTTP or HTTPS URL.');
  return url.href;
}
export function domainName(value) {
  const domain = text(value, 'domain', 253).toLowerCase().replace(/\.$/, '');
  const labels = domain.split('.');
  check(labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
    && /^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(labels.at(-1))
    && !['localhost', 'local', 'internal', 'onion', 'arpa', 'lan', 'home'].includes(labels.at(-1)), 'Expected a public domain name.');
  return domain;
}
export function timestamp(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\d(?:T|$)/.test(value) && Number.isFinite(Date.parse(value)), 'Invalid timestamp.');
  return new Date(value).toISOString();
}

