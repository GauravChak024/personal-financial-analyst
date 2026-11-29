// POST /mcp: the chat tools for our agent and for any MCP client on this machine. Stateless, so nothing else is offered.
import { Router } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildMcpServer } from './server.js';
import { requestContext } from './context.js';

const rpcError = (res, status, message) =>
  res.status(status).json({ jsonrpc: '2.0', error: { code: -32000, message }, id: null });

/** tools: the finance tool registry; contextOptions: { turnPrivacy, outsideClientsGetRows } (see context.js). */
export function mcpRouter({ tools, contextOptions = {} }) {
  const r = Router();
  r.post('/mcp', async (req, res) => {
    const server = buildMcpServer(tools, requestContext(req, contextOptions));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (e) {
      console.error('mcp:', e);
      if (!res.headersSent) rpcError(res, 500, 'internal error');
    }
  });
  r.get('/mcp', (_req, res) => rpcError(res, 405, 'method not allowed (stateless server: POST only)'));
  r.delete('/mcp', (_req, res) => rpcError(res, 405, 'method not allowed (stateless server: no sessions)'));
  return r;
}
