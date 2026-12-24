// 등록된 휴대폰이 새 기기를 승인하는 순서. 한 번의 확인은 사용자의 한 번의 누름에서 시작하고 저절로 다시 하지 않는다.
import type { DeviceCall } from './device-call.ts';
import { isSigningPublicKey } from './keys.ts';
import {
  approverCommitment,
  ApproverView,
  confirmationCode,
  joinerCommitment,
  newNonce,
  PAIRING_TTL_MS,
  peerOf,
  type Opening,
  type PairingState,
} from './pairing.ts';
import { PROTOCOL_VERSION } from './version.ts';
import { introductions, signVoucher, type Peer } from './voucher.ts';

export type ApproveFailure = 'unreachable' | 'mismatch' | 'expired' | 'cancelled';

export interface Review {
  code: string;
  joiner: Peer;
  /** `pinned` 는 새 기기에 소개할, 이 휴대폰이 고정한 기기들이다. 서버가 받으면 참. */
  approve(pinned: Peer[]): Promise<boolean>;
}

export type ReviewResult = { ok: true; review: Review } | { ok: false; reason: ApproveFailure };

export interface ReviewDeps {
  audience: string;
  self: { deviceId: string; publicKey: string; privateKey: CryptoKey };
  call: DeviceCall;
  /** 사용자가 고른 짝짓기. 여기의 확약만 믿는다. */
  pairing: PairingState;
  after(ms: number, run: () => void): () => void;
  signal?: AbortSignal;
}

export const pairingPath = (pairingId: string, action: string) =>
  `/api/pairing/${encodeURIComponent(pairingId)}/${action}`;

export async function denyPairing(call: DeviceCall, pairingId: string): Promise<void> {
  await call('POST', pairingPath(pairingId, 'deny'));
}

/** 확약을 내고, 새 기기가 연 값을 확약과 맞춘 뒤에야 내 값을 연다. */
export async function reviewPairing(deps: ReviewDeps): Promise<ReviewResult> {
  const { audience, self, call } = deps;
  const { pairingId, joinerCommitment: committed } = deps.pairing;
  const deadline = new AbortController();
  const cancelDeadline = deps.after(PAIRING_TTL_MS, () => deadline.abort());
  const stop = new AbortController();
  for (const source of [deps.signal, deadline.signal]) source?.addEventListener('abort', () => stop.abort());
  if (deps.signal?.aborted) stop.abort();
  const { signal } = stop;
  const fail = async (reason: ApproveFailure): Promise<ReviewResult> => {
    await denyPairing(call, pairingId).catch(() => {});
    return { ok: false, reason };
  };
  const post = (action: string, body: object) =>
    call('POST', pairingPath(pairingId, action), JSON.stringify({ v: PROTOCOL_VERSION, ...body }), signal);

  try {
    const opening: Opening = { publicKey: self.publicKey, nonce: newNonce() };
    if (!(await post('commit', { commitment: await approverCommitment(opening) })).ok) return await fail('cancelled');

    let revision: number | undefined;
    for (;;) {
      const query = revision === undefined ? '' : `?after=${revision}`;
      const response = await call('GET', `/api/pairing${query}`, '', signal);
      if (!response.ok) return await fail('unreachable');
      const view = ApproverView.parse(await response.json());
      revision = view.revision;
      const { pairing } = view;
      if (pairing?.pairingId !== pairingId || pairing.status !== 'open') return { ok: false, reason: 'cancelled' };
      if (!pairing.joiner) continue;

      const opened = pairing.joiner;
      if ((await joinerCommitment(opened)) !== committed) return await fail('mismatch');
      if (!(await isSigningPublicKey(opened.publicKey))) return await fail('mismatch');
      if (!(await post('reveal', opening)).ok) return await fail('cancelled');

      const joiner = await peerOf(opened.kind, opened.publicKey);
      const review: Review = {
        code: await confirmationCode(audience, opened, opening),
        joiner,
        async approve(pinned) {
          const approval = await signVoucher(audience, joiner, joiner.deviceId, self);
          const vouchers = await introductions(audience, joiner, pinned, self);
          const body = JSON.stringify({ v: PROTOCOL_VERSION, approval, vouchers });
          return (await call('POST', pairingPath(pairingId, 'approve'), body)).ok;
        },
      };
      return { ok: true, review };
    }
  } catch {
    return await fail(deadline.signal.aborted ? 'expired' : deps.signal?.aborted ? 'cancelled' : 'unreachable');
  } finally {
    cancelDeadline();
  }
}
