// ═══════════════════════════════════════════
// SynaBun — Assistant chat summary: the chat's journal as messages
// ═══════════════════════════════════════════
//
// <data>/assistant/<chat>/transcript.jsonl holds one JSON event per line and is only ever appended to, so a line
// number is a message's id for good (`m42`), also in chats from before the summary existed. This module reads it into
// rows: who said what, which tools were called, how much of the provider's context it was. What a tool printed is
// counted and never kept: it is not the owner's word, and it must not reach the summary (docs/assistant-chat-summary.md).

import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { assistantMessageText, uiActionText } from './assistant-continuity.js';
import { formatMailbox } from './assistant-persona.js';
import { stripFollowups } from '../public/shared/assistant/asst-followups.js';
import { stripUiBlocks } from '../public/shared/assistant/asst-ui-catalog.js';

export const CHARS_PER_TOKEN = 3.5;
// An image is not its base64: about what Claude and OpenAI count for a full-size one.
const IMAGE_CHARS = 5000;
const STEER_RE = /^\[SynaBun Steer\][^\n]*\n/;
const TOOL_INPUT_KEYS = ['command', 'file_path', 'filePath', 'path', 'notebook_path', 'pattern', 'query', 'url', 'description', 'summary', 'title', 'task', 'prompt'];
const FILE_TOOL_RE = /^(?:edit|write|multiedit|notebookedit|apply_patch|patch|create_file|write_to_file|replace_file_content|multi_replace_file_content|write_file|edit_file)$/i;

const clip = (text, max) => { const value = String(text ?? ''); return value.length <= max ? value : `${value.slice(0, max - 1)}…`; };
const oneLine = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

function contentChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let chars = 0;
  for (const block of content) {
    if (block?.type === 'image') chars += IMAGE_CHARS;
    else if (typeof block?.text === 'string') chars += block.text.length;
    else if (block?.type === 'tool_result') chars += contentChars(block.content);
    else if (block?.type === 'tool_use') chars += JSON.stringify(block.input ?? {}).length + 40;
  }
  return chars;
}

function toolFiles(name, input) {
  const files = new Set();
  if (Array.isArray(input?.changes)) for (const change of input.changes) if (change?.path) files.add(String(change.path));
  if (FILE_TOOL_RE.test(String(name).split('__').at(-1))) {
    for (const key of ['file_path', 'filePath', 'path', 'notebook_path', 'TargetFile', 'target_file']) if (typeof input?.[key] === 'string' && input[key]) files.add(input[key]);
  }
  return [...files];
}

function toolRow(block) {
  const input = block.input && typeof block.input === 'object' ? block.input : {};
  const files = toolFiles(block.name, input);
  const key = TOOL_INPUT_KEYS.find((name) => typeof input[name] === 'string' && input[name]);
  return { id: String(block.id || ''), name: String(block.name || 'tool'), input: clip(oneLine(key ? input[key] : files.join(', ')), 160), files };
}

/**
 * One journal line as a row, or null when it is nothing of the conversation.
 *   role   'owner' (the owner's own typed words) · 'user' (a prompt somebody else wrote: the API, forwarded text, the
 *          automation browser) · 'card' (an option picked on a card: the model's wording) · 'assistant' · 'worker'
 *          (mailbox events) · 'note' (SynaBun's own lines) · 'result' (a tool's answer: only its size and outcome)
 *   rule   only an 'owner' row may become a rule
 *   typed  the part of an owner's row they typed themselves, when it is not all of it; else null
 *   chars  what it takes in the provider's own history
 */
export function journalRow(entry, n) {
  const packet = entry?.packet;
  const event = packet?.event;
  const base = { n, at: entry?.at || null, role: 'note', rule: false, typed: null, text: '', images: 0, imageFiles: [], tools: [], results: [], files: [], chars: 0 };
  if (packet?.type === 'steered') {
    // The brain's own steer is the next prompt; a run's is part of the conversation.
    return packet.target === 'run' && packet.text ? { ...base, text: `The user steered run ${packet.runId}${packet.title ? ` ("${packet.title}")` : ''}: ${packet.text}` } : null;
  }
  if (!event || event.parent_tool_use_id) return null;
  switch (event.type) {
    case 'synabun.user_prompt': {
      const text = String(event.text || '').replace(STEER_RE, '');
      // A prompt from before `author` was typed in the panel when it names no origin.
      const own = event.author ? event.author === 'owner' : !event.origin || event.origin === 'ui';
      // What the panel says the owner typed, when the prompt holds more (a long paste, an attached text).
      const typed = own && typeof event.typed === 'string' ? event.typed : null;
      return { ...base, role: own ? 'owner' : 'user', rule: own && typed !== '', typed, text, origin: event.origin || 'ui', images: Number(event.images) || 0,
        imageFiles: Array.isArray(event.imageFiles) ? event.imageFiles.map(String) : [], chars: text.length + (Number(event.images) || 0) * IMAGE_CHARS };
    }
    case 'synabun.ui_action': {
      const typed = (event.author || 'owner') === 'owner' && !event.declaredId && typeof event.context?.text === 'string' && event.context.text.trim() ? event.context.text : null;
      const text = typed || String(uiActionText(event) || '');
      return { ...base, role: typed ? 'owner' : 'card', rule: !!typed, text, chars: text.length };
    }
    case 'assistant': {
      const calls = (Array.isArray(event.message?.content) ? event.message.content : []).filter((block) => block?.type === 'tool_use');
      // Claude Code hands a plan over in a tool call: it is what the owner approves, so it counts as said.
      const plans = calls.filter((block) => block.name === 'ExitPlanMode' && typeof block.input?.plan === 'string').map((block) => `Plan:\n${block.input.plan.trim()}`);
      const text = [stripUiBlocks(stripFollowups(assistantMessageText(event.message))).trim(), ...plans].filter(Boolean).join('\n\n');
      const tools = calls.map(toolRow);
      if (!text && !tools.length) return null;
      return { ...base, role: 'assistant', text, tools, files: tools.flatMap((tool) => tool.files), chars: contentChars(event.message?.content) };
    }
    case 'user': {
      const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
      const results = blocks.filter((block) => block?.type === 'tool_result').map((block) => ({ id: String(block.tool_use_id || ''), error: block.is_error === true }));
      return results.length ? { ...base, role: 'result', results, chars: contentChars(blocks) } : null;
    }
    case 'synabun.mailbox': {
      const events = (Array.isArray(event.items) ? event.items : []).map((item) => ({ id: item?.eventId ? String(item.eventId) : null, text: formatMailbox([item]).split('\n').slice(1).join('\n').replace(/^1\. /, '') }));
      if (!events.length) return null;
      const text = events.map((item) => item.text).join('\n');
      const files = event.items.flatMap((item) => (Array.isArray(item?.files) ? item.files : [])).map((file) => (typeof file === 'string' ? file : file?.path)).filter(Boolean).map(String);
      return { ...base, role: 'worker', text, events, files, chars: text.length };
    }
    case 'synabun.clarify': {
      const decisions = Array.isArray(event.brief?.decisions) ? event.brief.decisions : [];
      if (event.phase === 'card' || !decisions.length) return null;
      const text = `The user answered a question card: ${decisions.map((d) => `${d.header || d.question}: ${(d.answers || []).join('; ')}`).join(' · ')}`;
      return { ...base, role: 'card', text, chars: text.length };
    }
    case 'synabun.continuation':
      return event.text ? { ...base, text: String(event.text), chars: String(event.text).length } : null;
    default: return null;
  }
}

/** What the rows after line `from` took in the provider's history, in tokens (estimated from their characters). */
export function historyTokens(rows, { from = 0 } = {}) {
  let chars = 0;
  for (const row of rows) if (row.n > from) chars += row.chars;
  return Math.round(chars / CHARS_PER_TOKEN);
}

/** The characters of dialogue (what people and the assistant said) after line `from`. */
export function dialogueChars(rows, { from = 0 } = {}) {
  let chars = 0;
  for (const row of rows) if (row.n > from) chars += row.text.length;
  return chars;
}

/**
 * Reads one journal and keeps its rows: a refresh reads only what was appended since the last one, off the reply
 * path, and yields between pieces, so a long chat never holds the server's thread.
 * refresh() → { rows, lines, hashOf(n) } (`rows` is the reader's own list: never change it).
 */
export function createJournalReader(path, { chunkBytes = 256 * 1024 } = {}) {
  let offset = 0;
  let lines = 0;
  let rest = Buffer.alloc(0);
  let rows = [];
  let hashes = [];
  let ino = null;
  let queue = Promise.resolve();
  const reset = () => { offset = 0; lines = 0; rest = Buffer.alloc(0); rows = []; hashes = []; };
  function take(buffer) {
    let start = 0;
    for (let end = buffer.indexOf(10, start); end >= 0; end = buffer.indexOf(10, start)) {
      const line = buffer.subarray(start, end);
      start = end + 1;
      if (!line.length) continue;
      lines += 1;
      hashes.push(createHash('sha1').update(line).digest('hex').slice(0, 12));
      try { const row = journalRow(JSON.parse(line.toString('utf8')), lines); if (row) rows.push(row); } catch { /* a damaged line keeps its number */ }
    }
    return buffer.subarray(start);
  }
  async function read() {
    let info;
    try { info = await stat(path); } catch (error) { if (error?.code !== 'ENOENT') throw error; reset(); return view(); }
    if (info.size < offset + rest.length || (ino !== null && info.ino !== ino)) reset();
    ino = info.ino;
    if (info.size > offset + rest.length) {
      const file = await open(path, 'r');
      try {
        while (true) {
          const buffer = Buffer.allocUnsafe(chunkBytes);
          const { bytesRead } = await file.read(buffer, 0, chunkBytes, offset + rest.length);
          if (!bytesRead) break;
          const data = Buffer.concat([rest, buffer.subarray(0, bytesRead)]);
          const left = take(data);
          offset += data.length - left.length;
          rest = Buffer.from(left);
          await new Promise(setImmediate);
        }
      } finally { await file.close(); }
    }
    return view();
  }
  const view = () => { const known = hashes; return { rows, lines, hashOf: (n) => known[n - 1] || null }; };
  return {
    refresh() { const next = queue.then(read, read); queue = next.catch(() => {}); return next; },
  };
}
