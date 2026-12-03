import { readableTitle, overviewMarkdown } from './sx-store-text.js';
import { getProviderMeta } from '../../provider-icons.js';
import { attr, html, ICONS, raw } from './sx-dom.js';
import { discoverLicenseText } from './sx-operations.js';
import { CODEX_UNAVAILABLE, ANTIGRAVITY_UNAVAILABLE } from './sx-errors.js';

const glyphs = { documents: 'file', design: 'image', development: 'bridge', communication: 'bridge' };
const LOCAL_ART = '/api/skills-studio/v2/discover/items/';
/** A colour of a listing, when it is one: used as a tint only, never for text. */
export const brandTint = (value) => (typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value) ? value : null);
/**
 * The screenshots of an item for its gallery: local addresses only, each with its size when the server gave one
 * (so the page keeps its place before the picture arrives).
 */
export function galleryModel(item, detail) {
  const sized = new Map((Array.isArray(detail?.screenshots) ? detail.screenshots : []).filter((s) => typeof s?.src === 'string').map((s) => [s.src, s]));
  return (Array.isArray(item?.screenshots) ? item.screenshots : []).filter((src) => typeof src === 'string' && src.startsWith(LOCAL_ART)).map((src) => {
    const size = sized.get(src);
    const ok = Number.isInteger(size?.width) && Number.isInteger(size?.height) && size.width > 0 && size.height > 0;
    return { src, width: ok ? size.width : 16, height: ok ? size.height : 10 };
  });
}
const palette = ['warm', 'blue', 'mint', 'amber', 'sub'];
/** Whether an item is a plugin of the Antigravity marketplaces: the one kind SynaBun pins and scans. */
export const isAntigravityPlugin = (item) => item?.kind === 'plugin' && (item.sourceId === 'antigravity-plugins' || item.source?.id === 'antigravity-plugins');
/** An archive's SHA-256 as a page shows it in a row: its first twelve digits (the whole of it is the element's title). */
export const pinWords = (sha256) => (typeof sha256 === 'string' && /^[a-f0-9]{64}$/.test(sha256) ? `sha256:${sha256.slice(0, 12)}…` : '');
/** The prompts a listing suggests trying, as lines: at most six, each a line of text. */
export function promptsModel(detail) {
  const list = Array.isArray(detail?.defaultPrompts) ? detail.defaultPrompts : (typeof detail?.defaultPrompt === 'string' ? [detail.defaultPrompt] : []);
  return list.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()).slice(0, 6);
}
/**
 * What a plugin would run on this computer and where it connects, for its page and its sheet: each a line of
 * plain words (the kind, the name, the command as the plugin states it; a server elsewhere by its host only).
 */
export function runsModel(source) {
  const runs = (Array.isArray(source?.runs) ? source.runs : []).filter((r) => r && typeof r.command === 'string' && ['mcp', 'hook', 'contextProvider', 'sidecar'].includes(r.kind))
    .map((r) => ({ kind: r.kind, name: typeof r.name === 'string' ? r.name : '', event: typeof r.event === 'string' ? r.event : '', command: r.command }));
  const connects = (Array.isArray(source?.connects) ? source.connects : []).filter((c) => c && typeof c.host === 'string' && c.host).map((c) => ({ name: typeof c.name === 'string' ? c.name : '', host: c.host }));
  const more = Number.isInteger(source?.runCount) && source.runCount > runs.length ? source.runCount - runs.length : 0;
  return { runs, connects, more };
}

/**
   * What an item is called on a page: its display name; else its name made readable, unless that name is only an
   * id (a Codex plugin's `app-6a83901dde988191b3f3cefdcc19acfa`, marked `nameIsId` by the server): an id is never a
   * title and never the letters of a tile.
   */
export const itemTitle = (item) => item?.displayName || (item?.nameIsId ? '' : readableTitle(item?.name)) || '';

export function tileModel(item, locale) {
  const name = itemTitle(item) || '?';
  let hash = 0;
  for (const c of item.id || item.name || name) hash = (Math.imul(hash, 31) + c.codePointAt(0)) >>> 0;
  const initials = Array.from(new Intl.Segmenter(locale, { granularity: 'grapheme' }).segment(name), (x) => x.segment).slice(0, 2)
    .join('').toLocaleUpperCase(locale);
  const own = { anthropic: 'anthropic', openai: 'openai', 'claude-plugins': 'anthropic' }[item.sourceId];
  const candidate = item.icon || (own !== item.publisher?.name?.toLowerCase() && item.iconFallback);
  return {
    tone: palette[hash % 5],
    glyph: ICONS[glyphs[item.category?.toLowerCase()]] || initials,
    image: typeof candidate === 'string' && candidate.startsWith('/api/skills-studio/v2/discover/') ? candidate : null,
  };
}

export function itemViews(ctx, state) {
  const { t, op, btn } = state;
  const name = (i) => itemTitle(i) || t('unnamed');
  const category = value => ['development','documents','design','communication'].includes(value?.toLowerCase())
    ? t('categories.' + value.toLowerCase()) : readableTitle(value);
  const provider = (id) => ['claude', 'codex', 'opencode', 'antigravity'].includes(id) ? ctx.t(`skillsStudio.runtime.${id}`) : id;
  const mark = (id) =>
    ['claude', 'codex', 'opencode', 'antigravity'].includes(id)
      ? html`<span class="provider-mark" aria-hidden="true">${
        raw(getProviderMeta(id === 'claude' ? 'claude-code' : id).icon)
      }</span>`
      : '';
  function tile(i, large = false) {
    const m = tileModel(i, ctx.locale);
    return html`<span aria-hidden="true" class="tile ${large ? 'large' : ''} tone-${m.tone}"><span>${m.glyph}</span>${
      m.image && html`<img loading="lazy" src="${m.image}" alt="">`
    }</span>`;
  }
  function publisher(i, linked = false) {
    const url = link(i.publisher?.url);
    const label = i.publisher?.name || t('unlisted');
    return html`<span class="publisher">${
      linked && url ? html`<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>` : label
    } ${
      i.publisher?.official === true &&
      html`<span class="verified" role="img" aria-label="${t('official')}" title="${t('official')}">${ICONS.verified}</span>`
    }</span>`;
  }
  function action(i) {
    if (ctx.guest) return '';
    const code = state.activity.get(i.id) ||
      ({ none: 'get', staged: 'staged', installed: 'installed', update_available: 'update' })[i.installState];
    return btn('get', t(i.unavailable ? 'gone' : code || 'gone'), i.id, {
      aria: t('itemAction', { item: name(i), action: t(i.unavailable ? 'gone' : code || 'gone') }),
      disabled: !navigator.onLine || !!i.unavailable || !i.id || !code || ['installed', 'working', 'agyWorking'].includes(code),
    });
  }
  function management(i) {
    if (!isAntigravityPlugin(i) || !i.install) return '';
    const toggle = i.install.enabled ? 'disable' : 'enable';
    return html`<div class="plugin-management"><small>${t(i.install.enabled ? 'agyEnabled' : 'disabledInAntigravity')} · ${t(i.install.origin === 'external' ? 'agyExternal' : 'agyStore')}${i.install.installedVersion && html` · ${i.install.installedVersion}`}</small>
      ${!ctx.guest && [toggle, 'uninstall'].map(key => btn(key, t(`agyAction.${key}`), i.id, { cls: key === 'uninstall' ? 'sx-btn--danger' : '', aria: t('itemAction', { item: name(i), action: t(`agyAction.${key}`) }), disabled: !navigator.onLine || ['working', 'agyWorking'].includes(state.activity.get(i.id)) }))}</div>`;
  }
  function card(i) {
    return html`<article class="item"><div class="identity">${tile(i)}<div><h3>${
      btn('detail', name(i), i.id, { cls: 'bare' })
    }</h3>${publisher(i)}</div></div>
      ${i.description && html`<p class="carddesc">${i.description}</p>`}<footer class="cardfoot"><small>${t(i.kind)} · ${
      mark(i.provider)
    } ${provider(i.provider)}</small>${action(i)}</footer>${management(i)}</article>`;
  }
  function feature(i) {
    const { image } = tileModel(i, ctx.locale);
    return html`<article class="feature ${i.kind === 'plugin' ? 'secondary' : ''}"><small class="eyebrow">${t('featured')} · ${
      t(i.kind)
    }</small>
      <div><h2>${name(i)}</h2><p>${i.description}</p></div><div class="herofoot">${
      btn('detail', t(i.kind === 'plugin' ? 'viewPlugin' : 'viewSkill'), i.id, { cls: 'primary' })
    } <span class="hero-publisher">${mark(i.provider)} ${publisher(i)}</span></div>
      <div class="heroart" aria-hidden="true"><div class="art-grid"></div><div class="art-pair"><div class="plate-back"></div><div class="plate">${
      i.kind === 'plugin' ? ICONS.bridge : ICONS.code
    }${image && html`<img src="${image}" alt="">`}</div></div></div></article>`;
  }
  const row = (label, value) =>
    value != null && value !== '' && html`<div class="specrow"><span>${label}</span><span>${value}</span></div>`;
  function detail({ item: i, detail: d }) {
    const counts = Object.entries(i.contains || {}).filter(([k, n]) =>
      ['skills', 'commands', 'agents', 'hooks', 'mcpServers', 'apps', 'rules', 'sidecars'].includes(k) && Number.isInteger(n) && (n > 0 || !['rules', 'sidecars'].includes(k))
    );
    const repo = link(i.repoUrl);
    const homepage = link(i.homepage);
    const shots = galleryModel(i, d);
    const tint = brandTint(i.brandColor);
    const codex = i.plugin?.authPolicy || i.plugin?.capabilities?.length ? i.plugin : null;
    const links = [['homepage', homepage], ['documentation', secure(d.documentationUrl)], ['support', secure(d.supportUrl)], ['privacy', secure(d.privacyPolicyUrl)], ['terms', secure(d.termsOfServiceUrl)]].filter(([, url]) => url);
    const whyNot = i.unavailable === 'removed' ? t('removed') : [...CODEX_UNAVAILABLE, ...ANTIGRAVITY_UNAVAILABLE].includes(i.unavailable) ? t(`unavailable.${i.unavailable}`) : op('unstageable');
    const size = Number.isFinite(i.size) ? new Intl.NumberFormat(ctx.locale,{style:'unit',unit:'kilobyte',maximumFractionDigits:1}).format(i.size/1000) : '';
    const children = d.children || [];
    const otherNames = (d.containsNames?.skills || []).filter((name) => !children.some((child) => child.name === name));
    // What a plugin of Codex's remote catalog holds is asked of Codex when its page is opened: until it answered,
    // and when it did not, the page says so instead of showing nothing.
    const asked = ['loading', 'unavailable', 'unknown'].includes(d.inventory) ? d.inventory : null;
    // An Antigravity plugin: what it holds is read from its pinned archive (fetched when the owner opens it), and
    // an archive that is not the pinned one is said to be exactly that.
    const agy = isAntigravityPlugin(i);
    const askedWords = !asked ? '' : agy ? t(`archiveInventory.${d.inventoryError === 'archive_hash_mismatch' ? 'mismatch' : asked}`) : t(`inventory.${asked}`);
    const prompts = promptsModel(d);
    const ran = runsModel(d);
    const market = d.antigravity?.marketplace || (agy && i.plugin ? { official: i.plugin.official === true } : null);
    return html`
      ${btn('back', t('back'))}<header
        class="detailtop ${tint ? 'branded' : ''}"${attr('style', tint && `--brand:${tint}`)}>${tile(i, true)}<div><small>${t(i.kind)} · ${mark(i.provider)} ${provider(
          i.provider,
        )}</small><h1 tabindex="-1">${name(i)}</h1>${publisher(i, true)}${i.description &&
          html`<p>${i.description}</p>`}${management(i)}</div><div class="push">${action(i)}${
          // A skill that is installed for one assistant can be installed for another from here: the sheet opens with
          // where it is already, and the owner ticks more.
          i.kind === 'skill' && i.installState === 'installed' && !i.unavailable && !ctx.guest && btn('get', t('addDestination'), i.id, { cls: 'bare add', disabled: !navigator.onLine })}</div></header>
            ${i.unavailable && html`<p class="notice warn">${whyNot}</p>`}
            ${i.install?.enabled === false && (!agy || i.install.disabledReason) && html`<p class="notice neutral">${(agy ? i.install.disabledReason : t('disabledInCodex'))}</p>`}
            ${agy && i.install?.installedSha256 && html`<div class="specrow"><span>${t('installedNow')}</span><code>sha256:${i.install.installedSha256}</code></div>`}
            <div class="detailbody">
        <div class="stack"><section class="box"><h2>${t('overview')}</h2><div class="prose" id="sx-overview">${overviewMarkdown(d.longDescription || i.description || t('noDescription'), name(i))}</div><button type="button" data-expand-overview aria-controls="sx-overview" aria-expanded="false" hidden>${t('showMore')}</button></section>
            ${(counts.length > 0 || children.length > 0 || otherNames.length > 0 || asked) &&
              html`<section class="box"><h2>${t('inside')}</h2>${asked && html`<p${attr('role', asked === 'loading' && 'status')}>${askedWords}</p>`}<div class="counts">${
                counts.map(([k, n]) =>
                  html`<div><strong>${n}${i.containsPartial ? '+' : ''}</strong><small>${t(k)}</small></div>`
                )
              }</div>${otherNames.map((n) => html`<p>${readableTitle(n)}</p>`)}${
                children.map((child) => btn('detail', name(child), child.id, { cls: 'child bare' }))
              }</section>`}
            ${agy && d.inventory === 'read' && html`<section class="box"><h2>${t('runsHere')}</h2>${ran.runs.length === 0 && html`<p>${t('runsNothing')}</p>`}${
              ran.runs.map((r) => html`<div class="specrow"><span>${t(`runKind.${r.kind}`)}${r.name && html` · ${r.name}`}</span><span><code>${r.command}</code></span></div>`)}${
              ran.more > 0 && html`<p>${t('runsMore', { count: ran.more })}</p>`}${
              ran.connects.length > 0 && html`<div class="specrow"><span>${t('connectsTo')}</span><span>${ran.connects.map((c) => c.host).join(', ')}</span></div>`}</section>`}
            ${prompts.length > 0 && html`<section class="box"><h2>${t('tryAsking')}</h2><ul class="prompts">${prompts.map((p) => html`<li>${p}</li>`)}</ul></section>`}
            ${shots.length > 0 && html`<section class="box gallery" aria-labelledby="sx-shots-title"><h2 id="sx-shots-title">${t('screenshots')}</h2>
              <div class="shots" role="group" tabindex="0" aria-label="${t('screenshotsOf', { item: name(i), count: shots.length })}">${shots.map((shot, index) =>
                html`<a class="shot" href="${shot.src}" target="_blank" rel="noopener noreferrer"><img src="${shot.src}" width="${shot.width}" height="${shot.height}" loading="lazy" decoding="async" alt="${t('screenshot',{item:name(i),n:index+1})}"></a>`)}</div></section>`}
            <section class="box"><h2>${t('requirements')}</h2>${codex?.authPolicy && row(t('signIn'), t(codex.authPolicy === 'ON_USE' ? 'signInOnUse' : 'signInOnInstall'))}${
              codex?.capabilities?.length > 0 && row(t('capabilities'), codex.capabilities.join(', '))}${i.requires?.length
              ? i.requires.map((r) => row(r.name, [r.type, r.description].filter(Boolean).join(' · ')))
              : !codex && t('noRequirements')}</section></div>
        <aside class="stack">
          <section class="box"><h2>${t('details')}</h2>${i.provider === 'codex' && i.kind === 'plugin' && row(t('developer'), i.publisher?.name)}${market && row(t('marketplace'), t(`antigravityMarket.${market.official ? 'official' : 'partners'}`))}${row(t('category'), category(i.category))}${row(t('version'), i.version)}${row(
            t('license'),
            discoverLicenseText(op, d.license || i.license) || t('noLicense'),
          )}${row(t('size'),size)}${agy && i.pin?.sha256 && row(t('pinnedArchive'), html`<code title="${i.pin.sha256}">${pinWords(i.pin.sha256)}</code>`)}${agy && d.scan && row(t('scanResult'), t(d.scan.gate === 'blocked' ? 'blocked' : d.scan.gate === 'review' ? 'notes' : 'passed'))}${row(t('tags'), i.tags?.join(', '))}
            ${links.map(([key, url]) => html`<p><a href="${url}" target="_blank" rel="noopener noreferrer">${t(key)}</a></p>`)}${repo &&
            html`<a href="${repo}" target="_blank" rel="noopener noreferrer">${t('repo')}</a>`}</section>
          <details class="box"><summary>${t('provenance')}</summary>${row(t('source'), i.source?.label)}${row(
            t('marketplace'),
            d.codex?.marketplace && `${d.codex.marketplace.displayName || d.codex.marketplace.name}${i.plugin?.origin === 'remote' ? ` · ${t('remoteCatalog')}` : ''}`,
          )}${row(
            t('commit'),
            i.commit,
          )}${row(t('checked'), d.source?.checkedAt && new Date(d.source.checkedAt).toLocaleString(ctx.locale))}</details>
        </aside>
      </div>
    `;
  }
  return { card, feature, detail, tile, name, provider, mark, publisher, category };
}
/** An address a listing gives, when it is https: the only kind the detail links to for a policy or a document. */
function secure(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
function link(value) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}
