import { buildControlResponse, normalizeControlRequest, CONTROL_KINDS, decisionName } from '../../assistant/asst-control.js';
import { buildSynaBunChoiceContent } from '../../cdx/cdx-protocol.js';
import { attr, html } from '../../skills/studio/sx-dom.js';

// Only offer a one-request decision for a provider that supports it and a
// resource we can describe in full. Rich or persistent grants use the worker card.
export function permissionChoice(worker, pending) {
  if (pending?.kind !== 'permission') return null;
  const provider = pending.protocol?.provider || worker.provider;
  const method = pending.protocol?.method;
  const input = pending.input;
  if (!input || !['claude-code', 'codex', 'opencode'].includes(provider)) return null;
  const request = { ...pending, method };
  const normalized = normalizeControlRequest({ requestId:pending.requestId, provider, request });
  if (normalized?.kind !== CONTROL_KINDS.PERMISSION || normalized.provider !== provider) return null;
  if (provider === 'codex') {
    const choices = normalized.decisions?.map(decisionName) || [];
    if (method !== 'item/commandExecution/requestApproval' || !choices.includes('accept') || !choices.includes('decline')) return null;
  } else if (pending.toolName !== 'Bash' && pending.toolName !== 'bash') return null;
  if (typeof input.command !== 'string' || !input.command.trim()) return null;
  return {
    lines: [provider, input.cwd || worker.cwd || worker.project, input.description || input.reason, input.command].filter(s => typeof s === 'string' && s),
    allow: buildControlResponse(normalized, { behavior:'allow', always:false }),
    deny: buildControlResponse(normalized, { behavior:'deny' }),
  };
}

// ACP and Codex both use MCP form elicitation. The Assistant's form normalizer
// handles schema values, typed answers and the companion field for a custom choice.
export function newAnswer({ runId, provider, pending }) {
  const acpForm = pending.protocol?.method === 'elicitation/create';
  const method = acpForm ? 'mcpServer/elicitation/request' : pending.protocol?.method;
  const control = normalizeControlRequest({
    requestId: pending.requestId, provider: acpForm ? 'codex' : pending.protocol?.provider || provider,
    request: { ...pending, method },
  });
  if (control?.synabunChoice) {
    control.questions.forEach((q, i) => { q.multiple = control.synabunChoice.questions[i].multiSelect; });
  }
  return { runId, requestId: pending.requestId, control, fields: (control?.questions || []).map(() => ({ picks: [], text: '' })), busy: false, problem: '' };
}

function customAllowed(q, raw) {
  if (!q.options.length || q.otherField) return true;
  if (q.type) return false;
  return raw?.custom !== false && raw?.isOther !== false;
}

export function answerHTML(draft, say, offline) {
  const { control, fields, requestId } = draft;
  if (!fields.length || draft.problem === 'answerUnsupported') return html`<p role="status">${say('answerUnsupported')}</p>`;
  const disabled = offline || draft.busy;
  return html`<form class="ax-work-answer" data-request="${requestId}">
    ${control.message ? html`<p>${control.message}</p>` : ''}
    ${control.questions.map((q, i) => {
      const id = `ax-work-${requestId}-${i}`;
      const raw = control.rawQuestions?.[i];
      const field = fields[i];
      return html`<fieldset class="sx-field"${attr('disabled', disabled)}>
        <legend class="sx-field-label">${q.text || q.header || say('freeText')}</legend>
        ${q.options.map((o, j) => {
          if (q.otherField && o.value === q.otherValue) return '';
          const label = q.type === 'boolean' && typeof o.value === 'boolean' ? say(o.value ? 'yes' : 'no') : o.label;
          return html`<label class="ax-work-option"><input type="${q.multiple ? 'checkbox' : 'radio'}" id="${id}-${j}" name="${id}" data-q="${i}" data-option="${j}"${attr('checked', field.picks.includes(j))}>
            <span>${label}${o.description ? html`<small>${o.description}</small>` : ''}</span></label>`;
        })}
        ${customAllowed(q, raw) ? html`<label class="ax-work-custom">${say(q.options.length ? 'custom' : 'freeText')}
          <input class="sx-input" id="${id}-text" type="${raw?.isSecret ? 'password' : ['integer', 'number'].includes(q.type) ? 'number' : 'text'}"${attr('step', q.type === 'number' ? 'any' : false)} data-q="${i}" value="${field.text}" autocomplete="off"></label>` : ''}
      </fieldset>`;
    })}
    ${draft.problem ? html`<p role="status">${say(draft.problem)}</p>` : ''}
    <button class="sx-btn sx-btn--primary" id="ax-work-send-${requestId}" type="submit"${attr('disabled', disabled)}>${say('submit')}</button>
  </form>`;
}

export function editAnswer(draft, input) {
  if (!draft || draft.busy || input.dataset.q === undefined) return;
  const i = Number(input.dataset.q);
  const q = draft.control.questions[i];
  const f = draft.fields[i];
  if (!f || !q) return;
  if (input.dataset.option !== undefined) {
    const pick = Number(input.dataset.option);
    f.picks = (q.multiple ? f.picks : []).filter(j => j !== pick);
    if (input.checked) f.picks.push(pick);
    if (!q.multiple) {
      f.text = '';
      const custom = input.closest('fieldset')?.querySelector('.sx-input');
      if (custom) custom.value = '';
    }
  } else {
    f.text = input.value;
    if (!q.multiple && f.text) {
      f.picks = [];
      for (const el of input.closest('fieldset')?.querySelectorAll('[data-option]') || []) el.checked = false;
    }
  }
}

export function answerBody(draft) {
  const answers = draft.fields.map((f, i) => [...f.picks.map(j => draft.control.questions[i].options[j].label), f.text.trim()].filter(Boolean));
  if (!answers.length || answers.some((list, i) => !list.length && draft.control.questions[i].required !== false)) return null;
  if (draft.control.synabunChoice) {
    const questions = draft.control.synabunChoice.questions;
    const choices = Object.fromEntries(questions.map((q, i) => [q.id, { answers: answers[i] }]));
    return { behavior: 'allow', result: { action: 'accept', content: buildSynaBunChoiceContent(questions, choices) } };
  }
  return buildControlResponse(draft.control, { behavior: 'allow', answers });
}
