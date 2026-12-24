import type { FieldValues } from '@passknock/protocol';
import type { Browser, DedicatedTab, PageTarget } from './browser.ts';

const LOAD_TIMEOUT_MS = 15_000;
const SUBMIT_TIMEOUT_MS = 10_000;
const PAGE_SCRIPT = 'page.js';
const TAB_KEY = 'tab:';

/**
 * 서비스 워커가 꺼지면 임시 키와 함께 어느 탭을 맡았는지도 잊는다. 탭 번호를 세션 보관소에 적어 두고 켜질 때 닫는다.
 * 모듈을 읽을 때 한 번 돌고, 새 탭은 이것이 끝난 뒤에 연다.
 */
const swept = (async () => {
  const keys = Object.keys(await chrome.storage.session.get(null)).filter((key) => key.startsWith(TAB_KEY));
  await Promise.all(keys.map((key) => chrome.tabs.remove(Number(key.slice(TAB_KEY.length))).catch(() => {})));
  await chrome.storage.session.remove(keys);
})();

type TabListener = (id: number, change: { status?: string }, tab: chrome.tabs.Tab) => void;
const listeners = new Set<TabListener>();
/**
 * 기다릴 때마다 크롬에 등록하면 등록이 닿기 전에 지나간 알림을 잃는다(브라우저를 켠 뒤 첫 탭에서 `complete` 가 안 온다).
 * 서비스 워커가 켜질 때 한 번 등록하고 안에서 나눠 준다.
 */
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  for (const listener of [...listeners]) listener(id, change, tab);
});

/** 탭 갱신이 `done` 에 맞으면 참, 시간이 다 되면 거짓. */
function watchTab(tabId: number, timeoutMs: number, done: (change: { status?: string }, tab: chrome.tabs.Tab) => boolean) {
  let finish: (hit: boolean) => void = () => {};
  const listener: TabListener = (id, change, tab) => {
    if (id === tabId && done(change, tab)) finish(true);
  };
  const result = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => finish(false), timeoutMs);
    finish = (hit) => {
      clearTimeout(timer);
      listeners.delete(listener);
      resolve(hit);
    };
    listeners.add(listener);
  });
  return { result, finish };
}

const isLoaded = (tab: chrome.tabs.Tab) => tab.status === 'complete' && !!tab.url && tab.url !== 'about:blank';

async function waitLoaded(tabId: number): Promise<boolean> {
  const watch = watchTab(tabId, LOAD_TIMEOUT_MS, (_, tab) => isLoaded(tab));
  const current = await chrome.tabs.get(tabId);
  if (isLoaded(current)) watch.finish(true);
  return watch.result;
}

function dedicatedTab(tabId: number): DedicatedTab {
  return {
    async inspect(waitMs) {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, files: [PAGE_SCRIPT] });
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId },
          func: (ms: number) => globalThis.__passknock.inspect(ms),
          args: [waitMs],
        });
        if (!injection?.result) return undefined;
        return { ...injection.result, documentId: injection.documentId };
      } catch {
        return undefined; // 문서가 넘어가는 중이거나 탭이 닫혔다
      }
    },

    async submit(documentId: string, expected: PageTarget, values: FieldValues) {
      const next = watchTab(tabId, SUBMIT_TIMEOUT_MS, (change) => change.status === 'complete');
      try {
        const [injection] = await chrome.scripting.executeScript({
          target: { tabId, documentIds: [documentId] },
          func: (e: PageTarget, v: FieldValues) => globalThis.__passknock.fill(e, v),
          args: [expected, values],
        });
        if (!injection?.result) return false;
        return await next.result;
      } finally {
        next.finish(false);
      }
    },

    async close() {
      await chrome.tabs.remove(tabId).catch(() => {});
      await chrome.storage.session.remove(TAB_KEY + tabId);
    },
  };
}

export const chromeBrowser: Browser = {
  async open(url) {
    await swept;
    // 주소로 바로 만든다. 빈 탭을 연 뒤 옮기면 executeScript 가 멈추는 일이 있다.
    const tab = await chrome.tabs.create({ url, active: false });
    const tabId = tab.id!;
    await chrome.storage.session.set({ [TAB_KEY + tabId]: true });
    const dedicated = dedicatedTab(tabId);
    try {
      // AI 탭 그룹 밖에 둔다.
      if (tab.groupId !== -1) await chrome.tabs.ungroup(tabId);
      if (!(await waitLoaded(tabId))) throw new Error('load timeout');
    } catch (error) {
      await dedicated.close();
      throw error;
    }
    return dedicated;
  },
};
