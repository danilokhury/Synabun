// ═══════════════════════════════════════════
// SynaBun — how to go back to the version of a CLI that worked (docs/cli-update-resilience.md)
// ═══════════════════════════════════════════
// When an updated Codex or OpenCode fails SynaBun's check, the owner is told the command that puts the last
// version that passed back, for the way that CLI was installed (lib/cli-update-planner.js detectInstallSourceOf).
// SynaBun never runs these: it shows them. Pure: no I/O.
//
// What each one rests on (read against the CLIs on 2026-12-18):
//   OpenCode 2   `opencode upgrade [target] --method <curl|npm|pnpm|bun|yarn|vp|brew|winget>` takes a version
//                (`opencode upgrade --help` of 2.6.4). Homebrew's tap carries the newest version only, so an install
//                of Homebrew's goes back through OpenCode's own installer (`--method curl`, which writes
//                ~/.opencode/bin), and Homebrew's copy is removed after it. WinGet takes `--version`.
//   Codex        npm's @openai/codex has every released version (`npm install -g @openai/codex@<version>`, the same
//                for bun / pnpm / yarn / volta). Homebrew's cask and `codex update` install the newest only, so an
//                install of theirs goes back through npm after the cask is removed.
import { NPM_PKGS, OPENCODE_WINGET_ID, installSourceLabel, resolveBrewToken } from '../cli-update-planner.js';

const TOOL_LABELS = Object.freeze({ codex: 'Codex', opencode: 'OpenCode', 'claude-code': 'Claude Code' });

/** "codex-cli 0.178.0", "opencode v2.6.3", "2.6.3" → "0.178.0" / "2.6.3"; null when there is no version to name. */
export function plainVersion(version) {
  const match = String(version ?? '').match(/\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?/);
  return match ? match[0] : null;
}

function npmFamily(source, pkg, version) {
  const at = `${pkg}@${version}`;
  switch (source) {
    case 'bun': return `bun add -g ${at}`;
    case 'pnpm': return `pnpm add -g ${at}`;
    case 'yarn': return `yarn global add ${at}`;
    case 'volta': return `volta install ${at}`;
    default: return `npm install -g ${at}`;
  }
}

/**
 * The way back for one CLI: `{ tool, label, method, version, commands, note }`.
 *   version    the last version that passed SynaBun's check (null: none is on record, and `commands` is empty)
 *   commands   what to run, in order, in a terminal
 *   note       one sentence that goes with them (where the copy lands, what else to do), or null
 * `installSource` is lib/cli-update-planner.js's name for how the CLI was installed; `realPath` the file it is.
 */
export function rollbackPlan({ tool, installSource = 'unknown', version = null, realPath = null, platform = process.platform } = {}) {
  const label = TOOL_LABELS[tool] || tool;
  const method = installSourceLabel(installSource);
  const target = plainVersion(version);
  const plan = { tool, label, method, installSource, version: target, commands: [], note: null };
  if (!target) {
    plan.note = `SynaBun has no earlier ${label} version on record that passed its check. Install an earlier ${label} with ${method}, or choose another ${label} under Settings → Executable paths.`;
    return plan;
  }
  const windows = platform === 'win32';
  const brew = installSource === 'brew-cask' || installSource === 'brew-formula';
  const brewToken = brew ? resolveBrewToken(tool, realPath) : null;

  if (tool === 'opencode') {
    if (brew) {
      // In this order: OpenCode's own updater installs the earlier version beside Homebrew's (in ~/.opencode/bin)
      // while Homebrew's copy is still there to run it, then Homebrew's copy goes.
      plan.commands = [`opencode upgrade ${target} --method curl`, `brew uninstall ${brewToken}`];
      plan.note = `Homebrew's tap carries the newest OpenCode only, so ${target} comes from OpenCode's own installer, in ~/.opencode/bin. Go back to Homebrew later with: brew install ${brewToken}`;
      return plan;
    }
    if (installSource === 'winget') {
      plan.commands = [`winget uninstall --id ${OPENCODE_WINGET_ID} --exact`, `winget install --id ${OPENCODE_WINGET_ID} --exact --version ${target}`];
      plan.note = `When WinGet no longer lists ${target}, run instead: opencode upgrade ${target} --method curl (OpenCode's own installer, which needs Git Bash on Windows).`;
      return plan;
    }
    const methods = { npm: 'npm', bun: 'bun', pnpm: 'pnpm', yarn: 'yarn', standalone: 'curl', native: 'curl' };
    const via = methods[installSource] || 'curl';
    plan.commands = [`opencode upgrade ${target} --method ${via}`];
    if (!methods[installSource]) plan.note = `SynaBun could not tell how this OpenCode was installed (${method}); the command uses OpenCode's own installer, which writes ${windows ? '%USERPROFILE%\\.opencode\\bin' : '~/.opencode/bin'}.`;
    return plan;
  }

  const pkg = NPM_PKGS[tool] || null;
  if (!pkg) {
    plan.note = `Install ${label} ${target} again with ${method}.`;
    return plan;
  }
  if (['npm', 'bun', 'pnpm', 'yarn', 'volta'].includes(installSource)) {
    plan.commands = [npmFamily(installSource, pkg, target)];
    return plan;
  }
  if (brew) {
    plan.commands = [`brew uninstall${installSource === 'brew-cask' ? ' --cask' : ''} ${brewToken}`, `npm install -g ${pkg}@${target}`];
    plan.note = `Homebrew carries the newest ${label} only, so the earlier version comes from npm. Go back to Homebrew later with: brew install${installSource === 'brew-cask' ? ' --cask' : ''} ${brewToken}`;
    return plan;
  }
  if (installSource === 'winget' || installSource === 'scoop' || installSource === 'choco') {
    const list = installSource === 'winget' ? 'winget list' : installSource === 'scoop' ? 'scoop list' : 'choco list';
    plan.commands = [`npm install -g ${pkg}@${target}`];
    plan.note = `${method} may not keep earlier versions, so the earlier ${label} comes from npm. Then uninstall the copy ${method} installed (${list} shows its name), or choose the npm one under Settings → Executable paths, so SynaBun starts ${label} ${target}.`;
    return plan;
  }
  // The vendor's own installer (standalone / native), a copy SynaBun cannot place (system, cargo, snap, mise, asdf, other).
  plan.commands = [`npm install -g ${pkg}@${target}`];
  plan.note = `The copy from ${method} stays where it is: after the install, choose the npm one under Settings → Executable paths (or remove the other from PATH), so SynaBun starts ${label} ${target}.`;
  return plan;
}

/** The plan as words of one message: "roll back with: a && b (note)". Empty when there is nothing to say. */
export function rollbackSentence(plan) {
  if (!plan) return '';
  const run = plan.commands?.length ? `To go back to ${plan.label} ${plan.version} (installed with ${plan.method}), run: ${plan.commands.join(' && ')}` : '';
  return [run, plan.note].filter(Boolean).join('. ').replace(/\.\.\s*$/, '.');
}
