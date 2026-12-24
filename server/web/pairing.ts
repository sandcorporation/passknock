// 페어링의 화면. 새 휴대폰이 들어오는 쪽과, 등록된 휴대폰이 승인하는 쪽.
import {
  ApproverView,
  denyPairing,
  joinPairing,
  reviewPairing,
  type DeviceCall,
  type PairingState,
  type Review,
} from '@passknock/protocol';
import { addPins, pinnedPeers, replacePins, syncPins, type DeviceKey } from '@passknock/protocol/keystore';
import { element } from './form.ts';
import type { Poll } from './poll.ts';
import { t } from './texts.ts';

export function after(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

function button(text: string, run: () => void): HTMLButtonElement {
  const node = element('button', text);
  node.type = 'button';
  node.addEventListener('click', () => {
    node.disabled = true;
    run();
  });
  return node;
}

function codeLine(code: string): HTMLElement {
  const node = element('p', code);
  node.className = 'code';
  return node;
}

/** 이 휴대폰을 등록된 휴대폰에 연결한다. 성공하면 참. */
export async function joinAsPhone(root: HTMLElement, notice: HTMLElement, key: DeviceKey): Promise<boolean> {
  const audience = location.origin;
  const leaving = new AbortController();
  const leave = () => leaving.abort();
  addEventListener('pagehide', leave);
  const cancel = button(t.html.cancel, leave);
  cancel.className = 'secondary';
  notice.textContent = '';
  root.replaceChildren(element('p', t.waitingForRegisteredPhone), cancel);

  const result = await joinPairing({
    audience,
    self: { kind: 'phone', publicKey: key.publicKey },
    after,
    signal: leaving.signal,
    confirm: (code) =>
      new Promise((resolve) => {
        const same = button(t.html.same, () => {
          root.replaceChildren(codeLine(code), element('p', t.waitingForApproval), cancel);
          resolve(true);
        });
        const different = button(t.html.different, () => resolve(false));
        different.className = 'secondary';
        root.replaceChildren(codeLine(code), same, different);
      }),
  });
  removeEventListener('pagehide', leave);
  root.replaceChildren();
  if (!result.ok) {
    notice.textContent = t.joinFailures[result.reason];
    return false;
  }
  await replacePins(audience, [result.approver]);
  return true;
}

/** 새 기기의 요청을 보이고, 누른 것만 진행한다. 저절로 번호를 다시 만들지 않는다. */
export async function watchPairings(
  root: HTMLElement,
  key: DeviceKey,
  call: DeviceCall,
  poll: Poll,
  signal: AbortSignal,
): Promise<void> {
  const card = element('div');
  const notice = element('p');
  notice.setAttribute('role', 'status');
  // 알릴 것이 없으면 요청 화면의 상태와 겹치지 않게 숨긴다.
  const say = (text: string) => {
    notice.textContent = text;
    notice.hidden = !text;
  };
  say('');
  root.replaceChildren(card, notice);
  /** 지금 화면에 보이는 페어링 */
  let shown: { id: string; leaving: AbortController } | undefined;

  const clear = () => {
    shown?.leaving.abort();
    shown = undefined;
    card.replaceChildren();
  };

  const deny = (pairingId: string) => {
    const node = button(t.deny, () => {
      clear();
      void denyPairing(call, pairingId);
    });
    node.className = 'secondary';
    return node;
  };

  function showCode(review: Review, pairingId: string) {
    const approve = button(t.approve, () => {
      void (async () => {
        await syncPins(location.origin, { deviceId: key.deviceId, kind: 'phone' }, call);
        const accepted = await review.approve(await pinnedPeers());
        if (accepted) await addPins([review.joiner]);
        say(accepted ? t.connected : t.cannotConnect);
      })().catch(() => say(t.cannotConnect));
    });
    card.replaceChildren(element('h2', t.kinds[review.joiner.kind]), codeLine(review.code), approve, deny(pairingId));
  }

  async function review(pairing: PairingState, signal: AbortSignal) {
    card.replaceChildren(element('p', t.waitingForNewDevice), deny(pairing.pairingId));
    const result = await reviewPairing({ audience: location.origin, self: key, call, pairing, after, signal });
    if (signal.aborted) return;
    if (result.ok) return showCode(result.review, pairing.pairingId);
    card.replaceChildren();
    if (result.reason === 'mismatch') say(t.keyMismatch);
  }

  function show(pairing: PairingState) {
    clear();
    const leaving = new AbortController();
    shown = { id: pairing.pairingId, leaving };
    say('');
    // 확약을 낸 화면이 새로 열렸으면 이어 갈 수 없다.
    if (pairing.approverId) {
      if (pairing.approverId === key.deviceId) card.replaceChildren(element('h2', t.connectNewDevice), deny(pairing.pairingId));
      return;
    }
    const start = button(t.checkNumber, () => {
      review(pairing, leaving.signal).catch(() => say(t.cannotConnect));
    });
    card.replaceChildren(element('h2', t.connectNewDevice), start, deny(pairing.pairingId));
  }

  // 이 휴대폰이 폐기되면 카드를 거둔다.
  signal.addEventListener('abort', () => {
    clear();
    root.replaceChildren();
  });
  let revision: number | undefined;
  while (!signal.aborted) {
    const query = revision === undefined ? '' : `?after=${revision}`;
    let view: ApproverView;
    try {
      const response = await poll(`/api/pairing${query}`, '/api/pairing', signal);
      if (!response.ok) return clear();
      view = ApproverView.parse(await response.json());
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    revision = view.revision;
    const { pairing } = view;
    if (pairing?.status !== 'open') clear();
    else if (pairing.pairingId !== shown?.id) show(pairing);
  }
}
