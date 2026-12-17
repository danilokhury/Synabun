// Minimal local evidence, from trusted runtime events only. No prompts, commands, paths, or outputs are stored.
import { createHash } from 'node:crypto';
import { join, resolve, sep } from 'node:path';
import { toolCallsOf, initOf } from './eval-trace.js';
import { localRecord } from './local-store.js';

export const USAGE_COVERAGE = Object.freeze({
  claude: { native: true, method: 'Skill tool request + successful tool result', limit: 'SynaBun dispatched runs only. Discovery is not invocation; task outcome is not skill quality.' },
  codex: { native: false, method: 'Successful exact cat of an installed SKILL.md', limit: 'No native invocation event. File reads are inferred loads, never invocation counts. Complex shell commands are not classified.' },
  opencode: { native: true, method: 'Completed skill tool part', limit: 'SynaBun dispatched runs only. Other terminals and historical transcripts are not mined.' },
  antigravity: { native: false, method: 'Successful read of an installed SKILL.md', limit: 'No native invocation event: Antigravity reads a skill\'s SKILL.md itself. File reads are inferred loads, never invocation counts. SynaBun dispatched runs only.' },
});
const hash = (s) => createHash('sha256').update(s).digest('hex');
// Native item IDs can restart on a follow-up turn; the dispatcher retains this turn across restarts.
const turnOf = (run) => Number(run.usageState?.turn?.n || run.resumeInfo?.inFlight?.turn || 1);

export function createSkillTelemetry({ dataDir, deployer, settings, now = Date.now }) {
  const store = localRecord(dataDir, 'usage', { events: [] });
  const pending = new Map();
  const maxEvents = 10000;
  function load() {
    const previous = store.read().events || [];
    const cutoff = now() - settings().retentionDays * 86400000;
    const events = previous.filter((e) => e.at >= cutoff).slice(-maxEvents);
    return { events, trimmed: events.length !== previous.length };
  }
  function read() {
    const { events, trimmed } = load();
    if (trimmed) store.write({ events });
    return events;
  }
  function eligible(run) {
    const runtime = run.provider === 'claude-code' ? 'claude' : run.provider;
    return deployer.listInstallations({ active: true }).filter((i) => i.destination.affectedRuntimes.includes(runtime)
      && (i.target.accountId || 'default') === (run.accountId || 'default')
      && (!i.target.projectPath || (run.cwd && (resolve(run.cwd) === resolve(i.target.projectPath) || resolve(run.cwd).startsWith(`${resolve(i.target.projectPath)}${sep}`)))));
  }
  function observe(run, payload) {
    if (!settings().telemetryEnabled || !run?.runId || run.skillEval || run.skillCreation || !USAGE_COVERAGE[run.provider === 'claude-code' ? 'claude' : run.provider]) return;
    const calls = toolCallsOf(payload);
    const init = initOf(payload);
    const results = run.provider === 'claude-code' && payload?.event?.type === 'user' && Array.isArray(payload.event.message?.content) ? payload.event.message.content.filter((b) => b?.type === 'tool_result') : [];
    if (!calls.length && !init?.skills?.length && !results.length) return;
    let installs;
    const catalog = () => (installs ??= eligible(run));
    const unique = (name) => { const found = catalog().filter((i) => i.destination.relativePath === name); return found.length === 1 ? found[0] : null; };
    let batch;
    let lastIndex;
    const digests = new Map();
    const pendingChanges = new Map();
    function add(inst, kind, method, eventId, strength = 'measured') {
      if (!eventId) return;
      if (!batch) {
        batch = load();
        lastIndex = new Map(batch.events.map((e, index) => [e.key, index]));
      }
      const events = batch.events;
      const turn = turnOf(run);
      const key = hash(`${run.runId}\0${turn}\0${eventId}\0${inst.installationId}\0${kind}`);
      // Only keys still in the rolling retention window count as duplicates.
      if (lastIndex.get(key) >= Math.max(0, events.length - maxEvents)) return;
      // Verify the installed bytes once for this installation in this provider event.
      if (!digests.has(inst)) digests.set(inst, deployer.installedDigest(inst));
      if (digests.get(inst) !== inst.export.artifactDigest) return;
      lastIndex.set(key, events.length);
      const runtime = run.provider === 'claude-code' ? 'claude' : run.provider;
      events.push({ key, at: now(), turn, runRef: hash(String(run.runId)), installationId: inst.installationId,
        skillId: inst.skillId, revisionId: inst.sourceRevisionId, exportDigest: inst.export.artifactDigest,
        runtime, kind, method, strength, outcome: null, costUsd: null });
      batch.changed = true;
    }
    function recordFileRead(path, id) {
      if (!path.endsWith(`${sep}SKILL.md`)) return;
      const matches = catalog().filter((i) => path === join(i.destination.path, 'SKILL.md'));
      if (matches.length === 1) add(matches[0], 'loaded', 'successful_skill_file_read', id, 'inferred');
    }
    for (const name of init?.skills || []) { const i = unique(name); if (i) add(i, 'discovered', 'runtime_catalog', `init:${name}`); }
    for (const c of calls) {
      if (!c.id || c.sub) continue;
      if ((run.provider === 'claude-code' && c.tool === 'Skill') || (run.provider === 'opencode' && c.tool === 'skill' && typeof c.ok === 'boolean')) {
        const name = c.input.skill ?? c.input.id ?? c.input.name;
        const i = typeof name === 'string' ? unique(name) : null;
        if (!i) continue;
        if (run.provider === 'claude-code') {
          add(i, 'requested', 'native_skill_tool', c.id);
          pendingChanges.set(`${run.runId}:${turnOf(run)}:${c.id}`, i);
        } else if (c.ok === true) add(i, 'invoked', 'native_skill_tool', c.id);
        else if (c.ok === false) add(i, 'failed', 'native_skill_tool', c.id);
      }
      // Antigravity reads an installed skill's SKILL.md with its own file tool: a completed read of that exact file.
      if (run.provider === 'antigravity' && (c.tool === 'read_file' || c.tool === 'view_file') && c.ok === true && typeof c.input.path === 'string') {
        recordFileRead(resolve(c.input.path), c.id);
      }
      if (run.provider === 'codex' && c.tool === 'shell' && c.phase === 'done' && c.ok === true) {
        // A conservative grammar: no pipes, substitutions, multiple commands, or merely mentioning a path.
        let command = c.input.command || '';
        const wrapper = /^\/bin\/(?:bash|zsh|sh) -lc (['"])([\s\S]*)\1$/.exec(command);
        if (wrapper) command = wrapper[2];
        const m = /^(?:\/bin\/)?cat\s+(?:--\s+)?(?:"([^"$`\n]+)"|'([^'\n]+)'|(\/[^\s;&|<>$`]+))\s*$/.exec(command);
        if (!m) continue;
        recordFileRead(m[1] || m[2] || m[3], c.id);
      }
    }
    if (run.provider === 'claude-code' && payload?.event?.type === 'user') {
      for (const block of results) {
        if (block?.type !== 'tool_result') continue;
        const key = `${run.runId}:${turnOf(run)}:${block.tool_use_id}`;
        const inst = pending.get(key);
        if (!inst || pendingChanges.has(key)) continue;
        pendingChanges.set(key, null);
        add(inst, block.is_error ? 'failed' : 'invoked', 'native_skill_tool', block.tool_use_id);
      }
    }
    if (batch && (batch.trimmed || batch.changed)) store.write({ events: batch.events.slice(-maxEvents) });
    // Keep result correlation retryable if the atomic usage write fails.
    for (const [key, inst] of pendingChanges) {
      if (inst) pending.set(key, inst);
      else pending.delete(key);
      if (pending.size > 2000) pending.delete(pending.keys().next().value);
    }
  }
  function complete(run) {
    const ref = hash(String(run.runId));
    for (const key of pending.keys()) if (key.startsWith(`${run.runId}:${turnOf(run)}:`)) pending.delete(key);
    const events = read();
    let changed = false;
    for (const e of events) if (e.runRef === ref && (e.turn || 1) === turnOf(run) && e.outcome === null) {
      e.outcome = ['done', 'blocked', 'needs_input'].includes(run.lastResult?.status) ? run.lastResult.status : null;
      e.outcomeStrength = 'declared-run-result'; changed = true;
    }
    if (changed) store.write({ events });
  }
  function summary({ skillId = null } = {}) {
    const events = read().filter((e) => !skillId || e.skillId === skillId);
    const groups = new Map();
    for (const e of events) {
      const key = `${e.revisionId}:${e.runtime}`;
      if (!groups.has(key)) groups.set(key, { skillId: e.skillId, revisionId: e.revisionId, runtime: e.runtime, discovered: 0, requested: 0, invoked: 0, loaded: 0, failed: 0, lastAt: e.at, costUsd: null });
      const g = groups.get(key); g[e.kind]++; g.lastAt = Math.max(g.lastAt, e.at);
    }
    return { localOnly: true, enabled: settings().telemetryEnabled, retentionDays: settings().retentionDays, maxEvents, coverage: USAGE_COVERAGE, rows: [...groups.values()], events: events.slice(-100) };
  }
  return { observe, complete, summary, prune: read, clear() { pending.clear(); store.write({ events: [] }); } };
}
