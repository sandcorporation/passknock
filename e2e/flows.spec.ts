// 여러 화면 로그인, 거절과 지원 안 함, 바뀐 도메인, 넣지 않는 주소.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test, type LoginState, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { field, shortenQuiet } from './steps.ts';

/** 이 시험만 쓰는 호스트의 주소 */
const at = (stack: Stack, path: string) => new URL(path, stack.address().url).href;
/** 옮겨 간 옛 문서가 뒤로 가기 캐시에 남을 수 있는 화면의 주소 */
const keptAt = (stack: Stack, path: string) => new URL(path, stack.address('kept').url).href;

/** 로그인을 요청하고 확장이 연 전용 탭을 함께 준다. */
async function request(stack: Stack, url: string) {
  const opened = stack.context.waitForEvent('page');
  const requested = await stack.mcp('request_login', { url });
  expect(requested.status).toBe('pending');
  const dedicated = await opened;
  return { id: requested.id, dedicated, closed: dedicated.waitForEvent('close') };
}

/** 휴대폰에서 처음 보는 주소를 확인한다. */
async function confirm(stack: Stack): Promise<Page> {
  await stack.phone.goto(stack.server.url);
  await stack.phone.getByRole('button', { name: '주소 확인' }).click();
  return stack.phone;
}

async function enter(phone: Page, values: Record<string, string>): Promise<void> {
  for (const [label, value] of Object.entries(values)) await (await field(phone, label)).fill(value);
  await phone.getByRole('button', { name: '로그인' }).click();
}

const CREDENTIALS = { 아이디: MARK.username, 비밀번호: MARK.password };

/** 끝날 때까지. `needs_code` 를 받은 뒤에는 다음 변화를 기다린다. */
async function ended(stack: Stack, id: string): Promise<LoginState> {
  let state: LoginState;
  do state = await stack.mcp('wait_login', { id });
  while (state.status === 'pending' || state.status === 'needs_code');
  return state;
}

test('아이디 먼저, 비밀번호, 여섯 칸 인증번호를 휴대폰의 같은 화면에서 이어 넣는다', async ({ stack }) => {
  const url = at(stack, '/b/');
  const login = await request(stack, url);
  const phone = await confirm(stack);

  await enter(phone, { 아이디: MARK.username });
  await expect(stack.mcp('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'needs_code' });
  await enter(phone, { 비밀번호: MARK.password });
  await enter(phone, { 인증번호: MARK.code });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await expect(phone.getByRole('status')).toHaveText('제출');
  await login.closed;
  const aiTab = await stack.context.newPage();
  await aiTab.goto(url);
  await expect(aiTab.getByRole('heading')).toHaveText('로그인됨');
  await aiTab.close();

  const stored = await Promise.all(
    ['', '-wal'].map((suffix) => readFile(stack.databasePath + suffix, 'latin1').catch(() => '')),
  );
  const written = [...stored, ...stack.server.logs].join('\n');
  for (const secret of [MARK.username, MARK.password]) expect(written).not.toContain(secret);
});

test('SPA 는 같은 문서에서 한 칸 인증번호까지 이어 넣는다', async ({ stack }) => {
  const login = await request(stack, at(stack, '/c/'));
  const phone = await confirm(stack);

  await enter(phone, CREDENTIALS);
  await enter(phone, { 인증번호: MARK.code });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await login.closed;
});

const WRONG = { 아이디: MARK.username, 비밀번호: 'wrong' };

/** 거절당해 다시 묻는 화면이 올 때까지. 첫 화면으로 되돌리는 사이트는 아이디부터 다시 묻는다. */
async function refused(phone: Page, left: number): Promise<void> {
  await field(phone, '아이디');
  await expect(phone.getByRole('alert')).toHaveText(`사이트가 거절 · 남은 횟수 ${left}`);
}

/** 사이트의 모양마다 한 번의 시도로 휴대폰에서 넣는 것. `rest` 는 맞은 뒤에 더 묻는 것이다. */
type Screens = Record<string, string>[];
const SHAPES: { name: string; path: string; wrong: Screens; right: Screens; rest: Screens; stays?: boolean }[] = [
  { name: '한 화면', path: '/a/', wrong: [WRONG], right: [CREDENTIALS], rest: [] },
  {
    name: '아이디 먼저와 인증번호',
    path: '/b/',
    wrong: [{ 아이디: MARK.username }, { 비밀번호: 'wrong' }],
    right: [{ 아이디: MARK.username }, { 비밀번호: MARK.password }],
    rest: [{ 인증번호: MARK.code }],
  },
  { name: 'SPA', path: '/c/', wrong: [WRONG], right: [CREDENTIALS], rest: [{ 인증번호: MARK.code }], stays: true },
];

for (const { name, path, wrong, right, rest, stays } of SHAPES) {
  test(`틀린 뒤 다시 넣으면 같은 요청이 submitted 다: ${name}`, async ({ stack }) => {
    const login = await request(stack, at(stack, path));
    const phone = await confirm(stack);
    for (const values of wrong) await enter(phone, values);

    await refused(phone, 2);
    for (const values of [...right, ...rest]) await enter(phone, values);

    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
    await login.closed;
  });

  test(`세 번 틀리면 rejected 이고 탭을 닫는다: ${name}`, async ({ stack }) => {
    const login = await request(stack, at(stack, path));
    const phone = await confirm(stack);
    const restore = stays ? await shortenQuiet(stack) : undefined;
    for (const values of wrong) await enter(phone, values);
    for (const left of [2, 1]) {
      await refused(phone, left);
      for (const values of wrong) await enter(phone, values);
    }

    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'rejected' });
    await expect(phone.getByRole('status')).toHaveText('사이트가 거절');
    await login.closed;
    await restore?.();
  });
}

for (const [path, reason] of [
  ['/nobutton/', 'no_button'],
  ['/iframe/', 'iframe'],
  ['/captcha/', 'captcha'],
  ['/passkey/', 'passkey'],
] as const) {
  test(`${path} 는 unsupported/${reason} 이고 탭을 닫는다`, async ({ stack }) => {
    const login = await request(stack, at(stack, path));
    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'unsupported', reason });
    await login.closed;
  });
}

for (const [name, query, first] of [
  ['비밀번호를', '', CREDENTIALS],
  ['아이디만', 'only=1&', { 아이디: MARK.username }],
] as const) {
  test(`${name} 낸 뒤 다른 등록 도메인이 물으면 휴대폰에서 다시 확인하기 전에는 넣지 않는다`, async ({ stack }) => {
    const domain = `x-${randomUUID().slice(0, 8)}.localhost`;
    const other = stack.site.origin(`id.${domain}`);
    const login = await request(stack, at(stack, `/hop/?${query}to=${encodeURIComponent(other)}`));
    const phone = await confirm(stack);

    await enter(phone, first);

    await expect(phone.getByText('주소가 바뀜')).toBeVisible();
    await expect(phone.getByRole('heading')).toHaveText(domain);
    await expect(phone.getByLabel('비밀번호')).toHaveCount(0);
    await expect(login.dedicated.locator('input[type=password]')).toHaveValue('');
    expect(stack.site.posts.filter((visit) => visit.host === new URL(other).host)).toEqual([]);

    await phone.getByRole('button', { name: '주소 확인' }).click();
    await enter(phone, { 비밀번호: MARK.password });
    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
    await login.closed;
  });
}

test('비밀번호 칸이 글자 칸으로 바뀌면 아무것도 내지 않는다', async ({ stack }) => {
  const url = at(stack, '/trap/');
  const login = await request(stack, url);
  await enter(await confirm(stack), CREDENTIALS);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  await login.closed;
  expect(stack.site.posts.filter((visit) => visit.host === new URL(url).host)).toEqual([]);
});

test('http 와 IP 주소는 요청할 때도, 이동이 끝난 문서에서도 거절한다', async ({ stack }) => {
  for (const url of ['http://login.example.com/', 'https://127.0.0.1/']) {
    await expect(stack.mcp('request_login', { url })).resolves.toMatchObject({
      status: 'unsupported',
      reason: 'insecure_address',
    });
  }
  const moved = await request(stack, at(stack, '/toip/'));
  await expect(ended(stack, moved.id)).resolves.toMatchObject({ status: 'unsupported', reason: 'insecure_address' });
  await moved.closed;
});

/** 확장이 다음에 칸을 기다리기 시작하면 `/late/` 화면이 옮겨 간다. */
async function leaveWhileLooking(stack: Stack, url: string): Promise<void> {
  await stack.extension.evaluate((go) => {
    const original = chrome.scripting.executeScript;
    chrome.scripting.executeScript = ((injection: chrome.scripting.ScriptInjection<unknown[], unknown>) => {
      // 콜백 꼴이 아닌 쪽으로 부른다.
      const result = (original as (this: unknown, i: typeof injection) => unknown).call(chrome.scripting, injection);
      if (Number('args' in injection && injection.args?.[0]) > 0) {
        chrome.scripting.executeScript = original;
        void fetch(go, { mode: 'no-cors' });
      }
      return result;
    }) as typeof original;
  }, new URL('/late/go', url).href);
}

/** 칸을 기다리는 사이 옮겨 가는 화면에서 끝까지 로그인한다. */
async function loginAfterLeaving(stack: Stack, url: string): Promise<void> {
  await leaveWhileLooking(stack, url);
  const login = await request(stack, url);
  await enter(await confirm(stack), CREDENTIALS);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await login.closed;
}

test('칸을 기다리는 사이 스크립트로 로그인 문서에 옮겨 가면 그 문서에서 로그인한다', async ({ stack }) => {
  await loginAfterLeaving(stack, at(stack, '/late/'));
});

test('옮겨 가며 옛 문서가 뒤로 가기 캐시에 남아도 새 문서에서 로그인한다', async ({ cachingStack }) => {
  await loginAfterLeaving(cachingStack, keptAt(cachingStack, '/late/'));
});

test('칸을 기다리는 사이 옮겨 간 문서가 IP 주소면 거절한다', async ({ stack }) => {
  const url = at(stack, '/late/');
  const to = `http://127.0.0.1:${new URL(url).port}/a/`;
  await leaveWhileLooking(stack, url);
  const login = await request(stack, `${url}?to=${encodeURIComponent(to)}`);

  await expect(ended(stack, login.id)).resolves.toEqual({
    id: login.id,
    status: 'unsupported',
    reason: 'insecure_address',
  });
  await login.closed;
});

test('개발 설정을 끄면 localhost 를 받지 않는다', async ({ stack }) => {
  const developer = (on: boolean) =>
    stack.extension.evaluate((value) => chrome.storage.local.set({ developer: value }), on);
  await developer(false);
  try {
    const { id } = await stack.mcp('request_login', { url: stack.address().url });
    await expect(ended(stack, id)).resolves.toEqual({ id, status: 'unsupported', reason: 'insecure_address' });
  } finally {
    await developer(true);
  }
});

test('요청이 다른 곳에서 끝나면 휴대폰의 입력 화면이 닫히고 끝 상태를 보인다', async ({ stack }) => {
  const login = await request(stack, stack.address().url);
  const phone = await confirm(stack);
  await expect(phone.getByLabel('비밀번호')).toBeVisible();

  await stack.mcp('cancel_login', { id: login.id });

  await expect(phone.getByRole('status')).toHaveText('실패');
  await expect(phone.getByLabel('비밀번호')).toHaveCount(0);
  await login.closed;
});

for (const [name, path] of [
  ['입력하면 켜지는 단추', '/enable/'],
  ['나중에 aria-disabled 가 풀리는 단추', '/enable/later'],
  ['꺼진 단추 옆의 켜진 단추', '/enable/two'],
] as const) {
  test(`${name}를 눌러 로그인한다`, async ({ stack }) => {
    const url = at(stack, path);
    const login = await request(stack, url);
    await enter(await confirm(stack), CREDENTIALS);

    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
    await login.closed;
    expect(stack.site.posts.filter((visit) => visit.host === new URL(url).host)).toHaveLength(1);
  });
}

/** 전용 탭에 주입한 스크립트의 타이머가 바로 돌게 한다. 확장의 세계라 사이트의 타이머는 그대로다. */
async function skipTimers(stack: Stack, url: string): Promise<void> {
  await stack.extension.evaluate(async (address) => {
    const tab = (await chrome.tabs.query({})).find((found) => found.url === address);
    await chrome.scripting.executeScript({
      target: { tabId: tab!.id! },
      func: () => {
        const real = globalThis.setTimeout;
        globalThis.setTimeout = ((run: () => void) => real(run, 0)) as typeof setTimeout;
      },
    });
  }, url);
}

/** 꺼진 단추의 화면에 값을 넣으면 누르지 않고 `state` 로 끝난다. */
async function failsWithoutPressing(stack: Stack, url: string, state: { status: string; reason?: string }) {
  const login = await request(stack, url);
  const phone = await confirm(stack);
  // 끝내 켜지지 않는 단추는 한도가 지나야 끝난다. 한도를 당긴다.
  if (state.reason) await skipTimers(stack, url);
  await enter(phone, CREDENTIALS);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, ...state });
  await login.closed;
  expect(stack.site.posts.filter((visit) => visit.host.endsWith(new URL(url).host))).toEqual([]);
}

for (const [name, path, state] of [
  ['끝내 켜지지 않으면', '/stuck/', { status: 'failed', reason: 'button_disabled' }],
  ['켜지며 폼이 다른 출처로 바뀌면', '/swap/', { status: 'failed' }],
  ['켜지기 전에 문서가 넘어가면', '/leave/', { status: 'failed' }],
] as const) {
  test(`꺼진 단추가 ${name} 누르지 않고 실패한다`, async ({ stack }) => {
    await failsWithoutPressing(stack, at(stack, path), state);
  });
}

/**
 * 확장이 다음에 값을 넣는 호출의 답을 버린다. 옛 문서가 뒤로 가기 캐시에 남으면 크롬은 답도 거절도 주지 않는데,
 * 캐시에서 곧 내쫓기면 거절해서 이 순서가 늘 나지는 않는다.
 */
async function loseFillReply(stack: Stack): Promise<void> {
  await stack.extension.evaluate(() => {
    const original = chrome.scripting.executeScript;
    chrome.scripting.executeScript = ((injection: chrome.scripting.ScriptInjection<unknown[], unknown>) => {
      const result = (original as (this: unknown, i: typeof injection) => Promise<unknown>).call(chrome.scripting, injection);
      if (typeof ('args' in injection && injection.args?.[0]) !== 'object') return result;
      chrome.scripting.executeScript = original;
      result.catch(() => {});
      return new Promise(() => {});
    }) as typeof original;
  });
}

test('켜지기 전에 넘어간 옛 문서가 뒤로 가기 캐시에 남아 답이 없어도 누르지 않고 실패한다', async ({ cachingStack }) => {
  await loseFillReply(cachingStack);
  await failsWithoutPressing(cachingStack, keptAt(cachingStack, '/leave/'), { status: 'failed' });
});

test('옮겨 간 문서가 뒤로 가기 캐시에 남는 여러 화면 로그인을 끝까지 간다', async ({ cachingStack }) => {
  const login = await request(cachingStack, keptAt(cachingStack, '/b/'));
  const phone = await confirm(cachingStack);

  await enter(phone, { 아이디: MARK.username });
  await expect(cachingStack.mcp('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'needs_code' });
  await enter(phone, { 비밀번호: MARK.password });
  await enter(phone, { 인증번호: MARK.code });

  await expect(ended(cachingStack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await login.closed;
});

test('로그인한 뒤의 화면에 이메일 칸만 있으면 submitted 다', async ({ stack }) => {
  const login = await request(stack, at(stack, '/news/'));
  const phone = await confirm(stack);
  await enter(phone, CREDENTIALS);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await expect(phone.getByRole('status')).toHaveText('제출');
  await login.closed;
});
