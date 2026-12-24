// 누른 뒤 다음 화면을 고르는 때. 통신과 시각은 가짜로 넣는다.
import { describe, expect, it } from 'vitest';
import type { PageView } from '../src/browser.ts';
import { FRESH_MS, QUIET_MS, settle, SETTLE_TIMEOUT_MS } from '../src/settle.ts';

const view = (documentId: string, fieldKinds: PageView['fieldKinds']): PageView => ({
  documentId,
  origin: 'https://login.example.com',
  formOrigin: 'https://login.example.com',
  fieldKinds,
  hasButton: true,
  screen: '',
});

/** 쌓인 알림이 다 돌 때까지 */
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function setup(shown = view('DOC-1', [])) {
  const page = { view: shown as PageView | undefined, busy: false, looked: 0, during: () => {} };
  const timers = new Set<{ ms: number; run: () => void }>();
  const settling = settle('DOC-1', {
    look: () => {
      page.looked++;
      page.during();
      return Promise.resolve(page.view);
    },
    busy: () => Promise.resolve(page.busy),
    after: (ms, run) => {
      const timer = { ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  });
  let result: PageView | undefined | 'waiting' = 'waiting';
  void settling.view.then((value) => (result = value));
  return {
    page,
    settling,
    waits: () => [...timers].map((t) => t.ms).sort((a, b) => a - b),
    async elapse(ms: number) {
      const timer = [...timers].find((t) => t.ms === ms)!;
      timers.delete(timer);
      timer.run();
      await flush();
    },
    async result() {
      await flush();
      return result;
    },
  };
}

describe('다음 화면', () => {
  it('조용해지면 그때의 모습이다', async () => {
    const run = setup();
    await expect(run.result()).resolves.toBe('waiting');
    await run.elapse(QUIET_MS);
    await expect(run.result()).resolves.toEqual(view('DOC-1', []));
    expect(run.waits()).toEqual([]);
  });

  it('통신이 남아 있으면 기다린다', async () => {
    const run = setup();
    run.page.busy = true;
    await run.elapse(QUIET_MS);
    await expect(run.result()).resolves.toBe('waiting');
    run.page.busy = false;
    await run.elapse(QUIET_MS);
    await expect(run.result()).resolves.toEqual(view('DOC-1', []));
  });

  it('움직임이 있으면 조용한 시간을 다시 센다', () => {
    const run = setup();
    run.settling.activity('moved');
    run.settling.activity('moved');
    expect(run.waits()).toEqual([QUIET_MS, SETTLE_TIMEOUT_MS]);
  });

  it('새 문서에 칸이 있으면 바로다', async () => {
    const run = setup();
    run.page.view = view('DOC-2', ['password']);
    run.settling.activity('loaded');
    await expect(run.result()).resolves.toEqual(view('DOC-2', ['password']));
  });

  it.each([view('DOC-2', []), view('DOC-1', ['password'])])(
    '로드가 끝나도 칸 없는 새 문서나 같은 문서면 조용해지기를 기다린다',
    async (shown) => {
      const run = setup(shown);
      run.settling.activity('loaded');
      await expect(run.result()).resolves.toBe('waiting');
    },
  );

  it('낸 것과 다른 칸이 나타나면 잠깐 뒤에 본다', async () => {
    const run = setup(view('DOC-1', ['code']));
    run.settling.activity('fresh');
    await run.elapse(FRESH_MS);
    await expect(run.result()).resolves.toEqual(view('DOC-1', ['code']));
  });

  it('살피는 사이에 움직였으면 그 모습을 버린다', async () => {
    const run = setup();
    run.page.during = () => run.settling.activity('moved');
    await run.elapse(QUIET_MS);
    await expect(run.result()).resolves.toBe('waiting');
    run.page.during = () => {};
    await run.elapse(QUIET_MS);
    await expect(run.result()).resolves.toEqual(view('DOC-1', []));
  });

  it('조용해지지 않는 페이지는 시한의 모습으로 끝낸다', async () => {
    const run = setup();
    run.page.busy = true;
    await run.elapse(SETTLE_TIMEOUT_MS);
    await expect(run.result()).resolves.toEqual(view('DOC-1', []));
  });

  it('탭이 닫히면 없다', async () => {
    const run = setup();
    run.settling.activity('closed');
    await expect(run.result()).resolves.toBeUndefined();
    expect(run.waits()).toEqual([]);
  });
});
