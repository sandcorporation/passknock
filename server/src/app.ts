import { createServer, type Server } from 'node:http';
import type { DeviceAuth } from './auth.ts';
import { systemClock, type Clock } from './clock.ts';
import type { OidcConfig } from './config.ts';
import type { Database } from './db.ts';
import { EXTENSION_PATH, ExtensionLink } from './extension-link.ts';
import { send } from './http.ts';
import { MCP_PATH, mcpHandler } from './mcp.ts';
import { manageApi } from './manage-api.ts';
import { pairingApi } from './pairing-api.ts';
import { Pairings } from './pairing.ts';
import { phoneApi } from './phone-api.ts';
import { LoginRequests } from './requests.ts';
import { revocation } from './revocation.ts';
import { webFiles } from './static.ts';
import { webLogin } from './web-login.ts';

export interface AppOptions {
  db: Database;
  publicUrl: string;
  /** 없으면 로그인과 휴대폰 등록 길이 열리지 않는다. */
  oidc?: OidcConfig;
  clock?: Clock;
  log?: (line: string) => void;
}

export interface App {
  server: Server;
  requests: LoginRequests;
  close(): Promise<void>;
}

export function createApp({ db, publicUrl, oidc, clock = systemClock, log = () => {} }: AppOptions): App {
  const auth: DeviceAuth = { db, clock, audience: new URL(publicUrl).origin };
  const link = new ExtensionLink(auth, log);
  const requests = new LoginRequests(clock, link, ({ agentId, host, status }) => {
    // 만료 타이머에서도 불린다. 여기서 던지면 프로세스가 끝난다.
    try {
      db.addHistory({ endedAt: clock.now(), agent: db.agentName(agentId) ?? '', host, status });
    } catch (error) {
      log(`history write failed ${error instanceof Error ? error.name : 'unknown'}`);
    }
  });
  link.bind(requests);

  const mcp = mcpHandler(db, requests);
  const pairings = new Pairings(clock);
  const pairing = pairingApi(auth, pairings);
  const api = phoneApi(auth, requests, manageApi(auth, revocation(db, requests, link)), pairing);
  const closing = new AbortController();
  const login = oidc && webLogin(auth, oidc, log, closing.signal);

  const server = createServer((req, res) => {
    // `//[` 처럼 주소로 읽히지 않는 경로는 여기서 던지면 프로세스가 끝난다.
    const url = URL.parse(req.url ?? '/', auth.audience);
    if (!url) return send(res, 400);
    const handle = async () => {
      if (url.pathname === MCP_PATH) return mcp(req, res);
      if (url.pathname.startsWith('/api/')) return api(req, res, url);
      if (url.pathname === '/pair' || url.pathname.startsWith('/pair/')) return pairing.joiner(req, res, url);
      if (url.pathname === '/devices/vouchers') return pairing.vouchers(req, res, url);
      if (login && url.pathname.startsWith('/auth/')) return login(req, res, url);
      if (url.pathname === '/healthz') return send(res, 200);
      return webFiles(req, res, url);
    };
    handle().catch((error: unknown) => {
      // 오류 글에는 요청 본문이 섞일 수 있어 종류만 남긴다.
      log(`request failed ${url.pathname} ${error instanceof Error ? error.name : 'unknown'}`);
      if (res.headersSent) res.destroy();
      else send(res, 500);
    });
  });

  server.on('upgrade', (req, socket, head) => {
    if (req.url === EXTENSION_PATH) link.upgrade(req, socket, head);
    else socket.destroy();
  });

  return {
    server,
    requests,
    close: () =>
      new Promise((resolve) => {
        closing.abort();
        requests.close();
        pairings.close();
        link.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
