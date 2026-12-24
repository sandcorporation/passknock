// 열어 둔 화면이 서버보다 오래됐는지 휴대폰 안에서 가리고 다시 연다.
import { describe, expect, it } from 'vitest';
import { reopenIfOutdated, type OpenPage } from '../web/outdated.ts';

/** `served` 는 서버가 지금 내주는 `app.js` 다. */
function page(served: string | Error, build = 'old') {
  const stored = new Map<string, string>();
  const asked: [string, RequestInit | undefined][] = [];
  const state = { reloads: 0, served };
  const opened: OpenPage = {
    build,
    fetch(url, init) {
      asked.push([url, init]);
      if (state.served instanceof Error) return Promise.reject(state.served);
      return Promise.resolve(new Response(state.served, { status: state.served ? 200 : 502 }));
    },
    storage: {
      getItem: (name) => stored.get(name) ?? null,
      setItem: (name, value) => void stored.set(name, value),
    },
    reload: () => void state.reloads++,
  };
  return { opened, state, asked };
}

const code = (build: string) => `var BUILD = "${build}";`;

describe('새 판이면 다시 열기', () => {
  it('서버의 app.js 가 다른 판이면 다시 연다. 서버에 싣는 것은 없다', async () => {
    const my = page(code('new'));

    await expect(reopenIfOutdated(my.opened)).resolves.toBe(true);

    expect(my.state.reloads).toBe(1);
    expect(my.asked).toEqual([['/app.js', { cache: 'no-store' }]]);
  });

  it.each([
    ['같은 판이면', code('old')],
    ['서버가 답하지 않으면', new TypeError('network')],
    ['파일을 받지 못하면', ''],
  ])('%s 다시 열지 않는다', async (_, served) => {
    const my = page(served);

    await expect(reopenIfOutdated(my.opened)).resolves.toBe(false);

    expect(my.state.reloads).toBe(0);
  });

  it('다시 열었는데 같은 판이 뜨면 더 열지 않는다', async () => {
    const my = page(code('new'));
    await reopenIfOutdated(my.opened);

    // 앞의 프록시가 화면에는 옛 파일을 내준다.
    await expect(reopenIfOutdated(my.opened)).resolves.toBe(false);
    expect(my.state.reloads).toBe(1);
  });

  it('두 판을 번갈아 받아도 판마다 한 번만 연다', async () => {
    const my = page(code('new'));
    await reopenIfOutdated(my.opened);
    my.state.served = code('old');
    await reopenIfOutdated({ ...my.opened, build: 'new' });
    my.state.served = code('new');

    await expect(reopenIfOutdated(my.opened)).resolves.toBe(false);
    expect(my.state.reloads).toBe(2);
  });

  it('저장을 못 하는 화면도 다른 판이면 다시 연다', async () => {
    const my = page(code('new'));
    const blocked = () => {
      throw new DOMException('', 'SecurityError');
    };

    await expect(reopenIfOutdated({ ...my.opened, storage: { getItem: blocked, setItem: blocked } })).resolves.toBe(true);
    expect(my.state.reloads).toBe(1);
  });
});
