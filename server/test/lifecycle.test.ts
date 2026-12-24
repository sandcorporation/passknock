// 요청의 수명과 제한. MCP 도구, 휴대폰 API, 확장 소켓에서 본다.
import { sealAnswer } from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WAIT_MS } from '../src/mcp.ts';
import { COOLDOWN_MS, HOURLY_LIMIT, RECONNECT_GRACE_MS, REQUEST_TTL_MS, RETAIN_MS } from '../src/requests.ts';
import { startApp } from './harness.ts';

const URL_ = 'https://login.example.com/';

let server: Awaited<ReturnType<typeof startApp>>;

beforeEach(async () => {
  server = await startApp();
});

afterEach(() => server.close());

const act = (id: string, verb: string, body = '') =>
  server.call(server.phone, 'POST', `/api/requests/${id}/${verb}`, body);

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
  async function expectGone(id: string, link: Awaited<ReturnType<typeof server.connect>>, sealed: string) {
    await expect(link.next()).resolves.toEqual({ v: 1, type: 'login.cancel', requestId: id });
    expect((await pendingList()).requests).toEqual([]);
    expect((await act(id, 'answer', sealed)).status).toBe(404);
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
    await expectGone(login.id, link, sealed);
  });

  it('휴대폰의 거절은 denied 이다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(login.id, 'deny')).status).toBe(204);
    expect(server.app.requests.get('agent', login.id)).toEqual({ id: login.id, status: 'denied' });
    await expectGone(login.id, link, sealed);
  });

  it('휴대폰의 닫기는 denied/closed 이고 쉬지 않는다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(login.id, 'close')).status).toBe(204);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'denied', reason: 'closed' });
    await expectGone(login.id, link, sealed);
    expect(server.app.requests.create('agent', URL_).status).toBe('pending');
  });

  it('10분 만료는 expired 이고 탭을 닫게 한다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    await server.live(link, REQUEST_TTL_MS);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'expired' });
    await expectGone(login.id, link, sealed);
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
    const { login } = await server.signedLogin();
    expect((await pendingList()).knownHosts).toEqual([]);
    expect((await act(login.id, 'confirm')).status).toBe(204);
    expect((await pendingList()).knownHosts).toEqual(['login.example.com']);
    expect((await act('nope', 'confirm')).status).toBe(404);
  });
});

describe('확장 연결이 끊길 때', () => {
  it('키를 든 채 돌아오면 이어지고, 끊긴 사이의 답은 담아 두지 않는다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    await server.disconnect(link);
    expect((await act(login.id, 'answer', sealed)).status).toBe(410);

    const back = await server.connect([login.id]);
    await back.heard();
    expect(back.inbox).toEqual([]); // 암호문이 따라오지 않는다
    server.time.advance(RECONNECT_GRACE_MS - 20_000);
    expect(server.app.requests.get('agent', login.id)).toMatchObject({ status: 'pending' });
    expect((await act(login.id, 'answer', sealed)).status).toBe(204);
  });

  it('답을 넘긴 뒤 확장이 요청을 다시 올리면 답을 다시 받는다', async () => {
    const { link, login, request } = await server.signedLogin();
    const sealed = JSON.stringify(await sealAnswer(request.bundle, { password: 'x' }, server.phone));
    expect((await act(login.id, 'answer', sealed)).status).toBe(204);
    await link.next();
    link.send({ v: 1, type: 'login.request', request });
    await link.heard();
    expect((await act(login.id, 'answer', sealed)).status).toBe(204);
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
