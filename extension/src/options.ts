// 설정 화면. 페어링은 이 화면에서만 돈다. 창을 닫으면 거두고, 끝까지 간 결과만 저장한다.
import { cancelPairing, deviceCall, joinPairing, type JoinFailure } from '@passknock/protocol';
import { loadOrCreateDeviceKey, pairedServer, replacePins, syncPins } from '@passknock/protocol/keystore';
import { hostPattern, serverOrigin } from './server-url.ts';

const FAILURES: Record<JoinFailure, string> = {
  busy: '다른 기기를 연결하는 중입니다',
  unreachable: '서버에 연결할 수 없습니다',
  mismatch: '전달받은 키가 맞지 않아 멈췄습니다',
  different: '번호가 달라 취소했습니다',
  denied: '휴대폰에서 거절했습니다',
  expired: '시간이 지났습니다',
  cancelled: '취소했습니다',
};

interface PendingPairing {
  server: string;
  pairingId: string;
}

const find = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const form = find<HTMLFormElement>('server');
const address = find<HTMLInputElement>('url');
const developer = find<HTMLInputElement>('developer');
const start = find<HTMLButtonElement>('start');
const pairing = find('pairing');
const code = find('code');
const same = find<HTMLButtonElement>('same');
const different = find<HTMLButtonElement>('different');
const cancel = find<HTMLButtonElement>('cancel');
const state = find('state');
const notice = find('notice');
const alertLine = find('alert');

let pending: PendingPairing | undefined;

async function render(): Promise<void> {
  const server = await pairedServer();
  const { rejected, untrustedPhone, serverOutdated } = await chrome.storage.local.get([
    'rejected',
    'untrustedPhone',
    'serverOutdated',
  ]);
  state.textContent = !server ? '페어링 안 됨' : `${rejected ? '연결 거절됨' : '페어링됨'}: ${server}`;
  start.textContent = server ? '다시 페어링' : '페어링';
  if (server && !address.value) address.value = server;
  alertLine.textContent = serverOutdated
    ? '서버를 갱신하세요'
    : untrustedPhone
      ? '확인되지 않은 휴대폰의 답을 거절했습니다'
      : '';
}

/** 앞 화면이 남긴 페어링을 거둔다. */
async function dropPrevious(): Promise<void> {
  const stored = await chrome.storage.session.get<{ pairing?: PendingPairing }>('pairing');
  if (stored.pairing) await cancelPairing(stored.pairing.server, stored.pairing.pairingId);
  await chrome.storage.session.remove('pairing');
}

function confirm(shown: string): Promise<boolean> {
  code.textContent = shown;
  same.hidden = different.hidden = false;
  return new Promise((resolve) => {
    same.onclick = () => {
      same.hidden = different.hidden = true;
      notice.textContent = '휴대폰 승인 대기';
      resolve(true);
    };
    different.onclick = () => resolve(false);
  });
}

async function pair(server: string): Promise<void> {
  await dropPrevious();
  const key = await loadOrCreateDeviceKey();
  const stop = new AbortController();
  cancel.onclick = () => stop.abort();
  notice.textContent = '휴대폰을 기다리는 중';
  code.textContent = '';
  same.hidden = different.hidden = true;
  pairing.hidden = false;

  const result = await joinPairing({
    audience: server,
    self: { kind: 'extension', publicKey: key.publicKey },
    signal: stop.signal,
    after: (ms, run) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    onStarted: async (pairingId) => {
      pending = { server, pairingId };
      await chrome.storage.session.set({ pairing: pending });
    },
    confirm,
  });
  pending = undefined;
  await chrome.storage.session.remove('pairing');
  if (!result.ok) {
    pairing.hidden = true;
    notice.textContent = FAILURES[result.reason];
    return;
  }

  await replacePins(server, [result.approver]);
  await syncPins(server, { deviceId: key.deviceId, kind: 'extension' }, deviceCall(server, key)).catch(() => {});
  await chrome.action.setBadgeText({ text: '' });
  await chrome.storage.local.remove(['untrustedPhone', 'serverOutdated']);
  // 서비스 워커는 이 값이 바뀌면 다시 연결한다. 앞에서 서버가 거절했던 표시도 지운다.
  await chrome.storage.local.set({ pairedAt: Date.now(), rejected: false });
  notice.textContent = '';
  // 저장을 마친 뒤에 닫는다.
  pairing.hidden = true;
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const server = serverOrigin(address.value, developer.checked);
  if (!server) {
    notice.textContent = 'https 주소만 됩니다';
    return;
  }
  // 권한 요청은 사용자의 누름이 살아 있을 때 먼저 부른다.
  const granted = chrome.permissions.request({ origins: [hostPattern(server)] });
  start.disabled = true;
  void (async () => {
    if (!(await granted)) {
      notice.textContent = '서버 접근 권한이 필요합니다';
      return;
    }
    await pair(server);
    await render();
  })()
    .catch(() => (notice.textContent = '페어링하지 못했습니다'))
    .finally(() => (start.disabled = false));
});

developer.addEventListener('change', () => void chrome.storage.local.set({ developer: developer.checked }));
// 창을 닫으면 바로 거둔다. 놓치면 다음 페어링이 저장해 둔 id 로 거둔다.
addEventListener('pagehide', () => {
  if (pending) void cancelPairing(pending.server, pending.pairingId);
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes.untrustedPhone || changes.rejected || changes.serverOutdated)) void render();
});

void (async () => {
  const stored = await chrome.storage.local.get('developer');
  // 읽는 사이에 사용자가 켠 것은 끄지 않는다.
  developer.checked ||= stored.developer === true;
  await render();
})();
