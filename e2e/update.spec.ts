// 화면을 열어 둔 채 서버가 새 판이 된다. 새 판은 휴대폰이 받는 `app.js` 와 답을 바꿔 흉내 낸다.
import type { Page } from '@playwright/test';
import type { RequestBundle, SignedRequest } from '@passknock/protocol';
import { expect, test, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { confirm, ended, enter, request, shortenQuiet } from './steps.ts';

const CREDENTIALS = { username: MARK.username, password: MARK.password };

/** 묶은 `app.js` 가 품은 자기 판 */
const BUILD = /(BUILD\w* = ")[0-9a-f]{16}"/;

/**
 * `update()` 뒤로 휴대폰은 다른 판의 `app.js` 를 받고, 요청 묶음은 `rewrite` 를 거친다. `reopened` 는 다시 연 횟수다.
 * 화면을 열기 전에 부른다.
 */
async function updatingServer(phone: Page, rewrite: (bundle: RequestBundle, reopened: number) => void) {
  let updated = false;
  let reopened = 0;
  const answers: string[] = [];
  const count = (frame: unknown) => void (reopened += updated && frame === phone.mainFrame() ? 1 : 0);
  phone.on('framenavigated', count);
  await phone.route('**/app.js', async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    await route.fulfill({ response, body: updated ? body.replace(BUILD, `$1${'f'.repeat(16)}"`) : body });
  });
  await phone.route('**/api/requests**', async (route) => {
    if (route.request().method() !== 'GET') {
      answers.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
      return route.continue();
    }
    const response = await route.fetch();
    if (!updated || response.status() !== 200) return route.fulfill({ response });
    const json = (await response.json()) as { requests?: SignedRequest[]; next?: { request: SignedRequest } };
    for (const request of json.requests ?? []) rewrite(request.bundle, reopened);
    if (json.next) rewrite(json.next.request.bundle, reopened);
    await route.fulfill({ response, json });
  });
  return {
    answers,
    update: () => void (updated = true),
    reopened: () => reopened,
    async stop() {
      phone.off('framenavigated', count);
      await phone.unrouteAll({ behavior: 'ignoreErrors' });
    },
  };
}

/** 이 화면이 모르는 항목. 서명하는 글은 그대로라 새 판은 읽는다. */
const addField = (bundle: RequestBundle) => Object.assign(bundle, { newer: true });

/** 휴대폰 화면은 시험끼리 함께 써, 앞 시험이 다시 연 기록을 지운다. */
async function open(stack: Stack): Promise<Page> {
  await stack.phone.goto(stack.server.url);
  await stack.phone.evaluate(() => sessionStorage.clear());
  return stack.phone;
}

test('거절돼 다시 묻는 요청을 읽지 못하면 새 판으로 다시 열려 같은 요청을 잇는다', async ({ stack }) => {
  const web = await updatingServer(stack.phone, (bundle, reopened) => {
    if (reopened === 0 && bundle.retriesLeft !== undefined) addField(bundle);
  });
  await open(stack);
  const restore = await shortenQuiet(stack);
  const login = await request(stack, stack.address().url);
  const phone = await confirm(stack);
  web.update();

  await enter(phone, { ...CREDENTIALS, password: 'wrong' });

  await expect(phone.getByRole('alert')).toHaveText('사이트가 거절 · 남은 횟수 2');
  await enter(phone, CREDENTIALS);
  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await expect(phone.getByRole('status')).toHaveText('제출');
  expect(web.reopened()).toBe(1);
  await web.stop();
  await restore();
});

test('다시 열고도 읽지 못하면 오류를 보이고 되풀이하지 않는다', async ({ stack }) => {
  const web = await updatingServer(stack.phone, addField);
  const phone = await open(stack);
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
  web.update();

  await request(stack, stack.address().url);

  await expect(phone.getByRole('status').filter({ hasText: '서버에 연결할 수 없습니다' })).toBeVisible();
  expect(web.reopened()).toBe(1);
  await web.stop();
});

test('서명이 맞지 않는 묶음은 새 판으로 다시 열어도 받아들이지 않는다', async ({ stack }) => {
  const web = await updatingServer(stack.phone, (bundle) => void (bundle.documentId = 'tampered'));
  const phone = await open(stack);
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
  web.update();

  await request(stack, stack.address().url);

  await expect(phone.getByRole('status')).toHaveText('요청의 서명을 확인할 수 없습니다');
  expect(web.reopened()).toBe(1);
  await expect(phone.getByRole('button', { name: '로그인' })).toHaveCount(0);
  await expect(phone.getByRole('button', { name: '주소 확인' })).toHaveCount(0);
  expect(web.answers).toEqual([]);
  await web.stop();
});
