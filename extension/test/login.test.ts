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
};

async function device() {
  const pair = await generateSigningKey();
  return { ...pair, deviceId: await deviceIdOf(pair.publicKey) };
}

/** `views` 는 inspect 가 차례로 줄 모습이다. 다 쓰면 마지막 것을 되풀이한다. */
async function setup(views: PageView[] = [VIEW], whileOpening?: (logins: ReturnType<typeof createLogins>) => unknown) {
  const sent: ExtensionMessage[] = [];
  const submitted: FieldValues[] = [];
  const tab = { closed: false };
  let now = 1_000;
  let reported = () => {};
  let expire = () => {};
  const extension = await device();
  const phone = await device();
  const logins = createLogins({
    browser: {
      open: () =>
        Promise.resolve({
          inspect: () => Promise.resolve(views.length > 1 ? views.shift() : views[0]),
          submit: (_documentId, _expected, values) => Promise.resolve(submitted.push(values) > 0),
          close: () => Promise.resolve(void (tab.closed = true)),
        }),
    },
    send: (message) => {
      sent.push(message);
      reported();
    },
    deviceKey: () => Promise.resolve(extension),
    pinnedPublicKey: (id) => Promise.resolve(id === phone.deviceId ? phone.publicKey : undefined),
    now: () => now,
    after: (_ms, run) => {
      expire = run;
      return () => {};
    },
  });
  const opening = logins.open({ requestId: 'r1', url: 'https://login.example.com/', expiresAt: 601_000 });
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

function signedRequest(sent: ExtensionMessage[]): SignedRequest {
  const message = sent[0];
  if (message?.type !== 'login.request') throw new Error('no request');
  return message.request;
}

async function answer({ logins, sent, phone }: Setup, signer = phone) {
  const sealed = await sealAnswer(signedRequest(sent).bundle, { username: 'u', password: 'p' }, signer);
  await logins.answer('r1', sealed);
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
