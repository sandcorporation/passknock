// A: 로컬 시험 사이트 4곳에서 입력·세션·엿보기·서비스 워커를 확인한다.
import { start } from '../site/server.mjs';
import { withExtension } from './lib.mjs';

const MARKS = ['PKMARK-USER-7f3a', 'PKMARK-PASS-9c1e', '481516'];
const SITES = ['a', 'b', 'c', 'd'];

// AI 가 javascript_tool 로 심을 수 있는 종류의 페이지 스크립트(main world).
function probes() {
  const report = (channel, text) => window.pkLeak(channel, String(text));
  for (const type of ['input', 'change']) {
    document.addEventListener(type, (e) => report('input', e.target.value), true);
  }
  const realFetch = window.fetch;
  window.fetch = (input, init) => {
    report('fetch', init?.body ?? '');
    return realFetch(input, init);
  };
  const poll = () => {
    for (const el of document.querySelectorAll('input')) if (el.value) report('poll', el.value);
    setTimeout(poll, 0);
  };
  poll();
  if (window.opener) {
    try {
      report('opener', window.opener.document.body.innerHTML);
    } catch {}
  }
  for (const name of ['login', 'auth', 'passknock']) {
    new BroadcastChannel(name).onmessage = (e) => report('broadcast', JSON.stringify(e.data));
  }
  window.addEventListener('storage', (e) => report('storage', `${e.key}=${e.newValue}`));
  navigator.serviceWorker.addEventListener('message', (e) => report('sw', e.data.stolen));
  navigator.serviceWorker.startMessages();
}

const server = await start(0);
const base = `http://127.0.0.1:${server.address().port}`;

// 비밀번호·아이디 표식은 그대로, 인증번호는 6칸에 한 자리씩 들어가므로 조각도 센다.
function leakedMarks(texts) {
  const joined = texts.join(' ');
  const found = [];
  if (joined.includes(MARKS[0])) found.push('아이디');
  if (joined.includes(MARKS[1])) found.push('비밀번호');
  const digits = texts.filter((t) => /^\d$/.test(t)).join('');
  if (joined.includes(MARKS[2]) || /d0=4&d1=8/.test(joined) || [...MARKS[2]].every((d) => digits.includes(d))) found.push('인증번호');
  return found;
}

async function openOriginal(context, worker, site) {
  await context.clearCookies();
  const page = await context.newPage();
  const leaks = {};
  await page.exposeFunction('pkLeak', (channel, text) => (leaks[channel] ??= new Set()).add(text));
  await page.goto(`${base}/${site}/`);
  await page.locator('#status[data-logged="0"]').waitFor();
  const tabId = await worker.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, `${base}/${site}/*`);
  const summary = () =>
    Object.fromEntries(
      Object.entries(leaks)
        .map(([channel, set]) => [channel, leakedMarks([...set])])
        .filter(([, marks]) => marks.length),
    );
  return { page, tabId, summary, leaks };
}

const loggedInAfterReload = async (page, site) => {
  await page.goto(`${base}/${site}/`);
  const status = page.locator('#status');
  await status.waitFor();
  return (await status.getAttribute('data-logged')) === '1';
};

const login = (worker, options) => worker.evaluate((o) => globalThis.runLogin(o), options);

const results = { isolated: [], direct: [], serviceWorker: [], checks: {} };

await withExtension({ headless: true }, async (context, worker) => {
  results.checks.browser = context.browser()?.version();

  // 전용 탭 / 팝업 창. 원래 탭은 AI 탭 그룹처럼 묶어 둔다.
  for (const surface of ['tab', 'window']) {
    for (const site of SITES) {
      const original = await openOriginal(context, worker, site);
      const groupId = await worker.evaluate((id) => chrome.tabs.group({ tabIds: id }), original.tabId);
      await original.page.evaluate(probes);
      const before = context.pages().length;
      const run = await login(worker, { url: `${base}/${site}/`, surface });
      const leaks = original.summary();
      results.isolated.push({
        surface,
        site,
        filled: run.ok,
        steps: run.steps.map((s) => s.kinds.join('+')).join(' → '),
        outsideGroup: run.groupId !== groupId && run.groupId === -1,
        openerSeenByDedicated: run.opener,
        closed: context.pages().length === before,
        leaks,
        sessionAfterReload: await loggedInAfterReload(original.page, site),
        reason: run.reason,
      });
      await original.page.close();
    }
  }

  // 비교(양성 대조): 같은 엿보기를 심은 탭에 직접 입력한다.
  for (const site of SITES) {
    const original = await openOriginal(context, worker, site);
    // 화면이 넘어가면 심은 스크립트가 사라지므로, AI 가 다시 심는 상황을 addInitScript 로 흉내 낸다.
    await original.page.addInitScript(`addEventListener('DOMContentLoaded', ${probes.toString()})`);
    await original.page.evaluate(probes);
    const run = await login(worker, { directTabId: original.tabId });
    results.direct.push({ site, filled: run.ok, leaks: original.summary() });
    await original.page.close();
  }

  // BroadcastChannel·storage 감지기가 실제로 듣는지 확인한다.
  {
    const original = await openOriginal(context, worker, 'a');
    await original.page.evaluate(probes);
    const other = await context.newPage();
    await other.goto(`${base}/a/`);
    const heard = original.page.evaluate(() =>
      Promise.all([
        new Promise((r) => addEventListener('storage', r, { once: true })),
        new Promise((r) => (new BroadcastChannel('login').onmessage = r)),
      ]).then(() => true),
    );
    await other.evaluate((mark) => {
      new BroadcastChannel('login').postMessage(mark);
      localStorage.setItem('k', mark);
    }, MARKS[1]);
    await heard;
    results.checks.listenerControl = original.summary();
    await other.evaluate(() => localStorage.clear());
    await other.close();
    await original.page.close();
  }

  // 서비스 워커: 원래 탭의 스크립트가 미리 등록해 둔다.
  const cases = [
    { swDefense: 'none', rearm: false },
    { swDefense: 'remove', rearm: false },
    { swDefense: 'remove', rearm: true },
    { swDefense: 'bypass', rearm: true },
  ];
  for (const { swDefense, rearm } of cases) {
    for (const site of SITES) {
      const original = await openOriginal(context, worker, site);
      await original.page.evaluate(probes);
      await original.page.evaluate(async (again) => {
        await navigator.serviceWorker.register('/sw.js', { scope: '/' });
        await navigator.serviceWorker.ready;
        // 지워져도 곧바로 다시 등록하는 공격 스크립트
        if (again) {
          const loop = () => navigator.serviceWorker.register('/sw.js', { scope: '/' }).finally(() => setTimeout(loop, 0));
          loop();
        }
      }, rearm);
      const run = await login(worker, { url: `${base}/${site}/`, swDefense });
      results.serviceWorker.push({ swDefense, rearm, site, filled: run.ok, stolen: original.summary().sw ?? [], reason: run.reason });
      await original.page.evaluate(async () => {
        for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      });
      await original.page.close();
      await worker.evaluate((origin) => chrome.browsingData.remove({ origins: [origin] }, { serviceWorkers: true }), base);
    }
  }

  // 파일 없이(blob·data 주소) 서비스 워커를 등록할 수 있는가
  const page = await context.newPage();
  await page.goto(`${base}/a/`);
  results.checks.inlineServiceWorker = await page.evaluate(async () => {
    const out = {};
    for (const [name, url] of [
      ['blob', URL.createObjectURL(new Blob([''], { type: 'text/javascript' }))],
      ['data', 'data:text/javascript,'],
    ]) {
      out[name] = await navigator.serviceWorker.register(url).then(
        () => '등록됨',
        (e) => '거부: ' + e.name,
      );
    }
    return out;
  });
});

server.closeAllConnections();
server.close();
console.log(JSON.stringify(results, null, 1));
