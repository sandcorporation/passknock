// 확장과 서버의 버전이 다를 때: 지금 릴리스와의 조합, 그리고 확장의 형식을 받지 않는 오래된 서버.
import { openSettings } from './devices.ts';
import { expect, test, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { confirm, ended, enter, postsTo, request } from './steps.ts';

async function signIn(stack: Stack): Promise<void> {
  const { url } = stack.address();
  const login = await request(stack, url);
  await confirm(stack);
  await enter(stack.phone, { username: MARK.username, password: MARK.password });
  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  await login.closed;
  expect(postsTo(stack, url)).toHaveLength(1);
}

test('새 확장이 지금 릴리스의 서버와 로그인을 끝낸다', async ({ releaseServerStack }) => {
  await signIn(releaseServerStack);
});

test('지금 릴리스의 확장이 새 서버와 로그인을 끝낸다', async ({ releaseExtensionStack }) => {
  await signIn(releaseExtensionStack);
});

test('오래된 서버는 설정 화면과 AI 상태로 알리고, 서버가 갱신되면 저절로 이어진다', async ({ outdatedStack }) => {
  const stack = outdatedStack;
  const settings = await stack.context.newPage();
  await openSettings(stack.extension, settings);
  await expect(settings.getByRole('alert')).toHaveText('서버를 갱신하세요');
  const pages = stack.context.pages().length;

  const requested = await stack.mcp('request_login', { url: stack.address().url });
  await expect(ended(stack, requested.id)).resolves.toEqual({
    id: requested.id,
    status: 'failed',
    reason: 'server_outdated',
  });
  expect(stack.context.pages()).toHaveLength(pages);

  await stack.restart({ E2E_SERVER_MAX_FORMAT: '' });

  await expect(settings.getByRole('alert')).toBeEmpty();
  await expect(settings.getByText(`페어링됨: ${stack.server.url}`)).toBeVisible();
  await settings.close();
  await signIn(stack);
});
