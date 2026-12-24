// OIDC 설정이 없는 서버: 설치 코드만으로 등록한다. 첫 휴대폰의 등록·페어링·토큰은 `soloStack` 이 화면으로 한다.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { devices } from '@playwright/test';
import { openSettings } from './devices.ts';
import { expect, test } from './fixtures.ts';
import { MARK } from './site/server.ts';

const NEW_CODE_COMMAND = fileURLToPath(new URL('../server/src/new-install-code.ts', import.meta.url));

test('설치 코드만으로 등록한 서버에서 요청이 submitted 까지 간다', async ({ soloStack: stack }) => {
  const { phone, server } = stack;
  const requested = await stack.mcp('request_login', { url: stack.address().url });
  expect(requested.status).toBe('pending');
  await phone.goto(server.url);
  await phone.getByRole('button', { name: '주소 확인' }).click();
  await phone.getByLabel('아이디').fill(MARK.username);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  await phone.getByRole('button', { name: '로그인' }).click();
  await expect(stack.mcp('wait_login', { id: requested.id })).resolves.toEqual({ id: requested.id, status: 'submitted' });
});

test('영어 브라우저에서도 등록한 서버의 요청이 submitted 까지 간다', async ({ englishStack: stack }) => {
  const { phone, server } = stack;
  const requested = await stack.mcp('request_login', { url: stack.address().url });
  expect(requested.status).toBe('pending');
  await phone.goto(server.url);
  await expect(phone.locator('html')).toHaveAttribute('lang', 'en');
  await phone.getByRole('button', { name: 'Confirm address' }).click();
  await phone.getByLabel('Username').fill(MARK.username);
  await phone.getByLabel('Password').fill(MARK.password);
  await phone.getByRole('button', { name: 'Log in' }).click();
  await expect(phone.getByRole('status').filter({ hasText: 'Submitted' })).toBeVisible();
  await expect(stack.mcp('wait_login', { id: requested.id })).resolves.toEqual({ id: requested.id, status: 'submitted' });
  await expect(phone.locator('body')).not.toContainText(/\p{Script=Hangul}/u);

  const settings = await stack.context.newPage();
  await openSettings(stack.extension, settings);
  await expect(settings.locator('html')).toHaveAttribute('lang', 'en');
  await expect(settings.getByText(`Paired: ${server.url}`)).toBeVisible();
  await expect(settings.locator('body')).not.toContainText(/\p{Script=Hangul}/u);
});

test('휴대폰이 있으면 「다른 휴대폰에 연결」만 보이고, 새로 낸 코드가 있어야 코드 칸이 나온다', async ({
  soloStack: stack,
}) => {
  const { server, databasePath } = stack;
  const added = await stack.newPhone(devices['iPhone 13']);
  await added.goto(server.url);
  await expect(added.getByRole('button', { name: '다른 휴대폰에 연결' })).toBeVisible();
  await expect(added.getByRole('button', { name: '로그인' })).toHaveCount(0);
  await expect(added.getByLabel('설치 코드')).toHaveCount(0);

  const { stdout } = await promisify(execFile)(process.execPath, [NEW_CODE_COMMAND], {
    env: { PASSKNOCK_DB: databasePath },
  });
  await added.reload();
  // 아이폰 Safari 에는 홈 화면 안내가 코드 칸보다 먼저 온다.
  await expect(added.locator('#app > *').first()).toHaveText('홈 화면에 추가한 뒤 그 앱에서 등록하세요');
  await added.getByLabel('설치 코드').fill(/Install code: (\S+)/.exec(stdout)![1]!);
  await added.getByRole('button', { name: '등록' }).click();
  await expect(added.getByText('대기 중인 요청이 없습니다')).toBeVisible();
});
