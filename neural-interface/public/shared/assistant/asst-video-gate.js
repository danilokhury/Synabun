import { gateTranslator, videoGateDecision, videoGateDraft, videoGateView } from './asst-video-gate-view.js';

function add(parent, tag, text, className) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  parent.append(element);
  return element;
}

function loadStyles() {
  if (document.getElementById('asst-video-gate-styles')) return;
  const link = add(document.head, 'link');
  link.id = 'asst-video-gate-styles';
  link.rel = 'stylesheet';
  link.href = new URL('./asst-video-gate.css', import.meta.url).href;
}

async function gateRequest(path, options) {
  const response = await fetch(path, { credentials: 'same-origin', ...options });
  const data = await response.json();
  if (!response.ok) throw Object.assign(Error(data.error || 'HTTP ' + response.status), { code: data.code });
  return data;
}

function button(parent, text, className, click) {
  const element = add(parent, 'button', text, className);
  element.type = 'button';
  element.addEventListener('click', click);
  return element;
}

export function renderVideoGate({ entry, body, status, payload, hooks }) {
  const card = entry.el;
  const t = gateTranslator(hooks.t);
  let view = videoGateView(payload, t);
  if (!view) return null;
  loadStyles();
  let busy = false;
  let stale = false;
  function report(text) {
    status.textContent = text;
    status.hidden = !text;
  }
  function draw(previous) {
    body.replaceChildren();
    const draft = videoGateDraft(view, previous);
    add(body, 'div', view.question, 'asst-control-message');
    if (view.gate === 'cut' && view.proxy) {
      const video = add(body, 'video');
      video.setAttribute('aria-label', t('proxy'));
      video.controls = true;
      video.preload = 'metadata';
      video.addEventListener('error', () => {
        if (entry.resolved || !body.contains(video)) return;
        video.hidden = true;
        view = { ...view, canApprove: false };
        report(t('noProxy'));
        sync();
      });
      video.src = view.proxy;
    } else if (view.sheet && view.gate !== 'cut') {
      const sheet = add(body, 'img');
      sheet.alt = t('sheet');
      sheet.addEventListener('error', () => {
        if (!body.contains(sheet)) return;
        sheet.alt = t('noSheet');
      });
      sheet.src = view.sheet;
    } else if (view.gate !== 'storyboard') {
      add(body, 'div', t(view.gate === 'cut' ? 'noProxy' : 'noSheet'), 'asst-control-desc');
    }
    for (const [title, lines] of view.sections) {
      const section = add(body, 'section');
      add(section, 'strong', title);
      for (const line of lines) add(section, 'div', line);
    }
    if (view.gate === 'storyboard') {
      const group = add(body, 'fieldset');
      add(group, 'legend', t('mode'));
      for (const mode of view.modes) {
        const label = add(group, 'label');
        const radio = add(label, 'input');
        radio.type = 'radio';
        radio.name = 'video-mode-' + card.dataset.requestId;
        radio.checked = mode === (draft.mode ?? view.mode);
        radio.addEventListener('change', () => { draft.mode = mode; });
        label.append(t(mode));
      }
      const limits = add(body, 'details');
      add(limits, 'summary', t('reviseBudget'));
      for (const key of ['maxWindows', 'maxCredits']) {
        const label = add(limits, 'label', t(key));
        const input = add(label, 'input', null, 'asst-control-custom');
        input.type = 'number';
        input.min = '0';
        input.step = '1';
        input.value = draft.budget[key] ?? view.budget[key] ?? '';
        input.addEventListener('input', () => {
          draft.budget[key] = input.validity.badInput || input.value !== '' ? input.valueAsNumber : '';
          sync();
        });
      }
    }
    const choices = new Map(view.rows.map(r => [r.id, r]));
    for (const noteRow of view.noteRows) {
      const { id, title } = noteRow;
      const row = choices.get(id);
      const group = add(body, 'fieldset');
      add(group, 'legend', title);
      for (const line of noteRow.lines ?? []) add(group, 'div', line);
      if (row && view.gate !== 'cut') {
        const grid = add(group, 'div', null, 'asst-video-options');
        for (const c of row.candidates) {
          const option = button(grid, null, 'asst-video-option', () => {
            draft.answers[id] = c.id;
            for (const b of grid.children) b.setAttribute('aria-pressed', String(b === option));
            sync();
          });
          option.setAttribute('aria-pressed', String(c.id === (draft.answers[id] ?? row.selected)));
          if (c.image) {
            const img = add(option, 'img');
            img.alt = c.alt;
            img.loading = 'lazy';
            img.src = c.image;
          }
          add(option, 'span', c.label);
          if (row.pick === c.id) {
            add(option, 'strong', t('modelPick'));
            if (row.reason) add(option, 'small', row.reason);
          }
          for (const segment of c.segments) add(option, 'small', segment);
        }
      }
      if (view.gate === 'cut' && row?.reason) add(group, 'div', t('modelPick') + ' · ' + row.reason);
      const noteLabel = add(group, 'label', t('note', { row: title }), 'asst-video-note');
      const note = add(noteLabel, 'textarea', null, 'asst-control-custom');
      note.rows = 1;
      note.value = draft.notes[id] ?? view.notes[id] ?? '';
      note.addEventListener('input', () => { draft.notes[id] = note.value; });
      const label = add(group, 'label');
      const repeat = add(label, 'input');
      repeat.type = 'checkbox';
      repeat.checked = draft.repeat.includes(id);
      repeat.addEventListener('change', () => {
        draft.repeat = repeat.checked ? [...draft.repeat, id] : draft.repeat.filter(key => key !== id);
        sync();
      });
      label.append(t('repeat', { row: title }));
    }
    if (view.warning) add(body, 'div', view.warning, 'asst-control-message');
    const actions = add(body, 'div', null, 'asst-control-actions');
    const approve = button(actions, t('approve'), 'asst-btn asst-btn-primary', () => submit('approved'));
    const again = button(actions, t('anotherRound'), 'asst-btn asst-btn-secondary', () => submit('another-round'));
    const refresh = button(actions, t('refresh'), 'asst-btn asst-btn-secondary', reload);
    function sync() {
      const disabled = entry.resolved || busy || stale;
      for (const field of body.querySelectorAll('button,input,textarea')) field.disabled = disabled;
      const nextRound = videoGateDecision(view, draft, 'another-round');
      approve.disabled = disabled || !videoGateDecision(view, draft, 'approved');
      again.disabled = disabled || !nextRound;
      again.textContent = [t('anotherRound'), nextRound?.rows.join(', ')].filter(Boolean).join(' · ');
      refresh.hidden = !stale;
      refresh.disabled = busy || entry.resolved;
    }
    async function reload() {
      if (busy || entry.resolved) return;
      busy = true;
      sync();
      try {
        const fresh = videoGateView(await gateRequest(view.path), t);
        if (entry.resolved) return;
        if (!fresh || fresh.path !== view.path) throw Error(t('stale'));
        const sameRound = fresh.openedAt === view.openedAt;
        view = fresh;
        stale = false;
        busy = false;
        report('');
        draw(sameRound ? draft : undefined);
      } catch (error) {
        if (!entry.resolved) report(t('refreshFailed', { reason: error.message }));
      } finally {
        busy = false;
        if (!entry.resolved && stale) sync();
      }
    }
    async function submit(state) {
      const decision = videoGateDecision(view, draft, state);
      if (!decision || busy || entry.resolved || stale) return;
      const hadFocus = card.contains(document.activeElement);
      busy = true;
      sync();
      report(t('saving'));
      try {
        const result = await gateRequest(view.path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(decision),
        });
        entry.lock(result.state === 'approved' ? t('approved') : [t('requested'), decision.rows?.join(', ')].filter(Boolean).join(' · '));
        if (hadFocus && (document.activeElement === document.body || card.contains(document.activeElement))) hooks.focusComposer?.();
      } catch (error) {
        stale = ['revision_conflict', 'GATE_DECIDED'].includes(error.code);
        if (!entry.resolved) report(stale ? t('stale') : t('failed', { reason: error.message }));
      } finally {
        busy = false;
        if (!entry.resolved) sync();
      }
    }
    if (!entry.resolved && view.state !== 'open') entry.lock(t(view.state === 'approved' ? 'approved' : 'requested'));
    else sync();
  }
  draw();
}
