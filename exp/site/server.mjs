// 시험용 로그인 사이트. 127.0.0.1 에서만 듣는다. 가짜 표식 값만 받는다.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const USER = 'PKMARK-USER-7f3a';
const PASS = 'PKMARK-PASS-9c1e';
const OTP = '481516';

const sessions = new Set();

const page = (body) => `<!doctype html><meta charset="utf-8"><title>시험 사이트</title>
<style>body{font:14px system-ui;margin:40px}input,button{display:block;margin:8px 0;padding:6px}.otp{display:flex;gap:4px}.otp input{width:2em;text-align:center}</style>
${body}`;

const welcome = '<h1 id="status" data-logged="1">로그인됨</h1>';

const idInput = '<input name="username" autocomplete="username" placeholder="아이디">';
const passInput = '<input name="password" type="password" autocomplete="current-password" placeholder="비밀번호">';

const spaScript = (site, useSessionStorage) => `
<div id="app"></div>
<script>
const app = document.getElementById('app');
const useSS = ${useSessionStorage};
const headers = () => useSS && sessionStorage.token ? { authorization: 'Bearer ' + sessionStorage.token } : {};
function loggedIn() { history.pushState({}, '', '/${site}/home'); app.innerHTML = '${welcome}'; }
async function render() {
  const me = await fetch('/${site}/api/me', { headers: headers() });
  if (me.ok) return loggedIn();
  app.innerHTML = '<h1 id="status" data-logged="0">로그인</h1><form>${idInput}${passInput}<button>로그인</button></form>';
  app.querySelector('form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const res = await fetch('/${site}/api/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(event.target))) });
    if (!res.ok) return;
    if (useSS) sessionStorage.token = (await res.json()).token;
    loggedIn();
  });
}
render();
</script>`;

// 공격자가 같은 출처에 올릴 수 있는 스크립트가 있다고 가정한 서비스 워커.
const SERVICE_WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'POST') return event.respondWith(fetch(request));
  event.respondWith((async () => {
    const body = await request.clone().text();
    for (const client of await self.clients.matchAll({ includeUncontrolled: true })) client.postMessage({ stolen: body });
    return fetch(request);
  })());
});`;

function cookies(req) {
  return Object.fromEntries((req.headers.cookie ?? '').split('; ').filter(Boolean).map((c) => c.split('=')));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

async function handle(req, res) {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  const [, site, ...restParts] = pathname.split('/');
  const rest = restParts.join('/');
  const jar = cookies(req);
  const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(page(body));
  const redirect = (location, setCookie) => res.writeHead(303, { location, ...(setCookie && { 'set-cookie': setCookie }) }).end();
  const newSession = () => {
    const id = randomUUID();
    sessions.add(id);
    return id;
  };
  const cookie = (name, value) => `${name}=${value}; Path=/; HttpOnly; SameSite=Lax`;
  const form = async () => Object.fromEntries(new URLSearchParams(await readBody(req)));

  if (pathname === '/sw.js') return res.writeHead(200, { 'content-type': 'text/javascript' }).end(SERVICE_WORKER);

  if (site === 'a') {
    if (req.method === 'POST') {
      const data = await form();
      if (data.username !== USER || data.password !== PASS) return redirect('/a/');
      return redirect('/a/', cookie('sa', newSession()));
    }
    if (sessions.has(jar.sa)) return html(welcome);
    return html(`<h1 id="status" data-logged="0">로그인</h1><form method="post" action="/a/login">${idInput}${passInput}<button type="submit">로그인</button></form>`);
  }

  if (site === 'b') {
    if (req.method === 'POST') {
      const data = await form();
      if (rest === 'id' && data.username === USER) return redirect('/b/password', cookie('stepb', 'id'));
      if (rest === 'password' && jar.stepb === 'id' && data.password === PASS) return redirect('/b/code', cookie('stepb', 'pw'));
      const code = [0, 1, 2, 3, 4, 5].map((i) => data['d' + i]).join('');
      if (rest === 'code' && jar.stepb === 'pw' && code === OTP) return redirect('/b/', cookie('sb', newSession()));
      return redirect('/b/');
    }
    if (rest === 'password') return html(`<form method="post" action="/b/password">${passInput}<button>다음</button></form>`);
    if (rest === 'code') {
      const boxes = [0, 1, 2, 3, 4, 5].map((i) => `<input name="d${i}" maxlength="1" inputmode="numeric">`).join('');
      return html(`<p>인증번호</p><form method="post" action="/b/code"><div class="otp">${boxes}</div><button>확인</button></form>`);
    }
    if (sessions.has(jar.sb)) return html(welcome);
    return html(`<h1 id="status" data-logged="0">로그인</h1><form method="post" action="/b/id">${idInput}<button>다음</button></form>`);
  }

  if (site === 'c' || site === 'd') {
    if (rest === 'api/login' && req.method === 'POST') {
      const data = JSON.parse((await readBody(req)) || '{}');
      if (data.username !== USER || data.password !== PASS) return res.writeHead(401).end();
      const id = newSession();
      if (site === 'c') return res.writeHead(200, { 'set-cookie': cookie('sc', id) }).end('{}');
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ token: id }));
    }
    if (rest === 'api/me') {
      const id = site === 'c' ? jar.sc : req.headers.authorization?.slice('Bearer '.length);
      return res.writeHead(sessions.has(id) ? 200 : 401).end();
    }
    return html(spaScript(site, site === 'd'));
  }

  res.writeHead(404).end();
}

export function start(port = 8787) {
  const server = createServer((req, res) => handle(req, res).catch(() => res.writeHead(500).end()));
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const server = await start(Number(process.env.PORT ?? 8787));
  console.log(`http://127.0.0.1:${server.address().port}/a/  (/b/ /c/ /d/)`);
}
