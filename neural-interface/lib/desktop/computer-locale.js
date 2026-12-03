import { sayMachine } from './machine-word.js';

// These entries name the computer running SynaBun. Other entries describe
// macOS features such as the Dock, even when the server runs on Windows.
const keys = [
  'settings.redesign.section.ai_connections.executable_paths.purpose',
  'settings.redesign.section.messages.data_privacy.purpose',
  'skillsStudio.test.codex.warning', 'skillsStudio.test.head.safetyCodex',
  'settings.redesign.whatsapp.letTheAssistantControlThisMac',
  'assistant.empty.lead', 'assistant.empty.suggestComputer', 'assistant.empty.templateComputer',
  'assistant.slash.computer', 'assistant.control.computer', 'assistant.routes.computerNote',
  'assistant.routes.classes.computer.desc', 'assistant.computer.tipOff', 'assistant.computer.remote.setup',
  'tour.beats.tools.line', 'tour.ink.mac', 'tour.tips.computer',
];

export function computerLocale(messages, machine) {
  for (const path of keys) {
    const parts = path.split('.');
    const key = parts.pop();
    const parent = parts.reduce((obj, field) => obj?.[field], messages);
    if (typeof parent?.[key] === 'string') parent[key] = sayMachine(parent[key], machine);
  }
  return messages;
}
