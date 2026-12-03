// Scan evidence belongs to the exact immutable bytes. Missing/stale/partial evidence never becomes a clean badge.
export const SCAN_SEVERITIES = ['critical', 'high', 'medium', 'low', 'info'];
export function scanStatus(scan, digest) {
  const counts = Object.fromEntries(SCAN_SEVERITIES.map((s) => [s, Number.isSafeInteger(scan?.counts?.[s]) && scan.counts[s] >= 0 ? scan.counts[s] : (scan?.findings || []).filter((f) => f.severity === s).length]));
  const count = Object.values(counts).reduce((a, b) => a + b, 0);
  let code = 'notScanned';
  if (scan && scan.digest === digest) {
    if (scan.status === 'error') code = 'error';
    else if (scan.coverage?.complete === false || ['incomplete', 'skipped'].includes(scan.status)) code = 'incomplete';
    else if (scan.coverage?.complete === true && ['no_findings', 'findings'].includes(scan.status)) code = count || scan.status === 'findings' ? 'findings' : 'clean';
  }
  return { code, counts, count, passed: ['clean', 'findings'].includes(code) && scan?.gate === 'allowed' && !['critical', 'high', 'medium'].some((s) => counts[s]) };
}
export function scanText(t, scan, digest) {
  const status = scanStatus(scan, digest);
  const counts = SCAN_SEVERITIES.filter((s) => status.counts[s]).map((s) => t('skillsStudio.scan.severityCount', { severity: t(`skillsStudio.scan.severity.${s}`), count: status.counts[s] })).join(', ');
  return t('skillsStudio.scan.summary', { status: t(`skillsStudio.scan.status.${status.code}`), count: status.count, detail: counts ? ` · ${counts}` : '' });
}

export function scanReasonText(t, reason) {
  const keys = { 'asset-invalid-structure': 'assetInvalid', 'asset-script-content': 'assetScript', 'asset-too-large': 'assetTooLarge', 'asset-decompression-budget': 'assetBudget', 'shell-analysis-limit': 'shellLimit',
    'scan-timeout': 'scanTimeout', 'scan-memory': 'scanMemory', 'scan-worker-failed': 'scanWorker' };
  return keys[reason] ? t(`skillsStudio.scan.reasons.${keys[reason]}`) : reason;
}
/** Why a scan has no answer, in words (lib/skills/scan-task.js: it ran out of time or memory, or could not run); any other error as it is. */
export const SCAN_ERRORS = ['scan_timeout', 'scan_memory', 'scan_worker_failed'];
export function scanErrorText(t, error) {
  return SCAN_ERRORS.includes(error) ? t(`skillsStudio.scan.errors.${error}`) : (error || 'error');
}
export function scanFindingText(t, finding) {
  if (finding.ruleId === 'S-09-opaque-binary' && finding.reason) {
    const reason = scanReasonText(t, finding.reason);
    if (reason !== finding.reason) return reason;
  }
  if (finding.ruleId === 'S-08-download-run') {
    const { download, run } = finding.locations || {};
    if (download?.file && download.line && run?.file && run.line) return t('skillsStudio.scan.downloadRun', { download: `${download.file}:${download.line}`, run: `${run.file}:${run.line}` });
  }
  if (finding.ruleId === 'S-09-runtime-command') {
    const { command, run } = finding.locations || {};
    if (command?.file && command.line && run?.file && run.line) return t('skillsStudio.scan.runtimeCommand', { command: `${command.file}:${command.line}`, run: `${run.file}:${run.line}` });
  }
  if (finding.ruleId === 'S-11-exfiltration') {
    // Revisions saved before readLine was recorded have both locations in the evidence sentence.
    const lines = /\(line (\d+)\).*\(line (\d+)\)/.exec(finding.message);
    const read = finding.readLine || lines?.[1], send = finding.line || lines?.[2];
    if (read && send) return t('skillsStudio.scan.exfiltrationLines', { read, send });
  }
  if (finding.ruleId === 'S-12-hidden-chars' && finding.total) return t('skillsStudio.scan.hiddenTotal', { count: finding.total, listed: finding.samples?.length || 0 }) + (finding.samples?.length ? ` · ${finding.samples.map((s) => `${s.file}:${s.line}:${s.column} ${s.label}`).join('; ')}` : finding.label ? `: ${finding.label}` : '');
  const key = `skillsStudio.scan.rules.${finding.ruleId}`;
  const text = t(key, { detail: finding.detail ? ` (${finding.detail})` : '' });
  return typeof text === 'string' && text !== key ? text : scannerWording(t, finding.message || finding.ruleId);
}

function scannerWording(t, message) {
  return t('skillsStudio.scan.scannerWording', { message: message || '—' });
}

export function scanRemediationText(t, finding) {
  const key = `skillsStudio.scan.remedies.${finding.ruleId}`;
  const text = t(key);
  return typeof text === 'string' && text !== key ? text : scannerWording(t, finding.remediation);
}
