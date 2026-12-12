// Shared by the Assistant runtime and both transcript hosts. All offsets use normalized LF text.
export const UI_CATALOG_ID = 'synabun.assistant.ui.v1';
export const UI_LIMITS = Object.freeze({ envelope: 32768, block: 65536, model: 65536, components: 80, depth: 8, perTurn: 3 });
const encoder = new TextEncoder();
export const bytes = text => encoder.encode(text).length;
export const isRecord = value => value !== null && typeof value === 'object' &&
  [null, Object.prototype].includes(Object.getPrototypeOf(value)) && !Array.isArray(value);
export const safeKey = key => !['__proto__', 'constructor', 'prototype'].includes(key);
export const isId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/.test(value) && safeKey(value);
export function demand(condition, path, message, code = 'VALIDATION_FAILED') {
  if (!condition) throw Object.assign(new Error(message), { path, code });
}
export const failure = error => ({ ok: false, error: { code: error.code || 'VALIDATION_FAILED', path: error.path || '/', message: error.code ? error.message : 'Invalid UI data.' } });

function pointer(binding) {
  demand(isRecord(binding) && Object.keys(binding).length === 1, '/', 'Expected a path binding.');
  const path = binding['@path'];
  demand(typeof path === 'string' && path.startsWith('/') && path.length <= 1550, '/', 'Invalid JSON Pointer.');
  const parts = path.slice(1).split('/');
  demand(parts.length <= 12, '/', 'Pointer is too deep.', 'LIMIT_EXCEEDED');
  return parts.map(part => {
    demand(!/~(?![01])/.test(part), '/', 'Invalid JSON Pointer escape.');
    const key = part.replace(/~1/g, '/').replace(/~0/g, '~');
    demand(key.length <= 64 && safeKey(key), '/', 'Invalid pointer segment.');
    return key;
  });
}
export function readUiBinding(model, value) {
  if (!isRecord(value)) return value;
  let current = model;
  for (const key of pointer(value)) {
    if ((!isRecord(current) && !Array.isArray(current)) || !Object.hasOwn(current, key)) return undefined;
    if (Array.isArray(current) && !/^(0|[1-9]\d*)$/.test(key)) return undefined;
    current = current[key];
  }
  return current;
}
export function writeUiBinding(model, binding, value) {
  const parts = pointer(binding);
  let current = model;
  for (let i = 0; i < parts.length; i++) {
    const key = parts[i];
    demand(isRecord(current) || Array.isArray(current), '/', 'Expected a dataModel container.');
    if (Array.isArray(current)) demand(/^(0|[1-9]\d*)$/.test(key) && Number(key) < current.length, '/', 'Invalid array index.');
    if (i === parts.length - 1) current[key] = value;
    else {
      if (!Object.hasOwn(current, key)) current[key] = {};
      current = current[key];
    }
  }
}

// Match follow-ups' fence nesting rules. An inner example cannot close an outer, longer fence.
export function scanUiFences(src) {
  const blocks = [];
  let open = null;
  let start = 0;
  while (start <= src.length) {
    const nl = src.indexOf('\n', start);
    const end = nl < 0 ? src.length : nl;
    const line = src.slice(start, end);
    if (open) {
      const mark = /^[ \t]*(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (mark && mark[0] === open.mark[0] && mark.length >= open.mark.length) {
        blocks.push({ ...open, inner: src.slice(open.contentStart, start), end, closed: true });
        open = null;
      }
    } else {
      const match = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*?)[ \t]*$/.exec(line);
      if (match && !(match[1][0] === '`' && match[2].includes('`'))) {
        open = { start, mark: match[1], lang: match[2].split(/\s+/)[0].toLowerCase(), contentStart: nl < 0 ? end : end + 1, typing: nl < 0 };
      }
    }
    if (nl < 0) break;
    start = end + 1;
  }
  if (open) blocks.push({ ...open, end: src.length, inner: src.slice(open.contentStart), closed: false });
  return blocks;
}

// Locate complete envelopes before parsing so an array or JSONL batch cannot escape the per-envelope byte cap.
function parseEnvelopes(inner, strict) {
  demand(inner.length <= UI_LIMITS.block && bytes(inner) <= UI_LIMITS.block, '/', 'UI block exceeds 64 KB.', 'LIMIT_EXCEEDED');
  const source = inner.trim();
  const array = source.startsWith('[');
  if (array) demand(!strict && source.endsWith(']'), '/', 'Expected a single createSurface.');
  const src = array ? source.slice(1, -1).trim() : source;
  const result = [];
  let start = 0;
  while (start < src.length) {
    demand(result.length < UI_LIMITS.perTurn, '/', 'At most three surfaces per turn.', 'LIMIT_EXCEEDED');
    demand(src[start] === '{', '/', 'Expected a JSON envelope.');
    let level = 0, quoted = false, end = start;
    for (; end < src.length; end++) {
      const c = src[end];
      if (quoted) {
        if (c === '\\') end++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{' || c === '[') level++;
      else if ((c === '}' || c === ']') && --level === 0) { end++; break; }
    }
    let item = src.slice(start, end);
    demand(bytes(item) <= UI_LIMITS.envelope, '/', 'UI envelope exceeds 32 KB.', 'LIMIT_EXCEEDED');
    // Skip complete strings so a literal ",}" survives trailing-comma repair.
    if (!strict) item = item.replace(/"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g, token => token.startsWith(',') ? '' : token);
    result.push(JSON.parse(item));
    const gap = /^\s*/.exec(src.slice(end))[0];
    start = end + gap.length;
    if (start === src.length) break;
    if (array) {
      demand(src[start] === ',', '/', 'Missing envelope separator.');
      start += 1 + /^\s*/.exec(src.slice(start + 1))[0].length;
    } else demand(!strict && gap.includes('\n'), '/', 'Expected one envelope per line.');
  }
  demand(result.length > 0, '/', 'Empty UI block.');
  return result;
}

function plainFallback(value) {
  if (typeof value !== 'string' || value.length > 1000) return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/[<>`~*_\[\]#|\\]/g, '').trim();
}
export function parseUiText(text, { streaming = false, textOnly = false } = {}, validate) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n');
  const fences = scanUiFences(src);
  const blocks = [];
  const surfaceIds = new Set();
  const body = [];
  let partial = false, offset = 0;
  for (const fence of fences) {
    const { start, end, lang, closed, inner } = fence;
    const tagged = lang === 'synabun-ui';
    const last = fence === fences.at(-1) && !src.slice(end).trim();
    const plain = last && (lang === '' || lang === 'json');
    const typing = (!!lang && 'synabun-ui'.startsWith(lang)) || (fence.typing && 'json'.startsWith(lang));
    const possible = /^\s*(?:$|\{\s*(?:$|"[^"]*$|"(?:version|createSurface)"))/.test(inner);
    if (!closed && streaming && (tagged || typing || (plain && possible))) {
      partial = true;
      body.push(src.slice(offset, start));
      offset = end;
      break;
    }
    if (!tagged && !(plain && closed)) continue;
    let envelopes = [], surfaces = [], error, fallbackText = '';
    try {
      demand(closed, '/', 'Unclosed UI block.');
      const batch = parseEnvelopes(inner, !tagged);
      fallbackText = batch.map(e => plainFallback(e?.createSurface?.fallbackText)).filter(Boolean).join(' ');
      const declared = new Set();
      const validated = [];
      for (const envelope of batch) {
        const checked = validate(envelope);
        if (!checked.ok) throw Object.assign(new Error(checked.error.message), checked.error);
        demand(!surfaceIds.has(checked.surface.surfaceId) && !declared.has(checked.surface.surfaceId), '/', 'Duplicate surface ID.');
        declared.add(checked.surface.surfaceId);
        validated.push(checked.surface);
      }
      for (const id of declared) surfaceIds.add(id);
      envelopes = batch;
      surfaces = validated;
    } catch (caught) {
      if (!tagged) continue; // An ordinary JSON example, untouched.
      error = failure(caught).error;
    }
    blocks.push({ start, end, envelopes, surfaces, ...(error && { error }), fallbackText });
    body.push(src.slice(offset, start));
    if (textOnly || error) body.push(fallbackText || (textOnly ? '' : src.slice(start, end)));
    offset = end;
  }
  const visible = body.join('') + src.slice(offset);
  return { body: blocks.length || partial ? visible.trim() : visible, blocks, partial };
}
