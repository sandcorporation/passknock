// 서비스 워커는 알림만 맡는다. 브라우저의 `self` 를 가짜로 두고 사건을 넣는다.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OPEN_REQUEST } from '../web/sw-message.ts';
import type { WorkerScope, WorkerWindow } from '../web/sw.ts';

const listeners = new Map<string, (event: unknown) => void>();
const shown: string[] = [];
const tags: string[] = [];
const opened: string[] = [];
let windows: WorkerWindow[] = [];

const scope = {
  addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  registration: {
    showNotification: (title: string, { tag }: { tag: string }) =>
      Promise.resolve(void (shown.push(title), tags.push(tag))),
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

  /** `language` 인 브라우저에 본문들을 차례로 보내고 보인 제목을 준다. 본문이 없으면 `null`. */
  async function pushed(language: string, ...bodies: (string | null)[]): Promise<string[]> {
    vi.stubGlobal('navigator', { language });
    shown.length = tags.length = 0;
    for (const body of bodies) await fire('push', { data: body === null ? null : { text: () => body } });
    return shown;
  }
  const bodies = ['로그인 요청', '새 휴대폰이 등록되었습니다', null, 'unknown body'];

  it('한국어 브라우저에는 받은 글 그대로, 본문이 없으면 시험 알림이다', async () => {
    expect(await pushed('ko-KR', ...bodies)).toEqual(['로그인 요청', '새 휴대폰이 등록되었습니다', '시험 알림', 'unknown body']);
  });

  it('그 밖의 브라우저에는 아는 본문을 영어로 바꾸고, 모르는 본문은 그대로다', async () => {
    expect(await pushed('en-US', ...bodies)).toEqual([
      'Login request',
      'A new phone was registered',
      'Test notification',
      'unknown body',
    ]);
  });

  it('새 휴대폰 알림은 로그인 요청에 덮이지 않는다', async () => {
    await pushed('ko', '새 휴대폰이 등록되었습니다', '로그인 요청');
    expect(new Set(tags).size).toBe(2);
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
