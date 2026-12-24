// 열어 둔 화면이 서버의 휴대폰 웹보다 오래됐으면 다시 연다. 비교는 휴대폰 안에서 하고 서버에 싣는 것은 없다.

/** 묶을 때 `app.js` 의 내용에서 만든 값으로 바꾼다(`scripts/build.ts`). */
export const BUILD = '__PASSKNOCK_BUILD__';

/** 다시 연 판들. 탭의 `sessionStorage` 에만 둔다. */
const REOPENED = 'passknock-reopened';

export interface OpenPage {
  /** 지금 도는 화면의 판 */
  build: string;
  fetch(url: string, init: RequestInit): Promise<Response>;
  storage: Pick<Storage, 'getItem' | 'setItem'>;
  reload(): void;
}

export const browserPage: OpenPage = {
  build: BUILD,
  fetch: (url, init) => fetch(url, init),
  // 읽는 것만으로 던지는 브라우저가 있어 쓸 때 꺼낸다.
  get storage() {
    return sessionStorage;
  },
  reload: () => location.reload(),
};

/** 서버의 `app.js` 가 다른 판이면 다시 열고 참. 한 판에서는 한 번만 연다. 던지지 않는다. */
export async function reopenIfOutdated(page: OpenPage): Promise<boolean> {
  try {
    const response = await page.fetch('/app.js', { cache: 'no-store' });
    if (!response.ok || (await response.text()).includes(page.build)) return false;
  } catch {
    return false;
  }
  try {
    const reopened = (page.storage.getItem(REOPENED) ?? '').split(' ');
    // 앞의 프록시가 화면에 옛 파일을 내주면 다시 열어도 같은 판이다.
    if (reopened.includes(page.build)) return false;
    page.storage.setItem(REOPENED, [...reopened, page.build].join(' '));
  } catch {
    // 저장을 못 하는 화면은 위의 비교만으로 끊는다.
  }
  page.reload();
  return true;
}
