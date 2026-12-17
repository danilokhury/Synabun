// The checks SynaBun holds an automation's write to, in one place for both browser backends:
// - SynaBun's own browser (Playwright / MoreLogin): server.js hands the page functions below to locator.evaluate
//   (moneyGuardLabel, engagementTargetSelector in lib/browser-execution.js, xPublishGate) and decides in Node;
// - SynaBun Browser Bridge (1.10.0 and later): scripts/extension/build-write-guard.mjs writes the same functions and
//   regular expressions, by their source, into browser-extension/write-guard-generated.js, which the extension injects
//   in front of content.js, so its guarded click decides with exactly these (browser-extension/content.js).
// No imports. The page functions (moneyLabelOf, engagementClassOf, xSubmitMatches) are self-contained: Playwright and the
// generator send their source text, so they use nothing but their arguments and the DOM. The decisions
// (moneyHit, xFormSubmitSelector, xPublishDecision) are pure and synchronous: the extension runs them in the same
// synchronous step as its click. The refusal texts (MONEY_GUARD_MSG, the *Refusal functions) are the server's and stay
// out of the extension. The generated file's SHA-256 is pinned in tests/browser-write-guard-sync.test.mjs: a change here
// is deliberate, and a new extension version.

// ── The money guard ──
// SynaBun posts organically only and must never spend money. Facebook puts a "Boost post" button beside every Page
// post (PT-BR for this account) plus a post-publish boost upsell: one stray click can start a PAID campaign.

// URLs the agent must never navigate to (ad creation/management + billing). Does NOT match /professional_dashboard/
// (the legit, read-only Page Insights surface).
export const MONEY_URL_RE = /(?:^|\.)business\.facebook\.com|(?:^|\.)adsmanager\.facebook\.com|facebook\.com\/(?:ads\/(?:create|manage|manager|campaign|audience)|adsmanager|ads_manager|ad_center|payments|billing)|secure\.facebook\.com\/payments|\/payments\/(?:dialog|edit|orders)/i;

// Visible button/link/field labels that mean "spend money". Tested against the SINGLE element the agent is about to act
// on (not page content), so it is safe to be aggressive. Multi-locale: this account's UI is PT-BR ("Turbinar"/"Impulsionar").
export const MONEY_TEXT_RE = /\b(?:boost(?:\s+post)?|turbinar|impulsionar|promote(?:\s+post)?|promover|promocionar|promouvoir|bewerben|advertise|anuncie|criar an[úu]ncio|create ad|ads?\s+manager|gerenciador de an[úu]ncios|or[çc]amento(?:\s+di[áa]rio)?|daily budget|set\s+(?:a\s+)?budget|definir or[çc]amento|add\s+payment|payment method|forma de pagamento|m[ée]todo de pagamento|confirm(?:ar)?\s+(?:and pay|payment|pagamento)|spend limit)\b/i;

/**
 * Whether `url` leads to a money address: MONEY_URL_RE on the address as written, or on its host name by itself (the
 * (?:^|\.) host forms of the list match a bare host, never "https://business.facebook.com/…" whole). SynaBun's own
 * browser tests the address only and has MONEY_NET_RE under it at the network layer; Browser Bridge has no network
 * guard, so its navigate and its guarded click on a link ask this.
 */
export function moneyAddress(url) {
  const text = String(url || '');
  if (MONEY_URL_RE.test(text)) return true;
  try { return MONEY_URL_RE.test(new URL(text).hostname); } catch { return false; }
}

export const MONEY_GUARD_MSG ='SynaBun posts ORGANICALLY only and must never spend money. Do NOT retry — skip this and continue with the next organic action.';

/** Page function: the label of the element about to be acted on (its text, aria-label, value, placeholder, title), at most 300 characters. */
export function moneyLabelOf(el) {
  const get = (a) => (el.getAttribute && el.getAttribute(a)) || '';
  return [el.innerText || el.textContent || '', get('aria-label'), el.value || '', get('placeholder'), get('title')]
    .filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** The offending phrase (the label's first 60 characters) when `label` names a money control, else null. */
export function moneyHit(label) {
  return typeof label === 'string' && label && MONEY_TEXT_RE.test(label) ? label.slice(0, 60) : null;
}

/** The answer to a click on a money control (`label`: moneyHit's phrase). */
export function moneyClickRefusal(label) {
  return { error: `Blocked click on a paid Boost/Ads/payment control ("${label}"). ${MONEY_GUARD_MSG}`, moneyGuard: true };
}
/** The answer to a navigation to a money address. */
export function moneyNavigationRefusal(url) {
  return { error: `Blocked navigation to a paid Facebook ads/boost/billing surface (${String(url).slice(0, 80)}). ${MONEY_GUARD_MSG}`, moneyGuard: true };
}
/** The answer to a click on a link that leads to a money address (Browser Bridge's guarded click). */
export function moneyLinkRefusal(url) {
  return { error: `Blocked click on a link to a paid Facebook ads/boost/billing surface (${String(url).slice(0, 80)}). ${MONEY_GUARD_MSG}`, moneyGuard: true };
}

// ── The engagement class: is this element an X publish / like / repost / follow control ──

/**
 * Page function: the semantic marker of the write control `el` is (or is inside), or '' for anything else. Refs and
 * selectors get the same marker, so both are held to the same write queue and publish gate. New X forms have no test
 * IDs: their submit button is 'x:tweetButton:form' (a button of an X page, labelled Post / Reply or the form's one
 * unlabelled button, in a form that holds a multiline textarea).
 */
export function engagementClassOf(el) {
  for (let node = el; node; node = node.parentElement) {
    const testid = node.getAttribute('data-testid') || '';
    const label = (node.getAttribute('aria-label') || node.textContent || '').trim();
    if (/^(tweetButton(?:Inline)?|like|unlike|retweet|unretweet)$/.test(testid) || /-follow$/.test(testid)) {
      return '[data-testid="' + testid + '"]';
    }
    if (node.tagName === 'BUTTON' && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/i.test(node.ownerDocument?.location?.hostname)
      && (/^(Post|Postar|Reply|Responder)$/.test(label) || node.matches('button[type="button"]:not([aria-label])'))
      && node.closest('form')?.querySelector('textarea[aria-multiline="true"]')) return 'x:tweetButton:form';
    if ((node.tagName === 'BUTTON' || node.getAttribute('role') === 'button')
      && /^(Follow|Seguir|Segui|Folgen|Suivre)$/.test(label)) return 'button:has-text("Follow")';
  }
  return '';
}

// ── The X publish gate ──
// Block a publish click on a loop's tab that would publish a broken post: a status URL in the body with no
// quoted-post card rendered (the documented "quote misfires into a bare reply" failure), or an empty / stale composer.
// The plain form ('x:tweetButton:form') must still expose the one probed button when the click is released.
// `state` is what lib/x-compose-state.js X_COMPOSE_STATE_SCRIPT answered on the page.

// A status URL with its scheme, or written without one (X links both; the probe's recommendedAction reads both).
export const X_STATUS_URL_RE = /https?:\/\/(?:x|twitter)\.com\/[^\s]+\/status\/\d+|(?:^|[^\w./])(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x|twitter)\.com\/(?:\w{1,15}|i\/web)\/status\/\d+/i;

/** The selector of the plain form's submit button the click target must be, or null when the probe offers none it can trust. */
export function xFormSubmitSelector(state) {
  const button = state && state.submitButton;
  return button && button.selector && !button.testid && state.recommendedAction === 'submit' ? button.selector : null;
}

/** Page function: whether `el` is (inside) the button `selector` names. */
export function xSubmitMatches(el, selector) {
  return (el.closest('button') || el).matches(selector);
}

/**
 * Whether a publish click may go: null, or why not ({ reason, log }, `log` the line for the loop's log or null).
 * `publish`: the click's engagement class or selector; `matched`: whether the target is the button
 * xFormSubmitSelector(state) names (asked only when there is one).
 */
export function xPublishDecision(state, publish, matched) {
  if (typeof publish !== 'string' || !/tweetButton/.test(publish)) return null;
  if (publish === 'x:tweetButton:form' && !(matched === true && xFormSubmitSelector(state))) return { reason: 'form_uncertain', log: null };
  if (!state || !state.composerOpen) return null;
  const body = (state.composerText || '').trim();
  if (X_STATUS_URL_RE.test(body) && state.quoteCard && state.quoteCard.type !== 'quote') {
    return { reason: 'quote_misfire', quoteCardType: state.quoteCard.type, log: `blocked quote misfire (quoteCard.type=${state.quoteCard.type})` };
  }
  if (!body) return { reason: 'empty_composer', log: 'blocked empty-composer publish' };
  return null;
}

/** The answer to a publish the gate stopped (`decision`: xPublishDecision's, or { reason: 'unverifiable' } when the probe failed). */
export function xPublishRefusal(decision, state) {
  switch (decision?.reason) {
    case 'form_uncertain': return { error: 'Publish blocked. The X form or its submit button is uncertain.', quoteGuard: true };
    case 'quote_misfire': return { error: `Publish blocked: the composer body contains a status URL but no quoted-tweet card rendered (quoteCard.type="${decision.quoteCardType}"). Posting now would publish a bare reply/link, not a quote. Wait for the card to render, fix the status URL, or skip this target — do NOT retry the same click.`, quoteGuard: true, composeState: state };
    case 'empty_composer': return { error: 'Publish blocked: the composer is empty (nothing typed, or a stale/cleared draft). Type your content first; if old text / a "Save draft?" prompt is stuck, discard it and reopen a fresh composer.', quoteGuard: true, composeState: state };
    default: return { error: 'Cannot verify composer state; inspect before publishing.', quoteGuard: true };
  }
}

// What the extension's copy holds (scripts/extension/build-write-guard.mjs), by name: the page-side checks only.
export const WRITE_GUARD_PAGE_EXPORTS = Object.freeze(['MONEY_URL_RE', 'MONEY_TEXT_RE', 'X_STATUS_URL_RE', 'moneyAddress', 'moneyLabelOf', 'moneyHit', 'engagementClassOf',
  'xFormSubmitSelector', 'xSubmitMatches', 'xPublishDecision']);
