// 요청의 수명과 제한. MCP 도구, 휴대폰 API, 확장 소켓에서 본다.
import { sealAnswer, verifyRequest, type SignedRequest } from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WAIT_MS } from '../src/mcp.ts';
import { LONG_POLL_MS } from '../src/phone-api.ts';
import { COOLDOWN_MS, HOURLY_LIMIT, RECONNECT_GRACE_MS, REQUEST_TTL_MS, RETAIN_MS } from '../src/requests.ts';
import { screenPath, startApp } from './harness.ts';

const URL_ = 'https://login.example.com/';

let server: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  server = await startApp();
});

afterEach(() => server.close());

/** 답과 주소 확인은 본 화면을, 거절과 닫기는 요청 id 만 있으면 된다. */
const act = (target: string | SignedRequest, verb: string, body = '') => {
  const path = typeof target === 'string' ? `/api/requests/${target}/${verb}` : screenPath(target.bundle, verb);
  return server.call(server.phone, 'POST', path, body);
};

async function pendingList() {
  const response = await server.call(server.phone, 'GET', '/api/requests');
  return (await response.json()) as { requests: { bundle: { requestId: string } }[]; knownHosts: string[] };
}

describe('확장이 없을 때', () => {
  it('request_login 은 바로 pc_offline 이고 휴대폰에는 아무것도 없다', async () => {
    const agent = await server.agent();
    const state = await agent.login('request_login', { url: URL_ });
    expect(state.status).toBe('pc_offline');
    expect((await pendingList()).requests).toEqual([]);
  });

  it('pc 를 고르면 그 확장에만 보낸다', async () => {
    const link = await server.connect();
    const agent = await server.agent();
    await expect(agent.login('request_login', { url: URL_, pc: 'other' })).resolves.toMatchObject({
      status: 'pc_offline',
    });
    const chosen = await agent.login('request_login', { url: URL_, pc: server.extension.deviceId });
    expect(chosen.status).toBe('pending');
    await expect(link.next()).resolves.toMatchObject({ type: 'login.open', requestId: chosen.id });
  });
});

describe('끝내기', () => {
  async function expectGone(request: SignedRequest, link: Awaited<ReturnType<typeof server.connect>>, sealed: string) {
    const id = request.bundle.requestId;
    await expect(link.next()).resolves.toEqual({ v: 1, type: 'login.cancel', requestId: id });
    expect((await pendingList()).requests).toEqual([]);
    expect((await act(request, 'answer', sealed)).status).toBe(404);
    await link.heard();
    expect(link.inbox).toEqual([]);
  }

  it('cancel_login 은 failed/cancelled 이고 탭을 닫게 하며 답을 받지 않는다', async () => {
    const agent = await server.agent();
    const { link, login, request } = await server.signedLogin(agent.id);
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    await expect(agent.login('cancel_login', { id: login.id })).resolves.toEqual({
      id: login.id,
      status: 'failed',
      reason: 'cancelled',
    });
    await expectGone(request, link, sealed);
  });

  it('휴대폰의 거절은 denied 이다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(login.id, 'deny')).status).toBe(204);
    expect(server.app.requests.get('agent', login.id)).toEqual({ id: login.id, status: 'denied' });
    await expectGone(request, link, sealed);
  });

  it('휴대폰의 닫기는 denied/closed 이고 쉬지 않는다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(login.id, 'close')).status).toBe(204);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'denied', reason: 'closed' });
    await expectGone(request, link, sealed);
    expect(server.app.requests.create('agent', URL_).status).toBe('pending');
  });

  it('10분 만료는 expired 이고 탭을 닫게 한다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    await server.live(link, REQUEST_TTL_MS);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'expired' });
    await expectGone(request, link, sealed);
  });

  it('확장의 submitted 와 unsupported 를 wait_login 이 준다', async () => {
    const link = await server.connect();
    const agent = await server.agent();
    for (const [status, reason] of [['submitted'], ['unsupported', 'no_button']] as const) {
      const { id } = await agent.login('request_login', { url: URL_ });
      await link.next(); // open
      link.send({ v: 1, type: 'login.status', requestId: id, status, ...(reason && { reason }) });
      await expect(agent.login('wait_login', { id })).resolves.toEqual({ id, status, ...(reason && { reason }) });
    }
  });

  it('wait_login 은 50초 뒤에 pending 을 준다', async () => {
    await server.connect();
    const agent = await server.agent();
    const { id } = await agent.login('request_login', { url: URL_ });
    const waiting = agent.login('wait_login', { id });
    await server.time.scheduled(WAIT_MS);
    expect(WAIT_MS).toBe(50_000);
    server.time.advance(WAIT_MS);
    await expect(waiting).resolves.toEqual({ id, status: 'pending' });
  });

  it('끝난 요청은 한동안 남았다가 버린다', async () => {
    const { login } = await server.signedLogin();
    server.app.requests.cancel('agent', login.id);
    server.time.advance(RETAIN_MS - 1);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'failed' });
    server.time.advance(1);
    expect(server.app.requests.get('agent', login.id)).toBeUndefined();
  });

  it('다른 에이전트 토큰으로는 조회도 취소도 못 한다', async () => {
    const [mine, other] = [await server.agent(), await server.agent()];
    const { login } = await server.signedLogin(mine.id);
    await expect(other.tool('wait_login', { id: login.id })).resolves.toBe('error');
    await expect(other.tool('cancel_login', { id: login.id })).resolves.toBe('error');
    expect(server.app.requests.get(mine.id, login.id)).toMatchObject({ status: 'pending' });
  });
});

describe('제한', () => {
  it('열린 요청이 있으면 둘째는 busy 이고 첫째는 그대로다', async () => {
    const { link, login } = await server.signedLogin();
    expect(server.app.requests.create('agent', URL_)).toMatchObject({ status: 'failed', reason: 'busy' });
    await link.heard();
    expect((await pendingList()).requests.map((r) => r.bundle.requestId)).toEqual([login.id]);
  });

  it('거절한 호스트는 10분 동안 묻지 않는다', async () => {
    const { link, login } = await server.signedLogin();
    await act(login.id, 'deny');
    await link.next(); // cancel
    expect(server.app.requests.create('agent', URL_)).toMatchObject({ status: 'denied', reason: 'cooldown' });
    await link.heard();
    expect(link.inbox).toEqual([]); // 탭도 열지 않는다
    await server.live(link, COOLDOWN_MS - 1_000);
    expect(server.app.requests.create('agent', URL_).status).toBe('denied');
    await server.live(link, 1_000);
    expect(server.app.requests.create('agent', URL_).status).toBe('pending');
  });

  it('다른 주소로 넘어간 문서의 호스트가 쉬는 중이면 휴대폰에 보이지 않는다', async () => {
    const { link, login } = await server.signedLogin();
    await act(login.id, 'deny');
    await link.next(); // cancel
    const { id } = server.app.requests.create('agent', 'https://portal.example.net/');
    const open = await link.next();
    if (open.type !== 'login.open') throw new Error('open');
    await server.raise(link, id, open.expiresAt, 'https://login.example.com');
    await expect(link.next()).resolves.toMatchObject({ type: 'login.cancel', requestId: id });
    expect(server.app.requests.get('agent', id)).toMatchObject({ status: 'denied', reason: 'cooldown' });
    expect((await pendingList()).requests).toEqual([]);
  });

  it('시간당 10건을 넘으면 막고 한 시간 뒤에 푼다', async () => {
    const link = await server.connect();
    for (let i = 0; i < HOURLY_LIMIT; i++) {
      const { id, status } = server.app.requests.create('agent', URL_);
      expect(status).toBe('pending');
      server.app.requests.cancel('agent', id);
    }
    expect(server.app.requests.create('agent', URL_)).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    server.time.advance(60 * 60_000);
    await link.closed; // 한 시간 조용했다
    await server.connect();
    expect(server.app.requests.create('agent', URL_).status).toBe('pending');
  });
});

describe('처음 보는 호스트', () => {
  it('휴대폰이 확인하면 호스트만 기억한다', async () => {
    const { request } = await server.signedLogin();
    expect((await pendingList()).knownHosts).toEqual([]);
    expect((await act(request, 'confirm')).status).toBe(204);
    expect((await pendingList()).knownHosts).toEqual(['login.example.com']);
    expect((await act('nope', 'confirm')).status).toBe(404);
  });
});

describe('여러 화면', () => {
  type Link = Awaited<ReturnType<typeof server.connect>>;

  /** 답을 넘기고 확장이 다음 화면을 올린 상태 */
  async function advance(link: Link, request: SignedRequest, origin = 'https://login.example.com') {
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(request, 'answer', sealed)).status).toBe(204);
    await expect(link.next()).resolves.toMatchObject({ type: 'login.answer' });
    const next = await server.raise(link, request.bundle.requestId, request.bundle.expiresAt, origin);
    await link.heard();
    return { next, sealed };
  }

  async function update(request: SignedRequest, wait = '') {
    const path = `/api/requests/${request.bundle.requestId}?screen=${request.bundle.ephemeralKey}${wait}`;
    return server.call(server.phone, 'GET', path);
  }

  it('다음 화면은 needs_code 이고, wait_login 은 그 뒤의 변화를 기다린다', async () => {
    const agent = await server.agent();
    const { link, login, request } = await server.signedLogin(agent.id);
    await advance(link, request);
    await expect(agent.login('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'needs_code' });

    const waiting = agent.login('wait_login', { id: login.id });
    await server.time.scheduled(WAIT_MS);
    link.send({ v: 1, type: 'login.status', requestId: login.id, status: 'submitted' });
    await expect(waiting).resolves.toEqual({ id: login.id, status: 'submitted' });
    // 끝난 상태는 다시 물어도 바로 답한다.
    await expect(agent.login('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'submitted' });
  });

  it('같은 상태가 이어지면 50초 뒤에야 돌려준다', async () => {
    const agent = await server.agent();
    const { link, login, request } = await server.signedLogin(agent.id);
    const { next } = await advance(link, request);
    await agent.login('wait_login', { id: login.id });
    const waiting = agent.login('wait_login', { id: login.id });
    await server.time.scheduled(WAIT_MS);
    await advance(link, next); // 화면은 바뀌어도 상태는 같다
    server.time.advance(WAIT_MS);
    await expect(waiting).resolves.toEqual({ id: login.id, status: 'needs_code' });
  });

  it('앞 화면의 답과 주소 확인은 다음 화면에 넘기지 않는다', async () => {
    const { link, request } = await server.signedLogin();
    const { next, sealed } = await advance(link, request);
    expect((await act(request, 'answer', sealed)).status).toBe(409);
    expect((await act(request, 'confirm')).status).toBe(404);
    await link.heard();
    expect(link.inbox).toEqual([]);
    expect((await pendingList()).requests).toEqual([next]);
  });

  it('등록 도메인이 바뀌면 확인한 호스트여도 주소를 다시 확인하기 전에는 답을 받지 않는다', async () => {
    server.db.confirmHost('id.example.net', server.time.clock.now());
    const { link, request } = await server.signedLogin();
    const { next } = await advance(link, request, 'https://id.example.net');
    expect(await pendingList()).toMatchObject({ knownHosts: [], moved: [request.bundle.requestId] });
    await expect((await update(request)).json()).resolves.toMatchObject({ next: { known: false, moved: true } });

    const sealed = JSON.stringify(await sealAnswer(next.bundle, { password: 'x' }, server.phone));
    expect((await act(next, 'answer', sealed)).status).toBe(409);
    await link.heard();
    expect(link.inbox).toEqual([]);

    expect((await act(next, 'confirm')).status).toBe(204);
    expect(await pendingList()).toMatchObject({ knownHosts: ['id.example.net'], moved: [] });
    expect((await act(next, 'answer', sealed)).status).toBe(204);
  });

  it('같은 등록 도메인의 다른 호스트는 다시 확인하지 않는다', async () => {
    server.db.confirmHost('auth.example.com', server.time.clock.now());
    const { link, request } = await server.signedLogin();
    await advance(link, request, 'https://auth.example.com');
    expect(await pendingList()).toMatchObject({ knownHosts: ['auth.example.com'], moved: [] });
  });

  it('바뀐 등록 도메인은 시간당 셈에 들어 한도를 넘으면 묻지 않는다', async () => {
    const link = await server.connect();
    for (let i = 0; i < HOURLY_LIMIT - 1; i++) {
      server.app.requests.cancel('agent', server.app.requests.create('agent', URL_).id);
      await link.next(); // open
      await link.next(); // cancel
    }
    const { login, request } = await server.signedLogin('agent', link);
    await advance(link, request, 'https://id.example.net').catch(() => {});
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'failed', reason: 'rate_limited' });
    expect((await pendingList()).requests).toEqual([]);
  });

  it('바뀐 호스트가 쉬는 중이면 묻지 않고 탭을 닫게 한다', async () => {
    const first = await server.signedLogin();
    const elsewhere = server.app.requests.create('agent', URL_); // busy 라 확장에 가지 않는다
    expect(elsewhere.status).toBe('failed');
    await act(first.login.id, 'deny');
    await first.link.next(); // cancel

    const { id } = server.app.requests.create('agent', 'https://portal.example.net/');
    const open = await first.link.next();
    if (open.type !== 'login.open') throw new Error('open');
    const request = await server.raise(first.link, id, open.expiresAt, 'https://portal.example.net');
    await first.link.heard();
    await advance(first.link, request).catch(() => {});
    expect(server.app.requests.get('agent', id)).toMatchObject({ status: 'denied', reason: 'cooldown' });
  });

  it('휴대폰이 기다리면 다음 화면이 올 때 준다', async () => {
    const { link, request } = await server.signedLogin();
    const waiting = update(request, '&wait=1');
    await server.time.scheduled(LONG_POLL_MS);
    const { next } = await advance(link, request);
    await expect((await waiting).json()).resolves.toEqual({
      v: 1,
      status: 'needs_code',
      next: { request: next, known: false, moved: false },
    });
  });

  it('휴대폰이 기다리는 요청이 다른 곳에서 끝나면 바로 끝 상태를 준다', async () => {
    const { login, request } = await server.signedLogin();
    const waiting = update(request, '&wait=1');
    await server.time.scheduled(LONG_POLL_MS);
    server.app.requests.cancel('agent', login.id);
    await expect((await waiting).json()).resolves.toEqual({ v: 1, status: 'failed' });
  });

  it('모르는 요청과 서명 없는 조회는 거절한다', async () => {
    const { login } = await server.signedLogin();
    expect((await server.call(server.phone, 'GET', '/api/requests/nope?screen=x')).status).toBe(404);
    expect((await fetch(`http://${server.base}/api/requests/${login.id}?screen=x`)).status).toBe(401);
  });
});

describe('`retriesLeft` 를 모르는 확장', () => {
  it('묶음이 휴대폰에 그대로 가서 서명이 맞고, 첫 거절에서 바로 rejected 다', async () => {
    const agent = await server.agent();
    const { link, login, request } = await server.signedLogin(agent.id);
    const [shown] = (await pendingList()).requests as SignedRequest[];
    expect(shown).toStrictEqual(request);
    await expect(verifyRequest(shown!, server.extension.publicKey, server.time.clock.now())).resolves.toEqual(
      request.bundle,
    );

    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(request, 'answer', sealed)).status).toBe(204);
    await link.next();
    link.send({ v: 1, type: 'login.status', requestId: login.id, status: 'rejected' });
    await link.heard();

    await expect(agent.login('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'rejected' });
    expect((await pendingList()).requests).toEqual([]);
  });
});

describe('주소', () => {
  it.each(['http://login.example.com/', 'https://192.0.2.1/', 'https://[2001:db8::1]/'])(
    '%s 는 아무에게도 보내지 않고 unsupported 다',
    async (url) => {
      const link = await server.connect();
      const agent = await server.agent();
      await expect(agent.login('request_login', { url })).resolves.toMatchObject({
        status: 'unsupported',
        reason: 'insecure_address',
      });
      await link.heard();
      expect(link.inbox).toEqual([]);
    },
  );
});

describe('확장 연결이 끊길 때', () => {
  it('키를 든 채 돌아오면 이어지고, 끊긴 사이의 답은 담아 두지 않는다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    await server.disconnect(link);
    expect((await act(request, 'answer', sealed)).status).toBe(410);

    const back = await server.connect([login.id]);
    await back.heard();
    expect(back.inbox).toEqual([]); // 암호문이 따라오지 않는다
    server.time.advance(RECONNECT_GRACE_MS - 20_000);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'pending' });
    expect((await act(request, 'answer', sealed)).status).toBe(204);
  });

  it('답을 넘긴 뒤 확장이 요청을 다시 올리면 답을 다시 받는다', async () => {
    const { link, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(request, 'answer', sealed)).status).toBe(204);
    await link.next();
    link.send({ v: 1, type: 'login.request', request });
    await link.heard();
    expect((await act(request, 'answer', sealed)).status).toBe(204);
  });

  it('키를 잃고 돌아오면 바로 failed 다', async () => {
    const { link, login } = await server.signedLogin();
    await server.disconnect(link);
    await server.connect([]);
    expect(server.app.requests.get('agent', login.id)).toEqual({ id: login.id, status: 'failed' });
  });

  it('돌아오지 않으면 만료를 기다리지 않고 failed 다', async () => {
    const { link, login } = await server.signedLogin();
    await server.disconnect(link);
    server.time.advance(RECONNECT_GRACE_MS);
    expect(server.app.requests.get('agent', login.id)).toEqual({ id: login.id, status: 'failed' });
  });

  it('조용해진 확장은 끊고 pc_offline 으로 답한다', async () => {
    const link = await server.connect();
    await server.live(link, 120_000);
    server.time.advance(45_000);
    await link.closed;
    expect(server.app.requests.create('agent', URL_).status).toBe('pc_offline');
  });

  it('끊긴 사이에 끝난 요청은 돌아온 확장에 닫으라고 하고, 다음 요청을 처리한다', async () => {
    const { link, login } = await server.signedLogin();
    await server.disconnect(link);
    server.app.requests.cancel('agent', login.id);

    const back = await server.connect([login.id]);
    await expect(back.next()).resolves.toMatchObject({ type: 'login.cancel', requestId: login.id });
    const next = await server.signedLogin('agent', back);
    expect((await pendingList()).requests.map((r) => r.bundle.requestId)).toEqual([next.login.id]);
  });
});
