// 새로 들어오는 기기(확장, 추가 휴대폰)의 짝짓기 순서.
import {
  approverCommitment,
  confirmationCode,
  joinerCommitment,
  JoinerView,
  newNonce,
  PAIRING_TTL_MS,
  PairingStarted,
  peerOf,
  type JoinerOpening,
  type PairingState,
} from './pairing.ts';
import { PROTOCOL_VERSION } from './version.ts';
import { verifyVoucher, type DeviceKind, type Peer } from './voucher.ts';

export type JoinFailure =
  | 'busy'
  | 'unreachable'
  /** 연 값이 확약이나 서명과 어긋난다. 누군가 중간에서 바꿨다. */
  | 'mismatch'
  /** 사용자가 번호가 다르다고 했다 */
  | 'different'
  | 'denied'
  | 'expired'
  | 'cancelled';

export type JoinResult = { ok: true; approver: Peer } | { ok: false; reason: JoinFailure };

export interface JoinDeps {
  /** 접속한 서버의 출처 */
  audience: string;
  self: { kind: DeviceKind; publicKey: string };
  fetch?: typeof fetch;
  after(ms: number, run: () => void): () => void;
  /** 사용자가 그만두거나 화면을 닫을 때 */
  signal?: AbortSignal;
  /** 서버가 짝짓기를 열었다. 화면을 잃으면 이 id 로 취소한다. */
  onStarted?(pairingId: string): void | Promise<void>;
  /** 확인 번호를 보이고, 사용자가 같다고 하면 참 */
  confirm(code: string): Promise<boolean>;
}

class Stopped extends Error {
  readonly reason: JoinFailure;

  constructor(reason: JoinFailure) {
    super(reason);
    this.reason = reason;
  }
}

/** 화면을 닫거나 새로 시작할 때 앞 짝짓기를 거둔다. */
export async function cancelPairing(audience: string, pairingId: string, send: typeof fetch = fetch): Promise<void> {
  await send(`${audience}/pair/${encodeURIComponent(pairingId)}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
    keepalive: true,
  }).catch(() => {});
}

/** 성공하면 고정할 승인 휴대폰을 준다. 고정은 부른 쪽이 한다. */
export async function joinPairing(deps: JoinDeps): Promise<JoinResult> {
  const { audience } = deps;
  const send = deps.fetch ?? fetch.bind(globalThis);
  const stop = new AbortController();
  const halt = (reason: JoinFailure) => stop.abort(new Stopped(reason));
  const cancelled = () => halt('cancelled');
  if (deps.signal?.aborted) return { ok: false, reason: 'cancelled' };
  deps.signal?.addEventListener('abort', cancelled);
  const cancelDeadline = deps.after(PAIRING_TTL_MS, () => halt('expired'));
  const stopped = new Promise<never>((_, reject) => {
    stop.signal.addEventListener('abort', () => reject(stop.signal.reason as Stopped));
  });
  stopped.catch(() => {});

  const post = (path: string, body: object) =>
    send(`${audience}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ v: PROTOCOL_VERSION, ...body }),
      signal: stop.signal,
    });

  let pairingId: string | undefined;
  try {
    const { kind, publicKey } = deps.self;
    const self = await peerOf(kind, publicKey);
    const opening: JoinerOpening = { kind, publicKey, nonce: newNonce() };
    const started = await post('/pair', { commitment: await joinerCommitment(opening) });
    if (started.status === 409) throw new Stopped('busy');
    if (!started.ok) throw new Stopped('unreachable');
    pairingId = PairingStarted.parse(await started.json()).pairingId;
    const path = `/pair/${encodeURIComponent(pairingId)}`;
    await deps.onStarted?.(pairingId);

    let revision: number | undefined;
    /** 처음 받은 확약만 믿는다. */
    let committed: string | undefined;
    let approverKey: string | undefined;
    let confirmed: Promise<boolean> | undefined;
    let approval: PairingState['approval'];

    while (!approval) {
      const query = revision === undefined ? '' : `?after=${revision}`;
      const response = await send(`${audience}${path}${query}`, { signal: stop.signal });
      if (response.status === 404) throw new Stopped('expired');
      if (!response.ok) throw new Stopped('unreachable');
      const view = JoinerView.parse(await response.json());
      revision = view.revision;
      const { pairing } = view;
      if (pairing.status === 'denied' || pairing.status === 'cancelled') throw new Stopped(pairing.status);

      if (!committed && pairing.approverCommitment) {
        committed = pairing.approverCommitment;
        const revealed = await post(`${path}/reveal`, opening);
        if (!revealed.ok) throw new Stopped('cancelled');
      }
      if (committed && !approverKey && pairing.approver) {
        if ((await approverCommitment(pairing.approver)) !== committed) throw new Stopped('mismatch');
        approverKey = pairing.approver.publicKey;
        const code = await confirmationCode(audience, opening, pairing.approver);
        confirmed = deps.confirm(code).then((same) => {
          if (!same) halt('different');
          return same;
        });
        confirmed.catch(() => halt('cancelled'));
      }
      if (pairing.status === 'approved') {
        if (!approverKey || !pairing.approval) throw new Stopped('mismatch');
        approval = pairing.approval;
      }
    }

    const approver = await peerOf('phone', approverKey!);
    const genuine =
      approval.signerId === approver.deviceId &&
      approval.kind === kind &&
      approval.publicKey === publicKey &&
      approval.to === self.deviceId &&
      (await verifyVoucher(audience, approval, approver.publicKey));
    if (!genuine) throw new Stopped('mismatch');
    await Promise.race([confirmed, stopped]);
    if (stop.signal.aborted) throw stop.signal.reason as Stopped;
    return { ok: true, approver };
  } catch (error) {
    // 멈춘 까닭이 있으면 그것이 이긴다. 끊긴 fetch 의 오류는 그 결과일 뿐이다.
    const cause: unknown = stop.signal.aborted ? stop.signal.reason : error;
    const reason = cause instanceof Stopped ? cause.reason : 'unreachable';
    if (pairingId && reason !== 'denied') await cancelPairing(audience, pairingId, send);
    return { ok: false, reason };
  } finally {
    cancelDeadline();
    deps.signal?.removeEventListener('abort', cancelled);
  }
}
