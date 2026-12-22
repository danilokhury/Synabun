// Compress the wire catalog only. MCP still validates the real schema, and the host still
// routes and approves each ordinary call by its original name and arguments.
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import type { ToolRuntime } from './tool-runtime.js';

const direct = new Set([
  'tool_groups','choice','loop','crash_log','remember','recall','forget','restore','reflect','memories','category','sync',
  'agent_catalog','agent_route','agent_clarify','agent_stop','agent_send','agent_status','agent_list','agent_wait',
  'image_staged','computer_status','whatsapp_send_file','team',
]);
const catalogs = new WeakMap<ToolRuntime, Map<string,Tool>>();

export function describeTool(runtime: ToolRuntime, name: string) {
  return catalogs.get(runtime)?.get(name) ?? null;
}

export function compactTransport(transport: Transport, runtime: ToolRuntime) {
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    // Only ListToolsResult has top-level tools. Never rewrite tool results or notifications.
    if (!('result' in message) || !Array.isArray(message.result.tools)) return send(message,options);
    const catalog = new Map<string,Tool>();
    const tools = (message.result.tools as Tool[]).map(tool => {
      catalog.set(tool.name, tool);
      if (direct.has(tool.name) || JSON.stringify(tool).length < 800) return tool;
      return { name:tool.name,
        description: 'First call tool_groups action="describe" tool="' + tool.name + '". Then call this tool with the returned arguments.',
        inputSchema: { type:'object', additionalProperties:true } };
    });
    catalogs.set(runtime,catalog);
    return send({ ...message, result:{ ...message.result,tools } },options);
  };
}
