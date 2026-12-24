import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { expect, test, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';

/** 로그인을 요청하고 확장이 연 전용 탭을 함께 준다. */
async function request(stack: Stack, url: string) {
  const opened = stack.context.waitForEvent('page');
  const requested = await stack.mcp('request_login', { url });
  expect(requested.status).toBe('pending');
  const dedicated = await opened;
  return { id: requested.id, closed: dedicated.waitForEvent('close') };
}

async function fill(phone: Page): Promise<void> {
  await phone.getByLabel('아이디').fill(MARK.username);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  await phone.getByRole('button', { name: '로그인' }).click();
}

test('request_login 에서 휴대폰 입력을 거쳐 AI 탭이 로그인되고, 확인한 호스트는 다시 묻지 않는다', async ({ stack }) => {
  const { context, phone, server, keys } = stack;
  const { url, host, domain } = stack.address();
  const aiTab = await context.newPage();
  await aiTab.goto(url);
  await expect(aiTab.getByRole('heading')).toHaveText('로그인');

  const first = await request(stack, url);
  await phone.goto(server.url);
  // 처음 보는 호스트는 주소를 확인해야 입력칸이 열린다.
  await expect(phone.getByRole('heading')).toHaveText(domain);
  await expect(phone.getByText(host, { exact: true })).toBeVisible();
  await expect(phone.getByLabel('비밀번호')).toHaveCount(0);
  await phone.getByRole('button', { name: '주소 확인' }).click();

  const answering = phone.waitForRequest((sent) => new URL(sent.url()).pathname.endsWith('/answer'));
  await fill(phone);
  const { ciphertext } = (await answering).postDataJSON() as { ciphertext: string };

  await expect(stack.mcp('wait_login', { id: first.id })).resolves.toEqual({ id: first.id, status: 'submitted' });
  await first.closed;
  await aiTab.reload();
  await expect(aiTab.getByRole('heading')).toHaveText('로그인됨');

  // 서명 키는 확장에서도 휴대폰에서도 꺼낼 수 없다.
  expect([keys.extension.extractable, keys.phone.extractable]).toEqual([false, false]);

  // 값도 암호문도 DB 파일과 서버 로그에 남지 않는다.
  const stored = await Promise.all(
    ['', '-wal'].map((suffix) => readFile(stack.databasePath + suffix, 'latin1').catch(() => '')),
  );
  const written = [...stored, ...server.logs].join('\n');
  for (const secret of [MARK.username, MARK.password, ciphertext, stack.token]) expect(written).not.toContain(secret);
  // 설치 코드는 서버가 시작할 때 낸 로그 줄에만 있고 DB 에는 없다.
  expect(stored.join()).not.toContain(stack.installCode);

  await context.clearCookies();
  const second = await request(stack, url);
  await expect(phone.getByLabel('비밀번호')).toBeVisible();
  await phone.getByRole('button', { name: '닫기' }).click();
  await expect(stack.mcp('wait_login', { id: second.id })).resolves.toEqual({
    id: second.id,
    status: 'denied',
    reason: 'closed',
  });
  await second.closed;
  await aiTab.close();

  await phone.getByRole('button', { name: '기록' }).click();
  await expect(phone.getByRole('listitem').filter({ hasText: host }).filter({ hasText: 'e2e-agent · 제출' })).toHaveCount(1);
});

test('국제화 도메인은 punycode 로 보이고, 거절하면 전용 탭이 닫히고 그 호스트를 다시 묻지 않는다', async ({ stack }) => {
  const { phone, server } = stack;
  const { url } = stack.address('bücher');
  const login = await request(stack, url);

  await phone.goto(server.url);
  await expect(phone.getByText(/^xn--bcher-kva\./)).toBeVisible();
  await phone.getByRole('button', { name: '거절' }).click();
  await expect(phone.getByRole('status')).toHaveText('거절했습니다');

  await expect(stack.mcp('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'denied' });
  await login.closed;
  await expect(stack.mcp('request_login', { url })).resolves.toMatchObject({ status: 'denied', reason: 'cooldown' });
});

test('cancel_login 은 전용 탭을 닫는다', async ({ stack }) => {
  const login = await request(stack, stack.address().url);
  await expect(stack.mcp('cancel_login', { id: login.id })).resolves.toEqual({
    id: login.id,
    status: 'failed',
    reason: 'cancelled',
  });
  await login.closed;
});

test('서버를 다시 띄우면 확장이 스스로 붙어 남은 탭을 닫고 다음 요청을 처리한다', async ({ stack }) => {
  const { phone, server } = stack;
  const before = await request(stack, stack.address().url);
  await stack.restart();
  await before.closed;

  const next = await request(stack, stack.address('again').url);
  await phone.goto(server.url);
  await phone.getByRole('button', { name: '주소 확인' }).click();
  await fill(phone);
  await expect(stack.mcp('wait_login', { id: next.id })).resolves.toEqual({ id: next.id, status: 'submitted' });
  await next.closed;
});

test('서비스 워커가 꺼지면 남은 전용 탭을 닫고 failed 다', async ({ stack }) => {
  const { context, phone } = stack;
  const login = await request(stack, stack.address().url);
  await phone.goto(stack.server.url);
  await expect(phone.getByRole('button', { name: '주소 확인' })).toBeVisible();

  const [worker] = context.serviceWorkers();
  const extension = `chrome-extension://${new URL(worker!.url()).host}`;
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
  // 알람은 30초 뒤라, 보관소를 바꿔 서비스 워커를 깨운다.
  await page.goto(`${extension}/manifest.json`);
  await page.evaluate(() => chrome.storage.local.set({ woke: Date.now() }));

  await login.closed;
  await expect(stack.mcp('wait_login', { id: login.id })).resolves.toEqual({ id: login.id, status: 'failed' });
  await page.close();
});
