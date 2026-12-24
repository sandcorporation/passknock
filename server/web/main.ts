import { PendingRequests, sealAnswer, verifyRequest, type RequestBundle, type SignedRequest } from '@passknock/protocol';
import { loadOrCreateDeviceKey, pinnedPublicKey, type DeviceKey } from '@passknock/protocol/keystore';
import { signedFetch } from './api.ts';
import { enroll } from './enroll.ts';
import { askValues } from './form.ts';
import { tabBar } from './manage.ts';

const root = document.querySelector<HTMLElement>('#app')!;
const notice = document.querySelector<HTMLElement>('#notice')!;

async function verified(request: SignedRequest): Promise<RequestBundle | undefined> {
  const extensionKey = await pinnedPublicKey(request.signerId);
  if (!extensionKey) return undefined;
  return verifyRequest(request, extensionKey, Date.now()).catch(() => undefined);
}

async function answer(key: DeviceKey, bundle: RequestBundle): Promise<void> {
  const values = await askValues(root, bundle);
  const sealed = await sealAnswer(bundle, values, key);
  const path = `/api/requests/${encodeURIComponent(bundle.requestId)}/answer`;
  const response = await signedFetch(key, 'POST', path, JSON.stringify(sealed));
  notice.textContent = response.ok ? '보냈습니다' : '보내지 못했습니다';
}

async function run(): Promise<void> {
  const key = await loadOrCreateDeviceKey();
  const refused = new Set<string>();
  const nav = document.querySelector('nav')!;
  const tabs = tabBar(nav, [root, notice], document.querySelector<HTMLElement>('#screen')!, key);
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
    const { requests } = PendingRequests.parse(await response.json());
    const next = requests.find((r) => !refused.has(r.bundle.requestId));
    if (!next) {
      // 보일 수 없는 요청만 남으면 긴 대기가 바로 돌아오므로 여기서 멈춘다.
      if (requests.length > 0) return;
      if (!notice.textContent) root.textContent = '대기 중인 요청이 없습니다';
      continue;
    }
    notice.textContent = '';
    const bundle = await verified(next);
    if (bundle) await answer(key, bundle);
    else {
      refused.add(next.bundle.requestId);
      notice.textContent = '요청의 서명을 확인할 수 없습니다';
    }
  }
}

run().catch(() => {
  notice.textContent = '서버에 연결할 수 없습니다';
});
