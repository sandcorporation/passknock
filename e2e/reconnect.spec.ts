// 휴대폰의 긴 조회가 끊긴 뒤. 화면을 새로 읽지 않고 이어진다.
import type { Page, Route } from '@playwright/test';
import { openSettings, startPairing } from './devices.ts';
import { expect, test } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { confirm, request } from './steps.ts';

const UNREACHABLE = '서버에 연결할 수 없습니다';

/** `matches` 인 첫 긴 조회를 붙든다. 그 조회를 끊으면 연결이 도중에 끊긴 것과 같다. */
async function holdPoll(phone: Page, matches: (url: URL) => boolean): Promise<{ held: Promise<Route> }> {
  let hold: (route: Route) => void = () => {};
  const held = new Promise<Route>((resolve) => (hold = resolve));
  // 휴대폰 화면은 시험끼리 함께 쓴다. 앞 시험이 남긴 문서가 먼저 조회하면 붙든 것은 곧 버려질 문서의 것이 된다.
  await phone.goto('about:blank');
  await phone.route(matches, (route) => hold(route), { times: 1 });
  return { held };
}

/** 망이 끊기며 붙든 조회도 실패한다. */
async function disconnect(phone: Page, held: Route): Promise<void> {
  await phone.context().setOffline(true);
  await held.abort('connectionfailed');
  await expect(phone.getByText(UNREACHABLE)).toBeVisible();
}

test.afterEach(async ({ stack }) => {
  await stack.phone.context().setOffline(false);
  await stack.phone.unrouteAll({ behavior: 'ignoreErrors' });
});

test('대기 화면의 조회가 끊겼다 이어지면 새 요청이 새로고침 없이 보인다', async ({ stack }) => {
  const { phone, server } = stack;
  const { held } = await holdPoll(phone, (url) => url.pathname === '/api/requests' && url.searchParams.has('wait'));
  await phone.goto(server.url);
  await disconnect(phone, await held);
  await request(stack, stack.address().url);

  await phone.context().setOffline(false);

  await expect(phone.getByRole('button', { name: '주소 확인' })).toBeVisible();
  await expect(phone.getByText(UNREACHABLE)).toBeHidden();
});

test('입력 화면의 조회가 끊겼다 이어지면 입력하던 값이 남고 끝 상태를 받는다', async ({ stack }) => {
  const { phone } = stack;
  const { held } = await holdPoll(phone, (url) => url.pathname.startsWith('/api/requests/') && url.searchParams.has('wait'));
  const login = await request(stack, stack.address().url);
  await confirm(stack);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  await disconnect(phone, await held);

  await phone.context().setOffline(false);

  await expect(phone.getByText(UNREACHABLE)).toBeHidden();
  await expect(phone.getByLabel('비밀번호')).toHaveValue(MARK.password);
  await stack.mcp('cancel_login', { id: login.id });
  await expect(phone.getByRole('status')).toHaveText('실패');
});

test('답을 보내다 끊기면 다시 보내지 않고, 이어지면 같은 요청을 다시 묻는다', async ({ stack }) => {
  const { phone } = stack;
  await request(stack, stack.address().url);
  await confirm(stack);
  await phone.getByLabel('아이디').fill(MARK.username);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  let sent = 0;
  await phone.route('**/answer?*', (route) => {
    sent++;
    return route.abort('connectionfailed');
  });

  await phone.getByRole('button', { name: '로그인' }).click();

  await expect(phone.getByText('보내지 못했습니다')).toBeVisible();
  await expect(phone.getByLabel('비밀번호')).toBeVisible();
  expect(sent).toBe(1);
});

test('페어링 조회가 끊겼다 화면이 다시 보이면 새 기기가 새로고침 없이 보인다', async ({ stack }) => {
  const { context, extension, phone, server } = stack;
  const { held } = await holdPoll(phone, (url) => url.pathname === '/api/pairing' && url.searchParams.has('after'));
  await phone.goto(server.url);
  await (await held).abort('connectionfailed');
  await expect(phone.getByText(UNREACHABLE)).toBeVisible();
  const settings = await context.newPage();
  await openSettings(extension, settings);
  await startPairing(settings, server.url);

  await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

  await expect(phone.getByRole('button', { name: '번호 확인' })).toBeVisible();
  await expect(phone.getByText(UNREACHABLE)).toBeHidden();
  // 승인하지 않아 앞의 페어링이 그대로 남는다.
  await phone.getByRole('button', { name: '거절' }).click();
  await expect(settings.getByText('휴대폰에서 거절했습니다')).toBeVisible();
  await settings.close();
});
