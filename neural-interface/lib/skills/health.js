// Deterministic maintenance on the existing scheduler tick. No model, install, repair or retirement runs here.
import { localRecord } from './local-store.js';
import { scanEvidenceKey, scanAllows, SCAN_ENGINE_VERSION, SCAN_POLICY } from './scan.js';

import { buildExport } from './export.js';
import { TARGET_PROFILE } from '../../public/shared/skills/ss-profiles.js';
import { folderDigest } from './library.js';
import { PROBEABLE_RUNTIMES, probeStates } from './deploy.js';

// Runtimes whose settings SynaBun deliberately does not read ('not-checked' is their normal answer, never a gap).
const SETTINGS_NOT_READ = Object.freeze(['antigravity']);
// Per-runtime verification words that leave a runtime unconfirmed (status `unverified_runtime`).
const UNVERIFIED = Object.freeze(['unprobed', 'settings-unknown']);

/**
 * How far SynaBun verified each runtime of an installation, from the state verify() wrote:
 * 'listed' (a probe of this check found it), 'static-only' (Claude Code, Antigravity, and OpenCode reading Claude
 * Code's folder: there is no listing SynaBun can ask, and the files, the folder rules and the settings passed),
 * 'unprobed' (Codex, OpenCode: a listing exists and this check did not get a "found" from it),
 * 'settings-unknown' (the runtime's settings could not be read), and the problems 'disabled', 'not-listed',
 * 'static-failed'. Returns null for a record from before the static check (no `staticCheck` or no
 * `eligibilityByRuntime`): the caller keeps the earlier rule for those.
 */
export function runtimeVerification(inst, state, { probed = false } = {}) {
  if (!state?.staticCheck || !state?.eligibilityByRuntime || typeof state.eligibilityByRuntime !== 'object') return null;
  const runtimes = Array.isArray(inst?.destination?.affectedRuntimes) ? inst.destination.affectedRuntimes : [];
  const probes = probeStates({ destination: inst?.destination, state });
  const staticOk = state.staticCheck.state === 'ok' && state.written === true && state.discoverable === true;
  const out = {};
  for (const runtime of runtimes) {
    let probe = probes[runtime] || { state: 'not-probed' };
    // SynaBun's own OpenCode never reads Claude Code's folder (deploy.js verify: `terminal-only`), so it cannot ask.
    if (runtime === 'opencode' && inst?.target?.runtime === 'claude' && probe.state === 'not-probed') probe = { state: 'cannot-probe', code: 'terminal-only' };
    const eligibility = state.eligibilityByRuntime[runtime] || 'unknown';
    const settingsOk = eligibility === 'enabled' || (eligibility === 'not-checked' && SETTINGS_NOT_READ.includes(runtime));
    const cannotProbe = !PROBEABLE_RUNTIMES.includes(runtime) || probe.state === 'cannot-probe';
    let verification;
    if (eligibility === 'disabled') verification = 'disabled';
    else if (probed && probe.state === 'not-found') verification = 'not-listed';
    else if (!staticOk) verification = 'static-failed';
    else if (!settingsOk) verification = 'settings-unknown';
    else if (cannotProbe) verification = 'static-only';
    else if (probed && probe.state === 'found') verification = 'listed';
    else verification = 'unprobed';
    out[runtime] = { verification, probe: probe.state, ...(probe.code ? { probeCode: probe.code } : {}), eligibility };
  }
  return out;
}

export function createSkillHealth({ dataDir, service, settings, notify = () => false, now = Date.now }) {
  const store = localRecord(dataDir, 'health', { checkedAt: null, rows: [], notifications: [] });
  let running = null;
  const view = () => ({ ...store.read(), enabled: settings().healthEnabled, cadenceHours: settings().cadenceHours, running: !!running, rules: `${SCAN_ENGINE_VERSION}:${SCAN_POLICY}` });
  async function flush() {
    const state = store.read();
    const keep = [];
    for (const item of state.notifications || []) { try { if (!await notify(item)) keep.push(item); } catch { keep.push(item); } }
    if (keep.length !== (state.notifications || []).length) { state.notifications = keep; store.write(state); }
  }
  async function check({ probe = false } = {}) {
    if (running) return running;
    running = (async () => {
      const previous = store.read();
      const rows = [];
      for (const inst of service.deployer.listInstallations({ active: true })) {
        try {
          const checked = await service.deployer.verify(inst.installationId, { probeRuntime: probe });
          let folder = await service.library.readRevisionFiles(inst.sourceRevisionId);
          for (const runtime of inst.destination.affectedRuntimes) folder = buildExport(folder, TARGET_PROFILE[runtime]);
          const skill = service.library.getSkill(inst.skillId);
          const scan = await service.scanFolderAsync(folder, { name: inst.destination.relativePath, digest: folderDigest(folder), skill });
          const state = checked.state;
          const issues = [];
          if (!state.written) issues.push(state.writtenCheck || 'drift');
          if (!state.discoverable) issues.push('not_discoverable');
          if (state.eligibility === 'disabled') issues.push('disabled');
          if (probe && Object.values(state.discovered || {}).some((v) => v?.discovered === false)) issues.push('not_listed');
          if (state.staticCheck && state.staticCheck.state !== 'ok') issues.push('static_check_failed');
          const acknowledged = inst.scanAcknowledgement?.evidenceKey === scanEvidenceKey(scan) ? inst.scanAcknowledgement.digest : null;
          if (!scanAllows(scan, { digest: scan.digest, acknowledgedDigest: acknowledged }).ok) issues.push(`scan_${scan.gate === 'allowed' ? 'blocked' : scan.gate}`);
          const byRuntime = runtimeVerification(inst, state, { probed: probe });
          const unverifiedRuntimes = byRuntime ? Object.keys(byRuntime).filter((r) => UNVERIFIED.includes(byRuntime[r].verification)) : null;
          const words = byRuntime ? Object.values(byRuntime).map((v) => v.verification) : [];
          let status;
          if (issues.length) status = 'attention';
          // A record from before the static check: the earlier rule, unchanged.
          else if (!byRuntime) status = state.eligibility === 'unknown' || !probe || !inst.destination.affectedRuntimes.every((r) => state.discovered?.[r]?.discovered === true) ? 'unverified_runtime' : 'checked';
          else if (unverifiedRuntimes.length || !words.length) status = 'unverified_runtime';
          else if (words.every((w) => w === 'static-only')) status = 'static_only';
          else if (words.every((w) => w === 'listed' || w === 'static-only')) status = 'checked';
          // A per-runtime problem the installation-level issues did not name: never healthy.
          else status = 'attention';
          const old = previous.rows.find((r) => r.installationId === inst.installationId);
          const rulesChanged = !!old && (old.scan?.engineVersion !== scan.engineVersion || old.scan?.policy !== scan.policy);
          rows.push({ installationId: inst.installationId, skillId: inst.skillId, revisionId: inst.sourceRevisionId,
            name: skill.name, runtime: inst.target.runtime, checkedAt: now(), state, scan, rulesChanged, issues,
            status, runtimes: byRuntime, unverifiedRuntimes,
            discoveryFresh: probe,
            // A runtime listing is still not execution or proof of quality.
            executed: null });
        } catch (e) {
          rows.push({ installationId: inst.installationId, skillId: inst.skillId, revisionId: inst.sourceRevisionId,
            runtime: inst.target.runtime, checkedAt: now(), status: 'error', issues: ['check_error'], error: String(e.code || 'check_failed') });
        }
      }
      const notifications = [...(previous.notifications || [])];
      for (const row of rows) {
        const old = previous.rows.find((r) => r.installationId === row.installationId);
        if ((row.issues.length || row.rulesChanged) && JSON.stringify([old?.issues, old?.scan?.policy, old?.scan?.engineVersion, old?.scan?.findings]) !== JSON.stringify([row.issues, row.scan?.policy, row.scan?.engineVersion, row.scan?.findings])) {
          notifications.push({ kind: 'skills_health', text: `Skills Studio health: ${row.installationId} (${row.runtime}): ${row.issues.join(', ') || 'scanner rules changed'}. Review Health in Skills Studio. No installed files changed.`, installationId: row.installationId, revisionId: row.revisionId });
        }
      }
      store.write({ checkedAt: now(), rows, notifications: notifications.slice(-100) });
      service.announce({ type: 'health.changed', attention: rows.filter((r) => r.issues.length).length });
      await flush();
      return view();
    })();
    try { return await running; } finally { running = null; }
  }
  async function tick() {
    service.telemetry?.prune();
    if (!settings().healthEnabled) return;
    await flush();
    const current = view();
    if (!current.checkedAt || now() - current.checkedAt >= settings().cadenceHours * 3600000
      || current.rows.some((r) => r.scan && (r.scan.engineVersion !== SCAN_ENGINE_VERSION || r.scan.policy !== SCAN_POLICY))) await check();
  }
  return { view, check, tick };
}
