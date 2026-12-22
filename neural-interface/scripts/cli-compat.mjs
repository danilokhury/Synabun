#!/usr/bin/env node
// ═══════════════════════════════════════════
// SynaBun — does the installed Codex / OpenCode work with this SynaBun  (npm run test:cli-compat)
// ═══════════════════════════════════════════
// Run it after any update of a CLI (docs/cli-update-resilience.md). It finds the CLIs the way the server does
// (lib/cli-resolver.js) and runs the same checks the server runs by itself when a CLI's file changes
// (lib/cli-compat/probes.js): each CLI is started the way SynaBun starts it, in a throwaway home in the temporary
// folder, with no account, and is never asked for a model. Nothing of yours is read or written: not ~/.codex, not
// OpenCode's configuration, not SynaBun's data home, and no running SynaBun is asked anything.
//
//   npm run test:cli-compat                     both CLIs
//   npm run test:cli-compat -- --tool codex     one of them
//   npm run test:cli-compat -- --codex /path/to/codex --opencode /path/to/opencode
//   npm run test:cli-compat -- --json           the whole result, for a script
//
// Exit code 0: every CLI that is installed passed. 1: one failed. 2: a check could not run (no temporary folder,
// no free port), which says nothing about the CLI.
import { realpathSync } from 'node:fs';
import { createCliResolver, launchSpecFor } from '../lib/cli-resolver.js';
import { detectInstallSourceOf, installSourceLabel } from '../lib/cli-update-planner.js';
import { CLI_PROBES } from '../lib/cli-compat/probes.js';
import { rollbackPlan } from '../lib/cli-compat/rollback.js';

const LABELS = { codex: 'Codex', opencode: 'OpenCode' };

function parseArgs(argv) {
  const out = { tools: [], json: false, files: {}, help: false };
  for (let i = 0; i < argv.length; i++) {
    const word = argv[i];
    if (word === '--json') out.json = true;
    else if (word === '--help' || word === '-h') out.help = true;
    else if (word === '--tool') out.tools.push(String(argv[++i] || '').toLowerCase());
    else if (word === '--codex') out.files.codex = argv[++i];
    else if (word === '--opencode') out.files.opencode = argv[++i];
    else { out.help = true; out.unknown = word; }
  }
  out.tools = out.tools.filter((tool) => CLI_PROBES[tool]);
  if (!out.tools.length) out.tools = Object.keys(CLI_PROBES);
  return out;
}

async function locate(tool, resolver, file) {
  if (file) {
    let realPath = file;
    try { realPath = realpathSync(file); } catch { return { state: 'missing', path: file, error: 'there is no such file' }; }
    return { state: 'installed', path: file, realPath, spec: launchSpecFor(file, tool), installSource: detectInstallSourceOf({ path: file, realPath }) };
  }
  const status = await resolver.resolve(tool, { force: true });
  if (status.state === 'missing') return { state: 'missing' };
  const launch = resolver.launcher(tool);
  return { state: status.state, path: status.path, realPath: status.realPath, spec: launch.spec || launchSpecFor(status.path, tool), installSource: status.installSource, error: status.error };
}

const mark = (step) => (step.ok === true ? 'pass' : step.inconclusive ? 'n/a ' : step.optional ? 'warn' : 'FAIL');

function printTable(rows) {
  const width = Math.max(...rows.map((row) => row[1].length), 10);
  for (const [status, label, ms, detail] of rows) {
    console.log(`  ${status}  ${label.padEnd(width)}  ${String(ms).padStart(6)}${detail ? `  ${detail}` : ''}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    if (args.unknown) console.error(`Unknown argument: ${args.unknown}\n`);
    console.log('Usage: npm run test:cli-compat [-- --tool codex|opencode] [--codex <file>] [--opencode <file>] [--json]');
    process.exit(args.unknown ? 2 : 0);
  }
  const resolver = createCliResolver({});
  const results = {};
  let failed = false;
  let inconclusive = false;
  for (const tool of args.tools) {
    const found = await locate(tool, resolver, args.files[tool]);
    if (found.state === 'missing') {
      results[tool] = { installed: false };
      if (!args.json) console.log(`\n${LABELS[tool]}: not installed${found.path ? ` (${found.path}: ${found.error})` : ''} — nothing to check.`);
      continue;
    }
    if (!args.json) console.log(`\n${LABELS[tool]}: ${found.path}${found.realPath && found.realPath !== found.path ? `\n  → ${found.realPath}` : ''}\n  installed with: ${installSourceLabel(found.installSource) || found.installSource}`);
    const outcome = await CLI_PROBES[tool]({ spec: found.spec });
    results[tool] = { installed: true, path: found.path, realPath: found.realPath, installSource: found.installSource, ...outcome };
    if (outcome.inconclusive) inconclusive = true;
    else if (!outcome.ok) failed = true;
    if (args.json) continue;
    console.log(`  version: ${outcome.version || 'unknown'}\n`);
    printTable(outcome.steps.map((step) => [mark(step), step.label, `${step.ms} ms`, step.detail || '']));
    for (const warning of outcome.warnings || []) console.log(`  note  ${warning}`);
    if (outcome.ok) console.log(`\n  ${LABELS[tool]} ${outcome.version || ''} works with this SynaBun.`);
    else if (outcome.inconclusive) console.log(`\n  The check could not run: ${outcome.error}`);
    else {
      console.log(`\n  ${LABELS[tool]} ${outcome.version || ''} does NOT work with this SynaBun:\n    ${outcome.error}`);
      // This command keeps no record of earlier versions (the server does, and names the one that passed): the
      // commands are printed with a place for the version.
      const PLACE = '0.0.0-version';
      const named = (text) => String(text).split(PLACE).join('<version>');
      const plan = rollbackPlan({ tool, installSource: found.installSource, version: PLACE, realPath: found.realPath });
      if (plan.commands.length) {
        console.log('  To go back to a version that worked (put its number in place of <version>):');
        for (const command of plan.commands) console.log(`    ${named(command)}`);
      }
      if (plan.note) console.log(`  ${named(plan.note)}`);
    }
  }
  if (args.json) console.log(JSON.stringify(results, null, 2));
  else {
    console.log('\nSummary');
    printTable(args.tools.map((tool) => {
      const row = results[tool];
      if (!row.installed) return ['n/a ', LABELS[tool], '', 'not installed'];
      return [row.ok ? 'pass' : row.inconclusive ? 'n/a ' : 'FAIL', `${LABELS[tool]} ${row.version || ''}`.trim(), '', row.ok ? '' : row.error || ''];
    }));
  }
  process.exit(failed ? 1 : inconclusive ? 2 : 0);
}

main().catch((error) => { console.error(error?.stack || error); process.exit(2); });
