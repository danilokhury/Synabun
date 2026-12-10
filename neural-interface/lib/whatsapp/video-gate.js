// Video Studio owns the decisions. The phone may answer only a picture delivered to its active session.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import sharp from 'sharp';
import { openConfinedStream, readConfinedFile } from '../confined-fs.js';
import { parseGateAnswer, videoGateEvents } from '../video-studio/gates.js';
import { renderText } from '../video-studio/media/text.js';
import { mediaTools } from '../video-studio/media/tools.js';
import { LIMITS } from './protocol.js';

const CLOSED = 'That gate is no longer open on this phone. Use /cards to see what is waiting.';
const clean = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
const shorten = (s, limit) => s.length <= limit ? s : s.slice(0, limit - 1) + '…';
const rowIds = g => [
  ...g.rows.map(r => r.id),
  ...(g.storyboard?.scenes ?? []).map(s => s.id),
  ...(g.shots ?? []).map(s => s.id),
];

export function gateCaption(g) {
  const lines = ['Video Studio · ' + g.gate + ' · ' + g.projectId];
  if (g.question) lines.push(g.question);
  const rows = [];
  if (g.storyboard) {
    const plan = g.storyboard.plan;
    if (plan) lines.push(`${plan.shots} shots · ${plan.images} images · ${plan.clipAttempts} clip attempts · ${plan.windows} quota windows`);
    rows.push(...Object.values(plan?.cost ?? {}).map(c =>
      clean(c.surface) + ' · ' + (c.expected ?? (c.upperBound != null ? 'up to ' + c.upperBound : 'unknown')) + ' ' + c.unit));
    rows.push(g.storyboard.scenes.map(s => s.id).join(' '));
  }
  for (const row of g.rows) {
    const labels = row.candidates.map(c => c.label).filter(Boolean);
    const pick = row.candidates.find(c => c.id === row.pick)?.label;
    rows.push([row.id, labels.join(' '), pick ? 'model pick ' + pick : 'no model pick'].filter(Boolean).join(' · '));
  }
  if (g.shots?.length) rows.push('Shots · ' + g.shots.map(s => s.id).join(' '));
  const cells = g.rows.map(r => (r.candidates.find(c => c.id === r.pick) ?? r.candidates[0])?.label).filter(Boolean);
  const example = ['frames', 'clips'].includes(g.gate) && cells.length ? cells.join(' ') : 'ok';
  const row = rowIds(g)[0] ?? g.gate;
  const choose = example.length <= 120 ? `“${g.gate}: ${example}”` : `“${g.gate}:” followed by one cell per row`;
  const guide = `Reply ${choose} or “${row} again: your note”.`;
  const header = lines.join('\n');
  return [header, shorten(rows.filter(Boolean).join('\n'), LIMITS.MAX_FILE_CAPTION - header.length - guide.length - 2), guide].filter(Boolean).join('\n');
}

async function storyboardPicture(g) {
  const scenes = g.storyboard.scenes;
  const lines = scenes.slice(0, 40).map(s => s.id + '   ' + shorten(clean(s.title || s.description), 80));
  if (scenes.length > lines.length) lines.push(`+${scenes.length - lines.length} scenes in Video Studio`);
  const height = 80 + 42 * lines.length;
  const png = await renderText({ text: ['Storyboard', ...lines].join('\n'), family: 'Inter', fontSize: 26,
    width: 960, height, maxWidth: 904, x: 28, y: height / 2, align: 'left', color: '#ffffffe6' });
  return sharp(png).flatten({ background: '#1c1c1e' }).png().toBuffer();
}

// The proxy is already fast-start MP4. Give ffmpeg the verified open descriptor, never a path to reopen.
async function proxyPicture({ root, path }) {
  const stream = openConfinedStream(root, path);
  try {
    const { ffmpeg } = await mediaTools();
    const env = process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {};
    const child = spawn(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
      '-f', 'mov', '-i', 'pipe:0', '-map', '0:v:0', '-frames:v', '1', '-vf',
      'scale=960:540:force_original_aspect_ratio=decrease', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1'],
    { stdio: [stream.fd, 'pipe', 'ignore'], env, timeout: 15000, killSignal: 'SIGKILL', windowsHide: true });
    const chunks = [];
    child.stdout.on('data', part => chunks.push(part));
    const [code] = await once(child, 'close');
    if (code !== 0 || !chunks.length) throw new Error('Proxy frame unavailable');
    return Buffer.concat(chunks);
  } finally { stream.destroy(); }
}

async function gatePicture(studio, g) {
  if (g.gate === 'storyboard' && !g.sheetUrl) return storyboardPicture(g);
  const cut = g.gate === 'cut';
  const collection = cut ? 'renders' : 'sheets';
  const url = cut ? g.proxyUrl : g.sheetUrl;
  const prefix = '/api/video-studio/projects/' + g.projectId + '/' + collection + '/';
  if (!url?.startsWith(prefix)) throw new Error('Gate media unavailable');
  const id = url.slice(prefix.length);
  if (!(cut ? /^proxy-\d+$/ : /^sheet-(?:[a-f0-9-]{36}|\d+)$/).test(id)) throw new Error('Invalid gate media');
  const file = studio.file(g.projectId, collection, id);
  if (cut) return proxyPicture(file);
  return readConfinedFile(file.root, file.path, { maxBytes: LIMITS.MAX_FILE_MEDIA_BYTES });
}

export function createVideoGateCards({ getStudio, session, level, available, sendPicture, say, now = Date.now, events = videoGateEvents }) {
  const cards = new Map();
  const latest = new Map();
  const active = () => [...cards.values()].filter(card => card.sessionId === session());
  const live = c => cards.get(c.id) === c && c.sessionId === session() && available();
  const binding = c => ({ owner: true, assistantSessionId: c.sessionId });
  const status = c => getStudio().command('review', { action: 'gate_status', projectId: c.gate.projectId, gate: c.gate.gate }, binding(c));
  const sameOpening = (c, current) => current?.state === 'open' && current.openedAt === c.gate.openedAt;

  async function show(c) {
    if (!live(c) || c.sending) return;
    c.attempted = true;
    c.sending = true;
    try {
      const current = await status(c);
      if (!live(c)) return;
      if (!sameOpening(c, current)) { cards.delete(c.id); return; }
      const png = await gatePicture(getStudio(), current);
      if (!live(c)) return;
      const sent = await sendPicture(png, gateCaption(current));
      if (!sent?.ok || !sent.id) throw new Error('Picture delivery unconfirmed');
      if (current.revision !== c.gate.revision) c.messages.clear();
      if (!c.messages.size) c.deliveredAt = Math.floor(now() / 1000) * 1000;
      c.gate = current;
      c.messages.add(sent.id);
    } catch (err) {
      if (live(c)) await say(err.status === 413 ? 'The gate sheet exceeds the 16 MiB picture limit. Review it in Video Studio.' :
        'The gate picture could not be confirmed. Use /cards to request it again, or review it in Video Studio.');
    } finally { c.sending = false; }
  }
  function open(packet, origin) {
    const g = packet.request;
    if (g?.subtype !== 'video_gate' || g.state !== 'open' || origin?.projectId !== g.projectId ||
      !origin.assistantSessionId || origin.assistantSessionId !== session()) return;
    const key = [session(), g.projectId, g.gate].join('/');
    if ((latest.get(key) ?? -1) >= g.revision) return;
    latest.set(key, g.revision);
    const c = { id: packet.request_id, sessionId: origin.assistantSessionId, gate: g, messages: new Set(), sending: false, attempted: false };
    for (const other of active()) if (other.gate.projectId === g.projectId && other.gate.gate === g.gate) cards.delete(other.id);
    cards.set(c.id, c);
    void show(c).catch(() => {});
  }
  function close(packet) { cards.delete(packet.request_id); }
  events.on('control_request', open);
  events.on('control_resolved', close);
  events.on('control_cancelled', close);

  function recognizes(m) {
    if (!session() || m?.owner !== true || m.forwarded || m.voice || m.audioFile || m.unsupported || m.images?.length ||
      (m.quoted && !m.quoted.fromBot)) return false;
    return !!parseGateAnswer(m.text) || (active().length > 0 &&
      /^\s*(?:(?:storyboard|frames|clips|cut)\s*:|[\w-]+\s+again\s*:)/i.test(m.text));
  }
  async function reply(m, sentAt = now()) {
    if (!recognizes(m)) return false;
    const parsed = parseGateAnswer(m.text);
    const candidates = active().filter(c => c.messages.size && (!m.quoted || c.messages.has(m.quoted.id)));
    if (!candidates.length) { await say(CLOSED); return true; }
    if (!parsed) { await say('Unknown label or reply. Use one cell per row, or copy the reply format on the gate picture.'); return true; }
    const matching = candidates.filter(({ gate }) => parsed.gate ? gate.gate === parsed.gate :
      parsed.rows.every(id => id === gate.gate || rowIds(gate).includes(id)));
    if (!matching.length) {
      await say(parsed.gate ? CLOSED : 'Unknown row label. Use a row shown on the open gate picture.');
      return true;
    }
    if (matching.length > 1) { await say('More than one project is waiting. Quote the gate picture you want to answer.'); return true; }
    const c = matching[0];
    if (!m.quoted && sentAt < c.deliveredAt) { await say('That reply predates the current gate picture. Quote the picture to answer it.'); return true; }
    if (!live(c) || !['ask', 'autonomous'].includes(level(c.sessionId))) {
      await say('This WhatsApp session is read-only. Answer the gate in Video Studio on your computer.');
      return true;
    }
    const g = c.gate;
    const labels = new Set(g.rows.flatMap(r => r.candidates.map(cell => cell.label)));
    const unknown = parsed.cells?.find(cell => !labels.has(cell));
    if (unknown) { await say('Unknown cell ' + unknown + '. Choose a label shown on the gate picture.'); return true; }
    try {
      await getStudio().answerGate(g.projectId, g.gate, { ...parsed, expectedRevision: g.revision }, 'whatsapp', binding(c));
      cards.delete(c.id);
      await say(parsed.state === 'approved' ? 'Approved the ' + g.gate + ' gate.' : 'Requested another round for ' + parsed.rows.join(', ') + '.');
    } catch (err) {
      if (err.code === 'revision_conflict') {
        const current = await status(c).catch(err => err.code === 'GATE_NOT_FOUND' ? null : undefined);
        if (current === undefined || sameOpening(c, current)) {
          await say('That gate picture is out of date. Use /cards for the current gate.');
          return true;
        }
      }
      if (['GATE_DECIDED', 'GATE_NOT_FOUND', 'revision_conflict'].includes(err.code)) { cards.delete(c.id); await say(CLOSED); }
      else if (['INVALID_GATE_ANSWER', 'GATE_PICK_REQUIRED', 'GATE_NOT_READY'].includes(err.code)) await say(clean(err.message));
      else await say('Video Studio could not confirm the answer. Use /cards to check the current gate.');
    }
    return true;
  }
  return {
    recognizes, reply,
    acceptsWithoutPrefix: m => latest.size > 0 && recognizes(m),
    pending: () => active().length,
    refresh: async ({ unsentOnly = false } = {}) => {
      for (const c of active()) if (!unsentOnly || !c.attempted) await show(c);
    },
    clear() { cards.clear(); latest.clear(); },
    stop() {
      cards.clear();
      events.off('control_request', open);
      events.off('control_resolved', close);
      events.off('control_cancelled', close);
    },
  };
}
