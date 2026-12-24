// 시험용 로그인 사이트. 127.0.0.1 에서만 듣고 가짜 표식 값만 받는다.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { accountFor, handleFlows, MARK, page, WELCOME, type Account, type FlowState, type Visit } from './flows.ts';

export { MARK };

const LOGIN = page(`<h1>로그인</h1>
<form method="post" action="/a/login">
<input name="username" autocomplete="username" placeholder="아이디">
<input name="password" type="password" autocomplete="current-password" placeholder="비밀번호">
<button type="submit">로그인</button>
</form>`);

async function handle(state: FlowState, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (await handleFlows(state, req, res)) return;
  const { sessions } = state;
  const session = /(?:^|; )sa=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (req.method === 'POST' && req.url === '/a/login') {
    let body = '';
    for await (const chunk of req as AsyncIterable<Buffer>) body += chunk.toString();
    state.posts.push({ host: req.headers.host ?? '', path: req.url });
    const form = new URLSearchParams(body);
    const account = accountFor(state, req);
    const headers: Record<string, string> = { location: '/a/' };
    if (form.get('username') === account.username && form.get('password') === account.password) {
      const id = randomUUID();
      sessions.add(id);
      headers['set-cookie'] = `sa=${id}; Path=/; HttpOnly; SameSite=Lax`;
    }
    res.writeHead(303, headers).end();
    return;
  }
  if (req.url !== '/a/') {
    res.writeHead(404).end();
    return;
  }
  res
    .writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    .end(session && sessions.has(session) ? WELCOME : LOGIN);
}

export interface Site {
  /** 호스트만 다른 주소. 크롬은 `*.localhost` 를 루프백으로 푼다. */
  origin(host: string): string;
  /** 사이트가 받은 POST. 값은 담지 않는다. */
  posts: Visit[];
  /** 등록 도메인마다 다른 값을 받게 한다. */
  accounts: Map<string, Account>;
  close(): Promise<void>;
}

export async function startSite(): Promise<Site> {
  const state: FlowState = { sessions: new Set(), accounts: new Map(), posts: [], gates: new Map() };
  const server = createServer((req, res) => {
    handle(state, req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    posts: state.posts,
    accounts: state.accounts,
    origin: (host) => new URL(`http://${host}:${(server.address() as AddressInfo).port}`).origin,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
