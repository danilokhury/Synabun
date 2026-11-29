// The page's memory list, read without holding the server's thread.
//
// GET /api/memories?links=false&offset=…&limit=… used to run, for every page of the list, one statement on the
// server's own connection: every live memory sorted by creation time, then LIMIT / OFFSET. No index gives that order
// for the live rows, so SQLite read all of them whole into a sorter, each time: on the owner's store (36,868 memories
// whose rows start with a vector) 215-296 ms a page on an idle machine and 0.6-7.7 s on a busy one, fifteen pages a
// load, and nothing else was answered meanwhile (the `[loop-stall]` lines that name
// `SELECT id, content, category, subcategory, …`; 2026-11-28, when the page could not load its own modules behind it).
//
// Here the same answer costs two small reads and one read of the page's own rows, all on the retrieval reader's
// thread (mcp-server retrieval-reader.ts: a read-only connection of its own):
//  - the order: the id of every live memory (the index on `trashed_at, id, …` holds it) and the creation time of
//    every memory (the index on `created_at` holds it), joined by rowid and sorted here. Neither read touches a
//    row. It is kept for as long as the list's stamp (lib/memory-list-stamp.js) stays the same, so the pages of one
//    load share it;
//  - a page: its 2,500 rows by id (10-30 ms on that store), put back in the order.
// The rows and their order are exactly the ones `ORDER BY created_at DESC, id DESC` gives (tests/memory-list-read.test.mjs
// compares them on the real schema). No index is added and nothing is written.

/** The id of every live memory, by rowid. */
export const LIVE_IDS_SQL = 'SELECT rowid AS r, id FROM memories WHERE trashed_at IS NULL';
/** The creation time of every memory, by rowid. */
export const CREATED_SQL = 'SELECT rowid AS r, created_at FROM memories';
/** The columns of a memory in the list: everything but its vector. */
export const MEMORY_LIST_COLUMNS = 'id, content, category, subcategory, project, tags, importance, source, '
  + 'created_at, updated_at, accessed_at, access_count, related_files, related_memory_ids, file_checksums, trashed_at, source_session_chunks';
/** Ids in one statement (SQLite takes 32,766 variables; a page is at most 10,000 rows). */
const IDS_PER_READ = 5000;

/**
 * The ids of the live memories, newest first; equal times by id, the greater first: `ORDER BY created_at DESC, id DESC`.
 * @param {Array<{ r: number, id: string }>} live
 * @param {Array<{ r: number, created_at: string }>} created
 * @returns {string[]}
 */
export function orderLiveIds(live, created) {
  const at = new Map();
  for (const row of created) at.set(row.r, row.created_at);
  const rows = live.map((row) => ({ id: row.id, at: at.get(row.r) ?? '' }));
  rows.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  return rows.map((row) => row.id);
}

/**
 * @param {object} o
 * @param {(sql: string, params?: unknown[]) => Promise<Array<Record<string, any>>>} o.read one read-only statement,
 *   all its rows (readRows of the retrieval reader).
 * @param {(row: Record<string, any>) => object} o.toMemory a row as the list's memory (`{ id, ...payload }`).
 */
export function createMemoryListReader({ read, toMemory }) {
  /** The order in use: `{ stamp, ids }` once read, with `pending` while it is being read. */
  let kept = null;

  async function readOrder() {
    // One after the other: the reader has one thread, and the second read is the cheaper one to repeat.
    const live = await read(LIVE_IDS_SQL);
    const created = await read(CREATED_SQL);
    return orderLiveIds(live, created);
  }

  /** The order for the list as `stamp` names it. A list without a stamp (it could not be read) is ordered each time. */
  async function order(stamp) {
    if (stamp === null || stamp === undefined) return readOrder();
    if (kept?.stamp === stamp) return kept.ids ?? kept.pending;
    const entry = { stamp, ids: null, pending: null };
    entry.pending = readOrder().then((ids) => { entry.ids = ids; entry.pending = null; return ids; }, (error) => {
      if (kept === entry) kept = null; // never keep a failure
      throw error;
    });
    kept = entry;
    return entry.pending;
  }

  /** The live memories with these ids, in this order. One that was trashed or deleted since the order was read is left out. */
  async function rowsOf(ids) {
    const byId = new Map();
    for (let from = 0; from < ids.length; from += IDS_PER_READ) {
      const slice = ids.slice(from, from + IDS_PER_READ);
      const rows = await read(`SELECT ${MEMORY_LIST_COLUMNS} FROM memories WHERE trashed_at IS NULL AND id IN (${slice.map(() => '?').join(',')})`, slice);
      for (const row of rows) byId.set(row.id, row);
    }
    const out = [];
    for (const id of ids) { const row = byId.get(id); if (row) out.push(toMemory(row)); }
    return out;
  }

  return {
    /**
     * One page of the live memories and how many there are.
     * @param {{ offset?: number, limit: number }} page
     * @param {{ stamp?: string | null }} [options] the list's stamp, when the caller has it: the order is kept for it.
     * @returns {Promise<{ rows: object[], total: number }>}
     */
    async page({ offset = 0, limit } = {}, { stamp = null } = {}) {
      const ids = await order(stamp);
      return { rows: await rowsOf(ids.slice(offset, offset + limit)), total: ids.length };
    },
    /** Every live memory, newest first. */
    async all({ stamp = null } = {}) {
      return rowsOf(await order(stamp));
    },
    /** Forget the kept order (the store was closed or replaced). */
    forget() { kept = null; },
  };
}
