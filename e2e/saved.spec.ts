// 휴대폰의 저장값과 지문 승인. 휴대폰 화면에 가상 인증기를 붙여 끝까지 돌린다.
import type { Page } from '@playwright/test';
import { deviceIdOf } from '@passknock/protocol';
import { Database } from '../server/src/db.ts';
import { addAuthenticator, expect, test, type Stack } from './fixtures.ts';
import { MARK, startSite } from './site/server.ts';
import { callAs, confirm, drawn, ended, enter, field, postsTo, request, requestAgain, shortenQuiet, tap } from './steps.ts';

const CREDENTIALS = { username: MARK.username, password: MARK.password };

/** 휴대폰에 저장된 것 그대로. 바이트는 latin1 글로 바꾼다. */
function storedOn(phone: Page) {
  return phone.evaluate(async () => {
    const names = (await indexedDB.databases()).map(({ name, version }) => `${name}@${version}`);
    if (!names.includes('passknock-saved@2')) return { names, rows: [], passkey: undefined };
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

interface Attached {
  label: string | undefined;
  tag: string;
  /** 이 칸에 `type` 을 넣은 값 모두 */
  types: string[];
  /** 문서에 붙는 순간의 글자 가림 */
  masking: string;
}

/**
 * 페이지의 스크립트보다 먼저 `type` 속성과 `setAttribute` 를 지켜본다. 돌려준 함수는 그 칸에 지금까지 일어난 일을 준다.
 * `canMask` 가 거짓이면 글자 가림 CSS 를 모르는 브라우저다.
 */
async function watchFields(phone: Page, canMask = true) {
  const script = await phone.addInitScript((masks) => {
    if (!masks) {
      const supports = CSS.supports.bind(CSS) as (...query: string[]) => boolean;
      CSS.supports = (...query: string[]) => !query[0]!.includes('text-security') && supports(...query);
    }
    const typesOf = new WeakMap<Element, string[]>();
    const record = (input: Element, value: string) => {
      const types = typesOf.get(input) ?? [];
      types.push(value);
      typesOf.set(input, types);
    };
    const type = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'type')!;
    Object.defineProperty(HTMLInputElement.prototype, 'type', {
      ...type,
      set(this: HTMLInputElement, value: string) {
        record(this, value);
        type.set!.call(this, value);
      },
    });
    const setAttribute = Reflect.get(Element.prototype, 'setAttribute');
    Element.prototype.setAttribute = function (name, value) {
      if (name.toLowerCase() === 'type') record(this, value);
      setAttribute.call(this, name, value);
    };
    const attached: Attached[] = [];
    const replaceChildren = Reflect.get(Element.prototype, 'replaceChildren');
    Element.prototype.replaceChildren = function (...nodes) {
      for (const node of nodes) {
        if (!(node instanceof HTMLElement)) continue;
        for (const input of node.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
          attached.push({
            label: node.querySelector(`label[for="${input.id}"]`)?.textContent ?? undefined,
            tag: input.tagName,
            types: typesOf.get(input) ?? [],
            masking: input.style.getPropertyValue('-webkit-text-security'),
          });
        }
      }
      replaceChildren.apply(this, nodes);
    };
    Object.assign(globalThis, { pkAttached: attached });
  }, canMask);
  return {
    /** 휴대폰 화면은 시험끼리 함께 쓴다. */
    stop: () => script.dispose(),
    async of(label: string): Promise<Attached[]> {
      const attached = await phone.evaluate(() => (globalThis as unknown as { pkAttached: Attached[] }).pkAttached);
      return attached.filter((input) => input.label === label);
    },
  };
}

const NOT_SAVED = '제출 · 이 휴대폰에는 저장되지 않음';

const useSaved = (phone: Page) => tap(phone, '저장된 계정으로 로그인');

/** AI 는 상태만 받는다. 저장 여부는 휴대폰의 끝 글에만 있다. */
async function submitted(stack: Stack, id: string, shown = '제출'): Promise<void> {
  await expect(ended(stack, id)).resolves.toEqual({ id, status: 'submitted' });
  // 저장한 뒤에 끝 상태를 보인다.
  await expect(stack.phone.getByRole('status')).toHaveText(shown);
}

/** 아이디·비밀번호를 받는 `<input>` */
const credentialInputs = (phone: Page) => phone.locator('#app form input:not([type=checkbox])');

/** 직접 쳐서 로그인하고 저장한다. 처음 보는 호스트다. 문서를 옮기는 사이트의 준비 걸음이라 조용한 시간을 당긴다. */
async function save(stack: Stack, url: string, shown?: string): Promise<void> {
  const restore = await shortenQuiet(stack);
  const login = await request(stack, url);
  await enter(await confirm(stack), CREDENTIALS);
  await submitted(stack, login.id, shown);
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

    // 처음 저장하는 휴대폰은 패스키를 만들 때 한 번만 지문을 묻는다.
    expect(authenticator.touches).toEqual(['create']);
    // 원문은 디스크에 없고, 기기 키의 DB 는 그대로다.
    const found = await storedOn(phone);
    expect(found.names.sort()).toEqual(['passknock-saved@2', 'passknock@1']);
    expect(found.passkey).toBe('id,keys');
    expect(found.rows.map((row) => Object.keys(row).sort())).toEqual([
      ['ciphertext', 'ephemeralKey', 'formOrigin', 'iv', 'origin'],
    ]);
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
  const fields = await watchFields(stack.phone);
  await request(stack, stack.address().url);
  const phone = await confirm(stack);

  await expect(phone.getByLabel('이 휴대폰에 저장')).toBeChecked();
  for (const label of ['아이디', '비밀번호']) {
    const input = phone.getByLabel(label);
    await expect(input).toHaveAttribute('autocomplete', 'off');
    await expect(input).toHaveAttribute('autocorrect', 'off');
    await expect(input).toHaveAttribute('spellcheck', 'false');
    await expect(input).toHaveAttribute('autocapitalize', 'none');
    await expect(input).not.toHaveAttribute('name');
    expect(await input.getAttribute('id')).not.toMatch(/user|pass|login/i);
  }
  const password = phone.getByLabel('비밀번호');
  await expect(password).toHaveCSS('-webkit-text-security', 'disc');
  // `<input>` 이 아니고, 붙을 때 이미 가려져 있다.
  await expect(credentialInputs(phone)).toHaveCount(0);
  expect(await fields.of('비밀번호')).toEqual([{ label: '비밀번호', tag: 'TEXTAREA', types: [], masking: 'disc' }]);
  // 긴 값도 한 줄이고 칸이 늘어나지 않는다.
  for (const label of ['아이디', '비밀번호']) {
    const input = phone.getByLabel(label);
    const empty = await input.boundingBox();
    await input.fill('긴 값 '.repeat(100));
    expect(await input.boundingBox()).toEqual(empty);
    expect(empty!.height).toBe(48);
  }
  expect(authenticator.touches).toEqual([]);
  await fields.stop();
});

test('글자 가림을 모르는 브라우저의 비밀번호 칸은 type=password 를 그대로 쓴다', async ({ stack, authenticator }) => {
  const fields = await watchFields(stack.phone, false);
  await request(stack, stack.address().url);
  const phone = await confirm(stack);

  await expect(phone.getByLabel('이 휴대폰에 저장')).toBeChecked();
  const password = phone.getByLabel('비밀번호');
  await expect(password).toHaveAttribute('type', 'password');
  await expect(password).toHaveAttribute('autocomplete', 'off');
  await expect(password).not.toHaveAttribute('name');
  expect(await fields.of('비밀번호')).toEqual([{ label: '비밀번호', tag: 'INPUT', types: ['password'], masking: '' }]);
  // 아이디 칸도 바꾸지 않는다.
  expect(await fields.of('아이디')).toEqual([{ label: '아이디', tag: 'INPUT', types: ['text'], masking: '' }]);
  expect(authenticator.touches).toEqual([]);
  await fields.stop();
});

test('저장을 못 쓰는 기기의 칸은 지금 그대로다', async ({ stack }) => {
  const fields = await watchFields(stack.phone);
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
  expect(await fields.of('비밀번호')).toEqual([{ label: '비밀번호', tag: 'INPUT', types: ['password'], masking: '' }]);
  await expect(phone.getByRole('checkbox')).toHaveCount(0);
  await fields.stop();
});

test('아이디만, 비밀번호만 묻는 화면에도 input 이 없고, 인증번호 칸은 input 그대로다', async ({ stack, authenticator }) => {
  const restore = await shortenQuiet(stack);
  await request(stack, new URL('/b/', stack.address().url).href);
  const phone = await confirm(stack);

  for (const [kind, label] of [
    ['username', '아이디'],
    ['password', '비밀번호'],
  ] as const) {
    await expect(await field(phone, label)).toHaveAttribute('autocomplete', 'off');
    await expect(phone.locator('#app form textarea')).toHaveCount(1);
    await expect(credentialInputs(phone)).toHaveCount(0);
    await enter(phone, { [kind]: MARK[kind] });
  }
  await expect(await field(phone, '인증번호')).toHaveAttribute('autocomplete', 'one-time-code');
  await expect(phone.locator('#app form input#code')).toHaveCount(1);
  await expect(phone.locator('#app form textarea')).toHaveCount(0);
  expect(authenticator.touches).toContain('create');
  await restore();
});

test('한 줄 칸은 Enter 로 제출하고, 조합 중의 Enter 와 빈 값은 제출하지 않는다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  const login = await request(stack, url);
  const phone = await confirm(stack);
  await phone.getByLabel('이 휴대폰에 저장').uncheck();
  const username = await field(phone, '아이디');
  const password = phone.getByLabel('비밀번호');
  for (const input of [username, password]) await expect(input).toHaveAttribute('enterkeyhint', 'go');

  await username.fill(MARK.username);
  // 빈 비밀번호
  await username.press('Enter');
  await expect(username).toHaveValue(MARK.username);
  await password.fill(MARK.password);
  await password.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await password.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await expect(password).toHaveValue(MARK.password);
  expect(postsTo(stack, url)).toEqual([]);

  await password.press('Enter');

  // 낸 값은 화면에서 바로 지운다.
  await expect(phone.locator('#app textarea')).toHaveCount(0);
  await submitted(stack, login.id);
  expect(authenticator.touches).toEqual([]);
});

test('줄바꿈은 값에 남지 않고, 앞뒤 빈칸·커서 자리·되돌리기는 그대로다', async ({ stack, authenticator }) => {
  await request(stack, stack.address().url);
  const phone = await confirm(stack);
  await phone.getByLabel('이 휴대폰에 저장').uncheck();
  const username = await field(phone, '아이디');
  const password = phone.getByLabel('비밀번호');
  await phone.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const paste = async (text: string) => {
    await phone.evaluate((copied) => navigator.clipboard.writeText(copied), text);
    await phone.keyboard.press('ControlOrMeta+V');
  };

  await username.fill('ad');
  await username.press('ArrowLeft');
  await paste('b\r\nc');
  await expect(username).toHaveValue('abcd');
  await phone.keyboard.type('!');
  await expect(username).toHaveValue('abc!d');

  await username.fill('kept');
  await paste(' more');
  await expect(username).toHaveValue('kept more');
  await phone.keyboard.press('ControlOrMeta+Z');
  await expect(username).toHaveValue('kept');

  // 키보드의 줄바꿈
  await username.evaluate(() => document.execCommand('insertLineBreak'));
  await expect(username).toHaveValue('kept');

  await username.fill('');
  await paste('  spaced \r\n');
  await expect(username).toHaveValue('  spaced ');
  // `input` 사건 없이 들어온 줄바꿈도 보내기 직전에 없앤다.
  await password.evaluate((node: HTMLTextAreaElement) => (node.value = ' pass\r\nword\n '));
  await phone.evaluate(() => {
    const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
    crypto.subtle.encrypt = (algorithm, key, data) => {
      Object.assign(globalThis, { pkSealed: new TextDecoder().decode(data) });
      return encrypt(algorithm, key, data);
    };
  });
  const answered = phone.waitForResponse((response) => response.url().includes('/answer'));
  await password.press('Enter');
  await answered;

  const sealed = await phone.evaluate(() => (globalThis as unknown as { pkSealed: string }).pkSealed);
  expect(JSON.parse(sealed)).toEqual({ username: '  spaced ', password: ' password ' });
  await phone.context().clearPermissions();
  expect(authenticator.touches).toEqual([]);
});

test.describe('PRF 없는 인증기', () => {
  test.use({ hasPrf: false });

  test('저장하지 않고, 판정 뒤로 저장 칸이 없고, 매번 입력으로 된다', async ({ stack, authenticator }) => {
    const { url } = stack.address();
    await save(stack, url, NOT_SAVED);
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

test.describe('PRF 없는 인증기의 거절', () => {
  test.use({ hasPrf: false });

  test('저장을 켜고 낸 비밀번호가 거절돼 다시 넣으면, 저장 칸이 없어도 저장되지 않았다고 알린다', async ({ stack, authenticator }) => {
    const login = await request(stack, stack.address().url);
    const phone = await confirm(stack);
    await enter(phone, { ...CREDENTIALS, password: 'wrong' });
    await expect(phone.getByRole('alert')).toHaveText('사이트가 거절 · 남은 횟수 2');
    await expect(phone.getByRole('checkbox')).toHaveCount(0);

    await enter(phone, CREDENTIALS);

    await submitted(stack, login.id, NOT_SAVED);
    expect(await savedOrigins(phone)).toEqual([]);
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
    if (target === otherPort) await tap(phone, '주소 확인');
    await expect(await field(phone, '비밀번호')).toBeVisible();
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
  await tap(phone, '주소 확인');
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
  await tap(phone, '주소 확인');
  await drawn(phone, 'button', '저장된 계정으로 로그인');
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
  // 저장은 공개키로 하므로 지문을 다시 묻지 않는다.
  await enter(phone, CREDENTIALS);
  await submitted(stack, login.id);
  expect(await savedOrigins(phone)).toEqual([new URL(url).origin]);
});

test('공개키가 있는 휴대폰은 거절된 값을 다시 넣어 저장값을 바꿀 때도 패스키를 부르지 않는다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  const changed = { ...MARK, password: 'PKMARK-PASS-new' };
  stack.site.accounts.set(domain, changed);
  authenticator.touches.length = 0;
  const restore = await shortenQuiet(stack);

  const login = await requestAgain(stack, url);
  await tap(phone, '직접 입력');
  await enter(phone, CREDENTIALS);
  await expect(phone.getByRole('alert')).toHaveText('사이트가 거절 · 남은 횟수 2');
  await enter(phone, { username: changed.username, password: changed.password });
  await submitted(stack, login.id);
  expect(authenticator.touches).toEqual([]);

  const again = await requestAgain(stack, url);
  await useSaved(phone);
  await submitted(stack, again.id);
  expect(authenticator.touches).toEqual(['get']);
  await restore();
});

/** 앞 판(버전 1) 모양의 DB 를 둔다. 줄 하나와, `judged` 가 없으면 지금 적힌 패스키의 id 만 담는다. */
function plantOld(phone: Page, origin: string, judged?: { unsupported: true }) {
  return phone.evaluate(
    async ([at, judgement]) => {
      const done = <T>(request: IDBRequest<T>) =>
        new Promise<T>((resolve) => (request.onsuccess = () => resolve(request.result)));
      let passkey: object | undefined = judgement;
      if (!passkey) {
        const now = await done(indexedDB.open('passknock-saved'));
        const read = now.transaction('passkey').objectStore('passkey').get('self') as IDBRequest<{ id: Uint8Array }>;
        passkey = { id: (await done(read)).id };
        now.close();
      }
      await done(indexedDB.deleteDatabase('passknock-saved'));
      const open = indexedDB.open('passknock-saved', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('sites', { keyPath: 'origin' });
        open.result.createObjectStore('passkey');
      };
      const old = await done(open);
      const transaction = old.transaction(['sites', 'passkey'], 'readwrite');
      transaction.objectStore('passkey').put(passkey, 'self');
      const row = { origin: at, formOrigin: at, iv: new Uint8Array(12), ciphertext: new ArrayBuffer(32) };
      transaction.objectStore('sites').put(row);
      await new Promise((resolve) => (transaction.oncomplete = resolve));
      old.close();
    },
    [origin, judged] as const,
  );
}

test('앞 판의 DB 로 열면 옛 줄은 없어지고, 남은 패스키로 get 한 번에 키 쌍이 생긴다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  await save(stack, url);
  const { phone } = stack;
  await plantOld(phone, new URL(url).origin);
  await phone.reload();
  await openSettingsTab(phone);
  await expect(phone.getByRole('listitem')).toHaveText('저장된 사이트 없음');
  expect(await storedOn(phone)).toMatchObject({ rows: [], passkey: 'id' });
  await phone.getByRole('button', { name: '대기' }).click();
  authenticator.touches.length = 0;
  const restore = await shortenQuiet(stack);

  const first = await requestAgain(stack, url);
  await enter(phone, CREDENTIALS);
  await submitted(stack, first.id);
  expect(authenticator.touches).toEqual(['get']);
  expect(await storedOn(phone)).toMatchObject({ passkey: 'id,keys' });

  const second = await requestAgain(stack, url);
  await tap(phone, '직접 입력');
  await enter(phone, CREDENTIALS);
  await submitted(stack, second.id);
  expect(authenticator.touches).toEqual(['get']);
  await restore();
});

test('앞 판의 PRF 판정은 남는다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  const { phone } = stack;
  await phone.goto(stack.server.url);
  await plantOld(phone, new URL(url).origin, { unsupported: true });
  await phone.reload();

  await request(stack, url);
  await confirm(stack);

  await expect(phone.getByLabel('비밀번호')).toHaveAttribute('type', 'password');
  await expect(phone.getByRole('checkbox')).toHaveCount(0);
  expect(await storedOn(phone)).toMatchObject({ rows: [], passkey: 'unsupported' });
  expect(authenticator.touches).toEqual([]);
});

/** 패스키를 만들 수 없는 휴대폰 */
const failPasskey = (phone: Page) =>
  phone.evaluate(() => {
    navigator.credentials.create = () => Promise.reject(new DOMException('', 'InvalidStateError'));
  });

/** 저장값의 쓰기만 실패하는 휴대폰 */
const failWrite = (phone: Page) =>
  phone.evaluate(() => {
    const put = Reflect.get(IDBObjectStore.prototype, 'put');
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      if (this.name === 'sites') throw new DOMException('', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });

for (const [name, broken] of [
  ['패스키를 취소하면', undefined],
  ['패스키가 실패하면', failPasskey],
  ['쓰기가 실패하면', failWrite],
] as const) {
  test(`저장을 켜고 ${name} submitted 이고, 저장되지 않았다고 알린다`, async ({ stack, authenticator }) => {
    await authenticator.verify(broken !== undefined);
    const login = await request(stack, stack.address().url);
    const phone = await confirm(stack);
    await broken?.(phone);
    const posted: string[] = [];
    phone.on('request', (sent) => {
      if (sent.method() === 'POST') posted.push(new URL(sent.url()).pathname.split('/').at(-1)!);
    });

    await enter(phone, CREDENTIALS);

    await submitted(stack, login.id, NOT_SAVED);
    expect(await savedOrigins(phone)).toEqual([]);
    // 서버에는 저장 여부를 보내지 않는다.
    expect(posted).toEqual(['answer']);
    phone.removeAllListeners('request');
  });
}

test('저장을 끄고 낸 값에는 알림이 없다', async ({ stack, authenticator }) => {
  const login = await request(stack, stack.address().url);
  const phone = await confirm(stack);
  await phone.getByLabel('이 휴대폰에 저장').uncheck();
  await enter(phone, CREDENTIALS);

  await submitted(stack, login.id);
  expect(await savedOrigins(phone)).toEqual([]);
  expect(authenticator.touches).toEqual([]);
});

test('지문을 취소했어도 submitted 가 아닌 끝에는 알림이 없다', async ({ stack, authenticator }) => {
  await authenticator.verify(false);
  const login = await request(stack, new URL('/b/', stack.address().url).href);
  const phone = await confirm(stack);
  await enter(phone, { username: MARK.username });
  await enter(phone, { password: MARK.password });
  await expect(phone.getByLabel('인증번호')).toBeVisible();

  stack.server.expireRequests();

  await expect(ended(stack, login.id)).resolves.toEqual({ id: login.id, status: 'expired' });
  await expect(phone.getByRole('status')).toHaveText('만료');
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

/**
 * 다음 지문 창의 결과를 돌려준 함수를 부를 때까지 붙든다. 그 함수는 늦은 결과가 화면에 닿을 때까지 기다린다.
 * 거두는 것을 듣지 않는 브라우저처럼 `signal` 은 넘기지 않는다.
 */
async function holdFingerprint(phone: Page, call: 'create' | 'get'): Promise<() => Promise<void>> {
  await phone.evaluate((name) => {
    const credentials = navigator.credentials;
    const real = credentials[name].bind(credentials) as (options: unknown) => Promise<unknown>;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let finished: Promise<unknown> = Promise.resolve();
    Object.assign(credentials, {
      [name]: (options: unknown) => {
        const result = real({ ...(options as CredentialRequestOptions), signal: undefined });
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

/** 이 화면에서 뜨는 지문 창을 지켜본다. 돌려준 함수는 창마다 지금 어떤지(`open`, `touched`, 오류 이름)를 준다. */
async function watchPrompts(phone: Page): Promise<() => Promise<string[]>> {
  await phone.evaluate(() => {
    const prompts: string[] = [];
    const credentials = navigator.credentials;
    for (const name of ['create', 'get'] as const) {
      const real = credentials[name].bind(credentials) as (options: unknown) => Promise<unknown>;
      Object.assign(credentials, {
        [name]: (options: unknown) => {
          const at = prompts.push('open') - 1;
          const result = real(options);
          result.then(
            () => (prompts[at] = 'touched'),
            (error: Error) => (prompts[at] = error.name),
          );
          return result;
        },
      });
    }
    Object.assign(globalThis, { pkPrompts: prompts });
  });
  return () => phone.evaluate(() => (globalThis as unknown as { pkPrompts: string[] }).pkPrompts);
}

/** 이 화면이 낸 답의 수 */
function countAnswers(phone: Page): { count: number; stop(): void } {
  const counted = { count: 0, stop: () => void phone.off('request', count) };
  const count = (sent: { url(): string }) => void (counted.count += sent.url().includes('/answer') ? 1 : 0);
  phone.on('request', count);
  return counted;
}

for (const [name, call, how, shown] of [
  ['저장값을 쓰려던', 'get', 'cancel', '실패'],
  ['저장하려던', 'create', 'expire', '만료'],
] as const) {
  test(`${name} 지문 창이 떠 있는 채 요청이 ${shown}로 끝나면 창을 거둔다`, async ({ stack, authenticator }) => {
    const { url } = stack.address();
    const { phone } = stack;
    if (call === 'get') await save(stack, url);
    const login = await requestAgain(stack, url);
    if (call === 'create') await confirm(stack);
    else await drawn(phone, 'button', '직접 입력');
    const prompts = await watchPrompts(phone);
    const answers = countAnswers(phone);
    await authenticator.touching(false);
    if (call === 'get') await useSaved(phone);
    else await enter(phone, CREDENTIALS);
    await expect.poll(prompts).toEqual(['open']);

    if (how === 'cancel') await stack.mcp('cancel_login', { id: login.id });
    else stack.server.expireRequests();

    await expect(phone.getByRole('status')).toHaveText(shown);
    await expect.poll(prompts).toEqual(['AbortError']);
    expect(answers.count).toBe(0);
    answers.stop();
  });
}

test('지문 창이 떠 있는 채 다음 화면이 오면 창을 거두고, 다음 창은 뜬다', async ({ stack, authenticator }) => {
  const { url, domain } = stack.address();
  const { phone } = stack;
  await save(stack, url);
  // 사이트가 저장된 비밀번호를 거절하게 바꿔, 다른 화면에서 낸 값 뒤에 다시 묻게 한다.
  stack.site.accounts.set(domain, { ...MARK, password: 'other' });
  const restore = await shortenQuiet(stack);
  await requestAgain(stack, url);
  await drawn(phone, 'button', '직접 입력');
  const prompts = await watchPrompts(phone);
  await authenticator.touching(false);
  await useSaved(phone);
  await expect.poll(prompts).toEqual(['open']);

  const second = await phone.context().newPage();
  await second.goto(stack.server.url);
  await enter(second, CREDENTIALS);

  await expect(phone.getByRole('alert')).toHaveText('사이트가 거절 · 남은 횟수 2');
  await expect.poll(prompts).toEqual(['AbortError']);
  await second.close();
  await restore();
});

test('저장하려던 지문 창이 떠 있는 채 모두 지우면 창을 거두고, 값은 나가되 저장하지 않는다', async ({ stack, authenticator }) => {
  const { url } = stack.address();
  const { phone } = stack;
  await save(stack, url);
  // 패스키 id 만 남긴다. 다음 저장은 키 쌍을 만들려고 창을 띄운다.
  await phone.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const open = indexedDB.open('passknock-saved');
        open.onsuccess = () => {
          const transaction = open.result.transaction('passkey', 'readwrite');
          const store = transaction.objectStore('passkey');
          const read = store.get('self');
          read.onsuccess = () => store.put({ id: (read.result as { id: Uint8Array }).id }, 'self');
          transaction.oncomplete = () => {
            open.result.close();
            resolve();
          };
        };
      }),
  );
  const login = await requestAgain(stack, url);
  await drawn(phone, 'label', '비밀번호');
  const prompts = await watchPrompts(phone);
  await authenticator.touching(false);
  await enter(phone, CREDENTIALS);
  await expect.poll(prompts).toEqual(['open']);

  await openSettingsTab(phone);
  await phone.getByRole('button', { name: '모두 지우기' }).click();
  await expect.poll(prompts).toEqual(['AbortError']);
  await phone.getByRole('button', { name: '대기' }).click();

  await submitted(stack, login.id);
  expect(await storedOn(phone)).toMatchObject({ rows: [], passkey: undefined });
});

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
  expect((await storedOn(phone)).passkey).toBe('id,keys');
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
    await save(stack, url, NOT_SAVED);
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

test('낸 뒤에 설정에서 모두 지우면 저장하지 않고 알리지도 않는다', async ({ stack, authenticator }) => {
  const restore = await shortenQuiet(stack);
  const login = await request(stack, new URL('/b/', stack.address().url).href);
  const phone = await confirm(stack);
  await enter(phone, { username: MARK.username });
  await enter(phone, { password: MARK.password });
  await expect(phone.getByLabel('인증번호')).toBeVisible();

  await openSettingsTab(phone);
  const clear = phone.getByRole('button', { name: '모두 지우기' });
  await clear.click();
  await expect(clear).toBeHidden();
  await phone.getByRole('button', { name: '대기' }).click();
  await enter(phone, { code: MARK.code });

  await submitted(stack, login.id);
  expect(await storedOn(phone)).toMatchObject({ rows: [], passkey: undefined });
  expect(authenticator.touches).toEqual(['create']);
  await restore();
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

test('지문 창이 떠 있는 채 등록이 풀리면 창을 거두고 값을 내지 않는다', async ({ freshStack: stack }) => {
  const { phone } = stack;
  const authenticator = await addAuthenticator(phone, true);
  await request(stack, stack.address().url);
  await confirm(stack);
  const prompts = await watchPrompts(phone);
  const answers = countAnswers(phone);
  await authenticator.touching(false);
  await enter(phone, CREDENTIALS);
  await expect.poll(prompts).toEqual(['open']);

  await revoke(stack);

  await expect(phone.getByText('등록되지 않은 기기')).toBeVisible();
  await expect.poll(prompts).toEqual(['AbortError']);
  expect(answers.count).toBe(0);
  expect(await storedOn(phone)).toMatchObject(NOTHING_SAVED);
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
  expect((await storedOn(phone)).passkey).toBe('id,keys');
  await phone.reload();
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
});
