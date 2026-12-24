// 확장의 로그인 순서를 가짜 탭으로 돌린다.
import {
  deviceIdOf,
  generateSigningKey,
  sealAnswer,
  type ExtensionMessage,
  type FieldValues,
  type SignedRequest,
} from '@passknock/protocol';
import { describe, expect, it } from 'vitest';
import type { PageView } from '../src/browser.ts';
import { createLogins } from '../src/login.ts';

const VIEW: PageView = {
  documentId: 'DOC-1',
  origin: 'https://login.example.com',
  fieldKinds: ['username', 'password'],
  formOrigin: 'https://login.example.com',
  hasButton: true,
  screen: 'login-form',
};

async function device() {
  const pair = await generateSigningKey();
  return { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
}

/** `views` 는 inspect 가 차례로 줄 모습이다. 다 쓰면 마지막 것을 되풀이한다. */
/** 로그인한 뒤의 화면 */
const DONE_VIEW: PageView = { ...VIEW, documentId: 'DOC-DONE', fieldKinds: [], hasButton: false };

/** `after` 는 submit 이 차례로 줄 다음 화면이다. */
async function setup(
  views: PageView[] = [VIEW],
  whileOpening?: (logins: ReturnType<typeof createLogins>) => unknown,
  {
    after = [DONE_VIEW],
    url = 'https://login.example.com/',
    localhost = false,
    outdated = false,
  }: { after?: (PageView | 'button_disabled' | undefined)[]; url?: string; localhost?: boolean; outdated?: boolean } = {},
) {
  const sent: ExtensionMessage[] = [];
  const submitted: FieldValues[] = [];
  const tab = { closed: false, opened: 0 };
  let now = 1_000;
  let reported = () => {};
  let expire = () => {};
  const extension = await device();
  const phone = await device();
  const logins = createLogins({
    browser: {
      open: () => {
        tab.opened++;
        return Promise.resolve({
          inspect: () => Promise.resolve(views.length > 1 ? views.shift() : views[0]),
          submit: (_documentId, _expected, values) => {
            submitted.push(values);
            const next = after.shift();
            // 그 뒤의 inspect 는 넘어간 화면을 본다.
            if (typeof next === 'object') views = [next];
            return Promise.resolve(next);
          },
          close: () => Promise.resolve(void (tab.closed = true)),
        });
      },
    },
    send: (message) => {
      sent.push(message);
      reported();
    },
    serverOutdated: () => outdated,
    deviceKey: () => Promise.resolve(extension),
    pinnedPublicKey: (id) => Promise.resolve(id === phone.deviceId ? phone.publicKey : undefined),
    allowLocalhost: () => Promise.resolve(localhost),
    now: () => now,
    after: (_ms, run) => {
      expire = run;
      return () => {};
    },
  });
  const opening = logins.open({ requestId: 'r1', url, expiresAt: 601_000 });
  await whileOpening?.(logins);
  await opening;
  /** 만료 시각이 된 것으로 하고, 다음 알림이 나갈 때까지 기다린다. */
  const expireNow = () =>
    new Promise<void>((resolve) => {
      reported = resolve;
      expire();
    });
  const passExpiry = () => void (now = 601_000);
  return { logins, sent, submitted, tab, phone, expireNow, passExpiry };
}

type Setup = Awaited<ReturnType<typeof setup>>;

const requests = (sent: ExtensionMessage[]): SignedRequest[] =>
  sent.flatMap((m) => (m.type === 'login.request' ? [m.request] : []));

/** 지금 화면의 요청 */
function signedRequest(sent: ExtensionMessage[]): SignedRequest {
  const request = requests(sent).at(-1);
  if (!request) throw new Error('no request');
  return request;
}

const VALUES = { username: 'u', password: 'p', code: '123456' };

/** 그 화면이 묻는 칸만 답한다. */
const sealFor = ({ bundle }: SignedRequest, signer: Setup['phone']) =>
  sealAnswer(bundle, Object.fromEntries(bundle.fieldKinds.map((kind) => [kind, VALUES[kind]])), signer);

async function answer({ logins, sent, phone }: Setup, signer = phone) {
  await logins.answer('r1', await sealFor(signedRequest(sent), signer));
}

const last = (sent: ExtensionMessage[]) => sent.at(-1);

describe('전용 탭 로그인', () => {
  it('같은 문서면 풀어 입력하고 탭을 닫은 뒤 submitted', async () => {
    const run = await setup();
    expect(signedRequest(run.sent).bundle).toMatchObject({ origin: VIEW.origin, documentId: 'DOC-1' });
    await answer(run);
    expect(run.submitted).toEqual([{ username: 'u', password: 'p' }]);
    expect(run.tab.closed).toBe(true);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
  });

  const moved: [string, Partial<PageView>][] = [
    ['문서', { documentId: 'DOC-2' }],
    ['출처', { origin: 'https://evil.example.com' }],
    ['폼 전송 출처', { formOrigin: 'https://evil.example.com' }],
    ['칸', { fieldKinds: ['password'] }],
  ];

  it.each(moved)('풀기 직전에 %s 가 바뀌었으면 넣지 않는다', async (_, change) => {
    const run = await setup([VIEW, { ...VIEW, ...change }]);
    await answer(run);
    expect(run.submitted).toEqual([]);
    expect(run.tab.closed).toBe(true);
    expect(last(run.sent)).toMatchObject({ status: 'failed' });
  });

  it('입력 직전에 문서가 바뀌었으면 넣지 않는다', async () => {
    const run = await setup([VIEW, VIEW, { ...VIEW, documentId: 'DOC-2' }]);
    await answer(run);
    expect(run.submitted).toEqual([]);
    expect(last(run.sent)).toMatchObject({ status: 'failed' });
  });

  it('고정하지 않은 휴대폰의 답은 넣지 않는다', async () => {
    const run = await setup();
    await answer(run, await device());
    expect(run.submitted).toEqual([]);
    expect(last(run.sent)).toMatchObject({ status: 'failed' });
  });

  it('만료되면 탭을 닫는다', async () => {
    const run = await setup();
    await run.expireNow();
    expect(run.tab.closed).toBe(true);
    expect(last(run.sent)).toMatchObject({ status: 'expired' });
  });

  it('서버가 끝낸 요청은 탭을 닫고 늦게 온 답을 넣지 않는다', async () => {
    const run = await setup();
    await run.logins.cancel('r1');
    expect(run.tab.closed).toBe(true);
    await answer(run);
    expect(run.submitted).toEqual([]);
  });

  it('임시 키가 없는 요청의 답은 failed 다', async () => {
    const run = await setup();
    const sealed = await sealAnswer(signedRequest(run.sent).bundle, { username: 'u', password: 'p' }, run.phone);
    await run.logins.answer('lost', sealed);
    expect(last(run.sent)).toMatchObject({ requestId: 'lost', status: 'failed' });
  });

  const unusable: [string, Partial<PageView>][] = [
    ['no_fields', { fieldKinds: [] }],
    ['no_button', { hasButton: false }],
  ];

  it.each(unusable)('%s 면 unsupported 로 닫는다', async (reason, change) => {
    const run = await setup([{ ...VIEW, ...change }]);
    expect(run.tab.closed).toBe(true);
    expect(last(run.sent)).toMatchObject({ status: 'unsupported', reason });
  });
});

describe('오래된 서버', () => {
  it('탭을 열지 않고 server_outdated 로 끝내며, 다시 붙으면 다시 알린다', async () => {
    const run = await setup([VIEW], undefined, { outdated: true });
    const failed = { v: 1, type: 'login.status', requestId: 'r1', status: 'failed', reason: 'server_outdated' };
    expect([run.tab.opened, run.sent]).toEqual([0, [failed]]);
    run.logins.resend();
    expect(run.sent).toEqual([failed, failed]);
  });
});

describe('서버에서 끝난 요청', () => {
  it('서명한 뒤에 취소하면 탭을 닫고 더 알리지 않는다', async () => {
    const run = await setup();
    await run.logins.cancel('r1');
    expect(run.tab.closed).toBe(true);
    expect(run.sent).toHaveLength(1);
    expect(run.logins.holding()).toEqual([]);
  });

  it('탭을 여는 중에 취소해도 열린 탭을 닫는다', async () => {
    const run = await setup([VIEW], (logins) => logins.cancel('r1'));
    expect(run.tab.closed).toBe(true);
    expect(run.sent).toEqual([]);
  });
});

describe('다시 붙은 뒤', () => {
  it('답을 기다리는 요청을 다시 올린다', async () => {
    const run = await setup();
    expect(run.logins.holding()).toEqual(['r1']);
    run.logins.resend();
    expect(run.sent).toEqual([run.sent[0], run.sent[0]]);
  });

  it('끝난 요청은 만료까지 끝 상태를 다시 알린다', async () => {
    const run = await setup();
    await answer(run);
    run.sent.length = 0;
    expect(run.logins.holding()).toEqual(['r1']);
    run.logins.resend();
    expect(run.sent).toEqual([{ v: 1, type: 'login.status', requestId: 'r1', status: 'submitted' }]);

    run.passExpiry();
    run.sent.length = 0;
    expect(run.logins.holding()).toEqual([]);
    run.logins.resend();
    expect(run.sent).toEqual([]);
  });
});

const screen = (documentId: string, fieldKinds: PageView['fieldKinds'], origin = VIEW.origin): PageView => ({
  documentId,
  origin,
  fieldKinds,
  formOrigin: origin,
  hasButton: true,
  screen: fieldKinds.includes('username') ? 'id-form' : '',
});

const ID = screen('DOC-1', ['username']);
const PASSWORD = screen('DOC-2', ['password']);
const CODE = screen('DOC-3', ['code']);

describe('여러 화면', () => {
  it('화면마다 새 문서와 새 임시 키로 서명해 묻고, 더 물을 칸이 없으면 submitted', async () => {
    const run = await setup([ID], undefined, { after: [PASSWORD, CODE, DONE_VIEW] });
    for (let i = 0; i < 3; i++) await answer(run);
    const bundles = requests(run.sent).map((r) => r.bundle);
    expect(bundles.map((b) => [b.documentId, b.fieldKinds])).toEqual([
      ['DOC-1', ['username']],
      ['DOC-2', ['password']],
      ['DOC-3', ['code']],
    ]);
    expect(new Set(bundles.map((b) => b.ephemeralKey)).size).toBe(3);
    expect(run.submitted).toEqual([{ username: 'u' }, { password: 'p' }, { code: '123456' }]);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
    expect(run.tab.closed).toBe(true);
  });

  it('같은 문서의 다음 단계도 새 묶음으로 묻는다', async () => {
    const next = { ...CODE, documentId: 'DOC-1' };
    const run = await setup([ID], undefined, { after: [next] });
    await answer(run);
    expect(requests(run.sent).map((r) => r.bundle.documentId)).toEqual(['DOC-1', 'DOC-1']);
    expect(run.tab.closed).toBe(false);
  });

  it('앞 화면의 답은 다음 화면에 넣지 않는다', async () => {
    const run = await setup([ID], undefined, { after: [screen('DOC-2', ['username', 'password'])] });
    const first = await sealFor(signedRequest(run.sent), run.phone);
    await run.logins.answer('r1', first);
    await run.logins.answer('r1', first);
    expect(run.submitted).toEqual([{ username: 'u' }]);
    expect(last(run.sent)).toMatchObject({ status: 'failed' });
  });

  it('다음 화면을 기다리는 요청도 다시 붙으면 그 화면을 올린다', async () => {
    const run = await setup([ID], undefined, { after: [PASSWORD] });
    await answer(run);
    run.sent.length = 0;
    run.logins.resend();
    expect(requests(run.sent).map((r) => r.bundle.documentId)).toEqual(['DOC-2']);
  });

  /** 처음 화면과, 거절 한 번에 답하는 화면마다 그 뒤에 오는 화면 */
  const refusals: [string, PageView, PageView[]][] = [
    ['비밀번호를 다시 묻는다', VIEW, [{ ...VIEW, documentId: 'DOC-2' }]],
    ['처음의 아이디 화면으로 되돌린다', ID, [PASSWORD, ID]],
    ['아이디를 다시 묻는다', ID, [ID]],
    ['다음 화면에서 비밀번호를 다시 묻는다', PASSWORD, [CODE, PASSWORD]],
  ];

  it.each(refusals)('%s: 두 번은 탭을 두고 다시 묻고 세 번째에 rejected 로 닫는다', async (_, first, round) => {
    const after = [...round, ...round, ...round];
    const answers = after.length;
    const run = await setup([first], undefined, { after });
    for (let i = 1; i < answers; i++) await answer(run);
    expect(run.tab.closed).toBe(false);
    expect(run.sent.every((m) => m.type === 'login.request')).toBe(true);

    await answer(run);
    expect(last(run.sent)).toMatchObject({ status: 'rejected' });
    expect(requests(run.sent)).toHaveLength(answers);
    expect(run.tab.closed).toBe(true);
  });

  const retries = (sent: ExtensionMessage[]) => requests(sent).map((r) => r.bundle.retriesLeft);

  it('다시 묻는 아이디·비밀번호 화면에만 남은 횟수를 달고 화면마다 새 임시 키를 쓴다', async () => {
    const after = [PASSWORD, ID, PASSWORD, ID, PASSWORD, CODE, CODE, DONE_VIEW];
    const run = await setup([ID], undefined, { after });
    for (let i = 0; i < 8; i++) await answer(run);
    expect(retries(run.sent)).toEqual([undefined, undefined, 2, 2, 1, 1, undefined, undefined]);
    expect(new Set(requests(run.sent).map((r) => r.bundle.ephemeralKey)).size).toBe(8);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
  });

  it('다시 낼 때는 앞에 낸 칸을 잊고, 처음 아이디를 물은 화면은 기억한다', async () => {
    // 되돌아온 뒤의 비밀번호 화면은 거절이 아니고, 다른 아이디 칸은 뉴스레터처럼 본다.
    const after = [PASSWORD, ID, PASSWORD, { ...ID, screen: 'newsletter' }];
    const run = await setup([ID], undefined, { after });
    for (let i = 0; i < 4; i++) await answer(run);
    expect(requests(run.sent)).toHaveLength(4);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
  });

  it('등록 도메인이 바뀌어도 횟수는 요청 하나에 하나이고, 거절하지 않은 도메인에는 달지 않는다', async () => {
    const other = screen('DOC-3', ['password'], 'https://id.example.net');
    const run = await setup([VIEW], undefined, { after: [{ ...VIEW, documentId: 'DOC-2' }, other, other, other] });
    for (let i = 0; i < 4; i++) await answer(run);
    expect(retries(run.sent)).toEqual([undefined, 2, undefined, 1]);
    expect(last(run.sent)).toMatchObject({ status: 'rejected' });
  });

  it('인증번호를 다시 물으면 거절이 아니라 다시 입력받는다', async () => {
    const run = await setup([CODE], undefined, { after: [{ ...CODE, documentId: 'DOC-4' }, DONE_VIEW] });
    await answer(run);
    expect(requests(run.sent)).toHaveLength(2);
    await answer(run);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
  });

  it('등록 도메인이 바뀌어 비밀번호를 물으면 거절이 아니라 새 출처로 묻는다', async () => {
    const other = screen('DOC-2', ['password'], 'https://id.example.net');
    const run = await setup([VIEW], undefined, { after: [other] });
    await answer(run);
    expect(signedRequest(run.sent).bundle.origin).toBe('https://id.example.net');
    expect(run.submitted).toHaveLength(1);
  });

  it('비밀번호를 낸 뒤의 다른 아이디 칸은 더 묻지 않고 submitted 다', async () => {
    const run = await setup([VIEW], undefined, { after: [{ ...ID, screen: 'newsletter' }] });
    await answer(run);
    expect(last(run.sent)).toMatchObject({ status: 'submitted' });
    expect(requests(run.sent)).toHaveLength(1);
  });

  it('단추가 켜지지 않아 누르지 못하면 까닭을 붙여 failed 다', async () => {
    const run = await setup([VIEW], undefined, { after: ['button_disabled'] });
    await answer(run);
    expect(last(run.sent)).toMatchObject({ status: 'failed', reason: 'button_disabled' });
    expect(run.tab.closed).toBe(true);
  });

  it('누른 뒤의 화면을 보지 못하면 failed 다', async () => {
    const run = await setup([VIEW], undefined, { after: [undefined] });
    await answer(run);
    expect(last(run.sent)).toMatchObject({ status: 'failed' });
  });

  const after: [string, Partial<PageView>, object][] = [
    ['캡차', { blocker: 'captcha' }, { status: 'unsupported', reason: 'captcha' }],
    ['패스키', { ...DONE_VIEW, blocker: 'passkey' }, { status: 'unsupported', reason: 'passkey' }],
    ['칸 없는 화면의 iframe', { ...DONE_VIEW, blocker: 'iframe' }, { status: 'submitted' }],
    ['단추 없는 다음 칸', { ...CODE, hasButton: false }, { status: 'unsupported', reason: 'no_button' }],
    [
      'http 로 넘어간 다음 칸',
      screen('DOC-2', ['code'], 'http://login.example.com'),
      { status: 'unsupported', reason: 'insecure_address' },
    ],
    [
      'http 로 보내는 폼',
      { ...CODE, formOrigin: 'http://login.example.com' },
      { status: 'unsupported', reason: 'insecure_address' },
    ],
  ];

  it.each(after)('누른 뒤 %s', async (_, change, status) => {
    const run = await setup([VIEW], undefined, { after: [{ ...VIEW, documentId: 'DOC-2', ...change }] });
    await answer(run);
    expect(last(run.sent)).toMatchObject(status);
    expect(requests(run.sent)).toHaveLength(1);
    expect(run.tab.closed).toBe(true);
  });
});

describe('넣지 않는 주소', () => {
  const refused = { status: 'unsupported', reason: 'insecure_address' };

  it.each(['http://login.example.com/', 'https://192.0.2.1/', 'http://localhost:8080/'])(
    '%s 는 탭을 열지 않는다',
    async (url) => {
      const run = await setup([VIEW], undefined, { url });
      expect(run.tab.opened).toBe(0);
      expect(last(run.sent)).toMatchObject(refused);
    },
  );

  it.each(['https://192.0.2.1', 'http://login.example.com', 'http://localhost:8080'])(
    '이동이 끝난 문서가 %s 면 묻지 않고 닫는다',
    async (origin) => {
      const run = await setup([screen('DOC-1', ['password'], origin)]);
      expect(requests(run.sent)).toEqual([]);
      expect(last(run.sent)).toMatchObject(refused);
      expect(run.tab.closed).toBe(true);
    },
  );

  it('개발 설정을 켜면 localhost 를 받는다', async () => {
    const origin = 'http://login.localhost:8080';
    const run = await setup([screen('DOC-1', ['password'], origin)], undefined, { url: origin, localhost: true });
    expect(signedRequest(run.sent).bundle.origin).toBe(origin);
  });
});

describe('막는 화면', () => {
  it.each(['captcha', 'passkey', 'iframe'] as const)('%s 면 까닭과 함께 unsupported 다', async (blocker) => {
    const run = await setup([{ ...VIEW, fieldKinds: blocker === 'captcha' ? VIEW.fieldKinds : [], blocker }]);
    expect(last(run.sent)).toMatchObject({ status: 'unsupported', reason: blocker });
    expect(run.tab.closed).toBe(true);
  });
});
