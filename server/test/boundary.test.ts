// 서버의 바깥 경계: 에이전트 토큰, 휴대폰의 서명, 확장 소켓, 답은 한 번.
import { once } from 'node:events';
import { request, type IncomingMessage, type RequestOptions } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  API_HEADERS,
  apiSigningBytes,
  CreatedToken,
  DeviceList,
  History,
  TokenList,
  deviceIdOf,
  generateEphemeralKey,
  generateSigningKey,
  sealAnswer,
  sign,
  signRequest,
  socketAuthBytes,
  type ExtensionMessage,
  type KeyPair,
  type RequestBundle,
  type ServerMessage,
} from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, type App } from '../src/app.ts';
import { authenticateAgent, authenticateApiCall, authenticateSocket, createAgentToken } from '../src/auth.ts';
import type { Clock } from '../src/clock.ts';
import { Database, HISTORY_LIMIT } from '../src/db.ts';
import { REQUEST_TTL_MS } from '../src/requests.ts';

const PUBLIC_URL = 'https://passknock.example.com';

function fakeClock() {
  let now = 1_800_000_000_000;
  const timers = new Set<{ at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at <= now && timers.delete(timer)) timer.run();
    }
  };
  return { clock, advance };
}

interface TestDevice extends KeyPair {
  deviceId: string;
}

async function device(): Promise<TestDevice> {
  const pair = await generateSigningKey();
  return { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
}

let time: ReturnType<typeof fakeClock>;
let db: Database;
let app: App;
let base: string;
let phone: TestDevice;
let extension: TestDevice;

beforeEach(async () => {
  time = fakeClock();
  db = new Database(':memory:');
  phone = await device();
  extension = await device();
  await db.addDevice('phone', phone.publicKey, time.clock.now());
  await db.addDevice('extension', extension.publicKey, time.clock.now());
  app = createApp({ db, publicUrl: PUBLIC_URL, clock: time.clock });
  await once(app.server.listen(0), 'listening');
  base = `127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await app.close();
  db.close();
});

async function call(signer: TestDevice, method: string, path: string, body = '', nonce: string = crypto.randomUUID()) {
  const at = time.clock.now();
  const bytes = await apiSigningBytes({ audience: PUBLIC_URL, method, path, time: at, nonce, body });
  const headers = {
    [API_HEADERS.device]: signer.deviceId,
    [API_HEADERS.time]: String(at),
    [API_HEADERS.nonce]: nonce,
    [API_HEADERS.signature]: await sign(signer.privateKey, bytes),
  };
  const send = () => fetch(`http://${base}${path}`, { method, headers, ...(body && { body }) });
  return Object.assign(await send(), { replay: send });
}

/** 서버 메시지를 차례로 받는 가짜 확장 */
async function openSocket(signer: TestDevice) {
  const socket = new WebSocket(`ws://${base}/extension`);
  const inbox: ServerMessage[] = [];
  let arrived = () => {};
  socket.on('message', (data) => {
    inbox.push(JSON.parse((data as Buffer).toString()) as ServerMessage);
    arrived();
  });
  const next = async () => {
    while (inbox.length === 0) await new Promise<void>((resolve) => (arrived = resolve));
    return inbox.shift()!;
  };
  const send = (message: ExtensionMessage) => socket.send(JSON.stringify(message));
  const closed = once(socket, 'close');
  const challenge = await next();
  if (challenge.type !== 'challenge') throw new Error('challenge');
  const signature = await sign(signer.privateKey, socketAuthBytes(PUBLIC_URL, challenge.nonce));
  send({ v: 1, type: 'auth', deviceId: signer.deviceId, signature });
  return { socket, next, send, closed, inbox };
}

/** 확장이 서명한 요청까지 올라온 상태를 만든다. */
async function signedLogin(agentId = 'agent') {
  const link = await openSocket(extension);
  await link.next(); // ready
  const login = app.requests.create(agentId, 'https://login.example.com/');
  const open = await link.next();
  if (open.type !== 'login.open') throw new Error('open');
  const ephemeral = await generateEphemeralKey();
  const request = await signRequest(
    {
      requestId: login.id,
      origin: 'https://login.example.com',
      documentId: 'DOC',
      fieldKinds: ['password'],
      formOrigin: 'https://login.example.com',
      expiresAt: open.expiresAt,
      ephemeralKey: ephemeral.publicKey,
    },
    extension,
  );
  link.send({ v: 1, type: 'login.request', request });
  await app.requests.waitPending(500);
  return { link, login, request };
}

describe('에이전트 토큰', () => {
  it('DB 에는 해시만 있고 그 토큰만 통한다', () => {
    const { id, token } = createAgentToken(db, 'laptop', time.clock.now());
    expect(authenticateAgent(db, `Bearer ${token}`)).toBe(id);
    expect(authenticateAgent(db, `Bearer ${token}x`)).toBeUndefined();
    expect(db.agentByTokenHash(token)).toBeUndefined();
  });

  it('토큰 없는 MCP 호출은 401 이다', async () => {
    const response = await fetch(`http://${base}/mcp`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
  });
});

describe('깨진 호출', () => {
  /** 경로를 고치지 않고 보낸다. 답이 오면 상태, 답 없이 끊기면 'closed'. */
  function raw(options: RequestOptions, body = ''): Promise<number | 'closed'> {
    const [host, port] = base.split(':') as [string, string];
    return new Promise((resolve) => {
      const req = request({ host, port, ...options });
      req.on('response', (res) => resolve(res.resume().statusCode ?? 0));
      req.on('upgrade', () => resolve(101));
      req.on('error', () => resolve('closed'));
      req.end(body);
    });
  }

  const alive = async () => expect((await fetch(`http://${base}/healthz`)).status).toBe(200);

  it('주소로 읽을 수 없는 경로는 400 이고 서버는 산다', async () => {
    for (const path of ['//[', 'http://[']) expect(await raw({ path })).toBe(400);
    await alive();
  });

  it('웹소켓으로 올리는 길에서도 깨진 호출은 끊기만 한다', async () => {
    const upgrade = { connection: 'Upgrade', upgrade: 'websocket' };
    expect(await raw({ path: '//[', headers: upgrade })).toBe('closed');
    expect(await raw({ path: '/extension', headers: { ...upgrade, 'sec-websocket-key': 'bad' } })).toBe(400);
    await alive();
  });

  it('본문이 깨지거나 중간에 끊겨도 서버는 산다', async () => {
    const { token } = createAgentToken(db, 'laptop', time.clock.now());
    const authorization = `Bearer ${token}`;
    const json = { authorization, 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
    expect(await raw({ method: 'POST', path: '/mcp', headers: json }, '{"jsonrpc":')).toBe(400);
    for (const path of ['/mcp', '/api/requests/x/answer']) {
      const [host, port] = base.split(':') as [string, string];
      const req = request({ host, port, path, method: 'POST', headers: { ...json, 'content-length': '100' } });
      const gone = once(req, 'error');
      const arrived = once(app.server, 'request') as Promise<[IncomingMessage]>;
      req.write('{');
      const [received] = await arrived;
      // 끊긴 요청은 'error' 를 내므로 once 로 기다리지 않는다.
      const closed = new Promise((resolve) => received.on('close', resolve));
      req.destroy(new Error('abort'));
      await Promise.all([gone, closed]);
    }
    await alive();
  });
});

describe('휴대폰 API', () => {
  it('등록된 휴대폰의 서명만 받는다', async () => {
    expect((await call(phone, 'GET', '/api/requests')).status).toBe(200);
    expect((await fetch(`http://${base}/api/requests`)).status).toBe(401);
    expect((await call(await device(), 'GET', '/api/requests')).status).toBe(401);
    expect((await call(extension, 'GET', '/api/requests')).status).toBe(401);
    const stolen = { ...(await device()), deviceId: phone.deviceId };
    expect((await call(stolen, 'GET', '/api/requests')).status).toBe(401);
  });

  it('같은 호출을 다시 보내거나 묵은 호출은 거절한다', async () => {
    const first = await call(phone, 'GET', '/api/requests');
    expect(first.status).toBe(200);
    expect((await first.replay()).status).toBe(401);
    time.advance(61_000);
    expect((await first.replay()).status).toBe(401);
  });

  it('답은 한 번만 받아 확장에 그대로 넘긴다', async () => {
    const { link, request } = await signedLogin();
    const sealed = await sealAnswer(request.bundle, { password: 'x' }, phone);
    const path = `/api/requests/${request.bundle.requestId}/answer`;

    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(204);
    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(409);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.answer', answer: sealed });
    expect(app.requests.pending()).toEqual([]);
    expect(link.inbox).toEqual([]);
  });
});

describe('확장 소켓', () => {
  it('등록되지 않은 키나 휴대폰 키의 서명은 끊는다', async () => {
    for (const signer of [await device(), phone, { ...(await device()), deviceId: extension.deviceId }]) {
      await (await openSocket(signer)).closed;
    }
    expect(app.requests.create('agent', 'https://login.example.com/').status).toBe('pc_offline');
  });
});

describe('요청 수명', () => {
  it('10분이 지나면 expired 이고 답을 받지 않는다', async () => {
    const { login, request } = await signedLogin();
    const waiting = app.requests.wait('agent', login.id, REQUEST_TTL_MS + 1);
    time.advance(REQUEST_TTL_MS);
    await expect(waiting).resolves.toMatchObject({ status: 'expired' });
    const sealed = await sealAnswer(request.bundle, { password: 'x' }, phone);
    const path = `/api/requests/${login.id}/answer`;
    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(404);
  });

  it('다른 에이전트는 상태를 볼 수 없다', async () => {
    const { login } = await signedLogin('one');
    expect(app.requests.get('two', login.id)).toBeUndefined();
  });
});

/** 화면이 부르는 길로 토큰을 만든다. */
async function newToken(name: string) {
  const response = await call(phone, 'POST', '/api/tokens', JSON.stringify({ v: 1, name }));
  expect(response.status).toBe(200);
  return CreatedToken.parse(await response.json());
}

/** 도구 하나를 부르는 MCP 요청. 본문을 나눠 보낼 수 있게 글로 준다. */
function mcpCall(token: string, tool: string, args: object) {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } });
  const headers = {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
  };
  return { body, headers };
}

async function mcpStatus(token: string) {
  const { body, headers } = mcpCall(token, 'wait_login', { id: 'none' });
  return (await fetch(`http://${base}/mcp`, { method: 'POST', headers, body })).status;
}

const history = async () => History.parse(await (await call(phone, 'GET', '/api/history')).json()).entries;

async function secondPhone() {
  const other = await device();
  await db.addDevice('phone', other.publicKey, time.clock.now());
  return other;
}

async function answerFrom(signer: TestDevice, bundle: RequestBundle) {
  const sealed = await sealAnswer(bundle, { password: 'x' }, signer);
  const path = `/api/requests/${bundle.requestId}/answer`;
  return (await call(signer, 'POST', path, JSON.stringify(sealed))).status;
}

describe('토큰 관리', () => {
  it('만든 토큰은 값을 한 번만 주고 DB 에는 해시만 있다', async () => {
    const { id, token } = await newToken(' laptop ');
    expect(await mcpStatus(token)).toBe(200);
    const listed = TokenList.parse(await (await call(phone, 'GET', '/api/tokens')).json());
    expect(listed.tokens).toEqual([{ id, name: 'laptop', createdAt: time.clock.now() }]);
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(db.agentByTokenHash(token)).toBeUndefined();
    for (const name of ['', '  ', 'x'.repeat(65)]) {
      expect((await call(phone, 'POST', '/api/tokens', JSON.stringify({ v: 1, name }))).status).toBe(400);
    }
  });

  it('폐기한 토큰은 401 이고 그 토큰의 진행 중 요청은 끝난다', async () => {
    const { id, token } = await newToken('laptop');
    const { link, login } = await signedLogin(id);

    expect((await call(phone, 'DELETE', `/api/tokens/${id}`)).status).toBe(204);
    expect(await mcpStatus(token)).toBe(401);
    expect(app.requests.get(id, login.id)?.status).toBe('failed');
    expect(app.requests.pending()).toEqual([]);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.cancel', requestId: login.id });
    await expect(history()).resolves.toMatchObject([{ agent: 'laptop', status: 'failed' }]);
    expect((await call(phone, 'DELETE', `/api/tokens/${id}`)).status).toBe(404);
  });

  it('폐기 전에 시작한 MCP 호출은 본문이 뒤에 와도 요청을 만들지 못한다', async () => {
    const { id, token } = await newToken('laptop');
    const link = await openSocket(extension);
    await link.next(); // ready
    const { body, headers } = mcpCall(token, 'request_login', { url: 'https://login.example.com/' });
    const [host, port] = base.split(':') as [string, string];
    const slow = request({ host, port, path: '/mcp', method: 'POST', headers });
    const answered = once(slow, 'response') as Promise<[IncomingMessage]>;
    const arrived = once(app.server, 'request');
    slow.write(body.slice(0, 1));
    await arrived;

    expect((await call(phone, 'DELETE', `/api/tokens/${id}`)).status).toBe(204);
    slow.end(body.slice(1));
    const [response] = await answered;
    const text = (await response.setEncoding('utf8').toArray()).join('');
    expect(JSON.parse(text)).toMatchObject({ result: { isError: true } });
    expect(link.inbox).toEqual([]);
  });
});

describe('기기 관리', () => {
  it('폐기한 휴대폰은 서명이 거절되고 대기 중인 긴 폴링도 401 로 풀린다', async () => {
    const other = await secondPhone();
    const listed = DeviceList.parse(await (await call(other, 'GET', '/api/devices')).json());
    expect(listed.devices.map((d) => [d.id, d.kind])).toContainEqual([phone.deviceId, 'phone']);

    const waiting = new Promise<void>((resolve) => {
      const wait = app.requests.waitPending.bind(app.requests);
      vi.spyOn(app.requests, 'waitPending').mockImplementation((...args) => {
        const result = wait(...args);
        resolve();
        return result;
      });
    });
    const polling = call(phone, 'GET', '/api/requests?wait=1');
    await waiting;

    expect((await call(other, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(204);
    expect((await polling).status).toBe(401);
    expect((await call(phone, 'GET', '/api/requests')).status).toBe(401);
    expect((await call(other, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(404);
  });

  it('폐기한 확장은 소켓이 끊기고 다시 들어오지 못하며 맡은 요청이 끝난다', async () => {
    const { link, login } = await signedLogin();

    expect((await call(phone, 'DELETE', `/api/devices/${extension.deviceId}`)).status).toBe(204);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.cancel', requestId: login.id });
    await link.closed;
    expect(app.requests.get('agent', login.id)?.status).toBe('failed');
    expect(app.requests.create('agent', 'https://login.example.com/').status).toBe('pc_offline');
    await (await openSocket(extension)).closed;
  });

  it('답한 휴대폰을 폐기하면 그 요청이 끝난다', async () => {
    const other = await secondPhone();
    const { link, login, request: signed } = await signedLogin();
    expect(await answerFrom(phone, signed.bundle)).toBe(204);
    await link.next(); // login.answer

    expect((await call(other, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(204);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.cancel', requestId: login.id });
    expect(app.requests.get('agent', login.id)?.status).toBe('failed');
  });

  it('남은 휴대폰이 있으면 아무도 답하지 않은 요청은 그대로다', async () => {
    const other = await secondPhone();
    const { login } = await signedLogin();
    expect((await call(other, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(204);
    expect(app.requests.get('agent', login.id)?.status).toBe('pending');
  });

  it('마지막 휴대폰이 자신을 폐기하면 진행 중 요청이 모두 끝난다', async () => {
    const { login } = await signedLogin();
    expect((await call(phone, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(204);
    expect(app.requests.get('agent', login.id)?.status).toBe('failed');
    expect(db.hasPhone()).toBe(false);
    expect((await call(phone, 'GET', '/api/requests')).status).toBe(401);
  });

  it('서명을 확인하는 사이에 폐기한 기기는 받지 않는다', async () => {
    const auth = { db, clock: time.clock, audience: PUBLIC_URL };
    const nonce = 'n';
    const signature = await sign(extension.privateKey, socketAuthBytes(PUBLIC_URL, nonce));
    const socket = authenticateSocket(auth, { deviceId: extension.deviceId, signature, nonce });
    db.deleteDevice(extension.deviceId);
    await expect(socket).resolves.toBeUndefined();

    const at = time.clock.now();
    const bytes = await apiSigningBytes({ audience: PUBLIC_URL, method: 'GET', path: '/', time: at, nonce, body: '' });
    const headers = {
      [API_HEADERS.device]: phone.deviceId,
      [API_HEADERS.time]: String(at),
      [API_HEADERS.nonce]: nonce,
      [API_HEADERS.signature]: await sign(phone.privateKey, bytes),
    };
    const call = authenticateApiCall(auth, { method: 'GET', path: '/', headers, body: '' }, 'phone');
    db.deleteDevice(phone.deviceId);
    await expect(call).resolves.toBeUndefined();
  });

  it('다른 휴대폰의 이름으로 된 답은 받지 않는다', async () => {
    const other = await secondPhone();
    const { request: signed } = await signedLogin();
    const sealed = await sealAnswer(signed.bundle, { password: 'x' }, other);
    const path = `/api/requests/${signed.bundle.requestId}/answer`;
    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(400);
  });
});

describe('요청 기록', () => {
  it('끝날 때 한 줄이고 시각·에이전트 이름·호스트·끝 상태만 담는다', async () => {
    const { id } = await newToken('laptop');
    app.requests.create(id, 'https://someone:secret@offline.example.com/path?token=secret');
    const { link, login } = await signedLogin(id);
    await expect(history()).resolves.toHaveLength(1);

    time.advance(1_000);
    const settled = app.requests.wait(id, login.id, 500);
    link.send({ v: 1, type: 'login.status', requestId: login.id, status: 'submitted' });
    link.send({ v: 1, type: 'login.status', requestId: login.id, status: 'failed' });
    await settled;

    const at = time.clock.now();
    await expect(history()).resolves.toStrictEqual([
      { endedAt: at, agent: 'laptop', host: 'login.example.com', status: 'submitted' },
      { endedAt: at - 1_000, agent: 'laptop', host: 'offline.example.com', status: 'pc_offline' },
    ]);
  });

  it(`최근 ${HISTORY_LIMIT}건만 남는다`, () => {
    for (let at = 0; at <= HISTORY_LIMIT; at++) {
      db.addHistory({ endedAt: at, agent: 'a', host: 'example.com', status: 'expired' });
    }
    expect(db.history()).toHaveLength(HISTORY_LIMIT);
    expect(db.history().at(-1)?.endedAt).toBe(1);
  });
});

describe('관리 호출의 서명', () => {
  it('서명이 없거나 확장의 서명이면 401 이다', async () => {
    const { id } = await newToken('laptop');
    const calls = [
      ['GET', '/api/devices'],
      ['DELETE', `/api/devices/${phone.deviceId}`],
      ['GET', '/api/tokens'],
      ['POST', '/api/tokens'],
      ['DELETE', `/api/tokens/${id}`],
      ['GET', '/api/history'],
    ] as const;
    for (const [method, path] of calls) {
      const body = method === 'POST' ? JSON.stringify({ v: 1, name: 'x' }) : '';
      expect((await fetch(`http://${base}${path}`, { method, ...(body && { body }) })).status).toBe(401);
      expect((await call(extension, method, path, body)).status).toBe(401);
    }
    expect(db.agentTokens()).toHaveLength(1);
    expect(db.hasPhone()).toBe(true);
  });
});
