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
const UPDATING = {
  isError: true,
  content: [{ type: 'text' as const, text: 'The server is updating. Nothing was opened; call request_login again in a minute.' }],
};

const OUTCOME =
  '"submitted" does not mean the login succeeded: reload your own tab and check. ' +
  '"needs_code" means the user is still entering values on the phone: call wait_login again. ' +
  '"rejected" means the site refused the id or password three times (the user gets two retries on the phone). ' +
  '"unsupported" reasons: no_fields, no_button, iframe, captcha, passkey, insecure_address (not https, or an IP address). ' +
  '"failed" with button_disabled: the submit button stayed disabled, so nothing was submitted. ' +
  '"failed" with server_outdated: nothing was opened because the passknock server is older than the browser extension; ask the user to update the server, then request again. ' +
  'reason: cooldown (the user declined this host recently), closed (the user dismissed it, maybe after signing in on the PC), ' +
  'busy (another request is open), rate_limited, cancelled.';

function mcpServer(agentId: string, db: Database, requests: LoginRequests): McpServer {
  // 본문을 받는 사이에 폐기할 수 있어 도구를 부를 때 다시 본다.
  const revoked = () => db.agentName(agentId) === undefined;
  const server = new McpServer({ name: 'passknock', version: '0.1.0' });
  server.registerTool(
    'request_login',
    {
      description: `Ask the user to sign in to a site from their phone. Returns a request id right away; then call wait_login. Never ask the user for the password in chat. "pc" picks a PC by its extension device id. ${OUTCOME}`,
      inputSchema: { url: z.url({ protocol: /^https?$/ }), pc: z.string().optional() },
    },
    ({ url, pc }) => {
      if (revoked()) return REVOKED;
      return requests.paused ? UPDATING : result(requests.create(agentId, url, pc));
    },
  );
  server.registerTool(
    'wait_login',
    {
      description: `Wait up to 50 seconds for a login request to change. ${OUTCOME}`,
      inputSchema: { id: z.string() },
    },
    async ({ id }) => (revoked() ? REVOKED : result(await requests.wait(agentId, id, WAIT_MS))),
  );
  server.registerTool(
    'cancel_login',
    {
      description: 'Cancel a login request you made. The dedicated tab on the PC is closed.',
      inputSchema: { id: z.string() },
    },
    ({ id }) => (revoked() ? REVOKED : result(requests.cancel(agentId, id))),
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
