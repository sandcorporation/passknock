// 공격과 거절 시험의 걸음: 요청, 휴대폰의 확인과 입력, 휴대폰 키로 직접 부르기.
import type { Page } from '@playwright/test';
import { apiSigningBytes, API_HEADERS, deviceIdOf, PendingRequests, toBase64Url } from '@passknock/protocol';
import { KEYSTORE } from '@passknock/protocol/keystore';
import { QUIET_MS } from '../extension/src/settle.ts';
import { deviceKeyOf } from './devices.ts';
import { expect, type LoginState, type Stack } from './fixtures.ts';

export const LABELS = { username: '아이디', password: '비밀번호', code: '인증번호' } as const;

/** 로그인을 요청하고 확장이 연 전용 탭을 함께 준다. */
export async function request(stack: Stack, url: string) {
  const opened = stack.context.waitForEvent('page');
  const requested = await stack.mcp('request_login', { url });
  expect(requested.status).toBe('pending');
  const dedicated = await opened;
  return { id: requested.id, dedicated, closed: dedicated.waitForEvent('close') };
}

/** 앞의 로그인이 남긴 사이트 세션을 버리고 다시 요청한다. */
export async function requestAgain(stack: Stack, url: string) {
  await stack.context.clearCookies();
  return request(stack, url);
}

/** 휴대폰에서 처음 보는 주소를 확인한다. */
export async function confirm(stack: Stack): Promise<Page> {
  await stack.phone.goto(stack.server.url);
  await tap(stack.phone, '주소 확인');
  return stack.phone;
}

/**
 * 휴대폰에 글이 `text` 인 `tag` 가 그려진 프레임에 알아챈다. Playwright 의 재시도는 간격이 0.5초까지 늘어,
 * 화면이 넘어갈 때마다 그만큼 늦게 알 수 있다.
 */
export async function drawn(phone: Page, tag: 'label' | 'button', text: string): Promise<void> {
  await phone.waitForFunction(
    ([selector, wanted]) => [...document.querySelectorAll(selector)].some((node) => node.textContent === wanted),
    [tag, text] as const,
  );
}

export async function field(phone: Page, label: string) {
  await drawn(phone, 'label', label);
  return phone.getByLabel(label);
}

/** 단추가 그려지는 대로 누른다. */
export async function tap(phone: Page, name: string): Promise<void> {
  await drawn(phone, 'button', name);
  await phone.getByRole('button', { name }).click();
}

export async function enter(phone: Page, values: Partial<Record<keyof typeof LABELS, string>>): Promise<void> {
  for (const [kind, value] of Object.entries(values)) {
    await (await field(phone, LABELS[kind as keyof typeof LABELS])).fill(value);
  }
  await phone.getByRole('button', { name: '로그인' }).click();
}

/** 끝날 때까지. `needs_code` 를 받은 뒤에는 다음 변화를 기다린다. */
export async function ended(stack: Stack, id: string): Promise<LoginState> {
  let state: LoginState;
  do state = await stack.mcp('wait_login', { id });
  while (state.status === 'pending' || state.status === 'needs_code');
  return state;
}

/**
 * 아무것도 바뀌지 않는 화면은 조용한 시간이 지나야 거절로 본다. 확장의 그 타이머를 당기고, 돌려준 함수로 되돌린다.
 * 사이트가 문서를 옮기지 않고 모든 값을 거절하는 시험, 저장값을 만드는 준비 걸음, 확장의 판단 시간을 보지 않는
 * 문서를 옮기는 사이트의 걸음에서만 쓴다.
 */
export async function shortenQuiet(stack: Stack): Promise<() => Promise<void>> {
  await stack.extension.evaluate((quiet) => {
    const real = globalThis.setTimeout;
    Object.assign(globalThis, {
      pkRestoreTimers: () => (globalThis.setTimeout = real),
      setTimeout: (run: () => void, ms?: number) => real(run, ms === quiet ? quiet / 5 : ms),
    });
  }, QUIET_MS);
  return () => stack.extension.evaluate(() => (globalThis as unknown as { pkRestoreTimers(): void }).pkRestoreTimers());
}

/** 이 주소의 호스트가 받은 POST 의 경로 */
export const postsTo = (stack: Stack, url: string): string[] =>
  stack.site.posts.filter((visit) => visit.host === new URL(url).host).map((visit) => visit.path);

/** 전용 탭의 지금 문서가 받은 입력을 모은다. 사이트의 스크립트가 보는 것과 같다. */
export async function watchInputs(dedicated: Page): Promise<string[]> {
  const typed: string[] = [];
  await dedicated.exposeFunction('pkTyped', (value: string) => void typed.push(value));
  await dedicated.evaluate(() => {
    const report = (window as unknown as { pkTyped: (value: string) => void }).pkTyped;
    addEventListener('input', (event) => report((event.target as HTMLInputElement).value), true);
  });
  return typed;
}

/** 브라우저의 키 보관소에 있는 자기 키로 서명한다. 개인 키는 꺼내지 못해 그 화면 안에서 서명한다. */
function signWithSelf({ store, data }: { store: typeof KEYSTORE; data: number[] }): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(store.database, 1);
    open.onerror = () => reject(new Error('indexeddb'));
    open.onsuccess = () => {
      const get = open.result.transaction(store.device).objectStore(store.device).get('self');
      get.onsuccess = () => {
        open.result.close();
        const { privateKey } = get.result as { privateKey: CryptoKey };
        crypto.subtle
          .sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, new Uint8Array(data))
          .then((signature) => resolve([...new Uint8Array(signature)]), reject);
      };
    };
  });
}

/** 그 화면의 기기 키로 서명한 API 호출. 답을 바꾸거나 다시 보내는 쪽이 할 수 있는 가장 센 것이다. */
export async function callAs(
  phone: Page,
  serverUrl: string,
  method: string,
  path: string,
  body = '',
): Promise<Response> {
  const { publicKey } = await deviceKeyOf(phone);
  const time = Date.now();
  const nonce = crypto.randomUUID();
  const bytes = await apiSigningBytes({ audience: serverUrl, method, path, time, nonce, body });
  const signature = await phone.evaluate(signWithSelf, { store: KEYSTORE, data: [...bytes] });
  return fetch(serverUrl + path, {
    method,
    headers: {
      [API_HEADERS.device]: await deviceIdOf(publicKey),
      [API_HEADERS.time]: String(time),
      [API_HEADERS.nonce]: nonce,
      [API_HEADERS.signature]: toBase64Url(new Uint8Array(signature)),
    },
    ...(body && { body }),
  });
}

/** 휴대폰에 지금 보이는 요청의 서명한 묶음 */
export async function pendingBundle(stack: Stack) {
  const response = await callAs(stack.phone, stack.server.url, 'GET', '/api/requests?wait=1');
  return PendingRequests.parse(await response.json()).requests[0]!.bundle;
}

export const answerPath = (bundle: { requestId: string; ephemeralKey: string }): string =>
  `/api/requests/${bundle.requestId}/answer?screen=${bundle.ephemeralKey}`;
