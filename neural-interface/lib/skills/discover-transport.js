// ── Discover: the one way out ──
// Every byte Discover reads from the network comes through `discoverFetch`: HTTPS only, a deliberate list of hosts,
// no redirect followed (none is needed: every address below answers by itself), no Authorization header and no
// cookie, a time limit and a size limit enforced while the body is read. A refresh is a handful of requests per
// source whatever the catalog's size, because the catalog is one archive, not one request per file:
//
//   api.github.com                  GET /repos/<owner>/<repo>           stars, last push (60 requests an hour per
//                                                                       address without a credential; conditional,
//                                                                       so an unchanged repository costs none)
//   codeload.github.com             GET /<owner>/<repo>/zip/<ref>       the repository at one commit, as one ZIP
//                                                                       (not counted against the API limit)
//   avatars.githubusercontent.com   GET /<owner>?s=160                  a publisher's avatar
//
// What comes back is data, never an instruction: a manifest read from an archive decides no host, no local path
// and nothing that runs (lib/skills/discover-metadata.js).
//
// The Codex plugin catalog (lib/skills/discover-codex.js) is not read from the network by SynaBun: Codex's own
// app-server answers it. A picture its listing gives as an address (`logoUrl`, `screenshotUrls`) is the one thing
// fetched for it, through `codexArtFetch`: the same bounded GET with a list of hosts of its own, CODEX_ART_HOSTS.
// Not at a refresh: the first time the local art route is asked for that picture (lib/skills/discover-art-lazy.js).
//
// The Antigravity plugin marketplaces (lib/skills/discover-antigravity.js) are read through `antigravityFetch`:
// the same bounded GET with one host of its own, ANTIGRAVITY_HOSTS:
//
//   www.gstatic.com                 GET /antigravity/plugins/marketplace.json            Google's own marketplace
//                                   GET /antigravity/plugins-partners/marketplace.json   its partners' marketplace
//                                   GET a logo either file names (at a refresh)
//                                   GET a plugin's archive (when its page or its sheet is opened), checked
//                                       against the SHA-256 the marketplace file pins before anything reads it

export const DISCOVER_HOSTS = Object.freeze(['api.github.com', 'codeload.github.com', 'avatars.githubusercontent.com']);
/**
 * Where a picture of the Codex plugin catalog may be fetched from: OpenAI's own file hosts, by exact name. A
 * plugin developer's own host is never asked, so a listing cannot make this computer call an address it chose.
 * An address on any other host is not fetched and the item has no such picture; the refresh counts those hosts
 * (the source's `art.refusedHosts`), which is how a host OpenAI really serves the catalog's art from is found and
 * added here on purpose.
 *
 * files.openai.com is that host (added 2026-12-02, from the catalog a signed-in codex-cli 0.172.0 listed): 33,841
 * of its 34,245 picture addresses are `https://files.openai.com/content?id=…&sig=…`, signed and long-lived, and
 * one of them answered a request without any credential with 200 image/png (512x512, 41.7 KB), no redirect.
 * chatgpt.com is NOT here and must not be: its 403 addresses (`/backend-api/estuary/content`) answer 403 without
 * the account's credential, and Discover sends no credential anywhere.
 */
export const CODEX_ART_HOSTS = Object.freeze(['cdn.openai.com', 'cdn.oaistatic.com', 'persistent.oaistatic.com', 'files.oaiusercontent.com', 'files.openai.com']);
/**
 * The one host the Antigravity plugin marketplaces are read from (lib/skills/discover-antigravity.js): Google's
 * static file host, by exact name. Its two marketplace files, the logos they name and the plugin archives they
 * pin by SHA-256 all live there (read 2026-12-02: every archive and every logo of both files). An address on any
 * other host is not fetched: a logo is then no picture, an archive is then not installable, and the source's row
 * counts them. No sign-in is involved: the files answer anybody.
 */
export const ANTIGRAVITY_HOSTS = Object.freeze(['www.gstatic.com']);
export const DISCOVER_USER_AGENT = 'SynaBun-Skills-Studio';
export const TRANSPORT_LIMITS = Object.freeze({
  jsonBytes: 8 * 1024 * 1024,
  archiveBytes: 96 * 1024 * 1024,
  avatarBytes: 512 * 1024,
  jsonTimeoutMs: 15000,
  archiveTimeoutMs: 120000,
  avatarTimeoutMs: 15000,
});

const fail = (status, code, message, extra = {}) => { throw Object.assign(new Error(message), { status, code, ...extra }); };

/** Why an address is not one Discover asks, or null. `hosts`: the list it must be on (DISCOVER_HOSTS). */
export function discoverUrlProblem(url, hosts = DISCOVER_HOSTS) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { return 'it is not an address'; }
  if (parsed.protocol !== 'https:') return 'it is not https';
  if (parsed.username || parsed.password) return 'it carries a credential';
  if (parsed.port && parsed.port !== '443') return 'it names a port';
  if (!hosts.includes(parsed.hostname)) return `${parsed.hostname} is not a host Discover asks`;
  return null;
}

/**
 * One bounded GET.
 * @param {string} url an address of DISCOVER_HOSTS
 * @param {object} [o]
 * @param {typeof fetch} [o.fetcher]
 * @param {number} [o.maxBytes] the body's limit (a longer one is refused, during the read when its length was not said)
 * @param {number} [o.timeoutMs]
 * @param {string} [o.accept]
 * @param {string|null} [o.etag] the validator of the copy already held: an unchanged resource answers 304 with no body
 * @param {readonly string[]} [o.hosts] the hosts this request may go to (DISCOVER_HOSTS)
 * @returns {Promise<{ status: number, notModified: boolean, bytes: Buffer|null, etag: string|null, contentType: string|null }>}
 */
export async function discoverFetch(url, { fetcher = globalThis.fetch, maxBytes = TRANSPORT_LIMITS.jsonBytes, timeoutMs = TRANSPORT_LIMITS.jsonTimeoutMs, accept = 'application/vnd.github+json', etag = null, hosts = DISCOVER_HOSTS } = {}) {
  const why = discoverUrlProblem(url, hosts);
  if (why) fail(400, 'invalid_source_address', `Discover does not ask that address: ${why}.`);
  const headers = { Accept: accept, 'User-Agent': DISCOVER_USER_AGENT };
  if (typeof etag === 'string' && etag && etag.length <= 200 && !/[\r\n]/.test(etag)) headers['If-None-Match'] = etag;
  let response;
  try {
    response = await fetcher(String(url), { method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs), headers });
  } catch (err) {
    if (err?.code && typeof err.status === 'number') throw err;
    fail(502, 'source_unavailable', 'The source could not be reached. Local skills are still available.', { cause: String(err?.message || err).slice(0, 200) });
  }
  const host = new URL(String(url)).hostname;
  const responseEtag = headerOf(response, 'etag');
  if (response.status === 304) return { status: 304, notModified: true, bytes: null, etag: responseEtag || etag, contentType: null };
  if (!response.ok) {
    try { await response.body?.cancel?.(); } catch { /* nothing to release */ }
    // GitHub says an exhausted hourly allowance with 403 or 429 and a remaining count of zero.
    const limited = host === 'api.github.com' && (response.status === 429 || (response.status === 403 && headerOf(response, 'x-ratelimit-remaining') === '0'));
    if (limited) fail(429, 'source_rate_limited', 'GitHub\'s hourly limit for requests without an account is used up. Local skills are still available.', { upstreamStatus: response.status });
    fail(502, 'source_unavailable', `${DISCOVER_HOSTS.includes(host) ? 'GitHub' : host} returned ${response.status}. Local skills are still available.`, { upstreamStatus: response.status });
  }
  const said = Number(headerOf(response, 'content-length'));
  if (Number.isFinite(said) && said > maxBytes) {
    try { await response.body?.cancel?.(); } catch { /* nothing to release */ }
    fail(413, 'source_limit', 'The catalog response exceeds its limit.');
  }
  const chunks = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) {
        try { await response.body.cancel?.(); } catch { /* nothing to release */ }
        fail(413, 'source_limit', 'The catalog response exceeds its limit.');
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (err) {
    if (err?.code === 'source_limit') throw err;
    fail(502, 'source_unavailable', 'The source stopped answering. Local skills are still available.', { cause: String(err?.message || err).slice(0, 200) });
  }
  return { status: response.status, notModified: false, bytes: Buffer.concat(chunks), etag: responseEtag, contentType: headerOf(response, 'content-type') };
}

function headerOf(response, name) {
  try { const v = response.headers?.get?.(name); return typeof v === 'string' && v ? v : null; } catch { return null; }
}

/**
 * A picture of the Codex plugin catalog, from one of CODEX_ART_HOSTS: https, no redirect, no credential, the size
 * limit of the picture's kind enforced while it is read. What comes back is checked by its bytes before it is kept
 * (lib/skills/discover-art.js).
 */
export function codexArtFetch(url, { fetcher = globalThis.fetch, maxBytes = TRANSPORT_LIMITS.avatarBytes, timeoutMs = TRANSPORT_LIMITS.avatarTimeoutMs } = {}) {
  return discoverFetch(url, { fetcher, maxBytes, timeoutMs, accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', hosts: CODEX_ART_HOSTS });
}

/**
 * One bounded GET of the Antigravity marketplaces' host (ANTIGRAVITY_HOSTS): a marketplace file, a logo or a
 * plugin archive. The same rules as every Discover request (https, no redirect, no credential, a time limit, a
 * size limit enforced while the body is read); the caller names the limits of what it asks for.
 */
export function antigravityFetch(url, { fetcher = globalThis.fetch, maxBytes = TRANSPORT_LIMITS.jsonBytes, timeoutMs = TRANSPORT_LIMITS.jsonTimeoutMs, accept = 'application/json', etag = null } = {}) {
  return discoverFetch(url, { fetcher, maxBytes, timeoutMs, accept, etag, hosts: ANTIGRAVITY_HOSTS });
}

/** A JSON document of GitHub's API (kept for callers that read one document: the same bounds as every request). */
export async function githubJSON(path, { fetcher = globalThis.fetch, maxBytes = TRANSPORT_LIMITS.jsonBytes } = {}) {
  const out = await discoverFetch(`https://api.github.com${path}`, { fetcher, maxBytes });
  return JSON.parse(out.bytes.toString('utf-8'));
}

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;

/** `owner/repo` of a public GitHub repository, by shape. */
export function repoOK(value) {
  if (typeof value !== 'string') return false;
  const parts = value.split('/');
  return parts.length === 2 && OWNER_RE.test(parts[0]) && REPO_NAME_RE.test(parts[1]) && parts[1] !== '.' && parts[1] !== '..';
}
export const ownerOK = (value) => typeof value === 'string' && OWNER_RE.test(value);
export const commitOK = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export const repoFactsUrl = (repo) => `https://api.github.com/repos/${repo}`;
/** The repository at a ref (`HEAD`, or a full commit) as one ZIP. */
export const archiveUrl = (repo, ref) => `https://codeload.github.com/${repo}/zip/${ref}`;
export const avatarUrl = (owner, size = 160) => `https://avatars.githubusercontent.com/${owner}?s=${size}`;
