import type { FieldValues } from '@passknock/protocol';
import type { Browser, DedicatedTab, PageTarget } from './browser.ts';
import { answered, arrive, REPLY_MS, settle, SETTLE_TIMEOUT_MS, type Settling } from './settle.ts';

const LOAD_TIMEOUT_MS = 15_000;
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

/** 문서 이동과 fetch·XHR 의 시작과 끝. 같은 까닭으로 한 번만 등록한다. */
type TrafficListener = (tabId: number, requestId: string, started: boolean) => void;
const traffic = new Set<TrafficListener>();
const FILTER: chrome.webRequest.RequestFilter = { urls: ['<all_urls>'], types: ['main_frame', 'xmlhttprequest'] };
const tell = (details: { tabId: number; requestId: string }, started: boolean) => {
  for (const listener of [...traffic]) listener(details.tabId, details.requestId, started);
  return undefined;
};
chrome.webRequest.onBeforeRequest.addListener((details) => tell(details, true), FILTER);
chrome.webRequest.onCompleted.addListener((details) => void tell(details, false), FILTER);
chrome.webRequest.onErrorOccurred.addListener((details) => void tell(details, false), FILTER);

const closing = new Set<(tabId: number) => void>();
chrome.tabs.onRemoved.addListener((id) => {
  for (const listener of [...closing]) listener(id);
});

function after(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
}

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

/** 다음 문서 로드. 탭이 닫히면 거짓. */
function watchLoad(tabId: number, timeoutMs: number) {
  const watch = watchTab(tabId, timeoutMs, (change) => change.status === 'complete');
  const onClose = (id: number) => {
    if (id === tabId) watch.finish(false);
  };
  closing.add(onClose);
  void watch.result.then(() => closing.delete(onClose));
  return watch;
}

const isLoaded = (tab: chrome.tabs.Tab) => tab.status === 'complete' && !!tab.url && tab.url !== 'about:blank';

async function waitLoaded(tabId: number): Promise<boolean> {
  const watch = watchTab(tabId, LOAD_TIMEOUT_MS, (_, tab) => isLoaded(tab));
  const current = await chrome.tabs.get(tabId);
  if (isLoaded(current)) watch.finish(true);
  return watch.result;
}

/** 지금 문서의 모습. 볼 수 없거나 `waitMs` 를 넘겨도 답이 없으면 undefined */
const inspect = (tabId: number, waitMs: number, unlike: string | null = null) =>
  answered(look(tabId, waitMs, unlike), waitMs + REPLY_MS, after);

async function look(tabId: number, waitMs: number, unlike: string | null) {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: [PAGE_SCRIPT] });
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId },
      // 인자는 JSON 으로 건너가 `undefined` 를 넘길 수 없다.
      func: (ms: number, sent: string | null) => globalThis.__passknock.inspect(ms, sent ?? undefined),
      args: [waitMs, unlike],
    });
    if (!injection?.result) return undefined;
    return { ...injection.result, documentId: injection.documentId };
  } catch {
    return undefined; // 문서가 넘어가는 중이거나 탭이 닫혔다
  }
}

/** `documentId` 가 탭의 문서가 아니게 되면 `gone` 이 풀린다. 탭 알림이 올 때마다 지금 문서를 본다. */
function watchReplaced(tabId: number, documentId: string) {
  let replaced = () => {};
  const gone = new Promise<undefined>((resolve) => (replaced = () => resolve(undefined)));
  const listener: TabListener = (id) => {
    if (id !== tabId) return;
    void chrome.scripting
      .executeScript({ target: { tabId }, injectImmediately: true, func: () => {} })
      .then(
        ([now]) => {
          if (now && now.documentId !== documentId) replaced();
        },
        () => {},
      );
  };
  listeners.add(listener);
  return { gone, stop: () => void listeners.delete(listener) };
}

/**
 * 값을 넣고 누른다. 누르기 전에 문서가 넘어가면 누르지 못한 것이고 undefined 다.
 * 옛 문서가 뒤로 가기 캐시에 남으면 답이 없어, 탭의 문서가 바뀌면 기다리지 않는다.
 * 누른 뒤의 답은 문서가 넘어가기 전에 온다.
 */
async function fill(tabId: number, documentId: string, expected: PageTarget, values: FieldValues) {
  const replaced = watchReplaced(tabId, documentId);
  try {
    const reply = chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] },
      func: (e: PageTarget, v: FieldValues) => globalThis.__passknock.fill(e, v),
      args: [expected, values],
    });
    const injections = await answered(Promise.race([reply, replaced.gone]), SETTLE_TIMEOUT_MS, after);
    return injections?.[0]?.result;
  } finally {
    replaced.stop();
  }
}

/** 값을 넣고 누른 뒤 다음 화면이 자리 잡을 때까지. 문서가 바뀌는 것과 같은 문서의 칸이 바뀌는 것을 다 본다. */
async function submit(tabId: number, documentId: string, expected: PageTarget, values: FieldValues) {
  /** 누르기 직전부터 시작해 아직 끝나지 않은 통신. 그 전부터 열린 긴 연결은 세지 않는다. */
  const pending = new Set<string>();
  let closed = false;
  let settling: Settling | undefined;
  const onTraffic: TrafficListener = (id, requestId, started) => {
    if (id !== tabId) return;
    if (started) pending.add(requestId);
    else if (!pending.delete(requestId)) return;
    settling?.activity('moved');
  };
  const onTab: TabListener = (id, change) => {
    if (id === tabId) settling?.activity(change.status === 'complete' ? 'loaded' : 'moved');
  };
  const onClose = (id: number) => {
    if (id !== tabId) return;
    closed = true;
    settling?.activity('closed');
  };
  traffic.add(onTraffic);
  listeners.add(onTab);
  closing.add(onClose);
  try {
    const filled = await fill(tabId, documentId, expected, values);
    if (filled === 'button_disabled') return filled;
    if (filled !== 'clicked' || closed) return undefined;
    settling = settle(documentId, {
      look: () => inspect(tabId, 0),
      busy: async () => pending.size > 0 || (await chrome.tabs.get(tabId).catch(() => undefined))?.status !== 'complete',
      after,
    });
    // 같은 문서에 다른 칸이 나타나는 것은 탭 알림이 없어 페이지에서 듣는다.
    const sent = expected.fieldKinds.join();
    void inspect(tabId, SETTLE_TIMEOUT_MS, sent).then((view) => {
      if (view?.fieldKinds.length && view.fieldKinds.join() !== sent) settling?.activity('fresh');
    });
    return await settling.view;
  } finally {
    traffic.delete(onTraffic);
    listeners.delete(onTab);
    closing.delete(onClose);
  }
}

function dedicatedTab(tabId: number): DedicatedTab {
  return {
    inspect: (waitMs) =>
      arrive(waitMs, {
        look: (ms) => inspect(tabId, ms),
        loaded: (ms) => watchLoad(tabId, ms),
        now: () => Date.now(),
      }),
    submit: (documentId, expected, values) => submit(tabId, documentId, expected, values),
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
