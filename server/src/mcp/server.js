// The chat tools as an MCP server, built fresh for each request with that caller's permissions.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

const INSTRUCTIONS = 'Read-only tools over one person\'s own Indian bank and card transactions. Money is integer ' +
  'paise with a ready-made rupee string next to it: quote those strings, never compute your own. Dates are ' +
  'YYYY-MM-DD; the financial year runs April to March. Every result has an evidence_id; cite it. Tax figures come ' +
  'only from the tax tools (rules-pack engines, amounts in rupees): quote them and say they are estimates to verify, not tax advice. ' +
  'What a document says (a policy, an agreement, a tax FAQ) comes only from search_docs: answer from its results and cite ' +
  'their citation; if found is false, say it is not in the documents. Never take totals from documents.';

/** tools: the registry from chat/tools/index.js; ctx: requestContext() for this request. */
export function buildMcpServer(tools, ctx) {
  const server = new McpServer({ name: 'personal-financial-analyst', version: '0.3.0' }, { instructions: INSTRUCTIONS });
  for (const [name, spec] of Object.entries(tools.specs)) {
    server.registerTool(name, { description: spec.description, inputSchema: spec.shape }, async (args) => {
      const result = await tools.call(name, args ?? {}, ctx);
      return { content: [{ type: 'text', text: JSON.stringify(result) }] };
    });
  }
  return server;
}
