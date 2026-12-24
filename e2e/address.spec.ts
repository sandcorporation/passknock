// 공개 주소를 바꿨다 되돌리기. 등록, 페어링, 저장값은 등록한 때의 주소에 묶인다.
import { deviceIdOf } from '@passknock/protocol';
import { addAuthenticator, expect, holdReconnect, test, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { confirm, ended, enter, request, requestAgain, shortenQuiet, tap } from './steps.ts';

async function changeAndRevert(stack: Stack): Promise<void> {
  const { server, extension, phone, keys } = stack;
  const id = await deviceIdOf(keys.extension.publicKey);
  const authenticator = await addAuthenticator(phone, true);
  const { url } = stack.address();
  // 문서를 옮기는 사이트이고 확장의 판단 시간은 보지 않아, 시험 끝까지 당겨 둔다.
  await shortenQuiet(stack);
  const first = await request(stack, url);
  await enter(await confirm(stack), { username: MARK.username, password: MARK.password });
  await expect(ended(stack, first.id)).resolves.toEqual({ id: first.id, status: 'submitted' });
  await expect(phone.getByRole('status')).toHaveText('제출');

  // 같은 서버에 그대로 닿지만 서명에 묶인 출처가 다르다.
  const moved = server.url.replace('localhost', '127.0.0.1');
  const reconnect = await holdReconnect(extension);
  let from = server.logs.length;
  await server.restart({ PASSKNOCK_PUBLIC_URL: moved });
  await server.logged(`previous: ${server.url}`, from);
  await server.logged(`new:      ${moved}`, from);
  await reconnect(true);
  await server.logged(`extension signature rejected ${id}`, from);

  from = server.logs.length;
  await server.restart({ PASSKNOCK_PUBLIC_URL: server.url });
  await reconnect();
  await server.logged(`extension connected ${id}`, from);
  expect(server.logs.slice(from).join('\n')).not.toContain('WARNING');

  authenticator.touches.length = 0;
  const second = await requestAgain(stack, url);
  await phone.goto(server.url);
  await tap(phone, '저장된 계정으로 로그인');
  await expect(ended(stack, second.id)).resolves.toEqual({ id: second.id, status: 'submitted' });
  expect(authenticator.touches).toEqual(['get']);
}

test('공개 주소를 바꿨다 되돌리면 다시 페어링하지 않고 연결되고, 휴대폰의 등록과 저장값도 남는다', async ({
  freshStack,
}) => {
  await changeAndRevert(freshStack);
});

test('지금 릴리스의 확장도 주소를 되돌리면 다시 페어링하지 않고 연결된다', async ({ releaseExtensionStack }) => {
  await changeAndRevert(releaseExtensionStack);
});
