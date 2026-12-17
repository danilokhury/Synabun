import { z } from 'zod/v3';
import * as ni from '../services/neural-interface.js';
import { getMemory } from '../services/sqlite.js';
import { cleanName, parseSeedQueue, regionForSeed, resolveClassification } from '../services/fb-regions.js';
import { text, image } from './response.js';
import * as assist from '../services/browser-assist.js';
import { coerceBoolean } from './utils.js';

const tabIdField = z.string().optional().describe('Target a specific tab within the session. Auto-resolved from environment if omitted.');

// ── browser_snapshot ──

export const browserSnapshotSchema = {
  selector: z.string().optional().describe('Scope snapshot to a specific element\'s subtree. Dramatically reduces output on complex pages.'),
  mode: z.enum(['ai', 'full', 'interactive', 'landmarks']).optional().describe('"ai" (default) = compact YAML with [ref=eN] element refs — pass ref to browser_click/fill/type to act on elements. "interactive" = flat list of clickable elements with selector hints. "full" = legacy accessibility tree. "landmarks" = structural overview.'),
  depth: z.coerce.number().int().positive().optional().describe('Limit tree depth (mode="ai" only). Use 10-14 on deep feed pages to shrink output.'),
  diff: coerceBoolean().optional().describe('Return only the changed region vs your previous snapshot of this tab (mode="ai" only).'),
  baselineId: z.string().optional().describe('Diff against this delivered snapshot ID. A missing or incompatible baseline returns a full view.'),
  force: coerceBoolean().optional().describe('Return the full snapshot even if the page is unchanged since your last snapshot.'),
  viewport: coerceBoolean().optional().describe('Drop off-screen nodes (legacy modes only; ignored for mode="ai" — use depth/selector instead).'),
  maxChars: z.coerce.number().int().positive().optional().describe('Cap snapshot text in characters, excluding brief metadata (default 30000). Truncates at complete lines.'),
  offset: z.coerce.number().int().nonnegative().optional().describe('mode="ai", extension backend (SynaBun Browser Bridge 1.5.0+): continue a long snapshot from this character offset (the "pass offset=N" a cut snapshot ends with). To read an article, prefer browser_content format="markdown".'),
  intent: z.string().max(300).optional().describe('What you want to do on this page, in words (e.g. "open account settings"). mode="ai" only: the refs of THIS snapshot are ranked against it and the best one is named in a "Jev target:" line. Advisory — nothing is clicked, and no ref is invented.'),
  format: z.enum(['text', 'json']).optional().describe('Only meaningful with mode="interactive": "json" = compact array.'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserSnapshotDescription =
  'Observe page structure and element refs for click/fill/type. Scope with selector on complex pages. AI mode deduplicates delivered observations and supports snapshot IDs and diffs. Refs target elements in the latest captured scope; refresh after navigation or a stale-ref error.';

// Format the server's mode="ai" snapshot payload (snapshotText/unchanged/diff fields)
// into the message body. Shared by snapshot, navigate, click, scroll.
export function formatAiSnapshotBody(
  result: Record<string, unknown>,
  maxChars: number
): string {
  if (result.snapshotError) return `(snapshot failed: ${result.snapshotError})`;
  let body = result.unchanged ? '(observed scope unchanged)' : (result.snapshotText as string)
    || (result.snapshotTruncated ? '(no complete lines fit the budget)' : '(empty page)');
  if (result.snapshotIsDiff) {
    const pre = result.diffPrefixLines as number | undefined;
    const suf = result.diffSuffixLines as number | undefined;
    const ctx = (pre || suf) ? `; ${pre ?? 0} unchanged lines before, ${suf ?? 0} after` : '';
    const signed = result.diffRemovedLines !== undefined ? '- removed, + added' : 'changed region';
    body = `Diff (${signed}${ctx}):\n${body}`;
  }
  // New servers already cap complete delivered lines. Trimming again would hide
  // lines that the server considers the caller's baseline and break later diffs.
  let clientTruncated = false;
  if (!result.snapshotBudgetApplied && body.length > maxChars) {
    const end = body.lastIndexOf('\n', maxChars);
    body = end < 0 ? '(no complete lines fit the budget)' : body.slice(0, end);
    clientTruncated = true;
  }
  if (result.snapshotId) {
    body = `Snapshot: ${result.snapshotId}${result.baselineId ? `; baseline: ${result.baselineId}` : ''}\n${body}`;
  }
  if (typeof result.snapshotNextOffset === 'number') body += `\n(truncated — ${result.snapshotTotalChars} chars total, pass offset=${result.snapshotNextOffset} to continue)`;
  else if (result.snapshotTruncated || clientTruncated) body += '\n(truncated; narrow selector/depth or raise maxChars)';
  if (result.aiDepth) body += `\n(depth ${result.aiDepth}; set depth to override)`;
  return body;
}

/** Origin only: the path and query of the page the agent is on never go into a judgment from here. */
function safeOrigin(url: unknown): string {
  try { const u = new URL(String(url)); return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : ''; } catch { return ''; }
}

// Roles that are pure structural containers with no semantic value when unnamed
const NOISE_ROLES = new Set(['none', 'presentation', 'generic']);
const MAX_DEPTH = 20;

function formatSnapshotNode(node: Record<string, unknown>, indent = 0): string {
  if (!node || indent > MAX_DEPTH) return '';

  const role = (node.role as string) || 'generic';
  const children = node.children as Record<string, unknown>[] | undefined;
  const hasChildren = children && children.length > 0;

  // Skip pure noise nodes: unnamed container roles with no value and no children
  if (NOISE_ROLES.has(role) && !node.name && !node.value && !hasChildren) {
    return '';
  }

  const prefix = '  '.repeat(indent);
  const name = node.name ? ` "${node.name}"` : '';
  const value = node.value ? ` value="${node.value}"` : '';
  const desc = node.description ? ` (${node.description})` : '';
  const checked = node.checked !== undefined ? ` [${node.checked ? 'checked' : 'unchecked'}]` : '';
  const selected = node.selected ? ' [selected]' : '';
  const expanded = node.expanded !== undefined ? ` [${node.expanded ? 'expanded' : 'collapsed'}]` : '';
  const disabled = node.disabled ? ' [disabled]' : '';
  const focused = node.focused ? ' [focused]' : '';

  let line = `${prefix}${role}${name}${value}${desc}${checked}${selected}${expanded}${disabled}${focused}`;

  if (hasChildren) {
    const childLines = children
      .map(c => formatSnapshotNode(c, indent + 1))
      .filter(s => s.length > 0)
      .join('\n');
    if (childLines) line += '\n' + childLines;
  }

  return line;
}

type SnapshotMode = 'full' | 'interactive' | 'landmarks';
type SnapshotFormat = 'text' | 'json';

// Roles considered "interactive" for mode=interactive filtering.
const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'checkbox', 'combobox', 'menuitem', 'menuitemcheckbox',
  'menuitemradio', 'tab', 'radio', 'slider', 'switch', 'searchbox', 'spinbutton', 'option',
]);

// Roles considered "landmarks" for mode=landmarks filtering.
const LANDMARK_ROLES = new Set([
  'main', 'navigation', 'banner', 'contentinfo', 'complementary', 'region', 'form',
  'search', 'heading',
]);

function filterTree(
  node: Record<string, unknown>,
  mode: SnapshotMode,
  keep: (role: string) => boolean,
): Record<string, unknown> | null {
  if (!node) return null;
  const role = (node.role as string) || 'generic';
  const children = (node.children as Record<string, unknown>[] | undefined) || [];

  const keptChildren = children
    .map(c => filterTree(c, mode, keep))
    .filter((c): c is Record<string, unknown> => c !== null);

  if (keep(role)) return { ...node, children: keptChildren };
  // Hoist kept descendants through uninteresting parents
  if (keptChildren.length > 0) return { role: 'generic', name: '', children: keptChildren };
  return null;
}

// Exported so navigate/click/scroll can format an attached returnSnapshot consistently.
export function formatInlineSnapshot(
  result: Record<string, unknown>,
  opts: { mode?: SnapshotMode; format?: SnapshotFormat; maxChars?: number } = {}
): string {
  const mode: SnapshotMode = opts.mode || (result.mode as SnapshotMode) || 'full';
  const format: SnapshotFormat = opts.format || 'text';
  const maxChars = opts.maxChars && opts.maxChars > 0 ? opts.maxChars : 12000;

  if (mode === 'interactive') {
    const flat = (result.interactive as Array<Record<string, unknown>> | undefined) || [];
    if (format === 'json') {
      const body = JSON.stringify(flat);
      return body.length > maxChars ? body.slice(0, maxChars) + '\n... (truncated)' : body;
    }
    const lines = flat.map(h => {
      const role = h.role || 'generic';
      const label = h.ariaLabel || h.text || h.placeholder || '(unnamed)';
      const sel = h.selector ? ` → ${h.selector}${h.nth !== undefined ? ` [nth:${h.nth}]` : ''}` : '';
      return `- ${role}: "${String(label).slice(0, 60)}"${sel}`;
    });
    const body = lines.join('\n');
    return body.length > maxChars ? body.slice(0, maxChars) + '\n... (truncated)' : body;
  }

  const tree = result.snapshot as Record<string, unknown> | null | undefined;
  let working: Record<string, unknown> | null | undefined = tree;
  if (tree && mode === 'landmarks') {
    working = filterTree(tree, 'landmarks', r => LANDMARK_ROLES.has(r));
  }
  const formatted = working ? formatSnapshotNode(working) : '(empty page)';
  return formatted.length > maxChars ? formatted.slice(0, maxChars) + '\n... (truncated)' : formatted;
}

function flattenInteractive(node: Record<string, unknown>): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const role = (node.role as string) || '';
  if (INTERACTIVE_ROLES.has(role)) {
    const entry: Record<string, unknown> = { role, name: node.name || '' };
    if (node.value) entry.value = node.value;
    if (node.description) entry.description = node.description;
    if (node.checked !== undefined) entry.checked = node.checked;
    if (node.selected) entry.selected = true;
    if (node.disabled) entry.disabled = true;
    out.push(entry);
  }
  const children = (node.children as Record<string, unknown>[] | undefined) || [];
  for (const c of children) out.push(...flattenInteractive(c));
  return out;
}

export async function handleBrowserSnapshot(args: {
  selector?: string;
  mode?: 'ai' | SnapshotMode;
  depth?: number;
  diff?: boolean;
  baselineId?: string;
  force?: boolean;
  viewport?: boolean;
  maxChars?: number;
  offset?: number;
  intent?: string;
  format?: SnapshotFormat;
  sessionId?: string;
  tabId?: string;
}) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const mode = args.mode || 'ai';
  const intent = typeof args.intent === 'string' ? args.intent.trim() : '';
  const rank = mode === 'ai' && intent.length > 0 && assist.assistAvailable('browser-target');
  const format: SnapshotFormat = args.format || 'text';
  const maxChars = args.maxChars && args.maxChars > 0 ? args.maxChars : 30000;

  const result = await ni.snapshot(resolved.sessionId, args.selector, resolved.tabId, {
    mode,
    viewport: args.viewport,
    depth: args.depth,
    diff: args.diff,
    baselineId: args.baselineId,
    force: args.force,
    ...(mode === 'ai' && { maxChars }),
    ...(mode === 'ai' && args.offset !== undefined && { offset: args.offset }),
    // Ranking needs every ref of this capture even when only a diff or "unchanged" is shown.
    ...(rank && { includeFullText: true }),
  });
  if (result.error) return text(`Snapshot failed: ${result.error}`);

  if (mode === 'ai') {
    let msg = `Page: ${result.url}\nTitle: "${result.title}"\n`;
    if (args.selector) msg += `Scope: ${args.selector}\n`;
    msg += '\n' + formatAiSnapshotBody(result, maxChars);
    if (args.offset && result.snapshotOffset === undefined) msg += '\n(offset is not supported by this browser backend: the snapshot starts at the top. Narrow it with selector, or read the page with browser_content.)';
    if (rank) {
      // The refs ranked are the ones this capture minted; a second capture would replace them.
      const delivered = typeof result.snapshotFullText === 'string' ? result.snapshotFullText : typeof result.snapshotText === 'string' && !result.snapshotIsDiff ? result.snapshotText : '';
      const line = delivered ? await assist.rankSnapshotRefs(delivered, intent, { origin: safeOrigin(result.url) }) : '';
      if (line) msg += `\n\n${line}`;
    }
    return text(msg);
  }

  const tree = result.snapshot as Record<string, unknown> | null;

  // mode=interactive with format=json uses the server-provided flat list if present,
  // otherwise derives it from the tree.
  if (mode === 'interactive' && format === 'json') {
    const flat = (result.interactive as Array<Record<string, unknown>> | undefined)
      || (tree ? flattenInteractive(tree) : []);
    const body = JSON.stringify(flat);
    let msg = `Page: ${result.url}\nTitle: "${result.title}"\nMode: interactive (json)\nCount: ${flat.length}\n\n${body}`;
    if (msg.length > maxChars) msg = msg.slice(0, maxChars) + '\n... (truncated — lower maxChars or use selector)';
    return text(msg);
  }

  // mode=interactive with format=text: the server returns a flat `interactive` list
  // (snapshot tree is null) — render it as one line per element with selector hints.
  if (mode === 'interactive' && !tree && Array.isArray(result.interactive)) {
    const flat = result.interactive as Array<Record<string, unknown>>;
    const lines = flat.map(h => {
      const label = h.ariaLabel || h.text || h.placeholder || '(unnamed)';
      const sel = h.selector ? ` → ${h.selector}${h.nth !== undefined ? ` [nth:${h.nth}]` : ''}` : '';
      return `- ${h.role || 'generic'}: "${String(label).slice(0, 60)}"${sel}`;
    });
    let msg = `Page: ${result.url}\nTitle: "${result.title}"\nMode: interactive\nCount: ${flat.length}\n\n${lines.join('\n') || '(no interactive elements)'}`;
    if (msg.length > maxChars) msg = msg.slice(0, maxChars) + '\n... (truncated — lower maxChars or use selector)';
    return text(msg);
  }

  let working: Record<string, unknown> | null = tree;
  if (tree && mode === 'interactive') {
    working = filterTree(tree, 'interactive', r => INTERACTIVE_ROLES.has(r));
  } else if (tree && mode === 'landmarks') {
    working = filterTree(tree, 'landmarks', r => LANDMARK_ROLES.has(r));
  }

  const formatted = working ? formatSnapshotNode(working) : '(empty page)';

  let msg = `Page: ${result.url}\nTitle: "${result.title}"\n`;
  if (args.selector) msg += `Scope: ${args.selector}\n`;
  if (mode !== 'full') msg += `Mode: ${mode}\n`;
  if (args.viewport) msg += `Viewport-filtered\n`;
  msg += '\n' + formatted;

  if (msg.length > maxChars) {
    msg = msg.slice(0, maxChars) + '\n... (truncated — narrow scope, lower maxChars, or use mode="interactive")';
  }

  return text(msg);
}

// ── browser_content ──

export const browserContentSchema = {
  selector: z.string().optional().describe('Read one article or result container instead of the whole page. Must match exactly one element.'),
  format: z.enum(['text', 'markdown']).optional().default('text').describe(
    'Output format. "text" = raw innerText. "markdown" = clean markdown (headings/links/lists, nav/footer/ads stripped) — better for LLM consumption.'
  ),
  maxChars: z.coerce.number().int().positive().optional().describe('Max characters returned (default 20000). Response notes total size when truncated.'),
  offset: z.coerce.number().int().nonnegative().optional().describe('Character offset to continue a previously truncated read.'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserContentDescription =
  'Get the content of the current page. Set format="markdown" for clean markdown with structure preserved — preferred for LLM consumption. Returns up to maxChars (default 20000); pass offset to page through long pages.';

const DEFAULT_CONTENT_MAX_CHARS = 20000;

export async function handleBrowserContent(args: { selector?: string; format?: string; maxChars?: number; offset?: number; sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const pageOpts = {
    selector: args.selector,
    maxChars: args.maxChars && args.maxChars > 0 ? args.maxChars : DEFAULT_CONTENT_MAX_CHARS,
    offset: args.offset && args.offset > 0 ? args.offset : undefined,
  };

  if (args.format === 'markdown') {
    const result = await ni.getMarkdown(resolved.sessionId, resolved.tabId, pageOpts);
    if (result.error) return text(`Markdown extraction failed: ${result.error}`);

    let msg = `URL: ${result.url}\nTitle: "${result.title}"\nTokens: ~${result.tokens}\n\n`;
    msg += (result.markdown as string) || '(empty page)';
    return text(msg);
  }

  // Default: plain text
  const result = await ni.getContent(resolved.sessionId, resolved.tabId, pageOpts);
  if (result.error) return text(`Content failed: ${result.error}`);

  let msg = `URL: ${result.url}\nTitle: "${result.title}"\n\n`;
  msg += (result.text as string) || '(empty page)';

  return text(msg);
}

// ── browser_screenshot ──

export const browserScreenshotSchema = {
  width: z.coerce.number().int().min(100).max(4096).optional().describe('Viewport width in CSS px for this capture only, e.g. 375, 768 and 1440 for breakpoints. Emulated on the tab (mobile below 768) and reset right after.'),
  height: z.coerce.number().int().min(100).max(4096).optional().describe('Viewport height in CSS px for this capture only (default: the current height).'),
  fullPage: coerceBoolean().optional().describe('Capture the whole scrollable page instead of the viewport.'),
  format: z.enum(['png', 'jpeg']).optional().describe('Image format. Default: JPEG for the returned image, PNG for a saved file.'),
  save: coerceBoolean().optional().describe('Also save the full-resolution image as a file (default folder ~/.synabun/data/media/screenshots/<date>/) and return its path.'),
  path: z.string().optional().describe('Absolute .png / .jpg / .jpeg file to save to, inside a registered project or the screenshots folder (implies save). Parent folders are created; only an existing image is ever replaced.'),
  maxWidth: z.coerce.number().int().min(0).optional().describe('Downscale the returned image to this width in px (default 1024). 0 = native resolution. A saved file is always full resolution.'),
  quality: z.coerce.number().int().min(10).max(100).optional().describe('JPEG quality 10-100 (default 60 for the returned image, 90 for a saved JPEG).'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserScreenshotDescription =
  'Take a screenshot of the current page (localhost pages included): the viewport as JPEG, downscaled to 1024 px wide, by default. ' +
  'For visual QA pass width/height (breakpoints 375 / 768 / 1440 — emulated for this capture only), fullPage for the whole page, and save or path to write a PNG and get its path. ' +
  'Prefer browser_snapshot to read structure; it is far more token-efficient.';

export async function handleBrowserScreenshot(args: {
  width?: number;
  height?: number;
  fullPage?: boolean;
  format?: 'png' | 'jpeg';
  save?: boolean;
  path?: string;
  maxWidth?: number;
  quality?: number;
  sessionId?: string;
  tabId?: string;
}) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.screenshot(resolved.sessionId, resolved.tabId, {
    maxWidth: args.maxWidth,
    quality: args.quality,
    width: args.width,
    height: args.height,
    fullPage: args.fullPage,
    format: args.format,
    save: args.save,
    path: args.path,
  });
  if (result.error) return text(`Screenshot failed: ${result.error}`);

  const details: string[] = [];
  if (typeof result.width === 'number' && typeof result.height === 'number') details.push(`${result.width}×${result.height}`);
  const viewport = result.viewport as { width?: number; height?: number } | undefined;
  if (viewport?.width) details.push(`viewport ${viewport.width}×${viewport.height}`);
  if (result.fullPage) details.push(result.truncated ? 'full page, cut at the capture limit' : 'full page');
  let msg = `Screenshot of ${result.url} — "${result.title}"${details.length ? ` (${details.join(', ')})` : ''}`;
  if (typeof result.savedPath === 'string') msg += `\nSaved: ${result.savedPath}`;
  // The tab was closed (its viewport was not confirmed restored after the capture).
  if (typeof result.notice === 'string') msg += `\n${result.notice}`;
  return {
    content: [
      ...text(msg).content,
      ...image(result.data as string, typeof result.mime === 'string' ? result.mime : 'image/jpeg').content,
    ],
  };
}

// ── browser_console ──

export const browserConsoleSchema = {
  level: z.enum(['all', 'error', 'warning', 'info', 'log']).optional().describe('Lowest level to return; each level includes the more severe ones (error < warning < info < log). Default "all". Uncaught page errors count as errors.'),
  since: z.coerce.string().optional().describe('Only entries after this time (ISO timestamp or epoch ms), e.g. the "latest" value of a previous call.'),
  limit: z.coerce.number().int().min(1).max(200).optional().describe('Return at most this many of the newest matching entries (default 50).'),
  clear: coerceBoolean().optional().describe('Empty the tab\'s buffer after reading, so the next call shows only new entries.'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserConsoleDescription =
  'Read the current tab\'s console messages and uncaught page errors (the last 200, kept from when SynaBun opened the tab), localhost pages included. ' +
  'Use level "error" to check a page for errors, and clear or since to see only what a reload or an action produced.';

type ConsoleEntry = { kind?: string; level?: string; type?: string; text?: string; message?: string; stack?: string | null; location?: string | null; popup?: string | null; at?: string };

function formatConsoleEntry(entry: ConsoleEntry): string {
  const time = typeof entry.at === 'string' ? entry.at.slice(11, 23) : '';
  // A popup this tab opened (popups are not tabs of their own here).
  const popup = typeof entry.popup === 'string' ? `[popup ${entry.popup}] ` : '';
  if (entry.kind === 'pageerror') {
    const stack = entry.stack && entry.stack !== entry.message ? `\n    ${entry.stack.split('\n').slice(1, 6).map(line => line.trim()).join('\n    ')}` : '';
    return `[${time}] ${popup}page error  ${entry.message || ''}${stack}`;
  }
  const where = entry.location ? `  (${entry.location})` : '';
  return `[${time}] ${popup}${entry.level || 'log'}  ${entry.text || ''}${where}`;
}

export async function handleBrowserConsole(args: {
  level?: 'all' | 'error' | 'warning' | 'info' | 'log';
  since?: string;
  limit?: number;
  clear?: boolean;
  sessionId?: string;
  tabId?: string;
}) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.consoleMessages(resolved.sessionId, resolved.tabId, {
    level: args.level,
    since: args.since,
    limit: args.limit,
    clear: args.clear,
  });
  if (result.error) return text(`Console read failed: ${result.error}`);

  const entries = (Array.isArray(result.entries) ? result.entries : []) as ConsoleEntry[];
  const level = args.level && args.level !== 'all' ? ` at level ${args.level} or above` : '';
  let msg = `Console of ${result.url} — "${result.title}"\n`;
  if (result.attached === false) {
    msg += 'SynaBun was not recording this tab yet; it records from now on. Reload the page and call browser_console again.';
    return text(msg);
  }
  const matched = typeof result.matched === 'number' ? result.matched : entries.length;
  msg += entries.length
    ? `${entries.length === matched ? matched : `${entries.length} newest of ${matched}`} entr${matched === 1 ? 'y' : 'ies'}${level}:\n${entries.map(formatConsoleEntry).join('\n')}`
    : `No entries${level}${args.since ? ` after ${args.since}` : ''}.`;
  if (typeof result.dropped === 'number' && result.dropped > 0) msg += `\n(${result.dropped} older entries were dropped: the buffer keeps the last 200.)`;
  if (typeof result.latest === 'string') msg += `\nlatest: ${result.latest}`;
  if (result.cleared) msg += '\nThe buffer was cleared.';
  return text(msg);
}

// ── Paged extraction (scroll → extract → merge → dedupe in ONE tool call) ──
// V2 performs the full cycle in one server operation, avoiding per-round HTTP
// requests and returning only the requested data to the model.

const pagedExtractorFields = {
  scrolls: z.coerce.number().int().min(0).max(10).optional().describe('Auto-scroll up to N times, extracting + deduping after each (default 0 = current view only). Stops early at minItems or end of feed.'),
  minItems: z.coerce.number().int().positive().optional().describe('Stop scrolling once this many unique items are collected.'),
  maxItems: z.coerce.number().int().positive().optional().describe('Cap on returned items (default 50).'),
  fields: z.array(z.string().min(1)).min(1).optional().describe('Return only these fields; identity deduplication still uses the full items.'),
  maxChars: z.coerce.number().int().min(2).optional().describe('Cap the JSON items in characters, keeping complete items. Defaults to no additional character cap.'),
  timeoutMs: z.coerce.number().int().positive().max(30000).optional().describe('Total extraction deadline with browser V2 enabled (default 15000ms).'),
};

interface PagedArgs { scrolls?: number; minItems?: number; maxItems?: number; fields?: string[]; maxChars?: number; timeoutMs?: number }

interface PagedOpts extends PagedArgs {
  extractor?: string;         // the extension's fixed reader for this script (EXTENSION_READER_SOURCES)
  dedupeKeys: string[];       // first non-null field is the item identity
  scrollTarget?: string;      // JS expression resolving the scroll container (default: window)
  scrollDistance?: number;    // default 1200
  scrollDirection?: 1 | -1;   // -1 scrolls up (e.g. WhatsApp message history)
  settleMs?: number;          // default 900
  scrollIfEmpty?: boolean;    // grant one scroll round when the first extraction is empty
}

interface PagedResult {
  items: Array<Record<string, unknown>>;
  /** The distinct `type` of the returned items, read before `fields` projected them (null: no string type). */
  types?: Array<string | null>;
  raw: number;
  scrollsUsed: number;
  truncated: boolean;
  partial?: boolean;
  stopReason?: string;
  failureReason?: string;
  budgetReason?: string;
}

async function runPagedExtractor(
  sessionId: string,
  tabId: string | undefined,
  script: string,
  opts: PagedOpts
): Promise<PagedResult | { error: string }> {
  if (ni.isBrowserV2Enabled()) {
    const result = await ni.extract(sessionId, script, tabId, opts);
    if (result.error) return { error: result.error };
    const res = result as unknown as PagedResult;
    if (!Array.isArray(res.items)) return { error: 'Invalid extraction response: items are missing.' };
    if (res.items.length === 0 && res.budgetReason === 'max_chars') return { error: 'maxChars is too small for the first complete item. Increase maxChars or select fewer fields.' };
    return res;
  }
  const scrolls = Math.min(Math.max(opts.scrolls ?? 0, 0), 10);
  const maxItems = opts.maxItems && opts.maxItems > 0 ? opts.maxItems : 50;
  const distance = (opts.scrollDistance ?? 1200) * (opts.scrollDirection ?? 1);
  const settleMs = opts.settleMs ?? 900;

  const itemKey = (item: Record<string, unknown>): string => {
    for (const k of opts.dedupeKeys) {
      const v = item[k];
      if (v) return `${k}:${v}`;
    }
    return JSON.stringify(item);
  };

  const collected = new Map<string, Record<string, unknown>>();
  let raw = 0;
  let scrollsUsed = 0;
  let dryRounds = 0;
  let bonusRounds = 0;
  let failureReason: string | undefined;
  let stopReason = 'scroll_limit';

  for (let round = 0; ; round++) {
    const result = await ni.evaluate(sessionId, script, tabId);
    if (result.error) {
      if (collected.size > 0) { failureReason = result.error; stopReason = 'extraction_error'; break; }
      return { error: result.error };
    }
    const items = Array.isArray(result.result) ? (result.result as Array<Record<string, unknown>>) : [];
    raw += items.length;
    const before = collected.size;
    for (const item of items) {
      const key = itemKey(item);
      if (!collected.has(key)) collected.set(key, item);
    }
    if (opts.minItems && collected.size >= opts.minItems) { stopReason = 'min_items'; break; }
    if (collected.size >= maxItems) { stopReason = 'max_items'; break; }
    // Some feeds (Facebook groups/Pages) virtualize content in only after a scroll, so
    // a fresh page can extract empty. Grant one bonus scroll round in that case.
    if (opts.scrollIfEmpty && round === 0 && collected.size === 0) bonusRounds = 1;
    if (round >= scrolls + bonusRounds) break;
    dryRounds = collected.size > before ? 0 : dryRounds + 1;
    if (dryRounds >= 2) { stopReason = 'end_of_feed'; break; }
    const scrollExpr = opts.scrollTarget
      ? `(() => { const el = ${opts.scrollTarget}; if (el) el.scrollBy(0, ${distance}); return true; })()`
      : `window.scrollBy(0, ${distance}); true`;
    const scrolled = await ni.evaluate(sessionId, scrollExpr, tabId);
    if (scrolled.error) {
      if (!collected.size) return { error: scrolled.error };
      failureReason = scrolled.error; stopReason = 'extraction_error'; break;
    }
    scrollsUsed++;
    // Jitter the settle so the scroll cadence is not a fixed, fingerprintable
    // interval (~0.8x–1.5x of base). Floor keeps slow feeds readable.
    const jittered = Math.round(settleMs * (0.8 + Math.random() * 0.7));
    await new Promise(r => setTimeout(r, Math.max(250, jittered)));
  }

  const all = [...collected.values()];
  const items: Array<Record<string, unknown>> = [];
  const types = new Set<string | null>();
  let chars = 2;
  let budgetReason: string | undefined;
  for (const item of all) {
    if (items.length >= maxItems) { budgetReason = 'max_items'; break; }
    const value = opts.fields ? Object.fromEntries(opts.fields.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]])) : item;
    const size = JSON.stringify(value).length + (items.length ? 1 : 0);
    if (opts.maxChars !== undefined && chars + size > opts.maxChars) { budgetReason = 'max_chars'; break; }
    items.push(value); chars += size;
    types.add(typeof item.type === 'string' ? item.type : null);
  }
  if (items.length === 0 && budgetReason === 'max_chars') return { error: 'maxChars is too small for the first complete item. Increase maxChars or select fewer fields.' };
  return { items, types: [...types], raw, scrollsUsed, truncated: items.length < all.length, partial: !!failureReason, stopReason: budgetReason || stopReason, failureReason, budgetReason };
}

/**
 * Whether every returned item is of `type`, decided on the items before `fields` projected them
 * (`types`, from the server or the local loop). A server from before `types` answers from the
 * projected items, where a projection without `type` reads as untyped.
 */
function extractedTypesAre(res: PagedResult, type: string): boolean {
  if (res.items.length === 0) return false;
  if (Array.isArray(res.types)) return res.types.length > 0 && res.types.every(t => t === type);
  return res.items.every(item => item.type === type);
}

/**
 * An extractor found nothing. Its own message stays the first line, word for word; when a
 * page-state judgment is available it adds why — still loading, a sign-in or verification wall,
 * a consent dialog, a rendered error, the wrong surface, or a page that really is empty.
 * Populated results never come through here, and the maxChars budget error returns before it.
 */
async function emptyExtraction(resolved: { sessionId: string; tabId?: string }, tool: string, expectedSurface: string, message: string) {
  const diagnosis = await assist.diagnoseEmptyExtraction(resolved.sessionId, resolved.tabId, { tool, expectedSurface }).catch(() => '');
  return text(diagnosis ? `${message}\n${diagnosis}` : message);
}

// Compact single-line JSON: pretty-printing buys a model nothing and costs ~25-35%.
function formatExtraction(noun: string, res: PagedResult): string {
  const extras: string[] = [];
  if (res.raw > res.items.length) extras.push(`${res.truncated ? 'selected' : 'deduped'} from ${res.raw} raw`);
  if (res.scrollsUsed > 0) extras.push(`${res.scrollsUsed} scroll(s)`);
  if (res.stopReason) extras.push(`stopped: ${res.stopReason}`);
  let msg = `${res.items.length} ${noun}(s)${extras.length ? ` (${extras.join(', ')})` : ''}:\n\n${JSON.stringify(res.items)}`;
  if (res.truncated) msg += `\n\n(capped at ${res.budgetReason === 'max_chars' ? 'maxChars — increase it or select fewer fields' : 'maxItems — increase it to return more items'}; complete items preserved)`;
  if (res.partial) msg += `\n\nPartial results: ${res.failureReason || 'extraction ended before completion'}`;
  return msg;
}

// Finds the nearest scrollable ancestor of a node — used for panes without stable
// container selectors (WhatsApp message history).
const SCROLLABLE_ANCESTOR = (innerSelector: string) =>
  `(() => { let el = document.querySelector('${innerSelector}'); while (el && el.scrollHeight <= el.clientHeight + 10) el = el.parentElement; return el; })()`;

// ── browser_extract_tweets ──

// One expression, DOM queries only (no eval, innerHTML or script insertion): the server embeds
// it in the page functions of the paged extraction, which x.com's CSP ('script-src' without
// 'unsafe-eval') must not be able to refuse. Exported for the fixture test
// (neural-interface/tests/x-extractor.browser.mjs) that runs it against X-shaped pages.
export const TWEET_EXTRACTOR_SCRIPT = `
(() => {
  // X's newer layout shows only relative text ("58m", "Dec 12") and no <time>: the
  // status id is a snowflake whose top bits are ms since 2010-11-04T01:42:54.657Z.
  const postTime = (timeEl, url) => {
    const datetime = timeEl?.getAttribute('datetime');
    if (datetime) return datetime;
    const id = /\\/status\\/(\\d{15,20})(?:[/?#]|$)/.exec(url || '')?.[1];
    if (!id || typeof BigInt !== 'function') return null;
    const ms = Number((BigInt(id) >> BigInt(22)) + BigInt(1288834974657));
    return ms > 1288834974657 && ms < Date.now() + 86400000 ? new Date(ms).toISOString() : null;
  };
  // The newer timeline renders plain articles. Only trust the author's own
  // status permalink, never a quote, a link in the body or an analytics URL.
  const articlePost = el => {
    if (!/^(?:www\\.|mobile\\.)?(?:x|twitter)\\.com$/i.test(location.hostname)) return null;
    const own = selector => Array.from(el.querySelectorAll(selector)).filter(node =>
      node.closest('article, div[role="link"]') === el);
    const links = own('a[href]').filter(a => a.href.startsWith(location.origin + '/'));
    const profile = links.find(a => /^\\/\\w{1,15}$/.test(a.pathname) &&
      a.innerText.trim().toLowerCase() === '@' + a.pathname.slice(1).toLowerCase());
    if (!profile) return null;
    const path = profile.pathname.toLowerCase();
    const status = links.find(a => a.closest('article, div[lang]') === el &&
      /^\\/\\w{1,15}\\/status\\/\\d+$/.test(a.pathname) && a.pathname.toLowerCase().startsWith(path + '/status/'));
    if (!status) return null;
    const name = links.find(a => a.pathname.toLowerCase() === path && a.innerText.trim() && !a.innerText.trim().startsWith('@'));
    // Counts never depend on the interface language. The action bar marks each control with
    // data-engagement-action (reply, retweet, like, bookmark, share); without it, the bar's
    // first three buttons whose label starts with a number are reply, repost, like, in that
    // order in every locale. The number is the button's text ("2.7K") or the label's ("0 Replies").
    const buttons = own('button[aria-label]');
    const numbered = buttons.filter(b => /^\\s*\\d/.test(b.getAttribute('aria-label')));
    const count = (action, index) => {
      const button = buttons.find(b => b.closest('[data-engagement-action]')?.getAttribute('data-engagement-action') === action)
        || (own('[data-engagement-action]').length ? null : numbered.length >= 3 ? numbered[index] : null);
      if (!button) return null;
      const shown = button.innerText.trim();
      return /^\\d[\\d.,\\s]*[^\\s\\d.,]{0,3}$/.test(shown) ? shown : button.getAttribute('aria-label').match(/\\d[\\d.,]*/)?.[0] || null;
    };
    return {
      author: name?.innerText.trim() || null, handle: profile.innerText.trim(),
      text: (own('div[lang]').find(node => !node.closest('a')) || own('[id$="-text"]')[0])?.innerText || null,
      time: postTime(status.querySelector('time') || own('time')[0], status.pathname),
      url: location.origin + status.pathname,
      replies: count('reply', 0), reposts: count('retweet', 1), likes: count('like', 2),
      views: links.find(a => a.pathname === status.pathname + '/analytics')?.innerText.trim() || null,
    };
  };
  const tweets = Array.from(document.querySelectorAll('[data-testid="tweet"], article')).map(el => {
    if (el.parentElement?.closest('article, [data-testid="tweet"], aside, [role="complementary"]')) return null;
    if (!el.matches('[data-testid="tweet"]')) return articlePost(el);
    const userNameEl = el.querySelector('[data-testid="User-Name"]');
    const lines = userNameEl ? userNameEl.innerText.split('\\n').filter(Boolean) : [];
    const statusLink = el.querySelector('a[href*="/status/"]');
    return {
      author:  lines[0] || null,
      handle:  lines.find(l => l.startsWith('@')) || null,
      text:    el.querySelector('[data-testid="tweetText"]')?.innerText || null,
      time:    postTime(el.querySelector('time'), statusLink?.href),
      url:     statusLink ? statusLink.href : null,
      replies: el.querySelector('[data-testid="reply"] span[data-testid="app-text-transition-container"]')?.innerText || null,
      reposts: el.querySelector('[data-testid="retweet"] span[data-testid="app-text-transition-container"]')?.innerText || null,
      likes:   el.querySelector('[data-testid="like"] span[data-testid="app-text-transition-container"]')?.innerText || null,
      views:   el.querySelector('a[href*="/analytics"] span')?.innerText || null,
    };
  }).filter(Boolean);
  // Explore's tabs (trending, for-you, news, ...) list trends, not posts: say what is there.
  if (tweets.length || !/^\\/(explore|i\\/trends)(\\/|$)/.test(location.pathname)) return tweets;
  const rowText = row => (row?.innerText || '').split('\\n').map(s => s.trim()).filter(s => s && s !== '·');
  // The page's own column only: the sidebar's "What's happening" trends are never the answer. X's untagged layout
  // (2026-12) has no primaryColumn and no trend testid: the column is <main>, the sidebar an <aside> outside it, and a
  // trend is a link-like cell to its own search (data-href with src=trend_click), the sidebar's too.
  const column = document.querySelector('[data-testid="primaryColumn"]') || document.querySelector('main');
  const inColumn = sel => Array.from(column ? column.querySelectorAll(sel) : [])
    .filter(el => !el.closest('aside, [role="complementary"], [data-testid="sidebarColumn"]'));
  const tagged = inColumn('[data-testid="trend"]');
  const cells = tagged.length ? tagged : inColumn('div[role="link"][data-href*="src=trend_click"]');
  // A post count in any language: one number (its separators and decimal marks included) with a short word or two
  // around it, "66,1K posts", "12.300 Posts", "1.2万件のポスト". Never a label (a colon) and never two numbers.
  const postCount = /^[^\\p{Nd}:]{0,12}\\p{Nd}[\\p{Nd}.,\\s\\u00a0\\u202f\\u066b\\u066c]*[^\\p{Nd}:]{1,24}$/u;
  return cells.map((el, i) => {
    // A cell is rows: context (rank · category), name, an optional row linking another trend ("Assunto do momento:
    // Renata", "Trending with …"), an optional post count; the caret button is not one. Untagged, the rows are the
    // first block of two or more plain blocks with no button in it (the caret sits beside it).
    const box = el.matches('[data-testid="trend"]') ? el.firstElementChild : Array.from(el.querySelectorAll('div')).find(d =>
      d.children.length >= 2 && !d.querySelector('button') && Array.from(d.children).every(c => c.tagName === 'DIV'));
    const rows = Array.from(box?.children || []).filter(row => !row.querySelector('button'));
    // The context row's pieces (rank, category) are its children: read one by one, they never run together.
    const context = rows[0]?.children.length > 1 ? Array.from(rows[0].children).flatMap(rowText) : rowText(rows[0]);
    const rank = /^\\d+$/.test(context[0] || '') ? Number(context[0]) : null;
    const name = rowText(rows[1]).join(' ') || null;
    // The count is the last row after the name, and only when it reads as one: the row linking another trend sits
    // before it, and X leaves the count out of some cells, so a cell without one has none (null), never a neighbour's.
    const last = rows.length > 2 ? rows[rows.length - 1] : null;
    const count = last && !last.querySelector('a') ? rowText(last).join(' ') : '';
    return {
      type: 'trend',
      rank: rank ?? i + 1,
      category: (rank === null ? context : context.slice(1)).join(' ') || null,
      text: name,
      posts: postCount.test(count) ? count : null,
      url: name ? 'https://x.com/search?q=' + encodeURIComponent(name) + '&src=typed_query&f=live' : null,
    };
  });
})()
`.trim();

// Run only when the extractor returned nothing: counts the posts the page does show (top-level
// articles, tagged or not, holding a status permalink), whatever markup they use. A promoted
// post without a permalink is not counted. One expression, DOM queries only.
export const TWEET_PAGE_PROBE_SCRIPT = `
(() => ({
  posts: Array.from(document.querySelectorAll('article, [data-testid="tweet"]')).filter(el =>
    !el.parentElement?.closest('article, [data-testid="tweet"], aside, [role="complementary"]') &&
    Array.from(el.querySelectorAll('a[href]')).some(a => /^\\/\\w{1,15}\\/status\\/\\d+$/.test(a.pathname))).length,
}))()
`.trim();

export function unparsedTweetsMessage(posts: number): string {
  return `No tweets parsed: ${posts} post(s) are on the page, but the extractor could not read any of them. ` +
    'Scrolling or retrying will not help: X\'s markup has changed, or (in the Browser Bridge) the extension is older than this SynaBun and needs a reload. ' +
    'Report this as an extractor bug. Until it is fixed, read the posts with browser_evaluate: each article holds a permalink a[href] ending in /status/<id>.';
}

export const browserExtractTweetsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractTweetsDescription =
  'Extract visible tweets as structured JSON (author, handle, text, time, url, replies, reposts, likes, views). Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call (e.g. scrolls:3 minItems:30). Much faster than browser_snapshot for data harvesting. Navigate to x.com/search?q=%23hashtag&f=live first for latest-first hashtag results. ' +
  'An Explore tab (x.com/explore/tabs/trending, for-you, news) lists trends, not posts: there it returns the trends instead, {type:"trend", rank, category, text, posts, url} with url a latest-first search for the trend.';

export async function handleBrowserExtractTweets(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, TWEET_EXTRACTOR_SCRIPT, { extractor: 'x.tweets',
    ...args, dedupeKeys: ['url'],
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    // "Nothing on the page" and "posts the extractor could not read" need different next steps:
    // scrolling helps the first and never the second.
    let posts: unknown;
    try { posts = ((await ni.evaluate(resolved.sessionId, TWEET_PAGE_PROBE_SCRIPT, resolved.tabId))?.result as { posts?: unknown } | undefined)?.posts; } catch { /* no probe: the generic answer */ }
    if (typeof posts === 'number' && posts > 0) return text(unparsedTweetsMessage(posts));
    return emptyExtraction(resolved, 'browser_extract_tweets', 'an X/Twitter timeline, profile or search results page', 'No tweets found. Try browser_scroll (or pass scrolls:2) then retry.');
  }

  return text(formatExtraction(extractedTypesAre(res, 'trend') ? 'trend' : 'tweet', res));
}

// ── browser_x_compose_state ──
// Read-only structured read of the X composer so a loop branches on fields instead of
// eyeballing a screenshot. The detection script lives in neural-interface/lib/x-compose-state.js
// (Browser Bridge 1.9.0 runs the same text as its reader `x.compose_state`); the loop publish gate
// that shares it is server-side (neural-interface/server.js, SynaBun's own browser only). This tool
// just forwards to the /x-compose-state endpoint.

export const browserXComposeStateSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserXComposeStateDescription =
  'Inspect the X/Twitter compose surface in ONE call (read-only). Returns composerOpen, editorSelector (the active editor for browser_type), composerText, charCount, overLimit. ' +
  'quoteCard {present, type:"quote"|"link"|"none", author, handle, text, url} — type "quote" means a real embedded quoted-tweet card rendered (safe to post a quote), "link" means only a plain link-preview card (posting would publish a bare reply — do NOT post; fix the status URL or skip the target), "none" means nothing embedded; a status URL in the body without a quote card is always recommendedAction "fix-quote-url"; ' +
  'submitButton {testid:"tweetButtonInline"|"tweetButton"|null, present, enabled, selector}. Use only the returned selector. New X forms have no testid and are recognised in any interface language. ' +
  'isModal (the glitchy centered reply dialog is open — close it and retry inline), composerCount (>1 ⇒ pass nthMatch to disambiguate the two reply textareas), hasStaleDraft (duplicated/garbled leftover text — discard and reopen), warnings[]; and ' +
  'recommendedAction {submit|type|open-composer|fix-quote-url|trim-text|unknown} — the deterministic next step. ' +
  'QUOTE flow: navigate x.com/compose/post, browser_type the full status URL into editorSelector, call this probe, post via submitButton.selector ONLY if quoteCard.type==="quote". ' +
  'REPLY flow: click the reply icon, call this probe, if isModal close it and retry inline, type, post via submitButton.selector. ' +
  'After submitting, re-call this probe (composer should have cleared) and confirm with browser_extract_tweets on the author profile /with_replies (a NEW, higher status id = published). ' +
  'In SynaBun\'s own browser (MoreLogin/Playwright) a server-side gate ALSO blocks a loop tab\'s submit click when a status URL is in the body but quoteCard.type!=="quote" (response carries quoteGuard), so a quote cannot misfire into a bare reply. In Browser Bridge (the owner\'s everyday browser) the same gate checks a loop tab\'s submit click from Bridge 1.10.0 on (with an older Bridge that click is refused outright, quoteGuard); a loop tab\'s Enter press on X is refused with every version, so post via submitButton.selector. This probe needs Bridge 1.9.0 or later there. Read-only — never types or clicks. ' +
  'When recommendedAction is "unknown" or warnings[] is non-empty, an additive `judgment` {advisory:true, state, confidence, suggestedControl?, note} may appear: a Jev reading of the ambiguous probe built from booleans and counts only (never the composer text or the quoted post). It never changes the fields above; re-probe after acting on it.';

export async function handleBrowserXComposeState(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.xComposeState(resolved.sessionId, resolved.tabId);
  if (result.error) return text(`X compose state probe failed: ${result.error}`);

  // Only when the probe could not decide. Jev sees booleans, counts and button names — never composerText or the quoted post.
  const judgment = await assist.judgeComposer('x', result.result, resolved.sessionId, resolved.tabId).catch(() => null);
  return text(JSON.stringify(judgment && result.result && typeof result.result === 'object' ? { ...(result.result as Record<string, unknown>), judgment } : result.result));
}

// ── browser_extract_fb_posts ──

const FB_POST_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('[role="article"]')).map(el => {
  const h2Link = el.querySelector('h2 a, h3 a, h4 a, strong a');
  const timeLink = el.querySelector('a[href*="?__cft__"], a[href*="/posts/"], a[href*="/permalink/"]');
  const abbr = el.querySelector('abbr[title], abbr[data-utime]');
  const textEl = el.querySelector('[data-ad-comet-preview="message"], [data-ad-preview="message"]');
  const reactEl = el.querySelector('[aria-label*="reaction"], [aria-label*="reação"], [aria-label*="tepki"]');
  return {
    author: h2Link ? h2Link.textContent.trim() : null,
    authorUrl: h2Link ? h2Link.href : null,
    text: textEl ? textEl.innerText.trim() : (el.querySelector('[dir="auto"]')?.innerText?.trim() || null),
    time: abbr ? (abbr.getAttribute('title') || abbr.textContent.trim()) : (timeLink ? timeLink.textContent.trim() : null),
    postUrl: timeLink ? timeLink.href : null,
    reactions: reactEl ? reactEl.getAttribute('aria-label') : null,
  };
}).filter(p => p.author || p.text)
`.trim();

export const browserExtractFbPostsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractFbPostsDescription =
  'Extract visible Facebook posts as structured JSON (author, authorUrl, text, time, postUrl, reactions). ' +
  'Works on group feeds and Pages. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Much faster than browser_snapshot for data harvesting from Facebook.';

export async function handleBrowserExtractFbPosts(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, FB_POST_EXTRACTOR_SCRIPT, { extractor: 'fb.posts',
    ...args, dedupeKeys: ['postUrl'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_fb_posts', 'a Facebook feed, group or Page with posts', 'No posts found even after an auto-scroll. The feed may still be loading — retry with scrolls:3.');
  }

  return text(formatExtraction('post', res));
}

// ── browser_fb_composer_state ──

// Single locale-tolerant probe that replaces the ad-hoc inline browser_evaluate recon
// every Facebook posting loop used to re-send each iteration. Returns modal state, the
// real (non-search/non-stale) composer candidates scoped to inline vs dialog, the submit
// button scoped to the active composer, and a coarse submission state for verification.
// Prefers role + aria + visibility over translated UI strings (account UI may be PT even
// inside EN/FR/ES groups). Read-only: it inspects, it never types or clicks.
const FB_COMPOSER_STATE_SCRIPT = `
(() => {
  // Submit-button labels. PT-BR group composer uses "Postar" (NOT "Publicar"); German
  // approval groups use "Senden"/"Veröffentlichen"/"Zur Genehmigung senden" — those gaps are
  // why the probe used to return submitButton:null and the agent stalled on the modal.
  const PUB = ['publicar','postar','post','paylaş','publier','posten','pubblica','opublikuj','publiceren','plaatsen','veröffentlichen','senden','an gruppe senden','zur genehmigung senden','zur bestätigung senden'];
  // Buttons that may CONTAIN a publish token but are NOT the submit action ("Add to your
  // post" / "Zu deinem Beitrag hinzufügen" / "Report post"). Used to guard substring matching.
  // Includes paid-promotion verbs (boost/turbinar/impulsionar/promote) so the submit
  // detection + footer-button heuristic can NEVER select Facebook's "Boost post" /
  // "Turbinar publicação" button as the post action. SynaBun posts organically only.
  const NOT_SUBMIT = ['add to','adicionar','zu deinem','hinzufügen','ajouter','añadir','your post','seu post','tu publicación','report','denunciar','signaler','melden','share','compartil','teilen','foto','photo','vídeo','video','emoji','gif','sticker','boost','turbinar','impulsionar','promote','promover','promocionar','promouvoir','anuncie','advertise','bewerben'];
  const PERSONAL = ["what's on your mind","no que você está pensando","qué estás pensando","à quoi pensez-vous","woran denkst du","a cosa stai pensando"];
  const COMMENT = ['comente como','comment as','yorum yap','commenter en tant','kommentieren als','comenta como','escreva um comentário','write a comment'];
  // Create-post trigger phrases (the div[role=button] you click to OPEN the composer dialog).
  const TRIGGER = ['escreva algo','write something','no que você está pensando',"what's on your mind",'bir şeyler yaz','exprime-toi','écrivez quelque chose','schreib etwas','escribe algo','crie um post','crie uma publicação','criar publicação','comece uma publicação','publique algo'];
  const PENDING = ['pending approval','will be reviewed','aguardando aprovação','será revisado','en attente d','zur überprüfung','pendiente de aprobación','in attesa di approvazione'];
  const FAILED = ['something went wrong','algo deu errado','tente novamente','try again','unable to post','não foi possível publicar','une erreur s','etwas ist sch'];
  const CREATE_HEADING = ['create post','criar publicação','criar post','créer une publication','beitrag erstellen','crear publicación','crea post'];
  const lc = s => (s || '').toLowerCase();
  // Visible = has real box AND not hidden. Guards against FB's permanent 0x0 hidden dialogs
  // (e.g. the always-present Notifications [role="dialog"]) faking modal.open.
  const visEl = el => { if (!el) return false; const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 8 && r.height > 8 && cs.visibility !== 'hidden' && cs.display !== 'none' && el.getAttribute('aria-hidden') !== 'true'; };
  const vis = el => { const r = el.getBoundingClientRect(); return r.width > 100 && r.height > 20 && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none'; };

  // Pick the POSTING dialog: visible only, prefer one that contains a composer or whose
  // heading is a create-post heading. Never select hidden/notifications/menu dialogs.
  const allDialogs = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visEl);
  const scoreDialog = d => {
    const heading = lc(d.querySelector('h2, [role="heading"]')?.innerText || '');
    const hasComposer = !!d.querySelector('[role="textbox"], [contenteditable="true"]');
    const isCreate = CREATE_HEADING.some(h => heading.includes(h));
    return (hasComposer ? 2 : 0) + (isCreate ? 1 : 0);
  };
  const dialog = allDialogs.slice().sort((a, b) => scoreDialog(b) - scoreDialog(a)).find(d => scoreDialog(d) > 0) || null;
  const modal = {
    open: !!dialog,
    title: dialog ? lc(dialog.querySelector('h2, [role="heading"]')?.innerText || '').slice(0, 80) : null,
    closeSelector: dialog ? '[role="dialog"] [aria-label="Close"], [role="dialog"] [aria-label="Fechar"], [role="dialog"] [aria-label="Fermer"], [role="dialog"] [aria-label="Cerrar"], [role="dialog"] [aria-label="Schließen"]' : null,
    containsComposer: dialog ? !!dialog.querySelector('[role="textbox"], [contenteditable="true"]') : false
  };

  const boxes = [...document.querySelectorAll('[role="textbox"], div[contenteditable="true"]')];
  let composers = boxes.map((el, index) => {
    const r = el.getBoundingClientRect();
    const inDialog = !!el.closest('[role="dialog"], [aria-modal="true"]');
    const label = el.getAttribute('aria-label') || '';
    const placeholder = el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '';
    const text = (el.innerText || '').slice(0, 120);
    const ctx = lc(label + ' ' + placeholder + ' ' + text);
    const isSearch = ctx.includes('search') || ctx.includes('pesquis') || ctx.includes('buscar') || ctx.includes('recherch');
    const isComment = COMMENT.some(p => ctx.includes(p));
    return {
      index, scope: inDialog ? 'dialog' : 'inline', inDialog,
      visible: vis(el),
      isSearch, isComment,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      text, ariaLabel: label, placeholder,
      isPersonalProfile: PERSONAL.some(p => ctx.includes(p)),
      // A comment box is NOT a post composer; never type a post into it.
      isPostComposer: !isSearch && !isComment && !PERSONAL.some(p => ctx.includes(p)),
      suggestedSelector: inDialog ? '[role="dialog"] [role="textbox"]' : '[role="main"] [role="textbox"]'
    };
  }).filter(c => !c.isSearch);

  // Create-post TRIGGER (the button to OPEN the composer). Reported so a loop on a bare
  // feed knows what to click first — the probe can only see textboxes that already exist.
  const triggerEl = [...document.querySelectorAll('[role="main"] [role="button"], [role="main"] div[role="button"]')]
    .find(b => { const t = lc(b.innerText); return TRIGGER.some(p => t.includes(p)) && vis(b) && !b.closest('[role="article"]'); });
  const trigger = triggerEl ? {
    found: true,
    text: (triggerEl.innerText || '').trim().slice(0, 60),
    suggestedSelector: '[role="main"] div[role="button"]:has-text("' + (TRIGGER.find(p => lc(triggerEl.innerText).includes(p)) || '') + '")'
  } : { found: false, text: null, suggestedSelector: null };

  // Submit button scoped to the chosen VISIBLE posting dialog (fall back to main feed composer).
  // Detection honors this script's design intent (role+aria+geometry over translated strings):
  // a locale/approval-tolerant label match first, then a conservative structural footer-button
  // fallback so an untranslated label can never strand the agent with submitButton:null again.
  const root = dialog || document.querySelector('[role="main"]') || document.body;
  const labelOf = b => (b.innerText || b.getAttribute('aria-label') || '').trim();
  const enabledOf = b => b.getAttribute('aria-disabled') !== 'true' && !b.disabled;
  const wc = s => s ? s.trim().split(/\\s+/).length : 0;
  const isSubmitLabel = raw => {
    const t = lc(raw).trim();
    if (!t || wc(t) > 5) return false;                 // submit labels are short
    if (NOT_SUBMIT.some(n => t.includes(n))) return false;
    return PUB.some(p => t === p || t.startsWith(p + ' ') || t.endsWith(' ' + p));
  };
  const btns = [...root.querySelectorAll('[role="button"], button')].filter(vis);
  let submitEl = btns.find(b => isSubmitLabel(labelOf(b)));
  let matchType = submitEl ? 'label' : null;
  // Structural fallback: only inside a real posting dialog (never the bare feed). FB's Post
  // button is a near-full-width control in the dialog footer; pick the last such candidate
  // that is not the Close button or a toolbar item. Flagged heuristic so callers can verify.
  if (!submitEl && dialog) {
    const dr = dialog.getBoundingClientRect();
    const cands = btns.filter(b => {
      const r = b.getBoundingClientRect();
      const t = lc(labelOf(b));
      return labelOf(b) && wc(t) <= 5 && !NOT_SUBMIT.some(n => t.includes(n))
        && !/close|fechar|fermer|cerrar|schließen|kapat|chiudi|sluiten/.test(t)
        && r.width >= dr.width * 0.5 && r.top >= dr.top + dr.height * 0.45;
    });
    if (cands.length) { submitEl = cands[cands.length - 1]; matchType = 'heuristic'; }
  }
  const submitButton = submitEl ? {
    label: labelOf(submitEl),
    scope: dialog ? 'dialog' : 'inline',
    matchType,
    selector: (dialog ? '[role="dialog"] ' : '[role="main"] ') + '[role="button"]:has-text("' + labelOf(submitEl) + '")',
    enabled: enabledOf(submitEl)
  } : null;

  const bodyText = lc(document.body.innerText).slice(0, 6000);
  let state = 'unknown', evidence = '';
  const pendingHit = PENDING.find(p => bodyText.includes(p));
  const failedHit = FAILED.find(p => bodyText.includes(p));
  if (pendingHit) { state = 'pending-approval'; evidence = pendingHit; }
  else if (failedHit) { state = 'posting-failed'; evidence = failedHit; }
  else if (modal.open && modal.containsComposer) { state = 'composer-open'; evidence = modal.title || 'dialog open'; }
  // No posting dialog, no composer focused, but a create-post trigger exists => idle feed,
  // safe to treat a subsequent successful submit (dialog gone, no error) as visible-post.
  else if (!modal.open && !composers.some(c => c.isPostComposer && c.visible)) {
    state = trigger.found ? 'visible-post' : 'unknown';
    evidence = trigger.found ? 'no composer open; create-post trigger present' : '';
  }

  // recommendedAction: a deterministic next step so a one-shot / resumed iteration knows what
  // to do without re-deriving it from prose (this drives the exec-loop RESUME CHECK preamble).
  const postBox = composers.find(c => c.isPostComposer && c.visible);
  let recommendedAction = 'unknown';
  if (state === 'pending-approval' || state === 'visible-post') recommendedAction = 'done';
  else if (state === 'posting-failed') recommendedAction = 'retry';
  else if (submitButton && submitButton.enabled && postBox && postBox.text.trim()) recommendedAction = 'submit';
  else if (postBox && !postBox.text.trim()) recommendedAction = 'type';
  else if (modal.open && submitButton && submitButton.enabled) recommendedAction = 'submit';
  else if (!modal.open && trigger.found) recommendedAction = 'open-composer';

  // Money-safety: detect Boost/Promote controls so the agent NEVER mistakes one for the
  // Post button. FB renders "Turbinar publicação" / "Boost post" beside Page posts (PT-BR
  // on this account) and a "Boost when published" toggle in the composer. SynaBun posts
  // organically only — surface these as a risk; they must never be clicked.
  const BOOST = ['boost','turbinar','impulsionar','promote','promover','promocionar','anuncie','advertise'];
  const boostEls = [...document.querySelectorAll('[role="button"], button, a[role="link"], a')]
    .filter(b => { const t = lc(b.innerText || b.getAttribute('aria-label') || ''); return t && BOOST.some(p => t.includes(p)) && visEl(b); });
  const boostToggle = [...document.querySelectorAll('[role="switch"], [role="checkbox"], input[type="checkbox"]')]
    .find(t => { const lab = lc((t.getAttribute('aria-label') || '') + ' ' + (t.closest('label')?.innerText || '') + ' ' + (t.parentElement?.innerText || '')); return BOOST.some(p => lab.includes(p)); });
  const boostRisk = {
    present: boostEls.length > 0 || !!boostToggle,
    controls: boostEls.slice(0, 4).map(b => (b.innerText || b.getAttribute('aria-label') || '').trim().slice(0, 40)),
    boostWhenPublishedToggle: boostToggle ? { on: boostToggle.getAttribute('aria-checked') === 'true' || boostToggle.checked === true } : null,
    warning: (boostEls.length > 0 || !!boostToggle) ? 'PAID Boost/Promote control present — NEVER click it; submit ONLY via submitButton.selector. If a "Boost when published" toggle is ON, turn it OFF first. SynaBun posts organically only.' : null
  };

  return { modal, composers, trigger, submitButton, submission: { state, evidence }, recommendedAction, boostRisk };
})()
`.trim();

export const browserFbComposerStateSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserFbComposerStateDescription =
  'Inspect the Facebook posting surface in ONE call (read-only). Returns: modal {open,title,closeSelector,containsComposer} ' +
  '(modal.open is true ONLY for a visible posting dialog — FBs permanent hidden 0x0 Notifications dialog is ignored); ' +
  'trigger {found,text,suggestedSelector} — the Create-post button to CLICK first when no composer dialog is open yet (on a bare feed the probe can only see boxes that already exist, so use this to OPEN the composer; after opening, browser_type with NO selector into the auto-focused editor — selector-targeting the dialog editor is flaky); ' +
  'composers[] (search boxes filtered out) each with scope inline|dialog, inDialog, visible, rect, text, ariaLabel, placeholder, ' +
  'isPersonalProfile, isComment, isPostComposer (a comment box is flagged isComment and is NEVER a post composer — do not type a post into it), suggestedSelector; ' +
  'submitButton {label,scope,matchType,selector,enabled} scoped to the active visible dialog (matchType "label" = matched a publish/approval verb incl. German Senden/Veröffentlichen/Zur Genehmigung senden; "heuristic" = inferred as the dialog footer primary button when the label was untranslated, so verify via submission.state after clicking); ' +
  'submission {state: visible-post|pending-approval|posting-failed|composer-open|unknown, evidence}; and ' +
  'recommendedAction {submit|type|open-composer|done|retry|unknown} — the deterministic next step (submit = composer open with text AND an enabled submit button; use it to FINISH a half-typed post before starting anything new). ' +
  'Locale-tolerant (PT/EN/TR/FR/ES/DE incl. approval-flow groups). Flow: probe; if recommendedAction is "submit", click submitButton.selector and confirm FIRST; else if no composer dialog, click trigger.suggestedSelector; re-probe; type the full post into the auto-focused isPostComposer box with browser_type mode:"insert" (blank lines between paragraphs, link alone on the final line — insertText keeps the paragraphs and the isolated URL without firing Enter, so the typeahead cannot hijack it; do NOT use mode:"paragraphs" on the modal, its Escape closes the dialog); wait for submitButton.enabled; submit via submitButton.selector; confirm via submission.state. ' +
  'Modal-aware: the group Create-post dialog is a valid surface; reject only personal-profile/share dialogs. ' +
  'Also returns boostRisk {present, controls[], boostWhenPublishedToggle, warning}: if present, a PAID Boost/Promote/Turbinar control is on the page — NEVER click it and never submit via it (SynaBun posts organically only); submit ONLY via submitButton.selector and turn any "Boost when published" toggle OFF first. ' +
  'When recommendedAction or submission.state is "unknown", the submit match is "heuristic", or an open composer has no submitButton, an additive `judgment` {advisory:true, state, confidence, suggestedControl? {purpose, label, selector, enabled, confidence}, note} may appear: a Jev reading built from booleans, counts and the dialog button labels only (never the post text), with Boost/Promote controls removed before it is asked. It never changes recommendedAction, submitButton or boostRisk; treat suggestedControl as a hint to verify with a fresh probe, not as a selector to click blindly.';

export async function handleBrowserFbComposerState(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, FB_COMPOSER_STATE_SCRIPT, resolved.tabId, { extractor: 'fb.composer_state' });
  if (result.error) return text(`Composer state probe failed: ${result.error}`);

  // Only when the probe could not decide (unknown state or action, no submit button, or a heuristic match).
  // Jev sees an allow-list pick of the probe and short button names — never the draft, the trigger text or a title.
  const judgment = await assist.judgeComposer('facebook', result.result, resolved.sessionId, resolved.tabId).catch(() => null);
  return text(JSON.stringify(judgment && result.result && typeof result.result === 'object' ? { ...(result.result as Record<string, unknown>), judgment } : result.result));
}

// ── browser_extract_fb_groups ──

// Scrape the JOINED-groups list from facebook.com/groups/joins/ so a posting/seeding loop
// gets a deterministic, region-sortable index in one call instead of eyeballing the rail.
// FB's joins page does NOT expose region, so the handler reconciles each group URL against
// the curated seed-queue memory (url | lang | currency) and falls back to a name lexicon.
const FB_GROUPS_EXTRACTOR_SCRIPT = `
(() => {
  const root = document.querySelector('[role="main"]') || document.body;
  const seen = new Set();
  const out = [];
  // /groups/<slug>/ links — exclude FB's own section routes (feed, joins, discover, ...).
  const SKIP = new Set(['feed','joins','discover','create','category','search','your_groups','requests','notifications']);
  const norm = h => { try { const u = new URL(h, location.origin); return (u.origin + u.pathname.replace(/\\/+$/, '') + '/'); } catch { return null; } };
  for (const a of root.querySelectorAll('a[href*="/groups/"]')) {
    const m = (a.getAttribute('href') || '').match(/\\/groups\\/([^/?#]+)\\/?/);
    if (!m) continue;
    const slug = m[1];
    if (SKIP.has(slug)) continue;
    const url = norm(a.href);
    if (!url || seen.has(url)) continue;
    // Name: prefer aria-label, then a strong/heading child, then link text (first line only).
    let name = (a.getAttribute('aria-label') || '').trim();
    if (!name) name = (a.querySelector('strong, span[dir="auto"], h2, h3')?.innerText || '').trim();
    if (!name) name = (a.innerText || '').trim().split('\\n')[0];
    if (!name) continue;
    // Subtitle (last-active / privacy / member count) from the surrounding card.
    const card = a.closest('[role="listitem"], li, div[class]') || a.parentElement;
    const sub = card ? (card.innerText || '').replace(name, '').replace(/\\s+/g, ' ').trim().slice(0, 120) : '';
    seen.add(url);
    out.push({ name: name.slice(0, 120), url, subtitle: sub });
  }
  return out;
})()
`.trim();

// Region maps (REGION_BY_CURRENCY / REGION_BY_LANG / NAME_REGION), inferRegionFromName,
// normUrl, and parseSeedQueue now live in ../services/fb-regions.ts — shared with the
// fb_groups directory tool so the live extractor and the structured store stay in lockstep.

// Approximate member count from a localized joins-card subtitle ("Public group · 12K members").
function parseMembers(s?: string | null): number | null {
  if (!s) return null;
  const m = String(s).match(/([\d.,]+)\s*([kKmM])?/);
  if (!m) return null;
  const n = parseFloat(m[1].replace(/,/g, ''));
  if (isNaN(n)) return null;
  const suf = (m[2] || '').toLowerCase();
  return Math.round(suf === 'k' ? n * 1e3 : suf === 'm' ? n * 1e6 : n);
}

export const browserExtractFbGroupsSchema = {
  ...pagedExtractorFields,
  maxChars: z.coerce.number().int().min(2).optional().describe('Cap the complete grouped JSON response, preserving whole groups. Metadata must fit; unmatched duplicates are omitted first.'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
  region: z.string().optional().describe('Optional case-insensitive filter: only return groups in this region bucket (UK, US, EU, Brazil, LatAm, Turkey, Australia, Canada, Unknown).'),
  seedQueueId: z.string().optional().describe('Memory id of the curated seed-queue (url | lang | currency) used to reconcile region/currency. Default: the built-in seed-queue memory id.'),
};

export const browserExtractFbGroupsDescription =
  'Extract ALL JOINED Facebook groups from the current page (navigate to facebook.com/groups/joins/?ordering=viewer_added first) as a region-sorted index. ' +
  'Auto-scrolls the full virtualized joins list and dedupes by url in ONE call (defaults: scrolls:10, maxItems:1000 — override for very large/small lists). ' +
  'Each group {name, url, subtitle, member_count, region, lang, currency, source} is reconciled against the curated seed-queue memory first; groups not in it are classified from name+slug ' +
  '(language tokens: pt/tr/de/fr/es/pl/it/nl, and country aliases) into region + posting-currency, source:"name-heuristic"; the still-ambiguous ones land in region "Unknown" and under "unmatched". Spanish groups split into LatAm (USD) vs Spain (EUR). ' +
  'Returns { counts, byRegion: { UK:[...], US:[...], EU:[...], Brazil:[...], LatAm:[...], ... }, unmatched:[...] }. Pass region to filter to one bucket. ' +
  'Feed the whole JSON to fb_groups import {fromExtract} to populate/refresh the structured directory.';

export async function handleBrowserExtractFbGroups(args: PagedArgs & { sessionId?: string; tabId?: string; region?: string; seedQueueId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  // Full-scroll the virtualized joins list, accumulating + deduping by url. Defaults harvest the
  // whole list in one call; the caller can override scrolls/maxItems.
  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, FB_GROUPS_EXTRACTOR_SCRIPT, { extractor: 'fb.groups',
    scrolls: args.scrolls ?? 10,
    minItems: args.minItems,
    maxItems: args.maxItems ?? 1000,
    timeoutMs: args.timeoutMs,
    dedupeKeys: ['url'],
    scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  const groups = res.items as Array<{ name: string; url: string; subtitle: string }>;
  if (groups.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_fb_groups', 'the Facebook joined-groups list', 'No joined groups found. Make sure you navigated to facebook.com/groups/joins/?ordering=viewer_added and the list rendered — browser_scroll down then retry.');
  }

  // Reconcile with the curated seed-queue memory (url | lang | currency).
  const seedId = args.seedQueueId || 'dc301b83-4859-4a55-9713-03a5c0a12197';
  let seedMap = new Map<string, { lang: string; currency: string }>();
  try {
    const mem = await getMemory(seedId);
    if (mem?.payload?.content) seedMap = parseSeedQueue(mem.payload.content);
  } catch { /* seed-queue optional — fall back to name heuristics */ }

  const tagged = groups.map(g => {
    const name = cleanName(g.name) || g.name;
    const member_count = parseMembers(g.subtitle);
    const seed = seedMap.get(g.url);
    if (seed) {
      // Curated seed currency/lang is authoritative; regionForSeed now resolves USD+es -> LatAm.
      return { ...g, name, member_count, region: regionForSeed(seed.lang, seed.currency), lang: seed.lang || null, currency: seed.currency || null, source: 'seed-queue' };
    }
    const r = resolveClassification({ name, url: g.url });
    return { ...g, name, member_count, region: r.region, lang: r.lang, currency: r.currency, source: 'name-heuristic' };
  });

  const filter = (args.region || '').trim().toLowerCase();
  const visible = filter ? tagged.filter(g => g.region.toLowerCase() === filter) : tagged;

  const sorted = visible.slice().sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name));
  const unmatched = tagged.filter(g => g.source === 'name-heuristic').map(g => ({ name: g.name, url: g.url, region: g.region }));
  const project = (item: Record<string, unknown>) => args.fields
    ? Object.fromEntries(args.fields.filter(key => Object.hasOwn(item, key)).map(key => [key, item[key]])) : item;
  const payloadFor = (count: number, includeUnmatched: boolean, capped: boolean) => {
    const byRegion: Record<string, Array<Record<string, unknown>>> = {};
    for (const group of sorted.slice(0, count)) (byRegion[group.region] ||= []).push(project(group));
    return {
      counts: {
        total: tagged.length,
        shown: count,
        inSeedQueue: tagged.filter(g => g.source === 'seed-queue').length,
        unmatched: unmatched.length,
        byRegion: Object.fromEntries(Object.entries(byRegion).map(([r, gs]) => [r, gs.length])),
      },
      byRegion,
      unmatched: includeUnmatched ? unmatched.map(project) : [],
      extraction: { raw: res.raw, scrollsUsed: res.scrollsUsed, partial: !!res.partial, truncated: res.truncated || capped, stopReason: capped ? 'max_chars' : res.stopReason, ...(res.failureReason ? { failureReason: res.failureReason } : {}) },
    };
  };
  let body = JSON.stringify(payloadFor(sorted.length, true, false));
  if (args.maxChars !== undefined && body.length > args.maxChars) {
    // Classification and region filtering happen before projection. Keep counts
    // truthful while removing duplicate unmatched entries before actual groups.
    body = JSON.stringify(payloadFor(sorted.length, false, true));
    if (body.length > args.maxChars) {
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (JSON.stringify(payloadFor(mid, false, true)).length <= args.maxChars) low = mid;
        else high = mid - 1;
      }
      body = JSON.stringify(payloadFor(low, false, true));
      if (body.length > args.maxChars) return text('Extract failed: maxChars is too small for grouped response metadata. Increase maxChars.');
    }
  }
  return text(body);
}

// ── browser_extract_tiktok_videos ──

const TIKTOK_FEED_EXTRACTOR_SCRIPT = `
(() => {
  // Build a map of handle -> video metadata from global state (gives videoUrl, caption, music)
  const globalItems = window['__$UNIVERSAL_DATA$__']?.['__DEFAULT_SCOPE__']?.['webapp.updated-items'] || {};
  const stateMap = {};
  for (const key of Object.keys(globalItems)) {
    const item = globalItems[key];
    const h = item?.author?.uniqueId;
    if (h) stateMap[h] = { videoUrl: 'https://www.tiktok.com/@' + h + '/video/' + item.id, caption: item.desc || null, music: item.music?.title || null };
  }
  // Merge DOM counts (live) with state metadata
  return Array.from(document.querySelectorAll('article')).filter(el =>
    el.querySelector('[data-e2e="like-count"]')
  ).map(el => {
    const handle = el.querySelector('a[href^="/@"]')?.getAttribute('href')?.replace('/@','')?.split('?')[0] || null;
    const state = handle ? (stateMap[handle] || {}) : {};
    const likes = el.querySelector('[data-e2e="like-count"]')?.innerText?.trim() || null;
    const comments = el.querySelector('[data-e2e="comment-count"]')?.innerText?.trim() || null;
    const saves = el.querySelector('[data-e2e="undefined-count"]')?.innerText?.trim() || null;
    const shares = el.querySelector('[data-e2e="share-count"]')?.innerText?.trim() || null;
    const caption = state.caption || el.querySelector('[data-e2e="video-desc"]')?.innerText?.trim() || null;
    return { handle, videoUrl: state.videoUrl || null, caption, likes, comments, saves, shares, music: state.music || null };
  }).filter(v => v.handle);
})()
`.trim();

export const browserExtractTiktokVideosSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractTiktokVideosDescription =
  'Extract visible TikTok videos from the For You or Following feed as structured JSON ' +
  '(handle, videoUrl, caption, likes, comments, saves, shares, music). ' +
  'Navigate to tiktok.com/ or tiktok.com/following first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Much faster than browser_snapshot for data harvesting from TikTok feeds.';

export async function handleBrowserExtractTiktokVideos(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, TIKTOK_FEED_EXTRACTOR_SCRIPT, { extractor: 'tiktok.feed',
    ...args, dedupeKeys: ['videoUrl', 'handle'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_tiktok_videos', 'the TikTok For You or Following feed', 'No TikTok videos found. Make sure you are on tiktok.com/ or tiktok.com/following, then retry with scrolls:2.');
  }

  return text(formatExtraction('video', res));
}

// ── browser_extract_tiktok_search ──

const TIKTOK_SEARCH_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('[data-e2e="search_top-item"]')).map(el => {
  const videoLink = el.querySelector('a[href*="/video/"]');
  const userLink = el.querySelector('[data-e2e="search-card-user-link"]');
  const caption = el.querySelector('[data-e2e="search-card-video-caption"]');
  const uniqueId = el.querySelector('[data-e2e="search-card-user-unique-id"]');
  const views = el.querySelector('[data-e2e="video-views"]');
  return {
    videoUrl: videoLink ? videoLink.href : null,
    handle: uniqueId ? uniqueId.innerText.trim() : null,
    profileUrl: userLink ? userLink.href : null,
    caption: caption ? caption.innerText.trim() : null,
    views: views ? views.innerText.trim() : null,
  };
}).filter(v => v.videoUrl)
`.trim();

export const browserExtractTiktokSearchSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractTiktokSearchDescription =
  'Extract visible TikTok search result videos as structured JSON ' +
  '(videoUrl, handle, profileUrl, caption, views). ' +
  'Navigate to tiktok.com/search?q=<query> first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Much faster than browser_snapshot for harvesting TikTok search results.';

export async function handleBrowserExtractTiktokSearch(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, TIKTOK_SEARCH_EXTRACTOR_SCRIPT, { extractor: 'tiktok.search',
    ...args, dedupeKeys: ['videoUrl'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_tiktok_search', 'TikTok search results', 'No search results found. Make sure you are on tiktok.com/search?q=... then retry.');
  }

  return text(formatExtraction('result', res));
}

// ── browser_extract_tiktok_studio ──

const TIKTOK_STUDIO_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('[data-tt="components_PostInfoCell_a"]')).map(link => {
  const row = link.closest('[data-tt="components_RowLayout_FlexRow"]') ||
              link.closest('[data-tt="components_ItemRow_FlexRow"]') ||
              link.parentElement?.closest('[class*="FlexRow"]');
  const dateEl = row?.querySelector('[data-tt="components_PublishStageLabel_TUXText"]');
  const privacyBtn = row?.querySelector('[data-tt="components_PrivacyCell_TUXButton"]');
  const statEls = row ? Array.from(row.querySelectorAll('[data-tt="components_ItemRow_TUXText"]')) : [];
  const stats = statEls.map(el => el.innerText.trim()).filter(Boolean);
  return {
    title: link.innerText.trim(),
    url: link.href,
    date: dateEl ? dateEl.innerText.trim() : null,
    privacy: privacyBtn ? privacyBtn.innerText.trim() : null,
    stats,
  };
}).filter(p => p.title)
`.trim();

export const browserExtractTiktokStudioSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractTiktokStudioDescription =
  'Extract visible posts from TikTok Studio content list as structured JSON ' +
  '(title, url, date, privacy, stats[]). ' +
  'Navigate to tiktok.com/tiktokstudio/content first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Use this to audit, manage, or bulk-read your published TikTok content.';

export async function handleBrowserExtractTiktokStudio(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, TIKTOK_STUDIO_EXTRACTOR_SCRIPT, { extractor: 'tiktok.studio',
    ...args, dedupeKeys: ['url', 'title'],
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_tiktok_studio', 'the TikTok Studio content list', 'No Studio posts found. Make sure you are on tiktok.com/tiktokstudio/content then retry.');
  }

  return text(formatExtraction('post', res));
}

// ── browser_extract_tiktok_profile ──

const TIKTOK_PROFILE_EXTRACTOR_SCRIPT = `
(() => {
  const name = document.querySelector('[data-e2e="user-title"]')?.innerText?.trim() || null;
  const handle = document.querySelector('[data-e2e="user-subtitle"]')?.innerText?.trim() || null;
  const bio = document.querySelector('[data-e2e="user-bio"]')?.innerText?.trim() || null;
  const followers = document.querySelector('[data-e2e="followers-count"]')?.innerText?.trim() || null;
  const following = document.querySelector('[data-e2e="following-count"]')?.innerText?.trim() || null;
  const likes = document.querySelector('[data-e2e="likes-count"]')?.innerText?.trim() || null;
  const videoItems = Array.from(document.querySelectorAll('[data-e2e="user-post-item"]')).map(el => {
    const link = el.querySelector('a[href*="/video/"]');
    const views = el.querySelector('[data-e2e="video-views"]');
    return {
      videoUrl: link ? link.href : null,
      views: views ? views.innerText.trim() : null,
    };
  }).filter(v => v.videoUrl);
  return { name, handle, bio, followers, following, likes, videos: videoItems };
})()
`.trim();

// The signed-in account, from what any TikTok or TikTok Studio page shows of it: the navigation's profile link (its
// /@handle), the account name next to it, and whether a log-in button is shown instead. Read-only, DOM only.
export const TIKTOK_ACCOUNT_SCRIPT = `
(() => {
  const clean = value => (value || '').replace(/\\s+/g, ' ').trim() || null;
  const handleOf = href => { const m = /\\/@([A-Za-z0-9._-]{1,64})(?:[/?#]|$)/.exec(href || ''); return m ? m[1] : null; };
  const loginShown = !!document.querySelector('[data-e2e="top-login-button"], [data-e2e="nav-login-button"], #header-login-button, [data-e2e="login-button"]');
  const candidates = [
    ['nav-profile', document.querySelector('[data-e2e="nav-profile"]')],
    ['profile-icon', document.querySelector('[data-e2e="profile-icon"]')],
    ['studio-header', document.querySelector('header a[href*="/@"], [class*="AccountInfo"] a[href*="/@"], [class*="account-info"] a[href*="/@"]')],
    ['menu', document.querySelector('nav a[href*="/@"], aside a[href*="/@"]')],
  ];
  let handle = null, source = null, anchor = null;
  for (const [name, el] of candidates) {
    const link = el ? (el.matches('a[href]') ? el : el.closest('a[href]') || el.querySelector('a[href]')) : null;
    const found = handleOf(link ? link.getAttribute('href') : '');
    if (found) { handle = found; source = name; anchor = link; break; }
  }
  const nameEl = anchor && (anchor.querySelector('[data-e2e="nav-profile-name"], [class*="UserName"], [class*="Nickname"]') || null);
  const avatar = anchor ? anchor.querySelector('img[alt]') : null;
  const ownProfile = !!document.querySelector('[data-e2e="edit-profile-entrance"], [data-e2e="edit-profile-button"]');
  const pageHandle = clean(document.querySelector('[data-e2e="user-title"]')?.innerText);
  return {
    signedIn: !!handle && !loginShown,
    handle: handle ? '@' + handle : null,
    name: clean(nameEl?.innerText) || clean(avatar?.getAttribute('alt')),
    source,
    loginShown,
    onOwnProfile: ownProfile,
    profileTitle: ownProfile ? pageHandle : null,
    page: location.origin + location.pathname,
  };
})()
`.trim();

export const browserExtractTiktokProfileSchema = {
  signedIn: coerceBoolean().optional().describe('Read the SIGNED-IN account (handle, name, whether a log-in button shows) from any TikTok or TikTok Studio page instead of a profile page. Read-only.'),
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractTiktokProfileDescription =
  'Extract profile info and video grid from a TikTok profile page as structured JSON ' +
  '(name, handle, bio, followers, following, likes, videos[{videoUrl, views}]). ' +
  'Navigate to tiktok.com/@username first. Scroll down to load more videos in the grid. ' +
  'Use this to audit a creator profile or collect video URLs for further processing. ' +
  'signedIn=true reads which account is signed in instead (an identity check; works on any TikTok page).';

export async function handleBrowserExtractTiktokProfile(args: { signedIn?: boolean; sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  if (args.signedIn) {
    const account = await ni.evaluate(resolved.sessionId, TIKTOK_ACCOUNT_SCRIPT, resolved.tabId, { extractor: 'tiktok.account' });
    if (account.error) return text(`Extract failed: ${account.error}`);
    const value = account.result as Record<string, unknown> | null;
    if (!value || !value.handle) {
      return emptyExtraction(resolved, 'browser_extract_tiktok_profile', 'a TikTok page that shows the signed-in account', `No signed-in TikTok account is shown on this page${value?.loginShown ? ' (a log-in button is shown)' : ''}. Open tiktok.com or tiktok.com/tiktokstudio, then retry.`);
    }
    return text(`Signed-in account:\n\n${JSON.stringify(value)}`);
  }

  const result = await ni.evaluate(resolved.sessionId, TIKTOK_PROFILE_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'tiktok.profile' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const profile = result.result as Record<string, unknown>;
  if (!profile || (!profile.name && !profile.handle)) {
    return emptyExtraction(resolved, 'browser_extract_tiktok_profile', 'a TikTok profile page', 'No profile found. Make sure you are on tiktok.com/@username then retry.');
  }

  return text(`Profile:\n\n${JSON.stringify(profile)}`);
}

// ── browser_extract_wa_chats ──

const WA_CHATS_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('[aria-label="Lista de conversas"] [role="row"]')).map(row => {
  const nameSpan = row.querySelector('span[title][dir="auto"]');
  const allSpans = Array.from(row.querySelectorAll('span')).filter(s => !s.children.length && s.innerText?.trim());
  const timeSpan = allSpans.find(s => /^\\d|Ontem|Hoje|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday/.test(s.innerText.trim()));
  const msgSpans = Array.from(row.querySelectorAll('span[dir="auto"]')).filter(s => !s.getAttribute('title') && s.innerText?.trim());
  const unreadEl = row.querySelector('[aria-label*="mensagem não lida"]');
  const mutedEl = row.querySelector('[aria-label="Conversa silenciada"]');
  const pinnedEl = row.querySelector('[aria-label="Conversa fixada"]');
  const lastMsg = msgSpans.map(s => s.innerText.trim()).filter(t => t && t !== nameSpan?.innerText?.trim()).join(' ').substring(0, 80) || null;
  return {
    name: nameSpan?.getAttribute('title') || nameSpan?.innerText?.trim() || null,
    lastMsg,
    time: timeSpan?.innerText?.trim() || null,
    unreadCount: unreadEl?.innerText?.trim() || null,
    muted: !!mutedEl,
    pinned: !!pinnedEl,
  };
}).filter(c => c.name)
`.trim();

export const browserExtractWaChatsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractWaChatsDescription =
  'Extract visible WhatsApp chats from the sidebar as structured JSON ' +
  '(name, lastMsg, time, unreadCount, muted, pinned). ' +
  'Must be on web.whatsapp.com with the chat list visible. Pass scrolls/minItems to auto-scroll the sidebar and dedupe in ONE call. ' +
  'Use browser_click on span[title="Chat Name"] to open a specific chat.';

export async function handleBrowserExtractWaChats(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, WA_CHATS_EXTRACTOR_SCRIPT, { extractor: 'wa.chats',
    ...args, dedupeKeys: ['name'],
    scrollTarget: WA_CHATS_SCROLL_TARGET,
    scrollDistance: 600,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_wa_chats', 'WhatsApp Web with the chat list visible', 'No chats found. Make sure you are on web.whatsapp.com with the chat list visible.');
  }

  return text(formatExtraction('chat', res));
}

// ── browser_extract_wa_messages ──

const WA_MESSAGES_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('div.copyable-text[data-pre-plain-text]')).map(el => {
  const meta = el.getAttribute('data-pre-plain-text') || '';
  const timeMatch = meta.match(/\\[([^,]+),\\s*([^\\]]+)\\]/);
  const senderMatch = meta.match(/\\]\\s*([^:]+):/);
  const isOut = !!el.closest('.message-out');
  const dataId = el.closest('[data-id]')?.getAttribute('data-id') || null;
  const textContent = el.innerText?.trim() || null;
  return {
    sender: senderMatch ? senderMatch[1].trim() : (isOut ? 'Me' : null),
    time: timeMatch ? timeMatch[1].trim() : null,
    date: timeMatch ? timeMatch[2].trim() : null,
    direction: isOut ? 'out' : 'in',
    text: textContent,
    dataId,
  };
}).filter(m => m.text)
`.trim();

export const browserExtractWaMessagesSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractWaMessagesDescription =
  'Extract visible messages from the open WhatsApp chat as structured JSON ' +
  '(sender, time, date, direction, text, dataId). ' +
  'Open a chat first by clicking span[title="Chat Name"]. Pass scrolls/minItems to auto-scroll UP through history and dedupe in ONE call. ' +
  'direction is "in" for received and "out" for sent messages.';

export async function handleBrowserExtractWaMessages(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, WA_MESSAGES_EXTRACTOR_SCRIPT, { extractor: 'wa.messages',
    ...args, dedupeKeys: ['dataId'],
    scrollTarget: WA_MESSAGES_SCROLL_TARGET,
    scrollDirection: -1, // history loads upward
    scrollDistance: 800,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_wa_messages', 'an open WhatsApp Web chat', 'No messages found. Open a chat first, then retry.');
  }

  return text(formatExtraction('message', res));
}

// ── browser_extract_ig_feed ──

const IG_FEED_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('article')).map(el => {
  const userLink = Array.from(el.querySelectorAll('a[href^="/"]')).find(a => a.getAttribute('href')?.match(/^\\/[^/]+\\/$/) && !a.getAttribute('href').includes('/p/') && !a.getAttribute('href').includes('/reel/') && !a.getAttribute('href').includes('/explore/'));
  const username = userLink?.textContent?.trim() || null;
  const profileUrl = userLink ? 'https://www.instagram.com' + userLink.getAttribute('href') : null;
  const postLink = el.querySelector('a[href*="/p/"], a[href*="/reel/"]');
  const postUrl = postLink ? 'https://www.instagram.com' + postLink.getAttribute('href') : null;
  const captionEl = el.querySelector('span._ap3a._aaco._aacu._aacx._aad7._aade');
  const caption = captionEl?.innerText?.trim() || null;
  const countSpans = Array.from(el.querySelectorAll('section span')).filter(s => s.children.length === 0 && /^[\\d.,]+\\s*(mil|M|K|B)?$/.test(s.textContent?.trim() || ''));
  const likes = countSpans[0]?.textContent?.trim() || null;
  const comments = countSpans[1]?.textContent?.trim() || null;
  const timeEl = el.querySelector('time');
  const time = timeEl?.textContent?.trim() || null;
  const datetime = timeEl?.getAttribute('datetime') || null;
  const isSponsored = !!Array.from(el.querySelectorAll('span')).find(s => s.textContent?.trim() === 'Patrocinado' || s.textContent?.trim() === 'Sponsored');
  const hasFollow = !!Array.from(el.querySelectorAll('*')).find(e => (e.textContent?.trim() === 'Seguir' || e.textContent?.trim() === 'Follow') && e.children.length === 0);
  return { username, profileUrl, postUrl, caption, likes, comments, time, datetime, isSponsored, hasFollow };
}).filter(p => p.username || p.caption)
`;

export const browserExtractIgFeedSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractIgFeedDescription =
  'Extract visible Instagram feed posts as structured JSON ' +
  '(username, profileUrl, postUrl, caption, likes, comments, time, datetime, isSponsored, hasFollow). ' +
  'Navigate to instagram.com/ first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call.';

export async function handleBrowserExtractIgFeed(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, IG_FEED_EXTRACTOR_SCRIPT, { extractor: 'ig.feed',
    ...args, dedupeKeys: ['postUrl'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_ig_feed', 'the Instagram home feed', 'No feed posts found. Navigate to instagram.com/ and retry with scrolls:2.');
  }

  return text(formatExtraction('post', res));
}

// ── browser_extract_ig_profile ──

const IG_PROFILE_EXTRACTOR_SCRIPT = `
(() => {
  const header = document.querySelector('header');
  if (!header) return null;
  const username = header.querySelector('h2')?.textContent?.trim() || header.querySelector('h1')?.textContent?.trim() || null;
  const nameSpan = header.querySelector('span[dir="auto"]');
  const displayName = nameSpan?.textContent?.trim() || null;
  const statTexts = Array.from(header.querySelectorAll('span')).filter(s => {
    const t = s.textContent?.trim() || '';
    return t.includes('post') || t.includes('seguidore') || t.includes('seguind') || t.includes('follower') || t.includes('following');
  });
  const posts = statTexts.find(s => /post/i.test(s.textContent))?.textContent?.trim() || null;
  const followers = statTexts.find(s => /seguidore|follower/i.test(s.textContent))?.textContent?.trim() || null;
  const following = statTexts.find(s => /seguind|following/i.test(s.textContent))?.textContent?.trim() || null;
  const followerExact = header.querySelector('span[title]')?.getAttribute('title') || null;
  const bioSpans = Array.from(header.querySelectorAll('span[dir="auto"]')).filter(s => {
    const t = s.textContent?.trim();
    return t && t !== username && t !== displayName && t.length > 2 && !/(post|seguidore|seguind|follower|following)/i.test(t);
  });
  const bio = bioSpans.map(s => s.textContent?.trim()).join('\\n') || null;
  const extLink = header.querySelector('a[href*="l.instagram.com"]');
  const website = extLink?.textContent?.trim() || null;
  const isVerified = !!header.querySelector('svg[aria-label="Verificado"], svg[aria-label="Verified"]');
  const gridPosts = Array.from(document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')).slice(0, 12).map(a => ({
    url: 'https://www.instagram.com' + a.getAttribute('href'),
    alt: a.querySelector('img')?.getAttribute('alt')?.substring(0, 100) || null,
    isReel: a.getAttribute('href').includes('/reel/'),
  }));
  const highlights = Array.from(document.querySelectorAll('a[href*="/stories/highlights/"]')).map(a => ({
    name: a.textContent?.trim() || null,
    url: 'https://www.instagram.com' + a.getAttribute('href'),
  }));
  return { username, displayName, bio, posts, followers, followerExact, following, isVerified, website, gridPosts, highlights };
})()
`;

export const browserExtractIgProfileSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractIgProfileDescription =
  'Extract Instagram profile data as structured JSON ' +
  '(username, displayName, bio, posts, followers, followerExact, following, isVerified, website, gridPosts, highlights). ' +
  'Navigate to instagram.com/username/ first. Returns bio, stats, post grid (up to 12), and story highlights.';

export async function handleBrowserExtractIgProfile(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, IG_PROFILE_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'ig.profile' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const profile = result.result as Record<string, unknown>;
  if (!profile || !profile.username) {
    return emptyExtraction(resolved, 'browser_extract_ig_profile', 'an Instagram profile page', 'No profile data found. Navigate to instagram.com/username/ first, then retry.');
  }

  return text(`Profile:\n\n${JSON.stringify(profile)}`);
}

// ── browser_extract_ig_post ──

const IG_POST_EXTRACTOR_SCRIPT = `
(() => {
  const main = document.querySelector('main');
  if (!main) return null;
  const authorLink = Array.from(main.querySelectorAll('a[role="link"]')).find(a => a.getAttribute('href')?.match(/^\\/[^/]+\\/$/));
  const author = authorLink?.textContent?.trim() || null;
  let caption = null;
  if (authorLink) {
    const container = authorLink.parentElement?.parentElement;
    if (container) {
      const spans = Array.from(container.querySelectorAll('span[dir="auto"]'));
      caption = spans.map(s => s.textContent?.trim()).filter(t => t && t !== author).join(' ')?.substring(0, 500) || null;
    }
  }
  const countSpans = Array.from(main.querySelectorAll('section span')).filter(s => s.children.length === 0 && /^[\\d.,]+\\s*(mil|M|K|B)?$/.test(s.textContent?.trim() || ''));
  const likes = countSpans.length >= 2 ? countSpans[countSpans.length - 2]?.textContent?.trim() : (countSpans[0]?.textContent?.trim() || null);
  const commentCount = countSpans.length >= 2 ? countSpans[countSpans.length - 1]?.textContent?.trim() : null;
  const timeEls = Array.from(main.querySelectorAll('time'));
  const postTime = timeEls.find(t => t.textContent?.trim()?.startsWith('há') || t.textContent?.trim()?.startsWith('ago') || /^\\d/.test(t.textContent?.trim() || ''));
  const time = postTime?.textContent?.trim() || timeEls[0]?.textContent?.trim() || null;
  const datetime = postTime?.getAttribute('datetime') || timeEls[0]?.getAttribute('datetime') || null;
  const commentLinks = Array.from(main.querySelectorAll('a[href*="/c/"]'));
  const comments = [];
  const seen = new Set();
  for (const link of commentLinks) {
    const commentUrl = link.getAttribute('href');
    if (seen.has(commentUrl)) continue;
    seen.add(commentUrl);
    const row = link.parentElement?.parentElement?.parentElement;
    if (!row) continue;
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    const texts = [];
    let node;
    while (node = walker.nextNode()) {
      const t = node.textContent?.trim();
      if (t) texts.push(t);
    }
    const cTime = row.querySelector('time');
    comments.push({
      username: texts[0] || null,
      text: texts.slice(2).join(' ')?.substring(0, 200) || texts[1] || null,
      time: cTime?.textContent?.trim() || null,
      datetime: cTime?.getAttribute('datetime') || null,
    });
  }
  return { author, caption, likes, commentCount, time, datetime, comments };
})()
`;

export const browserExtractIgPostSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractIgPostDescription =
  'Extract a single Instagram post with comments as structured JSON ' +
  '(author, caption, likes, commentCount, time, datetime, comments[{username, text, time, datetime}]). ' +
  'Navigate to instagram.com/p/POST_ID/ or instagram.com/reel/REEL_ID/ first. ' +
  'Scroll the comment area to load more comments before extracting.';

export async function handleBrowserExtractIgPost(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, IG_POST_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'ig.post' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const post = result.result as Record<string, unknown>;
  if (!post || !post.author) {
    return emptyExtraction(resolved, 'browser_extract_ig_post', 'an Instagram post page', 'No post data found. Navigate to instagram.com/p/POST_ID/ first, then retry.');
  }

  return text(`Post:\n\n${JSON.stringify(post)}`);
}

// ── browser_extract_ig_reels ──

const IG_REELS_EXTRACTOR_SCRIPT = `
(() => {
  const main = document.querySelector('main');
  if (!main) return [];
  const likeSvgs = Array.from(main.querySelectorAll('svg[aria-label="Curtir"], svg[aria-label="Like"]'));
  const reels = [];
  const seen = new Set();
  for (const svg of likeSvgs) {
    let container = svg.closest('[role="button"]')?.parentElement;
    for (let i = 0; i < 5; i++) {
      if (!container) break;
      const hasComment = container.querySelector('svg[aria-label="Comentar"], svg[aria-label="Comment"]');
      const hasShare = container.querySelector('svg[aria-label="Compartilhar"], svg[aria-label="Share"]');
      if (hasComment && hasShare) break;
      container = container.parentElement;
    }
    if (!container || seen.has(container)) continue;
    seen.add(container);
    const userLink = container.querySelector('a[href^="/"]');
    const spans = Array.from(container.querySelectorAll('span')).filter(s => s.children.length === 0);
    const counts = spans.filter(s => /^[\\d.,]+\\s*(mil|M|K|B)?$/.test(s.textContent?.trim() || '')).map(s => s.textContent?.trim());
    const audioLink = container.querySelector('a[href*="/audio/"], a[href*="/music/"]');
    const captionSpans = spans.filter(s => s.getAttribute('dir') === 'auto' && (s.textContent?.trim().length || 0) > 10);
    const hasFollow = !!Array.from(container.querySelectorAll('*')).find(e => (e.textContent?.trim() === 'Seguir' || e.textContent?.trim() === 'Follow') && e.children.length === 0);
    reels.push({
      username: userLink?.textContent?.trim() || null,
      profileUrl: userLink ? 'https://www.instagram.com' + userLink.getAttribute('href') : null,
      caption: captionSpans[0]?.textContent?.trim()?.substring(0, 200) || null,
      likes: counts[0] || null,
      comments: counts[1] || null,
      audioName: audioLink?.textContent?.trim()?.substring(0, 80) || null,
      audioUrl: audioLink ? 'https://www.instagram.com' + audioLink.getAttribute('href') : null,
      hasFollow,
    });
  }
  return reels;
})()
`;

export const browserExtractIgReelsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractIgReelsDescription =
  'Extract visible Instagram Reels with engagement data as structured JSON ' +
  '(username, profileUrl, caption, likes, comments, audioName, audioUrl, hasFollow). ' +
  'Navigate to instagram.com/reels/ first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call.';

export async function handleBrowserExtractIgReels(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, IG_REELS_EXTRACTOR_SCRIPT, { extractor: 'ig.reels',
    ...args, dedupeKeys: ['profileUrl', 'caption'],
    scrollDistance: 900, // reels advance roughly one viewport per scroll
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_ig_reels', 'the Instagram Reels feed', 'No reels found. Navigate to instagram.com/reels/ and retry with scrolls:2.');
  }

  return text(formatExtraction('reel', res));
}

// ── browser_extract_ig_search ──

const IG_SEARCH_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('main a[href*="/p/"], main a[href*="/reel/"]')).map(a => ({
  url: 'https://www.instagram.com' + a.getAttribute('href'),
  alt: a.querySelector('img')?.getAttribute('alt')?.substring(0, 120) || null,
  isReel: a.getAttribute('href').includes('/reel/'),
})).filter(p => p.url)
`;

export const browserExtractIgSearchSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractIgSearchDescription =
  'Extract posts from the Instagram Explore page as structured JSON (url, alt, isReel). ' +
  'Navigate to instagram.com/explore/ first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'For hashtag search, navigate to instagram.com/explore/tags/HASHTAG/.';

export async function handleBrowserExtractIgSearch(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, IG_SEARCH_EXTRACTOR_SCRIPT, { extractor: 'ig.search',
    ...args, dedupeKeys: ['url'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_ig_search', 'the Instagram Explore grid', 'No explore posts found. Navigate to instagram.com/explore/ and retry with scrolls:2.');
  }

  return text(formatExtraction('post', res));
}

// ── LinkedIn Extraction Tools ──

// ── browser_extract_li_feed ──

const LI_FEED_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('.feed-shared-update-v2[data-urn*="urn:li:activity"]')).map(post => {
  const actorLink = post.querySelector('.update-components-actor__meta-link') || post.querySelector('.update-components-actor__name a');
  const actorUrl = actorLink?.href?.split('?')[0] || null;
  const nameSpan = actorLink?.querySelector('.update-components-actor__title span[aria-hidden="true"]') || actorLink?.querySelector('span[aria-hidden="true"]');
  const actorName = nameSpan?.textContent?.trim() || null;
  const descSpan = post.querySelector('.update-components-actor__description span[aria-hidden="true"]');
  const headline = descSpan?.textContent?.trim() || null;
  const subDesc = post.querySelector('.update-components-actor__sub-description span[aria-hidden="true"]')?.textContent?.trim() || null;
  const timeMatch = subDesc?.match(/^(\\d+\\s*\\w+)/) || null;
  const time = timeMatch ? timeMatch[1] : (subDesc || null);
  const isPromoted = /Promovido|Promoted/i.test(subDesc || '');
  const textEl = post.querySelector('.feed-shared-update-v2__description, .update-components-text');
  const text = textEl?.innerText?.trim() || null;
  const reactionsBtn = post.querySelector('.social-details-social-counts__reactions-count');
  const reactions = reactionsBtn?.textContent?.trim() || null;
  const commentsEl = post.querySelector('.social-details-social-counts__comments');
  const commentsCount = commentsEl?.textContent?.trim()?.match(/\\d[\\d.,]*/)?.[0] || null;
  const hasImage = !!post.querySelector('.update-components-image img');
  const hasVideo = !!post.querySelector('video, .update-components-linkedin-video');
  const hasArticle = !!post.querySelector('.update-components-article');
  const hasDocument = !!post.querySelector('.update-components-linkedin-document');
  const mediaType = hasVideo ? 'video' : hasDocument ? 'document' : hasArticle ? 'article' : hasImage ? 'image' : 'text';
  const articleTitle = post.querySelector('.update-components-article__title')?.textContent?.trim() || null;
  const articleLink = post.querySelector('.update-components-article a')?.href?.split('?')[0] || null;
  const reshareActor = post.querySelector('.update-components-mini-update-v2');
  const isRepost = !!reshareActor;
  const postUrn = post.getAttribute('data-urn');
  const postUrl = postUrn ? 'https://www.linkedin.com/feed/update/' + postUrn + '/' : null;
  return { author: actorName, authorUrl: actorUrl, headline, time, text, reactions, commentsCount, mediaType, articleTitle, articleLink, isPromoted, isRepost, postUrl };
}).filter(p => p.author || p.text)
`.trim();

export const browserExtractLiFeedSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiFeedDescription =
  'Extract visible LinkedIn feed posts as structured JSON ' +
  '(author, authorUrl, headline, time, text, reactions, commentsCount, mediaType, articleTitle, articleLink, isPromoted, isRepost, postUrl). ' +
  'Navigate to linkedin.com/feed/ first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Much faster than browser_snapshot for data harvesting from the LinkedIn feed.';

export async function handleBrowserExtractLiFeed(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, LI_FEED_EXTRACTOR_SCRIPT, { extractor: 'li.feed',
    ...args, dedupeKeys: ['postUrl'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_feed', 'the LinkedIn home feed', 'No LinkedIn feed posts found. Navigate to linkedin.com/feed/ and retry with scrolls:2.');
  }

  return text(formatExtraction('post', res));
}

// ── browser_extract_li_profile ──

const LI_PROFILE_EXTRACTOR_SCRIPT = `
(() => {
  const name = document.querySelector('.text-heading-xlarge, h1')?.textContent?.trim() || null;
  const headline = document.querySelector('.text-body-medium.break-words')?.textContent?.trim() || null;
  const location = document.querySelector('.text-body-small.inline.t-black--light.break-words')?.textContent?.trim() || null;
  const profilePic = document.querySelector('.pv-top-card-profile-picture__image, img.profile-photo-edit__preview')?.src || null;
  const connectionsEl = Array.from(document.querySelectorAll('span')).find(s => /conexõ|connection/i.test(s.textContent || ''));
  const connections = connectionsEl?.textContent?.trim() || null;
  const aboutSection = document.querySelector('.pv-about-section .inline-show-more-text, section .pv-shared-text-with-see-more span[aria-hidden="true"]');
  const about = aboutSection?.textContent?.trim() || null;
  const sections = Array.from(document.querySelectorAll('section.artdeco-card')).map(s => {
    const heading = (s.querySelector('.pvs-header__title span[aria-hidden="true"]') || s.querySelector('h2 span[aria-hidden="true"]') || s.querySelector('h2'))?.textContent?.trim()?.replace(/\\s+/g, ' ');
    if (!heading) return null;
    const items = Array.from(s.querySelectorAll('li.artdeco-list__item, li.pvs-list__paged-list-item')).map(li => {
      const title = li.querySelector('.t-bold span[aria-hidden="true"], .mr1.t-bold span')?.textContent?.trim();
      const subtitle = li.querySelector('.t-normal span[aria-hidden="true"], .t-14.t-normal span')?.textContent?.trim();
      const meta = li.querySelector('.pvs-entity__caption-wrapper span[aria-hidden="true"]')?.textContent?.trim();
      return { title: title || null, subtitle: subtitle || null, meta: meta || null };
    }).filter(i => i.title);
    return { heading, items };
  }).filter(Boolean);
  const activityPosts = Array.from(document.querySelectorAll('.pv-recent-activity-section li, section .feed-shared-update-v2')).slice(0, 5).map(p => ({
    text: p.querySelector('.feed-shared-update-v2__description, .update-components-text')?.innerText?.trim()?.substring(0, 200) || p.innerText?.trim()?.substring(0, 200),
  }));
  return { name, headline, location, profilePic, connections, about, sections, recentActivity: activityPosts };
})()
`.trim();

export const browserExtractLiProfileSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiProfileDescription =
  'Extract LinkedIn profile data as structured JSON ' +
  '(name, headline, location, profilePic, connections, about, sections[{heading, items[{title, subtitle, meta}]}], recentActivity). ' +
  'Navigate to linkedin.com/in/USERNAME/ first. Sections include Experience, Education, Skills, etc. ' +
  'Use linkedin.com/in/me/ for the logged-in user\'s own profile.';

export async function handleBrowserExtractLiProfile(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, LI_PROFILE_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'li.profile' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const profile = result.result as Record<string, unknown>;
  if (!profile || !profile.name) {
    return emptyExtraction(resolved, 'browser_extract_li_profile', 'a LinkedIn profile page', 'No profile data found. Navigate to linkedin.com/in/USERNAME/ first, then retry.');
  }

  return text(`Profile:\n\n${JSON.stringify(profile)}`);
}

// ── browser_extract_li_post ──

const LI_POST_EXTRACTOR_SCRIPT = `
(() => {
  const post = document.querySelector('.feed-shared-update-v2[data-urn]');
  if (!post) return null;
  const actorLink = post.querySelector('.update-components-actor__meta-link') || post.querySelector('.update-components-actor__name a');
  const nameSpan = actorLink?.querySelector('.update-components-actor__title span[aria-hidden="true"]') || actorLink?.querySelector('span[aria-hidden="true"]');
  const author = nameSpan?.textContent?.trim() || null;
  const authorUrl = actorLink?.href?.split('?')[0] || null;
  const headline = post.querySelector('.update-components-actor__description span[aria-hidden="true"]')?.textContent?.trim() || null;
  const subDesc = post.querySelector('.update-components-actor__sub-description span[aria-hidden="true"]')?.textContent?.trim() || null;
  const text = post.querySelector('.feed-shared-update-v2__description, .update-components-text')?.innerText?.trim() || null;
  const reactions = post.querySelector('.social-details-social-counts__reactions-count')?.textContent?.trim() || null;
  const commentsCountEl = post.querySelector('.social-details-social-counts__comments');
  const commentsCount = commentsCountEl?.textContent?.trim()?.match(/\\d[\\d.,]*/)?.[0] || null;
  const postUrn = post.getAttribute('data-urn');
  const comments = Array.from(document.querySelectorAll('.comments-comment-item, article.comments-comment-entity')).map(c => {
    const cAuthorLink = c.querySelector('a[href*="/in/"]');
    const cName = c.querySelector('.comments-post-meta__name-text span[aria-hidden="true"]')?.textContent?.trim() ||
                  cAuthorLink?.textContent?.trim()?.replace(/\\s+/g, ' ') || null;
    const cUrl = cAuthorLink?.href?.split('?')[0] || null;
    const cText = c.querySelector('.comments-comment-item__main-content, .comments-comment-item-content-body, .feed-shared-inline-show-more-text')?.innerText?.trim() || null;
    const cTime = c.querySelector('time')?.textContent?.trim() || c.querySelector('.comments-comment-item__timestamp')?.textContent?.trim() || null;
    const cLikes = c.querySelector('.comments-comment-social-bar__reactions-count, .social-details-social-counts__reactions-count')?.textContent?.trim() || null;
    return { author: cName, authorUrl: cUrl, text: cText, time: cTime, likes: cLikes };
  }).filter(c => c.text);
  return { author, authorUrl, headline, time: subDesc, text, reactions, commentsCount, postUrn, comments };
})()
`.trim();

export const browserExtractLiPostSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiPostDescription =
  'Extract a single LinkedIn post with comments as structured JSON ' +
  '(author, authorUrl, headline, time, text, reactions, commentsCount, postUrn, comments[{author, authorUrl, text, time, likes}]). ' +
  'Navigate to linkedin.com/feed/update/urn:li:activity:ID/ first. ' +
  'Click "Comentar" button to expand comment section, then scroll to load more comments before extracting.';

export async function handleBrowserExtractLiPost(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, LI_POST_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'li.post' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const post = result.result as Record<string, unknown>;
  if (!post || !post.author) {
    return emptyExtraction(resolved, 'browser_extract_li_post', 'a LinkedIn post page', 'No post data found. Navigate to linkedin.com/feed/update/urn:li:activity:ID/ first, then retry.');
  }

  return text(`Post:\n\n${JSON.stringify(post)}`);
}

// ── browser_extract_li_notifications ──

const LI_NOTIFICATIONS_EXTRACTOR_SCRIPT = `
Array.from(document.querySelectorAll('article.nt-card')).map(card => {
  const isUnread = card.classList.contains('nt-card--unread');
  const link = card.querySelector('a[href*="linkedin.com"]');
  const url = link?.href?.split('&or')[0] || link?.href || null;
  const allText = card.innerText?.trim()?.replace(/\\s+/g, ' ') || null;
  const cleanText = allText?.replace(/^(Notificação não lida\\.\\s*|O status está off-line\\s*)/, '')?.replace(/\\s*há\\s*\\d+.*$/, '')?.trim() || allText;
  const timeEl = Array.from(card.querySelectorAll('span, p')).find(s => /^\\d+\\s*(min|h|d|sem|s|m|dia|hour|day|week|month|mo)/i.test(s.textContent?.trim() || ''));
  const time = timeEl?.textContent?.trim() || null;
  const img = card.querySelector('img')?.src || null;
  return { text: cleanText?.substring(0, 300), time, isUnread, url, image: img };
}).filter(n => n.text && !n.text.includes('funciona melhor no novo aplicativo'))
`.trim();

export const browserExtractLiNotificationsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiNotificationsDescription =
  'Extract LinkedIn notifications as structured JSON (text, time, isUnread, url, image). ' +
  'Navigate to linkedin.com/notifications/ first. Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. ' +
  'Useful for monitoring engagement, connection requests, and mentions.';

export async function handleBrowserExtractLiNotifications(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, LI_NOTIFICATIONS_EXTRACTOR_SCRIPT, { extractor: 'li.notifications',
    ...args, dedupeKeys: ['url', 'text'],
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_notifications', 'the LinkedIn notifications page', 'No notifications found. Navigate to linkedin.com/notifications/ first, then retry.');
  }

  return text(formatExtraction('notification', res));
}

// ── browser_extract_li_messages ──

const LI_MESSAGES_EXTRACTOR_SCRIPT = `
(() => {
  const results = { conversations: [], activeThread: [] };
  results.conversations = Array.from(document.querySelectorAll('.msg-conversation-listitem')).map(c => {
    const name = c.querySelector('.msg-conversation-listitem__participant-names, .msg-conversation-card__participant-names')?.textContent?.trim() || null;
    const snippet = c.querySelector('.msg-conversation-listitem__message-snippet, .msg-conversation-card__message-snippet')?.textContent?.trim()?.substring(0, 150) || null;
    const time = c.querySelector('.msg-conversation-listitem__time-stamp, .msg-conversation-card__time-stamp, time')?.textContent?.trim() || null;
    const isUnread = c.classList.contains('msg-conversation-listitem--unread');
    const link = c.querySelector('a')?.href || null;
    return { name, lastMessage: snippet, time, isUnread, url: link };
  }).filter(c => c.name);
  results.activeThread = Array.from(document.querySelectorAll('.msg-s-message-list__event, .msg-s-event-listitem')).map(m => {
    const sender = m.querySelector('.msg-s-message-group__name, .msg-s-event-listitem__link')?.textContent?.trim() || null;
    const text = m.querySelector('.msg-s-event-listitem__body, .msg-s-event-listitem__message-bubble')?.textContent?.trim()?.substring(0, 500) || null;
    const time = m.querySelector('.msg-s-message-group__timestamp, time')?.textContent?.trim() || null;
    const isIncoming = !m.classList.contains('msg-s-message-list__event--outgoing');
    return { sender, text, time, direction: isIncoming ? 'in' : 'out' };
  }).filter(m => m.text);
  return results;
})()
`.trim();

export const browserExtractLiMessagesSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiMessagesDescription =
  'Extract LinkedIn messaging data as structured JSON with two arrays: ' +
  'conversations[{name, lastMessage, time, isUnread, url}] (sidebar list) and ' +
  'activeThread[{sender, text, time, direction}] (open conversation messages). ' +
  'Navigate to linkedin.com/messaging/ first. Click a conversation to load its messages. ' +
  'To send a message: browser_fill on .msg-form__contenteditable then browser_click on .msg-form__send-button.';

export async function handleBrowserExtractLiMessages(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, LI_MESSAGES_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'li.messages' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const data = result.result as Record<string, unknown>;
  const convos = data?.conversations as Array<Record<string, unknown>> || [];
  const msgs = data?.activeThread as Array<Record<string, unknown>> || [];
  if (convos.length === 0 && msgs.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_messages', 'LinkedIn messaging', 'No messages found. Navigate to linkedin.com/messaging/ first, then retry.');
  }

  return text(`${convos.length} conversation(s), ${msgs.length} message(s) in active thread:\n\n${JSON.stringify(data)}`);
}

// ── browser_extract_li_search_people ──

const LI_SEARCH_PEOPLE_EXTRACTOR_SCRIPT = `
(() => {
  const main = document.querySelector('main') || document.body;
  const profileLinks = Array.from(main.querySelectorAll('a[href*="/in/"]')).filter(a => {
    const href = a.getAttribute('href') || '';
    return href.match(/\\/in\\/[^/]+\\/?$/) && !href.includes('/search/') && a.textContent?.trim()?.length > 2;
  });
  const seen = new Set();
  return profileLinks.map(a => {
    const href = a.href?.split('?')[0];
    if (seen.has(href)) return null;
    seen.add(href);
    const card = a.parentElement;
    if (!card) return null;
    const pEls = Array.from(card.querySelectorAll('p'));
    const nameText = a.textContent?.trim()?.replace(/\\s+/g, ' ')?.replace(/\\s*•.*/, '') || null;
    const headline = pEls[1]?.textContent?.trim() || null;
    const location = pEls[2]?.textContent?.trim() || null;
    const currentRole = pEls.find(p => /^(Atual|Current)/i.test(p.textContent?.trim() || ''))?.textContent?.trim() || null;
    const followers = pEls.find(p => /seguidores|followers/i.test(p.textContent?.trim() || ''))?.textContent?.trim() || null;
    const mutual = pEls.find(p => /em comum|mutual/i.test(p.textContent?.trim() || ''))?.textContent?.trim() || null;
    const connectBtn = card.querySelector('button');
    const btnText = connectBtn?.textContent?.trim();
    const img = card.querySelector('img')?.src || null;
    return {
      name: nameText?.substring(0, 80),
      profileUrl: href,
      headline: headline?.substring(0, 200) || null,
      location: location?.substring(0, 80) || null,
      currentRole: currentRole?.substring(0, 150) || null,
      followers: followers?.substring(0, 40) || null,
      mutual: mutual?.substring(0, 80) || null,
      actionButton: (btnText && btnText.length < 30) ? btnText : null,
      image: img,
    };
  }).filter(Boolean);
})()
`.trim();

export const browserExtractLiSearchPeopleSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiSearchPeopleDescription =
  'Extract LinkedIn people search results as structured JSON ' +
  '(name, profileUrl, headline, location, mutual, actionButton, image). ' +
  'Navigate to linkedin.com/search/results/people/?keywords=QUERY first. ' +
  'Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call. Also works on linkedin.com/search/results/all/.';

export async function handleBrowserExtractLiSearchPeople(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, LI_SEARCH_PEOPLE_EXTRACTOR_SCRIPT, { extractor: 'li.search_people',
    ...args, dedupeKeys: ['profileUrl'],
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_search_people', 'LinkedIn people search results', 'No search results found. Navigate to linkedin.com/search/results/people/?keywords=QUERY first, then retry.');
  }

  return text(formatExtraction('result', res));
}

// ── browser_extract_li_network ──

const LI_NETWORK_EXTRACTOR_SCRIPT = `
(() => {
  const results = { invitations: [], suggestions: [] };
  const invCards = document.querySelectorAll('.invitation-card, [data-view-name="invitation-card"]');
  results.invitations = Array.from(invCards).map(inv => {
    const name = inv.querySelector('.invitation-card__name, span[aria-hidden="true"]')?.textContent?.trim() || null;
    const subtitle = inv.querySelector('.invitation-card__subtitle, .invitation-card__occupation')?.textContent?.trim() || null;
    const acceptBtn = inv.querySelector('button[aria-label*="Aceitar"], button[aria-label*="Accept"]');
    const ignoreBtn = inv.querySelector('button[aria-label*="Ignorar"], button[aria-label*="Ignore"]');
    const profileLink = inv.querySelector('a[href*="/in/"]')?.href?.split('?')[0] || null;
    return { name, subtitle, profileUrl: profileLink, acceptLabel: acceptBtn?.getAttribute('aria-label') || null, ignoreLabel: ignoreBtn?.getAttribute('aria-label') || null };
  }).filter(i => i.name);
  const followBtns = Array.from(document.querySelectorAll('main button')).filter(b => {
    const t = b.textContent?.trim();
    return t === 'Seguir' || t === '+ Seguir' || t === 'Follow' || t === '+ Follow' || t === 'Conectar' || t === 'Connect';
  });
  const seen = new Set();
  results.suggestions = followBtns.map(btn => {
    let card = btn.parentElement;
    for (let i = 0; i < 8; i++) {
      if (!card) break;
      if (card.querySelector('img') && card.querySelector('a[href*="/in/"]')) break;
      card = card.parentElement;
    }
    if (!card) return null;
    const profileLink = card.querySelector('a[href*="/in/"]');
    const url = profileLink?.href?.split('?')[0];
    if (!url || seen.has(url)) return null;
    seen.add(url);
    const allText = card.innerText?.trim()?.split('\\n').filter(t => t.trim().length > 1) || [];
    const name = allText[0]?.trim() || null;
    const nameClean = name?.replace(/[,\\s]*(Top Voice|Premium|Verificado|Verified).*$/i, '')?.trim();
    const subtitle = allText.find(t => {
      const clean = t.trim();
      return clean !== name && clean !== nameClean && !clean.includes('Seguir') && !clean.includes('Follow') && !clean.includes('Conectar') && !clean.includes('Connect') && !/^\\d/.test(clean) && clean.length > 5;
    })?.trim() || null;
    const followersText = allText.find(t => /seguidores|followers/i.test(t))?.trim() || null;
    const img = card.querySelector('img')?.src || null;
    return { name, subtitle, followers: followersText, profileUrl: url, action: btn.textContent?.trim(), image: img };
  }).filter(Boolean);
  return results;
})()
`.trim();

export const browserExtractLiNetworkSchema = {
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiNetworkDescription =
  'Extract LinkedIn My Network data as structured JSON with two arrays: ' +
  'invitations[{name, subtitle, profileUrl, acceptLabel, ignoreLabel}] (pending connection requests) and ' +
  'suggestions[{name, subtitle, followers, profileUrl, action, image}] (people/creators to follow or connect). ' +
  'Navigate to linkedin.com/mynetwork/ first. Scroll down to load more suggestions. ' +
  'To accept an invitation: browser_click on button with the acceptLabel. ' +
  'To connect: browser_click on the respective Conectar/Connect button.';

export async function handleBrowserExtractLiNetwork(args: { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const result = await ni.evaluate(resolved.sessionId, LI_NETWORK_EXTRACTOR_SCRIPT, resolved.tabId, { extractor: 'li.network' });
  if (result.error) return text(`Extract failed: ${result.error}`);

  const data = result.result as Record<string, unknown>;
  const invitations = data?.invitations as Array<Record<string, unknown>> || [];
  const suggestions = data?.suggestions as Array<Record<string, unknown>> || [];
  if (invitations.length === 0 && suggestions.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_network', 'the LinkedIn My Network page', 'No network data found. Navigate to linkedin.com/mynetwork/ first, then retry.');
  }

  return text(`${invitations.length} invitation(s), ${suggestions.length} suggestion(s):\n\n${JSON.stringify(data)}`);
}

// ── browser_extract_li_jobs ──

const LI_JOBS_EXTRACTOR_SCRIPT = `
(() => {
  const jobs = [];
  const seen = new Set();

  // --- Search results page (/jobs/search/) ---
  const searchCards = document.querySelectorAll('[data-occludable-job-id]');
  searchCards.forEach(card => {
    const jobId = card.getAttribute('data-occludable-job-id');
    if (seen.has(jobId)) return;
    seen.add(jobId);

    const titleLink = card.querySelector('a[href*="/jobs/view/"]');
    const title = titleLink?.querySelector('span[aria-hidden="true"]')?.textContent?.trim()
      || titleLink?.querySelector('strong')?.textContent?.trim() || null;
    const jobUrl = titleLink?.href?.split('?')[0] || null;

    const company = card.querySelector('.artdeco-entity-lockup__subtitle')?.textContent?.trim()?.replace(/\\s+/g, ' ') || null;
    const companyLink = card.querySelector('a[href*="/company/"]');
    const companyUrl = companyLink?.href?.split('?')[0] || null;

    const location = card.querySelector('.artdeco-entity-lockup__caption')?.textContent?.trim()?.replace(/\\s+/g, ' ') || null;

    const logo = card.querySelector('img')?.src || null;
    const footerText = card.querySelector('.job-card-container__footer-wrapper')?.textContent?.trim()?.replace(/\\s+/g, ' ') || '';
    const promoted = /Promovida|Promoted/i.test(footerText);
    const easyApply = /Candidatura simplificada|Easy Apply/i.test(footerText);

    // Salary: sometimes in metadata items
    const allText = card.innerText || '';
    const salaryMatch = allText.match(/(?:R\\$|US\\$|\\$)[\\s\\d.,\\/]+(?:por\\s+hr|por\\s+m[eê]s|per\\s+hr|per\\s+month|yr|hr|k)?(?:\\s*-\\s*(?:R\\$|US\\$|\\$)?[\\s\\d.,\\/]+(?:por\\s+hr|por\\s+m[eê]s|per\\s+hr|per\\s+month|yr|hr|k)?)?/i);
    const salary = salaryMatch ? salaryMatch[0].trim() : null;

    if (title) jobs.push({ jobId, title, company, companyUrl, location, salary, jobUrl, logo, promoted, easyApply, postedDate: null });
  });

  // --- Homepage (/jobs/) — recommended/top-applicant/easy-apply cards ---
  if (jobs.length === 0) {
    const homeLinks = document.querySelectorAll('main a[href*="/jobs/collections/"], main a[href*="/jobs/view/"]');
    homeLinks.forEach(a => {
      const href = a.getAttribute('href') || '';
      if (!href.includes('/jobs/collections/') && !href.includes('/jobs/view/')) return;
      const pEls = Array.from(a.querySelectorAll('p'));
      if (pEls.length < 2) return; // skip "View all" links

      // Extract jobId from URL if present
      const idMatch = href.match(/currentJobId=(\\d+)/) || href.match(/\\/jobs\\/view\\/(\\d+)/);
      const jobId = idMatch ? idMatch[1] : null;
      if (jobId && seen.has(jobId)) return;
      if (jobId) seen.add(jobId);

      // Title: first p, strip "(Vaga verificada)" suffix and duplicated text
      const rawTitle = pEls[0]?.textContent?.trim() || '';
      const title = rawTitle
        .replace(/\\s*\\(Vaga verificada\\).*/i, '')
        .replace(/\\s*\\(Verified listing\\).*/i, '')
        .trim() || null;
      if (!title) return;

      // Parse p elements: filter out dots and noise
      const texts = pEls.map(p => p.textContent?.trim()).filter(t => t && t !== '\\u2022' && t !== '\\u00b7' && t.length > 1);
      let company = null;
      let locationVal = null;
      let salary = null;
      let postedDate = null;
      const promoted = /Promovida|Promoted/i.test(a.innerText || '');
      const easyApply = /Candidatura simplificada|Easy Apply/i.test(a.innerText || '');

      if (texts.length >= 2) company = texts[1];
      if (texts.length >= 3) locationVal = texts[2];

      // Find salary in any p
      for (const t of texts) {
        const sm = t.match(/(?:R\\$|US\\$|\\$)[\\s\\d.,\\/]+(?:por\\s+hr|por\\s+m[eê]s|per\\s+hr|per\\s+month|yr|hr|k)?(?:\\s*-\\s*(?:R\\$|US\\$|\\$)?[\\s\\d.,\\/]+(?:por\\s+hr|por\\s+m[eê]s|per\\s+hr|per\\s+month|yr|hr|k)?)?/i);
        if (sm) { salary = sm[0].trim(); break; }
      }

      // Find posted date in any p
      for (const t of texts) {
        const dm = t.match(/(?:Anunciada\\s+h[aá]|Posted)\\s+.+/i);
        if (dm) { postedDate = dm[0].trim(); break; }
      }

      // Remove noise from company/location
      if (/^(Promovida|Promoted|Candidatura|Easy Apply)$/i.test(company || '')) company = null;
      if (/^(Promovida|Promoted|Candidatura|Easy Apply)$/i.test(locationVal || '')) locationVal = null;

      const jobUrl = jobId ? 'https://www.linkedin.com/jobs/view/' + jobId + '/' : null;
      const logo = a.querySelector('img')?.src || null;

      jobs.push({ jobId, title, company, companyUrl: null, location: locationVal, salary, jobUrl, logo, promoted, easyApply, postedDate });
    });
  }

  return jobs;
})()
`.trim();

export const browserExtractLiJobsSchema = {
  ...pagedExtractorFields,
  sessionId: z.string().optional().describe('Browser session ID. If omitted, auto-selects the only open session.'),
  tabId: tabIdField,
};

export const browserExtractLiJobsDescription =
  'Extract LinkedIn job listings as structured JSON ' +
  '(jobId, title, company, companyUrl, location, salary, jobUrl, logo, promoted, easyApply, postedDate). ' +
  'Works on linkedin.com/jobs/ (recommendations) and linkedin.com/jobs/search/?keywords=QUERY&location=LOCATION. ' +
  'Pass scrolls/minItems to auto-scroll, extract, and dedupe in ONE call.';

export async function handleBrowserExtractLiJobs(args: PagedArgs & { sessionId?: string; tabId?: string }) {
  const resolved = await ni.resolveSession(args.sessionId, undefined, args.tabId);
  if ('error' in resolved) return text(resolved.error);

  const res = await runPagedExtractor(resolved.sessionId, resolved.tabId, LI_JOBS_EXTRACTOR_SCRIPT, { extractor: 'li.jobs',
    ...args, dedupeKeys: ['jobId', 'jobUrl'], scrollIfEmpty: true,
  });
  if ('error' in res) return text(`Extract failed: ${res.error}`);
  if (res.items.length === 0) {
    return emptyExtraction(resolved, 'browser_extract_li_jobs', 'LinkedIn job listings', 'No job listings found. Navigate to linkedin.com/jobs/ or linkedin.com/jobs/search/?keywords=QUERY first, then retry with scrolls:2.');
  }

  return text(formatExtraction('job', res));
}

// ── The extension backend's fixed readers ──
// The extension (SynaBun Browser Bridge) never runs these strings: it ships each one as a fixed function, generated
// from this table (scripts/extension/build-browser-readers.mjs → browser-extension/readers-generated.js; a test keeps
// the two equal), and runs it by its id in the isolated world. The Playwright backend runs the strings themselves,
// unchanged. A scroll target is the expression of the container a paged extractor scrolls (window when absent).
export const WA_CHATS_SCROLL_TARGET = `document.querySelector('#pane-side')`;
export const WA_MESSAGES_SCROLL_TARGET = SCROLLABLE_ANCESTOR('div.copyable-text[data-pre-plain-text]');

export const BROWSER_EXTRACTOR_SOURCES: Readonly<Record<string, { script: string; scrollTarget?: string }>> = Object.freeze({
  'x.tweets': { script: TWEET_EXTRACTOR_SCRIPT },
  'fb.posts': { script: FB_POST_EXTRACTOR_SCRIPT },
  'fb.groups': { script: FB_GROUPS_EXTRACTOR_SCRIPT },
  'fb.composer_state': { script: FB_COMPOSER_STATE_SCRIPT },
  'tiktok.feed': { script: TIKTOK_FEED_EXTRACTOR_SCRIPT },
  'tiktok.search': { script: TIKTOK_SEARCH_EXTRACTOR_SCRIPT },
  'tiktok.studio': { script: TIKTOK_STUDIO_EXTRACTOR_SCRIPT },
  'tiktok.profile': { script: TIKTOK_PROFILE_EXTRACTOR_SCRIPT },
  'tiktok.account': { script: TIKTOK_ACCOUNT_SCRIPT },
  'wa.chats': { script: WA_CHATS_EXTRACTOR_SCRIPT, scrollTarget: WA_CHATS_SCROLL_TARGET },
  'wa.messages': { script: WA_MESSAGES_EXTRACTOR_SCRIPT, scrollTarget: WA_MESSAGES_SCROLL_TARGET },
  'ig.feed': { script: IG_FEED_EXTRACTOR_SCRIPT },
  'ig.profile': { script: IG_PROFILE_EXTRACTOR_SCRIPT },
  'ig.post': { script: IG_POST_EXTRACTOR_SCRIPT },
  'ig.reels': { script: IG_REELS_EXTRACTOR_SCRIPT },
  'ig.search': { script: IG_SEARCH_EXTRACTOR_SCRIPT },
  'li.feed': { script: LI_FEED_EXTRACTOR_SCRIPT },
  'li.profile': { script: LI_PROFILE_EXTRACTOR_SCRIPT },
  'li.post': { script: LI_POST_EXTRACTOR_SCRIPT },
  'li.notifications': { script: LI_NOTIFICATIONS_EXTRACTOR_SCRIPT },
  'li.messages': { script: LI_MESSAGES_EXTRACTOR_SCRIPT },
  'li.search_people': { script: LI_SEARCH_PEOPLE_EXTRACTOR_SCRIPT },
  'li.network': { script: LI_NETWORK_EXTRACTOR_SCRIPT },
  'li.jobs': { script: LI_JOBS_EXTRACTOR_SCRIPT },
});
