// 시험용 로그인 사이트. 127.0.0.1 에서만 듣고 가짜 표식 값만 받는다.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const MARK = { username: 'PKMARK-USER-7f3a', password: 'PKMARK-PASS-9c1e' };

const page = (body: string) =>
  `<!doctype html><meta charset="utf-8"><title>시험 사이트</title>
<style>body{font:14px system-ui;margin:40px}input,button{display:block;margin:8px 0;padding:6px}</style>
${body}`;

const LOGIN = page(`<h1>로그인</h1>
<form method="post" action="/a/login">
<input name="username" autocomplete="username" placeholder="아이디">
<input name="password" type="password" autocomplete="current-password" placeholder="비밀번호">
<button type="submit">로그인</button>
</form>`);

async function handle(sessions: Set<string>, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const session = /(?:^|; )sa=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
  if (req.method === 'POST' && req.url === '/a/login') {
    let body = '';
    for await (const chunk of req as AsyncIterable<Buffer>) body += chunk.toString();
    const form = new URLSearchParams(body);
    const headers: Record<string, string> = { location: '/a/' };
    if (form.get('username') === MARK.username && form.get('password') === MARK.password) {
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
    .end(session && sessions.has(session) ? page('<h1>로그인됨</h1>') : LOGIN);
}

export interface Site {
  /** 호스트만 다른 주소. 크롬은 `*.localhost` 를 루프백으로 푼다. */
  origin(host: string): string;
  close(): Promise<void>;
}

export async function startSite(): Promise<Site> {
  const sessions = new Set<string>();
  const server = createServer((req, res) => {
    handle(sessions, req, res).catch(() => res.destroy());
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    origin: (host) => new URL(`http://${host}:${(server.address() as AddressInfo).port}`).origin,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
