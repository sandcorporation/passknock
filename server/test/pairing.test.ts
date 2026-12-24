// 페어링의 바깥 경계: 실제 서버에 새 기기와 승인하는 휴대폰의 순서를 그대로 돌린다.
// 서버가 키를 바꿔치기하는 것은 오가는 JSON 을 고치는 중계로 흉내 낸다.
import { createECDH, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import {
  approverCommitment,
  ApproverView,
  deviceCall,
  deviceIdOf,
  generateSigningKey,
  joinerCommitment,
  joinPairing,
  newNonce,
  PAIRING_TTL_MS,
  reviewPairing,
  signVoucher,
  type DeviceCall,
  type DeviceKind,
  type JoinerView,
  type PairingState,
} from '@passknock/protocol';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp, type App } from '../src/app.ts';
import type { Clock } from '../src/clock.ts';
import { Database } from '../src/db.ts';

const PUBLIC_URL = 'https://passknock.example.com';

function fakeClock() {
  let now = 1_800_000_000_000;
  const timers = new Set<{ at: number; run: () => void }>();
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const timer of [...timers]) {
      if (timer.at <= now && timers.delete(timer)) timer.run();
    }
  };
  return { clock, advance, timers };
}

async function device(kind: DeviceKind) {
  const pair = await generateSigningKey();
  return { ...pair, kind, deviceId: await deviceIdOf(pair.publicKey) };
}

type Device = Awaited<ReturnType<typeof device>>;

let time: ReturnType<typeof fakeClock>;
let db: Database;
let app: App;
let port: number;
let phone: Device;
/** 알림이 나간 구독 주소 */
let pushed: string[];

const FIRST_PHONE = 'https://push.example.com/send/first';

beforeEach(async () => {
  time = fakeClock();
  db = new Database(':memory:');
  phone = await device('phone');
  await db.addDevice('phone', phone.publicKey, time.clock.now());
  const p256dh = createECDH('prime256v1').generateKeys().toString('base64url');
  db.putPushSubscription(phone.deviceId, { endpoint: FIRST_PHONE, p256dh, auth: randomBytes(16).toString('base64url') });
  pushed = [];
  const pushTransport = ({ endpoint }: { endpoint: string }) => {
    pushed.push(endpoint);
    return Promise.resolve(201);
  };
  app = createApp({ db, publicUrl: PUBLIC_URL, clock: time.clock, pushTransport });
  await once(app.server.listen(0), 'listening');
  port = (app.server.address() as AddressInfo).port;
});

afterEach(async () => {
  await app.close();
  db.close();
});

const after = (ms: number, run: () => void) => time.clock.after(ms, run);

/** 서버가 오가는 페어링 상태를 바꾼다. */
type Tamper = (pairing: PairingState, to: 'joiner' | 'approver') => PairingState;

function relay(tamper: Tamper = (pairing) => pairing): typeof fetch {
  return async (input, init) => {
    const url = new URL(input as string);
    const response = await fetch(`http://127.0.0.1:${port}${url.pathname}${url.search}`, init);
    const to = url.pathname.startsWith('/api/pairing') ? 'approver' : 'joiner';
    if (init?.method === 'POST' || !response.ok) return response;
    const view = (await response.json()) as JoinerView;
    return Response.json(view.pairing ? { ...view, pairing: tamper(view.pairing, to) } : view);
  };
}

const callAs = (signer: Device, send = relay()) =>
  deviceCall(PUBLIC_URL, signer, { fetch: send, now: () => time.clock.now() });

/** 휴대폰에 보이는 열린 페어링 */
async function offered(call: DeviceCall): Promise<PairingState> {
  let query = '';
  for (;;) {
    const view = ApproverView.parse(await (await call('GET', `/api/pairing${query}`)).json());
    if (view.pairing?.status === 'open') return view.pairing;
    query = `?after=${view.revision}`;
  }
}

/** 새 기기가 페어링을 시작하고, 휴대폰이 「번호 확인」을 누른 상태까지 */
async function begin(joiner: Device, tamper?: Tamper) {
  const send = relay(tamper);
  let answer: (same: boolean) => void = () => {};
  let show: (code: string) => void = () => {};
  const shown = new Promise<string>((resolve) => (show = resolve));
  const joined = joinPairing({
    audience: PUBLIC_URL,
    self: joiner,
    fetch: send,
    after,
    confirm: (code) => {
      show(code);
      return new Promise((resolve) => (answer = resolve));
    },
  });
  const call = callAs(phone, send);
  const pairing = await offered(call);
  const reviewed = reviewPairing({ audience: PUBLIC_URL, self: phone, call, pairing, after });
  return { joined, shown, reviewed, pairingId: pairing.pairingId, answer: (same: boolean) => answer(same) };
}

async function approved(joiner: Device) {
  const run = await begin(joiner);
  const result = await run.reviewed;
  if (!result.ok) throw new Error(result.reason);
  await run.shown;
  run.answer(true);
  await expect(result.review.approve([])).resolves.toBe(true);
  return run.joined;
}

const registered = (joiner: Device) => db.device(joiner.deviceId)?.kind;

describe('확인 번호 페어링', () => {
  it.each(['extension', 'phone'] as const)('%s 는 두 화면의 번호가 같고 승인하면 등록된다', async (kind) => {
    const joiner = await device(kind);
    const run = await begin(joiner);
    const result = await run.reviewed;
    if (!result.ok) throw new Error(result.reason);
    await expect(run.shown).resolves.toBe(result.review.code);
    expect(registered(joiner)).toBeUndefined();

    run.answer(true);
    await expect(result.review.approve([])).resolves.toBe(true);
    await expect(run.joined).resolves.toEqual({
      ok: true,
      approver: { deviceId: phone.deviceId, kind: 'phone', publicKey: phone.publicKey },
    });
    expect(registered(joiner)).toBe(kind);
    // 새 휴대폰만 앞 휴대폰에 알린다.
    expect(pushed).toEqual(kind === 'phone' ? [FIRST_PHONE] : []);
  });

  it('이미 등록된 휴대폰을 다시 연결하면 알리지 않는다', async () => {
    const joiner = await device('phone');
    await db.addDevice('phone', joiner.publicKey, time.clock.now());
    await expect(approved(joiner)).resolves.toMatchObject({ ok: true });
    expect(pushed).toEqual([]);
  });

  it('서버가 새 기기의 키를 바꿔치기하면 휴대폰이 확약 검사에서 멈춘다', async () => {
    const [joiner, intruder] = [await device('extension'), await device('extension')];
    const run = await begin(joiner, (pairing, to) =>
      to === 'approver' && pairing.joiner
        ? { ...pairing, joiner: { ...pairing.joiner, publicKey: intruder.publicKey } }
        : pairing,
    );
    await expect(run.reviewed).resolves.toEqual({ ok: false, reason: 'mismatch' });
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'denied' });
    expect([registered(joiner), registered(intruder)]).toEqual([undefined, undefined]);
  });

  it('서버가 휴대폰의 키를 바꿔치기하면 새 기기가 확약 검사에서 멈춘다', async () => {
    const intruder = await device('phone');
    const run = await begin(await device('extension'), (pairing, to) =>
      to === 'joiner' && pairing.approver
        ? { ...pairing, approver: { ...pairing.approver, publicKey: intruder.publicKey } }
        : pairing,
    );
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'mismatch' });
  });

  it('서버가 확약까지 바꿔 양쪽에 다른 기기 행세를 하면 두 번호가 달라진다', async () => {
    const [joiner, fakeJoiner, fakePhone] = [await device('extension'), await device('extension'), await device('phone')];
    const toPhone = { kind: 'extension' as const, publicKey: fakeJoiner.publicKey, nonce: newNonce() };
    const toJoiner = { publicKey: fakePhone.publicKey, nonce: newNonce() };
    const committed = {
      approver: { joinerCommitment: await joinerCommitment(toPhone) },
      joiner: { approverCommitment: await approverCommitment(toJoiner) },
    };
    const run = await begin(joiner, (pairing, to) => ({
      ...pairing,
      ...(to === 'approver' && { ...committed.approver, ...(pairing.joiner && { joiner: toPhone }) }),
      ...(to === 'joiner' &&
        pairing.approverCommitment && { ...committed.joiner, ...(pairing.approver && { approver: toJoiner }) }),
    }));
    const result = await run.reviewed;
    if (!result.ok) throw new Error(result.reason);
    await expect(run.shown).resolves.not.toBe(result.review.code);
    run.answer(false);
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'different' });
  });

  it('서버가 승인 서명을 지어내면 새 기기가 받지 않는다', async () => {
    const [joiner, intruder] = [await device('extension'), await device('phone')];
    const forged = await signVoucher(PUBLIC_URL, joiner, joiner.deviceId, intruder);
    const run = await begin(joiner, (pairing, to) =>
      to === 'joiner' && pairing.approver ? { ...pairing, status: 'approved', approval: forged } : pairing,
    );
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'mismatch' });
  });

  it('새 기기에서 번호를 확인하기 전에는 승인이 와도 끝나지 않는다', async () => {
    const run = await begin(await device('extension'));
    const result = await run.reviewed;
    if (!result.ok) throw new Error(result.reason);
    await run.shown;
    await result.review.approve([]);
    run.answer(false);
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'different' });
  });
});

describe('승인은 등록된 휴대폰의 서명으로만', () => {
  /** 양쪽이 값을 다 연, 승인만 남은 페어링 */
  async function awaitingApproval() {
    const joiner = await device('extension');
    const run = await begin(joiner);
    await run.reviewed;
    await run.shown;
    const path = `/api/pairing/${run.pairingId}/approve`;
    const body = async (signer: Device) =>
      JSON.stringify({ v: 1, approval: await signVoucher(PUBLIC_URL, joiner, joiner.deviceId, signer), vouchers: [] });
    return { joiner, path, body };
  }

  it('서명 없는 호출, 모르는 기기, 확장의 서명, 남의 서명이 든 승인은 거절한다', async () => {
    const { joiner, path, body } = await awaitingApproval();
    const extension = await device('extension');
    await db.addDevice('extension', extension.publicKey, time.clock.now());
    const stranger = await device('phone');

    const unsigned = await relay()(`${PUBLIC_URL}${path}`, { method: 'POST', body: await body(phone) });
    expect(unsigned.status).toBe(401);
    for (const signer of [stranger, extension, { ...stranger, deviceId: phone.deviceId }]) {
      expect((await callAs(signer)('POST', path, await body(signer))).status).toBe(401);
    }
    // 호출은 등록된 휴대폰이 서명해도 승인 서명이 다른 키면 받지 않는다.
    expect((await callAs(phone)('POST', path, await body(stranger))).status).toBe(400);
    expect(registered(joiner)).toBeUndefined();

    expect((await callAs(phone)('POST', path, await body(phone))).status).toBe(204);
  });

  it('확약한 휴대폰이 아니면 승인하지 못한다', async () => {
    const { joiner, path, body } = await awaitingApproval();
    const other = await device('phone');
    await db.addDevice('phone', other.publicKey, time.clock.now());
    expect((await callAs(other)('POST', path, await body(other))).status).toBe(409);
    expect(registered(joiner)).toBeUndefined();
  });
});

describe('페어링은 하나이고 시간 한도가 있다', () => {
  const start = (contentType = 'application/json') =>
    relay()(`${PUBLIC_URL}/pair`, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body: JSON.stringify({ v: 1, commitment: 'c' }),
    });

  it('끝나지 않은 페어링이 있으면 새로 열지 않고, 거두면 열린다', async () => {
    const first = await start();
    const { pairingId } = (await first.json()) as { pairingId: string };
    expect((await start()).status).toBe(409);
    const cancel = { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' };
    expect((await relay()(`${PUBLIC_URL}/pair/${pairingId}/cancel`, cancel)).status).toBe(204);
    expect((await start()).status).toBe(201);
  });

  it('다른 출처의 폼이 보낼 수 있는 꼴은 받지 않는다', async () => {
    expect((await start('text/plain')).status).toBe(415);
  });

  it('한도가 지나면 양쪽 다 expired 이고 자리가 빈다', async () => {
    const run = await begin(await device('extension'));
    await run.shown;
    time.advance(PAIRING_TTL_MS);
    await expect(run.joined).resolves.toEqual({ ok: false, reason: 'expired' });
    await expect((await callAs(phone)('GET', '/api/pairing')).json()).resolves.toMatchObject({ pairing: null });
    expect((await start()).status).toBe(201);
  });

  it('서버를 닫으면 긴 대기의 타이머가 남지 않는다', async () => {
    const view = ApproverView.parse(await (await callAs(phone)('GET', '/api/pairing')).json());
    const armed = new Promise<void>((resolve) => {
      const arm = time.clock.after.bind(time.clock);
      time.clock.after = (ms, run) => {
        const cancel = arm(ms, run);
        resolve();
        return cancel;
      };
    });
    void callAs(phone)('GET', `/api/pairing?after=${view.revision}`).catch(() => {});
    await armed;
    await app.close();
    expect(time.timers.size).toBe(0);
  });

  it('새 기기가 모두 정상으로 끝나면 자리가 빈다', async () => {
    await expect(approved(await device('extension'))).resolves.toMatchObject({ ok: true });
    expect((await start()).status).toBe(201);
  });
});
