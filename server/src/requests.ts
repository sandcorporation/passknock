import { randomUUID } from 'node:crypto';
import { isFinal, type LoginStatus, type SealedAnswer, type SignedRequest, type StatusReason } from '@passknock/protocol';
import type { Clock } from './clock.ts';

export const REQUEST_TTL_MS = 10 * 60_000;

/** 요청 수명이 확장 쪽에 바라는 것. ExtensionLink 가 채운다. */
export interface ExtensionGateway {
  /** 연결된 확장의 기기 id */
  connected(): string | undefined;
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
  cancelExpiry: () => void;
}

export type AnswerResult = 'accepted' | 'unknown' | 'duplicate' | 'pc_offline';

/** 로그인 요청의 수명. 메모리에만 있다. */
export class LoginRequests {
  readonly #requests = new Map<string, LoginRequest>();
  /** 기다리는 쪽. 부를 때마다 조건을 다시 보고, `stop` 이 참이면 그냥 풀린다. */
  readonly #listeners = new Set<(stop?: boolean) => void>();
  readonly #clock: Clock;
  readonly #gateway: ExtensionGateway;
  readonly #ended: (request: Ended) => void;

  constructor(clock: Clock, gateway: ExtensionGateway, ended: (request: Ended) => void = () => {}) {
    this.#clock = clock;
    this.#gateway = gateway;
    this.#ended = ended;
  }

  create(agentId: string, url: string): LoginState {
    const request: LoginRequest = {
      id: randomUUID(),
      agentId,
      host: new URL(url).host,
      status: 'pending',
      expiresAt: this.#clock.now() + REQUEST_TTL_MS,
      answered: false,
      cancelExpiry: () => {},
    };
    this.#requests.set(request.id, request);
    request.cancelExpiry = this.#clock.after(REQUEST_TTL_MS, () => this.#settle(request, 'expired'));

    const extensionId = this.#gateway.connected();
    const login = { requestId: request.id, url, expiresAt: request.expiresAt };
    if (extensionId && this.#gateway.open(extensionId, login)) request.extensionId = extensionId;
    else this.#settle(request, 'pc_offline');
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

  /** 요청을 맡은 확장만 서명한 요청을 붙인다. */
  attach(extensionId: string, signed: SignedRequest): void {
    const request = this.#owned(extensionId, signed.bundle.requestId);
    if (!request || request.signed || signed.signerId !== extensionId) return;
    if (signed.bundle.expiresAt !== request.expiresAt) return;
    request.signed = signed;
    // 이동이 끝난 문서의 출처가 값을 넣는 곳이다.
    request.host = URL.parse(signed.bundle.origin)?.host || request.host;
    this.#changed();
  }

  report(extensionId: string, requestId: string, status: LoginStatus, reason?: StatusReason): void {
    const request = this.#owned(extensionId, requestId);
    if (!request || status === 'pending') return;
    this.#settle(request, status, reason);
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

  /** 암호문은 확장에 넘기고 버린다. 여기에 담아 두지 않는다. */
  answer(answer: SealedAnswer, phoneId: string): AnswerResult {
    const request = this.#requests.get(answer.requestId);
    if (!request?.signed || !request.extensionId) return 'unknown';
    if (request.answered) return 'duplicate';
    if (isFinal(request.status)) return 'unknown';
    request.answered = true;
    request.phoneId = phoneId;
    if (!this.#gateway.answer(request.extensionId, request.id, answer)) {
      this.#settle(request, 'pc_offline');
      return 'pc_offline';
    }
    this.#changed();
    return 'accepted';
  }

  /**
   * 폐기에 걸린 진행 중 요청을 failed 로 끝내고 확장에 탭을 닫게 한다.
   * 긴 대기는 걸린 요청이 없어도 조건을 다시 본다.
   */
  cancelWhere(revoked: (request: { agentId: string; extensionId?: string; phoneId?: string }) => boolean): void {
    for (const request of this.#requests.values()) {
      if (isFinal(request.status) || !revoked(request)) continue;
      this.#settle(request, 'failed');
      if (request.extensionId) this.#gateway.cancel(request.extensionId, request.id);
    }
    this.#changed();
  }

  close(): void {
    for (const request of this.#requests.values()) request.cancelExpiry();
    this.#requests.clear();
    // 긴 대기의 타이머가 남으면 서버가 끝나지 않는다.
    for (const listener of [...this.#listeners]) listener(true);
  }

  #owned(extensionId: string, requestId: string): LoginRequest | undefined {
    const request = this.#requests.get(requestId);
    return request && request.extensionId === extensionId && !isFinal(request.status) ? request : undefined;
  }

  #settle(request: LoginRequest, status: LoginStatus, reason?: StatusReason): void {
    if (isFinal(request.status)) return;
    request.status = status;
    if (reason) request.reason = reason;
    if (isFinal(status)) {
      request.cancelExpiry();
      delete request.signed;
      this.#ended({ agentId: request.agentId, host: request.host, status });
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
