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
import { pushApi } from './push-api.ts';
import { httpsTransport, type PushTransport } from './push-transport.ts';
import { createPush } from './push.ts';
import { LoginRequests } from './requests.ts';
import { revocation } from './revocation.ts';
import { webFiles } from './static.ts';
import { webLogin } from './web-login.ts';

export interface AppOptions {
  /** 이미 열어 둔 서버에 붙는다. 없으면 만든다. */
  server?: Server;
  db: Database;
  publicUrl: string;
  /** 없으면 로그인 없이 설치 코드만으로 휴대폰을 등록한다. */
  oidc?: OidcConfig;
  clock?: Clock;
  log?: (line: string) => void;
  /** 푸시 서비스로 나가는 길. 시험은 가짜를 넣는다. */
  pushTransport?: PushTransport;
}

export interface App {
  server: Server;
  requests: LoginRequests;
  close(): Promise<void>;
}

export function createApp({
  server = createServer(),
  db,
  publicUrl,
  oidc,
  clock = systemClock,
  log = () => {},
  pushTransport = httpsTransport(),
}: AppOptions): App {
  const auth: DeviceAuth = { db, clock, audience: new URL(publicUrl).origin };
  const link = new ExtensionLink(auth, log);
  const closing = new AbortController();
  const push = createPush({ db, audience: auth.audience, clock, transport: pushTransport, log, closing: closing.signal });
  const requests = new LoginRequests(clock, link, ({ agentId, host, status }) => {
    // 만료 타이머에서도 불린다. 여기서 던지면 프로세스가 끝난다.
    try {
      db.addHistory({ endedAt: clock.now(), agent: db.agentName(agentId) ?? '', host, status });
    } catch (error) {
      log(`history write failed ${error instanceof Error ? error.name : 'unknown'}`);
    }
  }, () => push.ring());
  link.bind(requests);

  const mcp = mcpHandler(db, requests);
  const pairings = new Pairings(clock);
  const pairing = pairingApi(auth, pairings, push.newPhone);
  const api = phoneApi(auth, requests, manageApi(auth, revocation(db, requests, link)), pairing, pushApi(db, push));
  const login = webLogin(auth, oidc, log, closing.signal, push.newPhone);

  server.on('request', (req, res) => {
    // `//[` 처럼 주소로 읽히지 않는 경로는 여기서 던지면 프로세스가 끝난다.
    const url = URL.parse(req.url ?? '/', auth.audience);
    if (!url) return send(res, 400);
    const handle = async () => {
      if (url.pathname === MCP_PATH) return mcp(req, res);
      if (url.pathname.startsWith('/api/')) return api(req, res, url);
      if (url.pathname === '/pair' || url.pathname.startsWith('/pair/')) return pairing.joiner(req, res, url);
      if (url.pathname === '/devices/vouchers') return pairing.vouchers(req, res, url);
      if (url.pathname.startsWith('/auth/')) return login(req, res, url);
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
