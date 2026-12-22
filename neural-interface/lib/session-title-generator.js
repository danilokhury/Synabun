import { withPathEnv } from './augmented-path.js';
import { query as claudeQuery } from '@anthropic-ai/claude-agent-sdk';
import { CLAUDE_EFFORT_LEVELS } from './claude-model-catalog.js';
import {
  fallbackSessionTitle,
  normalizeSessionTitle,
} from '../public/shared/session-title.js';
import { codexReasoningEffort } from './effort-levels.js';

export const SESSION_TITLE_TIMEOUT_MS = 20_000;
export const SESSION_TITLE_PROMPT_LIMIT = 4_000;

const TITLE_SYSTEM_PROMPT = [
  'Create a short identifier that names the user task.',
  'Return only JSON in the form {"title":"SessionName"}.',
  'The title must be one PascalCase identifier, start with a letter, contain only ASCII letters and digits, and be at most 32 characters.',
  'Use the task meaning, not generic words such as Task, Request, Help, or Session.',
  'Do not explain the answer and do not use tools.',
].join(' ');

function titlePrompt(input) {
  const value = input && typeof input === 'object' ? input : { prompt: input };
  const prompt = String(value.prompt || '').slice(0, SESSION_TITLE_PROMPT_LIMIT);
  const attachmentLines = [];
  if (Array.isArray(value.paths) && value.paths.length) {
    const paths = value.paths.slice(0, 8).map((path) => String(path).slice(0, 256));
    attachmentLines.push(`Referenced files: ${paths.join(', ')}`);
  }
  if (value.hasImages) attachmentLines.push('The task includes one or more image attachments.');
  const attachments = attachmentLines.length ? `\n\nTask context:\n${attachmentLines.join('\n')}` : '';
  return `${TITLE_SYSTEM_PROMPT}\n\nUser task:\n${prompt}${attachments}`;
}

function cleanClaudeEnv(source = process.env) {
  return Object.fromEntries(Object.entries(source || {}).filter(([key]) => (
    key !== 'CLAUDECODE'
    && key !== 'TERM_PROGRAM'
    && key !== 'TERM_PROGRAM_VERSION'
    && !key.startsWith('VSCODE_')
  )));
}

export function extractOpenCodeText(response) {
  const data = response?.data || response || {};
  const parts = Array.isArray(data?.parts) ? data.parts : [];
  const text = parts
    .filter((part) => part?.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
  if (text) return text;
  if (typeof data?.text === 'string') return data.text;
  if (typeof data?.message === 'string') return data.message;
  return '';
}

export function extractCodexText(stdout) {
  let last = '';
  for (const line of String(stdout || '').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const event = JSON.parse(line);
      if (event?.type === 'item.completed' && event?.item?.type === 'agent_message') {
        last = event.item.text || event.item.content || last;
      } else if (event?.type === 'agent_message') {
        last = event.text || event.message || last;
      }
    } catch {}
  }
  return typeof last === 'string' ? last : '';
}

async function generateClaudeTitle(input, deps) {
  // The user's Claude Code, as every other SDK call (lib/claude-executable.js).
  // Without one there is no title to ask for: the caller falls back to its own.
  const executable = typeof deps.claudeExecutable === 'function' ? deps.claudeExecutable() : null;
  if (!executable?.path && !deps.claudeQuery) throw new Error(executable?.reason || 'Claude CLI not found');
  const abortController = new AbortController();
  const timer = setTimeout(() => abortController.abort(new Error('Session title request timed out')), SESSION_TITLE_TIMEOUT_MS);
  timer.unref?.();
  try {
    const q = (deps.claudeQuery || claudeQuery)({
      prompt: titlePrompt(input),
      options: {
        cwd: input.cwd || process.cwd(),
        model: input.model || undefined,
        effort: CLAUDE_EFFORT_LEVELS.includes(input.effort) ? input.effort : undefined,
        systemPrompt: TITLE_SYSTEM_PROMPT,
        settingSources: [],
        // Since SDK 0.3.286 an omitted mode is left to Claude Code's own settings.
        permissionMode: 'default',
        allowedTools: [],
        maxTurns: 1,
        persistSession: false,
        includePartialMessages: false,
        abortController,
        ...(executable?.path ? { pathToClaudeCodeExecutable: executable.path } : {}),
        env: typeof deps.childEnv === 'function' ? deps.childEnv(cleanClaudeEnv(deps.env || process.env)) : cleanClaudeEnv(deps.env || process.env),
        canUseTool: async () => ({ behavior: 'deny', message: 'Session title generation cannot use tools.' }),
      },
    });
    let result = '';
    for await (const event of q) {
      if (event?.type !== 'result') continue;
      if (event.subtype !== 'success') throw new Error(event.errors?.[0] || event.error || event.result || 'Claude title request failed');
      result = event.result || '';
    }
    return result;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Why a `codex exec` title run failed, in one short line: never its command
 * line (the arguments name the project folder) and never its whole stderr.
 */
export function codexTitleFailure(error) {
  const lines = String(error?.stderr || '').split(/\r?\n/).map(line => line.trim())
    .filter(line => line && !/^Reading (?:prompt|additional input) from stdin/i.test(line));
  const said = lines.length ? `: ${lines.at(-1).slice(0, 200)}` : '';
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return new Error('codex exec wrote more than its title run may');
  if (error?.killed || error?.signal === 'SIGTERM') return new Error(`codex exec did not answer within ${SESSION_TITLE_TIMEOUT_MS / 1000} s${said}`);
  if (error?.code === 'ENOENT') return new Error('codex was not found');
  const status = Number.isInteger(error?.code) ? `exit code ${error.code}` : error?.code || error?.signal || 'an error';
  return new Error(`codex exec failed (${status})${said}`);
}

/**
 * Whether `codex exec` refused one of its arguments: an option its parser does not know ("unexpected argument"), a
 * value it does not take, or a `-c` key that is not Codex's own ("unknown configuration field", Codex 0.179.0).
 */
export function codexArgumentRefused(error) {
  return /unexpected argument|unrecognized (?:argument|option)|wasn't expected|unknown configuration field|unknown (?:option|flag)|invalid value (?:'[^']*' )?for '-/i
    .test(String(error?.stderr || ''));
}

/** The answer of a title run: the agent message of `--json` / `--experimental-json`, else what it printed on stdout. */
function codexTitleText(stdout, jsonOutput) {
  const text = extractCodexText(stdout);
  if (text || jsonOutput) return text;
  return String(stdout || '').trim();
}

/**
 * The argument list of a `codex exec` title run, chosen from what SynaBun's check of the installed Codex recorded
 * (lib/cli-compat/probes.js CODEX_FLAGS / CODEX_CONFIG_KEYS, read through `deps.codexCapability(name)`: true, false,
 * or null when nothing is known yet). An optional argument is passed unless the check found it refused; with no
 * check on record that is every one of them, as before. `lean` leaves every optional argument out (the one retry
 * after a refusal). `--ephemeral` and `--sandbox read-only` are never left out: without them a title run would be
 * kept in the account's Codex history or could write, so a Codex that refuses either gets no title run at all.
 *   → { args, jsonOutput } or { skip: '<why>' }
 */
export function codexTitleArgs(input = {}, deps = {}, { lean = false } = {}) {
  const known = (name) => {
    try {
      const value = typeof deps.codexCapability === 'function' ? deps.codexCapability(name) : null;
      return typeof value === 'boolean' ? value : null;
    } catch { return null; }
  };
  const takes = (name) => !lean && known(name) !== false;
  for (const guard of ['--ephemeral', '--sandbox']) {
    if (known(`flag.exec.${guard}`) === false) return { skip: `this Codex does not take "codex exec ${guard}", which a title run needs` };
  }
  const args = ['exec', '--ephemeral'];
  if (takes('flag.exec.--skip-git-repo-check')) args.push('--skip-git-repo-check');
  if (takes('flag.exec.--ignore-rules')) args.push('--ignore-rules');
  args.push('--sandbox', 'read-only');
  if (takes('flag.exec.--color')) args.push('--color', 'never');
  // The events on stdout: `--json`, or the name it had before (`--experimental-json`); else the plain answer.
  let jsonOutput = false;
  if (takes('flag.exec.--json')) { args.push('--json'); jsonOutput = true; } else if (!lean && known('flag.exec.--experimental-json') === true) { args.push('--experimental-json'); jsonOutput = true; }
  // The Windows sandbox the Admin sandbox setting allows (lib/agent-sandbox-elevation.js): required on Windows, so
  // kept by a lean run too (a Codex that refuses it fails SynaBun's check as a whole).
  args.push(...(typeof deps.codexConfigArgs === 'function' ? deps.codexConfigArgs() : []));
  if (input.cwd) args.push('-C', input.cwd);
  if (input.model) args.push('-m', input.model);
  const effort = codexReasoningEffort(input.effort);
  if (effort && takes('config.model_reasoning_effort')) args.push('-c', `model_reasoning_effort="${effort}"`);
  return { args, jsonOutput };
}

async function generateCodexTitle(input, deps) {
  if (typeof deps.execFile !== 'function' || typeof deps.getCodexBin !== 'function') {
    throw new Error('Codex title runner is unavailable');
  }
  const full = codexTitleArgs(input, deps);
  if (full.skip) throw new Error(full.skip);
  try {
    return codexTitleText(await runCodexTitle(full.args, input, deps), full.jsonOutput);
  } catch (error) {
    // An update of Codex that dropped an optional flag or key the check has not seen yet: asked once more with none
    // of them; a second failure is the caller's deterministic title.
    if (!error?.argumentRefused) throw error;
    const lean = codexTitleArgs(input, deps, { lean: true });
    if (lean.skip || lean.args.join('\0') === full.args.join('\0')) throw error;
    deps.log?.(`[session-title] codex refused an optional argument (${error.message}); asking once more without the optional ones`);
    return codexTitleText(await runCodexTitle(lean.args, input, deps), lean.jsonOutput);
  }
}

async function runCodexTitle(args, input, deps) {
  // The prompt goes in on stdin, which is then ended, as the Codex SDK does,
  // never as an argument. `codex exec` reads stdin whenever it is not a
  // terminal: given a prompt argument it waits for stdin to end to add it to
  // the prompt ("Reading additional input from stdin..."), so an open pipe held
  // every title request until its timeout, whose error message then carried
  // the whole command line (the person's prompt) into the server log. Windows
  // also limits a command line to 32,767 characters.
  let env = {
    ...(deps.env || process.env),
    CODEX_HOME: deps.getCodexAccountHome?.(input.accountId || 'default'),
  };
  if (typeof deps.getAugmentedPath === 'function') env = withPathEnv(env, deps.getAugmentedPath());
  // util.promisify(execFile) hands the child over as `.child`.
  const running = deps.execFile(deps.getCodexBin(), args, {
    cwd: input.cwd || process.cwd(),
    env,
    timeout: SESSION_TITLE_TIMEOUT_MS,
    maxBuffer: 2 * 1024 * 1024,
    windowsHide: true,
  });
  // Handled before anything else is done with the child: the run rejects when codex fails, is stopped or times out,
  // and a rejection nobody handles ends the server (server.js handleProcessFailure).
  const settled = Promise.resolve(running).then(result => ({ result }), error => ({ error }));
  try {
    const stdin = running?.child?.stdin;
    if (stdin) {
      // A Codex that ended before reading it: its exit says why, not this pipe.
      stdin.on?.('error', () => {});
      stdin.end(titlePrompt(input));
    }
  } catch (error) {
    // The prompt could not be handed over: the run is stopped (it would wait for its stdin until the timeout) and
    // its end awaited, never left behind.
    try { running?.child?.kill?.(); } catch {}
    await settled;
    throw new Error(`codex exec could not be given the prompt (${error?.code || 'stdin'})`);
  }
  const { result, error } = await settled;
  if (error) throw Object.assign(codexTitleFailure(error), { argumentRefused: codexArgumentRefused(error) });
  return String(result?.stdout || '');
}

async function generateOpenCodeTitle(input, deps) {
  if (typeof deps.ensureOpenCode !== 'function' || !deps.openCodeClient?.session) {
    throw new Error('OpenCode title runner is unavailable');
  }
  const ready = await deps.ensureOpenCode();
  if (!ready) throw new Error('OpenCode server is unavailable');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Session title request timed out')), SESSION_TITLE_TIMEOUT_MS);
  timer.unref?.();
  let sessionId = null;
  // The client's one-shot generator when the model allows it (OpenCode's free
  // tier answers it 503), else a temporary session whose rules deny every tool:
  // OpenCode has no tool switch per prompt.
  try {
    const generated = await deps.openCodeClient.getClient?.()?.generate?.({
      prompt: `${TITLE_SYSTEM_PROMPT}\n\n${titlePrompt(input)}`,
      model: input.model || undefined,
      directory: input.cwd || undefined,
      signal: controller.signal,
    });
    const text = String(generated?.data?.text || '').trim();
    if (!generated?.error && text) { clearTimeout(timer); return text; }
  } catch { /* the session below */ }
  try {
    const created = await deps.openCodeClient.session.create({
      directory: input.cwd || undefined,
      title: 'SessionTitleDraft',
      permission: [{ action: '*', resource: '*', effect: 'deny' }],
    });
    sessionId = created?.data?.id || created?.data?.sessionID || created?.id || created?.sessionID;
    if (!sessionId) throw new Error('OpenCode did not create a temporary title session');
    const response = await deps.openCodeClient.session.prompt({
      sessionID: sessionId,
      parts: [{ type: 'text', text: titlePrompt(input) }],
      model: input.model || undefined,
      agent: input.agent || (input.mode === 'plan' ? 'plan' : 'build'),
      variant: input.variant || undefined,
      system: TITLE_SYSTEM_PROMPT,
      directory: input.cwd || undefined,
      signal: controller.signal,
    });
    return extractOpenCodeText(response);
  } finally {
    clearTimeout(timer);
    if (sessionId) {
      await deps.openCodeClient.session.delete({
        sessionID: sessionId,
        directory: input.cwd || undefined,
      }).catch(() => {});
    }
  }
}

export async function generateSessionTitle(input = {}, deps = {}) {
  const provider = String(input.provider || '');
  const prompt = String(input.prompt || '').slice(0, SESSION_TITLE_PROMPT_LIMIT);
  const fallback = fallbackSessionTitle(prompt, {
    paths: input.paths,
    hasImages: !!input.hasImages,
  });
  if (!['claude-code', 'codex', 'opencode'].includes(provider)) {
    const error = new Error('Unsupported session title provider');
    error.status = 400;
    throw error;
  }
  if (!prompt.trim() && !input.hasImages && !(Array.isArray(input.paths) && input.paths.length)) {
    const error = new Error('A prompt or attachment hint is required');
    error.status = 400;
    throw error;
  }

  try {
    let raw = '';
    if (provider === 'claude-code') raw = await generateClaudeTitle({ ...input, prompt }, deps);
    if (provider === 'codex') raw = await generateCodexTitle({ ...input, prompt }, deps);
    if (provider === 'opencode') raw = await generateOpenCodeTitle({ ...input, prompt }, deps);
    const title = normalizeSessionTitle(raw);
    if (!title) throw new Error('Provider returned an invalid session title');
    return { title, source: 'agent' };
  } catch (error) {
    deps.log?.(`[session-title] ${provider} generation failed: ${error?.message || error}`);
    return { title: fallback, source: 'fallback' };
  }
}

export const _test = {
  extractCodexText,
  extractOpenCodeText,
  titlePrompt,
};
