import { join, resolve } from 'node:path';
import { realpathSync, statSync } from 'node:fs';
import { canonicalInside, makeConfinedDir } from '../../confined-fs.js';
import { assetFile } from '../../../../mcp-server/dist/video-studio/edit/render-graph.js';

export function original(projectDir, project, assetId) {
  const relative = assetFile(project, assetId);
  const path = canonicalInside(join(projectDir, 'assets'), join(projectDir, relative));
  canonicalInside(projectDir, path);
  if (!statSync(path).isFile()) throw new Error('Expected a regular media asset');
  return path;
}
export function projectOutput(projectDir, folder, name) {
  const root = realpathSync(projectDir);
  const dir = makeConfinedDir(root, join(root, folder));
  const target = canonicalInside(dir, join(dir, name));
  if (dir !== resolve(root, folder) || target !== join(dir, name)) throw new Error('Linked media output path');
  return target;
}
