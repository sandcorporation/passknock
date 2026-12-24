import { randomUUID } from 'node:crypto';
import { isFinal, type LoginStatus, type SealedAnswer, type SignedRequest, type StatusReason } from '@passknock/protocol';
import type { Clock } from './clock.ts';

export const REQUEST_TTL_MS = 10 * 60_000;
/** 끝난 요청을 `wait_login` 이 받아 갈 수 있게 남겨 두는 시간 */
export const RETAIN_MS = 10 * 60_000;
/** 휴대폰에서 거절한 호스트를 다시 묻지 않는 시간 */
export const COOLDOWN_MS = 10 * 60_000;
export const HOURLY_LIMIT = 10;
const HOUR_MS = 60 * 60_000;
/** 끊긴 확장이 임시 키를 든 채 돌아오기를 기다리는 시간. 확장의 재연결 간격보다 길다. */
export const RECONNECT_GRACE_MS = 60_000;

/** 요청 수명이 확장 쪽에 바라는 것. ExtensionLink 가 채운다. */
export interface ExtensionGateway {
  /** 연결된 확장의 기기 id. `pc` 를 주면 그 확장만 본다. */
  connected(pc?: string): string | undefined;
  open(extensionId: string, login: { requestId: string; url: string; expiresAt: number }): boolean;
  answer(extensionId: string, requestId: string, answer: SealedAnswer): boolean;
  cancel(extensionId: string, requestId: string): void;
}

export interface LoginState {
  id: string;
  status: LoginStatus;
  reason?: StatusReason;
}

/** 끝난 요청. 기록에 남길 것만 담는다. */
export interface Ended {
  agentId: string;
  /** 주소의 호스트. 경로와 질의는 넣지 않는다. */
  host: string;
  status: LoginStatus;
}

interface LoginRequest extends LoginState {
  agentId: string;
  host: string;
  extensionId?: string;
  /** 답한 휴대폰 */
  phoneId?: string;
  expiresAt: number;
  signed?: SignedRequest;
  answered: boolean;
  /** 열려 있으면 만료, 끝났으면 버리기 */
  cancelTimer: () => void;
}

export type PhoneResult = 'accepted' | 'unknown' | 'duplicate' | 'pc_offline';

export const hostOf = (origin: string): string => new URL(origin).host;

/** 로그인 요청의 수명. 쉬기와 시간당 셈까지 메모리에만 있다. */
export class LoginRequests {
  readonly #requests = new Map<string, LoginRequest>();
  /** 기다리는 쪽. 부를 때마다 조건을 다시 보고, `stop` 이 참이면 그냥 풀린다. */
  readonly #listeners = new Set<(stop?: boolean) => void>();
  /** 호스트 → 쉬기가 끝나는 시각 */
  readonly #cooldowns = new Map<string, number>();
  /** 지난 한 시간에 확장으로 보낸 요청의 시각 */
  #opened: number[] = [];
  /** 끊긴 확장 → 기다리기를 푸는 함수 */
  readonly #graces = new Map<string, () => void>();
  readonly #clock: Clock;
  readonly #gateway: ExtensionGateway;
  readonly #ended: (request: Ended) => void;

  /** 휴대폰에 보일 요청이 새로 생겼다. */
  readonly #ring: () => void;

  constructor(
    clock: Clock,
    gateway: ExtensionGateway,
    ended: (request: Ended) => void = () => {},
    ring: () => void = () => {},
  ) {
    this.#clock = clock;
    this.#gateway = gateway;
    this.#ended = ended;
    this.#ring = ring;
  }

  create(agentId: string, url: string, pc?: string): LoginState {
    const request: LoginRequest = {
      id: randomUUID(),
      agentId,
      host: new URL(url).host,
      status: 'pending',
      expiresAt: this.#clock.now() + REQUEST_TTL_MS,
      answered: false,
      cancelTimer: () => {},
    };
    const extensionId = this.#gateway.connected(pc);
    const busy = [...this.#requests.values()].some((r) => !isFinal(r.status));
    this.#requests.set(request.id, request);
    request.cancelTimer = this.#clock.after(REQUEST_TTL_MS, () => this.#end(request, 'expired'));

    // 제한에 막힌 요청은 아무에게도 가지 않는다. 기록에 남기면 되풀이 호출이 앞의 기록을 밀어낸다.
    if (this.#cooling(request.host)) this.#settle(request, 'denied', 'cooldown', false);
    else if (!extensionId) this.#end(request, 'pc_offline');
    else if (busy) this.#settle(request, 'failed', 'busy', false);
    else if (this.#recentlyOpened() >= HOURLY_LIMIT) this.#settle(request, 'failed', 'rate_limited', false);
    else if (this.#gateway.open(extensionId, { requestId: request.id, url, expiresAt: request.expiresAt })) {
      request.extensionId = extensionId;
      this.#opened.push(this.#clock.now());
    } else this.#end(request, 'pc_offline');
    return state(request);
  }

  /** 요청을 만든 에이전트만 본다. */
  get(agentId: string, id: string): LoginState | undefined {
    const request = this.#requests.get(id);
    return request?.agentId === agentId ? state(request) : undefined;
  }

  /** 상태가 pending 에서 바뀌거나 시간이 다 되면 그때의 상태를 준다. */
  async wait(agentId: string, id: string, timeoutMs: number): Promise<LoginState | undefined> {
    await this.#until(() => this.get(agentId, id)?.status !== 'pending', timeoutMs);
    return this.get(agentId, id);
  }

  /** 이미 끝난 요청이면 그 상태를 그대로 준다. */
  cancel(agentId: string, id: string): LoginState | undefined {
    const request = this.#requests.get(id);
    if (request?.agentId !== agentId) return undefined;
    this.#end(request, 'failed', 'cancelled');
    return state(request);
  }

  /** 요청을 맡은 확장만 서명한 요청을 붙인다. */
  attach(extensionId: string, signed: SignedRequest): void {
    const request = this.#owned(extensionId, signed.bundle.requestId);
    if (!request || signed.signerId !== extensionId) return;
    if (signed.bundle.expiresAt !== request.expiresAt) return;
    // 다시 올린 요청은 확장이 답을 받지 못했다는 뜻이다.
    if (request.signed) {
      request.answered = false;
    } else {
      // 이동이 끝난 문서의 출처가 값을 넣는 곳이다. 휴대폰에 묻는 것도 그 호스트다.
      request.host = URL.parse(signed.bundle.origin)?.host || request.host;
      if (this.#cooling(request.host)) return this.#end(request, 'denied', 'cooldown');
      request.signed = signed;
      // 다시 올린 요청(다음 화면)에는 울리지 않는다.
      this.#ring();
    }
    this.#changed();
  }

  report(extensionId: string, requestId: string, status: LoginStatus, reason?: StatusReason): void {
    const request = this.#owned(extensionId, requestId);
    if (!request || status === 'pending') return;
    this.#settle(request, status, reason);
  }

  /** 확장이 끊겼다. 돌아오지 않으면 맡긴 요청은 `failed` 다. */
  disconnected(extensionId: string): void {
    this.#graces.get(extensionId)?.();
    this.#graces.set(
      extensionId,
      this.#clock.after(RECONNECT_GRACE_MS, () => {
        this.#graces.delete(extensionId);
        for (const request of this.#activeOf(extensionId)) this.#end(request, 'failed');
      }),
    );
  }

  /** `holding` 은 확장이 아직 기억하는 요청이다. */
  reconnected(extensionId: string, holding: string[]): void {
    this.#graces.get(extensionId)?.();
    this.#graces.delete(extensionId);
    // 키를 잃은 요청
    for (const request of this.#activeOf(extensionId)) {
      if (!holding.includes(request.id)) this.#end(request, 'failed');
    }
    // 끊긴 사이에 서버에서 끝났거나 서버가 다시 떠서 모르는 요청
    for (const id of holding) {
      if (!this.#owned(extensionId, id)) this.#gateway.cancel(extensionId, id);
    }
  }

  pending(): SignedRequest[] {
    return [...this.#requests.values()].flatMap((r) =>
      r.signed && !r.answered && r.status === 'pending' ? [r.signed] : [],
    );
  }

  /** `stop` 은 기다리는 쪽이 더 기다릴 수 없게 됐는지다. 상태가 바뀔 때마다 본다. */
  async waitPending(timeoutMs: number, stop: () => boolean = () => false): Promise<SignedRequest[]> {
    await this.#until(() => stop() || this.pending().length > 0, timeoutMs);
    return this.pending();
  }

  /** 휴대폰에 보인 요청의 호스트 */
  hostOfRequest(requestId: string): string | undefined {
    const request = this.#requests.get(requestId);
    return request?.signed && request.host;
  }

  /** 암호문은 확장에 넘기고 버린다. 여기에 담아 두지 않는다. */
  answer(answer: SealedAnswer, phoneId: string): PhoneResult {
    const request = this.#requests.get(answer.requestId);
    if (!request?.signed || !request.extensionId) return 'unknown';
    if (request.answered) return 'duplicate';
    // 넘기지 못하면 요청을 그대로 둔다. 확장이 돌아오면 휴대폰에서 다시 보낼 수 있다.
    if (!this.#gateway.answer(request.extensionId, request.id, answer)) return 'pc_offline';
    request.answered = true;
    request.phoneId = phoneId;
    this.#changed();
    return 'accepted';
  }

  /**
   * 폐기에 걸린 진행 중 요청을 failed 로 끝내고 확장에 탭을 닫게 한다.
   * 긴 대기는 걸린 요청이 없어도 조건을 다시 본다.
   */
  cancelWhere(revoked: (request: { agentId: string; extensionId?: string; phoneId?: string }) => boolean): void {
    for (const request of this.#requests.values()) {
      if (!isFinal(request.status) && revoked(request)) this.#end(request, 'failed');
    }
    this.#changed();
  }

  /** 휴대폰의 거절(호스트를 쉬게 한다)과 닫기 */
  dismiss(requestId: string, how: 'deny' | 'close'): PhoneResult {
    const request = this.#requests.get(requestId);
    if (!request?.signed) return 'unknown';
    if (request.answered) return 'duplicate';
    if (how === 'deny') {
      this.#cooldowns.set(request.host, this.#clock.now() + COOLDOWN_MS);
      this.#end(request, 'denied');
    } else this.#end(request, 'denied', 'closed');
    return 'accepted';
  }

  close(): void {
    for (const request of this.#requests.values()) request.cancelTimer();
    this.#requests.clear();
    for (const cancel of this.#graces.values()) cancel();
    this.#graces.clear();
    // 긴 대기의 타이머가 남으면 서버가 끝나지 않는다.
    for (const listener of [...this.#listeners]) listener(true);
  }

  #owned(extensionId: string, requestId: string): LoginRequest | undefined {
    const request = this.#requests.get(requestId);
    return request && request.extensionId === extensionId && !isFinal(request.status) ? request : undefined;
  }

  #activeOf(extensionId: string): LoginRequest[] {
    return [...this.#requests.values()].filter((r) => r.extensionId === extensionId && !isFinal(r.status));
  }

  #cooling(host: string): boolean {
    const now = this.#clock.now();
    for (const [cooled, until] of this.#cooldowns) {
      if (until <= now) this.#cooldowns.delete(cooled);
    }
    return this.#cooldowns.has(host);
  }

  #recentlyOpened(): number {
    const since = this.#clock.now() - HOUR_MS;
    this.#opened = this.#opened.filter((at) => at > since);
    return this.#opened.length;
  }

  /** 서버 쪽에서 끝낸다. 확장에도 알려 전용 탭을 닫게 한다. */
  #end(request: LoginRequest, status: LoginStatus, reason?: StatusReason): void {
    if (isFinal(request.status)) return;
    this.#settle(request, status, reason);
    if (request.extensionId) this.#gateway.cancel(request.extensionId, request.id);
  }

  #settle(request: LoginRequest, status: LoginStatus, reason?: StatusReason, record = true): void {
    if (isFinal(request.status)) return;
    request.status = status;
    if (reason) request.reason = reason;
    if (isFinal(status)) {
      delete request.signed;
      if (record) this.#ended({ agentId: request.agentId, host: request.host, status });
      request.cancelTimer();
      request.cancelTimer = this.#clock.after(RETAIN_MS, () => this.#requests.delete(request.id));
    }
    this.#changed();
  }

  #changed(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  #until(ready: () => boolean, timeoutMs: number): Promise<void> {
    if (ready()) return Promise.resolve();
    return new Promise((resolve) => {
      const finish = () => {
        this.#listeners.delete(check);
        cancel();
        resolve();
      };
      const check = (stop?: boolean) => {
        if (stop || ready()) finish();
      };
      const cancel = this.#clock.after(timeoutMs, finish);
      this.#listeners.add(check);
    });
  }
}

function state({ id, status, reason }: LoginRequest): LoginState {
  return reason ? { id, status, reason } : { id, status };
}
