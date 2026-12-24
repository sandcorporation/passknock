// 휴대폰의 저장값과 지문 승인. 휴대폰 화면에 가상 인증기를 붙여 끝까지 돌린다.
import type { CDPSession, Page } from '@playwright/test';
import { expect, test as base, type Stack } from './fixtures.ts';
import { MARK, startSite } from './site/server.ts';
import { confirm, ended, enter, postsTo, request, shortenQuiet } from './steps.ts';

const CREDENTIALS = { username: MARK.username, password: MARK.password };

interface Authenticator {
  /** 지문을 댄 일. 패스키를 만든 것(`create`)과 읽은 것(`get`) */
  touches: string[];
  /** 거짓이면 지문 창이 취소된 것처럼 끝난다. */
  verify(ok: boolean): Promise<void>;
}

async function addAuthenticator(cdp: CDPSession, hasPrf: boolean): Promise<Authenticator & { remove(): Promise<void> }> {
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf,
    },
  });
  const touches: string[] = [];
  cdp.on('WebAuthn.credentialAdded', () => touches.push('create'));
  cdp.on('WebAuthn.credentialAsserted', () => touches.push('get'));
  return {
    touches,
    async verify(isUserVerified) {
      await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified });
    },
    async remove() {
      await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
      await cdp.detach();
    },
  };
}

/** 휴대폰 화면은 시험끼리 함께 써, 끝나면 인증기와 저장값을 치운다. */
const test = base.extend<{ hasPrf: boolean; authenticator: Authenticator }>({
  hasPrf: true,
  authenticator: async ({ stack, hasPrf }, use) => {
    const { phone } = stack;
    const added = await addAuthenticator(await phone.context().newCDPSession(phone), hasPrf);
    await use(added);
    await added.remove();
    await phone.evaluate(
      () =>
        new Promise((resolve) => {
          indexedDB.deleteDatabase('passknock-saved').onsuccess = resolve;
        }),
    );
  },
});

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

/** 앞의 로그인이 남긴 사이트 세션을 버리고 다시 요청한다. */
async function requestAgain(stack: Stack, url: string) {
  await stack.context.clearCookies();
  return request(stack, url);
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
    const first = await request(stack, target);
    const phone = await confirm(stack);
    for (const values of typed) await enter(phone, values);
    await submitted(stack, first.id);
    await first.closed;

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
});

test('비밀번호만 묻는 화면에서 저장값이 거절되면 새 값이 submitted 된 뒤 저장값이 바뀐다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  const changed = { ...MARK, password: 'PKMARK-PASS-new' };
  stack.site.accounts.set(domain, changed);
  authenticator.touches.length = 0;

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
