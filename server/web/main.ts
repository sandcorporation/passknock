import {
  deviceCall,
  isFinal,
  PendingRequests,
  RequestUpdate,
  sealAnswer,
  verifyRequest,
  type DeviceCall,
  type RequestBundle,
  type SignedRequest,
} from '@passknock/protocol';
import { loadOrCreateDeviceKey, pinnedPublicKey, syncPins, type DeviceKey } from '@passknock/protocol/keystore';
import { enroll } from './enroll.ts';
import { askConfirmation, askSaved, askValues, type Choice } from './form.ts';
import { tabBar } from './manage.ts';
import { browserPage, reopenIfOutdated } from './outdated.ts';
import { watchPairings } from './pairing.ts';
import { browserDeps, createPoll, type Poll } from './poll.ts';
import { resync } from './push.ts';
import { watchRegistration } from './registration.ts';
import { createRemember, removeSaved, wipeSaved, type Offer, type Remember } from './remember.ts';
import { OPEN_REQUEST } from './sw-message.ts';
import { t } from './texts.ts';
import { localize } from '@passknock/protocol/texts';
import { browserPasskeys, savedStore } from './vault.ts';

localize(document, t);
const root = document.querySelector<HTMLElement>('#app')!;
const notice = document.querySelector<HTMLElement>('#notice')!;
const pairing = document.querySelector<HTMLElement>('#pairing')!;
const offline = document.querySelector<HTMLElement>('#offline')!;

async function extensionKeyOf(deviceId: string, key: DeviceKey, poll: Poll): Promise<string | undefined> {
  const known = await pinnedPublicKey(deviceId, 'extension');
  if (known) return known;
  // 다른 휴대폰이 승인한 확장은 그 휴대폰의 보증으로 고정한다.
  await syncPins(location.origin, { deviceId: key.deviceId, kind: 'phone' }, (_, path) => poll(path, path));
  return pinnedPublicKey(deviceId, 'extension');
}

async function verified(request: SignedRequest, key: DeviceKey, poll: Poll): Promise<RequestBundle | undefined> {
  const extensionKey = await extensionKeyOf(request.signerId, key, poll);
  if (!extensionKey) return undefined;
  return verifyRequest(request, extensionKey, Date.now()).catch(() => undefined);
}

/** 답과 주소 확인은 본 화면의 임시 키를 함께 보낸다. 그 사이 화면이 바뀌었으면 서버가 받지 않는다. */
function pathOf(bundle: RequestBundle, verb = ''): string {
  return `/api/requests/${encodeURIComponent(bundle.requestId)}${verb}?screen=${encodeURIComponent(bundle.ephemeralKey)}`;
}

/** 보내다 끊겨도 다시 보내지 않는다. 닿지 않은 것은 실패한 답이다. */
function post(call: DeviceCall, bundle: RequestBundle, verb: string, body = ''): Promise<Response> {
  return call('POST', pathOf(bundle, `/${verb}`), body).catch(() => Response.error());
}

/** 휴대폰에 보일 화면 하나 */
interface Screen {
  request: SignedRequest;
  /** 확인한 적이 있는 호스트 */
  known: boolean;
  /** 이어 입력하다가 등록 도메인이 바뀌었다 */
  moved: boolean;
}

const DONE: Record<Choice['kind'], string> = { deny: t.denied, close: t.closed };

type Acted = 'sent' | 'failed' | Choice['kind'];

/** 화면 하나를 묻고 보낸다. `watching` 은 이 화면이 아직 유효한지다. 사용자가 거두면 먼저 끊는다. */
async function answer(
  key: DeviceKey,
  call: DeviceCall,
  bundle: RequestBundle,
  { known, moved }: Screen,
  watching: AbortController,
  memory: Remember,
): Promise<Acted> {
  const dismiss = async (kind: Choice['kind']): Promise<Acted> => {
    // 내가 끝낸 것을 다른 곳에서 끝난 것으로 읽지 않는다.
    watching.abort();
    return (await post(call, bundle, kind)).ok ? kind : 'failed';
  };
  if (!known) {
    const confirmation = await askConfirmation(root, bundle, moved);
    if (confirmation.kind !== 'confirm') return dismiss(confirmation.kind);
    if (!(await post(call, bundle, 'confirm')).ok) return 'failed';
    // 확인하는 사이에 끝났으면 입력칸을 열지 않는다.
    if (watching.signal.aborted) return 'failed';
  }
  // 저장값을 읽지 못해도 직접 입력은 된다.
  const offer = await memory.offer(bundle).catch((): Offer => ({ saved: false, hide: false }));
  if (watching.signal.aborted) return 'failed';
  let values = offer.resume;
  /** 직접 친 화면이면 있다. */
  let typed: { keep?: boolean } | undefined;
  if (!values && offer.saved) {
    const choice = await askSaved(root, bundle);
    if (choice.kind === 'deny' || choice.kind === 'close') return dismiss(choice.kind);
    if (choice.kind === 'saved') {
      values = await memory.approve();
      if (watching.signal.aborted || memory.dropped()) return 'failed';
    }
  }
  if (!values) {
    const input = await askValues(root, bundle, offer);
    if (input.kind !== 'values') return dismiss(input.kind);
    typed = input;
    ({ values } = input);
    // 처음 저장하는 휴대폰은 지문을 묻는다. 사용자가 누른 순간이라야 창이 뜬다. 취소해도 값은 보낸다.
    if (input.keep && !(await memory.hold())) typed = {};
  }
  // 지문 창이 떠 있는 사이에 끝났거나, 화면이 바뀌었거나, 등록이 풀렸으면 보내지 않는다.
  if (watching.signal.aborted || memory.dropped()) return 'failed';
  memory.sent(bundle, values, typed);
  const sealed = await sealAnswer(bundle, values, key);
  return (await post(call, bundle, 'answer', JSON.stringify(sealed))).ok ? 'sent' : 'failed';
}

/** 보는 화면 뒤의 것(다음 화면이나 끝)이 올 때까지. 알 수 없게 되면 undefined. */
async function watch(poll: Poll, bundle: RequestBundle, signal: AbortSignal): Promise<RequestUpdate | undefined> {
  for (;;) {
    const response = await poll(`${pathOf(bundle)}&wait=1`, pathOf(bundle), signal);
    if (!response.ok) return undefined;
    const update = RequestUpdate.parse(await response.json());
    if (update.next || isFinal(update.status)) return update;
  }
}

/**
 * 한 요청의 화면을 끝날 때까지 잇는다. 다른 곳에서 끝나면 입력 화면을 바로 닫고 끝 상태를 보인다.
 * 보내지 못했으면 거짓.
 */
async function follow(
  key: DeviceKey,
  call: DeviceCall,
  poll: Poll,
  first: Screen,
  refused: Set<string>,
  memory: Remember,
): Promise<boolean> {
  let screen = first;
  for (;;) {
    const bundle = await verified(screen.request, key, poll);
    if (!bundle) {
      // 새 판이 서명하는 글을 이 화면이 모르는 것일 수 있다. 받아들이지 않고 새 판으로 다시 연다.
      if (await reopenIfOutdated(browserPage)) return true;
      refused.add(screen.request.bundle.requestId);
      root.replaceChildren();
      notice.textContent = t.badSignature;
      return true;
    }
    const watching = new AbortController();
    // 이 화면이 끝나거나 바뀌면 떠 있는 지문 창을 거둔다.
    watching.signal.addEventListener('abort', memory.withdraw);
    const changed = watch(poll, bundle, watching.signal)
      .catch(() => undefined)
      .then((update) => {
        // 화면을 알 수 없게 되면 푼 값과 키를 버린다.
        if (!update && !watching.signal.aborted) void memory.end();
        return update;
      });
    // 알 수 없게 된 것은 끝난 것이 아니다. 입력 화면을 그대로 둔다.
    const elsewhere = changed.then((update) => (update ? ('elsewhere' as const) : new Promise<never>(() => {})));
    const acted = await Promise.race([answer(key, call, bundle, screen, watching, memory), elsewhere]);
    if (acted === 'failed') {
      watching.abort();
      notice.textContent = t.notSent;
      return false;
    }
    if (acted === 'deny' || acted === 'close') {
      notice.textContent = DONE[acted];
      return true;
    }
    if (acted === 'sent') notice.textContent = t.sent;
    else {
      // 떠 있는 지문 창을 거두고, 늦은 결과가 이 화면에 닿지 않게 한다.
      watching.abort();
      root.replaceChildren();
    }

    const update = await changed;
    watching.abort();
    if (!update) return true;
    if (!update.next) {
      const missed = await memory.end(update.status);
      notice.textContent = missed ? `${t.status[update.status]} · ${t.notSavedOnPhone}` : t.status[update.status];
      return true;
    }
    screen = update.next;
    notice.textContent = '';
  }
}

/** 조회를 멈췄다고 적는다. */
let stop = (): void => {};

async function run(): Promise<void> {
  const key = await loadOrCreateDeviceKey();
  /** 마지막 요청의 저장·승인 판단. 저장값을 지우는 쪽이 여기에 든 것을 먼저 버린다. */
  let memory: Remember | undefined;
  const call = watchRegistration(deviceCall(location.origin, key), () => wipeSaved(savedStore, memory));
  const poll = createPoll(call, browserDeps((is) => (offline.hidden = !is)));
  let watching: AbortController | undefined;
  const refused = new Set<string>();
  const nav = document.querySelector('nav')!;
  const screens = document.querySelector<HTMLElement>('#screen')!;
  const tabs = tabBar(nav, [root, notice], screens, key, (origin) => removeSaved(savedStore, memory, origin));
  let failed: string | undefined;
  let resynced = false;
  let stopped = false;
  // 알림을 누르면 요청이 보이는 화면으로. 조회를 멈춘 화면은 다시 읽는다.
  navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data !== OPEN_REQUEST) return;
    if (stopped) location.reload();
    else tabs.openPending();
  });
  stop = () => (stopped = true);
  // 첫 조회는 바로 답을 받아 빈 상태를 보이고, 그 뒤로는 요청이 생길 때까지 서버가 붙든다.
  let path = '/api/requests';
  for (;;) {
    const response = await poll(path, '/api/requests');
    path = '/api/requests?wait=1';
    if (response.status === 401) {
      tabs.hide();
      watching?.abort();
      watching = undefined;
      notice.textContent = t.unknownDevice;
      await enroll(root, notice, key);
      resynced = false;
      path = '/api/requests';
      continue;
    }
    if (!response.ok) throw new Error('api');
    tabs.show();
    if (!watching) {
      watching = new AbortController();
      watchPairings(pairing, key, call, poll, watching.signal).catch(() => (notice.textContent = t.unreachable));
    }
    // 알림을 다시 알리지 못해도 요청은 보인다.
    if (!resynced) void resync(key).catch(() => {});
    resynced = true;
    const { requests, knownHosts, moved } = PendingRequests.parse(await response.json());
    const next = requests.find((r) => !refused.has(r.bundle.requestId));
    if (!next) {
      // 보일 수 없는 요청만 남으면 긴 대기가 바로 돌아오므로 여기서 멈춘다.
      if (requests.length > 0) return stop();
      if (!notice.textContent) root.textContent = t.noRequests;
      continue;
    }
    // 보내지 못한 요청이 다시 보이면 알림을 남겨 둔다.
    if (next.bundle.requestId !== failed) notice.textContent = '';
    const screen = {
      request: next,
      known: knownHosts.includes(new URL(next.bundle.origin).host),
      moved: moved.includes(next.bundle.requestId),
    };
    const current = createRemember({ store: savedStore, passkeys: browserPasskeys, deviceId: key.deviceId });
    memory = current;
    // 요청이 어떻게 끝나든 푼 값과 키를 버린다.
    const followed = await follow(key, call, poll, screen, refused, current).finally(() => void current.end());
    failed = followed ? undefined : next.bundle.requestId;
  }
}

// 서버가 새 판이면 답을 읽지 못해 여기로 온다.
run().catch(async () => {
  stop();
  if (!(await reopenIfOutdated(browserPage))) notice.textContent = t.unreachable;
});
