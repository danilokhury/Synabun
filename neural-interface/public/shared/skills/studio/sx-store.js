import { attr, html, ICONS, setHTML } from './sx-dom.js';
import { discoverSearchText } from './sx-operations.js';
import { itemViews } from './sx-store-item.js';
import { openStoreSheet } from './sx-store-sheet.js';
import { studioErrorText } from './sx-errors.js';

const facets = {
  sourceId: 'sources',
  provider: 'providers',
  kind: 'kinds',
  category: 'categories',
  publisher: 'publishers',
  installState: 'installStates',
};
let refreshCurrent;
export const refreshStore = () => refreshCurrent?.();
const CODEX_SOURCE = 'codex-plugins';
const ANTIGRAVITY_SOURCE = 'antigravity-plugins';
/** The sources a refresh reads (a repository, the Codex on this computer, Antigravity's marketplace files); the others are imported. */
const refreshes = (s) => s.transport === 'github' || s.transport === 'codex-app-server' || s.transport === 'antigravity-marketplace';
/**
 * What "Enable official sources" switches on: the three public catalogs, Antigravity's plugin marketplaces when
 * this server offers them (they are listed without a sign-in, whether or not agy is here: agy is what installs),
 * and Codex's own plugin list when this server offers it and a signed-in Codex is here (it is left out otherwise:
 * the others never wait for it).
 */
export function officialSources(sources = []) {
  const codex = sources.find((s) => s.id === CODEX_SOURCE);
  return ['anthropic', 'openai', 'claude-plugins', ...(sources.some((s) => s.id === ANTIGRAVITY_SOURCE) ? [ANTIGRAVITY_SOURCE] : []), ...(codex?.runtime?.available === true && codex.runtime.signedIn === true ? [CODEX_SOURCE] : [])];
}
/** How the Antigravity source says whether a plugin can be installed here: 'ready' (agy is on this computer) or 'missing'. */
export const antigravitySourceState = (source) => (source?.runtime?.available === true ? 'ready' : 'missing');
/** How many plugins each of the two marketplaces lists, for the source's row; null when the row does not say. */
export function antigravityMarkets(source) {
  const rows = Array.isArray(source?.antigravity?.marketplaces) ? source.antigravity.marketplaces : null;
  if (!rows) return null;
  const count = (official) => rows.filter((m) => (m.official === true) === official).reduce((n, m) => n + (Number.isInteger(m.plugins) ? m.plugins : 0), 0);
  return { official: count(true), partners: count(false) };
}
/** How the Codex source says where its catalog comes from: 'ready', 'missing', 'signedOut' or 'unknown'. */
export function codexSourceState(source) {
  const r = source?.runtime;
  if (!r || r.available !== true) return 'missing';
  return r.signedIn === true ? 'ready' : r.signedIn === false ? 'signedOut' : 'unknown';
}
export function storeShelves(data) {
  // The server makes the shelves (`GET /discover?shelves=1`): a page holds one page of a long catalog, and a shelf
  // must not be whatever happens to be on it. A server from before that sends none: they are made here, as before.
  if (Array.isArray(data.shelves)) return data.shelves.filter((s) => Array.isArray(s.items) && s.items.length);
  const options = [
    ...(data.facets.categories || []).filter((f) => f.count).slice(0, 2).map((f) => ({
      key: 'category',
      value: f.id,
      title: f.id,
    })),
    { key: 'sourceId', value: 'claude-plugins', label: 'plugins' },
    { key: 'sourceId', value: CODEX_SOURCE, label: 'fromCodex' },
    { key: 'sourceId', value: ANTIGRAVITY_SOURCE, label: 'fromAntigravity' },
    { key: 'sourceId', value: 'openai', label: 'fromOpenAI' },
    { key: 'sourceId', value: 'anthropic', label: 'fromAnthropic' },
    { key: 'installState', value: 'update_available', label: 'updates' },
  ];
  return options.map((s) => ({ ...s, items: data.items.filter((i) => i[s.key] === s.value).slice(0, 3) })).filter((s) =>
    s.items.length
  );
}

// Offline browsing is limited to the catalog already delivered to this panel.
export function savedResults(catalog, filters, query, limit, locale) {
  const terms = query.toLocaleLowerCase(locale).trim().split(/\s+/).filter(Boolean);
  const pool = catalog.items.filter((item) => terms.every((term) => discoverSearchText(item).includes(term)));
  const value = (item, key) => key === 'publisher' ? item.publisher?.name : item[key];
  const matches = (item, except) =>
    Object.entries(filters).every(([key, id]) => key === 'sort' || key === except || value(item, key) === id);
  const items = pool.filter((item) => matches(item));
  if (filters.sort === 'name') items.sort((a, b) => (a.displayName || a.name).localeCompare(b.displayName || b.name, locale));
  const counts = { ...catalog.facets };
  for (const [key, group] of Object.entries(facets)) {
    const buckets = new Map();
    for (const item of pool) {
      const id = value(item, key);
      if (id && matches(item, key)) buckets.set(id, (buckets.get(id) || 0) + 1);
    }
    counts[group] = [...buckets].map(([id, count]) => ({ id, count }));
  }
  return {
    ...catalog,
    facets: counts,
    items: items.slice(0, limit),
    total: items.length,
    nextOffset: items.length > limit ? limit : null,
  };
}

export function renderStore(host, ctx, signal) {
  const t = (k, args) => ctx.t(`skillsStudio.store.${k}`, args);
  const op = (k, args) => ctx.t(`skillsStudio.operations.${k}`, args);
  const btn = (act, label, value = '', opts = {}) =>
    html`
      <button type="button" class="${opts.cls || ''}" data-store="${act}" data-value="${value}"
        ${attr('aria-label', opts.aria)}${attr('disabled', opts.disabled)}>${label}</button>
    `;
  const activity = new Map();
  const views = itemViews(ctx, { t, op, btn, activity });
  let catalog;
  let page = 'home', filters = {}, q = '', list = false, data, detail, detailId, origin = 'home', seq = 0, timer, busy = false;
  let inventoryTimer, inventoryTries = 0;
  const cache = new Map(), details = new Map();
  setHTML(host, html`
    <link rel="stylesheet" href="/shared/skills/studio/sx-store.css">
    <section class="sx-place"><div class="sx-place-scroll sx-store"><div class="store-inner">
      <a class="skip" href="#sx-discover-search">${t('skip')}</a>
      <header class="bar">
        <h1>${op('discover')}</h1>
        <div class="row">
          <div class="search">
            <input type="search" id="sx-discover-search" aria-label="${t('search')}" placeholder="${t('search')}">
            ${btn('search', ICONS.search, '', {cls:'bare', aria:t('search')})}
          </div>
          ${btn('sources', t('sources'))}
        </div>
      </header>
      <nav class="tabs">${btn('home',t('featured'))}${btn('results',t('browse'))}</nav>
      <div id="sx-store-message" role="status"></div><div id="sx-store-body" tabindex="-1"></div>
      <dialog aria-labelledby="sx-sheet-title"></dialog>
    </div></div></section>`);
  const root = host.querySelector('.sx-store'),
    body = root.querySelector('#sx-store-body'),
    search = root.querySelector('input'),
    dialog = root.querySelector('dialog');
  const message = (m) => {
    root.querySelector('#sx-store-message').textContent = m || '';
  };
  const focusBody = () => {
    (body.querySelector('h1,#sx-result-count') || body).focus({ preventScroll: true });
    root.scrollTop = 0;
  };
  const current = () => !signal.aborted;
  const item = (id) =>
    page === 'detail' && detail?.item.id === id ? detail.item : [...data?.items || [], ...data?.featured || [], ...(Array.isArray(data?.shelves) ? data.shelves.flatMap((s) => s.items || []) : [])].find((i) => i.id === id);
  const number = (n) => new Intl.NumberFormat(ctx.locale).format(n);
  function skeleton() {
    setHTML(
      body,
      html`
        <p role="status">${op('loading')}</p>
        <div class="grid">${[1, 2, 3].map(() => html`<div class="skeleton"></div>`)}</div>
      `,
    );
  }
  // "14,146 items", or "1,000 of the 14,146 items the source lists" when a catalog was cut on purpose.
  const sourceCount = (s) => (s.listedCount > s.itemCount ? t('sourceCountOf', { count: number(s.itemCount), total: number(s.listedCount) }) : t('sourceCount', { count: number(s.itemCount) }));
  const hostCounts = (rows, key) => rows.map((h) => `${h.host}: ${number(h[key])}`).join(', ');
  function sourceRow(s) {
    const checked = s.checkedAt ? new Date(s.checkedAt).toLocaleString(ctx.locale) : op('never');
    const toggle = btn('toggle', op(s.enabled ? 'disableSource' : 'enableSource'), s.id, {disabled:busy});
    const refresh = btn('refresh', op('refresh'), s.id, {disabled:busy || !navigator.onLine});
    const upload = html`<label>${op('importCatalog')}<input type="file" data-import="${s.id}" accept=".json,application/json"${attr('disabled',busy)}></label>`;
    return html`<section class="source"><div>
      <h3>${s.label}</h3><p>${s.licenseCode ? op('licenses.' + s.licenseCode) : s.license}</p>
      <small>${op(s.enabled ? 'enabled' : 'disabled')}${s.enabled && s.checkedAt && html` · ${sourceCount(s)}`} · ${op('lastCheck',{at:checked})}
        ${s.deprecated && op('deprecated')} ${s.refreshing && op('refreshing')}</small>
      ${s.transport === 'codex-app-server' && html`<p>${t(`codexSource.${codexSourceState(s)}`)}</p>`}
      ${s.enabled && s.codex && html`<p>${t(`codexCatalog.${s.codex.remote ? 'remote' : 'curated'}`)}${s.codex.inventoryMode === 'on_demand' && html` ${t('codexInventoryOnDemand')}`}</p>`}
      ${s.transport === 'antigravity-marketplace' && html`<p>${t('antigravitySource.about')} ${t(`antigravitySource.${antigravitySourceState(s)}`)}</p>`}
      ${s.enabled && antigravityMarkets(s) && html`<p>${t('antigravityMarkets', { official: number(antigravityMarkets(s).official), partners: number(antigravityMarkets(s).partners) })}</p>`}
      ${s.enabled && s.antigravity?.refusedHosts?.length > 0 && html`<p>${t('antigravityRefused', { count: number((s.antigravity.refused?.logos || 0) + (s.antigravity.refused?.archives || 0)), hosts: hostCounts(s.antigravity.refusedHosts, 'count') })}</p>`}
      ${s.enabled && s.antigravity?.logos && (s.antigravity.logos.refused > 0 || s.antigravity.logos.failed > 0 || s.antigravity.logos.waiting > 0) && html`<p>${t('antigravityLogos', { count: number(s.antigravity.logos.refused + s.antigravity.logos.failed + s.antigravity.logos.waiting) })}</p>`}
      ${s.enabled && s.art?.refusedHosts?.length > 0 && html`<p>${t('codexRefused', { count: number(s.art.refused?.host ?? s.art.refusedHosts.length), hosts: hostCounts(s.art.refusedHosts, 'count') })}</p>`}
      ${s.enabled && s.art?.lazy > 0 && s.art.fetches && html`<p>${t('codexArtLazy', { fetched: number(s.art.fetches.fetched || 0) })}${
        s.art.fetches.failed > 0 && html` ${t('codexArtFailed', { count: number(s.art.fetches.failed), hosts: hostCounts((s.art.fetches.hosts || []).filter((h) => h.failed > 0), 'failed') })}`}</p>`}
      ${s.error && html`<p>${studioErrorText(ctx.t,{code:s.error})} · ${t('stale')}</p>`}
      </div>${!ctx.guest && html`<div class="row">${toggle}${s.enabled && (refreshes(s) ? refresh : upload)}</div>`}
    </section>`;
  }
  function sources() {
    return html`<div class="sources-view">${btn('home',t('back'))}<h2>${t('sources')}</h2><p>${op('disclosure')}</p>
      ${['github','catalog-import'].map(transport => html`<section class="source-group">
        <h2>${t(transport === 'github' ? 'officialCatalogs' : 'imports')}</h2>
        ${data.sources.filter(s => (transport === 'github' ? refreshes(s) : s.transport === transport)).map(sourceRow)}</section>`)}
    </div>`;
  }
  function valueLabel(key, id) {
    if (key === 'sourceId') return data.sources.find(s => s.id === id)?.label || id;
    if (key === 'category') return views.category(id);
    if (key === 'kind' || key === 'sort') return t(id);
    if (key === 'provider') return views.provider(id);
    if (key === 'installState') {
      return t(({ none: 'get', staged: 'staged', installed: 'installed', update_available: 'update' })[id] || 'gone');
    }
    return id;
  }
  function menu(key, values) {
    if (!values.length) return '';
    return html`
      <details class="cc-dropdown ${filters[key] ? 'active' : ''}">
        <summary>${t(key)} <strong>${filters[key]
          ? valueLabel(key, filters[key])
          : t(key === 'sort' ? (q ? 'relevance' : 'featured') : 'all')}</strong>${ICONS.chevron}</summary>
        <div class="menu">${btn('filter', t('all'), key + '|')}${values.map((f) =>
          btn('filter', valueLabel(key, f.id) + (f.count == null ? '' : ` (${number(f.count)})`), key + '|' + f.id)
        )}</div>
      </details>
    `;
  }
  function results() {
    return html`<div class="filters">${Object.entries(facets).map(([k, v]) => menu(k, (data.facets[v] || []).filter((f) => f.count)))}${
      menu('sort', ['featured', 'relevance', 'name'].map((id) => ({ id })))
    }${Object.keys(filters).length > 0 && btn('reset', t('clear'))}</div>
    <div class="linehead"><strong id="sx-result-count" role="status" tabindex="-1">${
      t(data.total === 1 ? 'one' : 'many', { count: number(data.total) })
    }</strong>${btn('layout', t(list ? 'grid' : 'list'))}</div>
    ${
      data.items.length
        ? html`<div class="${list ? 'list' : 'grid'}">${data.items.map(views.card)}</div>${
          data.nextOffset != null && btn('more', t('more'))
        }`
        : html`<div class="empty"><h2>${t('noMatches')}</h2>${btn('reset', t('clear'))}</div>`
    }`;
  }
  function home() {
    const picks = ['skill', 'plugin'].map((kind) => data.featured.find((i) => i.kind === kind)).filter(Boolean);
    return html`<div class="featured">${picks.map(views.feature)}</div>${
      storeShelves(data).map((s) =>
        html`
          <section class="shelf">
            <div class="linehead"><h2>${(s.title ? views.category(s.title) : t(s.label))}</h2>${btn('filter', t('seeAll'), s.key + '|' + s.value, {
              cls: 'bare',
              aria: t('seeShelf', { shelf: (s.title ? views.category(s.title) : t(s.label)) }),
            })}</div>
            <div class="grid">${s.items.map(views.card)}</div>
          </section>
        `
      )
    }
    ${
      !data.total &&
      html`<div class="empty"><h2>${data.sources.some((s) => s.refreshing) ? op('refreshing') : t('noCatalog')}</h2>${
        btn('sources', t('sources'))
      }</div>`
    }`;
  }
  function draw() {
    if (!current() || !data) return;
    root.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('current', page === b.dataset.store));
    const first = !data.sources.some((s) => s.enabled);
    let content;
    if (page === 'sources') content = sources();
    else if (page === 'detail' && detail) content = views.detail(detail);
    else if (first) {
      content = html`
        <div
          class="empty"><span class="panelicon">${ICONS.library}</span><h2>${t('first')}</h2><p>${t('firstHelp')}</p>${data.sources.some((s) => s.id === CODEX_SOURCE) && html`<p>${t(`firstCodex.${codexSourceState(data.sources.find((s) => s.id === CODEX_SOURCE))}`)}</p>`}${data.sources.some((s) => s.id === ANTIGRAVITY_SOURCE) && html`<p>${t(`firstAntigravity.${antigravitySourceState(data.sources.find((s) => s.id === ANTIGRAVITY_SOURCE))}`)}</p>`}<p>${op(
            'disclosure',
          )}</p>${!ctx.guest && btn('official', t('enable'), '', { cls: 'primary', disabled: busy || !navigator.onLine })}${btn(
            'sources',
            t('choose'),
          )}</div>
      `;
    } else content = page === 'results' ? results() : home();
    setHTML(
      body,
      html`${
        page === 'home' && data.total > 0 && data.sources.some((s) => s.refreshing) &&
        html`<p role="status">${op('refreshing')}</p>`
      }${!navigator.onLine && html`<p class="notice warn">${t('offline')}</p>`}${
        ctx.guest && html`<p class="notice neutral">${t('reader')}</p>`
      }
      ${
        page !== 'sources' &&
        data.sources.filter((s) => s.enabled && s.error).map((s) =>
          html`<p class="notice warn">${s.label} · ${t('stale')} ${btn('sources', t('sources'))}</p>`
        )
      }${content}`,
    );
  }
  const measureOverview = () => {
    const prose = body.querySelector('.prose');
    const toggle = body.querySelector('[data-expand-overview]');
    if (toggle && toggle.getAttribute('aria-expanded') === 'false') toggle.hidden = prose.scrollHeight <= prose.clientHeight + 1;
  };
  const observer = new ResizeObserver(measureOverview);
  observer.observe(body);
  signal.addEventListener('abort', () => observer.disconnect(), {once:true});
  async function read({ append = false, focus = false, background = false } = {}) {
    const generation = ++seq;
    // The storefront asks for its shelves with a first page (a server from before shelves ignores the word and its
    // shelves are made here from that page).
    const params = page === 'results' ? { ...filters, q, limit: 36 } : { limit: 120, shelves: 1 };
    const key = JSON.stringify(params), offset = append ? data?.nextOffset : 0;
    if (!background && !append && !cache.has(key)) skeleton();
    try {
      let next;
      if (!navigator.onLine && catalog) {
        next = page === 'results' ? savedResults(catalog, filters, q, offset + params.limit, ctx.locale) : catalog;
      } else if (page === 'detail' && catalog && !background) next = catalog;
      else next = await ctx.api.fetchSkillDiscover({ ...params, offset });
      if (generation !== seq || !current()) return;
      if (append && navigator.onLine) next = { ...next, items: [...data.items, ...next.items] };
      data = next;
      if (page !== 'results') catalog = next;
      if (cache.size >= 25) cache.delete(cache.keys().next().value);
      cache.set(key, next);
      if (page === 'detail') {
        const record = navigator.onLine || !details.has(detailId)
          ? await ctx.api.fetchSkillDiscoverItem(detailId)
          : details.get(detailId);
        if (generation !== seq || !current()) return;
        detail = record;
        details.set(detailId, record);
      }
      if (!dialog.open) {
        const active = root.contains(document.activeElement) ? document.activeElement.closest('[data-store]')?.dataset : null;
        message('');
        draw();
        // A plugin whose contents are being read (Codex is asked; an Antigravity plugin's archive is fetched and
        // read): looked at again shortly (the server also says when).
        clearTimeout(inventoryTimer);
        if (page === 'detail' && detail?.detail?.inventory === 'loading' && inventoryTries++ < 8) inventoryTimer = setTimeout(() => { if (current() && page === 'detail' && !dialog.open) read({ background: true }); }, 1500);
        if (focus) focusBody();
        else if (active) {
          root.querySelector(`[data-store="${CSS.escape(active.store)}"][data-value="${CSS.escape(active.value || '')}"]`)?.focus(
            { preventScroll: true },
          );
        }
      }
    } catch (e) {
      if (generation !== seq || !current()) return;
      if (page === 'detail' && (e.status === 404 || e.code === 'item_not_found') && (details.has(detailId) || item(detailId))) {
        const saved = details.get(detailId) || {item:item(detailId),detail:{}};
        detail = { ...saved, item: { ...saved.item, unavailable: 'removed' } };
        details.set(detailId, detail);
        draw();
      } else if (page === 'detail' && details.has(detailId)) {
        detail = details.get(detailId);
        draw();
      } else if (page === 'detail' && item(detailId)) {
        detail = { item: item(detailId), detail: {} };
        draw();
      } else if (cache.has(key) && page !== 'detail') {
        data = cache.get(key);
        draw();
      } else setHTML(body, html`${btn('retry', t('retry'))}`);
      message(studioErrorText(ctx.t, e));
    }
  }
  function navigate(next) {
    clearTimeout(timer);
    page = next;
    read({ focus: true });
  }
  async function mutate(fn) {
    if (busy || ctx.guest) return;
    busy = true;
    draw();
    try {
      await fn();
      await read();
    } catch (e) {
      if (current()) message(studioErrorText(ctx.t, e));
    } finally {
      busy = false;
      draw();
    }
  }
  root.addEventListener('click', (e) => {
    if (e.target.matches('[data-expand-overview]')) {
      const expanded = body.querySelector('.prose').classList.toggle('expanded');
      e.target.setAttribute('aria-expanded', String(expanded));
      e.target.textContent = t(expanded ? 'showLess' : 'showMore');
      return;
    }
    const b = e.target.closest('[data-store]');
    if (!b || b.disabled) return;
    const { store: a, value: v } = b.dataset;
    if (a === 'search') navigate('results');
    if (a === 'detail') {
      if (page !== 'detail') origin = page;
      detailId = v;
      inventoryTries = 0;
      navigate('detail');
    }
    if (a === 'back') navigate(origin);
    if (a === 'home' || a === 'results' || a === 'reset') {
      filters = {};
      search.value = q = '';
      navigate(a === 'reset' ? 'results' : a);
    }
    if (a === 'sources') navigate(a);
    if (a === 'filter') {
      const split = v.indexOf('|'), k = v.slice(0, split), value = v.slice(split + 1);
      if (page !== 'results') filters = {};
      if (value) filters[k] = value;
      else delete filters[k];
      navigate('results');
    }
    if (a === 'layout') {
      list = !list;
      draw();
      body.querySelector('[data-store="layout"]').focus();
    }
    if (a === 'more') {
      b.disabled = true;
      read({ append: true });
    }
    if (a === 'retry') read({ focus: true });
    if (a === 'official' || a === 'toggle') {
      mutate(() => {
        const enabled = new Set(data.sources.filter((s) => s.enabled).map((s) => s.id));
        if (a === 'official') officialSources(data.sources).forEach((id) => enabled.add(id));
        else if (enabled.has(v)) enabled.delete(v);
        else enabled.add(v);
        return ctx.api.configureSkillOperations({ sources: [...enabled] });
      });
    }
    if (a === 'refresh') mutate(() => ctx.api.refreshSkillDiscover(v));
    if (['get', 'enable', 'disable', 'uninstall'].includes(a) && item(v)) {
      openStoreSheet(dialog, ctx, item(v), {
        t,
        op,
        activity,
        management: a === 'get' ? null : a,
        views,
        signal,
        changed: () => draw(),
        settled: () => { if (current() && !dialog.open) read({background:true}); },
        done: async () => {
          await read({ background: true });
          if (current()) {
            (root.querySelector(`button[data-store="get"][data-value="${CSS.escape(v)}"]:not(:disabled)`) ||
              body.querySelector('h1') || body.querySelector(`[data-store="detail"][data-value="${CSS.escape(v)}"]`) || body).focus();
          }
        },
      });
    }
  }, { signal });
  root.addEventListener('change', (e) => {
    const input = e.target;
    if (!input.dataset.import || !input.files?.length) return;
    const file = input.files[0], id = input.dataset.import;
    mutate(async () => {
      if (file.size > 1024 * 1024) throw { code: 'source_limit' };
      let entries;
      try {
        entries = JSON.parse(await file.text());
      } catch {
        throw { code: 'invalid_catalog' };
      }
      await ctx.api.importSkillDiscoverCatalog(id, entries);
    });
  }, { signal });
  root.addEventListener('error', (e) => {
    // A picture that did not load leaves, with its frame: the tile shows its letters, the gallery closes up.
    if (e.target.matches?.('.tile img,.plate img')) e.target.remove();
    else if (e.target.matches?.('.gallery img')) (e.target.closest('.shot') || e.target).remove();
  }, { capture: true, signal });
  search.addEventListener('input', () => {
    clearTimeout(timer);
    q = search.value;
    page = 'results';
    seq++;
    timer = setTimeout(() => read(), 180);
  }, { signal });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      clearTimeout(timer);
      page = 'results';
      read({ focus: true });
    }
  }, { signal });
  document.addEventListener('keydown', (e) => {
    if (
      e.key === '/' && !dialog.open && !e.ctrlKey && !e.metaKey && !e.altKey &&
      !e.target.closest('input,textarea,[contenteditable="true"]')
    ) {
      e.preventDefault();
      if (page === 'sources' || page === 'detail') { page = 'results'; draw(); read(); }
      search.focus();
    }
  }, { signal });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const menu = e.target.closest('details[open]');
      if (menu) {
        e.preventDefault();
        menu.open = false;
        menu.querySelector('summary').focus();
      } else if (!dialog.open && page === 'detail') {
        e.preventDefault();
        navigate(origin);
      }
    }
  }, { signal });
  window.addEventListener('online', () => read(), { signal });
  window.addEventListener('offline', draw, { signal });
  refreshCurrent = () => {
    if (!dialog.open && !busy) read({ background: true });
  };
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    clearTimeout(inventoryTimer);
    refreshCurrent = null;
  }, { once: true });
  return read();
}
