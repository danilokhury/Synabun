import { randomUUID } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { realPathOf } from '../../path-confine.js';
import { isJobId, VIDEO_STUDIO_LIMITS as limits } from '../../../../mcp-server/dist/video-studio/contracts.js';
import { canonicalInside, makeConfinedDir, openConfinedStream, removeConfinedEntry } from '../../confined-fs.js';

function folder(dataHome, jobId) {
  if (!dataHome || !isJobId(jobId)) throw Error('A data home and generated job id are required for upload.');
  const expected = join(realPathOf(dataHome), 'data/extension-uploads/video-studio', jobId);
  if (canonicalInside(dataHome, expected) !== expected) throw Error('Upload staging must stay in the job directory.');
  return expected;
}

// Every source is selected from the project's assets by the service. Preserve reference order across commands.
export async function stageUploads({ dataHome, jobId, assetRoot, signal }, files) {
  const dir = makeConfinedDir(dataHome, folder(dataHome, jobId));
  const commands = [], created = [];
  let batch = [], size = 0;
  try {
    for (const file of files) {
      const source = canonicalInside(assetRoot, file);
      const info = await stat(source);
      if (!info.isFile() || info.size > limits.uploadMaxBytes) throw Error('The upload exceeds the file limit.');
      signal?.throwIfAborted();
      if (batch.length === limits.uploadMaxFiles || size + info.size > limits.uploadMaxBytes) {
        commands.push(batch);
        batch = [];
        size = 0;
      }
      const suffix = extname(file);
      if (!/^\.[a-z0-9]{1,8}$/i.test(suffix)) throw Error('Invalid upload file extension.');
      const copy = canonicalInside(dir, join(dir, randomUUID() + suffix));
      const fd = await open(copy, 'wx', 0o600);
      created.push(copy);
      let written = 0;
      try {
        for await (const bytes of openConfinedStream(assetRoot, source)) {
          signal?.throwIfAborted();
          written += bytes.length;
          if (written > info.size) throw Error('Upload source changed.');
          await fd.writeFile(bytes);
        }
        if (written !== info.size) throw Error('Incomplete upload source.');
      } finally {
        await fd.close();
      }
      batch.push(copy);
      size += written;
    }
    if (batch.length) commands.push(batch);
    return commands;
  } catch (error) {
    for (const file of created) removeConfinedEntry(dir, file);
    throw error;
  }
}
export function cleanupUploads({ dataHome, jobId }) {
  // Cleanup only the original job folder, with its confinement checked again.
  if (!isJobId(jobId)) throw Error('Invalid upload job id.');
  return removeConfinedEntry(dataHome, folder(dataHome, jobId));
}
