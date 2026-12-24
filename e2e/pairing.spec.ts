import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { Page } from '@playwright/test';
import { deviceCall, deviceIdOf, generateSigningKey, PendingRequests, sealAnswer, signRequest } from '@passknock/protocol';
import { Database } from '@passknock/server/db';
import { matchAndApprove, openSettings, registerPhone, startPairing } from './devices.ts';
import { expect, test, type Stack } from './fixtures.ts';
import { MARK } from './site/server.ts';
import { shortenQuiet } from './steps.ts';

const NEW_CODE_COMMAND = fileURLToPath(new URL('../server/src/new-install-code.ts', import.meta.url));

/** 처음 보는 호스트를 확인하고 값을 보낸다. */
async function confirmAndFill(phone: Page): Promise<void> {
  await phone.getByRole('button', { name: '주소 확인' }).click();
  await phone.getByLabel('아이디').fill(MARK.username);
  await phone.getByLabel('비밀번호').fill(MARK.password);
  await phone.getByRole('button', { name: '로그인' }).click();
}

async function request(stack: Stack): Promise<string> {
  const requested = await stack.mcp('request_login', { url: stack.address().url });
  expect(requested.status).toBe('pending');
  return requested.id;
}

async function statusOf(stack: Stack, id: string): Promise<string> {
  return (await stack.mcp('wait_login', { id })).status;
}

test('둘째 휴대폰은 첫 휴대폰의 승인으로 등록해 답한다', async ({ freshStack: stack }) => {
  const second = await stack.newPhone();
  await second.goto(stack.server.url);
  await second.getByRole('button', { name: '다른 휴대폰에 연결' }).click();
  await stack.phone.goto(stack.server.url);
  await matchAndApprove(second, stack.phone);
  await expect(second.getByText('대기 중인 요청이 없습니다')).toBeVisible();

  const id = await request(stack);
  await confirmAndFill(second);
  await expect(statusOf(stack, id)).resolves.toBe('submitted');
});

test('페어링하는 중에 설정 창을 닫으면 거두고, 앞의 페어링은 남아 다시 페어링할 수 있다', async ({ stack }) => {
  const { context, extension, phone, server, keys } = stack;
  await phone.goto(server.url);
  const settings = await context.newPage();
  await openSettings(extension, settings);
  await startPairing(settings, server.url);
  const offered = phone.getByRole('button', { name: '번호 확인' });
  await expect(offered).toBeVisible();
  await settings.close();
  await expect(offered).toBeHidden();

  const reopened = await context.newPage();
  await openSettings(extension, reopened);
  await expect(reopened.getByText(`페어링됨: ${server.url}`)).toBeVisible();
  await reopened.getByRole('button', { name: '다시 페어링' }).click();

  // 페어링하는 동안 서비스 워커가 꺼져도 설정 화면이 끝까지 가고, 새로 깨어나 연결한다.
  const debug = await context.newCDPSession(reopened);
  await debug.send('ServiceWorker.enable');
  await debug.send('ServiceWorker.stopAllWorkers');
  const from = server.logs.length;
  await matchAndApprove(reopened, phone);
  await server.logged(`extension connected ${await deviceIdOf(keys.extension.publicKey)}`, from);
  await reopened.close();

  const id = await request(stack);
  await confirmAndFill(phone);
  await expect(statusOf(stack, id)).resolves.toBe('submitted');
});

test('서버가 요청의 서명 키를 바꾸면 휴대폰이 거절한다', async ({ stack }) => {
  const { phone, server } = stack;
  const intruder = await generateSigningKey();
  // 고정한 확장의 id 를 대고 다른 키로 다시 서명한다.
  await phone.route('**/api/requests*', async (route) => {
    const response = await route.fetch();
    const pending = PendingRequests.parse(await response.json());
    const requests = await Promise.all(
      pending.requests.map((r) => signRequest(r.bundle, { deviceId: r.signerId, privateKey: intruder.privateKey })),
    );
    await route.fulfill({ response, json: { ...pending, requests } });
  });
  await request(stack);
  await phone.goto(server.url);
  await expect(phone.getByText('요청의 서명을 확인할 수 없습니다')).toBeVisible();
  await expect(phone.getByRole('button', { name: '주소 확인' })).toHaveCount(0);
  await expect(phone.getByLabel('비밀번호')).toHaveCount(0);
  await phone.unrouteAll({ behavior: 'ignoreErrors' });
});

test('서버가 몰래 넣은 휴대폰의 답은 확장이 거절하고 알린다', async ({ freshStack: stack }) => {
  const { context, extension, server } = stack;
  const pair = await generateSigningKey();
  const intruder = { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
  // 장악된 서버는 DB 에 휴대폰을 마음대로 넣을 수 있다.
  const db = new Database(stack.databasePath);
  await db.addDevice('phone', intruder.publicKey, Date.now());
  db.close();
  const call = deviceCall(server.url, intruder);

  const id = await request(stack);
  const { requests } = PendingRequests.parse(await (await call('GET', '/api/requests?wait=1')).json());
  const { bundle } = requests[0]!;
  const sealed = await sealAnswer(bundle, { username: 'u', password: 'p' }, intruder);
  const path = `/api/requests/${id}/answer?screen=${bundle.ephemeralKey}`;
  const answered = await call('POST', path, JSON.stringify(sealed));
  expect(answered.status).toBe(204);

  await expect(statusOf(stack, id)).resolves.toBe('failed');
  const settings = await context.newPage();
  await openSettings(extension, settings);
  await expect(settings.getByRole('alert')).toHaveText('확인되지 않은 휴대폰의 답을 거절했습니다');
});

test('새 설치 코드로 등록한 휴대폰은 확장이 다시 페어링하기 전에는 믿지 않는다', async ({ freshStack: stack }) => {
  const { context, extension, server } = stack;
  const { stdout } = await promisify(execFile)(process.execPath, [NEW_CODE_COMMAND], {
    env: { PASSKNOCK_DB: stack.databasePath },
  });
  const replacement = await stack.newPhone();
  await registerPhone(replacement, server.url, /Install code: (\S+)/.exec(stdout)![1]!);
  // 확장의 판단 시간은 보지 않고, 사이트는 문서를 옮긴다.
  await shortenQuiet(stack);

  const id = await request(stack);
  await expect(replacement.getByText('요청의 서명을 확인할 수 없습니다')).toBeVisible();

  const settings = await context.newPage();
  await openSettings(extension, settings);
  await settings.getByRole('button', { name: '다시 페어링' }).click();
  await replacement.goto(server.url);
  await matchAndApprove(settings, replacement);
  // 페어링 칸이 닫히면 새 고정이 저장된 것이다.
  await expect(settings.locator('#pairing')).toBeHidden();

  // 다시 페어링한 뒤에는 새 휴대폰이 요청을 확인하고 답한다.
  await replacement.goto(server.url);
  await confirmAndFill(replacement);
  await expect(statusOf(stack, id)).resolves.toBe('submitted');
});

test('확장 설정 화면이 저장한 것을 읽기 전에 켠 「개발 설정」은 읽은 뒤에도 켜져 있다', async ({ stack }) => {
  const settings = await stack.context.newPage();
  // 느린 기계를 만든다: 읽기를 붙잡았다가, 저장한 것이 없다는 답을 준다.
  await settings.addInitScript(() => {
    const get = chrome.storage.local.get.bind(chrome.storage.local) as (keys: unknown) => Promise<object>;
    const held = new Promise<void>((release) => Object.assign(globalThis, { pkRelease: release }));
    Object.assign(chrome.storage.local, {
      get: async (keys: unknown) => (keys === 'developer' ? held.then(() => ({})) : get(keys)),
    });
  });
  await openSettings(stack.extension, settings);
  const developer = settings.getByLabel('개발 설정');
  await developer.check();

  await settings.evaluate(() => (globalThis as unknown as { pkRelease(): void }).pkRelease());

  // 상태 줄은 읽은 것을 화면에 넣은 뒤에 그린다.
  await expect(settings.getByText(`페어링됨: ${stack.server.url}`)).toBeVisible();
  await expect(developer).toBeChecked();
  await settings.close();
});
