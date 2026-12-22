// ═══════════════════════════════════════════
// SynaBun — Assistant: the "Continued from a summary" line
// ═══════════════════════════════════════════
// One disclosure row of the transcript, in the automation trace's dress (asst-auto-*). It reads the summary when it
// is opened, and holds the one box for the owner's corrections. What it says is asst-summary-view.js.

import { continuedWhy, summaryText, summaryView } from './asst-summary-view.js';

const ICON = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3.5h10M3 8h10M3 12.5h5.5"/></svg>';
let uid = 0;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(className, label, onClick) {
  const node = el('button', `asst-btn ${className}`, label);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/**
 * @param {object} event  `synabun.continued`
 * @param {{ t?, locale?: () => string, read: () => Promise<object>, save: (text: string, revision: number) => Promise<object>, draft: { text: string|null }, onToggle?: (open: boolean) => void }} hooks
 *        `draft`: words typed and not saved yet. It outlives the row, which a new drawing of the chat replaces.
 */
export function createContinuedLine(event, { t = null, locale = null, read, save, draft, onToggle = null }) {
  const tr = (key, params) => summaryText(t, key, params);
  const id = `asst-summary-${++uid}`;
  const formatTime = (iso) => { try { return new Date(iso).toLocaleString(locale?.() || undefined, { dateStyle: 'medium', timeStyle: 'short' }); } catch { return String(iso); } };
  const row = el('div', 'asst-route-line asst-auto asst-continued');
  row.innerHTML = `
    <button type="button" class="asst-route-line-head asst-auto-head" aria-expanded="false" aria-controls="${id}">
      <span class="asst-route-glyph asst-icon" aria-hidden="true">${ICON}</span>
      <span class="asst-route-class asst-auto-title"></span>
      <span class="asst-route-meta asst-auto-summary"></span>
      <span class="asst-route-chev" aria-hidden="true">&#x203A;</span>
    </button>
    <div class="asst-route-detail asst-auto-detail" id="${id}" hidden></div>`;
  const head = row.querySelector('.asst-auto-head');
  const detail = row.querySelector('.asst-auto-detail');
  row.querySelector('.asst-auto-title').textContent = tr('title');
  const why = row.querySelector('.asst-auto-summary');
  why.textContent = why.title = continuedWhy(event, t); // a narrow panel cuts it off

  function group(title, key) {
    const box = el('div', 'asst-auto-group');
    box.dataset.group = key;
    box.appendChild(el('div', 'asst-auto-h', title));
    return box;
  }

  function paint(answer) {
    const view = summaryView(answer, event, { t, formatTime });
    const notes = view.notes.map((text) => el('div', 'asst-auto-meta', text));
    const groups = view.groups.map(({ key, title, note, rows }) => {
      const box = group(title, key);
      if (note) box.appendChild(el('div', 'asst-auto-meta', note));
      for (const { text, meta, muted } of rows) {
        const line = el('div', `asst-auto-row${muted ? ' muted' : ''}`);
        // Words of the chat: always as text, never as markup.
        line.appendChild(el('div', 'asst-auto-text', text));
        if (meta) line.appendChild(el('div', 'asst-auto-meta', meta));
        box.appendChild(line);
      }
      return box;
    });
    detail.replaceChildren(...notes, ...groups, corrections(answer));
  }

  function corrections({ corrections: kept, maxCorrections }) {
    const box = group(tr('corrections'), 'corrections');
    const body = el('div', 'asst-summary-own');
    const status = el('div', 'asst-auto-meta');
    status.setAttribute('role', 'status');
    let { text, revision } = kept;

    function show({ focus = false } = {}) {
      const edit = button('asst-btn-secondary', tr(text ? 'edit' : 'write'), () => { status.textContent = ''; write(); });
      body.replaceChildren(...(text ? [el('div', 'asst-auto-text', text)] : []), edit);
      if (focus) edit.focus();
    }
    function write() {
      const field = el('textarea', 'asst-summary-input');
      field.rows = 4;
      field.maxLength = maxCorrections;
      field.value = draft.text ?? text;
      field.setAttribute('aria-labelledby', `${id}-own`);
      field.setAttribute('aria-describedby', `${id}-hint`);
      const close = () => { draft.text = null; status.textContent = ''; show({ focus: true }); };
      const send = async () => {
        if (submit.disabled) return;
        submit.disabled = true;
        status.textContent = tr('saving');
        try {
          ({ text, revision } = (await save(field.value, revision)).corrections);
          draft.text = null;
          show({ focus: true });
          status.textContent = tr('saved');
        } catch (error) {
          submit.disabled = false;
          status.textContent = tr('saveFailed', { error: error.message });
          if (error.code !== 'SUMMARY_CHANGED') return;
          // Another window saved first: what it says now, and the next Save replaces that version knowingly.
          try {
            ({ text, revision } = (await read()).corrections);
            status.textContent = text ? tr('changed', { text }) : tr('changedEmpty');
          } catch { /* the refusal above stands */ }
        }
      };
      const submit = button('asst-btn-primary', tr('save'), send);
      const actions = el('div', 'asst-summary-actions');
      actions.append(submit, button('asst-btn-secondary', tr('cancel'), close));
      field.addEventListener('input', () => { draft.text = field.value; });
      field.addEventListener('keydown', (key) => {
        key.stopPropagation(); // the panel's own keys stay out of the box
        if (key.key === 'Enter' && (key.metaKey || key.ctrlKey)) { key.preventDefault(); send(); }
        else if (key.key === 'Escape' && field.value === text) close(); // typed words are only thrown away by Cancel
      });
      body.replaceChildren(field, actions);
      field.focus();
    }

    box.firstChild.id = `${id}-own`;
    const hint = el('div', 'asst-auto-meta', tr('correctionsHint'));
    hint.id = `${id}-hint`;
    box.append(hint, body, status);
    if (draft.text === null) show(); else write();
    return box;
  }

  async function open() {
    detail.replaceChildren(el('div', 'asst-auto-meta', tr('loading')));
    try { paint(await read()); } catch (error) { detail.replaceChildren(el('div', 'asst-auto-meta', tr('failed', { error: error.message }))); }
  }
  head.addEventListener('click', () => {
    const opened = head.getAttribute('aria-expanded') !== 'true';
    head.setAttribute('aria-expanded', String(opened));
    detail.hidden = !opened;
    row.classList.toggle('open', opened);
    onToggle?.(opened);
    if (opened) open();
  });
  return row;
}
