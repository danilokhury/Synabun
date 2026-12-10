import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { getDataHome } from '../../../lib/paths.js';
import { check, countryCode, domainName, notFound } from './validation.js';

function read(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch (err) {
    if (err.code === 'ENOENT') return fallback;
    throw err;
  }
}

function save(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
  return value;
}

export function createShoppingStore({ dataDir = join(getDataHome(), 'data'), now = Date.now } = {}) {
  const root = join(dataDir, 'shopping');
  const requests = join(root, 'requests');
  const cache = join(root, 'stores.json');
  const country = join(root, 'country.json');
  const profileFile = cc => join(root, 'profiles', countryCode(cc) + '.json');
  function requestFile(id) {
    check(typeof id === 'string' && /^shp_[a-z0-9]{5,24}$/.test(id), 'Invalid shopping request ID.');
    return join(requests, id + '.json');
  }
  // A country confirmation changes two files. The override's atomic rename
  // commits both values; replay its pending ledger if the process stopped
  // between the two renames. Replaying the snapshot cannot append a step twice.
  function completeConfirmation(state) {
    if (!state.pendingRequest) return state;
    const { pendingRequest, ...confirmed } = state;
    save(requestFile(pendingRequest.id), pendingRequest);
    return save(country, confirmed);
  }
  const readCountry = () => completeConfirmation(read(country, {}));
  const store = {
    readCountry,
    saveCountry: cc => save(country, { ...readCountry(), country: countryCode(cc) }),
    saveProfileCountry: cc => save(country, { ...readCountry(), savedProfileCountry: countryCode(cc) }),
    confirmCountry(cc, id, change) {
      const req = store.getRequest(id);
      const at = new Date(now()).toISOString();
      change(req, at);
      req.updatedAt = at;
      const state = save(country, { ...readCountry(), country: countryCode(cc), pendingRequest: req });
      completeConfirmation(state);
      return req;
    },
    readProfile: cc => read(profileFile(cc), null),
    saveProfile: profile => save(profileFile(profile.country), profile),
    createRequest(fields) {
      let id;
      do {
        id = 'shp_' + now().toString(36) + randomInt(36 ** 4).toString(36).padStart(4, '0');
      } while (read(requestFile(id), null));
      return save(requestFile(id), { id, ...fields });
    },
    getRequest(id) {
      readCountry();
      return read(requestFile(id), null) ?? notFound('Shopping request was not found.');
    },
    // All callbacks and disk writes are synchronous. No other HTTP handler can
    // interleave between reading this ledger and atomically replacing it.
    updateRequest(id, change) {
      const req = store.getRequest(id);
      const at = new Date(now()).toISOString();
      change(req, at);
      req.updatedAt = at;
      return save(requestFile(id), req);
    },
    listRequests(limit) {
      readCountry();
      let files;
      try { files = readdirSync(requests); }
      catch (err) { if (err.code === 'ENOENT') return []; throw err; }
      return files.filter(file => /^shp_[a-z0-9]+\.json$/.test(file)).map(file => {
        const { id, query, country, currency, locale, status, createdAt, updatedAt, assistantSessionId } = read(join(requests, file));
        return { id, query, country, currency, locale, status, createdAt, updatedAt, assistantSessionId };
      }).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)).slice(0, limit);
    },
    getCached(domain, cc) {
      const key = countryCode(cc) + '/' + domainName(domain);
      const entry = read(cache, {})[key];
      return entry && Date.parse(entry.expiresAt) > now() ? entry : null;
    },
    cacheStore(assessment) {
      const entries = read(cache, {});
      for (const [key, entry] of Object.entries(entries)) {
        if (!(Date.parse(entry.expiresAt) > now())) delete entries[key];
      }
      entries[countryCode(assessment.country) + '/' + domainName(assessment.domain)] = assessment;
      save(cache, entries);
    },
  };
  return store;
}

