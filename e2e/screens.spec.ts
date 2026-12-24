// 휴대폰 화면. 390px 에서 가로로 넘치지 않고, 주요 단추는 키보드만으로 누른다.
import { devices, type Page } from '@playwright/test';
import { openSettings, startPairing } from './devices.ts';
import { expect, test } from './fixtures.ts';

const SIZE = { width: 390, height: 844 };
/** 줄을 바꿀 곳이 없는 긴 이름 */
const LONG = 'a'.repeat(50);

async function fits(page: Page): Promise<void> {
  const [scroll, client] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    document.documentElement.clientWidth,
  ]);
  expect(scroll).toBeLessThanOrEqual(client);
}

/** Tab 으로 닿은 다음 Enter 로 누른다. */
async function press(page: Page, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true });
  await expect(button).toBeEnabled();
  for (let tabs = 0; tabs < 30; tabs++) {
    await page.keyboard.press('Tab');
    if (await button.evaluate((node) => node === document.activeElement)) return page.keyboard.press('Enter');
  }
  throw new Error(`Tab 으로 닿지 않는다: ${name}`);
}

test('로그인과 설치 코드 화면', async ({ stack }) => {
  const context = await stack.phone.context().browser()!.newContext({ ...devices['Pixel 7'], viewport: SIZE, locale: 'ko-KR' });
  const phone = await context.newPage();
  await phone.goto(stack.server.url);
  await expect(phone.getByRole('button', { name: '로그인' })).toBeVisible();
  await fits(phone);
  await press(phone, '로그인');
  await expect(phone.getByLabel('설치 코드')).toBeVisible();
  await fits(phone);
  await phone.getByLabel('설치 코드').fill('WRONG');
  await press(phone, '등록');
  await expect(phone.getByText('설치 코드가 틀립니다')).toBeVisible();
  await fits(phone);
  await press(phone, '다른 휴대폰에 연결');
  await expect(phone.getByText('등록된 휴대폰을 기다리는 중')).toBeVisible();
  await fits(phone);
  await press(phone, '취소');
  await expect(phone.getByRole('button', { name: '등록', exact: true })).toBeVisible();
  await context.close();
});

test('처음 보는 호스트 확인과 입력 화면, 그 기록', async ({ stack }) => {
  const { phone, server } = stack;
  const { url, host } = stack.address(LONG);
  await phone.setViewportSize(SIZE);
  await stack.mcp('request_login', { url });
  await phone.goto(server.url);

  await expect(phone.getByRole('button', { name: '주소 확인' })).toBeVisible();
  await fits(phone);
  await press(phone, '주소 확인');
  await expect(phone.getByLabel('비밀번호')).toBeVisible();
  await fits(phone);
  await press(phone, '닫기');
  await expect(phone.getByRole('status')).toHaveText('닫았습니다');

  await press(phone, '기록');
  await expect(phone.getByRole('listitem').filter({ hasText: host })).toBeVisible();
  await fits(phone);
});

test('대기·기기·토큰 화면', async ({ stack }) => {
  const { phone, server } = stack;
  await phone.setViewportSize(SIZE);
  await phone.goto(server.url);
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
  await fits(phone);

  await press(phone, '기기');
  await expect(phone.getByRole('listitem').filter({ hasText: '이 기기' })).toBeVisible();
  await fits(phone);

  await press(phone, '토큰');
  await phone.getByLabel('에이전트 이름').fill(LONG);
  await press(phone, '만들기');
  await expect(phone.getByLabel('토큰', { exact: true })).toBeVisible();
  await fits(phone);
  const made = phone.getByRole('listitem').filter({ hasText: LONG });
  await made.getByRole('button', { name: '폐기' }).press('Enter');
  await expect(made).toHaveCount(0);

});

test('설정 화면에서 알림을 켜고 끄며, 켤 수 없으면 까닭을 보인다', async ({ stack }) => {
  const { phone, server } = stack;
  await phone.setViewportSize(SIZE);
  await phone.goto(server.url);
  await expect(phone.getByText('대기 중인 요청이 없습니다')).toBeVisible();
  // 시험 브라우저에는 알림 권한과 푸시 서비스가 없어 둘만 흉내 낸다. 서비스 워커는 진짜로 올라간다.
  await phone.evaluate(() => {
    Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
    Notification.requestPermission = () => Promise.resolve('granted');
    let current: object | null = null;
    PushManager.prototype.getSubscription = () => Promise.resolve(current as PushSubscription | null);
    PushManager.prototype.subscribe = () => {
      current = {
        endpoint: 'https://push.invalid/send/e2e',
        options: {},
        getKey: (name: string) => new Uint8Array(name === 'auth' ? 16 : 65).fill(4).buffer,
        unsubscribe: () => Promise.resolve(!(current = null)),
      };
      return Promise.resolve(current as PushSubscription);
    };
  });
  await press(phone, '설정');
  await expect(phone.getByText('알림 꺼짐')).toBeVisible();
  await press(phone, '알림 켜기');
  await expect(phone.getByText('알림 켜짐')).toBeVisible();
  await expect(phone.getByRole('button', { name: '시험 알림' })).toBeVisible();
  await fits(phone);
  await press(phone, '알림 끄기');
  await expect(phone.getByText('알림 꺼짐')).toBeVisible();

  // iOS 의 브라우저에는 PushManager 가 없다. 홈 화면에 설치해야 생긴다.
  await phone.evaluate(() => {
    Reflect.deleteProperty(window, 'PushManager');
    Object.defineProperty(navigator, 'userAgent', { value: 'iPhone' });
  });
  await press(phone, '대기');
  await press(phone, '설정');
  await expect(phone.getByText('홈 화면에 추가하면 알림을 켤 수 있습니다')).toBeVisible();
  await fits(phone);
});

test('확장 설정 화면과 페어링 승인 화면은 확인 번호를 가장 크게 보인다', async ({ stack }) => {
  const { context, extension, phone, server } = stack;
  await phone.setViewportSize(SIZE);
  await phone.goto(server.url);
  const settings = await context.newPage();
  await settings.setViewportSize(SIZE);
  await openSettings(extension, settings);
  await expect(settings.getByText(`페어링됨: ${server.url}`)).toBeVisible();
  await fits(settings);
  await startPairing(settings, server.url);

  await expect(phone.getByRole('button', { name: '번호 확인' })).toBeVisible();
  await fits(phone);
  await press(phone, '번호 확인');
  for (const page of [phone, settings]) {
    await expect(page.locator('.code')).toHaveText(/^\d{3} \d{3}$/);
    await expect(page.locator('.code')).toHaveCSS('font-size', '44px');
    await fits(page);
  }
  // 승인하지 않아 앞의 페어링이 그대로 남는다.
  await press(phone, '거절');
  await expect(settings.getByText('휴대폰에서 거절했습니다')).toBeVisible();
  await settings.close();
});
