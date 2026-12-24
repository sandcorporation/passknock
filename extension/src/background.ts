import { loadOrCreateDeviceKey, pinnedPublicKey } from '@passknock/protocol/keystore';
import { connect, type Connection, type LoginMessage } from './connection.ts';
import { createLogins } from './login.ts';
import { chromeBrowser } from './tabs.ts';

const deviceKey = loadOrCreateDeviceKey();
let connection: Connection | undefined;

const logins = createLogins({
  browser: chromeBrowser,
  send: (message) => connection?.send(message),
  deviceKey: () => deviceKey,
  pinnedPublicKey,
  now: () => Date.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
});

function onLogin(message: LoginMessage): void {
  if (message.type === 'login.open') void logins.open(message);
  else if (message.type === 'login.answer') void logins.answer(message.requestId, message.answer);
  else void logins.cancel(message.requestId);
}

async function reconnect(): Promise<void> {
  const { serverUrl } = await chrome.storage.local.get('serverUrl');
  const key = await deviceKey;
  connection?.close();
  connection = typeof serverUrl === 'string' && serverUrl ? connect(serverUrl, key, onLogin) : undefined;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.serverUrl) void reconnect();
});
// 브라우저를 켤 때 서비스 워커가 깨도록 듣는다. 연결은 아래 최상위 호출이 한다.
chrome.runtime.onStartup.addListener(() => {});
void reconnect();
