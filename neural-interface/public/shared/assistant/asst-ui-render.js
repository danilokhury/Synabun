// DOM for a validated createSurface. Field edits stay in this instance's model.
// The runtime rechecks the same fields and resolves the action independently.
import { buildUiAction, checkUiField, readUiBinding, writeUiBinding } from './asst-ui-catalog.js';
import { askOption, createPresenter, setOptionChecked, wireCardKeys, wireOptionGroup } from './asst-ask.js';
import { closeMenu, currentMenuAnchor, openMenu } from './asst-menu.js';

function installStyles() {
  if (!document.head || document.getElementById('asst-ui-form-styles')) return;
  const style = document.createElement('style');
  style.id = 'asst-ui-form-styles';
  style.textContent = `
    /* Forms share the Assistant card, fields, options, menus and focus ring in both hosts. */
    .asst-ui-surfaces, .asst-ui, .asst-ui :is(.asst-ui-card, .asst-ui-column, .asst-ui-field, .asst-ui-picker) {
      display: flex; flex-direction: column; gap: 8px; min-width: 0;
    }
    .asst-ui { overflow-wrap: anywhere; }
    .asst-ui-body { display: flex; align-items: flex-start; gap: 4px; min-width: 0; }
    .asst-ui-body > [data-component-id] { flex: 1; min-width: 0; }
    .asst-ui-card {
      padding: 12px; border: 1px solid var(--asst-card-ring); border-radius: var(--asst-r-card);
      background: var(--asst-card); box-shadow: var(--asst-card-shadow), var(--asst-card-hi);
    }
    .asst-ui-card[data-tone="error"] { border-color: var(--asst-pill-err-ring); }
    .asst-ui-card[data-tone="warn"] { border-color: var(--asst-pill-warn-ring); }
    .asst-ui-card[data-tone="info"] { border-color: var(--asst-info); }
    .asst-ui-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-width: 0; }
    .asst-ui-row > * { min-width: 0; max-width: 100%; }
    .asst-ui [data-gap="xs"] { gap: 4px; }
    .asst-ui [data-gap="md"] { gap: 12px; }
    .asst-ui [data-align="start"] { align-items: flex-start; }
    .asst-ui [data-align="center"] { align-items: center; }
    .asst-ui [data-align="end"] { align-items: flex-end; }
    .asst-ui [data-align="stretch"] { align-items: stretch; }
    .asst-ui [data-justify="end"] { justify-content: flex-end; }
    .asst-ui [data-justify="between"] { justify-content: space-between; }
    .asst-ui [data-wrap="false"] { flex-wrap: nowrap; }
    .asst-ui-title, .asst-ui [data-variant="title"] { color: var(--asst-text); font-weight: 600; }
    .asst-ui [data-variant="code"] { font: 12px/1.45 var(--asst-mono); white-space: pre-wrap; }
    .asst-ui-label, .asst-ui-help, .asst-ui-fallback, .asst-ui-status, .asst-ui [data-variant="caption"] {
      color: var(--asst-text-2); font-size: 12px; margin: 0;
    }
    .asst-ui-status:empty { display: none; }
    .asst-ui-values { color: var(--asst-text-2); font-size: 12px; }
    .asst-ui-values summary { cursor: pointer; }
    .asst-ui-values dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 4px 8px; margin: 8px 0 0; }
    .asst-ui-values dd { margin: 0; white-space: pre-wrap; }
    .asst-ui-error { color: var(--asst-live); font-size: 12px; }
    .asst-ui .asst-ui-field, .asst-ui .asst-ui-picker { gap: 4px; }
    .asst-ui-row > .asst-ui-field { flex: 1 1 140px; }
    .asst-ui .asst-ask-input { box-sizing: border-box; }
    .asst-ui textarea.asst-ask-input { height: auto; padding: 8px; resize: vertical; }
    .asst-ui-check-label { display: flex; align-items: center; gap: 8px; min-height: var(--asst-pill-h-md); }
    .asst-ui-check { margin: 0; accent-color: var(--asst-brand); }
    .asst-ui-divider { align-self: stretch; border: 0; border-top: 1px solid var(--asst-line); margin: 0; }
    .asst-ui-menu { max-width: 100%; white-space: normal; height: auto; }
    @container asst (max-width: 400px) {
      .asst-ui-body { flex-direction: column; align-items: stretch; }
      .asst-ui-body > .asst-ask-face { flex: none; }
      .asst-ui .asst-ui-row:has(.asst-ui-field) { flex-direction: column; align-items: stretch; }
      .asst-ui-row > .asst-ui-field { flex-basis: auto; }
    }
  `;
  document.head.appendChild(style);
}

let nextId = 0;
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function createUiForm(surface, surfaceId, hooks) {
  installStyles();
  const { t } = hooks;
  const model = structuredClone(surface.dataModel || {});
  const components = new Map(surface.components.map(c => [c.id, c]));
  const fields = new Map();
  const updates = [];
  const read = prop => readUiBinding(model, prop);
  const uid = 'asst-ui-' + ++nextId;
  let state = 'open';
  let submitter = null;
  let fieldCount = 0;
  let available = false;
  const el = element('div', 'asst-ui asst-ask');
  el.dataset.surfaceId = surfaceId;
  el.dataset.state = state;
  const presenter = surface.presentation === 'ask' ? createPresenter({ pose: 'ask' }) : null;
  const body = element('div', 'asst-ui-body');
  const status = element('div', 'asst-ui-status');
  status.setAttribute('role', 'status');
  const fallback = element('p', 'asst-ui-fallback', surface.fallbackText || t('assistant.ui.fallback', 'Reply in the message box to continue.'));
  const disabled = c => state !== 'open' || !available || !!read(c.disabled);
  const bind = (fn) => { updates.push(fn); fn(); };

  function refresh() {
    for (const update of updates) update();
    for (const field of fields.values()) if (field.touched) field.check();
  }

  function edit(c, value) {
    if (disabled(c)) return;
    writeUiBinding(model, c.value, value);
    status.textContent = '';
    refresh();
  }

  function text(parent, prop, className, markdown = false) {
    if (prop == null) return null;
    const node = element('div', className);
    parent.appendChild(node);
    let previous;
    bind(() => {
      const value = read(prop);
      if (value === previous) return;
      previous = value;
      if (markdown) hooks.markdown(node, String(value ?? ''));
      else node.textContent = value ?? '';
    });
    return node;
  }

  function picker(c, labelId) {
    const group = element('div', 'asst-ui-picker');
    group.setAttribute('role', c.multiple ? 'group' : 'radiogroup');
    group.setAttribute('aria-labelledby', labelId);
    let options;
    let optionKey;
    let rows = [];
    let menu;
    let roving;
    const values = () => {
      const value = read(c.value);
      return c.multiple && Array.isArray(value) ? value : [value];
    };
    function choose(value) {
      const selected = values();
      edit(c, c.multiple ? (selected.includes(value) ? selected.filter(v => v !== value) : [...selected, value]) : value);
    }
    function showMenu() {
      const popover = openMenu(menu, {
        title: c.label, label: c.label, role: 'listbox', filter: options.length > 8,
        filterPlaceholder: t('common.filter', 'Filter'), filterEmptyLabel: t('search.noResults', 'No results'),
        items: options.map(o => ({
          kind: c.multiple ? 'check' : 'radio', id: o.value, label: o.label, desc: o.description,
          disabled: o.disabled, selected: values().includes(o.value), checked: values().includes(o.value),
          restoreFocus: true, onSelect: () => choose(o.value),
        })),
      });
      if (c.multiple) popover?.el.setAttribute('aria-multiselectable', 'true');
    }
    roving = wireOptionGroup(group, {
      options: () => rows.filter(b => !b.disabled),
      onMove: button => { if (!c.multiple) button.click(); },
    });
    group.addEventListener('keydown', event => {
      if (event.ctrlKey || event.metaKey || event.altKey || !/^[1-9]$/.test(event.key)) return;
      const row = rows[Number(event.key) - 1];
      if (row && !row.disabled) { event.preventDefault(); event.stopPropagation(); row.click(); }
    });
    bind(() => {
      const nextOptions = read(c.options);
      const nextKey = JSON.stringify(nextOptions);
      if (optionKey !== nextKey) {
        optionKey = nextKey;
        if (menu && currentMenuAnchor() === menu) closeMenu();
        options = nextOptions;
        group.textContent = '';
        rows = [];
        menu = null;
        if (c.display === 'menu' || (c.display !== 'list' && options.length > 6)) {
          group.setAttribute('role', 'group');
          menu = element('button', 'asst-dd asst-ui-menu');
          menu.type = 'button';
          menu.setAttribute('aria-haspopup', 'listbox');
          menu.setAttribute('aria-expanded', 'false');
          menu.addEventListener('click', showMenu);
          menu.addEventListener('keydown', e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); showMenu(); }
          });
          group.appendChild(menu);
        } else {
          group.setAttribute('role', c.multiple ? 'group' : 'radiogroup');
          rows = options.map((o, index) => {
            const row = askOption({ label: o.label, description: o.description, index, role: c.multiple ? 'checkbox' : 'radio',
              badge: o.recommended ? t('assistant.followups.recommended', 'Recommended') : '' });
            row.addEventListener('click', () => { if (!o.disabled) choose(o.value); });
            group.appendChild(row);
            return row;
          });
        }
      }
      const selected = values();
      if (menu) {
        const labels = selected.filter(Boolean).map(value => options.find(o => o.value === value)?.label || value);
        const summary = labels.join(', ') || t('assistant.ui.choose', 'Choose…');
        menu.textContent = summary + ' ▾';
        menu.setAttribute('aria-label', c.label + ' · ' + summary);
        menu.disabled = disabled(c);
      } else {
        rows.forEach((row, i) => {
          row.disabled = disabled(c) || !!options[i].disabled;
          setOptionChecked(row, selected.includes(options[i].value));
        });
        roving.sync();
      }
    });
    return group;
  }

  function field(c) {
    const wrap = element('div', 'asst-ui-field');
    const id = uid + '-field-' + ++fieldCount;
    const isPicker = c.component === 'ChoicePicker';
    const label = element(isPicker ? 'div' : 'label', 'asst-ui-label', c.label);
    label.id = id + '-label';
    let input;
    if (isPicker) input = picker(c, label.id);
    else {
      input = element(c.multiline ? 'textarea' : 'input', c.component === 'CheckBox' ? 'asst-ui-check' : 'asst-ask-input');
      input.id = id;
      label.htmlFor = id;
      if (c.component === 'CheckBox') {
        input.type = 'checkbox';
        input.tabIndex = 0;
        input.addEventListener('change', () => edit(c, input.checked));
        bind(() => { input.checked = !!read(c.value); });
      } else {
        if (c.multiline) input.rows = c.rows || 3;
        else input.type = c.inputType || 'text';
        input.maxLength = c.maxLength ?? (c.multiline ? 4000 : 500);
        input.placeholder = c.placeholder || '';
        input.addEventListener('input', () => edit(c, input.value));
        bind(() => { const value = read(c.value) ?? ''; if (input.value !== value) input.value = value; });
      }
      bind(() => { input.disabled = disabled(c); });
    }
    if (c.component === 'CheckBox') {
      label.classList.add('asst-ui-check-label');
      label.textContent = '';
      label.append(input, element('span', '', c.label));
      wrap.appendChild(label);
    } else wrap.append(label, input);
    if (isPicker && c.allowOther) {
      const other = element('input', 'asst-ask-input');
      other.type = 'text';
      other.maxLength = 500;
      other.placeholder = t('assistant.ui.other', 'Another value');
      other.setAttribute('aria-label', c.label + ' · ' + other.placeholder);
      function choices() { return read(c.options).map(o => o.value); }
      bind(() => {
        const value = read(c.value);
        const selected = Array.isArray(value) ? value : [value];
        const custom = selected.find(v => v && !choices().includes(v)) || '';
        if (document.activeElement !== other) other.value = custom;
        other.disabled = disabled(c);
      });
      other.addEventListener('input', () => {
        const value = other.value;
        if (!c.multiple) { edit(c, value); return; }
        const known = read(c.value).filter(v => choices().includes(v));
        edit(c, [...new Set(value ? [...known, value] : known)]);
      });
      wrap.appendChild(other);
    }
    const helper = text(wrap, c.helperText ?? c.description, 'asst-ui-help');
    if (helper) helper.id = id + '-help';
    const error = element('div', 'asst-ui-error');
    error.id = id + '-error';
    error.hidden = true;
    wrap.appendChild(error);
    function check() {
      const message = read(c.disabled) ? null : checkUiField(c, model);
      if (message === 'Check this field.') error.textContent = t('assistant.ui.fieldError', message);
      else if (message === 'Invalid field value.') error.textContent = t('assistant.ui.valueError', 'Enter a valid value.');
      else error.textContent = message || '';
      error.hidden = !message;
      input.setAttribute('aria-invalid', String(!!message));
      const described = [helper?.id, message && error.id].filter(Boolean).join(' ');
      if (described) input.setAttribute('aria-describedby', described);
      else input.removeAttribute('aria-describedby');
      return !message;
    }
    const info = { touched: false, check, focus: () => (isPicker ? input.querySelector('button:not([disabled])') : input)?.focus() };
    if (helper) input.setAttribute('aria-describedby', helper.id);
    wrap.addEventListener('focusout', e => {
      if (state !== 'open' || wrap.contains(e.relatedTarget)) return;
      info.touched = true;
      check();
    });
    fields.set(c.id, info);
    return wrap;
  }

  function send(c, button) {
    if (disabled(c)) return;
    if (c.validate ?? (c.variant === 'primary')) {
      let first;
      for (const info of fields.values()) {
        info.touched = true;
        if (!info.check()) first ||= info;
      }
      if (first) { first.focus(); return; }
    }
    const request = buildUiAction(surface, c.id, model);
    if (!request.ok) {
      const invalid = fields.get(request.fieldId);
      if (invalid) { invalid.touched = true; invalid.check(); invalid.focus(); }
      status.textContent = request.error?.message || t('assistant.ui.invalid', 'Check the form and try again.');
      return;
    }
    submitter = document.activeElement === button ? button : null;
    state = el.dataset.state = 'sending';
    el.setAttribute('aria-busy', 'true');
    status.textContent = t('assistant.ui.sending', 'Sending…');
    refresh();
    if (hooks.onSubmit(handle, request) === false) handle.retry();
  }

  function draw(id) {
    const c = components.get(id);
    let node;
    switch (c.component) {
      case 'Card':
      case 'Column':
      case 'Row': {
        node = element('div', 'asst-ui-' + c.component.toLowerCase());
        if (c.component === 'Card') {
          node.setAttribute('role', 'group');
          const title = text(node, c.title, 'asst-ui-title');
          if (title) { title.id = uid + '-' + id + '-title'; node.setAttribute('aria-labelledby', title.id); }
          text(node, c.subtitle, 'asst-ui-help');
          if (c.tone) node.dataset.tone = c.tone;
        }
        if (c.gap) node.dataset.gap = c.gap;
        if (c.align) node.dataset.align = c.align;
        if (c.justify) node.dataset.justify = c.justify;
        if (c.wrap === false) node.dataset.wrap = 'false';
        for (const child of c.children) node.appendChild(draw(child));
        break;
      }
      case 'Text':
        node = element('div');
        text(node, c.text, c.markdown ? 'asst-md' : 'asst-ui-text', c.markdown);
        node.dataset.variant = c.variant || 'body';
        if (c.variant === 'title') { node.setAttribute('role', 'heading'); node.setAttribute('aria-level', '4'); }
        break;
      case 'Divider':
        if (c.label) {
          node = element('div', 'asst-ui-divider asst-ui-help', c.label);
          node.setAttribute('role', 'separator');
          node.setAttribute('aria-label', c.label);
        } else {
          node = element('hr', 'asst-ui-divider');
          node.setAttribute('aria-hidden', 'true');
        }
        break;
      case 'Button':
        node = element('button', 'asst-btn asst-btn-' + (c.variant || 'secondary'));
        node.type = 'button';
        bind(() => { node.textContent = read(c.label); node.disabled = disabled(c); });
        node.addEventListener('click', () => send(c, node));
        break;
      case 'TextField':
      case 'ChoicePicker':
      case 'CheckBox':
        node = field(c);
        break;
      default: throw new Error('Unsupported form control');
    }
    node.dataset.componentId = id;
    return node;
  }

  function fold(next, label) {
    const focused = el.contains(document.activeElement) || (submitter && document.activeElement === document.body);
    submitter = null;
    if (currentMenuAnchor() && el.contains(currentMenuAnchor())) closeMenu();
    state = el.dataset.state = next;
    el.setAttribute('aria-busy', 'false');
    fallback.hidden = body.hidden = true;
    status.textContent = label;
    presenter?.settle(next === 'answered' ? 'success' : 'idle');
    handle.onChange?.();
    if (focused) hooks.onFocusComposer?.();
  }

  // Receipts use the accepted context, including when the journal is replayed
  // in another host. Only show values the button actually submitted.
  function receiptValues(button, context) {
    if (!context || typeof context !== 'object') return;
    const declared = Object.entries(button.action.context || {});
    const list = element('dl');
    for (const id of fields.keys()) {
      const c = components.get(id);
      const key = declared.find(([, v]) => v?.['@path'] === c.value['@path'])?.[0];
      if (!surface.sendDataModel && (!key || !Object.hasOwn(context, key))) continue;
      const value = surface.sendDataModel ? readUiBinding(context, c.value) : context[key];
      if (value == null || value === '' || (Array.isArray(value) && !value.length)) continue;
      const options = c.component === 'ChoicePicker' ? readUiBinding(surface.dataModel, c.options) : [];
      const submitted = Array.isArray(value) ? value : [value];
      if (submitted.length > 50 || !submitted.every(v => typeof v === 'string' || typeof v === 'boolean')) continue;
      const answer = submitted.map(v => {
        if (v === true) return t('common.yes', 'Yes');
        if (v === false) return t('common.no', 'No');
        return options.find(o => o.value === v)?.label ?? String(v);
      }).join(', ');
      list.append(element('dt', '', c.label), element('dd', '', answer));
    }
    if (!list.children.length) return;
    const details = element('details', 'asst-ui-values');
    details.append(element('summary', '', t('assistant.ui.submitted', 'Submitted values')), list);
    el.appendChild(details);
  }

  const handle = {
    el, surfaceId, presenter,
    isOpen: () => available && (state === 'open' || state === 'sending'),
    get state() { return state; },
    setAvailable(value) {
      available = value === true;
      if (state === 'answered' || state === 'stale') return;
      // Keep a disconnected draft on screen. The next click waits for negotiation.
      if (value !== null || body.hidden) { body.hidden = !available; fallback.hidden = available; }
      refresh();
      handle.onChange?.();
    },
    retry(reason) {
      if (state !== 'sending') return;
      state = el.dataset.state = 'open';
      el.setAttribute('aria-busy', 'false');
      status.textContent = reason || t('assistant.ui.retry', 'Send again when the Assistant is ready.');
      refresh();
      if (submitter && document.activeElement === document.body && !submitter.disabled) submitter.focus();
      submitter = null;
    },
    answer(action) {
      if (state === 'answered') return false;
      const button = components.get(action.sourceComponentId);
      if (!button?.action || button.action.name !== action.actionName) return false;
      fold('answered', [action.displayText || read(button.label), t('assistant.followups.sent', 'Sent')].join(' · '));
      receiptValues(button, action.context);
      return true;
    },
    stale() { if (state !== 'answered' && state !== 'stale') fold('stale', t('assistant.ui.expired', 'This form has expired.')); },
    destroy() { if (currentMenuAnchor() && el.contains(currentMenuAnchor())) closeMenu(); presenter?.destroy(); },
  };
  if (presenter) body.appendChild(presenter.el);
  body.appendChild(draw(surface.rootId || 'root'));
  body.hidden = true;
  el.append(body, fallback, status);
  wireCardKeys(el, { onComposer: hooks.onFocusComposer });
  return handle;
}
