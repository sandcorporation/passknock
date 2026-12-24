// 보증: 등록된 휴대폰이 「이 종류의 이 공개 키를, 이 기기는 믿어도 된다」고 서명한 것.
import * as z from 'zod';
import { canonical, type Bytes } from './encoding.ts';
import { deviceIdOf, isSigningPublicKey, sign, verify } from './keys.ts';
import { PROTOCOL_VERSION } from './version.ts';

export const DeviceKind = z.enum(['phone', 'extension']);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** 고정해 둔 상대 */
export interface Peer {
  deviceId: string;
  kind: DeviceKind;
  publicKey: string;
}

export const Voucher = z.strictObject({
  v: z.literal(PROTOCOL_VERSION),
  /** 서명한 휴대폰의 기기 id */
  signerId: z.string().min(1).max(200),
  /** 보증하는 기기 */
  kind: DeviceKind,
  publicKey: z.string().min(1).max(200),
  /** 이 보증을 받아들일 기기의 id */
  to: z.string().min(1).max(200),
  signature: z.string().min(1).max(200),
});
export type Voucher = z.infer<typeof Voucher>;

/** GET /devices/vouchers */
export const Vouchers = z.object({ v: z.literal(PROTOCOL_VERSION), vouchers: z.array(Voucher) });

function voucherBytes(audience: string, { kind, publicKey, to }: Pick<Voucher, 'kind' | 'publicKey' | 'to'>): Bytes {
  return canonical('passknock/v1/vouch', audience, kind, publicKey, to);
}

export async function signVoucher(
  audience: string,
  subject: Pick<Peer, 'kind' | 'publicKey'>,
  to: string,
  signer: { deviceId: string; privateKey: CryptoKey },
): Promise<Voucher> {
  const body = { kind: subject.kind, publicKey: subject.publicKey, to };
  return {
    v: PROTOCOL_VERSION,
    signerId: signer.deviceId,
    ...body,
    signature: await sign(signer.privateKey, voucherBytes(audience, body)),
  };
}

export const verifyVoucher = (audience: string, voucher: Voucher, signerPublicKey: string): Promise<boolean> =>
  verify(signerPublicKey, voucher.signature, voucherBytes(audience, voucher));

/**
 * 승인하는 휴대폰이 새 기기와 이미 고정한 기기들을 서로 소개한다.
 * 확장끼리는 서로 믿을 일이 없어 뺀다.
 */
export async function introductions(
  audience: string,
  joiner: Peer,
  pinned: Peer[],
  signer: { deviceId: string; privateKey: CryptoKey },
): Promise<Voucher[]> {
  const others = pinned.filter((peer) => peer.deviceId !== joiner.deviceId && peer.deviceId !== signer.deviceId);
  const pairs = others.filter((peer) => joiner.kind === 'phone' || peer.kind === 'phone');
  return Promise.all(
    pairs.flatMap((peer) => [
      signVoucher(audience, joiner, peer.deviceId, signer),
      signVoucher(audience, peer, joiner.deviceId, signer),
    ]),
  );
}

/**
 * 받은 보증에서 새로 고정할 상대를 고른다. 서명자는 이미 고정한 휴대폰이어야 하고, 새로 고른 휴대폰의 보증도 이어 받는다.
 * 확장은 휴대폰만 고정한다.
 */
export async function trustedBy(
  audience: string,
  self: { deviceId: string; kind: DeviceKind },
  pinned: Peer[],
  vouchers: Voucher[],
): Promise<Peer[]> {
  const known = new Map(pinned.map((peer) => [peer.deviceId, peer]));
  const added: Peer[] = [];
  let waiting = vouchers.filter((voucher) => voucher.to === self.deviceId);
  for (let progressed = true; progressed; ) {
    progressed = false;
    const later: Voucher[] = [];
    for (const voucher of waiting) {
      const signer = known.get(voucher.signerId);
      if (signer?.kind !== 'phone') {
        later.push(voucher);
        continue;
      }
      if (self.kind === 'extension' && voucher.kind !== 'phone') continue;
      if (!(await verifyVoucher(audience, voucher, signer.publicKey))) continue;
      if (!(await isSigningPublicKey(voucher.publicKey))) continue;
      const deviceId = await deviceIdOf(voucher.publicKey);
      if (deviceId === self.deviceId || known.has(deviceId)) continue;
      const peer: Peer = { deviceId, kind: voucher.kind, publicKey: voucher.publicKey };
      known.set(deviceId, peer);
      added.push(peer);
      progressed = true;
    }
    waiting = later;
  }
  return added;
}
