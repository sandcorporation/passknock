import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createToken, connectAgent, expect, test } from './fixtures.ts';

const NEW_CODE_COMMAND = fileURLToPath(new URL('../server/src/new-install-code.ts', import.meta.url));

test('화면에서 만든 토큰을 폐기하면 401 이고 전용 탭이 닫히며 기록이 남는다', async ({ stack }) => {
  const { context, phone, server, site } = stack;
  await phone.goto(server.url);
  const token = await createToken(phone, 'revoked-agent');
  const agent = await connectAgent(server.url, token);
  const opened = context.waitForEvent('page');
  await agent.callTool({ name: 'request_login', arguments: { url: `${site.origin}/a/?next=secret` } });
  const closed = (await opened).waitForEvent('close');
  await agent.close();

  await phone.getByRole('button', { name: '토큰' }).click();
  const listed = phone.getByRole('listitem').filter({ hasText: 'revoked-agent' });
  await listed.getByRole('button', { name: '폐기' }).click();
  await expect(listed).toHaveCount(0);
  await closed;
  const headers = { authorization: `Bearer ${token}` };
  expect((await fetch(new URL('/mcp', server.url), { method: 'POST', headers, body: '{}' })).status).toBe(401);

  await phone.getByRole('button', { name: '기록' }).click();
  const entry = phone.getByRole('listitem').filter({ hasText: 'revoked-agent · 실패' });
  await expect(entry).toContainText(new URL(site.origin).host);
  await expect(entry).not.toContainText('secret');
});

test('마지막 휴대폰은 한 번 확인하고 폐기하며 새 설치 코드로 다시 등록한다', async ({ stack }) => {
  const { phone, server, databasePath } = stack;
  await phone.goto(server.url);
  await phone.getByRole('button', { name: '기기' }).click();
  const self = phone.getByRole('listitem').filter({ hasText: '이 기기' });
  const revoke = self.getByRole('button', { name: '폐기' });

  let warning = '';
  phone.once('dialog', (dialog) => {
    warning = dialog.message();
    void dialog.dismiss();
  });
  await revoke.click();
  expect(warning).toContain('마지막 휴대폰');

  phone.once('dialog', (dialog) => void dialog.accept());
  await revoke.click();
  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  await expect(phone.getByRole('button', { name: '기기' })).toBeHidden();

  const { stdout } = await promisify(execFile)(process.execPath, [NEW_CODE_COMMAND], {
    env: { PASSKNOCK_DB: databasePath },
  });
  await phone.getByRole('button', { name: '로그인' }).click();
  await phone.getByLabel('설치 코드').fill(/설치 코드: (\S+)/.exec(stdout)![1]!);
  await phone.getByRole('button', { name: '등록' }).click();
  // 같은 키라 확장이 고정해 둔 것은 그대로다.
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
  await expect(phone.getByRole('button', { name: '기기' })).toBeVisible();
});
