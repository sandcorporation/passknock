// 페어링: 서로 확약값을 먼저 주고받은 뒤에야 키와 난수를 열고, 그 넷에서 확인 번호를 낸다.
// 서버는 중계만 한다. 확약을 받기 전에는 아무것도 열지 않으므로, 키를 바꿔치기한 서버는 확인 번호를 맞춰 볼 수 없다.
import * as z from 'zod';
import { canonical, toBase64Url } from './encoding.ts';
import { deviceIdOf, sha256 } from './keys.ts';
import { PROTOCOL_VERSION } from './version.ts';
import { DeviceKind, Voucher } from './voucher.ts';

/** 페어링을 시작하고 끝낼 때까지의 한도. 서버와 양쪽 기기가 각자 잰다. */
export const PAIRING_TTL_MS = 5 * 60_000;

const v = z.literal(PROTOCOL_VERSION);
const text = z.string().min(1).max(200);

export const Opening = z.strictObject({ publicKey: text, nonce: text });
export type Opening = z.infer<typeof Opening>;

/** 새로 들어오는 기기가 여는 값. 승인하는 쪽은 언제나 휴대폰이라 종류가 없다. */
export const JoinerOpening = Opening.extend({ kind: DeviceKind });
export type JoinerOpening = z.infer<typeof JoinerOpening>;

/** POST /pair, POST /api/pairing/:id/commit */
export const PairingCommit = z.strictObject({ v, commitment: text });
/** POST /pair/:id/reveal */
export const JoinerReveal = JoinerOpening.extend({ v });
/** POST /api/pairing/:id/reveal */
export const ApproverReveal = Opening.extend({ v });
/** POST /api/pairing/:id/approve. `approval` 은 새 기기를 그 기기 자신에게 보증한다. */
export const PairingApproval = z.strictObject({ v, approval: Voucher, vouchers: z.array(Voucher).max(200) });
export type PairingApproval = z.infer<typeof PairingApproval>;

export const PairingState = z.object({
  pairingId: text,
  joinerCommitment: text,
  /** 확약한 휴대폰 */
  approverId: text.optional(),
  approverCommitment: text.optional(),
  joiner: JoinerOpening.optional(),
  approver: Opening.optional(),
  status: z.enum(['open', 'approved', 'denied', 'cancelled']),
  approval: Voucher.optional(),
});
export type PairingState = z.infer<typeof PairingState>;

/** POST /pair 의 답 */
export const PairingStarted = z.object({ v, pairingId: text });
/** GET /pair/:id. `revision` 을 `after` 로 돌려주면 그 뒤에 바뀔 때까지 기다린다. */
export const JoinerView = z.object({ v, revision: z.number(), pairing: PairingState });
export type JoinerView = z.infer<typeof JoinerView>;
/** GET /api/pairing */
export const ApproverView = z.object({ v, revision: z.number(), pairing: PairingState.nullable() });
export type ApproverView = z.infer<typeof ApproverView>;

export const newNonce = (): string => toBase64Url(crypto.getRandomValues(new Uint8Array(32)));

export function joinerCommitment({ kind, publicKey, nonce }: JoinerOpening): Promise<string> {
  return sha256(canonical('passknock/v1/pair-commit-joiner', kind, publicKey, nonce));
}

export function approverCommitment({ publicKey, nonce }: Opening): Promise<string> {
  return sha256(canonical('passknock/v1/pair-commit-approver', publicKey, nonce));
}

/** 두 화면에 보일 여섯 자리. 서버가 고를 수 있는 값(페어링 id 등)은 넣지 않는다. */
export async function confirmationCode(audience: string, joiner: JoinerOpening, approver: Opening): Promise<string> {
  const bytes = canonical(
    'passknock/v1/pair-code',
    audience,
    joiner.kind,
    joiner.publicKey,
    joiner.nonce,
    approver.publicKey,
    approver.nonce,
  );
  const digest = new DataView(await crypto.subtle.digest('SHA-256', bytes));
  const number = String(digest.getUint32(0) * 0x10000 + digest.getUint16(4));
  const digits = number.slice(-6).padStart(6, '0');
  return `${digits.slice(0, 3)} ${digits.slice(3)}`;
}

export const peerOf = async <K extends DeviceKind>(kind: K, publicKey: string) => ({
  deviceId: await deviceIdOf(publicKey),
  kind,
  publicKey,
});
