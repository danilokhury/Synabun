import { readShoppingView, SHOPPING_STAGES } from './asst-shopping-view.js';

const stages = { country: 'Country', sources: 'Sources', search: 'Search', stores: 'Stores', ranking: 'Ranking', done: 'Done' };
const statuses = { researching: 'Researching', searching: 'Searching', checking: 'Checking stores', ranking: 'Ranking', done: 'Done', failed: 'Failed', cancelled: 'Cancelled' };
const verdicts = { trusted: ['✓', 'Trusted'], caution: ['△', 'Caution'], avoid: ['×', 'Avoid'], unknown: ['?', 'Unknown'] };

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

export async function refreshShoppingCard(host, id, t, signal) {
  const view = await readShoppingView(id, t, signal);
  if (signal.aborted) return;
  const label = (key, fallback, params) => t(`assistant.shopping.${key}`, fallback, params);
  if (view.state === 'missing') {
    host.replaceChildren(node('p', 'asst-status', label('missing', 'This shopping request is no longer available.')));
    return;
  }
  const body = document.createDocumentFragment();
  function badge(verdict) {
    const [icon, fallback] = verdicts[verdict];
    const el = node('span', 'asst-shopping-badge');
    el.dataset.verdict = verdict;
    const glyph = node('span', '', icon);
    glyph.setAttribute('aria-hidden', 'true');
    el.append(glyph, document.createTextNode(label(`verdict.${verdict}`, fallback)));
    return el;
  }
  function section(key, title) {
    const group = node('section', 'asst-shopping-section');
    group.append(node('h4', '', label(key, title)));
    body.append(group);
    return group;
  }
  function offerRow(offer, detail = false) {
    const row = node(detail ? 'div' : 'li', 'asst-shopping-offer');
    row.append(node('strong', '', offer.title), node('div', '', [offer.store, offer.price].join(' · ')), badge(offer.verdict));
    if (detail) {
      if (offer.payments.length) row.append(node('div', '', offer.payments.join(' · ')));
      if (offer.signals.length) {
        const chips = node('ul', 'asst-shopping-chips');
        for (const text of offer.signals) chips.append(node('li', '', text));
        row.append(chips);
      }
    } else if (offer.reasons.length) row.append(node('p', '', offer.reasons.join(' · ')));
    return row;
  }

  const header = node('header', 'asst-shopping-header');
  header.append(node('h3', '', view.query), node('span', '', [view.country, view.currency].filter(Boolean).join(' · ')),
    node('span', 'asst-shopping-status', label(`status.${view.status}`, statuses[view.status])));
  const progress = node('ol', 'asst-shopping-stages');
  progress.setAttribute('aria-label', label('progress', 'Shopping progress'));
  for (const stage of SHOPPING_STAGES) {
    const item = node('li', '', label(`stage.${stage}`, stages[stage]));
    if (stage === view.stage) item.setAttribute('aria-current', 'step');
    progress.append(item);
  }
  body.append(header, progress);
  if (view.step && view.status !== 'done') body.append(node('p', '', view.step));
  if (view.best) section('best', 'Best pick').append(offerRow(view.best, true));
  else if (view.status === 'done') body.append(node('p', '', label('noPick', 'No offer was recommended.')));
  for (const [offers, key, title] of [[view.alternatives, 'alternatives', 'Alternatives'], [view.risky, 'risky', 'Cheaper but risky']]) {
    if (!offers.length) continue;
    const list = node('ul', 'asst-shopping-offers');
    for (const offer of offers) list.append(offerRow(offer));
    section(key, title).append(list);
  }
  if (view.stores.length) {
    const list = node('ul', 'asst-shopping-stores');
    for (const store of view.stores) {
      const li = node('li', '', store.domain);
      li.append(badge(store.verdict));
      if (store.score != null) li.append(node('span', '', label('score', 'Score {score}/100', { score: store.score })));
      list.append(li);
    }
    section('stores', 'Stores checked').append(list);
  }
  if (view.evidence.length) {
    const list = node('ul', 'asst-shopping-evidence');
    for (const link of view.evidence) {
      const anchor = node('a', '', link.text);
      anchor.href = link.url;
      anchor.target = '_blank';
      anchor.rel = 'noopener noreferrer';
      const li = node('li');
      li.append(anchor);
      list.append(li);
    }
    section('evidence', 'Evidence').append(list);
  }
  for (const note of view.notes) body.append(node('p', '', note));
  const footer = node('footer');
  if (view.captured) footer.append(node('div', '', label('captured', 'Captured {time}', { time: view.captured })));
  footer.append(node('div', '', label('pricesChange', 'Prices and availability can change.')));
  body.append(footer);
  // Refresh an existing card in place, including keyboard focus on a surviving evidence link.
  const focusUrl = host.contains(document.activeElement) && document.activeElement?.closest('a')?.href;
  host.replaceChildren(body);
  if (focusUrl) ([...host.querySelectorAll('a')].find(a => a.href === focusUrl) || host).focus({ preventScroll: true });
  return view.status === 'done' && !!view.best;
}
