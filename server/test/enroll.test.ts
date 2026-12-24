// 로그인과 휴대폰 등록의 바깥 경계: 가짜 OIDC 를 거쳐 서버의 HTTP 길만 부른다.
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { API_HEADERS, apiSigningBytes, deviceIdOf, generateSigningKey, sign, type KeyPair } from '@passknock/protocol';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/app.ts';
import { Database } from '../src/db.ts';
import type { OidcConfig } from '../src/config.ts';
import {
  INSTALL_CODE_ATTEMPTS,
  installCodeAtStart,
  issueInstallCode,
  WRONG_CODE_LIMIT,
  WRONG_CODE_WINDOW_MS,
} from '../src/install-code.ts';
import { LOGIN_TTL_MS } from '../src/web-login.ts';
import { startFakeOidc, type FakeOidc, type FakeUser, type SigningAlg } from './fake-oidc.ts';

const PUBLIC_URL = 'https://passknock.example.com';
const ALLOWED = ['owner', 'Me@example.com'];
const NEW_CODE_COMMAND = fileURLToPath(new URL('../src/new-install-code.ts', import.meta.url));

const providers = {} as Record<SigningAlg, FakeOidc>;
let oidc: FakeOidc;
let now: number;
let directory: string;
let db: Database;
let app: App;
let base: string;

beforeAll(async () => {
  for (const alg of ['RS256', 'ES256', 'EdDSA'] as const) providers[alg] = await startFakeOidc(alg);
});

afterAll(async () => {
  for (const provider of Object.values(providers)) await provider.close();
});

async function start(provider: FakeOidc = providers.RS256, publicUrl = PUBLIC_URL) {
  oidc = provider;
  Object.assign(oidc, { user: { sub: 'owner' }, fault: undefined, emailInUserinfoOnly: false });
  await serve(publicUrl, { ...oidc, issuer: new URL(oidc.issuer), allowedUsers: ALLOWED });
}

/** `config` 가 없으면 OIDC 없는 서버다. */
async function serve(publicUrl = PUBLIC_URL, config?: OidcConfig) {
  app = createApp({ db, publicUrl, oidc: config, clock: { now: () => now, after: () => () => {} } });
  await once(app.server.listen(0), 'listening');
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
}

/** 서버를 내렸다가 같은 DB 파일로 다시 띄운다. */
async function restart() {
  await app.close();
  db.close();
  db = new Database(join(directory, 'passknock.db'));
  const code = installCodeAtStart(db, now, true);
  await start();
  return code;
}

beforeEach(async () => {
  now = 1_800_000_000_000;
  directory = await mkdtemp(join(tmpdir(), 'passknock-enroll-'));
  db = new Database(join(directory, 'passknock.db'));
  await start();
});

afterEach(async () => {
  await app.close();
  db.close();
  await rm(directory, { recursive: true, force: true });
});

/** 쿠키를 들고 다니는 브라우저 */
function browser() {
  const cookies = new Map<string, string>();
  const setCookies: string[] = [];

  async function request(path: string, init: { method?: string; body?: string; origin?: string } = {}) {
    const headers: Record<string, string> = {
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      ...(init.origin !== undefined && { origin: init.origin }),
    };
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers,
      redirect: 'manual',
      ...(init.body !== undefined && { body: init.body }),
    });
    for (const header of response.headers.getSetCookie()) {
      setCookies.push(header);
      const [name, value] = header.split(';')[0]!.split('=') as [string, string];
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
    return response;
  }

  /** 제공자에 다녀와 서버가 받을 콜백 경로를 만든다. */
  async function authorize(): Promise<URL> {
    const started = await request('/auth/login');
    const authorized = await fetch(started.headers.get('location')!, { redirect: 'manual' });
    return new URL(authorized.headers.get('location')!);
  }

  return {
    request,
    authorize,
    cookies,
    setCookies,
    /** 콜백이 돌려보낸 곳 */
    async login(user: FakeUser = oidc.user, tamper: (callback: URL) => void = () => {}) {
      oidc.user = user;
      const callback = await authorize();
      tamper(callback);
      return (await request(callback.pathname + callback.search)).headers.get('location');
    },
    loggedIn: async () => (await request('/auth/session')).status === 204,
    async register(code: string, key: KeyPair, origin: string | null = PUBLIC_URL) {
      const body = JSON.stringify({ v: 1, code, publicKey: key.publicKey });
      return (await request('/auth/phone', { method: 'POST', body, ...(origin !== null && { origin }) })).status;
    },
  };
}

async function loggedIn() {
  const phone = browser();
  await phone.login();
  return phone;
}

const options = async (): Promise<unknown> => (await browser().request('/auth/options')).json();

const isPhone = async (key: KeyPair) => db.device(await deviceIdOf(key.publicKey))?.kind === 'phone';

async function signedRequests(key: KeyPair) {
  const path = '/api/requests';
  const nonce = crypto.randomUUID();
  const bytes = await apiSigningBytes({ audience: PUBLIC_URL, method: 'GET', path, time: now, nonce, body: '' });
  const headers = {
    [API_HEADERS.device]: await deviceIdOf(key.publicKey),
    [API_HEADERS.time]: String(now),
    [API_HEADERS.nonce]: nonce,
    [API_HEADERS.signature]: await sign(key.privateKey, bytes),
  };
  return (await fetch(`${base}${path}`, { headers })).status;
}

describe('OIDC 로그인', () => {
  it.each<[string, FakeUser]>([
    ['sub', { sub: 'owner' }],
    ['확인된 이메일', { sub: 'other', email: 'me@example.com', email_verified: true }],
  ])('허용한 %s 는 로그인된다', async (_, user) => {
    const phone = browser();
    await expect(phone.login(user)).resolves.toBe('/');
    await expect(phone.loggedIn()).resolves.toBe(true);
  });

  it('이메일을 userinfo 에만 싣는 제공자도 받는다', async () => {
    oidc.emailInUserinfoOnly = true;
    const phone = browser();
    await expect(phone.login({ sub: 'other', email: 'me@example.com', email_verified: true })).resolves.toBe('/');
  });

  it.each<[string, FakeUser]>([
    ['다른 sub', { sub: 'intruder' }],
    ['다른 이메일', { sub: 'intruder', email: 'you@example.com', email_verified: true }],
    ['확인되지 않은 이메일', { sub: 'intruder', email: 'me@example.com', email_verified: false }],
    ['확인 표시 없는 이메일', { sub: 'intruder', email: 'me@example.com' }],
    ['이메일 꼴의 sub', { sub: 'me@example.com' }],
  ])('허용하지 않은 사용자(%s)는 거절한다', async (_, user) => {
    const phone = browser();
    await expect(phone.login(user)).resolves.toBe('/?login=denied');
    await expect(phone.loggedIn()).resolves.toBe(false);
  });

  it.each(['nonce', 'signature'] as const)('ID 토큰의 %s 가 틀리면 거절한다', async (fault) => {
    oidc.fault = fault;
    const phone = browser();
    await expect(phone.login()).resolves.toBe('/?login=failed');
    await expect(phone.loggedIn()).resolves.toBe(false);
  });

  it('state 가 틀리면 거절한다', async () => {
    const phone = browser();
    const tamper = (callback: URL) => callback.searchParams.set('state', 'forged');
    await expect(phone.login(undefined, tamper)).resolves.toBe('/?login=failed');
    await expect(phone.loggedIn()).resolves.toBe(false);
  });

  it('시작한 브라우저가 아니거나 두 번째로 온 콜백은 거절한다', async () => {
    const phone = browser();
    const callback = await phone.authorize();
    const path = callback.pathname + callback.search;
    expect((await browser().request(path)).headers.get('location')).toBe('/?login=failed');
    const kept = new Map(phone.cookies);
    expect((await phone.request(path)).headers.get('location')).toBe('/');
    for (const [name, value] of kept) phone.cookies.set(name, value);
    expect((await phone.request(path)).headers.get('location')).toBe('/?login=failed');
  });

  it.each(['ES256', 'EdDSA'] as const)('%s 서명을 받고 어긋난 서명은 거절한다', async (alg) => {
    await app.close();
    await start(providers[alg]);
    await expect(browser().login()).resolves.toBe('/');
    oidc.fault = 'signature';
    await expect(browser().login()).resolves.toBe('/?login=failed');
  });

  it('https 주소의 쿠키는 HttpOnly·SameSite·Secure 이고 다른 하위 도메인이 덮지 못한다', async () => {
    const phone = await loggedIn();
    const session = phone.setCookies.find((header) => header.startsWith('__Host-passknock-session='))!;
    expect(session.split('; ').slice(1)).toEqual(['Max-Age=600', 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Secure']);
    for (const header of phone.setCookies) expect(header).toContain('HttpOnly; SameSite=Lax; Secure');
  });

  it('http 개발 주소의 쿠키에는 Secure 를 붙이지 않는다', async () => {
    await app.close();
    await start(providers.RS256, 'http://localhost:8080');
    const started = await browser().request('/auth/login');
    expect(started.headers.getSetCookie()[0]).toMatch(/^passknock-login=.*HttpOnly; SameSite=Lax$/);
  });
});

describe('설치 코드로 휴대폰 등록', () => {
  it('등록한 키만 휴대폰 API 를 부르고, 코드는 한 번만 쓰인다', async () => {
    const code = issueInstallCode(db, now);
    const [key, second] = [await generateSigningKey(), await generateSigningKey()];
    const phone = await loggedIn();

    await expect(phone.register(code, key)).resolves.toBe(204);
    await expect(signedRequests(key)).resolves.toBe(200);
    // 등록을 마친 세션은 끝난다.
    await expect(phone.loggedIn()).resolves.toBe(false);
    await expect((await loggedIn()).register(code, second)).resolves.toBe(403);
    await expect(isPhone(second)).resolves.toBe(false);
  });

  it('손으로 옮겨 적은 꼴(소문자·빈칸)도 받는다', async () => {
    const code = issueInstallCode(db, now).toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
    await expect((await loggedIn()).register(code, await generateSigningKey())).resolves.toBe(204);
  });

  it('DB 파일에는 해시만 있다', async () => {
    const code = issueInstallCode(db, now);
    const files = await Promise.all(
      ['passknock.db', 'passknock.db-wal'].map((name) => readFile(join(directory, name), 'latin1').catch(() => '')),
    );
    expect(db.installCode()?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    for (const plain of [code, code.replaceAll('-', '')]) expect(files.join()).not.toContain(plain);
  });

  it('틀린 코드를 거듭 넣으면 막히고, 다시 시작해도 풀리지 않는다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    const phone = await loggedIn();
    for (let attempt = 1; attempt < INSTALL_CODE_ATTEMPTS; attempt++) {
      await expect(phone.register('WRONG', key)).resolves.toBe(403);
    }
    await expect(phone.register('WRONG', key)).resolves.toBe(429);
    await expect(phone.register(code, key)).resolves.toBe(429);

    await expect(restart()).resolves.toEqual({ status: 'blocked' });
    await expect((await loggedIn()).register(code, key)).resolves.toBe(429);
    await expect(isPhone(key)).resolves.toBe(false);
  });

  it('다시 시작해 새 코드를 내도 틀린 횟수는 이어진다', async () => {
    issueInstallCode(db, now);
    const key = await generateSigningKey();
    const before = await loggedIn();
    for (let attempt = 1; attempt < INSTALL_CODE_ATTEMPTS; attempt++) await before.register('WRONG', key);

    const issued = await restart();
    expect(issued.status).toBe('issued');
    await expect((await loggedIn()).register('WRONG', key)).resolves.toBe(429);
  });

  it('휴대폰이 있으면 다시 시작해도 새 코드를 내지 않는다', async () => {
    await db.addDevice('phone', (await generateSigningKey()).publicKey, now);
    await expect(restart()).resolves.toEqual({ status: 'registered' });
    expect(db.installCode()).toBeUndefined();
  });

  it('서버 명령이 낸 새 코드는 막힘을 풀고, 휴대폰이 있어도 쓸 수 있다', async () => {
    await db.addDevice('phone', (await generateSigningKey()).publicKey, now);
    db.putInstallCode('blocked', INSTALL_CODE_ATTEMPTS, now);
    const { stdout } = await promisify(execFile)(process.execPath, [NEW_CODE_COMMAND], {
      env: { PASSKNOCK_DB: join(directory, 'passknock.db') },
    });
    const code = /Install code: (\S+)/.exec(stdout)![1]!;
    await expect((await loggedIn()).register(code, await generateSigningKey())).resolves.toBe(204);
  });

  it('휴대폰 웹의 물음에는 OIDC 와 살아 있는 코드로 답하고, 막힌 코드는 살아 있지 않다', async () => {
    await expect(options()).resolves.toEqual({ v: 1, oidc: true, installCode: false });
    issueInstallCode(db, now);
    await expect(options()).resolves.toEqual({ v: 1, oidc: true, installCode: true });
    issueInstallCode(db, now, INSTALL_CODE_ATTEMPTS);
    await expect(options()).resolves.toEqual({ v: 1, oidc: true, installCode: false });
  });

  it('로그인 세션만으로는 기기가 추가되지 않는다', async () => {
    issueInstallCode(db, now);
    const key = await generateSigningKey();
    const phone = await loggedIn();
    const post = (body: object) =>
      phone.request('/auth/phone', { method: 'POST', body: JSON.stringify(body), origin: PUBLIC_URL });

    expect((await post({ v: 1, publicKey: key.publicKey })).status).toBe(400);
    await expect(phone.register('WRONG', key)).resolves.toBe(403);
    expect((await phone.request('/api/requests')).status).toBe(401);
    await expect(isPhone(key)).resolves.toBe(false);
  });

  it('로그인 세션만으로는 토큰을 만들거나 폐기하거나 기록을 보지 못한다', async () => {
    const owner = await db.addDevice('phone', (await generateSigningKey()).publicKey, now);
    db.addAgentToken('agent', 'laptop', 'hash', now);
    const session = await loggedIn();
    const create = { method: 'POST', body: JSON.stringify({ v: 1, name: 'x' }), origin: PUBLIC_URL };
    const remove = { method: 'DELETE', origin: PUBLIC_URL };

    expect((await session.request('/api/tokens', create)).status).toBe(401);
    expect((await session.request('/api/tokens/agent', remove)).status).toBe(401);
    expect((await session.request(`/api/devices/${owner.id}`, remove)).status).toBe(401);
    expect((await session.request('/api/history')).status).toBe(401);
    expect(db.agentTokens()).toHaveLength(1);
    expect(db.hasPhone()).toBe(true);
  });

  it('로그인 세션이 있어도 서명 없이는 새 기기를 승인하지 못한다', async () => {
    const phone = await loggedIn();
    for (const action of ['commit', 'reveal', 'approve', 'deny']) {
      const response = await phone.request(`/api/pairing/any/${action}`, {
        method: 'POST',
        body: '{}',
        origin: PUBLIC_URL,
      });
      expect(response.status).toBe(401);
    }
    expect((await phone.request('/api/pairing')).status).toBe(401);
  });

  it('휴대폰이 이미 있고 낸 코드가 없으면 세션으로는 아무것도 못 더한다', async () => {
    await db.addDevice('phone', (await generateSigningKey()).publicKey, now);
    const key = await generateSigningKey();
    await expect((await loggedIn()).register('0000-0000-0000', key)).resolves.toBe(403);
    await expect(isPhone(key)).resolves.toBe(false);
  });

  it('로그인하지 않았거나 세션이 만료되면 옳은 코드도 받지 않는다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    await expect(browser().register(code, key)).resolves.toBe(401);
    const phone = await loggedIn();
    now += LOGIN_TTL_MS;
    await expect(phone.register(code, key)).resolves.toBe(401);
    await expect(isPhone(key)).resolves.toBe(false);
  });

  it('다른 출처에서 부르면 세션과 코드가 있어도 받지 않는다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    const phone = await loggedIn();
    for (const origin of ['https://evil.example.com', 'null', null]) {
      await expect(phone.register(code, key, origin)).resolves.toBe(403);
    }
    await expect(isPhone(key)).resolves.toBe(false);
    await expect(phone.register(code, key)).resolves.toBe(204);
  });

  it('쓸 수 없는 공개 키는 코드를 쓰지 않고 거절한다', async () => {
    const code = issueInstallCode(db, now);
    const phone = await loggedIn();
    await expect(phone.register(code, { ...(await generateSigningKey()), publicKey: 'AAAA' })).resolves.toBe(400);
    await expect(phone.register(code, await generateSigningKey())).resolves.toBe(204);
  });
});

describe('OIDC 없는 서버의 휴대폰 등록', () => {
  beforeEach(async () => {
    await app.close();
    await serve();
  });

  it('로그인 길은 404 이고, 물음의 답에는 OIDC 와 살아 있는 코드만 있다', async () => {
    for (const path of ['/auth/login', '/auth/callback?code=x&state=y', '/auth/session']) {
      expect((await browser().request(path)).status, path).toBe(404);
    }
    await expect(options()).resolves.toEqual({ v: 1, oidc: false, installCode: false });
    issueInstallCode(db, now);
    await expect(options()).resolves.toEqual({ v: 1, oidc: false, installCode: true });
  });

  it('로그인 없이 코드만으로 등록하고, 코드는 한 번만 쓰이며 DB 에는 해시만 있다', async () => {
    const code = issueInstallCode(db, now);
    expect(db.installCode()?.codeHash).toMatch(/^[0-9a-f]{64}$/);
    const files = await Promise.all(
      ['passknock.db', 'passknock.db-wal'].map((name) => readFile(join(directory, name), 'latin1').catch(() => '')),
    );
    for (const plain of [code, code.replaceAll('-', '')]) expect(files.join()).not.toContain(plain);

    const [key, second] = [await generateSigningKey(), await generateSigningKey()];
    await expect(browser().register(code, key)).resolves.toBe(204);
    await expect(signedRequests(key)).resolves.toBe(200);
    await expect(browser().register(code, second)).resolves.toBe(403);
    await expect(isPhone(second)).resolves.toBe(false);
    await expect(options()).resolves.toMatchObject({ installCode: false });
  });

  it('다른 출처에서 부르면 옳은 코드도 받지 않고 코드는 남는다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    for (const origin of ['https://evil.example.com', 'null', null]) {
      await expect(browser().register(code, key, origin)).resolves.toBe(403);
    }
    await expect(isPhone(key)).resolves.toBe(false);
    await expect(browser().register(code, key)).resolves.toBe(204);
  });

  it('휴대폰이 있으면 새로 낸 코드가 있어야 하고, 그 코드는 한 번만 받는다', async () => {
    await db.addDevice('phone', (await generateSigningKey()).publicKey, now);
    expect(installCodeAtStart(db, now, false)).toEqual({ status: 'registered' });
    const [key, second] = [await generateSigningKey(), await generateSigningKey()];
    await expect(browser().register('0000-0000-0000', key)).resolves.toBe(403);
    await expect(isPhone(key)).resolves.toBe(false);

    const code = issueInstallCode(db, now);
    await expect(browser().register(code, key)).resolves.toBe(204);
    await expect(browser().register(code, second)).resolves.toBe(403);
    await expect(isPhone(second)).resolves.toBe(false);
  });

  it('틀린 답이 1분에 5번을 넘으면 429 이고, 그 사이에도 맞는 코드로 등록된다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    for (let attempt = 1; attempt <= WRONG_CODE_LIMIT; attempt++) {
      await expect(browser().register('WRONG', key)).resolves.toBe(403);
    }
    await expect(browser().register('WRONG', key)).resolves.toBe(429);
    await expect(browser().register(code, key)).resolves.toBe(204);
  });

  it('1분이 지나면 다시 403 이고, 아무리 틀려도 코드를 버리거나 DB 에 적지 않는다', async () => {
    const code = issueInstallCode(db, now);
    const key = await generateSigningKey();
    for (let attempt = 0; attempt <= WRONG_CODE_LIMIT; attempt++) await browser().register('WRONG', key);
    now += WRONG_CODE_WINDOW_MS - 1;
    await expect(browser().register('WRONG', key)).resolves.toBe(429);
    now += 1;
    await expect(browser().register('WRONG', key)).resolves.toBe(403);
    expect(db.installCode()?.failures).toBe(0);
    await expect(browser().register(code, key)).resolves.toBe(204);
  });

  it('OIDC 에서 막힌 DB 로 OIDC 를 끄고 시작하면 새 코드를 낸다', async () => {
    db.putInstallCode('blocked', INSTALL_CODE_ATTEMPTS, now);
    expect(installCodeAtStart(db, now, true)).toEqual({ status: 'blocked' });
    const issued = installCodeAtStart(db, now, false);
    if (issued.status !== 'issued') throw new Error(issued.status);
    // 틀린 횟수는 그대로라, OIDC 를 다시 켜면 막힌 채다.
    expect(db.installCode()?.failures).toBe(INSTALL_CODE_ATTEMPTS);
    await expect(browser().register(issued.code, await generateSigningKey())).resolves.toBe(204);
  });
});
