import {
  generateEphemeralKey,
  openAnswer,
  PROTOCOL_VERSION,
  signRequest,
  type ExtensionMessage,
  type FieldKind,
  type LoginStatus,
  type RequestBundle,
  type SealedAnswer,
  type SignedRequest,
  type StatusReason,
} from '@passknock/protocol';
import { refusedAddress, registrableDomain } from '@passknock/protocol/domain';
import type { DeviceKey } from '@passknock/protocol/keystore';
import type { Browser, DedicatedTab, PageView } from './browser.ts';

const FIELD_WAIT_MS = 5_000;
/** 사이트가 이만큼 거절하면 `rejected` 로 끝낸다. */
const MAX_REFUSALS = 3;

export interface LoginDeps {
  browser: Browser;
  send(message: ExtensionMessage): void;
  /** 서버가 오래돼 로그인을 맡지 않는다. */
  serverOutdated(): boolean;
  deviceKey(): Promise<DeviceKey>;
  pinnedPublicKey(deviceId: string): Promise<string | undefined>;
  /** 개발 설정. 켜야 `localhost` 를 받는다. */
  allowLocalhost(): Promise<boolean>;
  now(): number;
  after(ms: number, run: () => void): () => void;
}

interface Active {
  expiresAt: number;
  tab?: DedicatedTab;
  /** 지금 화면의 묶음과 임시 키. 키는 여기(메모리)에만 있고 화면마다 새로 만든다. */
  signed?: { request: SignedRequest; privateKey: CryptoKey };
  answering: boolean;
  /** 지금까지 낸 칸 */
  entered: Set<FieldKind>;
  /** 처음 아이디를 물은 화면의 표식 */
  idScreen?: string;
  /** 사이트가 거절한 횟수. 요청 하나에 하나다. */
  refusals: number;
  /** 거절한 등록 도메인 */
  refusedBy: Set<string>;
  cancelExpiry: () => void;
}

const sameDocument = (view: PageView | undefined, bundle: RequestBundle): boolean =>
  view !== undefined &&
  view.documentId === bundle.documentId &&
  view.origin === bundle.origin &&
  view.formOrigin === bundle.formOrigin &&
  view.fieldKinds.join() === bundle.fieldKinds.join();

const domainOf = (origin: string): string => registrableDomain(new URL(origin).hostname);

/**
 * 낸 뒤에 다시 칸이 보일 때의 판정. 없으면 이어 묻는다.
 * 낸 비밀번호를 다시 묻으면 거절이다. 비밀번호를 낸 뒤의 아이디 칸만 있는 화면은
 * 처음 아이디를 묻던 화면과 같을 때만 거절이고, 아니면 (뉴스레터 칸처럼) 더 물을 것이 없는 것으로 본다.
 * 인증번호를 다시 묻는 것은 거절로 보지 않고 다시 입력받는다.
 */
function verdict({ entered, idScreen }: Active, next: PageView): 'rejected' | 'submitted' | undefined {
  if (next.fieldKinds.includes('password')) return entered.has('password') ? 'rejected' : undefined;
  if (next.fieldKinds.join() !== 'username') return undefined;
  if (entered.has('password')) return next.screen === idScreen ? 'rejected' : 'submitted';
  return entered.has('username') ? 'rejected' : undefined;
}

export function createLogins(deps: LoginDeps) {
  const active = new Map<string, Active>();
  /** 끝낸 요청의 알림. 끊긴 사이에 잃었을 수 있어 만료까지 다시 보낸다. */
  const ended = new Map<string, { message: ExtensionMessage; expiresAt: number }>();

  const statusOf = (requestId: string, status: LoginStatus, reason?: StatusReason): ExtensionMessage => ({
    v: PROTOCOL_VERSION,
    type: 'login.status',
    requestId,
    status,
    ...(reason && { reason }),
  });

  function forgetExpired(): void {
    for (const [requestId, { expiresAt }] of ended) {
      if (expiresAt <= deps.now()) ended.delete(requestId);
    }
  }

  function take(requestId: string): Active | undefined {
    const login = active.get(requestId);
    active.delete(requestId);
    login?.cancelExpiry();
    return login;
  }

  /** 탭을 닫고 끝 상태를 알린다. 이미 끝난 요청이면 아무것도 하지 않는다. */
  async function finish(requestId: string, login: Active, status: LoginStatus, reason?: StatusReason) {
    if (active.get(requestId) !== login) return;
    take(requestId);
    const message = statusOf(requestId, status, reason);
    forgetExpired();
    ended.set(requestId, { message, expiresAt: login.expiresAt });
    await login.tab?.close();
    deps.send(message);
  }

  /** 서버 쪽에서 끝났다. 알릴 것 없이 탭만 닫는다. */
  async function cancel(requestId: string): Promise<void> {
    await take(requestId)?.tab?.close();
  }

  /** 아직 기억하는 요청. 서버는 여기 없는 요청을 키를 잃은 것으로 본다. */
  function holding(): string[] {
    forgetExpired();
    return [...active.keys(), ...ended.keys()];
  }

  /** 다시 붙었다. 끊긴 사이에 못 닿았을 수 있는 것을 다시 보낸다. */
  function resend(): void {
    forgetExpired();
    for (const { signed, answering } of active.values()) {
      if (signed && !answering) deps.send({ v: PROTOCOL_VERSION, type: 'login.request', request: signed.request });
    }
    for (const { message } of ended.values()) deps.send(message);
  }

  async function refused(...addresses: string[]): Promise<boolean> {
    const localhost = await deps.allowLocalhost();
    return addresses.some((address) => refusedAddress(address, { localhost }));
  }

  /** 지금 화면을 새 임시 키로 서명해 휴대폰에 묻는다. 앞 화면의 묶음과 키는 버린다. */
  async function present(requestId: string, login: Active, view: PageView): Promise<void> {
    // 값이 가는 곳(폼 전송 출처)도 같이 본다.
    if (await refused(view.origin, view.formOrigin)) {
      return finish(requestId, login, 'unsupported', 'insecure_address');
    }
    if (!view.hasButton) return finish(requestId, login, 'unsupported', 'no_button');

    const ephemeral = await generateEphemeralKey();
    const retrying =
      login.refusedBy.has(domainOf(view.origin)) &&
      (view.fieldKinds.includes('username') || view.fieldKinds.includes('password'));
    const bundle: RequestBundle = {
      requestId,
      origin: view.origin,
      documentId: view.documentId,
      fieldKinds: view.fieldKinds,
      formOrigin: view.formOrigin,
      expiresAt: login.expiresAt,
      ephemeralKey: ephemeral.publicKey,
      ...(retrying && { retriesLeft: MAX_REFUSALS - login.refusals }),
    };
    const request = await signRequest(bundle, await deps.deviceKey());
    if (active.get(requestId) !== login) return;
    login.signed = { request, privateKey: ephemeral.privateKey };
    if (view.fieldKinds.includes('username')) login.idScreen ??= view.screen;
    login.answering = false;
    deps.send({ v: PROTOCOL_VERSION, type: 'login.request', request });
  }

  async function open({ requestId, url, expiresAt }: { requestId: string; url: string; expiresAt: number }) {
    if (active.has(requestId)) return;
    const login: Active = {
      expiresAt,
      answering: false,
      entered: new Set(),
      refusals: 0,
      refusedBy: new Set(),
      cancelExpiry: () => {},
    };
    active.set(requestId, login);
    login.cancelExpiry = deps.after(expiresAt - deps.now(), () => void finish(requestId, login, 'expired'));
    try {
      if (deps.serverOutdated()) return await finish(requestId, login, 'failed', 'server_outdated');
      if (await refused(url)) return await finish(requestId, login, 'unsupported', 'insecure_address');
      const tab = await deps.browser.open(url);
      if (active.get(requestId) !== login) return await tab.close();
      login.tab = tab;

      const view = await tab.inspect(FIELD_WAIT_MS);
      if (!view) return await finish(requestId, login, 'failed');
      // 이동이 끝난 문서의 주소를 다시 본다.
      if (await refused(view.origin)) return await finish(requestId, login, 'unsupported', 'insecure_address');
      if (view.blocker) return await finish(requestId, login, 'unsupported', view.blocker);
      if (view.fieldKinds.length === 0) return await finish(requestId, login, 'unsupported', 'no_fields');
      await present(requestId, login, view);
    } catch {
      await finish(requestId, login, 'failed');
    }
  }

  /**
   * 값을 낸 뒤의 화면. 더 물을 칸이 없으면 `submitted` 다. 페이지의 글은 읽지 않는다.
   * 거절은 세 번째에 끝내고, 그 전에는 탭을 둔 채 지금 화면을 다시 묻는다.
   */
  async function proceed(requestId: string, login: Active, before: RequestBundle, next: PageView) {
    // 로그인한 뒤의 화면에도 광고 iframe 은 흔하다. 캡차와 패스키만 본다.
    if (next.blocker && next.blocker !== 'iframe') return finish(requestId, login, 'unsupported', next.blocker);
    if (next.fieldKinds.length === 0) return finish(requestId, login, 'submitted');
    // 등록 도메인이 바뀌었으면 거절이 아니라 새로 묻는 화면이다. 서버가 휴대폰에서 다시 확인받는다.
    const domain = domainOf(before.origin);
    const status = domainOf(next.origin) === domain ? verdict(login, next) : undefined;
    if (status === 'submitted') return finish(requestId, login, status);
    if (status === 'rejected') {
      if (++login.refusals === MAX_REFUSALS) return finish(requestId, login, status);
      login.refusedBy.add(domain);
      // 처음부터 다시 낸다. `idScreen` 은 남겨 첫 화면으로 되돌리는 것을 알아본다.
      login.entered.clear();
    }
    await present(requestId, login, next);
  }

  async function answer(requestId: string, sealed: SealedAnswer) {
    const login = active.get(requestId);
    // 서비스 워커가 꺼졌다 켜지면 임시 키가 없다.
    if (!login) {
      if (!ended.has(requestId)) deps.send(statusOf(requestId, 'failed'));
      return;
    }
    const { signed, tab } = login;
    if (!signed || !tab || login.answering) return;
    login.answering = true;
    const { bundle } = signed.request;
    try {
      const phonePublicKey = await deps.pinnedPublicKey(sealed.signerId);
      if (!phonePublicKey) return await finish(requestId, login, 'failed');

      // 풀기 직전과 입력 직전에 같은 문서인지 본다.
      if (!sameDocument(await tab.inspect(0), bundle)) return await finish(requestId, login, 'failed');
      const values = await openAnswer(sealed, {
        bundle,
        ephemeralPrivateKey: signed.privateKey,
        phonePublicKey,
        now: deps.now(),
      });
      if (!sameDocument(await tab.inspect(0), bundle)) return await finish(requestId, login, 'failed');
      if (active.get(requestId) !== login) return;

      const next = await tab.submit(bundle.documentId, bundle, values);
      if (active.get(requestId) !== login) return;
      if (!next) return await finish(requestId, login, 'failed');
      if (next === 'button_disabled') return await finish(requestId, login, 'failed', next);
      for (const kind of bundle.fieldKinds) login.entered.add(kind);
      await proceed(requestId, login, bundle, next);
    } catch {
      await finish(requestId, login, 'failed');
    }
  }

  return { open, answer, cancel, holding, resend };
}
