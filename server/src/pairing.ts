// 짝짓기 중계. 메모리에 하나만 두고, 한도가 지나면 버린다. 값이 옳은지는 양쪽 기기가 판단한다.
import { randomBytes } from 'node:crypto';
import { PAIRING_TTL_MS, type JoinerOpening, type Opening, type PairingState, type Voucher } from '@passknock/protocol';
import type { Clock } from './clock.ts';

export type PairingResult = 'ok' | 'unknown' | 'conflict';

export class Pairings {
  #current?: { state: PairingState; cancelExpiry: () => void };
  /** 바뀔 때마다 오른다. 긴 대기가 이 값으로 새 소식을 가린다. */
  #revision = 1;
  readonly #listeners = new Set<(stop?: boolean) => void>();
  readonly #clock: Clock;

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  get revision(): number {
    return this.#revision;
  }

  /** 끝나지 않은 짝짓기가 있으면 새로 열지 않는다. */
  start(joinerCommitment: string): string | undefined {
    if (this.#current?.state.status === 'open') return undefined;
    this.#drop();
    const pairingId = randomBytes(24).toString('base64url');
    this.#current = {
      state: { pairingId, joinerCommitment, status: 'open' },
      cancelExpiry: this.#clock.after(PAIRING_TTL_MS, () => {
        this.#drop();
        this.#changed();
      }),
    };
    this.#changed();
    return pairingId;
  }

  /** 휴대폰에 보일, 가장 최근의 짝짓기 */
  current(): PairingState | null {
    return this.#current?.state ?? null;
  }

  get(pairingId: string): PairingState | undefined {
    return this.#current?.state.pairingId === pairingId ? this.#current.state : undefined;
  }

  /** 먼저 확약한 휴대폰이 이 짝짓기를 맡는다. */
  commit(pairingId: string, approverId: string, approverCommitment: string): PairingResult {
    return this.#update(pairingId, (state) => !state.approverId, { approverId, approverCommitment });
  }

  revealJoiner(pairingId: string, joiner: JoinerOpening): PairingResult {
    return this.#update(pairingId, (state) => !!state.approverId && !state.joiner, { joiner });
  }

  revealApprover(pairingId: string, approverId: string, approver: Opening): PairingResult {
    const due = (state: PairingState) => state.approverId === approverId && !!state.joiner && !state.approver;
    return this.#update(pairingId, due, { approver });
  }

  approve(pairingId: string, approval: Voucher): PairingResult {
    return this.#update(pairingId, (state) => !!state.approver, { status: 'approved', approval });
  }

  end(pairingId: string, status: 'denied' | 'cancelled'): PairingResult {
    return this.#update(pairingId, () => true, { status });
  }

  /** `after` 뒤에 바뀐 것이 있거나 시간이 다 되면 풀린다. */
  wait(after: number, timeoutMs: number): Promise<void> {
    if (this.#revision !== after) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        this.#listeners.delete(check);
        cancel();
        resolve();
      };
      const check = (stop?: boolean) => {
        if (stop || this.#revision !== after) finish();
      };
      const cancel = this.#clock.after(timeoutMs, finish);
      this.#listeners.add(check);
    });
  }

  close(): void {
    this.#drop();
    // 긴 대기의 타이머가 남으면 서버가 끝나지 않는다.
    for (const listener of [...this.#listeners]) listener(true);
  }

  #update(pairingId: string, due: (state: PairingState) => boolean, change: Partial<PairingState>): PairingResult {
    const state = this.get(pairingId);
    if (!state) return 'unknown';
    if (state.status !== 'open' || !due(state)) return 'conflict';
    this.#current!.state = { ...state, ...change };
    this.#changed();
    return 'ok';
  }

  #drop(): void {
    this.#current?.cancelExpiry();
    this.#current = undefined;
  }

  #changed(): void {
    this.#revision++;
    for (const listener of [...this.#listeners]) listener();
  }
}
