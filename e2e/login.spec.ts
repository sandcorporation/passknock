import { readFile } from 'node:fs/promises';
import { expect, test } from './fixtures.ts';
import { MARK } from './site/server.ts';

test('request_login 에서 휴대폰 입력을 거쳐 AI 탭이 로그인된다', async ({ stack }) => {
  const { context, phone, server, site, keys } = stack;
  const address = `${site.origin}/a/`;
  // 브라우저는 워커가 함께 쓴다. 앞 시험의 로그인을 지운다.
  await context.clearCookies();
  const aiTab = await context.newPage();
  await aiTab.goto(address);
  await expect(aiTab.getByRole('heading')).toHaveText('로그인');

  const opened = context.waitForEvent('page');
  const requested = await stack.mcp('request_login', { url: address });
  expect(requested.status).toBe('pending');
  const dedicated = await opened;
  const closed = dedicated.waitForEvent('close');

  await phone.goto(server.url);
  await expect(phone.getByRole('heading')).toHaveText(site.origin);
  await phone.getByLabel('아이디').fill(MARK.username);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  const answering = phone.waitForRequest((request) => request.url().endsWith('/answer'));
  await phone.getByRole('button', { name: '로그인' }).click();
  const { ciphertext } = (await answering).postDataJSON() as { ciphertext: string };

  await expect(stack.mcp('wait_login', { id: requested.id })).resolves.toEqual({
    id: requested.id,
    status: 'submitted',
  });
  await closed;

  await aiTab.reload();
  await expect(aiTab.getByRole('heading')).toHaveText('로그인됨');

  await phone.getByRole('button', { name: '기록' }).click();
  const entry = phone.getByRole('listitem').filter({ hasText: 'e2e-agent · 제출' }).first();
  await expect(entry).toContainText(new URL(site.origin).host);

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
});
