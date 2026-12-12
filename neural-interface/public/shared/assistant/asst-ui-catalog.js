// Phase 2 Assistant catalog. The runtime, live renderer and transcript replay use the same schema.
import {
  UI_CATALOG_ID, UI_LIMITS, bytes, demand, failure, isId, isRecord, parseUiText,
  readUiBinding, safeKey, writeUiBinding,
} from './asst-ui-protocol.js';
export { UI_CATALOG_ID, UI_LIMITS, readUiBinding, writeUiBinding };
const text = (max, min = 0) => value => typeof value === 'string' && value.length >= min && value.length <= max && (!min || !!value.trim());
const bool = value => typeof value === 'boolean';
const integer = (min, max) => n => Number.isInteger(n) && n >= min && n <= max;
const choices = (...options) => value => options.includes(value);
const list = (min, max, valid) => a => Array.isArray(a) && a.length >= min && a.length <= max && a.every(valid);
const literal = v => v === null || typeof v === 'string' || typeof v === 'boolean' || Number.isFinite(v);
const unique = a => a.length === new Set(a).size;
const keys = (obj, names) => isRecord(obj) && Object.keys(obj).every(key => names.includes(key));
const bound = check => (value, model) => check(readUiBinding(model, value));
const binding = value => isRecord(value) && Object.hasOwn(value, '@path');
const children = max => list(1, max, isId);
const fields = new Set(['TextField', 'ChoicePicker', 'CheckBox']);
const option = o => keys(o, ['value', 'label', 'description', 'recommended', 'disabled']) && text(500, 1)(o.value) &&
  text(80, 1)(o.label) && (o.description === undefined || text(160)(o.description)) &&
  (o.disabled === undefined || bool(o.disabled)) && (o.recommended === undefined || bool(o.recommended));
const options = a => list(1, 50, option)(a) && unique(a.map(o => o.value));

function safePattern(source) {
  if (!text(128, 1)(source)) return false;
  // A bounded sequence of single atoms. Only one variable-width repetition, anchored at
  // the start, so neither alternative paths nor repeated searches can cause backtracking blowups.
  const atom = /\\[dswDSW.^$*+?{}()|[\]\\/-]|\[(?:\\.|[^\]\\])+\]|[^\\[\]()|*+?{}^$]/y;
  const body = source.replace(/^\^|\$$/g, '');
  let at = 0, variable = false, cost = 0;
  while (at < body.length) {
    atom.lastIndex = at;
    if (!atom.exec(body)) return false;
    at = atom.lastIndex;
    const repeat = /^(?:[*+?]|\{(\d{1,3})(?:,(\d{0,3}))?\})/.exec(body.slice(at));
    if (repeat) {
      if (repeat[1] === undefined || repeat[2] !== undefined) {
        if (variable || !source.startsWith('^')) return false;
        variable = true;
      }
      cost += Number(repeat[2] || repeat[1] || 1);
      at += repeat[0].length;
    } else cost++;
  }
  if (cost > 512) return false;
  try { new RegExp(source, 'u'); return true; } catch { return false; }
}
function validCheck(c) {
  if (!isRecord(c) || (c.message !== undefined && !text(200, 1)(c.message))) return false;
  if (c.rule === 'required') return keys(c, ['rule', 'message']);
  if (c.rule === 'oneOf') return keys(c, ['rule', 'message', 'values']) && list(1, 50, text(500, 1))(c.values);
  if (!keys(c, ['rule', 'message', 'value'])) return false;
  if (c.rule === 'pattern') return safePattern(c.value);
  if (['minLength', 'maxLength'].includes(c.rule)) return integer(0, 4000)(c.value);
  return ['min', 'max'].includes(c.rule) && Number.isFinite(c.value);
}
const gap = choices('xs', 'sm', 'md');
const input = { label: text(80, 1), value: binding, disabled: bound(bool), checks: list(0, 5, validCheck) };
const schema = {
  Card: { title: bound(text(120)), subtitle: bound(text(200)), tone: choices('neutral', 'info', 'warn', 'error'), children: children(24) },
  Column: { gap, align: choices('stretch', 'start', 'center', 'end'), children: children(32) },
  Row: { gap, justify: choices('start', 'between', 'end'), align: choices('center', 'start', 'stretch'), wrap: bool, children: children(12) },
  Text: { text: bound(text(4000)), variant: choices('title', 'body', 'caption', 'code'), markdown: bool },
  Divider: { label: text(60) },
  Button: { label: bound(text(60, 1)), variant: choices('primary', 'secondary', 'ghost', 'danger'), disabled: bound(bool), validate: bool, action: validAction },
  TextField: { ...input, multiline: bool, rows: integer(2, 6), placeholder: text(120), helperText: bound(text(200)), inputType: choices('text', 'number', 'email', 'url'), maxLength: integer(1, 4000) },
  ChoicePicker: { ...input, options: bound(options), multiple: bool, display: choices('auto', 'list', 'menu'), allowOther: bool },
  CheckBox: { ...input, label: text(120, 1), description: text(200) },
};
const required = {
  Card: ['children'], Column: ['children'], Row: ['children'], Text: ['text'], Divider: [],
  Button: ['label', 'action'], TextField: ['label', 'value'], ChoicePicker: ['label', 'value', 'options'], CheckBox: ['label', 'value'],
};
function validAction(action, model) {
  if (!keys(action, ['name', 'context', 'userMessage']) || !isId(action.name)) return false;
  if (action.userMessage !== undefined && !text(500, 1)(action.userMessage)) return false;
  if (action.context === undefined) return true;
  return isRecord(action.context) && Object.entries(action.context).every(([key, value]) =>
    isId(key) && (literal(value) || (isRecord(value) && readUiBinding(model, value) !== undefined)));
}
function safeJson(value, depth = 0) {
  if (literal(value)) return true;
  if (depth >= 32) return false;
  if (Array.isArray(value)) return value.every(item => safeJson(item, depth + 1));
  return isRecord(value) && Object.entries(value).every(([key, item]) => safeKey(key) && safeJson(item, depth + 1));
}

function sameJson(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => sameJson(v, b[i]));
  return isRecord(a) && isRecord(b) && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(k => Object.hasOwn(b, k) && sameJson(a[k], b[k]));
}

function fieldType(node, model) {
  const value = readUiBinding(model, node.value);
  if (node.component === 'TextField') return text(node.maxLength ?? (node.multiline ? 4000 : 500))(value);
  if (node.component === 'CheckBox') return bool(value);
  const opts = readUiBinding(model, node.options);
  if (!options(opts)) return false;
  const permitted = entry => {
    if (!text(500, 1)(entry)) return false;
    const match = opts.find(o => o.value === entry);
    return match ? !match.disabled : node.allowOther === true;
  };
  return node.multiple ? list(0, 50, permitted)(value) && unique(value) : value === '' || permitted(value);
}
function validateNodes(surface) {
  const ids = new Map();
  surface.components.forEach((node, i) => {
    const path = '/createSurface/components/' + i;
    demand(isRecord(node) && isId(node.id) && !ids.has(node.id), path, 'Invalid or duplicate component ID.');
    const type = node.component;
    demand(typeof type === 'string' && Object.hasOwn(schema, type), path + '/component', 'Unknown component.', 'UNKNOWN_COMPONENT');
    for (const key of required[type]) demand(Object.hasOwn(node, key), path + '/' + key, 'Missing required property.');
    for (const [key, value] of Object.entries(node)) {
      if (key === 'id' || key === 'component') continue;
      demand(Object.hasOwn(schema[type], key), path, 'Unknown component property.');
      demand(schema[type][key](value, surface.dataModel), path + '/' + key, 'Invalid component property.');
    }
    if (fields.has(type)) demand(fieldType(node, surface.dataModel), path + '/value', 'Invalid field value.');
    if (type === 'TextField' && !node.multiline) demand(node.rows === undefined && (node.maxLength ?? 500) <= 2000, path, 'Invalid single-line field.');
    if (type === 'Text' && node.markdown) demand(!['title', 'code'].includes(node.variant), path, 'Markdown requires body or caption text.');
    ids.set(node.id, node);
  });
  const visited = new Set(), ancestors = new Set();
  function visit(id, parent, inCard) {
    const path = '/createSurface/components';
    const node = ids.get(id);
    demand(node, path, 'Unknown child or root ID.');
    demand(!ancestors.has(id), path, 'Cycle in component tree.', 'CYCLE_DETECTED');
    demand(ancestors.size < UI_LIMITS.depth, path, 'Component tree is too deep.', 'LIMIT_EXCEEDED');
    demand(!visited.has(id), path, 'A component has multiple parents.');
    if (!parent) demand(['Card', 'Column', 'Row'].includes(node.component), path, 'Expected a layout root.');
    if (parent && node.component === 'Card') demand(parent === 'Column' && !inCard, path, 'Invalid nested card.');
    if (node.component === 'Divider') demand(parent !== 'Row', path, 'Divider needs a card or column.');
    visited.add(id);
    ancestors.add(id);
    for (const child of node.children || []) visit(child, node.component, inCard || node.component === 'Card');
    ancestors.delete(id);
  }
  visit(surface.rootId, null, false);
  demand(visited.size === ids.size, '/createSurface/components', 'Unreachable component.');
}
export function validateUiEnvelope(envelope) {
  try {
    demand(isRecord(envelope) && envelope.version === '1.0', '/version', 'Unsupported UI version.', 'UNSUPPORTED_VERSION');
    demand(bytes(JSON.stringify(envelope)) <= UI_LIMITS.envelope, '/', 'UI envelope exceeds 32 KB.', 'LIMIT_EXCEEDED');
    demand(keys(envelope, ['version', 'createSurface']), '/', 'Expected one createSurface operation.');
    const s = envelope.createSurface;
    demand(keys(s, ['surfaceId', 'catalogId', 'rootId', 'presentation', 'sendDataModel', 'fallbackText', 'components', 'dataModel']), '/createSurface', 'Invalid surface properties.');
    demand(s.catalogId === UI_CATALOG_ID, '/createSurface/catalogId', 'Unknown UI catalog.', 'UNKNOWN_CATALOG');
    const interactive = Array.isArray(s.components) && s.components.some(node => node?.component === 'Button');
    const surface = { rootId: 'root', dataModel: {}, presentation: interactive ? 'ask' : 'status', ...s };
    demand(isId(s.surfaceId) && isId(surface.rootId), '/createSurface', 'Invalid surface or root ID.');
    demand(['ask', 'status'].includes(surface.presentation) && (s.sendDataModel === undefined || bool(s.sendDataModel)), '/createSurface', 'Invalid presentation or sendDataModel.');
    demand(s.fallbackText === undefined || text(1000)(s.fallbackText), '/createSurface/fallbackText', 'Invalid fallback text.');
    demand(isRecord(surface.dataModel) && safeJson(surface.dataModel), '/createSurface/dataModel', 'Invalid data model.');
    demand(Array.isArray(s.components) && s.components.length > 0 && s.components.length <= UI_LIMITS.components, '/createSurface/components', 'Expected 1–80 components.', 'LIMIT_EXCEEDED');
    // A missing input starts empty, like its native control. Paths may never overlap:
    // submitting one field must not overwrite another or replace an ancestor object.
    surface.dataModel = structuredClone(surface.dataModel);
    const paths = [];
    for (const node of s.components) {
      if (!fields.has(node?.component)) continue;
      demand(isRecord(node.value), '/createSurface/components', 'Input needs a path binding.');
      const initial = readUiBinding(surface.dataModel, node.value);
      const path = node.value['@path'];
      demand(!paths.some(p => p === path || p.startsWith(path + '/') || path.startsWith(p + '/')), '/createSurface/components', 'Overlapping input bindings.');
      paths.push(path);
      if (initial === undefined) writeUiBinding(surface.dataModel, node.value, node.component === 'CheckBox' ? false : node.multiple ? [] : '');
    }
    validateNodes(surface);
    return { ok: true, surface };
  } catch (error) { return failure(error); }
}

export function splitUiBlocks(text, opts) { return parseUiText(text, opts, validateUiEnvelope); }
export function stripUiBlocks(text) { return parseUiText(text, { textOnly: true }, validateUiEnvelope).body; }

export function checkUiField(node, model) {
  if (!fieldType(node, model)) return 'Invalid field value.';
  if (readUiBinding(model, node.disabled)) return null;
  const value = readUiBinding(model, node.value);
  const empty = typeof value === 'string' ? !value.trim() : Array.isArray(value) ? !value.length : value === false;
  for (const check of node.checks || []) {
    let pass;
    switch (check.rule) {
      case 'required': pass = !empty; break;
      case 'minLength': pass = value.length >= check.value; break;
      case 'maxLength': pass = value.length <= check.value; break;
      case 'min': pass = !empty && Number.isFinite(Number(value)) && Number(value) >= check.value; break;
      case 'max': pass = !empty && Number.isFinite(Number(value)) && Number(value) <= check.value; break;
      case 'oneOf': pass = (Array.isArray(value) ? value : [value]).every(v => check.values.includes(v)); break;
      case 'pattern': pass = safePattern(check.value) && typeof value === 'string' && new RegExp(check.value, 'u').test(value); break;
      default: pass = false;
    }
    if (!pass) return check.message || 'Check this field.';
  }
  return null;
}
export function buildUiAction(surface, sourceComponentId, model) {
  try {
    const button = surface.components.find(node => node.id === sourceComponentId && node.component === 'Button');
    demand(button && !readUiBinding(model, button.disabled), '/action/sourceComponentId', 'Button is unavailable.');
    demand(bytes(JSON.stringify(model)) <= UI_LIMITS.model, '/dataModel', 'Form data exceeds 64 KB.', 'LIMIT_EXCEEDED');
    const values = {};
    const validate = button.validate ?? (button.variant === 'primary');
    for (const node of surface.components.filter(n => fields.has(n.component))) {
      if (readUiBinding(model, node.disabled)) {
        demand(sameJson(readUiBinding(model, node.value), readUiBinding(surface.dataModel, node.value)), '/values', 'Disabled field was edited.');
      }
      const message = validate ? checkUiField(node, model) : !fieldType(node, model) && 'Invalid field value.';
      if (message) return { ok: false, fieldId: node.id, error: { code: 'VALIDATION_FAILED', path: node.value['@path'], message } };
      values[node.id] = readUiBinding(model, node.value);
    }
    const { name, userMessage } = button.action;
    const context = surface.sendDataModel ? model : Object.fromEntries(Object.entries(button.action.context || {}).map(([key, value]) => [key, readUiBinding(model, value)]));
    const action = { version: '1.0', action: { surfaceId: surface.surfaceId, name, sourceComponentId, timestamp: new Date().toISOString(), context, ...(userMessage && { userMessage }) } };
    demand(bytes(JSON.stringify(action)) <= UI_LIMITS.envelope, '/action', 'Action exceeds 32 KB.', 'LIMIT_EXCEEDED');
    return { ok: true, action, values };
  } catch (error) { return failure(error); }
}

// Rebuild the draft from the journaled form and declared inputs. The received context
// is only a consistency check; only the independently resolved context enters the journal.
export function validateUiSubmission(surface, envelope, values) {
  try {
    demand(keys(envelope, ['version', 'action']) && envelope.version === '1.0', '/version', 'Expected a v1 action.');
    const a = envelope.action;
    demand(keys(a, ['surfaceId', 'name', 'sourceComponentId', 'timestamp', 'context', 'userMessage']) &&
      a.surfaceId === surface.surfaceId && isId(a.name) && isId(a.sourceComponentId) && isRecord(a.context) &&
      typeof a.timestamp === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(a.timestamp) && Number.isFinite(Date.parse(a.timestamp)), '/action', 'Invalid action.');
    demand(bytes(JSON.stringify(envelope)) <= UI_LIMITS.envelope && isRecord(values) && bytes(JSON.stringify(values)) <= UI_LIMITS.model, '/action', 'Action exceeds size limit or has no input values.');
    const model = structuredClone(surface.dataModel);
    const inputs = surface.components.filter(n => fields.has(n.component));
    demand(Object.keys(values).length === inputs.length, '/values', 'Invalid input count.');
    for (const node of inputs) {
      demand(Object.hasOwn(values, node.id), '/values', 'Missing input.');
      writeUiBinding(model, node.value, values[node.id]);
    }
    validateNodes({ ...surface, dataModel: model });
    const checked = buildUiAction(surface, a.sourceComponentId, model);
    if (!checked.ok) return checked;
    const declared = checked.action.action;
    demand(a.name === declared.name && a.userMessage === declared.userMessage && sameJson(a.context, declared.context), '/action', 'Action does not match the declared button.');
    const button = surface.components.find(n => n.id === a.sourceComponentId);
    return { ok: true, action: declared, displayText: declared.userMessage || readUiBinding(model, button.label) };
  } catch (error) { return failure(error); }
}

export function validUiError(envelope, surfaceId) {
  if (!keys(envelope, ['version', 'error']) || envelope.version !== '1.0') return false;
  const e = envelope.error;
  return keys(e, ['code', 'surfaceId', 'path', 'message', 'details']) &&
    ['VALIDATION_FAILED', 'UNKNOWN_CATALOG', 'UNSUPPORTED_VERSION', 'UNKNOWN_COMPONENT', 'CYCLE_DETECTED', 'LIMIT_EXCEEDED',
      'UNKNOWN_SURFACE', 'STALE_SURFACE', 'RATE_LIMITED'].includes(e.code) &&
    (e.surfaceId === undefined || e.surfaceId === surfaceId) && text(1000)(e.path) && text(500, 1)(e.message) &&
    (e.details === undefined || (isRecord(e.details) && safeJson(e.details))) && bytes(JSON.stringify(envelope)) <= UI_LIMITS.envelope;
}
