// 휴대폰의 저장값과 지문 승인. 휴대폰 화면에 가상 인증기를 붙여 끝까지 돌린다.
import type { Page } from '@playwright/test';
import { deviceIdOf } from '@passknock/protocol';
import { Database } from '../server/src/db.ts';
import { addAuthenticator, expect, test, type Stack } from './fixtures.ts';
import { MARK, startSite } from './site/server.ts';
import { callAs, confirm, ended, enter, postsTo, request, requestAgain, shortenQuiet } from './steps.ts';

const CREDENTIALS = { username: MARK.username, password: MARK.password };

/** 휴대폰에 저장된 것 그대로. 바이트는 latin1 글로 바꾼다. */
function storedOn(phone: Page) {
  return phone.evaluate(async () => {
    const names = (await indexedDB.databases()).map(({ name, version }) => `${name}@${version}`);
    if (!names.includes('passknock-saved@1')) return { names, rows: [], passkey: undefined };
    const database = await new Promise<IDBDatabase>((resolve) => {
      const open = indexedDB.open('passknock-saved');
      open.onsuccess = () => resolve(open.result);
    });
    const read = (store: string) =>
      new Promise<Record<string, unknown>[]>((resolve) => {
        const all = database.transaction(store).objectStore(store).getAll();
        all.onsuccess = () => resolve(all.result as Record<string, unknown>[]);
      });
    const text = (value: unknown) =>
      value instanceof ArrayBuffer || value instanceof Uint8Array
        ? String.fromCharCode(...new Uint8Array(value))
        : String(value);
    const rows = (await read('sites')).map((row) =>
      Object.fromEntries(Object.entries(row).map(([name, value]) => [name, text(value)])),
    );
    const [passkey] = (await read('passkey')).map((row) => Object.keys(row).join());
    database.close();
    return { names, rows, passkey };
  });
}

const savedOrigins = async (phone: Page) => (await storedOn(phone)).rows.map((row) => row.origin);

const useSaved = (phone: Page) => phone.getByRole('button', { name: '저장된 계정으로 로그인' }).click();

async function submitted(stack: Stack, id: string): Promise<void> {
  await expect(ended(stack, id)).resolves.toEqual({ id, status: 'submitted' });
  // 저장한 뒤에 끝 상태를 보인다.
  await expect(stack.phone.getByRole('status')).toHaveText('제출');
}

/** 직접 쳐서 로그인하고 저장한다. 처음 보는 호스트다. 문서를 옮기는 사이트의 준비 걸음이라 조용한 시간을 당긴다. */
async function save(stack: Stack, url: string): Promise<void> {
  const restore = await shortenQuiet(stack);
  const login = await request(stack, url);
  await enter(await confirm(stack), CREDENTIALS);
  await submitted(stack, login.id);
  await restore();
}

const SHAPES: { name: string; path: string; typed: Parameters<typeof enter>[1][]; after: Parameters<typeof enter>[1][] }[] = [
  { name: '한 화면', path: '/a/', typed: [CREDENTIALS], after: [] },
  {
    name: '아이디 먼저와 인증번호',
    path: '/b/',
    typed: [{ username: MARK.username }, { password: MARK.password }, { code: MARK.code }],
    after: [{ code: MARK.code }],
  },
  { name: 'SPA', path: '/c/', typed: [CREDENTIALS, { code: MARK.code }], after: [{ code: MARK.code }] },
  {
    name: '아이디 칸이 남는 비밀번호 화면',
    path: '/keep/',
    typed: [{ username: MARK.username }, CREDENTIALS],
    after: [],
  },
];

for (const { name, path, typed, after } of SHAPES) {
  test(`저장한 뒤 다음 요청은 승인 한 번으로 submitted 다: ${name}`, async ({ stack, authenticator }) => {
    const { url, host } = stack.address();
    const target = new URL(path, url).href;
    const restore = await shortenQuiet(stack);
    const first = await request(stack, target);
    const phone = await confirm(stack);
    for (const values of typed) await enter(phone, values);
    await submitted(stack, first.id);
    await first.closed;
    await restore();

    // 키도 원문도 디스크에 없고, 기기 키의 DB 는 그대로다.
    const found = await storedOn(phone);
    expect(found.names.sort()).toEqual(['passknock-saved@1', 'passknock@1']);
    expect(found.passkey).toBe('id');
    expect(found.rows.map((row) => Object.keys(row).sort())).toEqual([['ciphertext', 'formOrigin', 'iv', 'origin']]);
    expect(found.rows[0]!.origin).toContain(host);
    for (const value of Object.values(CREDENTIALS)) expect(JSON.stringify(found.rows)).not.toContain(value);

    authenticator.touches.length = 0;
    const second = await requestAgain(stack, target);
    await useSaved(phone);
    for (const values of after) await enter(phone, values);
    await submitted(stack, second.id);
    expect(authenticator.touches).toEqual(['get']);
    await second.closed;
  });
}

test('저장을 쓰는 화면의 칸은 암호 관리자가 알아보지 못하고 비밀번호는 가린다', async ({ stack, authenticator }) => {
  await request(stack, stack.address().url);
  const phone = await confirm(stack);

  await expect(phone.getByLabel('이 휴대폰에 저장')).toBeChecked();
  for (const label of ['아이디', '비밀번호']) {
    const input = phone.getByLabel(label);
    await expect(input).toHaveAttribute('autocomplete', 'off');
    await expect(input).toHaveAttribute('autocorrect', 'off');
    await expect(input).toHaveAttribute('spellcheck', 'false');
    await expect(input).not.toHaveAttribute('name');
    expect(await input.getAttribute('id')).not.toMatch(/user|pass|login/i);
  }
  const password = phone.getByLabel('비밀번호');
  await expect(password).toHaveAttribute('type', 'text');
  await expect(password).toHaveCSS('-webkit-text-security', 'disc');
  expect(authenticator.touches).toEqual([]);
});

test('저장을 못 쓰는 기기의 칸은 지금 그대로다', async ({ stack }) => {
  await request(stack, stack.address().url);
  const phone = await confirm(stack);

  for (const [label, name, type, autocomplete] of [
    ['아이디', 'username', 'text', 'username'],
    ['비밀번호', 'password', 'password', 'current-password'],
  ] as const) {
    const input = phone.getByLabel(label);
    await expect(input).toHaveAttribute('name', name);
    await expect(input).toHaveAttribute('id', name);
    await expect(input).toHaveAttribute('type', type);
    await expect(input).toHaveAttribute('autocomplete', autocomplete);
  }
  await expect(phone.getByRole('checkbox')).toHaveCount(0);
});

test.describe('PRF 없는 인증기', () => {
  test.use({ hasPrf: false });

  test('저장하지 않고, 판정 뒤로 저장 칸이 없고, 매번 입력으로 된다', async ({ stack, authenticator }) => {
    const { url } = stack.address();
    await save(stack, url);
    const { phone } = stack;
    expect(await savedOrigins(phone)).toEqual([]);
    expect(authenticator.touches).toEqual(['create']);

    const again = await requestAgain(stack, url);
    await expect(phone.getByLabel('비밀번호')).toHaveAttribute('type', 'password');
    await expect(phone.getByRole('checkbox')).toHaveCount(0);
    await enter(phone, CREDENTIALS);
    await submitted(stack, again.id);
    expect(authenticator.touches).toEqual(['create']);
  });
});

test('다른 호스트·포트·보내는 곳에는 저장값이 없고, 옮긴 암호문은 풀리지 않는다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  const saved = phone.getByRole('button', { name: '저장된 계정으로 로그인' });
  const elsewhere = await startSite();
  const otherPort = new URL('/a/', elsewhere.origin(new URL(url).hostname)).href;
  const otherHost = stack.address('other').url;

  for (const target of [new URL('/away/', url).href, otherPort]) {
    const login = await requestAgain(stack, target);
    if (target === otherPort) await phone.getByRole('button', { name: '주소 확인' }).click();
    await expect(phone.getByLabel('비밀번호')).toBeVisible();
    await expect(saved).toHaveCount(0);
    await phone.getByRole('button', { name: '닫기' }).click();
    await login.closed;
  }
  await elsewhere.close();

  // 저장된 줄의 암호문을 다른 호스트의 자리로 옮긴다.
  await phone.evaluate(
    (to) =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('passknock-saved');
        open.onsuccess = () => {
          const transaction = open.result.transaction('sites', 'readwrite');
          const sites = transaction.objectStore('sites');
          const all = sites.getAll();
          all.onsuccess = () => sites.put({ ...(all.result[0] as object), origin: to, formOrigin: to });
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
    new URL(otherHost).origin,
  );
  authenticator.touches.length = 0;
  const login = await requestAgain(stack, otherHost);
  await phone.getByRole('button', { name: '주소 확인' }).click();
  await useSaved(phone);

  await expect(phone.getByLabel('비밀번호')).toHaveValue('');
  expect(authenticator.touches).toEqual(['get']);
  expect(postsTo(stack, otherHost)).toEqual([]);
  await stack.mcp('cancel_login', { id: login.id });
});

test('A 를 승인한 뒤 저장값이 있는 출처 B 로 넘어가면 누르기 전에는 보내지 않는다', async ({ stack, authenticator }) => {
  const a = stack.address();
  const domain = `x-${new URL(a.url).hostname.split('.')[1]}.localhost`;
  const b = new URL('/a/', stack.site.origin(`id.${domain}`)).href;
  await save(stack, b);
  await save(stack, a.url);
  const { phone } = stack;
  authenticator.touches.length = 0;
  const restore = await shortenQuiet(stack);

  const login = await requestAgain(stack, new URL(`/hop/?to=${encodeURIComponent(new URL(b).origin)}`, a.url).href);
  await useSaved(phone);
  await phone.getByRole('button', { name: '주소 확인' }).click();
  const press = phone.getByRole('button', { name: '저장된 계정으로 로그인' });
  await expect(press).toBeVisible();
  const toB = () => postsTo(stack, b).filter((path) => path === '/hop/next');
  expect(toB()).toEqual([]);

  await press.click();
  await submitted(stack, login.id);
  expect(toB()).toEqual(['/hop/next']);
  expect(authenticator.touches).toEqual(['get']);
  await restore();
});

test('비밀번호만 묻는 화면에서 저장값이 거절되면 새 값이 submitted 된 뒤 저장값이 바뀐다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  const changed = { ...MARK, password: 'PKMARK-PASS-new' };
  stack.site.accounts.set(domain, changed);
  authenticator.touches.length = 0;
  const restore = await shortenQuiet(stack);

  const login = await requestAgain(stack, new URL('/pw/', url).href);
  await useSaved(phone);
  await expect(phone.getByRole('alert')).toHaveText('사이트가 거절 · 남은 횟수 2');
  await expect(phone.getByRole('button', { name: '저장된 계정으로 로그인' })).toHaveCount(0);
  await enter(phone, { password: changed.password });
  await submitted(stack, login.id);
  expect(authenticator.touches).toEqual(['get']);

  const again = await requestAgain(stack, url);
  await useSaved(phone);
  await submitted(stack, again.id);
  await restore();
});

test('저장값으로 시작해 세 번 틀리면 rejected 다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  stack.site.accounts.set(domain, { ...MARK, password: 'other' });
  authenticator.touches.length = 0;

  const login = await requestAgain(stack, url);
  await useSaved(phone);
  for (const left of [2, 1]) {
    await expect(phone.getByRole('alert')).toHaveText(`사이트가 거절 · 남은 횟수 ${left}`);
    await enter(phone, CREDENTIALS);
  }
  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'rejected' });
  await expect(phone.getByRole('status')).toHaveText('사이트가 거절');
});

test('승인할 때 지문을 취소하면 직접 입력으로 이어진다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  await authenticator.verify(false);

  const login = await requestAgain(stack, url);
  await useSaved(phone);
  await enter(phone, CREDENTIALS);
  await submitted(stack, login.id);
});

test('저장할 때 지문을 취소해도 로그인은 되고 저장하지 않는다', async ({ stack, authenticator }) => {
  await authenticator.verify(false);

  await save(stack, stack.address().url);

  expect(await savedOrigins(stack.phone)).toEqual([]);
});

/** 지문을 대고 비밀번호를 낸 뒤에 `submitted` 가 아닌 끝 */
for (const [status, how] of [
  ['denied', '거절'],
  ['expired', '만료'],
] as const) {
  test(`${how}로 끝난 요청의 값은 저장하지 않는다`, async ({ stack, authenticator }) => {
    const login = await request(stack, new URL('/b/', stack.address().url).href);
    const phone = await confirm(stack);
    await enter(phone, { username: MARK.username });
    await enter(phone, { password: MARK.password });
    await expect(phone.getByLabel('인증번호')).toBeVisible();

    if (status === 'denied') await phone.getByRole('button', { name: '거절' }).click();
    else stack.server.expireRequests();

    await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status });
    await expect(phone.getByRole('status')).toHaveText(status === 'denied' ? '거절했습니다' : '만료');
    expect(authenticator.touches).not.toEqual([]);
    expect(await savedOrigins(phone)).toEqual([]);
  });
}

test('failed 로 끝난 요청의 값은 저장하지 않는다', async ({ stack, authenticator }) => {
  const login = await request(stack, new URL('/trap/', stack.address().url).href);
  await enter(await confirm(stack), CREDENTIALS);

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'failed' });
  await expect(stack.phone.getByRole('status')).toHaveText('실패');
  expect(authenticator.touches).not.toEqual([]);
  expect(await savedOrigins(stack.phone)).toEqual([]);
});

test('rejected 로 끝난 요청의 값은 저장하지 않는다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  stack.site.accounts.set(domain, { ...MARK, password: 'other' });
  const login = await request(stack, url);
  const phone = await confirm(stack);
  await enter(phone, CREDENTIALS);
  for (const left of [2, 1]) {
    await expect(phone.getByRole('alert')).toHaveText(`사이트가 거절 · 남은 횟수 ${left}`);
    await enter(phone, CREDENTIALS);
  }

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'rejected' });
  await expect(phone.getByRole('status')).toHaveText('사이트가 거절');
  expect(authenticator.touches).not.toEqual([]);
  expect(await savedOrigins(phone)).toEqual([]);
});

/** 다음 지문 창의 결과를 돌려준 함수를 부를 때까지 붙든다. 그 함수는 늦은 결과가 화면에 닿을 때까지 기다린다. */
async function holdFingerprint(phone: Page, call: 'create' | 'get'): Promise<() => Promise<void>> {
  await phone.evaluate((name) => {
    const credentials = navigator.credentials;
    const real = credentials[name].bind(credentials) as (options: unknown) => Promise<unknown>;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let finished: Promise<unknown> = Promise.resolve();
    Object.assign(credentials, {
      [name]: (options: unknown) => {
        const result = real(options);
        finished = held.then(() => result);
        return finished;
      },
    });
    Object.assign(globalThis, {
      pkRelease: async () => {
        release();
        await finished;
        Reflect.deleteProperty(credentials, name);
      },
    });
  }, call);
  return () => phone.evaluate(() => (globalThis as unknown as { pkRelease(): Promise<void> }).pkRelease());
}

for (const [name, call] of [
  ['저장값을 쓰려던', 'get'],
  ['저장하려던', 'create'],
] as const) {
  test(`${name} 지문 창이 떠 있는 사이 끝나면 늦은 결과로 보내지도 저장하지도 않는다`, async ({ stack, authenticator }) => {
    const { url } = stack.address();
    const { phone } = stack;
    if (call === 'get') await save(stack, url);
    const before = await savedOrigins(phone).catch(() => []);
    const login = await requestAgain(stack, url);
    if (call === 'create') await confirm(stack);
    else await expect(phone.getByRole('button', { name: '직접 입력' })).toBeVisible();
    const release = await holdFingerprint(phone, call);
    let answers = 0;
    phone.on('request', (sent) => void (answers += sent.url().includes('/answer') ? 1 : 0));
    if (call === 'get') await useSaved(phone);
    else await enter(phone, CREDENTIALS);

    await stack.mcp('cancel_login', { id: login.id });
    await expect(phone.getByRole('status')).toHaveText('실패');
    await release();

    await expect(phone.getByRole('status')).toHaveText('실패');
    await expect(phone.getByLabel('비밀번호')).toHaveCount(0);
    expect(authenticator.touches).not.toEqual([]);
    expect(await savedOrigins(phone)).toEqual(before);
    expect(answers).toBe(0);
    phone.removeAllListeners('request');
  });
}

const openSettingsTab = (phone: Page) => phone.getByRole('button', { name: '설정' }).click();

test('설정에서 저장된 사이트를 하나 지우면 그 사이트만, 모두 지우면 패스키 정보까지 없어진다', async ({ stack, authenticator }) => {
  const { url, host } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  // 다른 곳으로 보내는 사이트의 저장값을 하나 더 둔다.
  await phone.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('passknock-saved');
        open.onsuccess = () => {
          const transaction = open.result.transaction('sites', 'readwrite');
          const sites = transaction.objectStore('sites');
          const all = sites.getAll();
          const moved = { origin: 'https://other.example.com:8443', formOrigin: 'https://collect.example.com' };
          all.onsuccess = () => sites.put({ ...(all.result[0] as object), ...moved });
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
  await openSettingsTab(phone);
  const rows = phone.getByRole('listitem');
  const other = rows.filter({ hasText: 'other.example.com:8443' });
  await expect(rows).toHaveCount(2);
  await expect(other).toContainText('보내는 곳: collect.example.com');

  await other.getByRole('button', { name: '지우기' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(host);
  expect(await savedOrigins(phone)).toEqual([new URL(url).origin]);

  // 마지막 사이트를 지워도 패스키 정보는 남아 「모두 지우기」가 보인다.
  await rows.getByRole('button', { name: '지우기' }).click();
  await expect(rows).toHaveText('저장된 사이트 없음');
  expect((await storedOn(phone)).passkey).toBe('id');
  const clear = phone.getByRole('button', { name: '모두 지우기' });
  await clear.click();
  await expect(clear).toBeHidden();
  expect(await storedOn(phone)).toMatchObject({ rows: [], passkey: undefined });
  expect(authenticator.touches).toEqual(['create']);
});

test.describe('PRF 판정', () => {
  test.use({ hasPrf: false });

  test('모두 지우면 판정도 없어져 저장 칸이 다시 보인다', async ({ stack, authenticator }) => {
    const { url } = stack.address();
    await save(stack, url);
    const { phone } = stack;
    await openSettingsTab(phone);
    await expect(phone.getByRole('listitem')).toHaveText('저장된 사이트 없음');
    expect((await storedOn(phone)).passkey).toBe('unsupported');

    const clear = phone.getByRole('button', { name: '모두 지우기' });
    await clear.click();
    await expect(clear).toBeHidden();
    await phone.getByRole('button', { name: '대기' }).click();
    await requestAgain(stack, url);

    await expect(phone.getByLabel('이 휴대폰에 저장')).toBeChecked();
    expect(authenticator.touches).toEqual(['create']);
  });
});

const NOTHING_SAVED = { rows: [], passkey: undefined };
const phoneId = (stack: Stack) => deviceIdOf(stack.keys.phone.publicKey);

/** 휴대폰이 자기를 폐기한다. 서버가 붙들고 있던 조회가 바로 401 로 풀린다. */
async function revoke(stack: Stack): Promise<void> {
  const path = `/api/devices/${await phoneId(stack)}`;
  expect((await callAs(stack.phone, stack.server.url, 'DELETE', path)).status).toBe(204);
}

test('대기 화면을 켜 둔 채 등록이 풀리면 저장값과 패스키 정보를 지운다', async ({ freshStack: stack }) => {
  const { phone } = stack;
  await addAuthenticator(phone, true);
  await save(stack, stack.address().url);
  expect((await storedOn(phone)).rows).toHaveLength(1);

  await revoke(stack);

  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  expect(await storedOn(phone)).toMatchObject(NOTHING_SAVED);
});

test('입력 화면을 켜 둔 채 등록이 풀리면 지우고, 그 뒤에 눌러도 다시 저장하지 않는다', async ({ freshStack: stack }) => {
  const { phone } = stack;
  const authenticator = await addAuthenticator(phone, true);
  const { url } = stack.address();
  await save(stack, url);
  await requestAgain(stack, url);
  const manual = phone.getByRole('button', { name: '직접 입력' });
  await expect(manual).toBeVisible();
  authenticator.touches.length = 0;

  await revoke(stack);
  await expect.poll(() => storedOn(phone)).toMatchObject(NOTHING_SAVED);
  await manual.click();
  await enter(phone, CREDENTIALS);

  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  expect(await storedOn(phone)).toMatchObject(NOTHING_SAVED);
  expect(authenticator.touches).toEqual([]);
});

test('등록이 풀린 뒤 다시 열면 저장값과 패스키 정보를 지운다', async ({ freshStack: stack }) => {
  const { phone } = stack;
  await addAuthenticator(phone, true);
  await save(stack, stack.address().url);
  await phone.goto('about:blank');

  const db = new Database(stack.databasePath);
  db.deleteDevice(await phoneId(stack));
  db.close();
  await phone.goto(stack.server.url);

  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  expect(await storedOn(phone)).toMatchObject(NOTHING_SAVED);
});

test('휴대폰 시계만 어긋난 401 에는 저장값이 남는다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  authenticator.touches.length = 0;

  // 붙들린 조회를 거두고 2분 빠른 시계로 다시 묻게 한다.
  await phone.evaluate(() => {
    const real = Date.now.bind(Date);
    Date.now = () => real() + 120_000;
    dispatchEvent(new Event('online'));
  });

  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  expect(await savedOrigins(phone)).toEqual([new URL(url).origin]);
  expect((await storedOn(phone)).passkey).toBe('id');
  await phone.reload();
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
});
