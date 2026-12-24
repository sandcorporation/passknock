// 명세 「시험」의 거절. 실제로 페어링한 기기와 띄운 서버로, 거절된 뒤 사이트에 값이 들어가지 않는 데까지 본다.
// 서버의 403·401·409 만 보는 시험은 server/test 에, 서명·암호문 검사는 protocol/test 에 있다.
import { deviceCall, deviceIdOf, DeviceList, generateSigningKey, sealAnswer } from '@passknock/protocol';
import { deviceKeyOf } from './devices.ts';
import { expect, test, type Stack } from './fixtures.ts';
import { freshMark } from './leaks.ts';
import {
  answerPath,
  callAs,
  confirm,
  ended,
  enter,
  pendingBundle,
  postsTo,
  request,
  watchInputs,
} from './steps.ts';

const MINUTE = 60_000;

/** 확장의 서비스 워커만 만료 뒤의 시각을 보게 한다. 돌려주는 함수로 되돌린다. */
async function skipExtensionClock(stack: Stack, ms: number): Promise<() => Promise<void>> {
  const [worker] = stack.context.serviceWorkers();
  await worker!.evaluate((skip) => {
    const real = Date.now;
    Object.assign(globalThis, { pkRestoreClock: () => (Date.now = real) });
    Date.now = () => real() + skip;
  }, ms);
  return () => worker!.evaluate(() => (globalThis as unknown as { pkRestoreClock(): void }).pkRestoreClock());
}

/** 새 표식 값을 받는 `/a/` 요청. 휴대폰은 입력 화면까지 와 있다. */
async function opened(stack: Stack, path = '/a/') {
  const mark = freshMark();
  const { url, domain } = stack.address();
  stack.site.accounts.set(domain, mark);
  const target = new URL(path, url).href;
  const login = await request(stack, target);
  const phone = await confirm(stack);
  await expect(phone.getByLabel('아이디')).toBeVisible();
  return { mark, url: target, login, phone };
}

test('바뀐 문서: 휴대폰이 답하는 사이에 전용 탭을 다시 열면 새 문서에 넣지 않는다', async ({ stack }) => {
  const { mark, url, login, phone } = await opened(stack);
  // 주소와 칸이 같고 문서만 다르다.
  await login.dedicated.reload();
  const typed = await watchInputs(login.dedicated);

  await enter(phone, { username: mark.username, password: mark.password });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
});

test('틀린 서명: 오는 길에 답을 바꾸면 서버가, 서버가 바꿔 넘기면 확장이 거절한다', async ({ stack }) => {
  const { mark, url, login, phone } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const bundle = await pendingBundle(stack);
  let statuses: number[] = [];
  await phone.route('**/answer*', async (route) => {
    const answer = route.request().postDataJSON() as { signature: string };
    const other = answer.signature.startsWith('A') ? 'B' : 'A';
    const forged = JSON.stringify({ ...answer, signature: other + answer.signature.slice(1) });
    // 휴대폰의 호출 서명은 본문까지 덮어 그대로는 못 바꾼다.
    const inTransit = await route.fetch({ postData: forged });
    // 장악된 서버라면 호출 검사가 없는 것과 같다. 호출을 다시 서명해 확장까지 보낸다.
    const relayed = await callAs(stack.phone, stack.server.url, 'POST', answerPath(bundle), forged);
    statuses = [inTransit.status(), relayed.status];
    await route.fulfill({ status: relayed.status });
  });

  await enter(phone, { username: mark.username, password: mark.password });

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  expect(statuses).toEqual([401, 204]);
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
  await phone.unrouteAll({ behavior: 'ignoreErrors' });
});

test('미등록 기기: 화면의 묶음을 알아도 답을 받지 않는다', async ({ stack }) => {
  const { mark, url, login } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const bundle = await pendingBundle(stack);
  const pair = await generateSigningKey();
  const stranger = { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
  const values = { username: mark.username, password: mark.password };

  // 제 이름으로도, 등록된 휴대폰의 이름을 대고도.
  for (const deviceId of [stranger.deviceId, await deviceIdOf(stack.keys.phone.publicKey)]) {
    const signer = { deviceId, privateKey: stranger.privateKey };
    const call = deviceCall(stack.server.url, signer);
    const sealed = await sealAnswer(bundle, values, signer);
    expect((await call('POST', answerPath(bundle), JSON.stringify(sealed))).status).toBe(401);
  }

  // 요청은 그대로 열려 있었다.
  await expect(stack.mcp('cancel_login', { id: login.id })).resolves.toMatchObject({ reason: 'cancelled' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
});

test('만료된 답: 서버가 늦게 넘겨도 확장은 만료 뒤의 답을 넣지 않는다', async ({ stack }) => {
  const { mark, url, login, phone } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const restore = await skipExtensionClock(stack, 11 * MINUTE);
  try {
    await enter(phone, { username: mark.username, password: mark.password });
    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  } finally {
    await restore();
  }
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
});

test('두 번 온 답: 같은 답은 한 번만 받아 사이트에는 한 번 들어간다', async ({ stack }) => {
  const { mark, url, login, phone } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const bundle = await pendingBundle(stack);
  const sending = phone.waitForRequest('**/answer*');
  await enter(phone, { username: mark.username, password: mark.password });
  const first = await sending;
  expect((await first.response())!.status()).toBe(204);
  const again = () => callAs(phone, stack.server.url, 'POST', answerPath(bundle), first.postData()!);

  // 처리 중이면 409, 그새 끝났으면 404 다.
  expect([404, 409]).toContain((await again()).status);
  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'submitted' });
  expect((await again()).status).toBe(404);
  await login.closed;
  expect(typed).toContain(mark.password);
  expect(postsTo(stack, url)).toEqual(['/a/login']);
});

test('두 번 온 답: 앞 화면의 답을 다음 화면에 다시 보내면 확장이 거절한다', async ({ stack }) => {
  const { mark, url, login, phone } = await opened(stack, '/b/');
  const sending = phone.waitForRequest('**/answer*');
  await enter(phone, { username: mark.username });
  const first = await sending;
  await expect(phone.getByLabel('비밀번호')).toBeVisible();
  const typed = await watchInputs(login.dedicated);

  // 서버는 지금 화면의 답인지 암호문을 열어 알 수 없어 넘긴다.
  const next = await pendingBundle(stack);
  const replayed = await callAs(phone, stack.server.url, 'POST', answerPath(next), first.postData()!);
  expect(replayed.status).toBe(204);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual(['/b/id']);
});

test('설치 코드 재사용: 쓴 코드로는 등록되지 않아 요청을 보지도 답하지도 못한다', async ({ stack }) => {
  const { url, login } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const bundle = await pendingBundle(stack);
  // 같은 사용자의 로그인 세션을 가진 쪽이 첫 휴대폰이 쓴 코드를 안다.
  const attacker = await stack.newPhone();
  await attacker.goto(stack.server.url);
  await attacker.getByRole('button', { name: '로그인' }).click();
  await attacker.getByLabel('설치 코드').fill(stack.installCode);
  await attacker.getByRole('button', { name: '등록', exact: true }).click();
  await expect(attacker.getByText('설치 코드가 틀립니다')).toBeVisible();

  expect((await callAs(attacker, stack.server.url, 'GET', '/api/requests')).status).toBe(401);
  expect((await callAs(attacker, stack.server.url, 'POST', answerPath(bundle), '{}')).status).toBe(401);

  await expect(stack.mcp('cancel_login', { id: login.id })).resolves.toMatchObject({ reason: 'cancelled' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
  await attacker.context().close();
});

test('로그인 세션만으로 기기 추가: 휴대폰 API 도 승인도 받지 않아 사이트에 값이 없다', async ({ stack }) => {
  const { url, login } = await opened(stack);
  const typed = await watchInputs(login.dedicated);
  const bundle = await pendingBundle(stack);
  const attacker = await stack.newPhone();
  await attacker.goto(stack.server.url);
  await attacker.getByRole('button', { name: '로그인' }).click();
  await expect(attacker.getByLabel('설치 코드')).toBeVisible();

  // 세션 쿠키를 실은 그 화면의 호출
  const statuses = await attacker.evaluate(
    async (answer) => {
      const call = async (method: string, path: string) =>
        (await fetch(path, { method, ...(method === 'POST' && { body: '{}' }) })).status;
      return [
        await call('GET', '/api/requests'),
        await call('GET', '/api/devices'),
        await call('POST', '/api/tokens'),
        await call('POST', '/api/pairing/approve'),
        await call('POST', answer),
      ];
    },
    answerPath(bundle),
  );
  expect(statuses).toEqual([401, 401, 401, 401, 401]);
  expect((await callAs(attacker, stack.server.url, 'POST', answerPath(bundle), '{}')).status).toBe(401);

  const listed = await callAs(stack.phone, stack.server.url, 'GET', '/api/devices');
  const { devices } = DeviceList.parse(await listed.json());
  const ids = devices.map((device) => device.id);
  expect(ids).toContain(await deviceIdOf(stack.keys.phone.publicKey));
  expect(ids).not.toContain(await deviceIdOf((await deviceKeyOf(attacker)).publicKey));

  await expect(stack.mcp('cancel_login', { id: login.id })).resolves.toMatchObject({ reason: 'cancelled' });
  await login.closed;
  expect(typed).toEqual([]);
  expect(postsTo(stack, url)).toEqual([]);
  await attacker.context().close();
});
