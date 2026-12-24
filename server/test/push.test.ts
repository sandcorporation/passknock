// 웹 푸시. 가짜 푸시 서비스를 주입하고, 휴대폰의 구독 키로 받은 본문을 푼다.
import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import ece from 'http_ece';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { httpsTransport, isPublicPushEndpoint, type PushRequest, type Resolve } from '../src/push-transport.ts';
import { issueInstallCode } from '../src/install-code.ts';
import { PUSH_TIMEOUT_MS } from '../src/push.ts';
import { device, PUBLIC_URL, startApp, type TestDevice } from './harness.ts';

const ENDPOINT = 'https://push.example.com/send/subscription-secret';

interface Subscriber {
  ecdh: ECDH;
  auth: string;
  body: { v: 1; endpoint: string; p256dh: string; auth: string };
}

function subscriber(endpoint = ENDPOINT): Subscriber {
  const ecdh = createECDH('prime256v1');
  const p256dh = ecdh.generateKeys().toString('base64url');
  const auth = randomBytes(16).toString('base64url');
  return { ecdh, auth, body: { v: 1, endpoint, p256dh, auth } };
}

const read = ({ ecdh, auth }: Subscriber, body: Buffer) =>
  ece.decrypt(body, { version: 'aes128gcm', privateKey: ecdh, authSecret: auth }).toString('utf8');

/** 받은 것을 모으고 `status` 로 답하는 가짜 푸시 서비스 */
const service = {
  received: [] as PushRequest[],
  status: 201 as number | 'refused' | 'hang',
  arrived: () => {},
  transport: async (request: PushRequest): Promise<number> => {
    service.received.push(request);
    service.arrived();
    if (service.status === 'refused') throw new Error(`connect ${request.endpoint}`);
    if (service.status === 'hang') {
      return new Promise((_, fail) => request.signal.addEventListener('abort', () => fail(new Error('aborted'))));
    }
    return service.status;
  },
};

const logs: string[] = [];
/** 그 글이 든 로그 줄이 나올 때까지 */
let logged: () => void = () => {};
const nextLog = () => new Promise<void>((resolve) => (logged = resolve));

let server: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  service.received = [];
  service.status = 201;
  service.arrived = () => {};
  logs.length = 0;
  server = await startApp({
    pushTransport: service.transport,
    log: (line) => {
      logs.push(line);
      if (line.startsWith('push ')) logged();
    },
  });
});

afterEach(() => server.close());

async function subscribe(who: Subscriber, phone: TestDevice = server.phone): Promise<number> {
  const response = await server.call(phone, 'PUT', '/api/push/subscription', JSON.stringify(who.body));
  return response.status;
}

const testPush = async () => (await server.call(server.phone, 'POST', '/api/push/test')).status;

async function pendingIds(): Promise<string[]> {
  const response = await server.call(server.phone, 'GET', '/api/requests');
  const { requests } = (await response.json()) as { requests: { bundle: { requestId: string } }[] };
  return requests.map((r) => r.bundle.requestId);
}

describe('로그인 요청 알림', () => {
  it('받은 본문을 풀면 「로그인 요청」뿐이고 VAPID 서명이 붙는다', async () => {
    const who = subscriber();
    expect(await subscribe(who)).toBe(204);
    await server.signedLogin();

    expect(service.received).toHaveLength(1);
    const { endpoint, headers, body } = service.received[0]!;
    expect(endpoint).toBe(ENDPOINT);
    expect(read(who, body!)).toBe('로그인 요청');
    const { publicKey } = (await (await server.call(server.phone, 'GET', '/api/push')).json()) as { publicKey: string };
    expect(headers.Authorization).toMatch(new RegExp(`^vapid t=[\\w.-]+, k=${publicKey}$`));
    // 헤더에도 요청의 내용이 없다.
    expect(JSON.stringify(headers)).not.toContain('login.example.com');
  });

  it('같은 요청의 다음 화면에는 다시 울리지 않는다', async () => {
    await subscribe(subscriber());
    const { link, login, request } = await server.signedLogin();
    await server.raise(link, login.id, request.bundle.expiresAt);
    await link.heard();
    expect(service.received).toHaveLength(1);
  });

  it('pc_offline 이면 보내지 않는다', async () => {
    await subscribe(subscriber());
    const agent = await server.agent();
    const state = await agent.login('request_login', { url: 'https://login.example.com/' });
    expect(state.status).toBe('pc_offline');
    expect(service.received).toHaveLength(0);
  });

  it('서명 없이 시작하는 페어링 요청에는 보내지 않는다', async () => {
    await subscribe(subscriber());
    const response = await fetch(`http://${server.base}/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: 1, commitment: 'commitment' }),
    });
    expect(response.ok).toBe(true);
    expect(service.received).toHaveLength(0);
  });

  it.each([404, 410])('%i 인 구독은 지우고 요청은 이어진다', async (status) => {
    await subscribe(subscriber());
    service.status = status;
    const { login } = await server.signedLogin();
    expect(await pendingIds()).toEqual([login.id]);
    expect(server.db.pushSubscriptions()).toEqual([]);
  });

  it.each([500, 'refused'] as const)('%s 이면 구독을 두고 요청은 이어지며 주소를 적지 않는다', async (status) => {
    await subscribe(subscriber());
    service.status = status;
    const failed = nextLog();
    const { login } = await server.signedLogin();
    await failed;
    expect(await pendingIds()).toEqual([login.id]);
    expect(server.db.pushSubscriptions()).toHaveLength(1);
    expect(logs.join('\n')).not.toContain('subscription-secret');
  });

  it('답이 없는 푸시 서비스는 시간이 지나면 끊는다', async () => {
    await subscribe(subscriber());
    service.status = 'hang';
    const failed = nextLog();
    await server.signedLogin();
    server.time.advance(PUSH_TIMEOUT_MS);
    await failed;
    expect(service.received[0]!.signal.aborted).toBe(true);
  });
});

describe('새 휴대폰 알림', () => {
  it('설치 코드로 등록하면 앞 휴대폰에만 글로 알리고 기기 id 는 싣지 않는다', async () => {
    const who = subscriber();
    await subscribe(who);
    const added = await device();
    const code = issueInstallCode(server.db, server.time.clock.now());
    const response = await fetch(`http://${server.base}/auth/phone`, {
      method: 'POST',
      headers: { origin: PUBLIC_URL },
      body: JSON.stringify({ v: 1, code, publicKey: added.publicKey }),
    });
    expect(response.status).toBe(204);

    expect(service.received.map((request) => request.endpoint)).toEqual([ENDPOINT]);
    const { headers, body } = service.received[0]!;
    expect(read(who, body!)).toBe('새 휴대폰이 등록되었습니다');
    expect(headers.TTL).toBe('86400');
  });
});

describe('구독', () => {
  it('휴대폰의 서명 없이는 등록·해제·시험을 못 한다', async () => {
    const body = JSON.stringify(subscriber().body);
    const stranger = await device();
    for (const signer of [server.extension, stranger]) {
      expect((await server.call(signer, 'PUT', '/api/push/subscription', body)).status).toBe(401);
      expect((await server.call(signer, 'DELETE', '/api/push/subscription')).status).toBe(401);
      expect((await server.call(signer, 'POST', '/api/push/test')).status).toBe(401);
    }
    expect((await fetch(`http://${server.base}/api/push/subscription`, { method: 'PUT', body })).status).toBe(401);
    expect(server.db.pushSubscriptions()).toEqual([]);
  });

  it('https 공개 호스트가 아닌 주소와 틀린 키는 받지 않는다', async () => {
    const hosts = ['localhost', 'a.localhost', '127.0.0.1', '[::1]', '2130706433', 'intranet', 'db.internal', 'nas.local'];
    const refused = [...hosts.map((host) => `https://${host}/p`), 'http://push.example.com/p', 'https://user@push.example.com/p'];
    for (const endpoint of refused) expect.soft(isPublicPushEndpoint(endpoint), endpoint).toBe(false);
    expect(await subscribe(subscriber(refused[0]))).toBe(400);
    const who = subscriber();
    who.body.auth = 'short';
    expect(await subscribe(who)).toBe(400);
  });

  it('해제하면 시험 알림이 가지 않고, 켜 둔 시험 알림은 본문이 없다', async () => {
    await subscribe(subscriber());
    expect(await testPush()).toBe(204);
    expect(service.received[0]!.body).toBeNull();
    expect((await server.call(server.phone, 'DELETE', '/api/push/subscription')).status).toBe(204);
    expect(await testPush()).toBe(404);
    expect(service.received).toHaveLength(1);
  });

  it('시험 알림이 실패하면 502 다', async () => {
    await subscribe(subscriber());
    service.status = 500;
    expect(await testPush()).toBe(502);
  });

  it('기기를 폐기하면 그 기기의 구독만 함께 지워진다', async () => {
    const second = await device();
    await server.db.addDevice('phone', second.publicKey, server.time.clock.now());
    await subscribe(subscriber());
    await subscribe(subscriber('https://push.example.com/send/second'), second);
    const revoked = await server.call(server.phone, 'DELETE', `/api/devices/${second.deviceId}`);
    expect(revoked.status).toBe(204);
    expect(server.db.pushSubscriptions().map((s) => s.endpoint)).toEqual([ENDPOINT]);
  });

  it('VAPID 키는 처음 만든 것을 DB 에 두고 다시 쓴다', () => {
    const made = server.db.pushKeys(() => {
      throw new Error('다시 만들었다');
    });
    expect(made.publicKey).toHaveLength(87);
  });
});

describe('나가는 길', () => {
  const send = (resolve: Resolve, endpoint = ENDPOINT) =>
    httpsTransport(resolve)({ endpoint, headers: {}, body: null, signal: new AbortController().signal });

  it.each(['127.0.0.1', '::1', 'fd00::1', '::ffff:127.0.0.1', '192.0.2.1'])(
    '이름이 %s 를 가리키면 잇지 않는다',
    async (address) => {
      const family = address.includes(':') ? 6 : 4;
      await expect(send((_host, _options, done) => done(null, [{ address, family }]))).rejects.toThrow('private address');
    },
  );

  it('내부 주소는 조회도 하지 않는다', async () => {
    const resolve: Resolve = () => expect.unreachable();
    await expect(send(resolve, 'https://127.0.0.1/p')).rejects.toThrow('endpoint');
  });
});
