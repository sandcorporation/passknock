// 휴대폰의 긴 조회가 끊겼을 때 다시 묻는 간격. 통신과 시각, 깨어남은 가짜로 넣는다.
import { describe, expect, it } from 'vitest';
import { createPoll, FIRST_RETRY_MS, MAX_RETRY_MS } from '../web/poll.ts';

/** 쌓인 일이 다 돌 때까지 */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Sent {
  path: string;
  signal: AbortSignal;
  answer(status: number, body?: string): void;
  drop(): void;
}

function setup() {
  const sent: Sent[] = [];
  const timers = new Set<{ ms: number; run: () => void }>();
  const wakes = new Set<() => void>();
  const downs: boolean[] = [];
  const poll = createPoll(
    (_, path, _body, signal) =>
      new Promise((resolve, reject) => {
        signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
        sent.push({
          path,
          signal: signal!,
          answer: (status, body = '') => resolve(new Response(body || null, { status })),
          drop: () => reject(new TypeError('network')),
        });
      }),
    {
      after: (ms, run) => {
        const timer = { ms, run };
        timers.add(timer);
        return () => timers.delete(timer);
      },
      onWake: (run) => {
        wakes.add(run);
        return () => wakes.delete(run);
      },
      down: (is) => void downs.push(is),
    },
  );
  return {
    poll,
    sent,
    downs,
    waits: () => [...timers].map((timer) => timer.ms),
    open: () => sent.filter((call, i) => i === sent.length - 1 && !call.signal.aborted).length,
    listening: () => wakes.size,
    async elapse() {
      for (const timer of [...timers]) {
        timers.delete(timer);
        timer.run();
      }
      await flush();
    },
    async wake() {
      for (const run of [...wakes]) run();
      await flush();
    },
  };
}

describe('긴 조회', () => {
  it('끊기면 상한까지 간격을 늘려 바로 답하는 길로 묻고, 이어지면 알림을 거둔다', async () => {
    const net = setup();
    const answered = net.poll('/api/requests?wait=1', '/api/requests');
    const waited: number[] = [];
    for (let i = 0; i < 7; i++) {
      await flush();
      net.sent.at(-1)!.drop();
      await flush();
      waited.push(...net.waits());
      await net.elapse();
    }
    net.sent.at(-1)!.answer(200, '{"a":1}');

    await expect((await answered).json()).resolves.toEqual({ a: 1 });
    expect(waited).toEqual([FIRST_RETRY_MS, 2_000, 4_000, 8_000, 16_000, MAX_RETRY_MS, MAX_RETRY_MS]);
    expect(net.sent.map((call) => call.path)).toEqual(['/api/requests?wait=1', ...Array<string>(7).fill('/api/requests')]);
    expect(net.downs.at(-1)).toBe(false);
    expect([net.waits(), net.listening()]).toEqual([[], 0]);
  });

  it('5xx 는 다시 묻고 401 은 그대로 준다', async () => {
    const net = setup();
    const answered = net.poll('/api/pairing', '/api/pairing');
    net.sent[0]!.answer(502);
    await flush();
    await net.elapse();
    net.sent[1]!.answer(401);

    expect((await answered).status).toBe(401);
    expect(net.sent).toHaveLength(2);
    expect(net.waits()).toEqual([]);
  });

  it('깨어나면 기다리던 것도 걸어 둔 것도 거두고 바로 하나만 묻는다', async () => {
    const net = setup();
    const answered = net.poll('/api/requests?wait=1', '/api/requests');
    await net.wake();
    expect(net.sent.map((call) => call.signal.aborted)).toEqual([true, false]);
    expect(net.downs).toEqual([]);

    net.sent[1]!.drop();
    await flush();
    await net.wake();
    expect([net.sent.length, net.open(), net.waits()]).toEqual([3, 1, []]);

    net.sent[2]!.answer(200);
    await expect(answered).resolves.toMatchObject({ status: 200 });
  });

  it('거두면 더 묻지 않고 알림도 거둔다', async () => {
    const net = setup();
    const leaving = new AbortController();
    const answered = net.poll('/api/requests?wait=1', '/api/requests', leaving.signal);
    net.sent[0]!.drop();
    await flush();
    leaving.abort();

    await expect(answered).rejects.toThrow();
    expect(net.sent).toHaveLength(1);
    expect(net.downs).toEqual([true, false]);
    expect([net.waits(), net.listening()]).toEqual([[], 0]);
  });
});
