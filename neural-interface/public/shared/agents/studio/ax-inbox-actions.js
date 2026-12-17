import { cleanupCandidate } from './ax-work.js';

// Snapshot the reviewed identities and counts. A changed team is never
// substituted, even if it would independently pass the same checks.
export async function cleanLanded(ctx, candidates, say) {
  const result = { cleaned: 0, skipped: 0, failed: 0, reasons: [] };
  const gen = ctx.gen();
  const available = () => ctx.alive(gen) && !ctx.work.offline && ctx.owner && ctx.caps.has('teams-cleanup');
  const fresh = async expected => {
    try {
      const { team } = await ctx.api.team(expected.id);
      const current = cleanupCandidate(team);
      if (current && current.signature === expected.signature && current.id === expected.id) return current;
      result.skipped++;
      result.reasons.push(expected.title + ' · ' + (team?.removal?.blocker || say('changed')));
    } catch (error) {
      result.failed++;
      result.reasons.push(expected.title + ' · ' + error.message);
    }
  };
  const selected = [];
  for (const item of candidates) {
    if (!available()) return;
    const current = await fresh(item);
    if (current) selected.push(current);
  }
  if (!selected.length || !available()) return result;
  const label = say(candidates.length > 1 ? 'cleanAll' : 'cleanWorktrees');
  const answer = await ctx.ask({
    title: label, className: 'ax-dlg', focus: 'cancel',
    lines: [say('cleanInfo'), ...selected.map(t => [t.title, t.branch, say(t.count === 1 ? 'treeOne' : 'treeCount', t)].join(' · ')), ...result.reasons],
    buttons: [{ id: 'cancel', label: say('cancel') }, { id: 'go', label, kind: 'primary' }],
  });
  if (answer !== 'go') return;
  // One lane: a team may share its repository with the next.
  for (const item of selected) {
    if (!available() || !await fresh(item) || !available()) continue;
    try {
      await ctx.api.cleanupTeam(item.id);
      result.cleaned++;
    } catch (error) {
      result.failed++;
      result.reasons.push(item.title + ' · ' + error.message);
    }
  }
  return result;
}

export async function cleanupDialog(ctx, candidates, say) {
  const st = ctx.work;
  if (st.cleaning || !candidates.length) return;
  st.cleaning = true;
  const gen = ctx.gen();
  try {
    const result = await cleanLanded(ctx, candidates, say);
    if (!result || !ctx.alive(gen)) return;
    const title = say('cleanResult', result);
    if (result.reasons.length) await ctx.ask({ title, lines: result.reasons, buttons: [{ id: 'close', label: say('close') }] });
    else ctx.toast(title);
    ctx.refreshWork();
    return result;
  } finally { st.cleaning = false; }
}

export async function acknowledgeFailures(ctx, tasks, say) {
  const items = tasks.filter(t => t.group === 'failures' && t.outcome === 'failure').map(t => t.mark);
  if (!items.length) return [];
  const label = say('ackAll');
  const response = await ctx.ask({ title: label, className: 'ax-dlg', focus: 'cancel',
    lines: [say(items.length === 1 ? 'ackOne' : 'ackInfo', { count: items.length })],
    buttons: [{ id: 'cancel', label: say('cancel') }, { id: 'go', label, kind: 'primary' }] });
  return response === 'go' ? items : [];
}

// Split only at the API limit. Keep the successes and the exact version tokens
// for undo even when a later batch is stale or the network drops.
export async function updateMarks(api, action, items) {
  const out = { applied: [], failed: [], stale: [], state: null };
  for (let i = 0; i < items.length; i += 500) {
    const batch = items.slice(i, i + 500);
    try {
      const result = await api.updateInbox(action, batch);
      out.applied.push(...result.applied);
      out.failed.push(...result.failed);
      out.stale.push(...result.stale);
      out.state = result;
    } catch {
      out.failed.push(...batch.map(item => item.id));
    }
  }
  return out;
}
