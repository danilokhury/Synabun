#!/usr/bin/env node

/**
 * SynaBun SessionStart Hook for Claude Code
 *
 * Injects a lean session-start context: the memory header and (when
 * applicable) compaction indexing instructions. An interactive terminal
 * session a person starts after time away is also shown SynaBun's greeting
 * (`systemMessage`): the model is never asked to greet.
 *
 * Heavy reference data (category tree, user-learning rules) is deferred
 * to prompt-submit and post-remember hooks to keep boot fast and clean.
 *
 * Enable in any project's .claude/settings.json:
 * {
 *   "hooks": {
 *     "SessionStart": [{
 *       "matcher": "",
 *       "hooks": [{
 *         "type": "command",
 *         "command": "node \"<path-to-synabun>/hooks/claude-code/session-start.mjs\"",
 *         "timeout": 5
 *       }]
 *     }]
 *   }
 * }
 */

import { randomUUID } from 'node:crypto';
import { withStateLock, writeJsonAtomic, compactionSourceRef } from './state.mjs';
import { readFileSync, existsSync, unlinkSync, readdirSync, statSync, appendFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { getHookFeatures, detectProject, cleanupStaleLoops, cleanupStalePendingRemember, cleanupStaleFiles, appendCapped, DATA_DIR, isTemporaryChat, niUrl, greetingSurface, greetingOff, GREETING_NOTE_DIR } from './shared.mjs';
import { updateClaudeGlobalConfig } from '../../lib/claude-global-config.js';

// CC updates (especially when installer runs as root) can strip
// mcpServers.SynaBun, leaving the side panel/CLI with MCP disabled until the
// user re-registers via SynaBun setup UI. A missing entry is re-added on every
// session start. ~/.claude.json is Claude Code's own file: it holds the
// sign-in's record and the flag that tells Claude Code on Windows its login is
// in the Credential Manager, so it is only ever changed through
// lib/claude-global-config.js (Claude Code's lock, never a file that does not
// read as JSON, an atomic replace). An entry that is there stays as it is (the
// server's registration and the setup repair own its shape), and a file that
// is not there is not made here.
function healSynaBunMcp() {
  try {
    const isObject = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    const result = updateClaudeGlobalConfig(join(homedir(), '.claude.json'), (data) => {
      if (isObject(data.mcpServers) && data.mcpServers.SynaBun) return null;
      return { ...data, mcpServers: { ...(isObject(data.mcpServers) ? data.mcpServers : {}), SynaBun: { type: 'http', url: `${niUrl()}/mcp` } } };
    }, { lockWaitMs: 1000 });
    const line = result.changed ? 'MCP-HEAL re-registered SynaBun in ~/.claude.json'
      : !result.ok && result.reason !== 'missing' ? `MCP-HEAL left ~/.claude.json unchanged (${result.reason})` : '';
    if (line) {
      try { appendCapped(join(DATA_DIR, 'compact-debug.log'), `[${new Date().toISOString()}] ${line}\n`); } catch { /* ok */ }
    }
  } catch { /* non-critical */ }
}

// Cross-platform safety: catch uncaught errors and output valid hook JSON
const _fallback = () => JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: 'SynaBun hook error. Follow the SynaBun rules in your instructions manually.' } });
process.on('uncaughtException', () => { try { process.stdout.write(_fallback()); } catch {} process.exit(0); });
process.on('unhandledRejection', () => { try { process.stdout.write(_fallback()); } catch {} process.exit(0); });

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRECOMPACT_DIR = join(DATA_DIR, 'precompact');
const DEBUG_LOG = join(DATA_DIR, 'compact-debug.log');
const LOOP_DIR = join(DATA_DIR, 'loop');
// NOTE: the template greeting and its helpers are gone. SynaBun writes the greeting itself (openGreeting below).

function getGitBranch(cwd) {
  try {
    return execSync('git rev-parse --abbrev-ref HEAD', {
      cwd,
      encoding: 'utf-8',
      timeout: 2000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function getGitHead(cwd) {
  try {
    return execSync('git rev-parse HEAD', {
      cwd,
      encoding: 'utf-8',
      timeout: 2000,
      stdio: ['pipe', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return '';
  }
}

// --- Read stdin (Claude Code passes session JSON) ---

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('{}');
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => { clearTimeout(guard); resolve(data); });
    // unref + clearTimeout: without both, this timer keeps the event loop alive
    // for its full duration AFTER 'end' already resolved, so every hook
    // invocation stalled ~2s against a 3s configured timeout.
    const guard = setTimeout(() => resolve(data || '{}'), 2000);
    guard.unref?.();
  });
}

// --- Read precompact cache ---

function readPrecompactCache(sessionId) {
  if (!sessionId) return null;
  const cachePath = join(PRECOMPACT_DIR, `${sessionId}.json`);
  try {
    if (!existsSync(cachePath)) return null;
    const data = JSON.parse(readFileSync(cachePath, 'utf-8'));
    // Clean up the cache file after reading
    try { unlinkSync(cachePath); } catch { /* ok */ }
    return data;
  } catch { return null; }
}

/**
 * One line when the project root holds a DESIGN.md. A file the SynaBun Style Guide generated also says
 * how to change it (proposals, never by hand); somebody's own DESIGN.md is only pointed at.
 */
function designSystemLine(cwd) {
  try {
    if (!cwd) return '';
    const path = join(cwd, 'DESIGN.md');
    if (!existsSync(path)) return '';
    const info = statSync(path);
    if (!info.isFile()) return '';
    const ours = info.size <= 512 * 1024 && readFileSync(path, 'utf-8').includes('Generated by SynaBun Style Guide');
    return ours
      ? 'Design system: this project has a `DESIGN.md` (SynaBun Style Guide). Read it before UI or creative work; propose changes with `style_guide` action `propose`.'
      : 'Design system: this project has a `DESIGN.md`. Read it before UI or creative work.';
  } catch { return ''; }
}

// --- Greeting (neural-interface/lib/greeting/) ---

/** The line the user is shown: SynaBun's words, then what they were based on and what they cost. */
function greetingLine(greeting) {
  const head = greeting.away ? `SynaBun \u00b7 back after ${greeting.away}` : 'SynaBun';
  const records = Array.isArray(greeting.basis) ? greeting.basis.length : 0;
  const cost = greeting.source === 'writer'
    ? `written ahead by ${greeting.model || 'Claude'}${Number(greeting.costUsd) > 0 ? ` for $${Number(greeting.costUsd).toFixed(4)}` : ''}`
    : 'put together from the records, no model';
  return `${head}: ${greeting.text}\n(${records === 1 ? 'based on 1 record' : `based on ${records} records`}, ${cost})`;
}

/**
 * Ask SynaBun's greeting engine whether this opening is a return worth a greeting (a lookup: the
 * sentence was written ahead of time). → the line to show the user, or ''. The note for the model
 * is kept for prompt-submit.mjs, which adds it to the first prompt, once.
 */
async function openGreeting({ sessionId, cwd }) {
  try {
    const response = await fetch(`${niUrl()}/api/greeting/open`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surface: 'claude-cli', cwd, session: sessionId, note: true }),
      signal: AbortSignal.timeout(1200),
    });
    if (!response.ok) return ''; // an older server (404), an engine that did not start (503)
    const data = await response.json();
    const greeting = data?.greeting;
    if (!greeting || typeof greeting.text !== 'string' || !greeting.text.trim()) return '';
    if (typeof data.note === 'string' && data.note) {
      try {
        mkdirSync(GREETING_NOTE_DIR, { recursive: true });
        writeJsonAtomic(join(GREETING_NOTE_DIR, `${sessionId}.json`), { id: greeting.id || null, note: data.note, at: new Date().toISOString() });
      } catch { /* the greeting is still shown; the model simply is not told */ }
    }
    return greetingLine(greeting);
  } catch { return ''; }
}

// --- Main ---

async function main() {
  let cwd = '';
  let source = 'unknown';
  let sessionId = '';
  let transcriptPath = '';

  try {
    const raw = await readStdin();
    const input = JSON.parse(raw);
    cwd = input.cwd || '';
    source = input.source || 'unknown';
    sessionId = input.session_id || '';
    transcriptPath = input.transcript_path || '';
  } catch { /* proceed with defaults */ }

  // A temporary chat (see isTemporaryChat): not registered, not indexed, no
  // boot sequence, no compaction recovery. Its bridge tells the model what it is.
  if (isTemporaryChat()) { process.stdout.write(JSON.stringify({})); return; }

  const project = detectProject(cwd);
  const features = getHookFeatures();
  const isCompactRestart = source === 'compact';
  // Each startup/compaction has a distinct injection ledger generation.
  if (sessionId && /^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    try {
      const dir = join(DATA_DIR, 'memory-context'); mkdirSync(dir, { recursive: true });
      withStateLock(() => writeJsonAtomic(join(dir, sessionId+'.json'), {generation:randomUUID()}));
    } catch { /* Optional injection dedup; failure keeps recall repeatable. */ }
  }

  // Register session with Neural Interface session monitor (fire-and-forget)
  if (sessionId) {
    const niUrl = process.env.SYNABUN_NI_URL || 'http://localhost:3344';
    try {
      fetch(`${niUrl}/api/sessions/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ claudeSessionId: sessionId, cwd, profile: 'claude-code', source: 'hook', project, terminalType: 'external' }),
        signal: AbortSignal.timeout(3000),
      }).catch(() => { /* NI may not be running */ });
    } catch { /* ok */ }
  }

  // Self-heal SynaBun MCP registration (CC updates can strip it)
  healSynaBunMcp();

  // Debug logging
  try {
    const cacheExists = sessionId ? existsSync(join(PRECOMPACT_DIR, `${sessionId}.json`)) : false;
    appendCapped(DEBUG_LOG, `[${new Date().toISOString()}] SESSION-START source=${source} session_id=${sessionId} isCompactRestart=${isCompactRestart} cacheExists=${cacheExists} convMemory=${features.conversationMemory}\n`);
  } catch { /* ok */ }

  // --- Build context ---

  const precompactData = (features.conversationMemory !== false && isCompactRestart)
    ? withStateLock(() => readPrecompactCache(sessionId))
    : null;

  const context = [];

  // ============================================================
  // BLOCK 0: LOOP DETECTION (a loop session gets a minimal context and returns here)
  // ============================================================

  // Detect active loop — an autonomous loop session gets no recall directive and is never greeted
  // Check both pending files (first iteration) AND active state files (subsequent iterations after /clear).
  // When SYNABUN_TERMINAL_SESSION is set (server-launched loop), only match loops
  // owned by THIS terminal — prevents unrelated sessions from entering loop mode.
  // First, deactivate stale loops (session died, terminal closed, time expired)
  cleanupStaleLoops(LOOP_DIR);
  // Sweep pending-remember flags from long-dead sessions (never deleted otherwise).
  withStateLock(() => cleanupStalePendingRemember());
  // Subagent dispatch stashes are only read within minutes of being written.
  try { withStateLock(() => cleanupStaleFiles(join(DATA_DIR, 'subagent-dispatch'), 24 * 60 * 60 * 1000)); } catch { /* best effort */ }
  // A greeting note nobody's first prompt picked up (the session was closed unused).
  try { cleanupStaleFiles(GREETING_NOTE_DIR, 24 * 60 * 60 * 1000); } catch { /* best effort */ }
  const LOOP_STALE_MS = 10 * 60 * 1000;
  const terminalSessionEnv = process.env.SYNABUN_TERMINAL_SESSION || '';
  let isLoopSession = false;
  let isNativeLoopSession = false;
  try {
    if (existsSync(LOOP_DIR)) {
      const now = Date.now();
      const loopFiles = readdirSync(LOOP_DIR).filter(f => f.endsWith('.json'));
      for (const f of loopFiles) {
        try {
          const fullPath = join(LOOP_DIR, f);
          const mtime = statSync(fullPath).mtimeMs;
          if ((now - mtime) >= LOOP_STALE_MS) continue;
          const data = JSON.parse(readFileSync(fullPath, 'utf-8'));
          if (data.stopped === true || data.finishedAt) continue;
          // Active loop detected (pending or already running)
          if (data.active || data.pending) {
            // STRICT multi-loop isolation:
            //   - env set → require exact terminalSessionId match
            //   - env unset → only match loops WITHOUT terminalSessionId
            // A non-loop CLI (env unset) must NOT latch onto a scheduled loop
            // and lose its context and its greeting.
            if (terminalSessionEnv) {
              if (data.terminalSessionId !== terminalSessionEnv) continue;
            } else {
              if (data.terminalSessionId) continue;
            }
            isLoopSession = true;
            isNativeLoopSession = data.driverType === 'native';
            break;
          }
        } catch { /* skip */ }
      }
    }
  } catch { /* ok */ }

  if (isLoopSession) {
    // Minimal context for loop sessions — prompt-submit hook handles the rest
    context.push(
      `## SynaBun Persistent Memory`,
      ``,
      `SynaBun memory is active. Follow the SynaBun rules in your instructions throughout this session.`,
      ``,
      isNativeLoopSession
        ? `**This is a native autonomous loop session.** Do NOT output any greeting or call recall at startup. The server sends the complete iteration task directly; execute it immediately.`
        : `**This is an autonomous loop session.** Do NOT output any greeting. Do NOT call recall at startup. Wait for the loop task injection from the UserPromptSubmit hook, then execute immediately.`,
      ``,
      `Current project: **${project}**`,
    );
    const loopDesignLine = designSystemLine(cwd);
    if (loopDesignLine) context.push(``, loopDesignLine);

    process.stdout.write(JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext: context.join('\n'),
      },
    }));
    return;
  }

  // NOTE: no greeting is put in the model's context here. What is added at SessionStart stays for
  // the whole session (a greeting directive here once made the model greet on every message).
  // SynaBun's greeting is its own text, shown to the user at the end of this hook; the model is
  // told once what was said, by prompt-submit.mjs, with the first prompt.

  // ============================================================
  // BLOCK 1: SYNABUN HEADER + SESSION RECALL (condensed)
  // ============================================================

  const startCommit = getGitHead(cwd);

  context.push(
    `## SynaBun Persistent Memory`,
    ``,
    `SynaBun memory is active. Follow the SynaBun rules in your instructions (auto-remember, auto-recall, importance scale, tool quirks) throughout this session.`,
    ``,
    `**Response ordering**: When finishing a task, call memory tools (remember/reflect) BEFORE writing your completion summary. The summary must be the LAST text in your response so the user sees it — not buried above memory tool calls.`,
    ``,
  );

  if (startCommit) {
    context.push(
      `Session start commit: \`${startCommit}\``,
      ``,
    );
  }

  // --- COMPACTION BLOCK (only when source=compact) ---
  if (precompactData) {
    context.push(
      `### >>> IMMEDIATE ACTION REQUIRED: COMPACTION DETECTED <<<`,
      ``,
      `Context compaction just occurred. You MUST index this session in SynaBun as your VERY FIRST action — BEFORE reading the user's message, BEFORE anything else.`,
      ``,
      `Pre-cached session data from PreCompact hook:`,
      `- Session ID: ${precompactData.session_id}`,
      `- Transcript: ${precompactData.transcript_path}`,
      `- Trigger: ${precompactData.trigger}`,
      `- Working directory: ${precompactData.cwd}`,
      `- User messages: ${precompactData.user_message_count} | Total turns: ${precompactData.total_turns}`,
      `- Tools used: ${(precompactData.tools_used || []).join(', ') || '(none)'}`,
      `- Files modified: ${(precompactData.files_modified || []).join(', ') || '(none)'}`,
      ``,
      `User message summaries${precompactData.digest === 'jev' ? ' (selected by Jev)' : ''}:`,
    );
    for (const msg of (precompactData.user_messages || []).slice(0, 10)) {
      context.push(`  - "${msg}"`);
    }
    if ((precompactData.assistant_snippets || []).length > 0) {
      context.push(``, `Assistant response snippets${precompactData.digest === 'jev' ? ' (selected by Jev)' : ''}:`);
      for (const snip of precompactData.assistant_snippets.slice(0, 3)) {
        context.push(`  - "${snip}"`);
      }
    }
    context.push(
      ``,
      `Execute these steps IN ORDER, right now:`,
      `1. Call \`recall\` with query containing "${precompactData.session_id}" in category \`conversations\` — check if already stored`,
      `2. Use any prior summary as evidence for this compaction; each generation has its own retry key`,
      `3. Call \`remember\` with the template below, category \`conversations\`, importance 6-8, descriptive tags${precompactData.generation ? `, source_ref ${JSON.stringify(compactionSourceRef(sessionId, precompactData.generation))}, idempotency_key ${JSON.stringify(compactionSourceRef(sessionId, precompactData.generation))}` : ''}`,
      `4. THEN respond to the user`,
      `5. Confirm: "Session indexed in SynaBun."`,
      ``,
      `Session template:`,
      '```',
      `## Session: {short slug}`,
      `**Date**: {YYYY-MM-DD}`,
      `**Project**: ${project}`,
      `**Branch**: {branch}`,
      `**Session ID**: ${sessionId || '{from context}'}`,
      `**File**: ${transcriptPath || '{transcript path}'}`,
      ``,
      `### Summary`,
      `{What was discussed and accomplished. Topics, decisions, files, bugs, features.}`,
      ``,
      `### Key Files Modified`,
      `{Files created or modified}`,
      '```',
      ``,
      `---`,
      ``,
    );

    // If a loop was active during compaction, inject recovery context
    if (precompactData?.loop?.active) {
      const lp = precompactData.loop;
      context.push(
        `### >>> ACTIVE LOOP RECOVERY <<<`,
        ``,
        `An autonomous loop was running when compaction occurred. Resume it.`,
        ``,
        `- Task: ${lp.task}`,
        `- Progress: Iteration ${lp.currentIteration}/${lp.totalIterations}`,
        `- Time cap: ${lp.maxMinutes} min (started: ${lp.startedAt})`,
        lp.context ? `- Context: ${lp.context}` : '',
        lp.usesBrowser ? `- Browser loop (browser session may still be active)` : '',
        ``,
      );

      if (lp.progressSummary) {
        context.push(`Progress Summary: ${lp.progressSummary}`, ``);
      }

      if (lp.journal && lp.journal.length > 0) {
        context.push(`Recent Journal:`);
        for (const entry of lp.journal) {
          context.push(`  - Iteration ${entry.iteration}: ${entry.summary}`);
        }
        context.push(``);
      }

      context.push(
        `RECOVERY STEPS:`,
        `1. Call \`recall\` with query about this loop's task to retrieve any stored progress memories`,
        `2. Call \`remember\` to store the compaction event (category: conversations)`,
        `3. Resume the loop — the Stop hook will continue driving iterations`,
        `4. Use the progress summary and journal above as your working context — do NOT start from scratch`,
        ``,
        `---`,
        ``,
      );
    }
  }

  // NOTE: there is no session boot sequence anymore: prompt-submit.mjs injects the ranked recall
  // with every message, the first one included.

  if (isCompactRestart) {
    context.push(
      `### Post-Compaction Resume`,
      ``,
      `Context compaction just occurred. This is the same conversation: do not greet, and do not re-run any session-start routine from your instructions. Continue naturally from where it left off.`,
      ``,
      `If an autonomous loop was active before compaction, the Stop hook will resume it automatically. Check the ACTIVE LOOP RECOVERY block above (if present) for task and progress context.`,
      ``,
      `**Plan files**: Write plan files to \`data/plans/YYYY-MM-DD/your-plan-slug.md\` (e.g., \`data/plans/2026-04-06/fix-session-crosstalk.md\`). Do NOT create \`PLAN.md\` at the project root. Do NOT write to \`~/.claude/plans/\`. Use a short descriptive slug from the plan title.`,
      ``,
      `---`,
      ``,
    );
  }

  context.push(`Current project: **${project}**`);
  const designLine = designSystemLine(cwd);
  if (designLine) context.push(``, designLine);

  const joined = context.join('\n');

  // ============================================================
  // GREETING: SynaBun's own words to a person who comes back
  // ============================================================
  // Only an interactive terminal session a person just started: not a resume, a /clear or a
  // compaction, not a loop or a dispatched run (they returned above), not `claude -p` or an SDK
  // program, not the Assistant's brain, and not a side-panel session (the panel shows the
  // greeting in its own empty state). Shown with `systemMessage`: the model is not asked to greet.
  let greetingMessage = '';
  // (A terminal SynaBun launched for a loop or a run has a state file under its own name, whatever its state.)
  const launchedForLoop = !!terminalSessionEnv && existsSync(join(LOOP_DIR, `${terminalSessionEnv}.json`));
  if (source === 'startup' && greetingSurface() === 'claude-cli' && !greetingOff() && !launchedForLoop && /^[a-zA-Z0-9_-]+$/.test(sessionId)) {
    greetingMessage = await openGreeting({ sessionId, cwd });
  }

  const output = {
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: joined,
    },
  };
  if (greetingMessage) output.systemMessage = greetingMessage;

  process.stdout.write(JSON.stringify(output));
}

main().catch(() => {
  // On any error, output valid but minimal hook response
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'SynaBun memory is available but the session hook encountered an error. Follow the SynaBun rules in your instructions and use recall/remember tools manually.',
    },
  }));
});
