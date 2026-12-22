import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { open } from 'fs/promises';
import { isAbsolute, resolve } from 'path';
import { isHttpMode } from './identity.js';

/**
 * Where a stored file path points. Absolute paths are used as-is. A relative
 * path is relative to its project's root (`baseDir`, from the project
 * registry). Without one, it falls back to process.cwd() only for a stdio MCP
 * server, which Claude Code starts inside the project; over HTTP the process
 * is the Neural Interface, whose cwd says nothing about the caller, so an
 * unanchored relative path resolves to nothing rather than to the wrong file.
 */
export function resolveStoredPath(filePath: string, baseDir?: string | null): string | null {
  if (!filePath) return null;
  if (isAbsolute(filePath)) return filePath;
  if (baseDir) return resolve(baseDir, filePath);
  if (isHttpMode()) return null;
  return resolve(filePath);
}

/**
 * Compute SHA-256 hash of a file's content.
 * Returns null if the path cannot be anchored, or the file doesn't exist or
 * can't be read.
 */
export function hashFile(filePath: string, baseDir?: string | null): string | null {
  try {
    const absPath = resolveStoredPath(filePath, baseDir);
    if (!absPath) return null;
    const content = readFileSync(absPath);
    return createHash('sha256').update(content).digest('hex');
  } catch {
    return null;
  }
}

/**
 * Compute checksums for an array of related file paths.
 * Returns a Record mapping each file path (as given) to its SHA-256 hash.
 * Files that can't be read are omitted from the result.
 */
export function computeChecksums(filePaths: string[], baseDir?: string | null): Record<string, string> {
  const checksums: Record<string, string> = {};
  for (const fp of filePaths) {
    const hash = hashFile(fp, baseDir);
    if (hash) checksums[fp] = hash;
  }
  return checksums;
}

const HASH_CHUNK_BYTES = 256 * 1024;
const HASH_LANES = 4;
/** readFileSync, and so hashFile, refuses a larger file: no stored checksum can be one's. */
const MAX_HASHED_BYTES = 2 ** 31 - 1;

/** hashFile for a path that is already resolved, read in chunks off the event loop. */
async function hashResolved(absPath: string, buffer: Buffer): Promise<string | null> {
  try {
    const handle = await open(absPath, 'r');
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > MAX_HASHED_BYTES) return null;
      const hash = createHash('sha256');
      for (;;) {
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
        if (!bytesRead) return hash.digest('hex');
        hash.update(buffer.subarray(0, bytesRead));
      }
    } finally { await handle.close(); }
  } catch {
    return null;
  }
}

/**
 * SHA-256 of each of these resolved paths (a Set: every file is read once), a few files at a time. The answers are
 * hashFile's, null for a file that is missing or cannot be read; the event loop is never held for more than a chunk.
 */
export async function hashFiles(absPaths: Set<string>): Promise<Map<string, string | null>> {
  const hashes = new Map<string, string | null>();
  const queue = absPaths.values();
  await Promise.all(Array.from({ length: Math.min(HASH_LANES, absPaths.size) }, async () => {
    const buffer = Buffer.allocUnsafeSlow(HASH_CHUNK_BYTES);
    for (let next = queue.next(); !next.done; next = queue.next()) hashes.set(next.value, await hashResolved(next.value, buffer));
  }));
  return hashes;
}
