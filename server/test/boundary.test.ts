// 서버의 바깥 경계: 에이전트 토큰, 휴대폰의 서명, 확장 소켓, 답은 한 번.
import { once } from 'node:events';
import { request, type IncomingMessage, type RequestOptions } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  API_HEADERS,
  apiSigningBytes,
  deviceIdOf,
  generateEphemeralKey,
  generateSigningKey,
  sealAnswer,
  sign,
  signRequest,
  socketAuthBytes,
  type ExtensionMessage,
  type KeyPair,
  type ServerMessage,
} from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp, type App } from '../src/app.ts';
import { authenticateAgent, createAgentToken } from '../src/auth.ts';
import type { Clock } from '../src/clock.ts';
import { Database } from '../src/db.ts';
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
    const { id, token } = createAgentToken(db, time.clock.now());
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
    const { token } = createAgentToken(db, time.clock.now());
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
