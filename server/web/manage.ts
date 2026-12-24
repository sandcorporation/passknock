// 대기 옆의 화면: 기기, 토큰, 기록, 설정(알림, 저장된 사이트). 볼 때마다 새로 읽는다.
import {
  CreatedToken,
  deviceCall,
  DeviceList,
  History,
  PROTOCOL_VERSION,
  TokenList,
  type TokenRequest,
} from '@passknock/protocol';
import type { DeviceKey } from '@passknock/protocol/keystore';
import { element } from './form.ts';
import { isOn, sendTest, serverKey, turnOff, turnOn, unavailable } from './push.ts';
import { t } from './texts.ts';
import { savedStore } from './vault.ts';

interface Screen {
  key: DeviceKey;
  root: HTMLElement;
  notice: HTMLElement;
  /** `origin` 의 저장값을 지운다. 없으면 모두. */
  forget(origin?: string): Promise<void>;
}

const date = (time: number) => new Date(time).toLocaleString(t.locale);

async function call({ key }: Screen, method: string, path: string, body = ''): Promise<unknown> {
  const response = await deviceCall(location.origin, key)(method, path, body);
  if (!response.ok) throw new Error('api');
  return response.status === 204 ? undefined : response.json();
}

/** 실패하면 `failure` 를 보인다. 끝날 때까지 `button` 을 잠근다. */
function attempt(screen: Screen, failure: string, run: () => Promise<void>, button?: HTMLButtonElement): void {
  screen.notice.textContent = '';
  if (button) button.disabled = true;
  run()
    .catch(() => (screen.notice.textContent = failure))
    .finally(() => button && (button.disabled = false));
}

function row(texts: string[], remove?: (button: HTMLButtonElement) => void, label: string = t.revoke): HTMLLIElement {
  const item = element('li');
  item.append(...texts.map((text) => element('div', text)));
  if (remove) {
    const button = element('button', label);
    button.type = 'button';
    button.addEventListener('click', () => remove(button));
    item.append(button);
  }
  return item;
}

function fill(list: HTMLUListElement, rows: HTMLLIElement[], empty: string): void {
  list.replaceChildren(...(rows.length > 0 ? rows : [element('li', empty)]));
}

async function devices(screen: Screen): Promise<void> {
  const list = element('ul');
  screen.root.prepend(list);

  async function refresh(): Promise<void> {
    const { devices } = DeviceList.parse(await call(screen, 'GET', '/api/devices'));
    const phones = devices.filter((device) => device.kind === 'phone').length;
    const rows = devices.map(({ id, kind, createdAt }) => {
      const self = id === screen.key.deviceId;
      const last = kind === 'phone' && phones === 1;
      const name = kind === 'phone' ? t.phone : t.extension;
      return row([self ? t.thisDevice(name) : name, `${id.slice(0, 8)} · ${date(createdAt)}`], (button) => {
        const warning = last
          ? t.lastPhoneWarning
          : t.revokeWarning;
        if ((self || last) && !confirm(warning)) return;
        const remove = async () => {
          await call(screen, 'DELETE', `/api/devices/${id}`);
          if (self) location.reload();
          else await refresh();
        };
        attempt(screen, t.revokeFailed, remove, button);
      });
    });
    fill(list, rows, t.noDevices);
  }

  await refresh();
}

async function tokens(screen: Screen): Promise<void> {
  const form = element('form');
  form.autocomplete = 'off';
  const caption = element('label', t.agentName);
  const name = element('input');
  Object.assign(name, { id: 'agent-name', name: 'agent', required: true, maxLength: 64 });
  caption.htmlFor = name.id;
  const create = element('button', t.create);
  form.append(caption, name, create);
  const created = element('div');
  const list = element('ul');
  screen.root.prepend(form, created, list);

  /** 값은 여기서 한 번만 보인다. 화면을 떠나면 사라진다. */
  function show({ id, token }: CreatedToken): void {
    created.dataset.id = id;
    const label = element('label', t.token);
    const value = element('input');
    Object.assign(value, { id: 'agent-token', readOnly: true, value: token });
    label.htmlFor = value.id;
    value.addEventListener('focus', () => value.select());
    created.replaceChildren(label, value);
  }

  async function refresh(): Promise<void> {
    const { tokens } = TokenList.parse(await call(screen, 'GET', '/api/tokens'));
    const rows = tokens.map(({ id, name, createdAt }) =>
      row([name, date(createdAt)], (button) => {
        const remove = async () => {
          await call(screen, 'DELETE', `/api/tokens/${id}`);
          if (created.dataset.id === id) created.replaceChildren();
          await refresh();
        };
        attempt(screen, t.revokeFailed, remove, button);
      }),
    );
    fill(list, rows, t.noTokens);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const submit = async () => {
      const wanted: TokenRequest = { v: PROTOCOL_VERSION, name: name.value };
      show(CreatedToken.parse(await call(screen, 'POST', '/api/tokens', JSON.stringify(wanted))));
      name.value = '';
      await refresh();
    };
    attempt(screen, t.createFailed, submit, create);
  });
  await refresh();
}

async function records(screen: Screen): Promise<void> {
  const list = element('ul');
  screen.root.prepend(list);
  const { entries } = History.parse(await call(screen, 'GET', '/api/history'));
  const rows = entries.map(({ endedAt, agent, host, status }) =>
    row([host, `${agent} · ${t.status[status]}`, date(endedAt)]),
  );
  fill(list, rows, t.noHistory);
}

async function alerts(screen: Screen, root: HTMLElement): Promise<void> {
  const state = element('p');
  const toggle = element('button');
  const test = element('button', t.push.test);
  toggle.type = test.type = 'button';
  test.className = 'secondary';

  const reason = unavailable();
  if (reason) {
    state.textContent = reason;
    root.append(state);
    return;
  }
  // 누른 뒤에 받아 오면 권한을 물을 때 사용자의 동작이 끊길 수 있다.
  const publicKey = await serverKey(screen.key);
  let on = await isOn();

  const show = () => {
    state.textContent = unavailable() ?? (on ? t.notificationsOn : t.notificationsOff);
    toggle.textContent = on ? t.turnOffNotifications : t.turnOnNotifications;
    toggle.className = on ? 'secondary' : '';
    test.hidden = !on;
  };
  toggle.addEventListener('click', () => {
    const change = async () => {
      if (on) await turnOff(screen.key);
      on = on ? false : await turnOn(screen.key, publicKey);
      show();
    };
    attempt(screen, t.notificationsFailed, change, toggle);
  });
  test.addEventListener('click', () => {
    const send = async () => {
      if (!(await sendTest(screen.key))) throw new Error('push');
      screen.notice.textContent = t.sent;
    };
    attempt(screen, t.notSent, send, test);
  });
  show();
  root.append(state, toggle, test);
}

/** 이 휴대폰에 저장한 사이트. 아이디와 비밀번호는 보이지 않는다. */
async function savedSites(screen: Screen, root: HTMLElement): Promise<void> {
  const list = element('ul');
  const clear = element('button', t.eraseAll);
  clear.type = 'button';
  clear.className = 'secondary';
  root.append(element('h2', t.savedSites), list, clear);

  function remove(button: HTMLButtonElement, origin?: string): void {
    const run = async () => {
      await screen.forget(origin);
      await refresh();
    };
    attempt(screen, t.eraseFailed, run, button);
  }

  async function refresh(): Promise<void> {
    const [saved, passkey] = await Promise.all([savedStore.rows(), savedStore.passkey()]);
    const rows = saved.map(({ origin, formOrigin }) => {
      const texts = [new URL(origin).host];
      if (formOrigin !== origin) texts.push(t.sendsTo(new URL(formOrigin).host));
      return row(texts, (button) => remove(button, origin), t.erase);
    });
    fill(list, rows, t.noSavedSites);
    // 저장값이 없어도 패스키 정보나 PRF 판정이 남아 있으면 처음 상태로 만들 수 있다.
    clear.hidden = saved.length === 0 && passkey === undefined;
  }

  clear.addEventListener('click', () => remove(clear));
  await refresh();
}

async function settings(screen: Screen): Promise<void> {
  const above = element('div');
  const below = element('div');
  screen.root.prepend(above, below);
  // 알림을 불러오지 못해도 저장된 사이트는 보인다.
  await Promise.all([alerts(screen, above), savedSites(screen, below)]);
}

const SCREENS = { devices, tokens, history: records, settings };
const isScreen = (tab: string): tab is keyof typeof SCREENS => tab in SCREENS;

/** `pending` 은 대기 화면의 요소다. 다른 탭을 보는 동안 숨긴다. */
export function tabBar(
  nav: HTMLElement,
  pending: HTMLElement[],
  container: HTMLElement,
  key: DeviceKey,
  forget: Screen['forget'],
) {
  const buttons = [...nav.querySelectorAll('button')];

  function select(tab: string): void {
    for (const button of buttons) button.toggleAttribute('aria-current', button.dataset.tab === tab);
    for (const node of pending) node.hidden = isScreen(tab);
    container.replaceChildren();
    if (!isScreen(tab)) return;
    // 늦게 끝난 앞 탭의 일이 지금 화면에 섞이지 않게 볼 때마다 새 요소를 쓴다.
    const root = element('div');
    const notice = element('p');
    notice.setAttribute('role', 'status');
    root.append(notice);
    container.append(root);
    const screen: Screen = { key, root, notice, forget };
    attempt(screen, t.loadFailed, () => SCREENS[tab](screen));
  }

  for (const button of buttons) button.addEventListener('click', () => select(button.dataset.tab ?? ''));
  return {
    show: () => void (nav.hidden = false),
    openPending: () => select('pending'),
    hide: () => {
      select('pending');
      nav.hidden = true;
    },
  };
}
