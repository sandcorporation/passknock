import { randomUUID } from 'node:crypto';
import { isFinal, type LoginStatus, type SealedAnswer, type SignedRequest, type StatusReason } from '@passknock/protocol';
import { refusedAddress, registrableDomain } from '@passknock/protocol/domain';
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
/** 교체를 앞두고 새 요청을 받지 않는 시간. 당긴 이미지로 컨테이너를 바꾸는 시간(수 초)보다 넉넉하다. */
export const PAUSE_MS = 60_000;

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
  /** 휴대폰에 보일 지금 화면. 화면마다 임시 키가 새것이다. */
  signed?: SignedRequest;
  answered: boolean;
  /** 이어 입력하다가 등록 도메인이 바뀌었는데 휴대폰이 아직 확인하지 않았다 */
  moved: boolean;
  /** `wait_login` 이 마지막으로 돌려준 상태 */
  reported: LoginStatus;
  /** 열려 있으면 만료, 끝났으면 버리기 */
  cancelTimer: () => void;
}

export type PhoneResult = 'accepted' | 'unknown' | 'duplicate' | 'unconfirmed' | 'pc_offline';

/** 휴대폰이 보던 화면 뒤의 것 */
export interface ScreenUpdate {
  status: LoginStatus;
  next?: { request: SignedRequest; moved: boolean };
}

export const hostOf = (origin: string): string => new URL(origin).host;

const domainOf = (origin: string): string => registrableDomain(new URL(origin).hostname);
const screenOf = (request: SignedRequest | undefined): string | undefined => request?.bundle.ephemeralKey;

/** 로그인 요청의 수명. 쉬기와 시간당 셈까지 메모리에만 있다. */
export class LoginRequests {
  readonly #requests = new Map<string, LoginRequest>();
  /** 기다리는 쪽. 부를 때마다 조건을 다시 보고, `stop` 이 참이면 그냥 풀린다. */
  readonly #listeners = new Set<(stop?: boolean) => void>();
  /** 호스트 → 쉬기가 끝나는 시각 */
  readonly #cooldowns = new Map<string, number>();
  /** 지난 한 시간에 확장으로 보낸 요청의 시각 */
  #opened: number[] = [];
  /** 새 요청을 다시 받는 시각 */
  #pausedUntil = 0;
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
      moved: false,
      reported: 'pending',
      cancelTimer: () => {},
    };
    const extensionId = this.#gateway.connected(pc);
    const busy = this.#open();
    this.#requests.set(request.id, request);
    request.cancelTimer = this.#clock.after(REQUEST_TTL_MS, () => this.#end(request, 'expired'));

    // 제한에 막힌 요청은 아무에게도 가지 않는다. 기록에 남기면 되풀이 호출이 앞의 기록을 밀어낸다.
    if (this.#cooling(request.host)) this.#settle(request, 'denied', 'cooldown', false);
    // `localhost` 를 받는지는 확장의 개발 설정이 정한다.
    else if (refusedAddress(url, { localhost: true })) this.#settle(request, 'unsupported', 'insecure_address', false);
    else if (!extensionId) this.#end(request, 'pc_offline');
    else if (busy) this.#settle(request, 'failed', 'busy', false);
    else if (this.#recentlyOpened() >= HOURLY_LIMIT) this.#settle(request, 'failed', 'rate_limited', false);
    else if (this.#gateway.open(extensionId, { requestId: request.id, url, expiresAt: request.expiresAt })) {
      request.extensionId = extensionId;
      this.#opened.push(this.#clock.now());
    } else this.#end(request, 'pc_offline');
    return state(request);
  }

  /**
   * 열린 요청이 없으면 참이고, 지금부터 `PAUSE_MS` 동안 `paused` 다. 확인과 교체 사이에 새 요청이 끼지 않게 한다.
   * `create` 를 부르는 쪽이 `paused` 를 먼저 본다.
   */
  pause(): boolean {
    if (this.#open()) return false;
    this.#pausedUntil = this.#clock.now() + PAUSE_MS;
    return true;
  }

  get paused(): boolean {
    return this.#clock.now() < this.#pausedUntil;
  }

  /** 요청을 만든 에이전트만 본다. */
  get(agentId: string, id: string): LoginState | undefined {
    const request = this.#requests.get(id);
    return request?.agentId === agentId ? state(request) : undefined;
  }

  /** 지난번에 돌려준 것과 다른 상태가 되거나, 끝났거나, 시간이 다 되면 그때의 상태를 준다. */
  async wait(agentId: string, id: string, timeoutMs: number): Promise<LoginState | undefined> {
    const request = this.#requests.get(id);
    if (request?.agentId !== agentId) return undefined;
    const seen = request.reported;
    await this.#until(() => isFinal(request.status) || request.status !== seen, timeoutMs);
    request.reported = request.status;
    return state(request);
  }

  /** 이미 끝난 요청이면 그 상태를 그대로 준다. */
  cancel(agentId: string, id: string): LoginState | undefined {
    const request = this.#requests.get(id);
    if (request?.agentId !== agentId) return undefined;
    this.#end(request, 'failed', 'cancelled');
    return state(request);
  }

  /** 요청을 맡은 확장만 서명한 요청을 붙인다. 화면마다 하나다. */
  attach(extensionId: string, signed: SignedRequest): void {
    const request = this.#owned(extensionId, signed.bundle.requestId);
    if (!request || signed.signerId !== extensionId) return;
    if (signed.bundle.expiresAt !== request.expiresAt) return;
    // 같은 화면을 다시 올린 것은 확장이 답을 받지 못했다는 뜻이다.
    if (screenOf(request.signed) === screenOf(signed)) request.answered = false;
    else this.#present(request, signed);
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
    return [...this.#requests.values()].flatMap((r) => (r.signed && !r.answered ? [r.signed] : []));
  }

  /** 등록 도메인이 바뀌어 다시 확인해야 하는 요청 */
  moved(): string[] {
    return [...this.#requests.values()].filter((r) => r.signed && r.moved).map((r) => r.id);
  }

  /** `screen` 은 휴대폰이 보는 화면의 임시 키다. 모르는 요청이면 undefined. */
  update(requestId: string, screen: string): ScreenUpdate | undefined {
    const request = this.#requests.get(requestId);
    if (!request) return undefined;
    const { status, signed, moved } = request;
    return signed && screenOf(signed) !== screen ? { status, next: { request: signed, moved } } : { status };
  }

  /** 다음 화면이 오거나 요청이 끝날 때까지 */
  async waitUpdate(requestId: string, screen: string, timeoutMs: number, stop: () => boolean): Promise<void> {
    await this.#until(() => {
      const update = this.update(requestId, screen);
      return stop() || !update || isFinal(update.status) || update.next !== undefined;
    }, timeoutMs);
  }

  /** `stop` 은 기다리는 쪽이 더 기다릴 수 없게 됐는지다. 상태가 바뀔 때마다 본다. */
  async waitPending(timeoutMs: number, stop: () => boolean = () => false): Promise<SignedRequest[]> {
    await this.#until(() => stop() || this.pending().length > 0, timeoutMs);
    return this.pending();
  }

  /** 휴대폰이 주소를 확인했다. 확인한 화면이 지금 화면이면 그 호스트를 준다. */
  confirm(requestId: string, screen: string): string | undefined {
    const request = this.#requests.get(requestId);
    if (!request?.signed || screenOf(request.signed) !== screen) return undefined;
    request.moved = false;
    return request.host;
  }

  /** 암호문은 확장에 넘기고 버린다. 여기에 담아 두지 않는다. */
  answer(answer: SealedAnswer, screen: string, phoneId: string): PhoneResult {
    const request = this.#requests.get(answer.requestId);
    if (!request?.signed || !request.extensionId) return 'unknown';
    // 앞 화면의 답은 다음 화면에 넘기지 않는다.
    if (request.answered || screenOf(request.signed) !== screen) return 'duplicate';
    if (request.moved) return 'unconfirmed';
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

  /**
   * 새 화면을 휴대폰에 보인다. 이동이 끝난 문서의 출처가 값을 넣는 곳이라 휴대폰에 묻는 것도 그 호스트다.
   * 이어 입력은 같은 요청이라 동시 1건에 걸리지 않는다. 등록 도메인이 바뀌면 새로 묻는 것이라 시간당 셈에 든다.
   */
  #present(request: LoginRequest, signed: SignedRequest): void {
    const host = URL.parse(signed.bundle.origin)?.host || request.host;
    const moved = request.signed !== undefined && domainOf(request.signed.bundle.origin) !== domainOf(signed.bundle.origin);
    if (this.#cooling(host)) return this.#end(request, 'denied', 'cooldown');
    if (moved) {
      if (this.#recentlyOpened() >= HOURLY_LIMIT) return this.#end(request, 'failed', 'rate_limited');
      this.#opened.push(this.#clock.now());
    }
    if (request.signed) request.status = 'needs_code';
    // 알림은 첫 화면에만 울린다. 이어 입력하는 휴대폰은 화면을 보고 있다.
    else this.#ring();
    request.host = host;
    request.moved ||= moved;
    request.signed = signed;
    request.answered = false;
  }

  #open(): boolean {
    return [...this.#requests.values()].some((r) => !isFinal(r.status));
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
