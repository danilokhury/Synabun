import { z } from 'zod/v3';
import { getDb } from '../services/sqlite.js';
import { scanRows } from '../services/retrieval-reader.js';
import { hashFiles, resolveStoredPath } from '../services/file-checksums.js';
import { fileExcerpt } from '../services/file-excerpt.js';
import { recordStaleVerdict } from '../services/edit-stale.js';
import { projectRoot } from '../config.js';
import { judgeStaleMemory } from '../services/memory-judgments.js';
import { surfaceConfig } from '../services/typesafe-config.js';
import { coerceStringArray } from './utils.js';
import { text } from './response.js';

const MAX_JUDGED = 20;
const JUDGE_CONCURRENCY = 4;
/** How long the loops over rows and file references may hold the event loop before it gets a turn. */
const SLICE_MS = 8;

// Moved to services/file-excerpt.ts (shared with the edit-time stale check);
// re-exported so existing importers keep working.
export { fileExcerpt };

const syncShape = {
  project: z
    .string()
    .optional()
    .describe('Optional: only check memories for this project.'),
  categories: coerceStringArray()
    .optional()
    .describe('Optional: only check memories in these categories. The others are not hashed or counted.'),
  limit: z
    .coerce.number()
    .min(1)
    .max(1000)
    .optional()
    .describe('Max stale memories to return (default 50). Keep low to avoid output overflow.'),
};

const argumentNames = (names: string[]) => names.map(name => `'${name}'`).join(', ');

/**
 * A strict object, not a raw shape: from a shape the MCP SDK builds an object that drops unknown keys in silence, so
 * { action: "status" } was a check of every memory. The published JSON Schema is the same for both. Registered with
 * registerTool (tool() takes shapes only); never pass the shape to update(), which would make it lenient again.
 */
export const syncSchema = z.object(syncShape, {
  errorMap: (issue, ctx) => ({
    message: issue.code === z.ZodIssueCode.unrecognized_keys
      ? `Unknown argument${issue.keys.length === 1 ? '' : 's'} ${argumentNames(issue.keys)}. sync takes only ${argumentNames(Object.keys(syncShape))}. Nothing was checked.`
      : ctx.defaultError,
  }),
}).strict();

export const syncDescription =
  'Check for stale memories whose related files have changed. Compares stored file checksums against current hashes. Returns compact output (ID + changed files only, no content). Takes only "project", "categories" and "limit": any other argument is refused, and every call is a check (there is no "action"). Scope it with "project" and/or "categories": both are applied before any file is read, and the counts cover only that scope. Without them ALL memories are checked. Default limit is 50; increase only when using a narrow filter.';

interface ChecksumRow { id: string; project: string; category: string; importance: number | null; file_checksums: string }

/**
 * Every live memory in scope with checksums to compare, newest first. One statement over the columns the check needs;
 * content is read later, for the few memories that are judged. The rowid decides between equal timestamps, which is
 * the order the paged read gave.
 */
async function checksumRows(project?: string, categories?: string[]): Promise<ChecksumRow[]> {
  const params: string[] = [];
  let scope = '';
  if (project) { scope += ' AND project = ?'; params.push(project); }
  if (categories?.length) { scope += ' AND category IN (SELECT value FROM json_each(?))'; params.push(JSON.stringify(categories)); }
  return await scanRows(`
    SELECT id, project, category, importance, file_checksums
    FROM memories
    WHERE trashed_at IS NULL AND file_checksums IS NOT NULL AND file_checksums NOT IN ('', '{}')${scope}
    ORDER BY created_at DESC, rowid`, params) as ChecksumRow[];
}

/** Gives the event loop a turn whenever the work since the last one took SLICE_MS. */
function createBreather(): () => Promise<void> | void {
  let since = performance.now();
  return () => {
    if (performance.now() - since < SLICE_MS) return;
    return new Promise<void>(resolve => setImmediate(() => { since = performance.now(); resolve(); }));
  };
}

function storedChecksums(json: string): Record<string, string> {
  try { return JSON.parse(json) ?? {}; } catch { return {}; }
}

export async function handleSync(args: { project?: string; categories?: string[]; limit?: number }) {
  // The project registry is a file: read it once per project, not once per file reference.
  const roots = new Map<string, string | null>();
  const rootOf = (project: string): string | null => {
    let root = roots.get(project);
    if (root === undefined) roots.set(project, root = projectRoot(project));
    return root;
  };

  // Only evaluate memories with stored file_checksums — we need a baseline to compare against.
  // Memories with related_files but no checksums are legacy; we can't determine staleness without a baseline.
  const rows = await checksumRows(args.project, args.categories);
  const breathe = createBreather();
  const withChecksums: Array<{ row: ChecksumRow; files: Array<{ file: string; hash: string; path: string | null }> }> = [];
  const paths = new Set<string>();
  for (const row of rows) {
    await breathe();
    // The same relative path in two projects is two files, so what is hashed once is the resolved path.
    const files = Object.entries(storedChecksums(row.file_checksums))
      .map(([file, hash]) => ({ file, hash, path: resolveStoredPath(file, rootOf(row.project)) }));
    if (files.length === 0) continue;
    for (const { path } of files) if (path) paths.add(path);
    withChecksums.push({ row, files });
  }
  const hashes = await hashFiles(paths);

  const stale: Array<{
    id: string;
    project: string;
    category: string;
    importance: number;
    stale_files: string[];
    /** Per changed file: P(memory still accurate), or null when unjudged. */
    verdicts: Record<string, number | null>;
  }> = [];

  for (const { row, files } of withChecksums) {
    await breathe();
    const changed = files.filter(({ path, hash }) => {
      const current = path ? hashes.get(path) : null;
      return current && current !== hash; // No current hash: file not found — can't compare, skip
    });
    if (changed.length > 0) {
      stale.push({
        id: row.id,
        project: row.project,
        category: row.category,
        importance: row.importance ?? 5,
        stale_files: changed.map(({ file }) => file),
        verdicts: {},
      });
    }
  }

  if (stale.length === 0) {
    const scopeMsg = args.categories ? ` in categories [${args.categories.join(', ')}]` : '';
    return text(`All clear — checked ${withChecksums.length} memories with stored checksums${scopeMsg}, none are stale.`);
  }

  // Sort by importance descending
  stale.sort((a, b) => b.importance - a.importance);

  // Apply limit
  const maxResults = args.limit ?? 50;
  const limited = stale.slice(0, maxResults);
  const truncated = stale.length > maxResults;

  // A changed checksum only says the bytes moved. Ask, for the most important
  // changed memories, whether what the memory claims moved with them. One
  // request per (memory, file); bounded, concurrent, never blocking the diff.
  const settings = surfaceConfig('stale-check');
  const threshold = settings.minConfidence ?? 0.6;
  let judgedPairs = 0;
  if (settings.enabled) {
    const pairs: Array<{ mem: (typeof limited)[number]; file: string }> = [];
    for (const mem of limited) for (const file of mem.stale_files) if (pairs.length < MAX_JUDGED) pairs.push({ mem, file });
    const judgedIds = JSON.stringify([...new Set(pairs.map(({ mem }) => mem.id))]);
    const judgedRows = getDb().prepare('SELECT id, content FROM memories WHERE id IN (SELECT value FROM json_each(?))').all(judgedIds) as Array<{ id: string; content: string }>;
    const contents = new Map(judgedRows.map(row => [row.id, row.content]));
    for (let i = 0; i < pairs.length; i += JUDGE_CONCURRENCY) {
      await Promise.all(pairs.slice(i, i + JUDGE_CONCURRENCY).map(async ({ mem, file }) => {
        const target = resolveStoredPath(file, rootOf(mem.project));
        const content = contents.get(mem.id);
        const excerpt = target && content !== undefined ? fileExcerpt(target, content) : null;
        if (!target || content === undefined || !excerpt) { mem.verdicts[file] = null; return; }
        const p = await judgeStaleMemory(content, { path: file, excerpt: excerpt.excerpt, truncated: excerpt.truncated }, { entityId: mem.id, origin: 'tool', project: mem.project });
        mem.verdicts[file] = p;
        if (p === null) return;
        judgedPairs++;
        // Keep the verdict beside the memory, like the edit-time check does, so
        // recall and the verify job can use it until the file or memory moves.
        const revision = Number((getDb().prepare('SELECT MAX(revision) AS n FROM memory_revisions WHERE memory_id=?').get(mem.id) as { n: number } | undefined)?.n || 1);
        recordStaleVerdict(mem.id, file, { p, hash: hashes.get(target) ?? null, rev: revision, at: new Date().toISOString(), session: null });
      }));
    }
  }
  const verdictOf = (mem: (typeof limited)[number]): 'stale' | 'accurate' | 'unjudged' => {
    const values = mem.stale_files.map(f => mem.verdicts[f]).filter((v): v is number => v !== null && v !== undefined);
    if (!values.length) return 'unjudged';
    return Math.min(...values) >= threshold ? 'accurate' : 'stale';
  };
  const groups = { stale: [] as typeof limited, accurate: [] as typeof limited, unjudged: [] as typeof limited };
  for (const mem of limited) groups[verdictOf(mem)].push(mem);

  // Compact output — IDs and changed files only, no full content
  const scopeMsg = args.categories ? ` in [${args.categories.join(', ')}]` : '';
  let msg = `Found ${stale.length} memories with changed files${scopeMsg} (out of ${withChecksums.length} with checksums)`;
  if (truncated) msg += ` — showing first ${maxResults}`;
  msg += judgedPairs ? `; ${judgedPairs} memory/file pair${judgedPairs === 1 ? '' : 's'} judged for whether the memory still holds.` : '.';
  msg += '\n';
  const line = (mem: (typeof limited)[number]) => {
    const per = mem.stale_files.map(f => { const p = mem.verdicts[f]; return p === null || p === undefined ? f : `${f} (still accurate ${Math.round(p * 100)}%)`; });
    return `${mem.id} | ${mem.category} | imp:${mem.importance}\n  Changed: ${per.join(', ')}\n`;
  };
  if (groups.stale.length) msg += `\nSTALE — judged no longer accurate (${groups.stale.length}):\n${groups.stale.map(line).join('')}`;
  if (groups.accurate.length) msg += `\nCHANGED BUT STILL ACCURATE (${groups.accurate.length}) — the file moved, the memory holds:\n${groups.accurate.map(line).join('')}`;
  if (groups.unjudged.length) msg += `\n${settings.enabled && judgedPairs ? 'UNJUDGED' : 'CHECKSUM CHANGED'} (${groups.unjudged.length})${settings.enabled ? ' — judgment unavailable or file unreadable' : ''}:\n${groups.unjudged.map(line).join('')}`;

  msg += `\nTo get full content: use recall with the memory ID, or memories with action "by-category".`;

  return text(msg);
}
