import { attr, html, ICONS, setHTML } from './sx-dom.js';
import { acquireInstall, outcomeWords, shortPath, targetWords } from './sx-install-flow.js';
import { confirmations, installOutcome } from './sx-install.js';
import { selectionKeys, targetKey } from './sx-subject.js';
import { planModel, resultModel } from './sx-plan.js';
import { scanFindingText, scanRemediationText, scanReasonText, scanStatus } from './sx-scan.js';
import { discoverLicenseText } from './sx-operations.js';
import { studioErrorText } from './sx-errors.js';
import { runsModel } from './sx-store-item.js';

/** The sheet of a Codex plugin: Codex installs it itself, asked over its app-server (plugin/install). */
export const isCodexSheet = (sheet) => sheet?.kind === 'plugin' && sheet.runtime?.id === 'codex';
/**
 * What is sent to Codex with plugin/install, as the sheet names it: the parameters the server says (a plugin of the
 * remote catalog: `remoteMarketplaceName` and `pluginName`), or the plugin's id for a server from before that.
 * @returns {[string, string][]}
 */
export function codexParams(sheet) {
  const params = sheet?.request?.params;
  const pairs = params && typeof params === 'object' ? Object.entries(params).filter(([key, value]) => /^[A-Za-z]{1,40}$/.test(key) && typeof value === 'string' && value) : [];
  return pairs.length ? pairs : (typeof sheet?.plugin === 'string' ? [['plugin', sheet.plugin]] : []);
}
/**
 * The sheet of an Antigravity plugin: SynaBun fetched the archive its marketplace pins, compared it with that pin,
 * read and scanned it; agy installs the folder SynaBun writes from it (`agy plugin install <folder>`).
 */
export const isAntigravitySheet = (sheet) => sheet?.kind === 'plugin' && sheet.runtime?.id === 'antigravity';
/**
 * The two things SynaBun can vouch for before a plugin is installed, as its sheet says them: whether the exact
 * bytes are pinned, and whether they were scanned. A Claude Code plugin and a Codex plugin are neither (their own
 * program fetches them); an Antigravity plugin is both. Null for a skill (its sheet has a scan of its own).
 * @returns {{ pinned: boolean, scanned: boolean }|null}
 */
export function trustModel(sheet) {
  if (sheet?.kind !== 'plugin') return null;
  return { pinned: sheet.pinned === true, scanned: sheet.scanned === true };
}
/** What a plugin's scan came to, as the sheet labels it: 'passed', 'notes' (findings to look at), 'blocked', 'pending'. */
export function pluginScanLabel(scan) {
  if (!scan) return 'pending';
  if (scan.gate === 'blocked' || scan.status === 'error' || scan.status === 'incomplete' || scan.coverage?.complete === false) return 'blocked';
  return scan.gate === 'review' || scan.findingCount > 0 ? 'notes' : 'passed';
}
/** Why a plugin's sheet cannot be confirmed, as an error the Studio words; null when it can. */
export function pluginBlock(sheet) {
  const runtime = sheet.runtime || {};
  if (isAntigravitySheet(sheet)) {
    // What stops it, in the order it matters: the marketplace's own listing, the scan, then the program that installs.
    if (!sheet.installable) return { code: 'plugin_unavailable', reason: sheet.unavailable };
    if (pluginScanLabel(sheet.scan) === 'blocked') return { code: sheet.scan?.status === 'incomplete' || sheet.scan?.coverage?.complete === false ? 'scan_incomplete' : 'scan_blocked' };
    if (!runtime.available) return { code: 'plugin_runtime_unavailable', runtime };
    return null;
  }
  if (!runtime.available) return { code: 'plugin_runtime_unavailable', runtime };
  if (isCodexSheet(sheet) && runtime.signedIn === false) return { code: 'plugin_runtime_unavailable', runtime: { ...runtime, reason: 'signed_out' } };
  if (!sheet.installable) return isCodexSheet(sheet) ? { code: 'plugin_unavailable', reason: sheet.unavailable } : { code: 'plugin_not_listed' };
  return null;
}

/**
 * Where a skill's sheet starts: where the skill is installed already (so a new destination is added beside it);
 * else the main home of the item's own runtime (a Claude skill: Claude Code; an OpenAI skill: Codex); else nothing
 * ticked, and the owner chooses.
 * @returns {object[]} targets, as a request names them
 */
export function startingTargets(sheet, item) {
  const rows = Array.isArray(sheet?.targets?.available) ? sheet.targets.available : [];
  const there = rows.filter((a) => ['installed', 'outdated'].includes(a.state) && !a.off);
  if (there.length) return there.map((a) => a.target);
  const own = rows.find((a) => a.runtime === item?.provider && a.scope === 'user' && (a.accountId || 'default') === 'default' && !a.off);
  return own ? [own.target] : [];
}
/**
 * Each destination of a skill's sheet as its tile says it: whether the skill is there already, whether that
 * runtime is on this computer at all (`missing`: the copy then waits in its folder), which other runtimes read the
 * same folder, and the folder itself.
 */
export function destinationModel(sheet) {
  return (Array.isArray(sheet?.targets?.available) ? sheet.targets.available : []).map((a, index) => ({
    index, key: a.key, runtime: a.runtime, selected: !!a.selected, off: !!a.off,
    has: ['installed', 'outdated'].includes(a.state), outdated: a.state === 'outdated',
    missing: a.installed === false,
    alsoReadBy: (Array.isArray(a.runtimes) ? a.runtimes : []).filter((r) => r !== a.runtime && ['claude', 'codex', 'opencode', 'antigravity'].includes(r)),
    path: typeof a.path === 'string' ? a.path : '',
  }));
}

export function reviewable(sheet) {
  if (sheet.kind === 'plugin') return !!(sheet.confirmDigest && !pluginBlock(sheet));
  return !!(sheet.plan?.planDigest && ['allowed', 'review'].includes(sheet.scan?.gate) &&
    ['clean', 'findings'].includes(scanStatus(sheet.scan, sheet.scan.digest).code) &&
    // (a destination that has these exact files already is nothing to confirm: at least one must change something)
    confirmations(planModel(sheet.plan)).ready.some((row) => row.state !== 'identical'));
}

function httpsOnly(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

export async function openStoreSheet(dialog, ctx, item, { t, op, activity, views, done, changed, settled, signal, management = null }) {
  if (ctx.guest || !navigator.onLine || (!management && item.unavailable) || dialog.open) return;
  let sheet, locked = false, previousTargets;
  let reviewing = false;
  const opener = document.activeElement;
  dialog.showModal();
  const listeners = new AbortController();
  const active = () => dialog.open && !signal.aborted && !listeners.signal.aborted;
  const close = () => {
    listeners.abort();
    done(item.id, opener);
  };
  dialog.addEventListener('close', close, { once: true, signal });
  const button = (key, label, disabled = false) =>
    html`
      <button type="button" data-sheet="${key}" ${attr('disabled', disabled)}>${label}</button>
    `;
  function findingRow(finding, fallbackFile) {
    const file = finding.file || fallbackFile;
    return html`<p>${file && html`${file}${finding.line ? `:${finding.line}` : ''} · `}${scanFindingText(ctx.t, finding)}${finding.remediation && html` <small>${scanRemediationText(ctx.t, finding)}</small>`}</p>`;
  }
  function draw(title, content, footer) {
    reviewing = false;
    setHTML(
      dialog,
      html`<div class="linehead"><h2 id="sx-sheet-title" tabindex="-1">${title}</h2>${
        button('close', html`${ICONS.close} ${ctx.t('common.close')}`)
      }</div>
      <div class="identity">${views.tile(item)}<div><strong>${views.name(item)}</strong>${views.publisher(item)}</div></div>${content}<footer>${footer}</footer>`,
    );
    dialog.querySelector('h2').focus();
  }
  function destinationWords(target) {
    const available = sheet.targets.available.find(a => a.key === targetKey(target));
    return targetWords(ctx, available || target);
  }
  function showReview() {
    const plugin = sheet.kind === 'plugin';
    const rows = planModel(sheet.plan).rows;
    const license = discoverLicenseText(op, sheet.license) || t('noLicense');
    const scan = sheet.scan;
    const status = scanStatus(scan, scan?.digest);
    let scanLabel = 'pending';
    if (status.passed) scanLabel = 'passed';
    if (status.code === 'findings') scanLabel = 'notes';
    if (scan?.gate === 'blocked') scanLabel = 'blocked';
    const blocked = rows.flatMap(row => row.blocked)[0];
    const reason = block => block.code === 'other' ? block.message : ctx.t(`skillsStudio.publish.blocked.${block.code}`);
    const stopped = plugin ? pluginBlock(sheet) : null;
    const counts = Object.entries(sheet.contains || {}).filter(([, n]) => Number.isInteger(n) && n > 0);
    // A Codex plugin: what is asked of Codex, in which account, and what the listing says it holds and needs.
    const codexReview = () => html`<p class="notice warn">${t('codexTrust')}</p>
      <div class="specrow"><span>${t('codexAccount')}</span><span>${views.mark('codex')} ${sheet.account?.label}</span></div>
      <div class="specrow"><span>${t('marketplace')}</span><span>${sheet.marketplace?.displayName || sheet.marketplace?.name}</span></div>
      <div class="specrow"><span>${t('codexRequest')}</span><span><code>${sheet.request?.method}</code>${
        // The request as it is sent: a plugin of the remote catalog is named by that marketplace and its own name.
        codexParams(sheet).map(([key, value]) => html` · <code>${key}: ${value}</code>`)}</span></div>
      ${sheet.authPolicy && html`<div class="specrow"><span>${t('signIn')}</span><span>${t(sheet.authPolicy === 'ON_USE' ? 'signInOnUse' : 'signInOnInstall')}</span></div>
        <p class="notice neutral">${t(sheet.authPolicy === 'ON_USE' ? 'codexAuthOnUse' : 'codexAuthOnInstall')}</p>`}
      ${sheet.interstitial === true && html`<p class="notice warn">${t('codexInterstitial')}</p>`}
      ${counts.length === 0 && sheet.inventory && sheet.inventory !== 'read' && html`<p>${t('inventory.unavailable')}</p>`}
      ${sheet.capabilities?.length > 0 && html`<div class="specrow"><span>${t('capabilities')}</span><span>${sheet.capabilities.join(', ')}</span></div>`}
      ${counts.length > 0 && html`<div class="specrow"><span>${t('inside')}</span><span>${counts.map(([k, n]) => `${n} ${t(k)}`).join(' · ')}</span></div>`}
      ${(sheet.requires || []).map((r) => html`<div class="specrow"><span>${r.name}</span><span>${[r.type, r.description].filter(Boolean).join(' · ')}</span></div>`)}
      ${stopped && html`<p class="notice ${stopped.code === 'plugin_runtime_unavailable' ? 'bad' : 'warn'}">${studioErrorText(ctx.t, stopped)}</p>`}`;
    // An Antigravity plugin: the archive that was checked (its SHA-256, its size), what the scan said of it, what
    // it holds, what it would run on this computer and where it connects, and agy's own check of the staged folder.
    const antigravityReview = () => {
      const label = pluginScanLabel(sheet.scan);
      const ran = runsModel(sheet);
      const v = sheet.validate || null;
      const found = sheet.scan?.findings || [];
      const total = Number.isInteger(sheet.scan?.findingCount) ? sheet.scan.findingCount : found.length;
      const kb = (n) => (n >= 1e6 ? new Intl.NumberFormat(ctx.locale, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 1 }).format(n / 1e6) : new Intl.NumberFormat(ctx.locale, { style: 'unit', unit: 'kilobyte', maximumFractionDigits: 1 }).format(n / 1000));
      const skills = sheet.scan?.coverage?.skills || 0;
      // Why a file (or a part) could not be read whole, in words.
      const skipWords = (reason) => {
        const own = { 'line-too-large': 'scanSkipLine', 'too-large': 'scanSkipLarge', binary: 'scanSkipOpaque' }[reason];
        if (own) return t(own);
        const said = scanReasonText(ctx.t, reason);
        return said && said !== reason ? said : t('scanSkipped');
      };
      return html`${sheet.pinned && html`<p class="notice good">${t('antigravityTrust')}</p>`}
      <div class="specrow"><span>${t('marketplace')}</span><span>${views.mark('antigravity')} ${t(`antigravityMarket.${sheet.marketplace?.official ? 'official' : 'partners'}`)}</span></div>
      ${sheet.pin && html`<div class="specrow"><span>${t('pinnedArchive')}</span><span><code>sha256:${sheet.pin.sha256}</code><br><small>${t('archiveVerified', { size: kb(sheet.archive?.bytes || 0), files: sheet.archive?.files || 0 })}</small></span></div>`}
      ${sheet.installed && html`<div class="specrow"><span>${t('installedNow')}</span><span>${sheet.installed.installedVersion || t('installed')}</span></div>`}
      ${sheet.scan && html`<div class="notice ${label === 'passed' ? 'good' : label === 'blocked' ? 'bad' : 'warn'}"><strong>${t(label)}</strong><p>${skills > 0 ? t('pluginScanCoverage', { skills, files: sheet.scan.coverage?.files || 0 }) : t('pluginScanCoverageNoSkills', { files: sheet.scan.coverage?.files || 0 })} ${total ? t('pluginScanFindings', { count: total }) : label === 'passed' ? t('pluginScanClean') : ''}</p></div>
        ${found.slice(0, 8).map(f => findingRow(f, sheet.item?.name))}${total > 8 && html`<p>${t('findingsMore', { count: total - 8 })}</p>`}
        ${label === 'blocked' && (sheet.scan.coverage?.skipped || []).slice(0, 4).map((k) => html`<p>${k.path || views.name(item)} · ${skipWords(k.reason)}</p>`)}`}
      ${(sheet.scan?.coverage?.pictures || []).map(p => html`<p>${p.path} · ${p.size} B · ${t('agyPicture')}${p.active && html` · ${t('agyActiveSvg')}`}</p>`)}
      ${counts.length > 0 && html`<div class="specrow"><span>${t('inside')}</span><span>${counts.map(([k, n]) => `${n} ${t(k)}`).join(' · ')}</span></div>`}
      ${sheet.pinned && html`<div class="box"><strong>${t('runsHere')}</strong>${ran.runs.length === 0 && html`<p>${t('runsNothing')}</p>`}${
        ran.runs.map((r) => html`<p>${t(`runKind.${r.kind}`)}${r.name && html` · ${r.name}`} · <code>${r.command}</code></p>`)}${ran.more > 0 && html`<p>${t('runsMore', { count: ran.more })}</p>`}</div>`}
      ${ran.connects.length > 0 && html`<div class="specrow"><span>${t('connectsTo')}</span><span>${ran.connects.map((c) => c.host).join(', ')}</span></div>`}
      ${v && html`<div class="specrow"><span>${t('agyCheck')}</span><span>${v.ran ? t(v.errors > 0 ? 'agyCheckErrors' : 'agyCheckOk', { errors: v.errors, warnings: v.warnings }) : t(`agyCheckNone.${v.reason === 'not_found' ? 'not_found' : 'unreadable'}`)}</span></div>
        ${v.ran && (v.findings || []).filter((f) => f.severity === 'error').slice(0, 3).map((f) => html`<p>${f.file} · ${ctx.t('skillsStudio.scan.scannerWording', { message: f.message })}</p>`)}`}
      ${sheet.pinned && html`<div class="specrow"><span>${t('agyCommand')}</span><span><code>${[...(sheet.command || []), t('checkedFolder')].join(' ')}</code></span></div>`}
      ${label === 'notes' && !stopped && html`<p>${t('ackArchive')}</p>`}
      ${stopped && html`<p class="notice ${stopped.code === 'plugin_unavailable' ? 'warn' : 'bad'}">${studioErrorText(ctx.t, stopped)}</p>`}`;
    };
    // Every plugin sheet says the same two things first, so the difference between them shows: pinned or not,
    // scanned or not.
    const trust = trustModel(sheet);
    const strip = trust && html`<div class="trust" role="group" aria-label="${t('trust.label')}">${[['pinned', trust.pinned], ['scanned', trust.scanned]].map(([key, yes]) =>
      html`<span class="chip ${yes ? 'good' : 'warn'}">${yes && ICONS.verified}${t(`trust.${key}.${yes ? 'yes' : 'no'}`)}</span>`)}</div>`;
    const review = isAntigravitySheet(sheet) ? antigravityReview() : isCodexSheet(sheet) ? codexReview() : plugin
      ? html`<p class="notice warn">${t('pluginTrust')}</p><p>${sheet.marketplace?.name} · ${sheet.marketplace?.source}</p><pre>${
        sheet.command?.join(' ')
      }</pre>
      ${!sheet.installable && html`<p class="notice warn">${studioErrorText(ctx.t, { code: 'plugin_not_listed' })}</p>`}
      ${
        !sheet.runtime.available &&
        html`<p class="notice bad">${studioErrorText(ctx.t, { code: 'plugin_runtime_unavailable' })}</p>`
      }`
      : html`
        <div class="notice ${sheet.scan?.gate === 'allowed' ? 'good' : 'warn'}"><strong>${t(scanLabel)}</strong><p>${status.count ? t('scanFindings', { count: status.count }) : status.passed ? t('scanClean') : ctx.t(`skillsStudio.scan.status.${status.code}`)}</p></div>
              ${sheet.scan?.findings?.map(f => findingRow(f, item.name))}
              <fieldset>
          <legend>${t('destination')}</legend>
          <div class="targets">${destinationModel(sheet).map((m) => {
            const a = sheet.targets.available[m.index];
            // One confirmation can install into several destinations: every tile is a tick box.
            return html`<label class="target ${m.off ? 'off' : ''}"><input type="checkbox" name="sx-store-target" data-target="${m.index}"${attr('checked', a.selected)}${attr('disabled', m.off)}>${views.mark(a.runtime)}<span class="where"><span>${targetWords(ctx, a)}${
              m.has && html` <em class="has">${t(m.outdated ? 'destinationOutdated' : 'destinationInstalled')}</em>`}</span>${
              m.path && html`<small title="${m.path}">${shortPath(m.path)}</small>`}${
              m.alsoReadBy.length > 0 && html`<small>${t('alsoReadBy', { runtimes: m.alsoReadBy.map((r) => views.provider(r)).join(', ') })}</small>`}${
              m.missing && html`<small class="warn">${t('runtimeMissing', { runtime: views.provider(a.runtime) })}</small>`}${
              m.off && html`<small>${ctx.t('skillsStudio.publish.blocked.shared_root_off')}</small>`}</span></label>`;
          })}</div>
        </fieldset>
        ${!rows.length && !sheet.planError && html`<p role="status">${t(sheet.targets.available.length ? 'chooseDestination' : 'noDestination')}</p>`}

              ${rows.map((r) =>
                html`<div class="box"><strong>${destinationWords(r)}</strong><p>${r.destination}</p>${
                  r.blocked.map((b) =>
                    html`<p>${reason(b)}</p>`
                  )
                }${r.replace && html`<p>${t('replace')}</p>`}${r.scanAck && html`<p>${t('ack')}</p>`}</div>`
              )}
              ${sheet.planError && studioErrorText(ctx.t, sheet.planError)}
      `;
    draw(
      t('review'),
      html`${item.installState === 'staged' && html`<p>${t('waiting')}</p>`}${strip}${review}<div class="specrow"><span>${t('license')}</span><span>${license}</span></div>
        ${!plugin && html`<details><summary>${t('provenance')}</summary><p>${sheet.item?.source?.label}</p>
          <p>${t('commit')} · <code>${sheet.item?.commit}</code></p><p>${t('scanDigest')} · <code>${sheet.scan?.digest}</code></p>
          ${sheet.license?.file && html`<p>${sheet.license.file}</p>`}</details>`}`,
      html`${(!reviewable(sheet) || !navigator.onLine) && html`<small>${!navigator.onLine ? t('offline') :
        plugin ? studioErrorText(ctx.t, stopped || { code: 'plugin_not_listed' }) :
        sheet.planError ? studioErrorText(ctx.t, sheet.planError) : !sheet.targets.selected.length ? t('chooseDestination') :
        (!blocked && rows.length > 0 && rows.every((r) => r.state === 'identical')) ? t('addDestinationHint') :
        (blocked && reason(blocked)) || t('planUnavailable')}</small>`}${plugin && !sheet.runtime.available && button('retry', t('checkCli'))}${
        button(
          'confirm',
          t(item.installState === 'update_available' ? 'confirmUpdate' : 'confirm'),
          !reviewable(sheet) || !navigator.onLine,
        )
      }`,
    );
    reviewing = true;
  }
  function connectionChanged() {
    if (reviewing && active()) showReview();
  }
  for (const event of ['online', 'offline']) window.addEventListener(event, connectionChanged, { signal: listeners.signal });
  signal.addEventListener('abort', () => listeners.abort(), { once: true });
  function failure(e) {
    activity.set(item.id, 'failed');
    const body = e?.body || e || {};
    // An archive that is not the pinned one shows both hashes; an install agy refused shows what agy said.
    const more = body.code === 'archive_hash_mismatch' && typeof body.expected === 'string' && typeof body.actual === 'string'
      ? html`<div class="specrow"><span>${t('hashPinned')}</span><span><code>${body.expected}</code></span></div><div class="specrow"><span>${t('hashDownloaded')}</span><span><code>${body.actual}</code></span></div>`
      : body.code === 'plugin_install_failed' && body.runtime?.id === 'antigravity' && typeof body.detail === 'string' && body.detail ? html`<pre>${body.detail}</pre>` : '';
    draw(t('failed'), html`<p role="alert">${studioErrorText(ctx.t, e)}</p>${more}`, button('retry', t('retry')));
  }
  async function prepare(targets) {
    previousTargets = targets;
    sheet = null;
    draw(t('review'), html`<p role="status">${op('loading')}</p>`, '');
    try {
      const result = await ctx.api.prepareSkillDiscover(item.id, { targets });
      if (!active()) return;
      if (!targets && result.kind === 'skill') {
        // Where the sheet starts (startingTargets): where the skill is already, else its own runtime's main home.
        const start = startingTargets(result, item);
        const same = (a, b) => { const x = selectionKeys(a); const y = selectionKeys(b); return x.length === y.length && x.every((k, n) => k === y[n]); };
        if (start.length && !same(start, result.targets.selected)) return prepare(start);
        if (!start.length) {
          result.targets = {
            ...result.targets,
            selected: [],
            available: result.targets.available.map((a) => ({ ...a, selected: false })),
          };
          result.plan = null;
        }
      }
      sheet = result;
      showReview();
    } catch (e) {
      if (active()) failure(e);
    }
  }
  dialog.addEventListener('change', (e) => {
    if (!e.target.matches('[data-target]') || !sheet) return;
    const targets = [...dialog.querySelectorAll('[data-target]:checked')].map((input) =>
      sheet.targets.available[Number(input.dataset.target)].target
    );
    if (targets.length) prepare(targets);
    else {
      sheet = {
        ...sheet,
        plan: null,
        targets: { ...sheet.targets, selected: [], available: sheet.targets.available.map((a) => ({ ...a, selected: false })) },
      };
      showReview();
    }
  }, { signal: listeners.signal });
  dialog.addEventListener('click', async (e) => {
    const action = e.target.closest('[data-sheet]')?.dataset.sheet;
    if (action === 'close') {
      dialog.close();
      return;
    }
    if (locked || !action) return;
    if (management) {
      if (action !== 'manage' || !sheet || !navigator.onLine) return;
      locked = true;
      activity.set(item.id, 'agyWorking');
      changed();
      draw(t('agyWorking'), '', '');
      try {
        const result = await ctx.api.manageSkillDiscover(item.id, 'confirm', management, sheet.confirmDigest);
        if (active()) draw(t(`agyResult.${management}`), html`<p>${result.installed?.disabledReason || ''}</p>`, button('close', ctx.t('common.close')));
      } catch (err) {
        if (active()) draw(studioErrorText(ctx.t, err), html`<pre>${err.body?.detail || ''}</pre>`, button('close', ctx.t('common.close')));
      } finally {
        activity.delete(item.id);
        locked = false;
        changed();
        settled();
      }
      return;
    }
    if (action === 'retry') {
      await prepare(previousTargets);
      return;
    }
    if (action !== 'confirm' || !sheet || !reviewable(sheet) || !navigator.onLine) return;
    const release = acquireInstall(sheet.staged?.skillId || item.id);
    if (!release) {
      draw(t('working'), ctx.t('skillsStudio.publish.busyElsewhere'), button('retry', t('retry')));
      return;
    }
    locked = true;
    activity.set(item.id, 'working');
    changed();
    draw(
      t('working'),
      html`<p role="status">${t('destination')} · ${
        isCodexSheet(sheet) ? `${views.provider('codex')} · ${sheet.account?.label}` : isAntigravitySheet(sheet) ? views.provider('antigravity') : sheet.kind === 'plugin' ? 'Claude Code' : sheet.targets.selected.map(destinationWords).join(', ')
      }</p>`,
      '',
    );
    try {
      const model = planModel(sheet.plan);
      const result = await ctx.api.installSkillDiscover(
        item.id,
        sheet.kind === 'plugin' ? { confirmDigest: sheet.confirmDigest } : {
          revisionId: sheet.staged.revisionId,
          reviewId: sheet.staged.reviewId,
          targets: sheet.targets.selected,
          planDigest: model.planDigest,
          decisions: confirmations(model).decisions,
        },
      );
      const outcome = installOutcome(resultModel(result));
      const success = sheet.kind === 'plugin' ? result.ok : outcome.all;
      if (success) activity.delete(item.id);
      else activity.set(item.id, 'failed');
      locked = false;
      if (active()) {
        draw(
          t(success ? 'complete' : 'incomplete'),
          html`<div class="notice ${success ? 'good' : 'warn'}" role="status">${
            isAntigravitySheet(sheet)
              // The receipt: where agy says the plugin is now, and its version, from agy's own list.
              ? html`<p>${t('installedIn')} · ${result.installed?.path || sheet.plugin}</p>${result.installed?.version && html`<p>${t('version')} · ${result.installed.version}</p>`}<p>${t('pinnedArchive')} · <code>sha256:${result.pin?.sha256 || sheet.pin?.sha256}</code></p>`
              : sheet.kind === 'plugin'
              ? sheet.plugin
              : outcome.ok.map((k) =>
                html`<p>${t('installedIn')} · ${model.rows.find((r) => r.targetKey === k)?.destination || k}</p>`
              )
          }${outcome.failed.length > 0 && outcomeWords(ctx, outcome).failed.map((line) => html`<p>${line}</p>`)}</div>${
            // agy leaves a plugin with MCP servers off until they are configured in Antigravity.
            success && isAntigravitySheet(sheet) && result.installed?.enabled === false && html`<p class="notice neutral">${t('disabledInAntigravity')}</p>`}${
            // What Codex says still needs a sign-in of its own before the plugin works (an https address, or none).
            success && isCodexSheet(sheet) && result.appsNeedingAuth?.length > 0 &&
            html`<p>${t('codexApps')}</p>${result.appsNeedingAuth.map((app) => {
              const url = httpsOnly(app.installUrl);
              return html`<p>${url ? html`<a href="${url}" target="_blank" rel="noopener noreferrer">${app.name}</a>` : app.name}${app.description && html` · ${app.description}`}</p>`;
            })}`
          }`,
          button(success ? 'close' : 'retry', t(success ? 'done' : 'retry')),
        );
      }
    } catch (err) {
      locked = false;
      activity.set(item.id,'failed');
      if (active()) failure(err);
    } finally {
      locked = false;
      release();
      settled();
    }
  }, { signal: listeners.signal });
  if (management) {
    draw(t(`agyAction.${management}`), '', '');
    try {
      sheet = await ctx.api.manageSkillDiscover(item.id, 'prepare', management);
      if (active()) draw(t(`agyAction.${management}`), html`<p>${t(`agyEffect.${management}`, { name: sheet.name })}</p><pre>${sheet.command.join(' ')}</pre>`, button('manage', t(`agyAction.${management}`)));
    } catch (err) {
      if (active()) draw(studioErrorText(ctx.t, err), '', button('close', ctx.t('common.close')));
    }
  } else await prepare();
}
