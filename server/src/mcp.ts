import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import * as z from 'zod';
import { authenticateAgent } from './auth.ts';
import type { Database } from './db.ts';
import { send } from './http.ts';
import type { LoginRequests, LoginState } from './requests.ts';

export const MCP_PATH = '/mcp';
export const WAIT_MS = 50_000;

function result(state: LoginState | undefined) {
  if (!state) return { isError: true, content: [{ type: 'text' as const, text: 'unknown request id' }] };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(state) }],
    structuredContent: { ...state },
  };
}

const REVOKED = { isError: true, content: [{ type: 'text' as const, text: 'revoked token' }] };

function mcpServer(agentId: string, db: Database, requests: LoginRequests): McpServer {
  // 본문을 받는 사이에 폐기할 수 있어 도구를 부를 때 다시 본다.
  const revoked = () => db.agentName(agentId) === undefined;
  const server = new McpServer({ name: 'passknock', version: '0.1.0' });
  server.registerTool(
    'request_login',
    {
      description:
        'Ask the user to sign in to a site from their phone. Returns a request id right away. Never ask the user for the password in chat.',
      inputSchema: { url: z.url({ protocol: /^https?$/ }) },
    },
    ({ url }) => (revoked() ? REVOKED : result(requests.create(agentId, url))),
  );
  server.registerTool(
    'wait_login',
    {
      description:
        'Wait up to 50 seconds for a login request to change. "submitted" does not mean the login succeeded: reload your own tab and check.',
      inputSchema: { id: z.string() },
    },
    async ({ id }) => (revoked() ? REVOKED : result(await requests.wait(agentId, id, WAIT_MS))),
  );
  return server;
}

/** Streamable HTTP, 세션 없음. 에이전트 토큰이 있어야 한다. */
export function mcpHandler(db: Database, requests: LoginRequests) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const agentId = authenticateAgent(db, req.headers.authorization);
    if (!agentId) {
      res.setHeader('www-authenticate', 'Bearer');
      return send(res, 401);
    }
    if (req.method !== 'POST') return send(res, 405);

    const server = mcpServer(agentId, db, requests);
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  };
}
