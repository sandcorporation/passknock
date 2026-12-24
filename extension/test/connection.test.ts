// 서버 연결의 신호와 재연결을 가짜 소켓과 가짜 시계로 돌린다.
import {
  deviceIdOf,
  generateSigningKey,
  MESSAGE_FORMAT,
  SOCKET_BAD_SIGNATURE,
  SOCKET_REJECTED,
  type ExtensionMessage,
  type ServerMessage,
} from '@passknock/protocol';
import { describe, expect, it } from 'vitest';
import { connect, PING_MS, type ConnectionDeps } from '../src/connection.ts';

async function setup() {
  const pair = await generateSigningKey();
  const key = { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
  const timers = new Set<{ ms: number; run: () => void }>();
  let sent = () => {};
  let readied = 0;
  let rejected = 0;
  const logins: string[] = [];
  const outdated: boolean[] = [];
  const sockets: { messages: ExtensionMessage[]; closed: boolean; on: Parameters<ConnectionDeps['open']>[1] }[] = [];
  const connection = connect('https://passknock.example.com', key, {
    open: (_address, on) => {
      const socket = { messages: [] as ExtensionMessage[], closed: false, on };
      sockets.push(socket);
      return {
        send: (data) => {
          socket.messages.push(JSON.parse(data) as ExtensionMessage);
          sent();
        },
        close: () => void (socket.closed = true),
      };
    },
    after: (ms, run) => {
      const timer = { ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    holding: () => ['r1'],
    outdated: (value) => void outdated.push(value),
    ready: () => void readied++,
    login: (message) => void logins.push(message.type),
    rejected: () => void rejected++,
  });

  const socket = () => sockets.at(-1)!;
  const receive = (message: ServerMessage) => socket().on.message(JSON.stringify(message));
  /** 걸려 있는 단 하나의 기다림을 끝내고 그 길이를 준다. */
  const elapse = () => {
    expect(timers.size).toBe(1);
    const [timer] = timers;
    timers.delete(timer!);
    timer!.run();
    return timer!.ms;
  };
  /** challenge 를 받아 auth 를 보낼 때까지 기다리고 ready 를 준다. */
  const logIn = async (maxFormat?: number) => {
    const authed = new Promise<void>((resolve) => (sent = resolve));
    receive({ v: 1, type: 'challenge', nonce: 'nonce', maxFormat });
    await authed;
    receive({ v: 1, type: 'ready' });
  };
  const types = () => socket().messages.map((message) => message.type);
  const counts = { readied: () => readied, rejected: () => rejected, waiting: () => timers.size };
  return { connection, sockets, socket, receive, elapse, logIn, types, logins, outdated, ...counts };
}

describe('서버 연결', () => {
  it('기억하는 요청을 알리며 들어가고, 들어간 뒤에만 보낸다', async () => {
    const run = await setup();
    const status: ExtensionMessage = { v: 1, type: 'login.status', requestId: 'r1', status: 'failed' };
    run.connection.send(status);
    await run.logIn();
    expect(run.socket().messages).toEqual([expect.objectContaining({ type: 'auth', holding: ['r1'] })]);
    expect(run.readied()).toBe(1);
    run.connection.send(status);
    expect(run.types()).toEqual(['auth', 'login.status']);
  });

  it('20초마다 신호를 보내고, 답이 없으면 버리고 새로 연다', async () => {
    const run = await setup();
    await run.logIn();
    expect(run.elapse()).toBe(PING_MS);
    expect(PING_MS).toBe(20_000);
    run.receive({ v: 1, type: 'pong' });
    run.elapse();
    expect(run.types()).toEqual(['auth', 'ping', 'ping']);
    run.elapse(); // pong 이 없었다
    expect(run.socket().closed).toBe(true);
    run.elapse();
    expect(run.sockets).toHaveLength(2);
  });

  it('끊기면 간격을 30초까지 늘려 다시 열고, 들어가면 처음부터 센다', async () => {
    const run = await setup();
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      run.socket().on.close(1006);
      waits.push(run.elapse());
    }
    expect(waits).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    await run.logIn();
    run.socket().on.close(1006);
    expect(run.elapse()).toBe(500);
  });

  it('로그인까지 가지 못하는 소켓은 20초 뒤에 버린다', async () => {
    const run = await setup();
    expect(run.elapse()).toBe(PING_MS);
    expect(run.socket().closed).toBe(true);
  });

  it('ensure 는 기다리는 중이면 바로 연다', async () => {
    const run = await setup();
    run.connection.ensure();
    expect(run.sockets).toHaveLength(1);
    run.socket().on.close(1006);
    run.connection.ensure();
    expect(run.sockets).toHaveLength(2);
    run.elapse(); // 남은 것은 새 소켓의 로그인 한도뿐이다
  });

  it('서버가 받지 않는 기기면 알리고, 알람이 불러도 다시 붙지 않는다', async () => {
    const run = await setup();
    await run.logIn();
    run.socket().on.close(SOCKET_REJECTED);
    expect(run.rejected()).toBe(1);
    expect(run.waiting()).toBe(0);
    run.connection.ensure();
    expect(run.sockets).toHaveLength(1);
  });

  it('서명이 안 맞아 닫히면 거절로 보지 않고 다시 붙는다', async () => {
    const run = await setup();
    run.socket().on.close(SOCKET_BAD_SIGNATURE);
    expect(run.rejected()).toBe(0);
    run.elapse();
    expect(run.sockets).toHaveLength(2);
    await run.logIn();
    expect(run.readied()).toBe(1);
  });

  it('범위를 알리지 않는 서버는 지금 형식으로 보고, 그 서버가 모르는 까닭은 싣지 않는다', async () => {
    const run = await setup();
    await run.logIn();
    expect(run.outdated).toEqual([false]);
    run.connection.send({ v: 1, type: 'login.status', requestId: 'r1', status: 'failed', reason: 'server_outdated' });
    run.connection.send({ v: 1, type: 'login.status', requestId: 'r2', status: 'failed', reason: 'button_disabled' });
    expect(run.socket().messages.slice(1)).toStrictEqual([
      { v: 1, type: 'login.status', requestId: 'r1', status: 'failed' },
      { v: 1, type: 'login.status', requestId: 'r2', status: 'failed', reason: 'button_disabled' },
    ]);
  });

  it('알린 범위가 모자라면 오래된 서버로 보고, 갱신된 서버에 다시 붙으면 풀린다', async () => {
    const run = await setup();
    await run.logIn(MESSAGE_FORMAT - 1);
    run.connection.send({ v: 1, type: 'login.status', requestId: 'r1', status: 'failed', reason: 'server_outdated' });
    expect(run.socket().messages.at(-1)).toMatchObject({ reason: 'server_outdated' });
    run.socket().on.close(1006);
    run.elapse();
    await run.logIn(MESSAGE_FORMAT);
    expect(run.outdated).toEqual([true, false]);
    expect(run.rejected()).toBe(0);
  });

  it('버린 소켓의 늦은 알림은 무시한다', async () => {
    const run = await setup();
    const old = run.socket();
    old.on.close(1006);
    run.elapse();
    old.on.message(JSON.stringify({ v: 1, type: 'login.cancel', requestId: 'r1' }));
    old.on.close(1006);
    expect(run.logins).toEqual([]);
    expect(run.socket().closed).toBe(false);
  });
});
