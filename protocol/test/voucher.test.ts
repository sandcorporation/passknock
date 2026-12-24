import { describe, expect, it } from 'vitest';
import {
  confirmationCode,
  deviceIdOf,
  generateSigningKey,
  introductions,
  newNonce,
  signVoucher,
  trustedBy,
  type DeviceKind,
} from '../src/index.ts';

const AUDIENCE = 'https://passknock.example.com';

async function device(kind: DeviceKind) {
  const pair = await generateSigningKey();
  return { ...pair, kind, deviceId: await deviceIdOf(pair.publicKey) };
}

const peer = ({ deviceId, kind, publicKey }: Awaited<ReturnType<typeof device>>) => ({ deviceId, kind, publicKey });

const devices = async () => ({
  first: await device('phone'),
  second: await device('phone'),
  third: await device('phone'),
  extension: await device('extension'),
});

describe('확인 번호', () => {
  it('두 쪽의 키·난수·종류와 서버 출처 가운데 하나만 달라도 바뀐다', async () => {
    const joiner = { kind: 'extension' as const, publicKey: 'J', nonce: newNonce() };
    const approver = { publicKey: 'A', nonce: newNonce() };
    const code = await confirmationCode(AUDIENCE, joiner, approver);
    expect(code).toMatch(/^\d{3} \d{3}$/);
    const others = await Promise.all([
      confirmationCode('https://other.example.com', joiner, approver),
      confirmationCode(AUDIENCE, { ...joiner, kind: 'phone' }, approver),
      confirmationCode(AUDIENCE, { ...joiner, publicKey: 'X' }, approver),
      confirmationCode(AUDIENCE, { ...joiner, nonce: newNonce() }, approver),
      confirmationCode(AUDIENCE, joiner, { ...approver, publicKey: 'X' }),
      confirmationCode(AUDIENCE, joiner, { ...approver, nonce: newNonce() }),
    ]);
    expect(others).not.toContain(code);
  });
});

describe('휴대폰의 보증', () => {
  it('승인하는 휴대폰이 새 휴대폰과 기존 기기를 서로 소개한다', async () => {
    const { first, second, extension } = await devices();
    const vouchers = await introductions(AUDIENCE, peer(second), [peer(extension)], first);

    // 새 휴대폰은 승인한 휴대폰을 확인 번호로 고정했고, 확장은 처음부터 첫 휴대폰만 안다.
    await expect(trustedBy(AUDIENCE, second, [peer(first)], vouchers)).resolves.toEqual([peer(extension)]);
    await expect(trustedBy(AUDIENCE, extension, [peer(first)], vouchers)).resolves.toEqual([peer(second)]);
  });

  it('보증으로 고정한 휴대폰의 보증도 이어 받는다', async () => {
    const { first, second, third, extension } = await devices();
    const vouchers = [
      await signVoucher(AUDIENCE, third, extension.deviceId, second),
      await signVoucher(AUDIENCE, second, extension.deviceId, first),
    ];
    await expect(trustedBy(AUDIENCE, extension, [peer(first)], vouchers)).resolves.toEqual([
      peer(second),
      peer(third),
    ]);
  });

  it('고정한 휴대폰이 이 기기에게 서명한 것만 받는다', async () => {
    const { first, second, third, extension } = await devices();
    const genuine = await signVoucher(AUDIENCE, second, extension.deviceId, first);
    const otherExtension = await device('extension');
    const rejected = [
      // 모든 휴대폰을 잃고 설치 코드로 새로 등록한 휴대폰
      await signVoucher(AUDIENCE, third, extension.deviceId, third),
      // 확장의 서명
      await signVoucher(AUDIENCE, third, extension.deviceId, otherExtension),
      // 다른 기기에게 한 보증, 다른 서버의 보증
      await signVoucher(AUDIENCE, second, otherExtension.deviceId, first),
      await signVoucher('https://other.example.com', second, extension.deviceId, first),
      // 서버가 키나 종류를 바꾼 보증
      { ...genuine, publicKey: third.publicKey },
      { ...genuine, kind: 'extension' as const },
      // 확장은 확장을 고정하지 않는다.
      await signVoucher(AUDIENCE, otherExtension, extension.deviceId, first),
    ];
    await expect(trustedBy(AUDIENCE, extension, [peer(first), peer(otherExtension)], rejected)).resolves.toEqual([]);
    await expect(trustedBy(AUDIENCE, extension, [peer(first)], [genuine])).resolves.toEqual([peer(second)]);
  });
});
