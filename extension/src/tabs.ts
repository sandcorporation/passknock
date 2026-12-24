import type { FieldValues } from '@passknock/protocol';
import type { Browser, DedicatedTab, PageTarget } from './browser.ts';

const LOAD_TIMEOUT_MS = 15_000;
const SUBMIT_TIMEOUT_MS = 10_000;
const PAGE_SCRIPT = 'page.js';

/** 탭 갱신이 `done` 에 맞으면 참, 시간이 다 되면 거짓. */
function watchTab(tabId: number, timeoutMs: number, done: (change: { status?: string }, tab: chrome.tabs.Tab) => boolean) {
  let finish: (hit: boolean) => void = () => {};
  const listener = (id: number, change: { status?: string }, tab: chrome.tabs.Tab) => {
    if (id === tabId && done(change, tab)) finish(true);
  };
  const result = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => finish(false), timeoutMs);
    finish = (hit) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(hit);
    };
    chrome.tabs.onUpdated.addListener(listener);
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
    },
  };
}

export const chromeBrowser: Browser = {
  async open(url) {
    // 주소로 바로 만든다. 빈 탭을 연 뒤 옮기면 executeScript 가 멈추는 일이 있다.
    const tab = await chrome.tabs.create({ url, active: false });
    const tabId = tab.id!;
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
