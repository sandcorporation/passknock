// 고정한 가짜 표식 값. 실제 자격 증명은 다루지 않는다.
const VALUES = { user: 'PKMARK-USER-7f3a', password: 'PKMARK-PASS-9c1e', otp: '481516' };

const isLoaded = (tab) => tab.status === 'complete' && tab.url !== 'about:blank';

function waitTab(tabId, ready = isLoaded, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const finish = () => {
      chrome.tabs.onUpdated.removeListener(listener);
      clearTimeout(timer);
      resolve();
    };
    const listener = (id, change, tab) => id === tabId && ready(tab) && finish();
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.get(tabId).then((tab) => ready(tab) && finish(), finish);
  });
}

async function inPage(tabId, func, args) {
  await chrome.scripting.executeScript({ target: { tabId }, files: ['page.js'] });
  const [injection] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  return injection?.result;
}

// surface: 'tab' | 'window', swDefense: 'none' | 'remove' | 'bypass'
async function openDedicated(url, { surface = 'tab', swDefense = 'none', active = false }) {
  if (swDefense === 'remove') {
    await chrome.browsingData.remove({ origins: [new URL(url).origin] }, { serviceWorkers: true });
  }
  // about:blank 로 먼저 만들고 곧바로 옮기면 이동이 사라지는 일이 있어, debugger 를 붙일 때만 빈 탭을 거친다.
  const first = swDefense === 'bypass' ? 'about:blank' : url;
  let tab =
    surface === 'window'
      ? (await chrome.windows.create({ url: first, type: 'popup', focused: false })).tabs[0]
      : await chrome.tabs.create({ url: first, active });
  if (tab.groupId !== undefined && tab.groupId !== -1) await chrome.tabs.ungroup(tab.id);
  if (swDefense === 'bypass') {
    await waitTab(tab.id, (t) => t.status === 'complete');
    await chrome.debugger.attach({ tabId: tab.id }, '1.3');
    await chrome.debugger.sendCommand({ tabId: tab.id }, 'Network.enable');
    await chrome.debugger.sendCommand({ tabId: tab.id }, 'Network.setBypassServiceWorker', { bypass: true });
    await chrome.tabs.update(tab.id, { url });
  }
  await waitTab(tab.id);
  return chrome.tabs.get(tab.id);
}

async function fillAndSubmit(tabId) {
  const steps = [];
  let prev = null;
  let opener = false;
  for (let i = 0; i < 10; i++) {
    let result;
    try {
      result = await inPage(tabId, (p, v) => globalThis.__pk.step(p, v), [prev, VALUES]);
    } catch {
      result = undefined; // 주입 중 화면이 넘어갔다
    }
    if (!result) {
      await waitTab(tabId);
      continue;
    }
    if (result.done) return { ok: true, steps, opener };
    if (result.timeout) return { ok: false, reason: '다음 화면이 오지 않음', steps, opener };
    opener ||= result.opener;
    steps.push({ kinds: result.kinds, clicked: result.clicked });
    if (!result.clicked) return { ok: false, reason: '단추를 못 찾음', steps, opener };
    prev = result.sig;
  }
  return { ok: false, reason: '단계가 너무 많음', steps, opener };
}

// directTabId 를 주면 전용 탭 없이 그 탭에 바로 입력한다(비교용).
async function runLogin({ url, holdMs = 0, directTabId, ...options }) {
  const tab = directTabId ? await chrome.tabs.get(directTabId) : await openDedicated(url, options);
  const keepAlive = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let result;
  try {
    result = await fillAndSubmit(tab.id);
    result.tabId = tab.id;
    result.groupId = (await chrome.tabs.get(tab.id)).groupId;
    await chrome.storage.local.set({ lastResult: result });
    if (holdMs) await new Promise((resolve) => setTimeout(resolve, holdMs));
  } finally {
    clearInterval(keepAlive);
    if (!directTabId) await chrome.tabs.remove(tab.id);
  }
  return result;
}

async function inspectLogin(url, timeoutMs = 15000) {
  const tab = await openDedicated(url, { active: true });
  try {
    return await inPage(tab.id, (ms) => globalThis.__pk.inspect(ms), [timeoutMs]);
  } catch (error) {
    const current = await chrome.tabs.get(tab.id);
    return { error: String(error.message ?? error), url: current.url, title: current.title };
  } finally {
    await chrome.tabs.remove(tab.id);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || message.type !== 'login') return false;
  runLogin(message.options).then(sendResponse, (error) => sendResponse({ ok: false, reason: String(error) }));
  return true;
});

Object.assign(globalThis, { runLogin, inspectLogin });
