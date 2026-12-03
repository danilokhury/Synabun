// Honor the app's saved language choice. In system mode the phone bridge uses the server's locale.
import { createRequire } from 'node:module';
import { routeChangeSideText, routeChangeView } from '../../public/shared/assistant/asst-control.js';

const require = createRequire(import.meta.url);
function messages(locale) {
  const language = !locale || locale === 'system' ? Intl.DateTimeFormat().resolvedOptions().locale : locale;
  return require(/^pt\b/i.test(language) ? '../../i18n/pt-BR.json' : '../../i18n/en.json').assistant;
}

const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, name) => values[name]);
const line = (value) => String(value ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();

export function renderRouteChange(request, locale) {
  const { routeChange: words, routes } = messages(locale);
  const view = routeChangeView(request);
  const task = routes.classes[view.taskClass]?.label || view.taskClassLabel;
  const account = (name) => fill(words.account, { name });
  // Two aliases or accounts can share a display name. Show the saved identifiers in that case too.
  const named = (label, id) => label && id && label !== id ? `${label} (${id})` : label;
  const side = (value, raw) => line(routeChangeSideText(value && {
    ...value, label: named(value.label, value.model), accountLabel: named(value.accountLabel, raw?.accountId),
  }, { ...words, account }));
  const usage = view.usage;
  const usageParts = [words.phone.unknown];
  if (usage) {
    usageParts[0] = usage.limited ? words.usageNone : fill(words.usageLeft, { percent: usage.remainingPercent });
    if (usage.accountLabel) usageParts.push(account(line(usage.accountLabel)));
    if (usage.resetsAt) usageParts.push(fill(words.resets, { time: line(usage.resetsAt) }));
  }
  return [
    fill(words.lead, { task }),
    `${words.current}: ${side(view.current, request.current)}${view.current?.disabled ? ` · ${words.switchedOff}` : ''}`,
    `${words.proposed}: ${side(view.proposed, request.proposed)}`,
    `${words.reason}: ${line(view.reason)}`,
    `${words.usage}: ${usageParts.join(' · ')}`,
    fill(words.phone.reply, { id: view.proposalId }),
  ].join('\n');
}

// A native reply binds by the transport's outgoing message ID. An unquoted answer must
// carry the complete immutable proposal ID. Never take a decision from the quoted body.
export function parseRouteChangeReply(text) {
  const match = /^(approve|not now|aprovar|agora não)(?: (rchg-[a-z0-9]+))?$/iu.exec(String(text ?? '').trim());
  return match ? { decision: /^(approve|aprovar)$/i.test(match[1]) ? 'approve' : 'later', id: match[2]?.toLowerCase() || null } : null;
}

export function routeChangeNotice(key, locale, request = {}) {
  const { routeChange, routes } = messages(locale);
  return fill(routeChange.phone[key], { task: routes.classes[request.taskClass]?.label || request.taskClassLabel });
}

export function whatsappModelSwitchLine(switched, reason, locale) {
  const { models } = messages(locale);
  const parts = [];
  for (const [key, template] of [['off', models.assistantOff], ['on', models.assistantOn]]) {
    const ids = switched.flatMap((row) => row[key].map((id) => `${row.provider}/${id}`));
    if (ids.length) parts.push(fill(template, { models: ids.join(', ') }));
  }
  return fill(models.whatsappSwitch, { changes: parts.join('. '), reason: reason ? ` (${line(reason)})` : '' });
}
