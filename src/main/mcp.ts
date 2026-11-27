import type { IncomingMessage, ServerResponse } from 'node:http';

export type Tool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => Promise<string> | string;
};

type RpcRequest = { jsonrpc: '2.0'; id?: number | string; method: string; params?: Record<string, unknown> };

/**
 * The smallest MCP server Claude Code's HTTP transport accepts: JSON-RPC over POST, answered as plain JSON.
 * The caller passes the tools the calling terminal is allowed.
 */
export function handleMcp(req: IncomingMessage, res: ServerResponse, body: string, tools: Tool[]): void {
  let msg: RpcRequest;
  try {
    msg = JSON.parse(body) as RpcRequest;
  } catch {
    res.writeHead(400).end();
    return;
  }

  const reply = (result: unknown) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
  };

  if (msg.id === undefined) {
    res.writeHead(202).end();
    return;
  }

  switch (msg.method) {
    case 'initialize':
      reply({
        protocolVersion: (msg.params?.protocolVersion as string) ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'clod', version: '1.0.0' }
      });
      return;
    case 'ping':
      reply({});
      return;
    case 'tools/list':
      reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      return;
    case 'tools/call': {
      const tool = tools.find((t) => t.name === msg.params?.name);
      if (!tool) {
        reply({ content: [{ type: 'text', text: `Unknown tool ${String(msg.params?.name)}` }], isError: true });
        return;
      }
      Promise.resolve()
        .then(() => tool.run((msg.params?.arguments as Record<string, unknown>) ?? {}))
        .then(
          (text) => reply({ content: [{ type: 'text', text }] }),
          (err) => reply({ content: [{ type: 'text', text: String(err?.message ?? err) }], isError: true })
        );
      return;
    }
    default:
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `No method ${msg.method}` } }));
  }
}
