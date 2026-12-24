import { loadOrCreateDeviceKey, pinnedPublicKey } from '@passknock/protocol/keystore';
import { connect, webSocket, type Connection, type LoginMessage } from './connection.ts';
import { createLogins } from './login.ts';
import { chromeBrowser } from './tabs.ts';

const RECONNECT_ALARM = 'reconnect';
/** 크롬이 허락하는 가장 짧은 간격. 120 전에는 1분으로 늘려 잡는다. */
const ALARM_MINUTES = 0.5;

const deviceKey = loadOrCreateDeviceKey();
let connection: Connection | undefined;

function after(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

const logins = createLogins({
  browser: chromeBrowser,
  send: (message) => connection?.send(message),
  deviceKey: () => deviceKey,
  pinnedPublicKey,
  now: () => Date.now(),
  after,
});

function onLogin(message: LoginMessage): void {
  if (message.type === 'login.open') void logins.open(message);
  else if (message.type === 'login.cancel') void logins.cancel(message.requestId);
  else void logins.answer(message.requestId, message.answer);
}

async function reconnect(): Promise<void> {
  const { serverUrl, rejected } = await chrome.storage.local.get(['serverUrl', 'rejected']);
  const key = await deviceKey;
  connection?.close();
  connection =
    typeof serverUrl === 'string' && serverUrl && !rejected
      ? connect(serverUrl, key, {
          open: webSocket,
          after,
          holding: logins.holding,
          ready: logins.resend,
          login: onLogin,
          // 서비스 워커가 다시 켜져도 붙지 않게 저장한다. 다시 짝지을 때 지운다.
          rejected: () => void chrome.storage.local.set({ rejected: true }),
        })
      : undefined;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  // 서버 주소가 바뀌면 거절 표시를 지운다. 같은 서버와 다시 짝지을 때는 `rejected` 만 지운다.
  if (changes.serverUrl) void chrome.storage.local.remove('rejected').then(reconnect);
  else if (changes.rejected && !changes.rejected.newValue) void reconnect();
});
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
