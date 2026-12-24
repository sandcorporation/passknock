import {
  generateEphemeralKey,
  openAnswer,
  PROTOCOL_VERSION,
  signRequest,
  type ExtensionMessage,
  type LoginStatus,
  type RequestBundle,
  type SealedAnswer,
  type SignedRequest,
  type StatusReason,
} from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import type { Browser, DedicatedTab, PageView } from './browser.ts';

const FIELD_WAIT_MS = 5_000;

export interface LoginDeps {
  browser: Browser;
  send(message: ExtensionMessage): void;
  deviceKey(): Promise<DeviceKey>;
  pinnedPublicKey(deviceId: string): Promise<string | undefined>;
  now(): number;
  after(ms: number, run: () => void): () => void;
}

interface Active {
  expiresAt: number;
  tab?: DedicatedTab;
  /** 이 요청의 임시 키는 여기(메모리)에만 있다. */
  signed?: { request: SignedRequest; privateKey: CryptoKey };
  answering: boolean;
  cancelExpiry: () => void;
}

const sameDocument = (view: PageView | undefined, bundle: RequestBundle): boolean =>
  view !== undefined &&
  view.documentId === bundle.documentId &&
  view.origin === bundle.origin &&
  view.formOrigin === bundle.formOrigin &&
  view.fieldKinds.join() === bundle.fieldKinds.join();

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

  async function open({ requestId, url, expiresAt }: { requestId: string; url: string; expiresAt: number }) {
    if (active.has(requestId)) return;
    const login: Active = { expiresAt, answering: false, cancelExpiry: () => {} };
    active.set(requestId, login);
    login.cancelExpiry = deps.after(expiresAt - deps.now(), () => void finish(requestId, login, 'expired'));
    try {
      const tab = await deps.browser.open(url);
      if (active.get(requestId) !== login) return await tab.close();
      login.tab = tab;

      const view = await tab.inspect(FIELD_WAIT_MS);
      if (!view) return await finish(requestId, login, 'failed');
      if (view.fieldKinds.length === 0) return await finish(requestId, login, 'unsupported', 'no_fields');
      if (!view.hasButton) return await finish(requestId, login, 'unsupported', 'no_button');

      const ephemeral = await generateEphemeralKey();
      const bundle: RequestBundle = {
        requestId,
        origin: view.origin,
        documentId: view.documentId,
        fieldKinds: view.fieldKinds,
        formOrigin: view.formOrigin,
        expiresAt,
        ephemeralKey: ephemeral.publicKey,
      };
      const request = await signRequest(bundle, await deps.deviceKey());
      if (active.get(requestId) !== login) return;
      login.signed = { request, privateKey: ephemeral.privateKey };
      deps.send({ v: PROTOCOL_VERSION, type: 'login.request', request });
    } catch {
      await finish(requestId, login, 'failed');
    }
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

      const loaded = await tab.submit(bundle.documentId, bundle, values);
      await finish(requestId, login, loaded ? 'submitted' : 'failed');
    } catch {
      await finish(requestId, login, 'failed');
    }
  }

  return { open, answer, cancel, holding, resend };
}
