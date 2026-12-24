import {
  generateEphemeralKey,
  openAnswer,
  PROTOCOL_VERSION,
  signRequest,
  type ExtensionMessage,
  type LoginStatus,
  type RequestBundle,
  type SealedAnswer,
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
  tab?: DedicatedTab;
  /** 이 요청의 임시 키는 여기(메모리)에만 있다. */
  signed?: { bundle: RequestBundle; privateKey: CryptoKey };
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

  function report(requestId: string, status: LoginStatus, reason?: StatusReason): void {
    deps.send({ v: PROTOCOL_VERSION, type: 'login.status', requestId, status, ...(reason && { reason }) });
  }

  /** 탭을 닫고 끝 상태를 알린다. 이미 끝난 요청이면 아무것도 하지 않는다. */
  async function finish(requestId: string, login: Active, status: LoginStatus, reason?: StatusReason) {
    if (active.get(requestId) !== login) return;
    active.delete(requestId);
    login.cancelExpiry();
    await login.tab?.close();
    report(requestId, status, reason);
  }

  async function open({ requestId, url, expiresAt }: { requestId: string; url: string; expiresAt: number }) {
    if (active.has(requestId)) return;
    const login: Active = { answering: false, cancelExpiry: () => {} };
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
      login.signed = { bundle, privateKey: ephemeral.privateKey };
      deps.send({ v: PROTOCOL_VERSION, type: 'login.request', request });
    } catch {
      await finish(requestId, login, 'failed');
    }
  }

  async function answer(requestId: string, sealed: SealedAnswer) {
    const login = active.get(requestId);
    // 서비스 워커가 꺼졌다 켜지면 임시 키가 없다.
    if (!login) return report(requestId, 'failed');
    const { signed, tab } = login;
    if (!signed || !tab || login.answering) return;
    login.answering = true;
    const { bundle } = signed;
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

  /** 서버가 끝낸 요청. 탭을 닫는다. */
  async function cancel(requestId: string) {
    const login = active.get(requestId);
    if (login) await finish(requestId, login, 'failed');
  }

  return { open, answer, cancel };
}
