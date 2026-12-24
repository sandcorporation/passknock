import { PendingRequests, sealAnswer, verifyRequest, type RequestBundle, type SignedRequest } from '@passknock/protocol';
import { loadOrCreateDeviceKey, pinnedPublicKey, type DeviceKey } from '@passknock/protocol/keystore';
import { signedFetch } from './api.ts';
import { enroll } from './enroll.ts';
import { askConfirmation, askValues, type Choice } from './form.ts';
import { tabBar } from './manage.ts';

const root = document.querySelector<HTMLElement>('#app')!;
const notice = document.querySelector<HTMLElement>('#notice')!;

async function verified(request: SignedRequest): Promise<RequestBundle | undefined> {
  const extensionKey = await pinnedPublicKey(request.signerId);
  if (!extensionKey) return undefined;
  return verifyRequest(request, extensionKey, Date.now()).catch(() => undefined);
}

function post(key: DeviceKey, bundle: RequestBundle, verb: string, body = ''): Promise<Response> {
  return signedFetch(key, 'POST', `/api/requests/${encodeURIComponent(bundle.requestId)}/${verb}`, body);
}

const DONE: Record<Choice['kind'], string> = { deny: '거절했습니다', close: '닫았습니다' };

/** 보냈으면 참 */
async function answer(key: DeviceKey, bundle: RequestBundle, known: boolean): Promise<boolean> {
  if (!known) {
    const confirmation = await askConfirmation(root, bundle);
    if (confirmation.kind !== 'confirm') return dismiss(key, bundle, confirmation.kind);
    if (!(await post(key, bundle, 'confirm')).ok) return fail();
  }
  const input = await askValues(root, bundle);
  if (input.kind !== 'values') return dismiss(key, bundle, input.kind);
  const sealed = await sealAnswer(bundle, input.values, key);
  if (!(await post(key, bundle, 'answer', JSON.stringify(sealed))).ok) return fail();
  notice.textContent = '보냈습니다';
  return true;
}

async function dismiss(key: DeviceKey, bundle: RequestBundle, kind: Choice['kind']): Promise<boolean> {
  if (!(await post(key, bundle, kind)).ok) return fail();
  notice.textContent = DONE[kind];
  return true;
}

function fail(): boolean {
  notice.textContent = '보내지 못했습니다';
  return false;
}

async function run(): Promise<void> {
  const key = await loadOrCreateDeviceKey();
  const refused = new Set<string>();
  const nav = document.querySelector('nav')!;
  const tabs = tabBar(nav, [root, notice], document.querySelector<HTMLElement>('#screen')!, key);
  let failed: string | undefined;
  // 첫 조회는 바로 답을 받아 빈 상태를 보이고, 그 뒤로는 요청이 생길 때까지 서버가 붙든다.
  let path = '/api/requests';
  for (;;) {
    const response = await signedFetch(key, 'GET', path);
    path = '/api/requests?wait=1';
    if (response.status === 401) {
      tabs.hide();
      notice.textContent = '등록되지 않은 기기';
      if (!(await enroll(root, notice, key.publicKey))) return;
      path = '/api/requests';
      continue;
    }
    if (!response.ok) throw new Error('api');
    tabs.show();
    const { requests, knownHosts } = PendingRequests.parse(await response.json());
    const next = requests.find((r) => !refused.has(r.bundle.requestId));
    if (!next) {
      // 보일 수 없는 요청만 남으면 긴 대기가 바로 돌아오므로 여기서 멈춘다.
      if (requests.length > 0) return;
      if (!notice.textContent) root.textContent = '대기 중인 요청이 없습니다';
      continue;
    }
    // 보내지 못한 요청이 다시 보이면 알림을 남겨 둔다.
    if (next.bundle.requestId !== failed) notice.textContent = '';
    const bundle = await verified(next);
    if (bundle) {
      const sent = await answer(key, bundle, knownHosts.includes(new URL(bundle.origin).host));
      failed = sent ? undefined : bundle.requestId;
    } else {
      refused.add(next.bundle.requestId);
      notice.textContent = '요청의 서명을 확인할 수 없습니다';
    }
  }
}

run().catch(() => {
  notice.textContent = '서버에 연결할 수 없습니다';
});
