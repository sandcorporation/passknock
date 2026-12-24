import { deviceCall } from '@passknock/protocol';
import { loadOrCreateDeviceKey, pairedServer, pinnedPublicKey, syncPins } from '@passknock/protocol/keystore';
import { connect, webSocket, type Connection, type LoginMessage } from './connection.ts';
import { createLogins } from './login.ts';
import { chromeBrowser } from './tabs.ts';

const RECONNECT_ALARM = 'reconnect';
/** 크롬이 허락하는 가장 짧은 간격. 120 전에는 1분으로 늘려 잡는다. */
const ALARM_MINUTES = 0.5;

const deviceKey = loadOrCreateDeviceKey();
let connection: Connection | undefined;
/** 지금 서버가 이 확장의 메시지 형식을 받지 않는다. */
let serverOutdated = false;

function after(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

/** 고정한 휴대폰의 키. 새 휴대폰은 이미 고정한 휴대폰의 보증이 있어야 고정한다. */
async function phonePublicKey(deviceId: string): Promise<string | undefined> {
  const known = await pinnedPublicKey(deviceId, 'phone');
  if (known) return known;
  const server = await pairedServer();
  if (server) {
    const key = await deviceKey;
    await syncPins(server, { deviceId: key.deviceId, kind: 'extension' }, deviceCall(server, key)).catch(() => {});
  }
  const synced = await pinnedPublicKey(deviceId, 'phone');
  if (!synced) {
    await chrome.action.setBadgeText({ text: '!' });
    await chrome.storage.local.set({ untrustedPhone: true });
  }
  return synced;
}

const logins = createLogins({
  browser: chromeBrowser,
  send: (message) => connection?.send(message),
  serverOutdated: () => serverOutdated,
  deviceKey: () => deviceKey,
  pinnedPublicKey: phonePublicKey,
  // 페어링의 서버 주소와 같은 개발 설정 하나다. 켠 적이 없으면 꺼져 있다.
  allowLocalhost: async () => (await chrome.storage.local.get('developer')).developer === true,
  now: () => Date.now(),
  after,
});

function onLogin(message: LoginMessage): void {
  if (message.type === 'login.open') void logins.open(message);
  else if (message.type === 'login.cancel') void logins.cancel(message.requestId);
  else void logins.answer(message.requestId, message.answer);
}

async function reconnect(): Promise<void> {
  const server = await pairedServer();
  const { rejected } = await chrome.storage.local.get('rejected');
  const key = await deviceKey;
  connection?.close();
  connection =
    server && !rejected
      ? connect(server, key, {
          open: webSocket,
          after,
          holding: logins.holding,
          // 설정 화면이 읽는다.
          outdated: (value) => {
            serverOutdated = value;
            void chrome.storage.local.set({ serverOutdated: value });
          },
          ready: logins.resend,
          login: onLogin,
          // 서비스 워커가 다시 켜져도 붙지 않게 저장한다. 다시 페어링할 때 지운다.
          rejected: () => void chrome.storage.local.set({ rejected: true }),
        })
      : undefined;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // 페어링을 마치면 `pairedAt` 이 바뀌고 거절 표시가 지워진다.
  if (changes.pairedAt || (changes.rejected && !changes.rejected.newValue)) void reconnect();
});
chrome.action.onClicked.addListener(() => void chrome.runtime.openOptionsPage());
// 브라우저를 켤 때 서비스 워커가 깨도록 듣는다. 연결은 아래 최상위 호출이 한다.
chrome.runtime.onStartup.addListener(() => {});
// 서비스 워커가 꺼졌으면 알람이 깨우고, 켜지며 아래 호출이 다시 붙는다.
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === RECONNECT_ALARM) connection?.ensure();
});
void chrome.alarms.get(RECONNECT_ALARM).then(async (alarm) => {
  if (!alarm) await chrome.alarms.create(RECONNECT_ALARM, { periodInMinutes: ALARM_MINUTES });
});
void reconnect();
