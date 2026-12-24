// 휴대폰의 저장·승인 판단. 저장소와 패스키는 메모리의 가짜를 넣고 암호화는 진짜로 한다.
import { describe, expect, it, vi } from 'vitest';
import type { FieldKind, RequestBundle } from '@passknock/protocol';
import { watchRegistration } from '../web/registration.ts';
import { createRemember, removeSaved, wipeSaved, type Remember } from '../web/remember.ts';
import { keysOf, type Passkey, type Passkeys, type SavedRow, type SavedStore } from '../web/vault.ts';

const A = 'https://login.example.com';

function screen(origin = A, over: Partial<RequestBundle> = {}): RequestBundle {
  return {
    requestId: 'r1',
    origin,
    formOrigin: origin,
    documentId: 'd1',
    fieldKinds: ['username', 'password'],
    expiresAt: 0,
    ephemeralKey: 'e1',
    ...over,
  };
}

const asks = (origin: string, ...fieldKinds: FieldKind[]) => screen(origin, { fieldKinds });

const CREDENTIALS = { username: 'user@example.com', password: 'first-password' };

/** 휴대폰 한 대. `prompts` 는 지문 창이 뜬 횟수다. */
function phone() {
  const rows = new Map<string, SavedRow>();
  const state = { passkey: undefined as Passkey | undefined };
  const options = {
    available: true,
    prf: true,
    /** 만들 때 PRF 결과가 함께 온다. */
    evalAtCreate: true,
    cancel: false,
    /** 만들기 뒤에 이어 부른 `get` 을 브라우저가 막는다. */
    blockGet: false,
    /** 지문 창이 닫히기까지 붙드는 것 */
    wait: Promise.resolve(),
    /** 이 휴대폰의 패스키가 내는 PRF 결과를 채우는 바이트 */
    secret: 200,
  };
  /** 가장 나중에 만든 패스키. 같은 사용자 id 로 다시 만들면 앞의 것은 없어진다. */
  let credential = 0;
  const prompts: string[] = [];
  /** 지금 떠 있는 지문 창의 수 */
  let showing = 0;
  const results: Uint8Array[] = [];
  /** 브라우저처럼, 거두면 창을 닫고 `AbortError` 로 던진다. */
  const touch = async (kind: string, signal?: AbortSignal) => {
    prompts.push(kind);
    showing++;
    try {
      await new Promise<void>((resolve, reject) => {
        const withdrawn = () => reject(new DOMException('', 'AbortError'));
        if (signal?.aborted) return withdrawn();
        signal?.addEventListener('abort', withdrawn);
        void options.wait.then(resolve);
      });
    } finally {
      showing--;
    }
    if (options.cancel) throw new DOMException('', 'NotAllowedError');
  };
  const prf = () => {
    const bytes = new Uint8Array(32).fill(options.secret);
    results.push(bytes);
    return bytes;
  };
  const passkeys: Passkeys = {
    available: () => Promise.resolve(options.available),
    async create(_userId, _salt, signal) {
      await touch('create', signal);
      const id = new Uint8Array([++credential]);
      return { id, enabled: options.prf, ...(options.prf && options.evalAtCreate && { prf: prf() }) };
    },
    async get(id, _salt, signal) {
      await touch('get', signal);
      if (options.blockGet || id[0] !== credential) throw new DOMException('', 'NotAllowedError');
      return prf();
    },
  };
  const store: SavedStore = {
    row: (origin) => Promise.resolve(rows.get(origin)),
    rows: () => Promise.resolve([...rows.values()]),
    put: (row) => Promise.resolve(void rows.set(row.origin, row)),
    remove: (origin) => Promise.resolve(void rows.delete(origin)),
    passkey: () => Promise.resolve(state.passkey),
    changePasskey(change) {
      state.passkey = change(state.passkey) ?? state.passkey;
      return Promise.resolve();
    },
    clear() {
      state.passkey = undefined;
      return Promise.resolve(void rows.clear());
    },
  };
  const request = () => createRemember({ store, passkeys, deviceId: 'device' });

  /** 직접 쳐서 로그인하고 저장한 요청 */
  async function login(bundle = screen(), values = CREDENTIALS) {
    const memory = request();
    await memory.offer(bundle);
    await memory.hold();
    memory.sent(bundle, values, { keep: true });
    return memory.end('submitted');
  }

  /** 새 요청에서 저장값을 푼다. */
  async function open(bundle = screen()) {
    const memory = request();
    await memory.offer(bundle);
    return memory.approve();
  }

  /** 앞 판에서 패스키만 만들어 둔 휴대폰 */
  function withPasskeyOnly() {
    credential = 1;
    state.passkey = { id: new Uint8Array([credential]) };
  }

  return { rows, state, options, prompts, results, store, request, login, open, withPasskeyOnly, showing: () => showing };
}

describe('저장하고 쓰기', () => {
  it('submitted 로 끝난 값을 암호문으로 두고 다음 요청에서 지문 한 번으로 푼다', async () => {
    const my = phone();
    await my.login();

    const row = my.rows.get(A)!;
    expect(Object.keys(row).sort()).toEqual(['ciphertext', 'ephemeralKey', 'formOrigin', 'iv', 'origin']);
    expect(Buffer.from(row.ciphertext).toString('latin1')).not.toContain(CREDENTIALS.password);
    const memory = my.request();
    await expect(memory.offer(screen())).resolves.toEqual({ saved: true, keep: true, hide: true });
    await expect(memory.approve()).resolves.toEqual(CREDENTIALS);
  });

  it('PRF 바이트는 바탕 키를 만든 뒤 지운다', async () => {
    const my = phone();
    await my.login();
    await my.open();

    expect(my.results).toHaveLength(2);
    for (const bytes of my.results) expect([...bytes]).toEqual(Array<number>(32).fill(0));
  });

  it('만들 때 PRF 결과가 안 오면 get 을 한 번 이어 부른다', async () => {
    const my = phone();
    my.options.evalAtCreate = false;
    await my.login();

    expect(my.prompts).toEqual(['create', 'get']);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it('만든 뒤 이어 부른 get 이 막히면 PRF 불가로 적지 않고, 다시 연 화면은 그 패스키로 저장한다', async () => {
    const my = phone();
    my.options.evalAtCreate = false;
    my.options.blockGet = true;
    await expect(my.login()).resolves.toBe(true);

    expect(my.state.passkey).toEqual({ id: new Uint8Array([1]) });
    my.options.blockGet = false;
    my.prompts.length = 0;
    await expect(my.request().offer(screen())).resolves.toMatchObject({ keep: true });
    await expect(my.login()).resolves.toBe(false);
    expect(my.prompts).toEqual(['get']);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it.each([
    ['다른 호스트', screen('https://other.example.com')],
    ['다른 포트', screen('https://login.example.com:8443')],
    ['다른 보내는 곳', screen(A, { formOrigin: 'https://collect.example.com' })],
    ['인증번호 칸', asks(A, 'password', 'code')],
    ['거절 뒤 다시 묻는 화면', screen(A, { retriesLeft: 2 })],
  ])('%s 에서는 저장값을 쓰지 않는다', async (_, bundle) => {
    const my = phone();
    await my.login();

    const memory = my.request();
    await expect(memory.offer(bundle)).resolves.toMatchObject({ saved: false });
    await expect(memory.approve()).resolves.toBeUndefined();
  });

  it('암호문을 다른 출처나 다른 보내는 곳 자리로 옮기면 풀리지 않는다', async () => {
    const my = phone();
    await my.login();
    const row = my.rows.get(A)!;
    const moved = 'https://other.example.com';
    my.rows.set(moved, { ...row, origin: moved, formOrigin: moved });
    await expect(my.open(screen(moved))).resolves.toBeUndefined();

    my.rows.set(A, { ...row, formOrigin: moved });
    await expect(my.open(screen(A, { formOrigin: moved }))).resolves.toBeUndefined();
  });
});

/** 저장해 둔 키 쌍. 없으면 시험이 틀린 것이다. */
const keysIn = (my: ReturnType<typeof phone>) => keysOf(my.state.passkey)!;

describe('공개키로 봉하기', () => {
  const B = 'https://other.example.com';
  const changed = { ...CREDENTIALS, password: 'second-password' };

  it('공개키가 있으면 지문을 묻지 않고 저장한다', async () => {
    const my = phone();
    await my.login();
    my.prompts.length = 0;

    await expect(my.login(screen(B), changed)).resolves.toBe(false);

    expect(my.prompts).toEqual([]);
    await expect(my.open(screen(B))).resolves.toEqual(changed);
  });

  it('거절 뒤 직접 넣어 저장값을 바꿀 때도 지문을 묻지 않는다', async () => {
    const my = phone();
    await my.login();
    my.prompts.length = 0;
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    const retry = screen(A, { retriesLeft: 2 });
    await memory.offer(retry);
    await memory.hold();
    memory.sent(retry, changed, { keep: true });
    await memory.end('submitted');

    expect(my.prompts).toEqual([]);
    await expect(my.open()).resolves.toEqual(changed);
  });

  it('패스키 id 만 있으면 다음 저장 때 get 한 번으로 키 쌍을 만들고, 그 뒤로는 묻지 않는다', async () => {
    const my = phone();
    my.withPasskeyOnly();

    await expect(my.login()).resolves.toBe(false);
    expect(my.prompts).toEqual(['get']);
    await expect(my.login(screen(B))).resolves.toBe(false);

    expect(my.prompts).toEqual(['get']);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it.each([
    ['패스키를 만들 때', false],
    ['패스키 id 만 있는 휴대폰에서', true],
  ])('%s 취소하면 저장하지 않고 알리며, 다음 저장에서 다시 된다', async (_, passkeyOnly) => {
    const my = phone();
    if (passkeyOnly) my.withPasskeyOnly();
    my.options.cancel = true;

    await expect(my.login()).resolves.toBe(true);
    expect(my.rows.size).toBe(0);
    expect(keysOf(my.state.passkey)).toBeUndefined();

    my.options.cancel = false;
    await expect(my.login()).resolves.toBe(false);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it('줄마다 새 임시 키를 쓴다', async () => {
    const my = phone();
    await my.login();
    await my.login(screen(B));

    expect(my.rows.get(A)!.ephemeralKey).not.toBe(my.rows.get(B)!.ephemeralKey);
  });

  it('바꿔 넣은 공개키나 감싼 개인키로는 풀리지 않는다', async () => {
    const my = phone();
    const other = phone();
    other.options.secret = 201;
    await my.login();
    await other.login();
    const passkey = my.state.passkey as { id: Uint8Array<ArrayBuffer> };
    const [mine, theirs] = [keysIn(my), keysIn(other)];

    for (const keys of [
      { ...mine, publicKey: theirs.publicKey },
      { ...mine, iv: theirs.iv, wrapped: theirs.wrapped },
      theirs,
    ]) {
      my.state.passkey = { ...passkey, keys };
      await expect(my.open()).resolves.toBeUndefined();
    }
    my.state.passkey = { ...passkey, keys: mine };
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it('개인키 원문, PRF 결과, 아이디·비밀번호를 두지 않고, 푼 개인키는 꺼낼 수 없다', async () => {
    const generate = vi.spyOn(crypto.subtle, 'generateKey');
    const unwrap = vi.spyOn(crypto.subtle, 'unwrapKey');
    const my = phone();
    await my.login();
    // 처음 만든 키 쌍이 저장용이다. 뒤의 것은 줄의 임시 키다.
    const pair = (await generate.mock.results[0]!.value) as CryptoKeyPair;
    const { d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
    await my.open();
    const opened = await (unwrap.mock.results[0]!.value as Promise<CryptoKey>);
    vi.restoreAllMocks();

    expect(opened.extractable).toBe(false);
    const { publicKey, iv, wrapped } = keysIn(my);
    const stored = Buffer.concat(
      [iv, new Uint8Array(wrapped), Buffer.from(publicKey, 'base64url')].concat(
        [...my.rows.values()].flatMap((row) => [row.iv, new Uint8Array(row.ciphertext)]),
      ),
    );
    for (const secret of [
      Buffer.from(d!, 'base64url'),
      Buffer.alloc(32, my.options.secret),
      Buffer.from(CREDENTIALS.username),
      Buffer.from(CREDENTIALS.password),
    ]) {
      expect(stored.includes(secret)).toBe(false);
    }
  });

  it('처음 저장하기 전에 열어 둔 다른 창은 패스키를 다시 만들지 않는다', async () => {
    const my = phone();
    const late = my.request();
    await late.offer(screen(B));
    await my.login();
    await late.hold();
    late.sent(screen(B), changed, { keep: true });
    await late.end('submitted');

    expect(my.prompts).toEqual(['create']);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
    await expect(my.open(screen(B))).resolves.toEqual(changed);
  });

  it('늦게 키 쌍을 만든 창은 먼저 둔 것을 덮지 않고, 남은 공개키로 봉한다', async () => {
    const my = phone();
    my.withPasskeyOnly();
    /** 지문 창을 붙든 채 저장하려는 창 */
    const pressed = async (bundle: RequestBundle) => {
      const fingerprint = gate();
      my.options.wait = fingerprint.closed;
      const memory = my.request();
      await memory.offer(bundle);
      const shown = my.prompts.length;
      const holding = memory.hold();
      await vi.waitFor(() => expect(my.prompts).toHaveLength(shown + 1));
      return async () => {
        fingerprint.open();
        await holding;
        memory.sent(bundle, CREDENTIALS, { keep: true });
        return memory.end('submitted');
      };
    };
    const first = await pressed(screen());
    const second = await pressed(screen(B));

    await expect(first()).resolves.toBe(false);
    await expect(second()).resolves.toBe(false);

    for (const bundle of [screen(), screen(B)]) await expect(my.open(bundle)).resolves.toEqual(CREDENTIALS);
  });

  it.each([
    ['설정에서 모두 지우면', (my: ReturnType<typeof phone>, memory: Remember) => removeSaved(my.store, memory)],
    ['다른 창에서 모두 지우면', (my: ReturnType<typeof phone>) => my.store.clear()],
  ])('지문 창이 떠 있는 사이 %s 늦게 만든 키 쌍을 두지 않는다', async (_, clear) => {
    const my = phone();
    my.withPasskeyOnly();
    const fingerprint = gate();
    my.options.wait = fingerprint.closed;
    const memory = my.request();
    await memory.offer(screen());
    const holding = memory.hold();
    await vi.waitFor(() => expect(my.prompts).toEqual(['get']));

    await clear(my, memory);
    fingerprint.open();
    await holding;

    expect(my.state.passkey).toBeUndefined();
  });
});

describe('저장하지 않는 때', () => {
  it.each(['rejected', 'failed', 'denied', 'expired', 'unsupported', 'pc_offline', undefined] as const)(
    '%s 로 끝난 요청의 값은 저장하지 않는다',
    async (status) => {
      const my = phone();
      const memory = my.request();
      await memory.offer(screen());
      await memory.hold();
      memory.sent(screen(), CREDENTIALS, { keep: true });
      await expect(memory.end(status)).resolves.toBe(false);

      expect(my.rows.size).toBe(0);
    },
  );

  it('저장을 끄고 낸 값은 저장하지 않고, 지문을 묻지 않는다', async () => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());
    memory.sent(screen(), CREDENTIALS, { keep: false });
    await expect(memory.end('submitted')).resolves.toBe(false);

    expect(my.rows.size).toBe(0);
    expect(my.prompts).toEqual([]);
  });

  it('아이디와 비밀번호를 낸 곳이 다르면 저장하지 않는다', async () => {
    const my = phone();
    const memory = my.request();
    const first = asks(A, 'username');
    await memory.offer(first);
    memory.sent(first, { username: CREDENTIALS.username });
    const second = asks('https://id.example.org', 'password');
    await expect(memory.offer(second)).resolves.not.toHaveProperty('keep');
    await memory.hold();
    memory.sent(second, { password: CREDENTIALS.password }, { keep: true });
    await memory.end('submitted');

    expect(my.rows.size).toBe(0);
  });

  it('지문을 취소하면 저장만 하지 않고, PRF 불가로 적지 않는다', async () => {
    const my = phone();
    my.options.cancel = true;
    await expect(my.login()).resolves.toBe(true);

    expect(my.rows.size).toBe(0);
    expect(my.state.passkey).toBeUndefined();
  });

  it('PRF 가 없으면 적어 두고 그 뒤로 저장 칸을 보이지 않는다', async () => {
    const my = phone();
    my.options.prf = false;
    await expect(my.login()).resolves.toBe(true);

    expect(my.state.passkey).toEqual({ unsupported: true });
    expect(my.rows.size).toBe(0);
    await expect(my.request().offer(screen())).resolves.toEqual({ saved: false, hide: false });
  });

  it('못 한다고 알리는 브라우저에서는 처음부터 지금 칸 그대로다', async () => {
    const my = phone();
    my.options.available = false;

    await expect(my.request().offer(screen())).resolves.toEqual({ saved: false, hide: false });
  });

  it('쓰기에 실패하면 저장되지 않았다고 알린다', async () => {
    const my = phone();
    my.store.put = () => Promise.reject(new Error('quota'));

    await expect(my.login()).resolves.toBe(true);
  });

  it('저장하면 알릴 것이 없다', async () => {
    await expect(phone().login()).resolves.toBe(false);
  });

  it('지문 창이 떠 있는 사이 끝나면 늦게 온 결과를 쓰지 않는다', async () => {
    const my = phone();
    await my.login();
    let touch = () => {};
    my.options.wait = new Promise((resolve) => (touch = resolve));
    const memory = my.request();
    await memory.offer(screen());
    const approving = memory.approve();
    await memory.end('expired');
    touch();

    await expect(approving).resolves.toBeUndefined();
  });

  it('지문 창이 떠 있는 사이 끝나면 저장하지도 않는다', async () => {
    const my = phone();
    let touch = () => {};
    my.options.wait = new Promise((resolve) => (touch = resolve));
    const memory = my.request();
    await memory.offer(screen());
    const holding = memory.hold();
    await memory.end('failed');
    touch();
    await holding;
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.end('submitted');

    expect(my.rows.size).toBe(0);
  });
});

describe('승인 뒤 잇기', () => {
  it('아이디 먼저: 같은 곳의 비밀번호 화면은 묻지 않고 잇는다', async () => {
    const my = phone();
    await my.login();
    const memory = my.request();
    const first = asks(A, 'username');
    await expect(memory.offer(first)).resolves.toEqual({ saved: true, hide: true });
    await expect(memory.approve()).resolves.toEqual({ username: CREDENTIALS.username });
    memory.sent(first, { username: CREDENTIALS.username });

    await expect(memory.offer(asks(A, 'username', 'password'))).resolves.toMatchObject({ resume: CREDENTIALS });
  });

  it('비밀번호는 두 번 자동으로 보내지 않는다', async () => {
    const my = phone();
    await my.login();
    const memory = my.request();
    await memory.offer(screen());
    await memory.approve();
    memory.sent(screen(), CREDENTIALS);

    const again = await memory.offer(screen());
    expect(again).toMatchObject({ saved: true });
    expect(again).not.toHaveProperty('resume');
  });

  it('저장값이 있는 다른 출처에서는 다시 누르게 하고, 지문은 다시 묻지 않는다', async () => {
    const my = phone();
    const other = 'https://id.example.org';
    await my.login();
    await my.login(screen(other), { username: 'other@example.org', password: 'other-password' });
    my.prompts.length = 0;
    const memory = my.request();
    const first = asks(A, 'username');
    await memory.offer(first);
    await memory.approve();
    memory.sent(first, { username: CREDENTIALS.username });

    const next = await memory.offer(screen(other));
    expect(next).toMatchObject({ saved: true });
    expect(next).not.toHaveProperty('resume');
    await expect(memory.approve()).resolves.toEqual({ username: 'other@example.org', password: 'other-password' });
    expect(my.prompts).toEqual(['get']);
  });
});

describe('거절 뒤', () => {
  it('비밀번호만 묻는 화면에서 새 비밀번호가 submitted 면 저장값을 바꾼다', async () => {
    const my = phone();
    await my.login();
    my.prompts.length = 0;
    const memory = my.request();
    const first = asks(A, 'password');
    await memory.offer(first);
    await memory.approve();
    memory.sent(first, { password: CREDENTIALS.password });

    const retry = screen(A, { fieldKinds: ['password'], retriesLeft: 2 });
    await expect(memory.offer(retry)).resolves.toEqual({ saved: false, keep: true, hide: true });
    await memory.hold();
    memory.sent(retry, { password: 'second-password' }, { keep: true });
    await memory.end('submitted');

    expect(my.prompts).toEqual(['get']);
    await expect(my.open()).resolves.toEqual({ ...CREDENTIALS, password: 'second-password' });
  });

  it('거절된 비밀번호는 다시 내지 않은 채 submitted 가 돼도 저장하지 않는다', async () => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.offer(screen(A, { retriesLeft: 2 }));
    await memory.end('submitted');

    expect(my.rows.size).toBe(0);
  });

  it('저장을 끈 것은 다시 묻는 화면에서도 꺼져 있다', async () => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());
    memory.sent(screen(), CREDENTIALS, { keep: false });

    await expect(memory.offer(screen(A, { retriesLeft: 2 }))).resolves.toMatchObject({ keep: false });
  });

  it('아이디를 모르고 비밀번호만 묻는 화면에는 저장 칸이 없다', async () => {
    const my = phone();

    await expect(my.request().offer(asks(A, 'password'))).resolves.toEqual({ saved: false, hide: true });
  });

  it('아이디만 묻는 화면도 칸을 숨긴다', async () => {
    const my = phone();

    await expect(my.request().offer(asks(A, 'username'))).resolves.toEqual({ saved: false, hide: true });
  });
});

describe('저장 칸이 없는 화면에서 다시 친 비밀번호', () => {
  const retry = screen(A, { retriesLeft: 2 });
  /** 아이디 없이 비밀번호만 묻는 다른 곳. 저장 칸이 없다. */
  const elsewhere = asks('https://id.example.org', 'password');
  const again = { password: 'second-password' };

  /** PRF 가 없는 휴대폰에서 저장을 켜고 낸 뒤 거절됐다. */
  async function refused(my = phone()) {
    my.options.prf = false;
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await expect(memory.offer(retry)).resolves.not.toHaveProperty('keep');
    return { my, memory };
  }

  it('submitted 면 저장되지 않았다고 알린다', async () => {
    const { my, memory } = await refused();
    memory.sent(retry, { ...CREDENTIALS, ...again }, {});

    await expect(memory.end('submitted')).resolves.toBe(true);
    expect(my.rows.size).toBe(0);
  });

  it('저장 칸에서 끈 뒤에는 알리지 않는다', async () => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.offer(retry);
    memory.sent(retry, CREDENTIALS, { keep: false });
    await expect(memory.offer(elsewhere)).resolves.not.toHaveProperty('keep');
    memory.sent(elsewhere, again, {});

    await expect(memory.end('submitted')).resolves.toBe(false);
    expect(my.rows.size).toBe(0);
  });

  it('저장을 켠 적이 없으면 알리지 않는다', async () => {
    const my = phone();
    my.options.available = false;
    const memory = my.request();
    await memory.offer(screen());
    memory.sent(screen(), CREDENTIALS, {});

    await expect(memory.end('submitted')).resolves.toBe(false);
  });

  it('저장값으로 승인해 낸 것은 알리지 않는다', async () => {
    const my = phone();
    const other = 'https://id.example.org';
    await my.login(screen(other));
    const memory = my.request();
    await memory.offer(screen());
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.offer(screen(other));
    const values = await memory.approve();
    memory.sent(screen(other), values!);

    await expect(memory.end('submitted')).resolves.toBe(false);
  });

  it.each([
    ['다시 치기 전에', true],
    ['다시 친 뒤에', false],
  ])('%s 사용자가 지우면 알리지 않는다', async (_, before) => {
    const { my, memory } = await refused();
    if (before) await removeSaved(my.store, memory);
    memory.sent(retry, again, {});
    if (!before) await removeSaved(my.store, memory);

    await expect(memory.end('submitted')).resolves.toBe(false);
  });

  it('등록이 풀려 버린 것은 알리지 않는다', async () => {
    const { my, memory } = await refused();
    memory.sent(retry, again, {});

    await wipeSaved(my.store, memory);

    await expect(memory.end('submitted')).resolves.toBe(false);
  });
});

/** 부른 쪽이 풀 때까지 붙드는 것 */
function gate() {
  let open = () => {};
  const closed = new Promise<void>((resolve) => (open = resolve));
  return { closed, open };
}

describe('등록이 풀려 지우기', () => {
  it('저장값과 패스키 정보를 지우고, 진행 중인 요청은 그 뒤에 저장하지 않는다', async () => {
    const my = phone();
    await my.login();
    const memory = my.request();
    await memory.offer(screen('https://other.example.com'));
    await memory.hold();
    memory.sent(screen('https://other.example.com'), CREDENTIALS, { keep: true });

    await wipeSaved(my.store, memory);
    await expect(memory.end('submitted')).resolves.toBe(false);

    expect([...my.rows]).toEqual([]);
    expect(my.state.passkey).toBeUndefined();
  });

  it('지문 창이 떠 있는 사이에 지우면 늦게 만든 패스키를 적지 않는다', async () => {
    const my = phone();
    const fingerprint = gate();
    my.options.wait = fingerprint.closed;
    const memory = my.request();
    await memory.offer(screen());
    const held = memory.hold();

    await wipeSaved(my.store, memory);
    fingerprint.open();
    await held;

    expect(my.state.passkey).toBeUndefined();
  });

  it('지운 뒤에 로그인을 눌러도 지문을 묻지 않고 저장하지 않는다', async () => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());

    await wipeSaved(my.store, memory);
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.end('submitted');

    expect(my.prompts).toEqual([]);
    expect([...my.rows]).toEqual([]);
  });

  it('저장하고 있는 중이면 다 쓴 뒤에 지운다', async () => {
    const my = phone();
    const writing = gate();
    const put = my.store.put.bind(my.store);
    let started = () => {};
    const underway = new Promise<void>((resolve) => (started = resolve));
    my.store.put = async (row) => {
      started();
      await writing.closed;
      await put(row);
    };
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    const ended = memory.end('submitted');
    await underway;

    const wiped = wipeSaved(my.store, memory);
    writing.open();
    await Promise.all([ended, wiped]);

    expect([...my.rows]).toEqual([]);
  });

  it.each([
    ['모르는 기기', 401, { v: 1, error: 'unknown_device' }, 1],
    ['까닭 없는 401', 401, undefined, 0],
    ['다른 상태', 404, { v: 1, error: 'unknown_device' }, 0],
  ])('%s 답에서 지우는 횟수', async (_, status, body, times) => {
    let wiped = 0;
    const answer = () => Promise.resolve(new Response(body && JSON.stringify(body), { status }));
    const call = watchRegistration(answer, () => Promise.resolve(void wiped++));

    const response = await call('GET', '/api/requests');

    expect(wiped).toBe(times);
    expect(response.status).toBe(status);
    // 본문은 부른 쪽이 다시 읽을 수 있다.
    expect(await response.text()).toBe(body ? JSON.stringify(body) : '');
  });
});

describe('설정에서 지우기', () => {
  const B = 'https://other.example.com';

  async function twoSites() {
    const my = phone();
    await my.login();
    await my.login(screen(B));
    return my;
  }

  it('하나를 지우면 그 사이트만 없어진다', async () => {
    const my = await twoSites();

    await removeSaved(my.store, undefined, A);

    expect([...my.rows.keys()]).toEqual([B]);
    expect(my.state.passkey).toBeDefined();
  });

  it('모두 지우면 저장값과 패스키 정보가 없어진다', async () => {
    const my = await twoSites();

    await removeSaved(my.store, undefined);

    expect([...my.rows]).toEqual([]);
    expect(my.state.passkey).toBeUndefined();
  });

  it.each([
    ['그 사이트를 지우면', A],
    ['모두 지우면', undefined],
  ])('낸 뒤에 %s 그 요청이 끝나도 되살아나지 않는다', async (_, origin) => {
    const my = phone();
    const memory = my.request();
    await memory.offer(screen());
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });

    await removeSaved(my.store, memory, origin);
    await expect(memory.end('submitted')).resolves.toBe(false);

    expect([...my.rows]).toEqual([]);
  });

  it('저장값을 묻는 화면에서 지우면 지문을 묻지 않는다', async () => {
    const my = await twoSites();
    const memory = my.request();
    await memory.offer(screen());
    my.prompts.length = 0;

    await removeSaved(my.store, memory, A);

    await expect(memory.approve()).resolves.toBeUndefined();
    expect(my.prompts).toEqual([]);
  });

  it('모두 지운 뒤 같은 요청에서 다시 저장하면 패스키를 새로 만든다', async () => {
    const my = await twoSites();
    const memory = my.request();
    await memory.offer(screen());
    my.prompts.length = 0;

    await removeSaved(my.store, memory);
    await memory.hold();
    memory.sent(screen(), CREDENTIALS, { keep: true });
    await memory.end('submitted');

    expect(my.prompts).toEqual(['create']);
    expect([...my.rows.keys()]).toEqual([A]);
    expect(my.state.passkey).toBeDefined();
  });
});

describe('떠 있는 지문 창 거두기', () => {
  /** 지문 창이 닫히지 않는 휴대폰에서 저장값을 쓰려는 요청 */
  async function approving() {
    const my = phone();
    await my.login();
    my.options.wait = gate().closed;
    const memory = my.request();
    await memory.offer(screen());
    const result = memory.approve();
    await vi.waitFor(() => expect(my.showing()).toBe(1));
    return { my, memory, result };
  }

  /** 지문 창이 닫히지 않는 휴대폰에서 처음 저장하려는 요청 */
  async function holding() {
    const my = phone();
    my.options.wait = gate().closed;
    const memory = my.request();
    await memory.offer(screen());
    const result = memory.hold();
    await vi.waitFor(() => expect(my.showing()).toBe(1));
    return { my, memory, result };
  }

  const WAYS: [string, (my: ReturnType<typeof phone>, memory: Remember) => unknown][] = [
    ['화면이 바뀌거나 끝나 거두면', (_, memory) => memory.withdraw()],
    ['요청의 값을 버리면', (_, memory) => memory.end('expired')],
    ['등록이 풀리면', (my, memory) => wipeSaved(my.store, memory)],
    ['모두 지우면', (my, memory) => removeSaved(my.store, memory)],
  ];

  it.each(WAYS)('%s 저장값을 쓰려던 창이 닫힌다', async (_, leave) => {
    const { my, memory, result } = await approving();
    await leave(my, memory);

    await expect(result).resolves.toBeUndefined();
    expect(my.showing()).toBe(0);
  });

  it.each(WAYS)('%s 저장하려던 창이 닫히고, PRF 불가도 패스키도 적지 않는다', async (_, leave) => {
    const { my, memory, result } = await holding();
    await leave(my, memory);

    await result;
    expect(my.showing()).toBe(0);
    expect(my.state.passkey).toBeUndefined();
  });

  it('거둔 뒤 다음 화면과 다음 요청의 창은 막히지 않는다', async () => {
    const { my, memory, result } = await approving();
    memory.withdraw();
    await result;
    my.options.wait = Promise.resolve();

    await memory.offer(screen());
    await expect(memory.approve()).resolves.toEqual(CREDENTIALS);
    await expect(my.open()).resolves.toEqual(CREDENTIALS);
  });

  it('창이 떠 있는 사이에 값을 버린 것만 `dropped` 다', async () => {
    const dropped = await approving();
    await dropped.memory.end();
    expect(dropped.memory.dropped()).toBe(true);

    const withdrawn = await approving();
    withdrawn.memory.withdraw();
    await withdrawn.result;
    await withdrawn.memory.end();
    expect(withdrawn.memory.dropped()).toBe(false);
  });

  it('저장하려던 창을 취소하면 저장 뜻이 남고, 모두 지워 거두면 남지 않는다', async () => {
    const my = phone();
    my.options.cancel = true;
    const cancelled = my.request();
    await cancelled.offer(screen());
    await expect(cancelled.hold()).resolves.toBe(true);

    const erased = await holding();
    await removeSaved(erased.my.store, erased.memory);
    await expect(erased.result).resolves.toBe(false);
  });
});
