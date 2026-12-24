// 화면으로 하는 등록과 페어링, 그리고 브라우저 키 보관소 읽기.
import { expect, type Page, type Worker } from '@playwright/test';
import { KEYSTORE } from '@passknock/protocol/keystore';
import { ko } from '@passknock/protocol/texts';

/** 페이지와 서비스 워커 */
type Target = Pick<Worker, 'evaluate'>;

export interface BrowserDevice {
  publicKey: string;
  extractable: boolean;
}

/** 페이지와 서비스 워커 어느 쪽에서도 돈다. */
function readSelf({ database, device }: typeof KEYSTORE): Promise<BrowserDevice | null> {
  return new Promise((resolve) => {
    const open = indexedDB.open(database, 1);
    // 앱보다 먼저 빈 보관소를 만들지 않는다.
    open.onupgradeneeded = () => open.transaction!.abort();
    open.onerror = () => resolve(null);
    open.onsuccess = () => {
      const get = open.result.transaction(device).objectStore(device).get('self');
      get.onsuccess = () => {
        const pair = get.result as { publicKey: string; privateKey: CryptoKey } | undefined;
        open.result.close();
        resolve(pair ? { publicKey: pair.publicKey, extractable: pair.privateKey.extractable } : null);
      };
    };
  });
}

export async function deviceKeyOf(target: Target): Promise<BrowserDevice> {
  let found: BrowserDevice | null = null;
  await expect.poll(async () => (found = await target.evaluate(readSelf, KEYSTORE))).not.toBeNull();
  return found!;
}

/** 설치 코드로 첫(또는 새로 낸 코드의) 휴대폰을 등록한다. `login` 이면 OIDC 로그인부터 한다. */
export async function registerPhone(phone: Page, serverUrl: string, installCode: string, login = true, texts = ko): Promise<void> {
  await phone.goto(serverUrl);
  if (login) await phone.getByRole('button', { name: texts.logIn }).click();
  await phone.getByLabel(texts.installCode).fill(installCode);
  await phone.getByRole('button', { name: texts.register }).click();
  await expect(phone.getByText(texts.noRequests)).toBeVisible();
}

export async function openSettings(extension: Worker, page: Page): Promise<void> {
  await page.goto(`chrome-extension://${new URL(extension.url()).host}/options.html`);
}

/** 설정 화면에 서버 주소를 넣어 페어링을 시작한다. */
export async function startPairing(settings: Page, serverUrl: string, texts = ko): Promise<void> {
  await settings.getByLabel(texts.html.developer).check();
  await settings.getByLabel(texts.html.serverAddress).fill(serverUrl);
  await settings.getByRole('button', { name: texts.html.pair }).click();
}

/** 두 화면의 확인 번호가 같은지 보고 새 기기에서 「같음」, 휴대폰에서 「승인」. */
export async function matchAndApprove(joiner: Page, phone: Page, texts = ko): Promise<void> {
  await phone.getByRole('button', { name: texts.checkNumber }).click();
  const code = phone.locator('#pairing .code');
  await expect(code).toHaveText(/^\d{3} \d{3}$/);
  await expect(joiner.getByText(await code.innerText())).toBeVisible();
  await joiner.getByRole('button', { name: texts.html.same, exact: true }).click();
  await phone.getByRole('button', { name: texts.approve }).click();
}
