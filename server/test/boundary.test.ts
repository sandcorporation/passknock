// 서버의 바깥 경계: 에이전트 토큰, 휴대폰의 서명, 확장 소켓, 답은 한 번.
import { once } from 'node:events';
import { request, type IncomingMessage, type RequestOptions } from 'node:http';
import {
  API_HEADERS,
  apiSigningBytes,
  CreatedToken,
  DeviceList,
  History,
  TokenList,
  sealAnswer,
  sign,
  MESSAGE_FORMAT,
  SOCKET_BAD_SIGNATURE,
  SOCKET_REJECTED,
  socketAuthBytes,
  type RequestBundle,
} from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { authenticateAgent, authenticateApiCall, authenticateSocket, createAgentToken } from '../src/auth.ts';
import { HISTORY_LIMIT } from '../src/db.ts';
import { LONG_POLL_MS } from '../src/phone-api.ts';
import { REQUEST_TTL_MS } from '../src/requests.ts';
import { device, PUBLIC_URL, screenPath, startApp, type TestDevice } from './harness.ts';

type Server = Awaited<ReturnType<typeof startApp>>;

let time: Server['time'];
let db: Server['db'];
let app: Server['app'];
let base: string;
let phone: TestDevice;
let extension: TestDevice;
let call: Server['call'];
let openSocket: Server['openSocket'];
let signedLogin: Server['signedLogin'];
let close: Server['close'];

beforeEach(async () => {
  ({ time, db, app, base, phone, extension, call, openSocket, signedLogin, close } = await startApp());
});

afterEach(() => close());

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

  const UNKNOWN = JSON.stringify({ v: 1, error: 'unknown_device' });

  it('모르는 기기의 401 에만 unknown_device 를 싣는다', async () => {
    const stranger = await device();
    for (const path of ['/api/requests', '/api/pairing', '/api/vouchers']) {
      const refused = await call(stranger, 'GET', path);
      expect([refused.status, await refused.text()], path).toEqual([401, UNKNOWN]);
    }
  });

  it('아는 기기의 401 에는 까닭이 없다: 시계 어긋남, 틀린 서명, 확장', async () => {
    const first = await call(phone, 'GET', '/api/requests');
    const forged = await call({ ...(await device()), deviceId: phone.deviceId }, 'GET', '/api/requests');
    const wrongKind = await call(extension, 'GET', '/api/requests');
    time.advance(61_000);
    for (const refused of [forged, wrongKind, await first.replay()]) {
      expect([refused.status, await refused.text()]).toEqual([401, '']);
    }
    // 시계가 어긋나도 폐기한 휴대폰은 모르는 기기다.
    db.deleteDevice(phone.deviceId);
    expect(await (await first.replay()).text()).toBe(UNKNOWN);
  });

  it.each(['대기', '화면'])('%s 긴 조회 중에 폐기하면 그 401 에 unknown_device 를 싣는다', async (waiting) => {
    const { request } = waiting === '화면' ? await signedLogin() : { request: undefined };
    const path = request ? `${screenPath(request.bundle, '').replace('/?', '?')}&wait=1` : '/api/requests?wait=1';
    // 대기 목록이 비어 있어야 대기 조회가 붙들린다.
    const held = call(phone, 'GET', path);
    await time.scheduled(LONG_POLL_MS);

    expect((await call(phone, 'DELETE', `/api/devices/${phone.deviceId}`)).status).toBe(204);

    const refused = await held;
    expect([refused.status, await refused.text()]).toEqual([401, UNKNOWN]);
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
    const path = screenPath(request.bundle);

    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(204);
    expect((await call(phone, 'POST', path, JSON.stringify(sealed))).status).toBe(409);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.answer', answer: sealed });
    expect(app.requests.pending()).toEqual([]);
    expect(link.inbox).toEqual([]);
  });
});

describe('확장 소켓', () => {
  it('등록되지 않은 키나 휴대폰 키의 서명은 모르는 기기로 끊는다', async () => {
    for (const signer of [await device(), phone]) {
      expect((await (await openSocket(signer)).closed)[0]).toBe(SOCKET_REJECTED);
    }
    expect(app.requests.create('agent', 'https://login.example.com/').status).toBe('pc_offline');
  });

  it('등록된 확장인데 서명이 안 맞으면 다른 코드로 까닭 없이 끊는다', async () => {
    const forged = await openSocket({ ...(await device()), deviceId: extension.deviceId });
    const [code, reason] = (await forged.closed) as [number, Buffer];
    expect([code, reason.length, forged.inbox]).toEqual([SOCKET_BAD_SIGNATURE, 0, []]);
    expect(app.requests.create('agent', 'https://login.example.com/').status).toBe('pc_offline');
  });

  it('들어오기 전에 받는 메시지 형식을 알린다', async () => {
    expect((await openSocket()).challenge).toMatchObject({ type: 'challenge', maxFormat: MESSAGE_FORMAT });
  });
});

describe('요청 수명', () => {
  it('10분이 지나면 expired 이고 답을 받지 않는다', async () => {
    const { login, request } = await signedLogin();
    const waiting = app.requests.wait('agent', login.id, REQUEST_TTL_MS + 1);
    time.advance(REQUEST_TTL_MS);
    await expect(waiting).resolves.toMatchObject({ status: 'expired' });
    const sealed = await sealAnswer(request.bundle, { password: 'x' }, phone);
    const path = screenPath(request.bundle);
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
  const path = screenPath(bundle);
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

  /** 첫 바이트만 보내고 멈춘 MCP 호출. 부르면 나머지를 보내고 답을 읽는다. */
  async function slowMcp(token: string, tool: string, args: object) {
    const { body, headers } = mcpCall(token, tool, args);
    const [host, port] = base.split(':') as [string, string];
    const slow = request({ host, port, path: '/mcp', method: 'POST', headers });
    const answered = once(slow, 'response') as Promise<[IncomingMessage]>;
    const arrived = once(app.server, 'request');
    slow.write(body.slice(0, 1));
    await arrived;
    return async () => {
      slow.end(body.slice(1));
      const [response] = await answered;
      return JSON.parse((await response.setEncoding('utf8').toArray()).join('')) as unknown;
    };
  }

  it('폐기 전에 시작한 MCP 호출은 본문이 뒤에 와도 요청을 만들지 못한다', async () => {
    const { id, token } = await newToken('laptop');
    const link = await openSocket(extension);
    await link.next(); // ready
    const finish = await slowMcp(token, 'request_login', { url: 'https://login.example.com/' });

    expect((await call(phone, 'DELETE', `/api/tokens/${id}`)).status).toBe(204);
    await expect(finish()).resolves.toMatchObject({ result: { isError: true } });
    expect(link.inbox).toEqual([]);
  });

  it('폐기 전에 시작한 cancel_login 도 본문이 뒤에 오면 거절한다', async () => {
    const { id, token } = await newToken('laptop');
    const { login } = await signedLogin(id);
    const finish = await slowMcp(token, 'cancel_login', { id: login.id });

    expect((await call(phone, 'DELETE', `/api/tokens/${id}`)).status).toBe(204);
    await expect(finish()).resolves.toMatchObject({ result: { isError: true } });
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
    expect((await link.closed)[0]).toBe(SOCKET_REJECTED);
    expect(app.requests.get('agent', login.id)?.status).toBe('failed');
    expect(app.requests.create('agent', 'https://login.example.com/').status).toBe('pc_offline');
    expect((await (await openSocket(extension)).closed)[0]).toBe(SOCKET_REJECTED);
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
    await expect(socket).resolves.toBe('unknown_device');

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
    const path = screenPath(signed.bundle);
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

  it('제한에 막혀 아무에게도 가지 않은 요청은 남기지 않는다', async () => {
    await signedLogin();
    expect(app.requests.create('agent', 'https://login.example.com/').reason).toBe('busy');
    await expect(history()).resolves.toEqual([]);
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
