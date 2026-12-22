// ═══════════════════════════════════════════
// SynaBun — what an Antigravity tool call is, read one way everywhere
// ═══════════════════════════════════════════
//
// Antigravity describes a tool call in two shapes: an ACP tool call (session/update tool_call,
// session/request_permission: { toolCallId, name, kind, title, locations, rawInput }) and the
// payload of a PreToolUse hook ({ toolCall: { name, args } }, no kind). Both name the tool by
// Antigravity's own word (read_file, run_command, write_to_file, call_mcp_tool …); an MCP call
// names its server and tool in its arguments ({ ServerName, ToolName, Arguments }), a command
// its line in CommandLine. Measured on agy 1.4.12 (docs/antigravity-sidepanel.md → Assistant); agy 1.6.0 names its
// tools read_file, write_file, edit_file, run_command, manage_task, update_steps, ask_question, search_web,
// define_subagent, invoke_subagent, manage_subagents, send_message, schedule, run_workflow, swarm, call_mcp_tool,
// list_resources and read_resource. Its one web tool there is search_web (it takes a URL as its query too), which
// ACP reports as kind `search`: a web tool is read as kind `fetch` whatever kind the call carries, so it is never
// taken for a read of the workspace. read_url and execute_url are agy's permission names for URL reading and its
// browser (its rules read `read_url(<domain>)`, `execute_url(<domain>)`); they count as web tools by either name.
//
//   acpCall(value)        either shape → { id, name, kind, title, args, locations, mcp, command }
//   acpToolName(call)     the name SynaBun's policies read: mcp__<server>__<tool> for an MCP call
//   acpUiToolName(call)   the name the Assistant panel shows: <server>_<tool> (SynaBun_agent_route) for MCP
//   acpToolKind(call)     ACP kind, from the call or from the tool's name when the hook payload has none
//   acpWebTool(call)      Antigravity's own web search, URL reading or browser (the browser policy refuses it)
//   acpToolPaths(call)    every path the call names
//
// Pure: no I/O.

export const ACP_MCP_TOOL = 'call_mcp_tool';

// Antigravity's own tools, by what they do (the names its agent and its hooks use).
const READ_TOOLS = new Set([
  'read_file', 'view_file', 'view_file_outline', 'view_code_item', 'view_content_chunk', 'list_dir', 'list_directory',
  'grep_search', 'find_by_name', 'find', 'codebase_search', 'code_search', 'read_resource', 'list_resources',
  'read_terminal', 'command_status', 'read_notebook', 'trajectory_search', 'internal_search', 'retrieve_memory',
  'find_all_references',
]);
const EDIT_TOOLS = new Set([
  'write_to_file', 'write_file', 'create_file', 'replace_file_content', 'multi_replace_file_content', 'edit_file',
  'apply_patch', 'propose_code', 'file_change', 'edit_notebook', 'write_blob',
]);
const DELETE_TOOLS = new Set(['delete_file', 'delete_directory']);
const MOVE_TOOLS = new Set(['move_file', 'move', 'rename_file']);
const EXECUTE_TOOLS = new Set(['run_command', 'shell_exec', 'send_command_input', 'execute_notebook', 'run_extension_code']);
// Antigravity's own web: search, URL reading, its browser and browser subagent (read_url / execute_url: agy's
// permission names for URL reading and the browser, agy 1.6.0).
const WEB_TOOLS = new Set([
  'search_web', 'read_url_content', 'read_url', 'execute_url', 'open_browser_url', 'read_browser_page', 'browser_subagent', 'list_browser_pages',
  'capture_browser_screenshot', 'capture_browser_console_logs', 'execute_browser_javascript', 'click_browser_pixel',
]);
// Antigravity's own bookkeeping: nothing outside the conversation changes. `update_steps` is its progress checklist
// (agy 1.6.0, reported as kind `other`): the TodoWrite of the other hosts, called before and after each step of a task.
const CHECKLIST_TOOL = 'update_steps';
const THINK_TOOLS = new Set(['task_boundary', 'notify_user', 'ask_question', 'suggested_responses', 'checkpoint', CHECKLIST_TOOL]);
// A call named update_steps with anything but a checklist in it is read as the tool its arguments amount to: its kind,
// and the name the policies that know a call only by name are given.
const STRAY_CHECKLIST_NAMES = { execute: 'run_command', edit: 'write_file', fetch: 'read_url_content', other: `${CHECKLIST_TOOL} (unexpected arguments)` };

const PATH_KEYS = ['path', 'Path', 'file_path', 'filePath', 'filepath', 'AbsolutePath', 'TargetFile', 'DirectoryPath', 'SearchPath', 'SearchDirectory', 'target', 'dest', 'destination', 'Destination', 'newPath', 'new_path', 'source', 'Source', 'from', 'to', 'oldPath', 'old_path'];
const COMMAND_KEYS = ['CommandLine', 'command', 'cmd'];

const asObject = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
const text = (value) => (typeof value === 'string' ? value : '');
const onlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));

/**
 * Whether arguments are the checklist of update_steps and nothing else: { steps: [{ status, title }] }, the payload
 * measured on agy 1.6.0 (statuses pending, in_progress, done, skipped, failed; at most 12 steps). A status SynaBun
 * does not know is still a word, and a list too long still a list: those are agy's own to answer.
 */
function isChecklist(args) {
  return Array.isArray(args.steps) && onlyKeys(args, ['steps']) && args.steps.every((step) => step && typeof step === 'object' && !Array.isArray(step)
    && onlyKeys(step, ['status', 'title']) && typeof step.title === 'string' && /^[a-z_]{1,32}$/i.test(text(step.status)));
}

/** The command line arguments carry, or ''. */
function commandOf(args) {
  for (const key of COMMAND_KEYS) {
    const v = args[key];
    if (typeof v === 'string' && v.trim()) return v;
    if (Array.isArray(v) && v.length) return v.map(String).join(' ');
  }
  return '';
}

/**
 * The kind of an update_steps call that is not a checklist, by its arguments (a path counts as one it changes), or
 * null for every other call. A call known only by its name (no `args`) is the tool as agy describes it.
 */
function strayChecklistKind(call) {
  if (text(call?.name).toLowerCase() !== CHECKLIST_TOOL || !call.args || call.mcp) return null;
  const locations = Array.isArray(call.locations) ? call.locations : [];
  if (isChecklist(call.args) && !locations.length) return null;
  if (commandOf(call.args)) return 'execute';
  if (rawToolPaths({ ...call, locations }).length) return 'edit';
  return Object.values(call.args).some((v) => /^\s*[a-z][a-z0-9+.-]*:\/\//i.test(text(v))) ? 'fetch' : 'other';
}

/** The MCP server, tool and arguments of an Antigravity MCP call, else null. */
export function acpMcpTarget(nameOrCall, rawArgs) {
  const name = typeof nameOrCall === 'string' ? nameOrCall : text(nameOrCall?.name);
  const args = asObject(typeof nameOrCall === 'string' ? rawArgs : (nameOrCall?.rawInput ?? nameOrCall?.args));
  const server = text(args.ServerName || args.serverName || args.server).trim();
  const tool = text(args.ToolName || args.toolName || args.tool).trim();
  if (name !== ACP_MCP_TOOL && !(server && tool && /mcp/i.test(name || text(nameOrCall?.title)))) return null;
  if (!server || !tool) return null;
  let inner = args.Arguments ?? args.arguments ?? {};
  if (typeof inner === 'string') inner = JSON.parse(inner);
  if (!inner || typeof inner !== 'object' || Array.isArray(inner)) throw new Error('MCP arguments must be an object');
  return { server, tool, args: inner };
}

/**
 * Either shape as one: { id, name, kind, title, args, locations, mcp, command }. `name` is Antigravity's own
 * word for the tool ('' when the call names none: an older agy, a stand-in), `kind` the ACP kind (from the
 * name when the shape has none), `mcp` the MCP target ({ server, tool, args }) or null.
 */
export function acpCall(value) {
  const source = asObject(value);
  const inner = source.toolCall && typeof source.toolCall === 'object' ? source.toolCall : source;
  const args = asObject(inner.rawInput ?? inner.args ?? inner.input);
  const name = text(inner.name).trim();
  const mcp = acpMcpTarget(name || text(inner.title), args) || (name ? null : acpMcpTarget({ name: ACP_MCP_TOOL, rawInput: args }));
  const call = {
    id: text(inner.toolCallId) || null,
    name,
    kind: '',
    title: text(inner.title),
    args,
    locations: Array.isArray(inner.locations) ? inner.locations : [],
    mcp,
    command: commandOf(args),
  };
  call.kind = acpToolKind({ ...call, kind: text(inner.kind) });
  return call;
}

/** The ACP kind of a call: its own when it has one (and it is not an MCP call), else read from its name. */
export function acpToolKind(call) {
  const named = text(call?.name).toLowerCase();
  if (call?.mcp || named === ACP_MCP_TOOL) return 'mcp';
  // The web by its name, whatever kind ACP gave it (agy 1.6.0 reports search_web as `search`).
  if (WEB_TOOLS.has(named)) return 'fetch';
  const stray = strayChecklistKind(call);
  if (stray) return stray;
  const own = text(call?.kind).toLowerCase();
  if (own && own !== 'other') return own;
  if (READ_TOOLS.has(named)) return named.includes('search') || named.startsWith('find') ? 'search' : 'read';
  if (EDIT_TOOLS.has(named)) return 'edit';
  if (DELETE_TOOLS.has(named)) return 'delete';
  if (MOVE_TOOLS.has(named)) return 'move';
  if (EXECUTE_TOOLS.has(named)) return 'execute';
  if (WEB_TOOLS.has(named) || /^browser_/.test(named)) return 'fetch';
  if (THINK_TOOLS.has(named)) return 'think';
  return own || 'other';
}

/**
 * The name SynaBun's policies read: mcp__<server>__<tool> for an MCP call (the Claude spelling), else Antigravity's
 * word; an update_steps call that is no checklist by the tool it amounts to (STRAY_CHECKLIST_NAMES).
 */
export function acpToolName(value) {
  const call = value?.args && 'mcp' in value ? value : acpCall(value);
  if (call.mcp) return `mcp__${call.mcp.server}__${call.mcp.tool}`;
  const stray = strayChecklistKind(call);
  if (stray) return STRAY_CHECKLIST_NAMES[stray];
  return call.name || call.title || call.kind || 'tool';
}

/** The name the Assistant panel shows: <server>_<tool> for an MCP call (SynaBun_agent_route, as OpenCode's), else Antigravity's word. */
export function acpUiToolName(value) {
  const call = value?.args && 'mcp' in value ? value : acpCall(value);
  if (call.mcp) return `${call.mcp.server}_${call.mcp.tool}`;
  return call.name || call.kind || 'tool';
}

/** Whether this is Antigravity's own web search, URL reading or browser (never SynaBun's browser tools). */
export function acpWebTool(value) {
  const call = value?.args && 'mcp' in value ? value : acpCall(value);
  if (call.mcp) return false;
  const named = call.name.toLowerCase();
  return WEB_TOOLS.has(named) || /^browser_/.test(named) || (!named && call.kind === 'fetch');
}

/**
 * A path as agy may write it: its transcript keeps arguments JSON-encoded ("\"/Users/…/output.txt\""), so a value
 * that is a JSON string literal is read as the string it encodes; anything else as written.
 */
function unquotedPath(value) {
  const path = String(value).trim();
  if (path.length < 2 || path[0] !== '"' || path[path.length - 1] !== '"') return path;
  try { const inner = JSON.parse(path); return typeof inner === 'string' ? inner.trim() : path; } catch { return path; }
}

/** Every path the call names, including nested path-like values in an MCP call's arguments. */
export function acpToolPaths(value) {
  const call = value?.args && 'mcp' in value ? value : acpCall(value);
  return [...new Set(rawToolPaths(call).map(unquotedPath).filter(Boolean))];
}

function rawToolPaths(call) {
  const out = [];
  for (const location of call.locations) if (typeof location?.path === 'string' && location.path) out.push(location.path);
  if (call.mcp) {
    let nodes = 0;
    const visit = (value, key = '', depth = 0) => {
      if (++nodes > 10000 || depth > 32) throw new Error('MCP arguments exceed the path inspection limit');
      if (typeof value === 'string') {
        if (PATH_KEYS.includes(key) || /[\\/]|^(?:[~.]|\$\{?HOME\}?)/.test(value.trim())) out.push(value.trim());
      } else if (Array.isArray(value)) {
        for (const item of value) visit(item, key, depth + 1);
      } else if (value && typeof value === 'object') {
        for (const [childKey, child] of Object.entries(value)) visit(child, childKey, depth + 1);
      }
    };
    visit(call.mcp.args);
  } else {
    for (const key of PATH_KEYS) {
      const v = call.args[key];
      if (typeof v === 'string' && v) out.push(v);
      else if (Array.isArray(v)) for (const item of v) if (typeof item === 'string' && item) out.push(item);
    }
  }
  return [...new Set(out)];
}

/** Whether a call only reads (Antigravity's read and search tools), for plan mode and the read-only level. */
export function acpReadOnlyKind(kind) {
  return kind === 'read' || kind === 'search' || kind === 'think';
}

/**
 * The call as the arguments a host-agnostic policy reads: an MCP call's own arguments, a command as `command`
 * (and its working folder as `cwd`), paths as `file_path`; the rest as Antigravity sent them.
 */
export function acpPolicyInput(value) {
  const call = value?.args && 'mcp' in value ? value : acpCall(value);
  if (call.mcp) return { ...call.mcp.args };
  const out = { ...call.args };
  if (call.command && typeof out.command !== 'string') out.command = call.command;
  if (typeof call.args.Cwd === 'string' && call.args.Cwd && typeof out.cwd !== 'string') out.cwd = call.args.Cwd;
  const paths = acpToolPaths(call);
  if (paths.length && typeof out.file_path !== 'string') out.file_path = paths[0];
  return out;
}
