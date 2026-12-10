// Repository-local ignore entries. Keep the project's own .gitignore under its owner's control.
import { lstatSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { runGitReadSync } from './git-read.js';
import { canonicalInside, entryKind, makeConfinedDir, readConfinedFile, replaceFileAtomic } from './confined-fs.js';
import { realPathOf } from './path-confine.js';

export function ensureExcluded(projectPath, line) {
  if (typeof line !== 'string' || !line || /[\0\r\n]/.test(line)) throw new Error('Expected one git exclude pattern');
  const options = { encoding: 'utf8', timeout: 3000, env: { ...process.env, LC_ALL: 'C' } };
  const result = runGitReadSync(projectPath, ['rev-parse', '--show-toplevel', '--show-prefix', '--git-common-dir', '--git-path', 'info/exclude'], options);
  if (result.error) throw result.error;
  if (result.status !== 0) {
    if (/not a git repository/i.test(result.stderr)) return { added: false };
    throw new Error('The repository exclude file could not be resolved');
  }
  const [top, prefix, common, where] = result.stdout.trimEnd().split(/\r?\n/);
  // In info/exclude an anchored pattern is relative to the repository. A registered project may be a subfolder.
  if (prefix && line.startsWith('/')) line = '/' + prefix.replace(/[\\*?\[\]]/g, '\\$&') + line.slice(1);
  const gitDir = realPathOf(resolve(projectPath, common));
  const root = realPathOf(top);
  // A .git file may legitimately name metadata outside a linked worktree. Only write there when
  // Git's reciprocal registration identifies this worktree as one that uses those shared excludes.
  if (gitDir !== join(root, '.git')) {
    const listed = runGitReadSync(projectPath, ['worktree', 'list', '--porcelain', '-z'], options);
    const ownsWorktree = listed.status === 0 && listed.stdout.split('\0')
      .some(field => field.startsWith('worktree ') && realPathOf(field.slice('worktree '.length)) === root);
    if (!ownsWorktree) throw new Error('Repository metadata does not identify this worktree');
  }
  const file = canonicalInside(gitDir, resolve(projectPath, where));
  if (file !== join(gitDir, 'info', 'exclude')) throw new Error('Unexpected repository exclude location');
  makeConfinedDir(gitDir, dirname(file));
  const kind = entryKind(file);
  if (kind !== 'file' && kind !== 'absent') throw new Error('Invalid repository exclude file');
  const stat = kind === 'file' ? lstatSync(file) : null;
  const before = stat ? readConfinedFile(gitDir, file, { encoding: 'utf8' }) : '';
  if (before.split(/\r?\n/).includes(line)) return { added: false };
  const newline = before.includes('\r\n') ? '\r\n' : '\n';
  replaceFileAtomic(file, before + (before && !before.endsWith('\n') ? newline : '') + line + newline,
    { expect: stat, mode: stat?.mode ?? 0o644, exactMode: !!stat });
  return { added: true, file };
}
