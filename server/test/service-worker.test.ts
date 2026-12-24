// 서비스 워커는 알림만 맡는다. 브라우저의 `self` 를 가짜로 두고 사건을 넣는다.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OPEN_REQUEST } from '../web/sw-message.ts';
import type { WorkerScope, WorkerWindow } from '../web/sw.ts';

const listeners = new Map<string, (event: unknown) => void>();
const shown: string[] = [];
const opened: string[] = [];
let windows: WorkerWindow[] = [];

const scope = {
  addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  registration: {
    showNotification: (title: string) => Promise.resolve(void shown.push(title)),
  },
  clients: {
    matchAll: () => Promise.resolve(windows),
    openWindow: (url: string) => Promise.resolve(opened.push(url)),
  },
} as unknown as WorkerScope;

beforeAll(async () => {
  vi.stubGlobal('self', scope);
  await import('../web/sw.ts');
});

async function fire(type: string, event: object): Promise<void> {
  let work: Promise<unknown> | undefined;
  listeners.get(type)!({ ...event, waitUntil: (promise: Promise<unknown>) => (work = promise) });
  await work;
}

const click = () => fire('notificationclick', { notification: { close: () => {} } });

describe('서비스 워커', () => {
  it('알림 말고는 아무 사건도 듣지 않는다', () => {
    expect([...listeners.keys()].sort()).toEqual(['notificationclick', 'push']);
  });

  it('받은 글을 제목으로 보이고, 본문이 없으면 시험 알림이다', async () => {
    await fire('push', { data: { text: () => '로그인 요청' } });
    await fire('push', { data: null });
    expect(shown).toEqual(['로그인 요청', '시험 알림']);
  });

  it('알림을 누르면 열린 화면에 알리고, 없으면 새로 연다', async () => {
    await click();
    expect(opened).toEqual(['/']);
    const said: string[] = [];
    let focused = false;
    windows = [{ postMessage: (message) => said.push(message), focus: () => Promise.resolve((focused = true)) }];
    await click();
    expect([said, focused, opened.length]).toEqual([[OPEN_REQUEST], true, 1]);
  });
});
