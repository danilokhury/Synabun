// browser_x_compose_state's probe: a deterministic, read-only read of the X composer, so a loop branches on fields
// instead of eyeballing a screenshot. One source for every backend:
// - SynaBun's own browser (Playwright / MoreLogin): server.js evaluates it (getXComposeState) for the
//   /x-compose-state route and for the loop publish gate on top of it (xPublishGate);
// - SynaBun Browser Bridge (1.9.0 and later): scripts/extension/build-browser-readers.mjs writes it into the
//   extension's fixed readers as 'x.compose_state' (SERVER_READER_SOURCES), run in the isolated world by its id.
// No imports, nothing but these two exports: the readers generator and the tests load this module as it is. The
// script's SHA-256 is pinned in tests/browser-readers-sync.test.mjs (a change is deliberate: a new extension version).
// Read-only DOM inspection: it never types or clicks.
// quoteCard.type is the crux: 'quote' = a real embedded tweet card rendered (safe to post a
// quote); 'link' = only a plain link-preview card (posting = a bare reply); 'none' = nothing.
export const X_COMPOSE_STATE_SCRIPT = `
(() => {
  const vis = el => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none' && el.getAttribute('aria-hidden') !== 'true'; };
  const MAXLEN = 280;
  const legacy = '[data-testid="tweetTextarea_0"]';
  // X keeps a second home form behind its post dialog. Never target that
  // editor or offer a selector that also matches its button.
  const form = 'form:has(textarea[aria-multiline="true"]):not([inert], [inert] *, [aria-hidden="true"], [aria-hidden="true"] *)';
  const xHost = h => /^(?:(?:www|mobile)\\.)?(?:x|twitter)\\.com$/i.test(h || '');
  const plain = !document.querySelectorAll(legacy).length && xHost(location.hostname);
  const editorSelector = plain ? form + ' textarea[aria-multiline="true"]' : legacy;
  const tas = [...document.querySelectorAll(editorSelector)];
  const visTas = tas.filter(vis);
  // Keep unrelated X forms (including private messages) out of the readback. A post composer is recognised by
  // structure, in any interface language: X marks its post composers (home, a reply, the post dialog) with
  // data-composer, on the form's content or on the dialog around it, and its button is the form's one control
  // without a label (checked below). Chat pages never hold one. Where that marker is missing, the Portuguese and
  // English labels and button texts still identify the form, as before.
  const chat = /^\\/(?:messages|i\\/chat)(?:\\/|$)/.test(location.pathname || '');
  const marked = t => { const f = t && t.closest('form'); return !!(f && (f.closest('[data-composer]') || [...f.querySelectorAll('[data-composer]')].some(c => c.contains(t)))); };
  const label = plain && visTas[0]?.getAttribute('aria-label');
  const expected = !plain || chat ? null : tas.length === 1 && marked(visTas[0]) ? /\\S/
    : /^(O que está acontecendo\\?|What[’']s happening\\??)$/i.test(label) ? /^(Postar|Post)$/
    : /^(Postar sua resposta|Post your reply|Reply)$/i.test(label) ? /^(Responder|Reply)$/ : null;
  // Prefer the textarea inside a modal dialog (active reply), else the first visible one.
  const ta = plain ? (tas.length === 1 && expected ? visTas[0] || null : null)
    : visTas.find(t => t.closest('[role="dialog"][aria-modal="true"]')) || visTas[0] || tas[0] || null;
  const composerOpen = !!ta;
  const composerText = ta ? (plain ? ta.value : ta.innerText || ta.textContent || '').replace(/\\u200b/g, '').replace(/\\u00a0/g, ' ').trim() : '';
  const charCount = composerText.length;

  // Modal = a visible centered reply dialog that contains a composer.
  const dialog = plain ? ta?.closest('[role="dialog"]')
    : [...document.querySelectorAll('[role="dialog"][aria-modal="true"]')].filter(vis).find(d => d.querySelector(legacy)) || null;
  const isModal = !!dialog;

  // Submit button: prefer inline (reply) then compose; scope to the dialog if modal.
  // When a modal dialog is open, the button MUST come from inside it — falling back to
  // document.querySelector would grab an unrelated button elsewhere on the page (e.g. the
  // home feed's own always-present inline composer sitting behind the compose overlay).
  const pick = sel => { const b = dialog ? dialog.querySelector(sel) : document.querySelector(sel); return (b && vis(b)) ? b : null; };
  const inlineBtn = !plain && pick('[data-testid="tweetButtonInline"]');
  const postBtn = !plain && pick('[data-testid="tweetButton"]');
  const formSelector = form + ' button[type="button"]:not([aria-label])';
  const buttons = plain && ta ? [...document.querySelectorAll(formSelector)] : [];
  const formBtn = buttons.length === 1 && vis(buttons[0]) && buttons[0].closest('form') === ta.closest('form')
    && expected.test(buttons[0].innerText.trim()) ? buttons[0] : null;
  const sEl = formBtn || inlineBtn || postBtn;
  const sTestid = inlineBtn ? 'tweetButtonInline' : (postBtn ? 'tweetButton' : null);
  const submitButton = sEl ? {
    testid: sTestid, present: true,
    enabled: sEl.getAttribute('aria-disabled') !== 'true' && !sEl.disabled,
    selector: formBtn ? formSelector : '[data-testid="' + sTestid + '"]'
  } : { testid: null, present: false, enabled: false, selector: null };

  // Quote-card detection — scope to the composer's nearest [data-testid="attachments"] region
  // (walk up from the textarea so a feed tweet behind the composer is never matched).
  let att = null, node = plain ? null : ta;
  for (let i = 0; i < 8 && node; i++) {
    const a = node.querySelector && node.querySelector('[data-testid="attachments"]');
    if (a) { att = a; break; }
    node = node.parentElement;
  }
  const warnings = [];
  let quoteCard = { present: false, type: 'none', author: null, handle: null, text: null, url: null };
  if (att) {
    const embText = att.querySelector('[data-testid="tweetText"]');
    const embUser = att.querySelector('[data-testid="User-Name"]');
    const embTweet = att.querySelector('[data-testid="tweet"]');
    const statusLink = att.querySelector('a[href*="/status/"]');
    const linkCard = att.querySelector('[data-testid="card.wrapper"], [data-testid^="card.layout"]');
    const isEmbeddedTweet = !!(embTweet || (embUser && embText) || (att.querySelector('time') && statusLink));
    if (isEmbeddedTweet) {
      const lines = embUser ? embUser.innerText.split('\\n').filter(Boolean) : [];
      quoteCard = { present: true, type: 'quote', author: lines[0] || null, handle: lines.find(l => l.startsWith('@')) || null, text: embText ? embText.innerText : null, url: statusLink ? statusLink.href : null };
    } else if (linkCard) {
      quoteCard = { present: true, type: 'link', author: null, handle: null, text: null, url: (att.querySelector('a[href]') || {}).href || null };
    } else if (statusLink) {
      quoteCard = { present: true, type: 'quote', author: null, handle: null, text: null, url: statusLink.href };
      warnings.push('quote card matched by structural fallback (status link in attachments, no card testid) — verify before posting');
    }
  }
  // Untagged forms: only what the active composer's own form renders after its editor (a post being answered sits
  // above it, the feed and any dialog chrome outside it). A quoted post is an embedded post (X's embedded-post
  // frame, an article, or a link whose target is a status) carrying that status's permalink; a link card is a
  // link to another site. Anything post-like without a permalink is reported, never read as a quote.
  let cardUncertain = false;
  if (plain && ta) {
    const box = ta.closest('form');
    const after = n => n !== ta && !n.contains(ta) && !!(ta.compareDocumentPosition(n) & 4);
    const own = sel => [...box.querySelectorAll(sel)].filter(after);
    const statusUrl = href => {
      try {
        const u = new URL(href, location.href), m = /^\\/(?:\\w{1,15}|i\\/web)\\/status\\/\\d+/.exec(u.pathname);
        return xHost(u.hostname) && m ? 'https://' + u.hostname + m[0] : null;
      } catch { return null; }
    };
    const posts = own('[data-slot="embedded-tweet-frame"], article, [role="link"][data-href*="/status/"]');
    const outer = posts.filter(n => !posts.some(o => o !== n && o.contains(n)));
    const card = outer.length === 1 ? outer[0] : null;
    const url = card && [card.getAttribute('data-href'), ...[...card.querySelectorAll('a[href]')].map(a => a.getAttribute('href'))]
      .map(h => h && statusUrl(h)).find(Boolean);
    if (outer.length > 1 || (card && !url)) {
      cardUncertain = true;
      warnings.push(outer.length > 1 ? 'More than one embedded post is in the composer; verify the quote before posting.'
        : 'An embedded post in the composer has no status link; verify the quote before posting.');
    } else if (card) {
      // The name and the handle are in the post's header, never in its text (the card's element with lang; the
      // page's own <html lang> is outside the card).
      const header = sel => [...card.querySelectorAll(sel)].filter(e => { const l = e.closest('[lang]'); return !l || !card.contains(l); });
      const handle = header('span, div').find(e => !e.children.length && /^@\\w{1,15}$/.test(e.textContent.trim()));
      const author = header('[dir="auto"]').find(e => e.textContent.trim() && !e.textContent.trim().startsWith('@'));
      const body = card.querySelector('[lang], [id$="-text"]');
      quoteCard = { present: true, type: 'quote', author: author ? author.textContent.trim() : null,
        handle: handle ? handle.textContent.trim() : null, text: body ? body.innerText : null, url };
    } else {
      const site = own('a[href]').find(a => { try { const u = new URL(a.href); return /^https?:$/.test(u.protocol) && !xHost(u.hostname); } catch { return false; } });
      if (site) quoteCard = { present: true, type: 'link', author: null, handle: null, text: null, url: site.href };
    }
  }

  const overLimit = charCount > MAXLEN;
  const _lines = composerText.split('\\n').map(s => s.trim()).filter(s => s.length > 8);
  const hasStaleDraft = _lines.length > 1 && new Set(_lines).size < _lines.length;
  // A status URL quotes only when X renders its post as a card: without one, posting publishes a bare link.
  const statusInBody = /(?:^|[^\\w.\\/])(?:https?:\\/\\/)?(?:(?:www|mobile)\\.)?(?:x|twitter)\\.com\\/(?:\\w{1,15}|i\\/web)\\/status\\/\\d+/i.test(composerText);
  if (composerOpen && statusInBody && quoteCard.type === 'none' && !cardUncertain) {
    warnings.push('The body holds a status URL but no quoted-post card rendered: probe again after a moment or fix the URL; posting now would publish a bare link.');
  }

  let recommendedAction = 'unknown';
  if (plain && tas.length && (!formBtn || hasStaleDraft || cardUncertain)) warnings.push('Check for an ambiguous X form or stale draft before continuing.');
  else if (!composerOpen) recommendedAction = 'open-composer';
  else if (quoteCard.type === 'link' || (statusInBody && quoteCard.type !== 'quote')) recommendedAction = 'fix-quote-url';
  else if (overLimit) recommendedAction = 'trim-text';
  else if (!composerText) recommendedAction = 'type';
  else if (submitButton.present && submitButton.enabled) recommendedAction = 'submit';

  return { composerOpen, editorSelector: composerOpen && (!plain || formBtn) ? editorSelector : null, composerText: composerText.slice(0, 600), charCount, overLimit, quoteCard, submitButton, isModal, composerCount: tas.length, hasStaleDraft, recommendedAction, warnings };
})()
`.trim();

// The readers the server owns (not an MCP tool's script), by the extension's reader id.
export const SERVER_READER_SOURCES = Object.freeze({
  'x.compose_state': Object.freeze({ script: X_COMPOSE_STATE_SCRIPT }),
});
